package shaper

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// RunHelper is the part that runs as root. It connects to the socket of the
// PacketTrail that asked for it, applies the limits it is sent, and removes
// everything again when that connection ends, however PacketTrail stopped.
func RunHelper(socket string) error {
	if os.Geteuid() != 0 {
		return errors.New("the limit helper needs administrator rights")
	}
	// The anchor and pipe numbers are system-wide. Hold the lock through
	// cleanup so another app instance cannot clear an active session.
	lock, err := lockHelper("/var/run/packettrail-shaper.lock")
	if err != nil {
		return err
	}
	defer lock.Close()
	conn, err := net.DialTimeout("unix", socket, 5*time.Second)
	if err != nil {
		return err
	}
	defer conn.Close()
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() { <-sig; conn.Close() }()
	return serve(conn, &applier{run: runTool})
}

func lockHelper(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, fmt.Errorf("cannot reserve the PacketTrail bandwidth helper: %w", err)
	}
	return f, nil
}

func serve(conn io.ReadWriter, a *applier) error {
	// Clear what a killed helper may have left behind.
	if err := a.clear(); err != nil {
		return err
	}
	defer a.clear()
	sc := bufio.NewScanner(conn)
	sc.Buffer(make([]byte, 64<<10), 16<<20)
	enc := json.NewEncoder(conn)
	for sc.Scan() {
		var req request
		if err := json.Unmarshal(sc.Bytes(), &req); err != nil {
			return err
		}
		out := reply{Seq: req.Seq}
		p, err := build(req)
		if err == nil {
			err = a.apply(p)
		}
		if err != nil {
			out.Error = err.Error()
		}
		if err := enc.Encode(out); err != nil {
			return err
		}
	}
	return nil
}

type applier struct {
	run   func(stdin, name string, args ...string) (string, error)
	pipes map[int]uint64
	rules string
	token string
}

var tokenLine = regexp.MustCompile(`(?m)^Token\s*:\s*(\d+)`)
var pipeLine = regexp.MustCompile(`(?m)^[ \t]*(\d+):`)

func (a *applier) apply(p plan) error {
	if len(p.pipes) == 0 {
		return a.clear()
	}
	ids := make([]int, 0, len(p.pipes))
	for id := range p.pipes {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	// Never reconfigure an existing pipe owned by another program.
	for _, id := range ids {
		if _, ours := a.pipes[id]; ours {
			continue
		}
		out, err := a.run("", "/usr/sbin/dnctl", "pipe", "show")
		if err != nil {
			return err
		}
		for _, match := range pipeLine.FindAllStringSubmatch(out, -1) {
			n, _ := strconv.Atoi(match[1])
			if _, requested := p.pipes[n]; requested && a.pipes[n] == 0 {
				return fmt.Errorf("bandwidth pipe %d is already in use", n)
			}
		}
		break
	}
	if a.pipes == nil {
		a.pipes = map[int]uint64{}
	}
	for _, id := range ids {
		if a.pipes[id] == p.pipes[id] {
			continue
		}
		if _, err := a.run("", "/usr/sbin/dnctl", pipeArgs(id, p.pipes[id])...); err != nil {
			return err
		}
		a.pipes[id] = p.pipes[id]
	}
	if a.rules != p.rules {
		if err := a.load(p.rules); err != nil {
			return err
		}
	}
	if a.token == "" {
		// -E counts references, so a firewall that is already on stays on
		// after the token is given back.
		out, err := a.run("", "/sbin/pfctl", "-E")
		if err != nil {
			return err
		}
		m := tokenLine.FindStringSubmatch(out)
		if m == nil {
			return errors.New("macOS did not confirm that its packet filter is on")
		}
		a.token = m[1]
	}
	// Only after no rule points at them any more.
	for id := range a.pipes {
		if _, keep := p.pipes[id]; !keep {
			if _, err := a.run("", "/usr/sbin/dnctl", "pipe", "delete", strconv.Itoa(id)); err != nil {
				return err
			}
			delete(a.pipes, id)
		}
	}
	return nil
}

func (a *applier) load(rules string) error {
	if _, err := a.run(rules, "/sbin/pfctl", "-a", anchor, "-f", "-"); err != nil {
		return err
	}
	a.rules = rules
	return nil
}

func (a *applier) clear() error {
	err := a.load("")
	for id := range a.pipes {
		_, e := a.run("", "/usr/sbin/dnctl", "pipe", "delete", strconv.Itoa(id))
		err = errors.Join(err, e)
	}
	a.pipes = nil
	if a.token != "" {
		_, e := a.run("", "/sbin/pfctl", "-X", a.token)
		err = errors.Join(err, e)
		a.token = ""
	}
	return err
}

func runTool(stdin, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL=C"}
	cmd.Stdin = strings.NewReader(stdin)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Run(); err != nil {
		return out.String(), fmt.Errorf("%s: %w: %s", name, err, lastLine(out.String()))
	}
	return out.String(), nil
}

func lastLine(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}

// pipeArgs configures a pipe. The default queue of 50 packets is too short for
// downloads from distant servers: it drops packets in bursts and the app gets
// far less than its limit. Download pipes, the odd ones, hold 300 ms instead.
// Outgoing packets can be up to 64 KB, so for those 50 is plenty.
func pipeArgs(id int, kbps uint64) []string {
	args := []string{"pipe", strconv.Itoa(id), "config", "bw", strconv.FormatUint(kbps, 10) + "Kbit/s"}
	if (id-pipeBase)%2 == 1 {
		args = append(args, "queue", strconv.FormatUint(min(max(kbps*3/80, 75), 1000), 10)+"Kbytes")
	}
	return args
}
