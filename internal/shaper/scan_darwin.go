package shaper

import (
	"encoding/binary"
	"net/netip"
	"sync"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"

	"packettrail/internal/capture"
)

// nettop takes too long to start for limits: a connection can move megabytes
// before the next run. libproc lists the sockets of a few processes in well
// under a millisecond, so new connections are seen while they are being set up.
// It only shows this user's processes; nettop still covers the others.

// Offsets in struct socket_fdinfo, <sys/proc_info.h>. The same on both CPUs.
const (
	sockInfoSize = 792
	offProtocol  = 180
	offKind      = 256
	offFport     = 264
	offLport     = 268
	offVflag     = 288
	offFaddr     = 296
	offLaddr     = 312

	pidListFDs   = 1
	fdSocketInfo = 3
	fdTypeSocket = 2
)

var libproc struct {
	once    sync.Once
	ok      bool
	allPIDs func(buf unsafe.Pointer, size int32) int32
	pidPath func(pid int32, buf unsafe.Pointer, size uint32) int32
	pidInfo func(pid, flavor int32, arg uint64, buf unsafe.Pointer, size int32) int32
	fdInfo  func(pid, fd, flavor int32, buf unsafe.Pointer, size int32) int32
}

func loadLibproc() bool {
	libproc.once.Do(func() {
		defer func() { recover() }() // a missing symbol panics; nettop still works
		lib, err := purego.Dlopen("/usr/lib/libproc.dylib", purego.RTLD_LAZY|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		purego.RegisterLibFunc(&libproc.allPIDs, lib, "proc_listallpids")
		purego.RegisterLibFunc(&libproc.pidPath, lib, "proc_pidpath")
		purego.RegisterLibFunc(&libproc.pidInfo, lib, "proc_pidinfo")
		purego.RegisterLibFunc(&libproc.fdInfo, lib, "proc_pidfdinfo")
		libproc.ok = true
	})
	return libproc.ok
}

type procEntry struct {
	key         string
	first, seen time.Time
}

type scanner struct {
	procs map[int32]*procEntry
	pids  []int32
	fds   []byte
	full  time.Time
}

// sockets returns the connected sockets of the given applications.
func (s *scanner) sockets(apps func(key string) bool, now time.Time) map[string][]capture.Socket {
	out := map[string][]capture.Socket{}
	if !loadLibproc() {
		return out
	}
	if s.procs == nil {
		s.procs, s.pids, s.fds = map[int32]*procEntry{}, make([]int32, 16384), make([]byte, 8*8192)
	}
	n := int(libproc.allPIDs(unsafe.Pointer(&s.pids[0]), int32(len(s.pids)*4)))
	refresh := now.Sub(s.full) > 5*time.Second
	if refresh {
		s.full = now
	}
	for _, pid := range s.pids[:min(max(n, 0), len(s.pids))] {
		p := s.procs[pid]
		if p == nil {
			p = &procEntry{first: now}
			s.procs[pid] = p
		}
		// A new process still has its parent's name until it calls exec.
		if refresh || now.Sub(p.first) < 2*time.Second {
			p.key = processKey(pid)
		}
		p.seen = now
		if p.key != "" && apps(p.key) {
			out[p.key] = s.appendSockets(out[p.key], pid)
		}
	}
	if refresh {
		for pid, p := range s.procs {
			if p.seen != now {
				delete(s.procs, pid)
			}
		}
	}
	return out
}

func processKey(pid int32) string {
	var b [4096]byte
	n := libproc.pidPath(pid, unsafe.Pointer(&b[0]), uint32(len(b)))
	if n <= 0 {
		return ""
	}
	return capture.PathKey(string(b[:n]))
}

func (s *scanner) appendSockets(out []capture.Socket, pid int32) []capture.Socket {
	n := int(libproc.pidInfo(pid, pidListFDs, 0, unsafe.Pointer(&s.fds[0]), int32(len(s.fds))))
	var info [sockInfoSize]byte
	for i := 0; i+8 <= n; i += 8 {
		if binary.NativeEndian.Uint32(s.fds[i+4:]) != fdTypeSocket {
			continue
		}
		fd := int32(binary.NativeEndian.Uint32(s.fds[i:]))
		if libproc.fdInfo(pid, fd, fdSocketInfo, unsafe.Pointer(&info[0]), sockInfoSize) != sockInfoSize {
			continue
		}
		if c, ok := parseSocket(info[:]); ok {
			out = append(out, c)
		}
	}
	return out
}

func parseSocket(b []byte) (capture.Socket, bool) {
	proto := capture.Proto(b[offProtocol])
	if kind := b[offKind]; (kind != 1 && kind != 2) || (proto != capture.TCP && proto != capture.UDP) {
		return capture.Socket{}, false
	}
	addr := func(off int) netip.Addr {
		if b[offVflag]&1 != 0 { // IPv4, in the last four bytes
			return netip.AddrFrom4([4]byte(b[off+12 : off+16]))
		}
		return netip.AddrFrom16([16]byte(b[off : off+16])).Unmap()
	}
	c := capture.Socket{Proto: proto,
		Local:  netip.AddrPortFrom(addr(offLaddr), binary.BigEndian.Uint16(b[offLport:])),
		Remote: netip.AddrPortFrom(addr(offFaddr), binary.BigEndian.Uint16(b[offFport:]))}
	return c, shapeable(c.Remote)
}
