package shaper

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"

	"packettrail/internal/capture"
)

// Source supplies the connections of every application.
type Source interface {
	Sockets() (byApp map[string][]capture.Socket, extensions map[string]bool)
	SetFast(bool)
}

// Manager keeps the limits and feeds the helper. The limits last until they
// are removed or PacketTrail closes.
type Manager struct {
	src   Source
	rates func() map[string][2]float64 // app -> up, down in kbit/s
	start func(socket string) (wait func() error, err error)

	opMu   sync.Mutex // one change at a time, including the password prompt
	mu     sync.Mutex
	limits map[string]*item
	conn   net.Conn
	rd     *bufio.Reader
	seq    uint64
	sent   request
	scan   func(apps func(string) bool, now time.Time) map[string][]capture.Socket
	stop   chan struct{}
	err    string
}

type item struct {
	slot    int
	shares  shares
	rates   Limit     // what the pipes get now
	rated   time.Time // when that was worked out
	remotes map[Endpoint]time.Time
	Active
}

func NewManager(src Source, rates func() map[string][2]float64) *Manager {
	return &Manager{src: src, rates: rates, start: startHelper, scan: (&scanner{}).sockets, limits: map[string]*item{}}
}

func (m *Manager) Get(app string) Limit {
	m.mu.Lock()
	defer m.mu.Unlock()
	if it := m.limits[app]; it != nil {
		return it.Limit
	}
	return Limit{}
}

func (m *Manager) List() ([]Active, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Active, 0, len(m.limits))
	for _, it := range m.limits {
		out = append(out, it.Active)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	if m.err != "" { // report it once
		err := errors.New(m.err)
		m.err = ""
		return out, err
	}
	return out, nil
}

