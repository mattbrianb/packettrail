// Package shaper limits the bandwidth of single applications on macOS with
// the system's own packet filter (pf) and traffic shaper (dummynet).
//
// pf cannot match a process, so the rules name the remote endpoints an
// application uses. Later connections to the same endpoint are limited from
// their first packet; only the start of the first one can slip through while it
// is noticed. Other applications using the same endpoint are exempted.
package shaper

import (
	"errors"
	"fmt"
	"math"
	"net/netip"
	"strings"
	"time"

	"packettrail/internal/capture"
)

const (
	MinKbps = 10
	MaxKbps = 1_000_000
	MaxApps = 32

	maxConns   = 2000 // exact connections, in all
	maxRemotes = 500  // endpoints per application

	// The stock /etc/pf.conf evaluates every dummynet anchor below com.apple,
	// so the main rule set never has to be touched.
	anchor   = "com.apple/packettrail"
	pipeBase = 47100
)

// Limit holds rates in kbit/s. Zero means unlimited.
type Limit struct {
	Up    uint64 `json:"kbps"`
	Down  uint64 `json:"downKbps"`
	Total uint64 `json:"totalKbps"`
}

func (l Limit) IsZero() bool { return l == Limit{} }

func (l Limit) Validate() error {
	for _, v := range []uint64{l.Up, l.Down, l.Total} {
		if v != 0 && (v < MinKbps || v > MaxKbps) {
			return errors.New("Enter limits between 10 and 1,000,000 kbps, or leave them empty.")
		}
	}
	return nil
}

// Active is a limit in force, as listed in the dashboard.
type Active struct {
	ID   string `json:"id"` // application key
	App  string `json:"app"`
	Path string `json:"path"`
	Limit
}

// Endpoint is a remote address an application talks to.
type Endpoint struct {
	Proto capture.Proto  `json:"proto"`
	Addr  netip.AddrPort `json:"addr"`
}

// Entry is one application in a request to the helper. Slot picks its pipes.
type Entry struct {
	Slot    int        `json:"slot"`
	Limit   Limit      `json:"limit"`
	Remotes []Endpoint `json:"remotes"`
	// Conns are connections to an endpoint that another limited application
	// uses too, so the endpoint alone does not tell them apart.
	Conns []capture.Socket `json:"conns,omitempty"`
}

type request struct {
	Seq     uint64  `json:"seq"`
	Entries []Entry `json:"entries"`
	// Exempt are connections of applications without a limit to an endpoint
	// that a limited one uses.
	Exempt []capture.Socket `json:"exempt,omitempty"`
}

type reply struct {
	Seq   uint64 `json:"seq"`
	Error string `json:"error,omitempty"`
}

// shares divides a total between download and upload. Each direction has its own
// pipe, and the two rates never add up to more than the total. One pipe for both
// directions would be simpler, but on a real Mac it let through several times
// its rate.
type shares struct {
	up, down       uint64 // kbit/s now given to each direction; 0 before the first call
	upFull, dnFull bool   // directions that were using all of their share
	changed        time.Time
}

const (
	// Always left to the quieter direction, for acknowledgements and so that
	// a new transfer can be noticed.
	minShare = 0.05
	// The measured rates cover the last two whole seconds.
	settle = 3 * time.Second
)

// next returns the rates to apply, given the current traffic in kbit/s.
func (s *shares) next(l Limit, upNow, downNow float64, now time.Time) Limit {
	if l.Total == 0 {
		return l
	}
	upFull := s.up > 0 && upNow >= 0.7*float64(s.up)
	dnFull := s.down > 0 && downNow >= 0.7*float64(s.down)
	// Wait until the measurements reflect the last change, unless a direction
	// has only now run into its share.
	if s.up > 0 && now.Sub(s.changed) < settle && !(upFull && !s.upFull) && !(dnFull && !s.dnFull) {
		return Limit{Up: s.up, Down: s.down}
	}
	total := float64(l.Total)
	need := func(rate float64) float64 { return min(max(rate*1.25, total*minShare), total/2) }
	var up float64
	switch {
	case upFull && !dnFull:
		up = total - need(downNow)
	case dnFull && !upFull:
		up = need(upNow)
	case upFull && dnFull:
		up = total / 2
	default: // room for both: what each uses, plus half of the rest
		u, d := max(upNow*1.25, total*minShare), max(downNow*1.25, total*minShare)
		if u+d < total {
			up = u + (total-u-d)/2
		} else {
			up = total * u / (u + d)
		}
	}
	// Steps of a twentieth, so small changes do not reconfigure the pipes.
	up = total * min(max(math.Round(up/total*20)/20, minShare), 1-minShare)
	if l.Up > 0 {
		up = min(up, float64(l.Up))
	}
	down := total - up
	if l.Down > 0 && down > float64(l.Down) {
		down = float64(l.Down)
		up = total - down
		if l.Up > 0 {
			up = min(up, float64(l.Up))
		}
	}
	u, d := max(uint64(up), 1), max(uint64(down), 1)
	s.upFull, s.dnFull = upFull, dnFull
	if u != s.up || d != s.down {
		s.up, s.down, s.changed = u, d, now
	}
	return Limit{Up: u, Down: d}
}

