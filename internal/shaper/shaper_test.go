package shaper

import (
	"maps"
	"net/netip"
	"strings"
	"testing"
	"time"

	"packettrail/internal/capture"
)

func sock(p capture.Proto, l, r string) capture.Socket {
	return capture.Socket{Proto: p, Local: netip.MustParseAddrPort(l), Remote: netip.MustParseAddrPort(r)}
}

var web4 = sock(capture.TCP, "192.0.2.10:50001", "198.51.100.1:443")

func end(p capture.Proto, a string) Endpoint { return Endpoint{p, netip.MustParseAddrPort(a)} }

func TestBuildDirections(t *testing.T) {
	out := "dummynet out quick inet proto tcp from any to 198.51.100.1 port 443 pipe 47104\n"
	in := "dummynet in quick inet proto tcp from 198.51.100.1 port 443 to any pipe 47105\n"
	for _, c := range []struct {
		name  string
		l     Limit
		rules string
		pipes map[int]uint64
	}{
		{"upload", Limit{Up: 500}, out, map[int]uint64{47104: 500}},
		{"download", Limit{Down: 700}, in, map[int]uint64{47105: 700}},
		{"both", Limit{Up: 500, Down: 700}, out + in, map[int]uint64{47104: 500, 47105: 700}},
	} {
		p, err := build(request{Entries: []Entry{{Slot: 2, Limit: c.l, Remotes: []Endpoint{end(capture.TCP, "198.51.100.1:443")}}}})
		if err != nil || p.rules != c.rules || !maps.Equal(p.pipes, c.pipes) {
			t.Fatalf("%s: %v %v\n%s", c.name, err, p.pipes, p.rules)
		}
	}
}

func TestBuildSharedEndpoint(t *testing.T) {
	other := sock(capture.TCP, "192.0.2.10:50002", "198.51.100.1:443")
	p, err := build(request{
		Entries: []Entry{{Limit: Limit{Down: 700}, Remotes: []Endpoint{end(capture.TCP, "198.51.100.1:443")}, Conns: []capture.Socket{web4}}},
		Exempt:  []capture.Socket{other},
	})
	want := `no dummynet out quick inet proto tcp from 192.0.2.10 port 50001 to 198.51.100.1 port 443
dummynet in quick inet proto tcp from 198.51.100.1 port 443 to 192.0.2.10 port 50001 pipe 47101
no dummynet out quick inet proto tcp from 192.0.2.10 port 50002 to 198.51.100.1 port 443
no dummynet in quick inet proto tcp from 198.51.100.1 port 443 to 192.0.2.10 port 50002
dummynet in quick inet proto tcp from 198.51.100.1 port 443 to any pipe 47101
`
	if err != nil || p.rules != want {
		t.Errorf("%v\n%s", err, p.rules)
	}
}

func TestBuildSkipsAndRejects(t *testing.T) {
	p, err := build(request{Entries: []Entry{{Limit: Limit{Up: 500}, Remotes: []Endpoint{
		end(capture.TCP, "127.0.0.1:6000"), end(capture.TCP, "[::1]:6000"), end(capture.TCP, "0.0.0.0:80"),
		end(capture.TCP, "198.51.100.1:0"), end(1, "198.51.100.1:2"), end(capture.TCP, "[fe80::1%en0]:443"), {},
	}, Conns: []capture.Socket{{Proto: capture.TCP}, sock(capture.TCP, "[2001:db8::1]:5", "198.51.100.1:443")}}}})
	if err != nil || p.rules != "" {
		t.Fatalf("%v %q", err, p.rules)
	}
	for _, e := range [][]Entry{
		{{Slot: -1}}, {{Slot: MaxApps}}, {{Slot: 1}, {Slot: 1}}, {{Limit: Limit{Up: MaxKbps + 1}}}, {{Limit: Limit{Total: 500}}}, make([]Entry, MaxApps+1),
	} {
		if _, err := build(request{Entries: e}); err == nil {
			t.Errorf("accepted %d entries, first %+v", len(e), e[0])
		}
	}
	many := make([]Endpoint, maxRemotes+50)
	for i := range many {
		many[i] = end(capture.TCP, "198.51.100.1:443")
	}
	p, _ = build(request{Entries: []Entry{{Limit: Limit{Up: 500}, Remotes: many}}})
	if n := strings.Count(p.rules, "\n"); n != maxRemotes {
		t.Errorf("%d rules", n)
	}
}

