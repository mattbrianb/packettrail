package shaper

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Only load the release's verified x64 binaries, beside the executable.
// No driver handle or packet interception until a user sets a limit.
type divertAPI struct{ open, recv, send, shutdown, close *windows.Proc }

func loadDivert(dir string) (*divertAPI, error) {
	for name, want := range map[string]string{
		"WinDivert.dll":   "c1e060ee19444a259b2162f8af0f3fe8c4428a1c6f694dce20de194ac8d7d9a2",
		"WinDivert64.sys": "8da085332782708d8767bcace5327a6ec7283c17cfb85e40b03cd2323a90ddc2",
	} {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || fmt.Sprintf("%x", sha256.Sum256(b)) != want {
			return nil, fmt.Errorf("Missing or invalid %s. Use the complete Windows package.", name)
		}
	}
	dll, err := windows.LoadDLL(filepath.Join(dir, "WinDivert.dll"))
	if err != nil {
		return nil, err
	}
	d := new(divertAPI)
	for name, p := range map[string]**windows.Proc{"Open": &d.open, "Recv": &d.recv, "Send": &d.send, "Shutdown": &d.shutdown, "Close": &d.close} {
		*p, err = dll.FindProc("WinDivert" + name)
		if err != nil {
			dll.Release()
			return nil, err
		}
	}
	return d, nil
}

type packet struct {
	addr [10]uint64 // 80-byte WINDIVERT_ADDRESS
	data []byte
}

func (p *packet) outbound() bool { return p.addr[1]&(1<<17) != 0 }

type divertPipe struct {
	api    *divertAPI
	h      uintptr
	filter string
	done   chan struct{}
	wg     sync.WaitGroup
	failed atomic.Bool
}

func (d *divertAPI) start(filter string, rate *pacer) (*divertPipe, error) {
	b, err := windows.BytePtrFromString(filter)
	if err != nil {
		return nil, err
	}
	h, _, err := d.open.Call(uintptr(unsafe.Pointer(b)), 0, 0, 0)
	if h == ^uintptr(0) {
		return nil, fmt.Errorf("Windows could not open WinDivert: %w", err)
	}
	p := &divertPipe{api: d, h: h, filter: filter, done: make(chan struct{})}
	p.wg.Add(1)
	go p.receive(rate)
	return p, nil
}
func (p *divertPipe) stop() {
	close(p.done)
	p.api.shutdown.Call(p.h, 1) // stop reception, allow queued sends
	p.wg.Wait()
	p.api.close.Call(p.h)
}
func (p *divertPipe) inject(pkt *packet) {
	ok, _, err := p.api.send.Call(p.h, uintptr(unsafe.Pointer(&pkt.data[0])), uintptr(len(pkt.data)), 0, uintptr(unsafe.Pointer(&pkt.addr)))
	if ok == 0 && !errors.Is(err, windows.ERROR_HOST_UNREACHABLE) && !errors.Is(err, windows.ERROR_NETWORK_UNREACHABLE) {
		p.failed.Store(true)
	}
}

func (p *divertPipe) receive(rate *pacer) {
	defer p.wg.Done()
	var q [2]chan packet
	for i := range q {
		q[i] = make(chan packet, 256)
		p.wg.Add(1)
		go p.pump(rate, i, q[i])
		defer close(q[i])
	}
	buf := make([]byte, 65575)
	for {
		var pkt packet
		var n uint32
		ok, _, _ := p.api.recv.Call(p.h, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), uintptr(unsafe.Pointer(&n)), uintptr(unsafe.Pointer(&pkt.addr)))
		if ok == 0 || n == 0 {
			p.failed.Store(true)
			return
		}
		pkt.data = buf[:n]
		i := 0
		if pkt.outbound() {
			i = 1
		}
		if rate.bps[i] == 0 && rate.bps[2] == 0 {
			p.inject(&pkt)
			continue
		}
		pkt.data = append([]byte(nil), pkt.data...)
		// Bound memory and latency even for a sender ignoring congestion.
		select {
		case q[i] <- pkt:
		default:
		}
	}
}

func (p *divertPipe) pump(rate *pacer, i int, q <-chan packet) {
	defer p.wg.Done()
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	for pkt := range q {
		for {
			delay := rate.admit(time.Now(), i, len(pkt.data))
			if delay <= 0 {
				break
			}
			timer.Reset(delay)
			select {
			case <-timer.C:
				continue
			case <-p.done:
			}
			break
		}
		p.inject(&pkt)
	}
}

// Two independent queues share a third clock. Waiting for one direction
// never reserves capacity on the shared clock until a packet can be sent.
type pacer struct {
	mu   sync.Mutex
	bps  [3]uint64
	next [3]time.Time
}

func newPacer(l Limit) *pacer {
	return &pacer{bps: [3]uint64{l.Down * 1000, l.Up * 1000, l.Total * 1000}}
}
func (r *pacer) admit(now time.Time, i, n int) time.Duration {
	r.mu.Lock()
	defer r.mu.Unlock()
	wait := max(r.next[i].Sub(now), r.next[2].Sub(now))
	if wait > 0 {
		return wait
	}
	for _, j := range [2]int{i, 2} {
		if r.bps[j] == 0 {
			continue
		}
		// Permit 2ms of clock catch-up on Windows, never a large idle burst.
		if r.next[j].Before(now.Add(-2 * time.Millisecond)) {
			r.next[j] = now.Add(-2 * time.Millisecond)
		}
		r.next[j] = r.next[j].Add(time.Duration(uint64(n) * 8 * uint64(time.Second) / r.bps[j]))
	}
	return 0
}