// Set changes the limit of one application; a zero limit removes it. The first
// limit asks for an administrator password.
func (m *Manager) Set(ctx context.Context, app, name, path string, l Limit) error {
	if err := l.Validate(); err != nil {
		return err
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	old, had := m.limits[app]
	if l.IsZero() && !had {
		m.mu.Unlock()
		return nil
	}
	slot := 0
	if had {
		slot = old.slot
	} else if slot = m.freeSlot(); slot < 0 {
		m.mu.Unlock()
		return fmt.Errorf("Remove a limit first: at most %d applications can be limited.", MaxApps)
	}
	connected := m.conn != nil
	m.mu.Unlock()
	if !connected {
		if err := m.connect(ctx); err != nil {
			return err
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if l.IsZero() {
		delete(m.limits, app)
	} else {
		it := &item{slot: slot, remotes: map[Endpoint]time.Time{}, Active: Active{ID: app, App: name, Path: path, Limit: l}}
		if had {
			it.remotes = old.remotes
		}
		m.limits[app] = it
	}
	if err := m.pushLocked(true); err != nil {
		if had {
			m.limits[app] = old
		} else {
			delete(m.limits, app)
		}
		if m.conn != nil {
			m.pushLocked(true) // put back what was in force
		}
		m.idleLocked()
		return err
	}
	m.err = ""
	m.idleLocked()
	return nil
}

func (m *Manager) Reset(app string, all bool) error {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	if all {
		clear(m.limits)
		m.err = ""
	} else {
		delete(m.limits, app)
	}
	var err error
	if m.conn != nil {
		err = m.pushLocked(true)
	}
	m.idleLocked()
	return err
}

// Close ends the helper, which removes every rule.
func (m *Manager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	clear(m.limits)
	m.dropLocked()
}

func (m *Manager) freeSlot() int {
	used := map[int]bool{}
	for _, it := range m.limits {
		used[it.slot] = true
	}
	for i := range MaxApps {
		if !used[i] {
			return i
		}
	}
	return -1
}

// idleLocked lets go of administrator rights once nothing is limited.
func (m *Manager) idleLocked() {
	if len(m.limits) == 0 {
		m.dropLocked()
	}
}

func (m *Manager) dropLocked() {
	if m.conn == nil {
		return
	}
	m.conn.Close()
	close(m.stop)
	m.conn, m.rd, m.sent = nil, nil, request{}
	m.src.SetFast(false)
}

const (
	scanInterval = 30 * time.Millisecond
	rateInterval = 500 * time.Millisecond
	// How long an endpoint stays limited after its last connection closed.
	keepRemote = 10 * time.Minute
)

// requestLocked works out what should be in force now.
func (m *Manager) requestLocked(now time.Time) request {
	byApp, extensions := m.src.Sockets()
	live := m.scan(func(key string) bool { return m.limits[key] != nil }, now)
	users := map[Endpoint]int{} // limited applications per endpoint
	open := map[string][]capture.Socket{}
	var rates map[string][2]float64
	for key, it := range m.limits {
		open[key] = slices.Concat(byApp[key], live[key])
		for _, c := range open[key] {
			if shapeable(c.Remote) {
				it.remotes[Endpoint{c.Proto, c.Remote}] = now
			}
		}
		it.trim(now)
		for r := range it.remotes {
			users[r]++
		}
		if now.Sub(it.rated) >= rateInterval {
			if rates == nil {
				rates = m.rates()
			}
			it.rates, it.rated = it.shares.next(it.Limit, rates[key][0], rates[key][1], now), now
		}
	}
	var req request
	for key, it := range m.limits {
		e := Entry{Slot: it.slot, Limit: it.rates}
		for r := range it.remotes {
			e.Remotes = append(e.Remotes, r)
		}
		slices.SortFunc(e.Remotes, func(a, b Endpoint) int {
			return cmp.Or(cmp.Compare(a.Proto, b.Proto), a.Addr.Compare(b.Addr))
		})
		for _, c := range open[key] {
			if users[Endpoint{c.Proto, c.Remote}] > 1 {
				e.Conns = append(e.Conns, c)
			}
		}
		e.Conns = ordered(e.Conns)
		req.Entries = append(req.Entries, e)
	}
	slices.SortFunc(req.Entries, func(a, b Entry) int { return cmp.Compare(a.Slot, b.Slot) })
	for key, socks := range byApp {
		// What an extension carries for an unknown app may be a limited one's.
		if m.limits[key] != nil || extensions[key] {
			continue
		}
		for _, c := range socks {
			if users[Endpoint{c.Proto, c.Remote}] > 0 {
				req.Exempt = append(req.Exempt, c)
			}
		}
	}
	req.Exempt = ordered(req.Exempt)
	return req
}

// trim forgets endpoints that are no longer used, oldest first when there are
// too many.
func (it *item) trim(now time.Time) {
	for r, seen := range it.remotes {
		if now.Sub(seen) > keepRemote {
			delete(it.remotes, r)
		}
	}
	if len(it.remotes) <= maxRemotes {
		return
	}
	all := slices.SortedFunc(maps.Keys(it.remotes), func(a, b Endpoint) int { return it.remotes[a].Compare(it.remotes[b]) })
	for _, r := range all[:len(all)-maxRemotes] {
		delete(it.remotes, r)
	}
}

// ordered sorts a copy without duplicates: a different order alone must not
// reload the rules.
func ordered(in []capture.Socket) []capture.Socket {
	out := slices.Clone(in)
	slices.SortFunc(out, func(a, b capture.Socket) int {
		return cmp.Or(cmp.Compare(a.Proto, b.Proto), a.Local.Compare(b.Local), a.Remote.Compare(b.Remote))
	})
	return slices.Compact(out)
}

func (m *Manager) pushLocked(force bool) error {
	req := m.requestLocked(time.Now())
	if !force && reflect.DeepEqual(req, m.sent) {
		return nil
	}
	m.seq++
	next := req
	next.Seq = m.seq
	b, err := json.Marshal(next)
	if err != nil {
		return err
	}
	m.conn.SetDeadline(time.Now().Add(20 * time.Second))
	var out reply
	if _, err = m.conn.Write(append(b, '\n')); err == nil {
		var line []byte
		if line, err = m.rd.ReadBytes('\n'); err == nil {
			err = json.Unmarshal(line, &out)
		}
	}
	if err == nil && out.Seq != m.seq {
		err = errors.New("unexpected answer")
	}
	if err != nil {
		m.dropLocked()
		return fmt.Errorf("The limit helper stopped: %w", err)
	}
	if out.Error != "" {
		m.sent = request{}
		return errors.New("macOS could not apply the limit: " + out.Error)
	}
	m.sent = req
	return nil
}

func (m *Manager) refresh(stop chan struct{}) {
	t := time.NewTicker(scanInterval)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
		}
		m.mu.Lock()
		if m.stop != stop || m.conn == nil {
			m.mu.Unlock()
			return
		}
		if err := m.pushLocked(false); err != nil {
			// Never show a limit that is not being applied.
			log.Printf("limits: %v", err)
			m.err = "Limits were removed. " + err.Error()
			clear(m.limits)
			m.dropLocked()
		}
		m.mu.Unlock()
	}
}

// connect starts the helper and waits for it. The socket sits in a folder only
// this user can open, and only a root process is accepted on it.
func (m *Manager) connect(ctx context.Context) error {
	dir, err := os.MkdirTemp("", "ptl")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "s")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return err
	}
	defer l.Close()
	wait, err := m.start(path)
	if err != nil {
		return err
	}
	type result struct {
		conn net.Conn
		err  error
	}
	got := make(chan result, 2)
	go func() {
		c, err := acceptRoot(l)
		if err == nil {
			got <- result{conn: c}
		} else {
			got <- result{err: err}
		}
	}()
	go func() {
		err := wait()
		if err == nil {
			err = errors.New("The limit helper closed before it was ready.")
		}
		got <- result{err: err}
	}()
	var r result
	select {
	case <-ctx.Done():
		go func() { // a helper that connects late must not linger
			for range 2 {
				if late := <-got; late.conn != nil {
					late.conn.Close()
				}
			}
		}()
		return errors.New("The administrator request timed out.")
	case r = <-got:
	}
	if r.err != nil {
		return r.err
	}
	m.mu.Lock()
	m.conn, m.rd, m.stop = r.conn, bufio.NewReader(r.conn), make(chan struct{})
	stop := m.stop
	m.mu.Unlock()
	m.src.SetFast(true)
	go m.refresh(stop)
	return nil
}

