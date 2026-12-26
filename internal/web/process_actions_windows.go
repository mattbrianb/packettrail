//go:build windows

package web

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strconv"
	"unsafe"

	"golang.org/x/sys/windows"
)

var isProcessCritical = windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessCritical")

func (s *Server) registerProcessActions(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/system/end-process", s.endProcess)
}

func (s *Server) endProcess(w http.ResponseWriter, r *http.Request) {
	if s.opts.System == nil || s.opts.HostName != "" {
		writeErr(w, 403, "End process is available in live Windows capture.")
		return
	}
	var target struct {
		PID     int    `json:"pid"`
		Created uint64 `json:"created,string"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&target); err != nil ||
		target.PID <= 4 || uint64(target.PID) > 0xffffffff || target.PID == os.Getpid() || target.Created == 0 {
		writeErr(w, 400, "Choose an individual process other than PacketTrail or Windows System.")
		return
	}
	if snap := s.opts.System.Latest(); snap != nil {
		for _, process := range snap.Procs {
			if process.PID == target.PID && process.Created == target.Created {
				if err := endWindowsProcess(uint32(target.PID), target.Created); err != nil {
					writeErr(w, 409, err.Error())
				} else {
					writeJSON(w, map[string]int{"pid": target.PID})
				}
				return
			}
		}
	}
	writeErr(w, 409, "That process has exited or changed. Refresh the list and try again.")
}

func endWindowsProcess(pid uint32, expectedCreation uint64) error {
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_TERMINATE, false, pid)
	if err != nil {
		if errors.Is(err, windows.ERROR_ACCESS_DENIED) {
			return errors.New("Windows denied access to PID " + strconv.FormatUint(uint64(pid), 10) + ". Protected processes or processes running with higher privileges may require additional permissions.")
		}
		return errors.New("Could not open the process. It may have already exited.")
	}
	defer windows.CloseHandle(handle)
	var created, exited, kernel, user windows.Filetime
	if windows.GetProcessTimes(handle, &created, &exited, &kernel, &user) != nil ||
		uint64(created.HighDateTime)<<32|uint64(created.LowDateTime) != expectedCreation {
		return errors.New("That process has exited or changed. Refresh the list and try again.")
	}
	if err := isProcessCritical.Find(); err != nil {
		return errors.New("Could not check whether this is a critical Windows process.")
	}
	var critical uint32
	ok, _, _ := isProcessCritical.Call(uintptr(handle), uintptr(unsafe.Pointer(&critical)))
	if ok == 0 || critical != 0 {
		return errors.New("Windows identifies this process as critical or could not check its status.")
	}
	if err := windows.TerminateProcess(handle, 1); err != nil {
		return errors.New("Windows could not end the process. It may have already exited or be protected.")
	}
	return nil
}
