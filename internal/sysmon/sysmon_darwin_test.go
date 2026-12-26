//go:build darwin

package sysmon

import (
	"os/exec"
	"slices"
	"strings"
	"testing"
)

// Finder is a regular application whenever a user is logged in, so it must be
// listed. Without a desktop session there is nothing to check.
func TestDesktopAppsQueryFindsFinder(t *testing.T) {
	out, err := exec.Command("/usr/bin/pgrep", "-x", "Finder").Output()
	if err != nil {
		t.Skip("Finder is not running")
	}
	finder := strings.Fields(string(out))
	pids := strings.Fields(run("/usr/bin/osascript", "-l", "JavaScript", "-e", desktopAppsQuery))
	if !slices.ContainsFunc(finder, func(pid string) bool { return slices.Contains(pids, pid) }) {
		t.Fatalf("Finder (PID %v) is missing from the desktop applications %v", finder, pids)
	}
}
