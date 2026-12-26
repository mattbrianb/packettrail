//go:build windows

package web

import (
	"golang.org/x/sys/windows"
	"os/exec"
	"syscall"
)

func hideIperfConsole(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
}
