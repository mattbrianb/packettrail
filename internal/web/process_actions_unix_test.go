//go:build darwin || linux

package web

import (
	"io"
	"os/exec"
	"syscall"
	"testing"
	"time"

	"packettrail/internal/sysmon"
)

func startSleep(t *testing.T) (*exec.Cmd, uint64) {
	t.Helper()
	cmd := exec.Command("sleep", "60")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill() })
	created, err := sysmon.ProcessCreated(cmd.Process.Pid)
	if err != nil || created == 0 {
		t.Fatalf("start time of PID %d: %d, %v", cmd.Process.Pid, created, err)
	}
	return cmd, created
}

func signalled(t *testing.T, cmd *exec.Cmd) syscall.Signal {
	t.Helper()
	done := make(chan struct{})
	go func() { cmd.Wait(); close(done) }()
	select {
	case <-done:
		return cmd.ProcessState.Sys().(syscall.WaitStatus).Signal()
	case <-time.After(5 * time.Second):
		t.Fatal("the process is still running")
		return 0
	}
}

func TestEndUnixProcess(t *testing.T) {
	cmd, created := startSleep(t)
	if err := endUnixProcess(cmd.Process.Pid, created+1, false); err != errProcessChanged {
		t.Fatalf("a reused PID must be refused, got %v", err)
	}
	if err := cmd.Process.Signal(syscall.Signal(0)); err != nil {
		t.Fatalf("the refused request touched the process: %v", err)
	}
	if err := endUnixProcess(cmd.Process.Pid, created, false); err != nil {
		t.Fatal(err)
	}
	if got := signalled(t, cmd); got != syscall.SIGTERM {
		t.Fatalf("ended by %v, want SIGTERM", got)
	}
}

func TestForceEndUnixProcess(t *testing.T) {
	cmd := exec.Command("/bin/sh", "-c", "trap '' TERM; echo ready; while :; do sleep 1; done")
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill() })
	if _, err := io.ReadFull(out, make([]byte, len("ready\n"))); err != nil { // the trap is installed
		t.Fatal(err)
	}
	created, err := sysmon.ProcessCreated(cmd.Process.Pid)
	if err != nil {
		t.Fatal(err)
	}
	for _, force := range []bool{false, true} {
		if err := endUnixProcess(cmd.Process.Pid, created, force); err != nil {
			t.Fatal(err)
		}
	}
	// Ending by SIGKILL shows that it ignored the earlier SIGTERM.
	if got := signalled(t, cmd); got != syscall.SIGKILL {
		t.Fatalf("ended by %v, want SIGKILL", got)
	}
}
