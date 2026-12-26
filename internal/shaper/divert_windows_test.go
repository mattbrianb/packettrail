package shaper

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"os"
	"os/exec"
	"packettrail/internal/capture"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Use a second process so the manager must discover the actual executable,
// its PID and a new TCP socket rather than using a supplied test port.
func TestDivertApplication(t *testing.T) {
	dir := os.Getenv("PACKETTRAIL_TEST_DIVERT")
	if dir == "" {
		t.Skip("requires isolated Windows runner")
	}
	if os.Getenv("PT_LIMIT_CHILD") == "1" {
		response, err := http.Get("https://github.com/mattbrianb/packettrail/releases/download/v1.0.0/packettrail-windows-x64.zip")
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		if response.StatusCode != 200 {
			t.Fatal(response.Status)
		}
		fmt.Println("connected")
		input := bufio.NewScanner(os.Stdin)
		for input.Scan() {
			if _, err := io.CopyN(io.Discard, response.Body, 4_000_000); err != nil {
				t.Fatal(err)
			}
			fmt.Println("read")
		}
		return
	}
	m := NewWindowsManager()
	defer m.Close()
	var err error
	m.api, err = loadDivert(dir)
	if err != nil {
		t.Fatal(err)
	}
	path, _ := os.Executable()
	key := strings.ToLower(filepath.Base(path))
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	if err := m.Set(ctx, key, key, path, Limit{Down: 8000, Total: 10000}); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, path, "-test.run=^TestDivertApplication$")
	cmd.Env = append(os.Environ(), "PT_LIMIT_CHILD=1")
	stdin, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		stdin.Close()
		if err := cmd.Wait(); err != nil {
			t.Error(err)
		}
	}()
	scan := bufio.NewScanner(out)
	expect := func(s string) {
		t.Helper()
		if !scan.Scan() || scan.Text() != s {
			t.Fatalf("wanted %s, got %s", s, scan.Text())
		}
	}
	expect("connected")
	time.Sleep(time.Second)
	read := func() time.Duration {
		start := time.Now()
		fmt.Fprintln(stdin, "read")
		expect("read")
		return time.Since(start)
	}
	read()
	capped := read()
	if list, err := m.List(); err != nil || len(list) != 1 {
		t.Fatal(list, err)
	}
	if err := m.Reset(key, false); err != nil {
		t.Fatal(err)
	}
	uncapped := read()
	t.Logf("application kbps limited %.0f, after reset %.0f", 32000/capped.Seconds(), 32000/uncapped.Seconds())
	if capped < 3500*time.Millisecond || capped > 8*time.Second || uncapped >= capped {
		t.Error("application limit or reset failed")
	}
	if err := m.Set(ctx, key, key, path, Limit{Total: 8000}); err != nil {
		t.Fatal(err)
	}
	if err := m.Reset("", true); err != nil || !m.Get(key).IsZero() {
		t.Fatal("reset all", err)
	}
}

func TestDivertDownload(t *testing.T) {
	dir := os.Getenv("PACKETTRAIL_TEST_DIVERT")
	if dir == "" {
		t.Skip("requires isolated Windows runner")
	}
	api, err := loadDivert(dir)
	if err != nil {
		t.Fatal(err)
	}
	var local netip.AddrPort
	trace := &httptrace.ClientTrace{GotConn: func(info httptrace.GotConnInfo) { local = info.Conn.LocalAddr().(*net.TCPAddr).AddrPort() }}
	ctx, cancel := context.WithTimeout(httptrace.WithClientTrace(context.Background(), trace), 45*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://github.com/mattbrianb/packettrail/releases/download/v1.0.0/packettrail-windows-x64.zip", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatal(resp.Status)
	}
	filter := socketFilter([]capture.ConnRow{{Local: local, Proto: capture.TCP, State: 5, PID: 12}}, map[int]string{12: "test"}, "test")
	p, err := api.start(filter, newPacer(Limit{Down: 8000}))
	if err != nil {
		t.Fatal(err)
	}
	defer p.stop()
	if _, err = io.CopyN(io.Discard, resp.Body, 4<<20); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if _, err = io.CopyN(io.Discard, resp.Body, 5_000_000); err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(start)
	t.Logf("8000 kbps inbound cap: %.0f kbps payload", 40000/elapsed.Seconds())
	if elapsed < 4500*time.Millisecond || elapsed > 10*time.Second {
		t.Error(elapsed)
	}
}

