//go:build darwin || linux

package web

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strconv"
	"strings"
	"syscall"

	"packettrail/internal/sysmon"
)

// Ending one of these logs the user out or stops the computer.
var protectedProcesses = map[string]bool{
	"kernel_task": true, "launchd": true, "WindowServer": true, "loginwindow": true,
	"init": true, "systemd": true, "systemd-logind": true, "gdm-session-worker": true,
	"gnome-shell": true, "kwin_wayland": true, "kwin_x11": true, "Xorg": true, "Xwayland": true,
}

func (s *Server) registerProcessActions(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/system/end-process", s.endProcess)
}

func (s *Server) endProcess(w http.ResponseWriter, r *http.Request) {
	if s.opts.System == nil || s.opts.HostName != "" {
		writeErr(w, 403, "End process is available in live capture.")
		return
	}
	var target struct {
		PID     int    `json:"pid"`
		Created uint64 `json:"created,string"`
		Force   bool   `json:"force"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&target); err != nil ||
		target.PID <= 1 || target.PID == os.Getpid() || target.Created == 0 {
		writeErr(w, 400, "Choose an individual process other than PacketTrail or the system itself.")
		return
	}
	if snap := s.opts.System.Latest(); snap != nil {
		for _, process := range snap.Procs {
			if process.PID != target.PID || process.Created != target.Created {
				continue
			}
			if protectedProcesses[process.Name] {
				writeErr(w, 409, process.Name+" keeps your session running, so PacketTrail will not end it.")
			} else if err := endUnixProcess(target.PID, target.Created, target.Force); err != nil {
				writeErr(w, 409, err.Error())
			} else {
				writeJSON(w, map[string]int{"pid": target.PID})
			}
			return
		}
	}
	writeErr(w, 409, errProcessChanged.Error())
}

var errProcessChanged = errors.New("That process has exited or changed. Refresh the list and try again.")

// endUnixProcess asks a process to quit (SIGTERM), or stops it at once (SIGKILL).
func endUnixProcess(pid int, expected uint64, force bool) error {
	// On Linux this holds a pidfd, so the PID cannot be reused between the
	// identity check and the signal.
	process, err := os.FindProcess(pid)
	if err != nil {
		return errProcessChanged
	}
	defer process.Release()
	if created, err := sysmon.ProcessCreated(pid); err != nil || created != expected {
		return errProcessChanged
	}
	signal := syscall.SIGTERM
	if force {
		signal = syscall.SIGKILL
	}
	switch err := process.Signal(signal); {
	case err == nil:
		return nil
	case errors.Is(err, syscall.EPERM):
		return errors.New("Permission denied for PID " + strconv.Itoa(pid) + ". It belongs to the system or another user.")
	case errors.Is(err, syscall.ESRCH), errors.Is(err, os.ErrProcessDone):
		return errProcessChanged
	default:
		return errors.New("Could not end the process: " + strings.TrimSpace(err.Error()))
	}
}
