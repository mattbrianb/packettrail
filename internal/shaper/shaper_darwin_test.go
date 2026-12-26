package shaper

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"packettrail/internal/capture"
)

// The real pfctl and dnctl read the rules here, but with -n: nothing is loaded.
func TestSystemToolsAcceptRules(t *testing.T) {
	p, err := build(request{Entries: []Entry{
		{Slot: 0, Limit: Limit{Up: 500, Down: 700}, Remotes: []Endpoint{end(capture.TCP, "198.51.100.1:443"), end(capture.UDP, "[2001:db8::2]:443")}, Conns: []capture.Socket{web4}},
		{Slot: 31, Limit: Limit{Up: 1_000_000}, Remotes: []Endpoint{end(capture.TCP, "198.51.100.1:443")}, Conns: []capture.Socket{web4}},
	}, Exempt: []capture.Socket{web4, sock(capture.UDP, "[2001:db8::1]:5000", "[2001:db8::2]:443")}})
	if err != nil {
		t.Fatal(err)
	}
	for _, rules := range []string{p.rules, ""} {
		cmd := exec.Command("/sbin/pfctl", "-n", "-a", anchor, "-f", "-")
		cmd.Stdin = strings.NewReader(rules)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("pfctl: %v\n%s", err, out)
		}
	}
	if out, err := exec.Command("/usr/sbin/dnctl", append([]string{"-n"}, pipeArgs(47163, 1_000_000)...)...).CombinedOutput(); err != nil {
		t.Fatalf("dnctl: %v\n%s", err, out)
	}
}

type fakeTools struct {
	mu   sync.Mutex
	log  []string
	fail string
}

func TestExclusiveHelper(t *testing.T) {
	path := filepath.Join(t.TempDir(), "shaper.lock")
	first, err := lockHelper(path)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	if second, err := lockHelper(path); err == nil {
		second.Close()
		t.Fatal("two helpers acquired the same anchor")
	}
	first.Close()
	next, err := lockHelper(path)
	if err != nil {
		t.Fatal(err)
	}
	next.Close()
}

func TestLeaveExistingPipeAlone(t *testing.T) {
	a := applier{run: func(stdin, name string, args ...string) (string, error) {
		if name != "/usr/sbin/dnctl" || strings.Join(args, " ") != "pipe show" {
			t.Fatalf("unexpected change: %s %v", name, args)
		}
		return "00001: 10 Mbit/s\n47101: 20 Mbit/s\n", nil
	}}
	if err := a.apply(plan{pipes: map[int]uint64{47100: 500, 47101: 700}}); err == nil {
		t.Fatal("accepted an occupied pipe")
	}
}

func (f *fakeTools) run(stdin, name string, args ...string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	line := strings.TrimPrefix(name[strings.LastIndex(name, "/")+1:]+" "+strings.Join(args, " "), "")
	if stdin != "" {
		line += " <" + strings.TrimSpace(stdin)
	}
	f.log = append(f.log, line)
	if f.fail != "" && strings.Contains(line, f.fail) {
		return "", errors.New("refused")
	}
	return "Token : 4242\n", nil
}

func (f *fakeTools) take() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := strings.Join(f.log, "\n")
	f.log = nil
	return s
}

type fakeSource struct {
	mu    sync.Mutex
	socks []capture.Socket // of curl
	other []capture.Socket // of an app without a limit
	ext   []capture.Socket // of a network extension
	fast  bool
}

func (f *fakeSource) Sockets() (map[string][]capture.Socket, map[string]bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return map[string][]capture.Socket{"curl": f.socks, "mail": f.other, "filter": f.ext}, map[string]bool{"filter": true}
}
func (f *fakeSource) SetFast(on bool) { f.mu.Lock(); f.fast = on; f.mu.Unlock() }