// plan is what the helper loads: a rate per pipe and the anchor's rules.
type plan struct {
	pipes map[int]uint64
	rules string
}

// build turns a request into a plan. It is the only place rule text is made, and
// everything in it comes from parsed addresses and numbers. The first matching
// rule wins, so exact connections come before endpoints.
func build(req request) (plan, error) {
	p := plan{pipes: map[int]uint64{}}
	if len(req.Entries) > MaxApps {
		return p, fmt.Errorf("too many limits (at most %d)", MaxApps)
	}
	var exact, broad strings.Builder
	used := map[int]bool{}
	conns := 0
	for _, e := range req.Entries {
		if e.Slot < 0 || e.Slot >= MaxApps || used[e.Slot] {
			return p, errors.New("invalid slot")
		}
		used[e.Slot] = true
		// Totals arrive already divided between the directions.
		if e.Limit.Up > MaxKbps || e.Limit.Down > MaxKbps || e.Limit.Total != 0 {
			return p, errors.New("invalid rate")
		}
		upTo, downTo := "", ""
		first := pipeBase + 2*e.Slot
		if e.Limit.Up > 0 {
			p.pipes[first] = e.Limit.Up
			upTo = fmt.Sprintf(" pipe %d", first)
		}
		if e.Limit.Down > 0 {
			p.pipes[first+1] = e.Limit.Down
			downTo = fmt.Sprintf(" pipe %d", first+1)
		}
		for _, c := range e.Conns {
			if conns++; conns <= maxConns {
				connRules(&exact, c, upTo, downTo)
			}
		}
		for i, r := range e.Remotes {
			if i == maxRemotes {
				break
			}
			fam, proto, ok := family(r.Proto, r.Addr)
			if !ok {
				continue
			}
			at := fmt.Sprintf("%s port %d", r.Addr.Addr(), r.Addr.Port())
			if upTo != "" {
				fmt.Fprintf(&broad, "dummynet out quick %s proto %s from any to %s%s\n", fam, proto, at, upTo)
			}
			if downTo != "" {
				fmt.Fprintf(&broad, "dummynet in quick %s proto %s from %s to any%s\n", fam, proto, at, downTo)
			}
		}
	}
	for _, c := range req.Exempt {
		if conns++; conns <= maxConns {
			connRules(&exact, c, "", "")
		}
	}
	p.rules = exact.String() + broad.String()
	return p, nil
}

// connRules adds both directions of one connection. Without a pipe the packets
// are exempted.
func connRules(b *strings.Builder, c capture.Socket, up, down string) {
	fam, proto, ok := family(c.Proto, c.Remote)
	if !ok || !shapeable(c.Local) || c.Local.Addr().Is4() != c.Remote.Addr().Is4() {
		return
	}
	rule := func(dir string, from, to netip.AddrPort, pipe string) {
		verb := "dummynet"
		if pipe == "" {
			verb = "no dummynet"
		}
		fmt.Fprintf(b, "%s %s quick %s proto %s from %s port %d to %s port %d%s\n",
			verb, dir, fam, proto, from.Addr(), from.Port(), to.Addr(), to.Port(), pipe)
	}
	rule("out", c.Local, c.Remote, up)
	rule("in", c.Remote, c.Local, down)
}

func family(p capture.Proto, a netip.AddrPort) (fam, proto string, ok bool) {
	if !shapeable(a) || a.Addr().Is4In6() || a.Addr().Zone() != "" {
		return "", "", false
	}
	switch p {
	case capture.TCP:
		proto = "tcp"
	case capture.UDP:
		proto = "udp"
	default:
		return "", "", false
	}
	if a.Addr().Is4() {
		return "inet", proto, true
	}
	return "inet6", proto, true
}

func shapeable(a netip.AddrPort) bool {
	return a.IsValid() && a.Port() != 0 && !a.Addr().IsLoopback() && !a.Addr().IsUnspecified()
}