// simulate runs an app that wants the given rates against pipes that hold their
// rate, with the half-second refresh and two-second averages of the real thing.
// It returns the average rates over each phase.
func simulate(t *testing.T, l Limit, seconds int, phases [][2]float64) [][2]float64 {
	t.Helper()
	var s shares
	now := time.Unix(1000, 0)
	var hist [][2]float64
	var out [][2]float64
	changes := 0
	last := Limit{}
	for _, want := range phases {
		sum := [2]float64{}
		for range seconds * 2 {
			var up, down float64
			if n := len(hist); n >= 4 {
				for _, h := range hist[n-4:] {
					up, down = up+h[0]/4, down+h[1]/4
				}
			}
			got := s.next(l, up, down, now)
			if got.Total != 0 || got.Up == 0 || got.Down == 0 || got.Up+got.Down > l.Total ||
				(l.Up > 0 && got.Up > l.Up) || (l.Down > 0 && got.Down > l.Down) {
				t.Fatalf("%+v gave %+v", l, got)
			}
			if got != last {
				changes++
				last = got
			}
			h := [2]float64{min(want[0], float64(got.Up)), min(want[1], float64(got.Down))}
			hist = append(hist, h)
			sum[0], sum[1] = sum[0]+h[0], sum[1]+h[1]
			now = now.Add(500 * time.Millisecond)
		}
		n := float64(seconds * 2)
		out = append(out, [2]float64{sum[0] / n, sum[1] / n})
	}
	if changes > 5*len(phases) {
		t.Errorf("%+v: the pipes were changed %d times", l, changes)
	}
	return out
}

func TestTotalHoldsInSpeedTest(t *testing.T) {
	// Download first, a pause, then upload, as speed tests do.
	r := simulate(t, Limit{Total: 5000}, 15, [][2]float64{{0, 300000}, {0, 0}, {300000, 0}, {0, 300000}})
	t.Logf("download %.0f, upload %.0f, straight back to download %.0f kbit/s", r[0][1], r[2][0], r[3][1])
	for _, got := range []float64{r[0][1], r[2][0], r[3][1]} {
		if got > 5000 || got < 4000 {
			t.Errorf("got %.0f of 5000 kbit/s", got)
		}
	}
	// Both at once share it evenly.
	r = simulate(t, Limit{Total: 5000}, 30, [][2]float64{{300000, 300000}, {0, 300000}, {300000, 300000}})
	for _, i := range []int{0, 2} {
		if r[i][0] < 2000 || r[i][1] < 2000 {
			t.Errorf("one direction was starved: %v", r[i])
		}
	}
}

func TestTotalWithOtherLimits(t *testing.T) {
	for _, l := range []Limit{{Up: 300, Total: 1000}, {Down: 300, Total: 1000}, {Up: 800, Down: 900, Total: 1000}, {Up: 100, Down: 100, Total: 1000}, {Up: 5000, Total: 10}, {Total: MaxKbps}} {
		simulate(t, l, 20, [][2]float64{{0, 0}, {1e6, 0}, {0, 1e6}, {1e6, 1e6}, {100, 400}})
	}
	var s shares
	if l := (Limit{Up: 5, Down: 6}); s.next(l, 1, 1, time.Now()) != l {
		t.Error("changed limits without a total")
	}
}

func TestValidate(t *testing.T) {
	for _, l := range []Limit{{Up: 9}, {Down: MaxKbps + 1}, {Total: 1}} {
		if l.Validate() == nil {
			t.Errorf("accepted %+v", l)
		}
	}
	if err := (Limit{Down: 10, Total: MaxKbps}).Validate(); err != nil {
		t.Error(err)
	}
}
