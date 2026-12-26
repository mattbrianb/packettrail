//go:build darwin

package sysmon

import "golang.org/x/sys/unix"

func startMicros(k *unix.KinfoProc) uint64 {
	t := k.Proc.P_starttime
	return uint64(t.Sec)*1e6 + uint64(t.Usec)
}

// ProcessCreated identifies one run of a PID: its start time in microseconds.
func ProcessCreated(pid int) (uint64, error) {
	k, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil {
		return 0, err
	}
	if int(k.Proc.P_pid) != pid {
		return 0, unix.ESRCH
	}
	return startMicros(k), nil
}

// startTimes reads the start time of every process in one call.
func startTimes() map[int]uint64 {
	all, err := unix.SysctlKinfoProcSlice("kern.proc.all")
	if err != nil {
		return nil
	}
	out := make(map[int]uint64, len(all))
	for i := range all {
		out[int(all[i].Proc.P_pid)] = startMicros(&all[i])
	}
	return out
}