func testManager(t *testing.T) (*Manager, *fakeSource, *fakeTools, chan struct{}) {
	t.Helper()
	peerUID = uint32(os.Getuid())
	src, tools, ended := &fakeSource{socks: []capture.Socket{web4}}, &fakeTools{}, make(chan struct{}, 8)
	m := NewManager(src, func() map[string][2]float64 { return nil })
	m.scan = func(func(string) bool, time.Time) map[string][]capture.Socket { return nil }
	m.start = func(path string) (func() error, error) {
		done := make(chan error, 1)
		go func() {
			c, err := net.Dial("unix", path)
			if err == nil {
				err = serve(c, &applier{run: tools.run})
			}
			ended <- struct{}{}
			done <- err
		}()
		return func() error { return <-done }, nil
	}
	t.Cleanup(m.Close)
	return m, src, tools, ended
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for range 60 {
		if ok() {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("timed out: " + what)
}

func TestManagerLifecycle(t *testing.T) {
	m, src, tools, ended := testManager(t)
	ctx := context.Background()
	if err := m.Set(ctx, "curl", "curl", "/usr/bin/curl", Limit{Up: 500, Down: 700}); err != nil {
		t.Fatal(err)
	}
	got := tools.take()
	for _, want := range []string{"dnctl pipe 47100 config bw 500Kbit/s", "dnctl pipe 47101 config bw 700Kbit/s", "pfctl -a com.apple/packettrail -f - <dummynet out", "pfctl -E"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in\n%s", want, got)
		}
	}
	// A new connection is picked up without another change by the user.
	src.mu.Lock()
	src.socks = []capture.Socket{sock(capture.TCP, "192.0.2.10:50002", "198.51.100.2:443")}
	src.mu.Unlock()
	// The endpoint whose connection closed stays limited for the next one.
	waitFor(t, "new endpoint", func() bool {
		got := tools.take()
		return strings.Contains(got, "198.51.100.2 port 443 pipe") && strings.Contains(got, "198.51.100.1 port 443 pipe")
	})
	// Another app on the same endpoint is exempted, but not an extension that
	// may be carrying curl's traffic.
	src.mu.Lock()
	src.other = []capture.Socket{sock(capture.TCP, "192.0.2.10:50003", "198.51.100.1:443")}
	src.ext = []capture.Socket{sock(capture.TCP, "192.0.2.10:50004", "198.51.100.1:443")}
	src.mu.Unlock()
	waitFor(t, "exemption", func() bool {
		got := tools.take()
		if strings.Contains(got, "50004") {
			t.Error("exempted a network extension")
		}
		return strings.Contains(got, "no dummynet out quick inet proto tcp from 192.0.2.10 port 50003")
	})
	// A total is divided over two pipes; a single limit then drops one of them.
	if err := m.Set(ctx, "curl", "curl", "", Limit{Total: 900}); err != nil {
		t.Fatal(err)
	}
	if got := tools.take(); !strings.Contains(got, "pipe 47100 config bw 450Kbit/s") || !strings.Contains(got, "pipe 47101 config bw 450Kbit/s") {
		t.Error(got)
	}
	if err := m.Set(ctx, "curl", "curl", "", Limit{Up: 900}); err != nil {
		t.Fatal(err)
	}
	if got := tools.take(); !strings.Contains(got, "pipe 47100 config bw 900Kbit/s") || !strings.Contains(got, "pipe delete 47101") {
		t.Error(got)
	}
	// Removing the last limit undoes everything and ends the helper.
	if err := m.Set(ctx, "curl", "curl", "", Limit{}); err != nil {
		t.Fatal(err)
	}
	<-ended
	if got := tools.take(); !strings.Contains(got, "pipe delete 47100") || !strings.Contains(got, "pfctl -X 4242") {
		t.Error(got)
	}
	if l, _ := m.List(); len(l) != 0 || src.fast {
		t.Errorf("%v fast=%v", l, src.fast)
	}
}

func TestClosingUndoesLimits(t *testing.T) {
	m, _, tools, ended := testManager(t)
	if err := m.Set(context.Background(), "curl", "curl", "", Limit{Down: 700}); err != nil {
		t.Fatal(err)
	}
	tools.take()
	m.Close()
	<-ended
	if got := tools.take(); !strings.Contains(got, "pipe delete 47101") || !strings.Contains(got, "pfctl -X 4242") {
		t.Error(got)
	}
}

func TestFailedLimitIsNotShown(t *testing.T) {
	m, _, tools, _ := testManager(t)
	tools.fail = "config"
	if err := m.Set(context.Background(), "curl", "curl", "", Limit{Down: 700}); err == nil {
		t.Fatal("no error")
	}
	if !m.Get("curl").IsZero() {
		t.Error("a limit that was refused is listed as active")
	}
}

func TestDeclinedPassword(t *testing.T) {
	m := NewManager(&fakeSource{}, func() map[string][2]float64 { return nil })
	m.start = func(string) (func() error, error) { return func() error { return errors.New("declined") }, nil }
	if err := m.Set(context.Background(), "curl", "curl", "", Limit{Up: 500}); err == nil || err.Error() != "declined" {
		t.Fatal(err)
	}
	if !m.Get("curl").IsZero() {
		t.Error("limit kept")
	}
}

func TestScannerSeesNewConnection(t *testing.T) {
	// Connecting UDP sends nothing.
	c, err := net.Dial("udp4", "192.0.2.77:4242")
	if err != nil {
		t.Skip(err)
	}
	defer c.Close()
	exe, _ := os.Executable()
	key := capture.AppKey(filepath.Base(exe))
	var s scanner
	start := time.Now()
	got := s.sockets(func(k string) bool { return k == key }, start)[key]
	t.Logf("first scan took %v", time.Since(start))
	want := sock(capture.UDP, c.LocalAddr().String(), "192.0.2.77:4242")
	if !slices.Contains(got, want) {
		t.Errorf("%v not in %v", want, got)
	}
	start = time.Now()
	for range 20 {
		s.sockets(func(k string) bool { return k == key }, time.Now())
	}
	t.Logf("later scans take %v", time.Since(start)/20)
}

func TestTrimKeepsNewest(t *testing.T) {
	now := time.Now()
	it := &item{remotes: map[Endpoint]time.Time{end(capture.TCP, "198.51.100.1:1"): now.Add(-time.Hour)}}
	for i := range maxRemotes + 5 {
		it.remotes[Endpoint{capture.TCP, netip.AddrPortFrom(netip.MustParseAddr("198.51.100.2"), uint16(i+1))}] = now.Add(time.Duration(i) * time.Millisecond)
	}
	it.trim(now.Add(time.Second))
	if _, old := it.remotes[end(capture.TCP, "198.51.100.2:5")]; old || len(it.remotes) != maxRemotes {
		t.Errorf("%d left, oldest kept: %v", len(it.remotes), old)
	}
}