func TestWindowsClock(t *testing.T) {
	for _, tc := range []struct {
		limit Limit
		want  [2]int
	}{
		{Limit{Down: 800}, [2]int{100, 1000}},
		{Limit{Up: 800}, [2]int{1000, 100}},
		{Limit{Up: 800, Down: 1600}, [2]int{200, 100}},
		{Limit{Up: 800, Down: 800, Total: 1200}, [2]int{75, 75}},
	} {
		r := newPacer(tc.limit)
		var n [2]int
		start := time.Now()
		for i := 0; i < 1000; i++ {
			now := start.Add(time.Duration(i) * time.Millisecond)
			for j := 0; j < 2; j++ {
				k := (i + j) % 2
				if r.admit(now, k, 1000) <= 0 {
					n[k]++
				}
			}
		}
		t.Log(tc.limit, n)
		for i, v := range n {
			if v < tc.want[i]-2 || v > tc.want[i]+2 {
				t.Errorf("%v: %v", tc, n)
			}
		}
	}
}

func TestWindowsOwners(t *testing.T) {
	rows := []capture.ConnRow{
		{Proto: capture.TCP, Local: netip.MustParseAddrPort("10.0.0.1:5001"), State: 5, PID: 12},
		{Proto: capture.TCP, Local: netip.MustParseAddrPort("10.0.0.1:5002"), State: 5, PID: 13},
		{Proto: capture.UDP, Local: netip.MustParseAddrPort("[::]:5003"), PID: 12},
		{Proto: capture.UDP, Local: netip.MustParseAddrPort("[::]:5003"), PID: 13},
		{Proto: capture.UDP, Local: netip.MustParseAddrPort("[::]:5004"), PID: 14},
	}
	f := socketFilter(rows, map[int]string{12: "a", 13: "b", 14: "A"}, "a")
	if !strings.Contains(f, "5001") || !strings.Contains(f, "5004") || strings.Contains(f, "5002") || strings.Contains(f, "5003") {
		t.Fatal(f)
	}
}

// Explicit opt-in on a disposable elevated Windows runner. Windows reports
// localhost packets as outbound. Test two real sockets sharing one budget.
func TestDivertLoopback(t *testing.T) {
	dir := os.Getenv("PACKETTRAIL_TEST_DIVERT")
	if dir == "" {
		t.Skip("requires isolated Windows runner")
	}
	api, err := loadDivert(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []Limit{{Up: 1000}, {Total: 1000}} {
		dst, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
		if err != nil {
			t.Fatal(err)
		}
		defer dst.Close()
		var senders []*net.UDPConn
		var rows []capture.ConnRow
		for i := 0; i < 2; i++ {
			c, err := net.DialUDP("udp4", nil, dst.LocalAddr().(*net.UDPAddr))
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			senders = append(senders, c)
			rows = append(rows, capture.ConnRow{Proto: capture.UDP, PID: 12, Local: c.LocalAddr().(*net.UDPAddr).AddrPort()})
		}
		filter := strings.Replace(socketFilter(rows, map[int]string{12: "test"}, "test"), "!loopback", "loopback", 1)
		pipe, err := api.start(filter, newPacer(tc))
		if err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		for i := 0; i < 200; i++ {
			if _, err := senders[i%2].Write(make([]byte, 972)); err != nil {
				t.Fatal(err)
			}
		}
		dst.SetReadDeadline(start.Add(6 * time.Second))
		for i := 0; i < 200; i++ {
			if _, _, err := dst.ReadFromUDP(make([]byte, 1100)); err != nil {
				pipe.stop()
				t.Fatal(i, err)
			}
		}
		elapsed := time.Since(start)
		pipe.stop()
		t.Logf("%+v received %.0f kbps", tc, 1600/elapsed.Seconds())
		if elapsed < 1400*time.Millisecond || elapsed > 2400*time.Millisecond {
			t.Error(elapsed)
		}
	}
}
