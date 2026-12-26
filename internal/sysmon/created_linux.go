//go:build linux

package sysmon

import (
	"os"
	"strconv"
)

// ProcessCreated identifies one run of a PID: its start time in clock ticks
// since boot.
func ProcessCreated(pid int) (uint64, error) {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return 0, err
	}
	st, ok := parsePidStat(string(b))
	if !ok {
		return 0, os.ErrInvalid
	}
	return st.start, nil
}