var peerUID = uint32(0) // tests run without root

func acceptRoot(l *net.UnixListener) (net.Conn, error) {
	for {
		c, err := l.AcceptUnix()
		if err != nil {
			return nil, err
		}
		raw, err := c.SyscallConn()
		ok := false
		if err == nil {
			raw.Control(func(fd uintptr) {
				cred, err := unix.GetsockoptXucred(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
				ok = err == nil && cred.Uid == peerUID
			})
		}
		if ok {
			return c, nil
		}
		c.Close()
	}
}

const adminScript = `on run argv
do shell script quoted form of (item 1 of argv) & " --limit-helper " & quoted form of (item 2 of argv) with prompt "PacketTrail needs administrator rights to limit app bandwidth." with administrator privileges
end run`

func startHelper(socket string) (func() error, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return nil, err
	}
	cmd := exec.Command("/usr/bin/osascript", "-e", adminScript, exe, socket)
	if os.Geteuid() == 0 {
		cmd = exec.Command(exe, "--limit-helper", socket)
	}
	var out strings.Builder
	cmd.Stderr = &out
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return func() error {
		err := cmd.Wait()
		switch {
		case err == nil:
			return nil
		case strings.Contains(out.String(), "-128"):
			return errors.New("No limit was set, because administrator rights were not given.")
		}
		return fmt.Errorf("The limit helper could not start: %s", lastLine(out.String()))
	}, nil
}
