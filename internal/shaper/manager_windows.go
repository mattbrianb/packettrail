package shaper

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/windows"
	"packettrail/internal/capture"
)

type windowsRule struct {
	Active
	rate *pacer
	pipe *divertPipe
}
type WindowsManager struct {
	mu      sync.Mutex
	api     *divertAPI
	rules   map[string]*windowsRule
	done    chan struct{}
	failure error
}

func NewWindowsManager() *WindowsManager {
	m := &WindowsManager{rules: make(map[string]*windowsRule), done: make(chan struct{})}
	go m.watch()
	return m
}
func (m *WindowsManager) Get(id string) Limit {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r := m.rules[id]; r != nil {
		return r.Limit
	}
	return Limit{}
}
func (m *WindowsManager) List() ([]Active, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failure != nil {
		err := m.failure
		m.failure = nil
		return nil, err
	}
	list := make([]Active, 0, len(m.rules))
	for _, r := range m.rules {
		list = append(list, r.Active)
	}
	slices.SortFunc(list, func(a, b Active) int { return strings.Compare(a.ID, b.ID) })
	return list, nil
}
func (m *WindowsManager) Set(ctx context.Context, id, name, path string, l Limit) error {
	if err := l.Validate(); err != nil {
		return err
	}
	if l.IsZero() {
		return m.Reset(id, false)
	}
	if !capture.IsPrivileged() {
		return errors.New("Restart PacketTrail as administrator to apply bandwidth limits.")
	}
	if !filepath.IsAbs(path) || strings.HasPrefix(path, "\\") || !strings.EqualFold(filepath.Ext(path), ".exe") || !strings.EqualFold(filepath.Base(path), id) || strings.EqualFold(id, "svchost.exe") {
		return errors.New("Choose an application with its own local executable. Shared Windows services cannot be limited.")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case <-m.done:
		return errors.New("PacketTrail is closing")
	default:
	}
	if m.rules[id] == nil && len(m.rules) >= MaxApps {
		return errors.New("Too many active bandwidth limits.")
	}
	if m.api == nil {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		m.api, err = loadDivert(filepath.Join(filepath.Dir(exe), "tools", "WinDivert"))
		if err != nil {
			return err
		}
	}
	rows, err := capture.ReadConnTables(true)
	if err != nil {
		return err
	}
	rule := &windowsRule{Active: Active{ID: id, App: name, Path: path, Limit: l}, rate: newPacer(l)}
	filter := socketFilter(rows, processPaths(rows), path)
	if err := m.replace(rule, filter); err != nil {
		return err
	}
	m.remove(id, false)
	m.failure = nil
	m.rules[id] = rule
	return nil
}
func (m *WindowsManager) remove(id string, all bool) {
	for key, r := range m.rules {
		if all || id == key {
			if r.pipe != nil {
				r.pipe.stop()
			}
			delete(m.rules, key)
		}
	}
}
func (m *WindowsManager) Reset(id string, all bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.remove(id, all)
	return nil
}
func (m *WindowsManager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	close(m.done)
	m.remove("", true)
}
func (m *WindowsManager) watch() {
	t := time.NewTicker(250 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-m.done:
			return
		case <-t.C:
			m.mu.Lock()
			if len(m.rules) > 0 {
				if err := m.syncRules(); err != nil {
					m.remove("", true)
					m.failure = fmt.Errorf("Windows bandwidth limits stopped: %w", err)
				}
			}
			m.mu.Unlock()
		}
	}
}
func (m *WindowsManager) syncRules() error {
	rows, err := capture.ReadConnTables(true)
	if err != nil {
		return err
	}
	paths := processPaths(rows)
	for _, r := range m.rules {
		if r.pipe.failed.Load() {
			return errors.New("WinDivert stopped forwarding traffic")
		}
		if err := m.replace(r, socketFilter(rows, paths, r.Path)); err != nil {
			return err
		}
	}
	return nil
}
func (m *WindowsManager) replace(r *windowsRule, filter string) error {
	if r.pipe != nil && r.pipe.filter == filter {
		return nil
	}
	p, err := m.api.start(filter, r.rate)
	if err != nil {
		return err
	}
	if r.pipe != nil {
		r.pipe.stop()
	}
	r.pipe = p
	return nil
}

// Query each PID once per scan. Don't reuse a path after the PID is recycled.
func processPaths(rows []capture.ConnRow) map[int]string {
	paths := map[int]string{}
	buf := make([]uint16, windows.MAX_LONG_PATH)
	for _, r := range rows {
		if _, ok := paths[r.PID]; ok || r.PID <= 4 || r.PID == os.Getpid() {
			continue
		}
		paths[r.PID] = ""
		h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(r.PID))
		if err != nil {
			continue
		}
		n := uint32(len(buf))
		if windows.QueryFullProcessImageName(h, 0, &buf[0], &n) == nil {
			paths[r.PID] = windows.UTF16ToString(buf[:n])
		}
		windows.CloseHandle(h)
	}
	return paths
}

// Restrict interception in the driver. Other sockets never pass through Go.
// Exclude shared ports, localhost and packets reinjected by other drivers.
func socketFilter(rows []capture.ConnRow, paths map[int]string, path string) string {
	type port struct {
		proto  capture.Proto
		number uint16
		v6     bool
	}
	owners := map[port]bool{}
	for _, r := range rows {
		if r.Local.Port() == 0 || r.Proto == capture.TCP && r.State != 5 {
			continue
		}
		k := port{r.Proto, r.Local.Port(), r.Local.Addr().Is6()}
		match := strings.EqualFold(paths[r.PID], path)
		if prev, ok := owners[k]; !ok || prev {
			owners[k] = match
		}
	}
	var parts []string
	for k, match := range owners {
		if !match {
			continue
		}
		family, proto := "ip", "tcp"
		if k.v6 {
			family = "ipv6"
		}
		if k.proto == capture.UDP {
			proto = "udp"
		}
		parts = append(parts, fmt.Sprintf("(%s and %s and localPort == %d)", family, proto, k.number))
	}
	if len(parts) == 0 {
		return "false"
	}
	slices.Sort(parts)
	return "!loopback and !impostor and (" + strings.Join(parts, " or ") + ")"
}
