package web

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

func applyUploadLimit(ctx context.Context, action, name, path string, bits uint64) (uint64, error) {

	script := "$ErrorActionPreference='Stop'\n" +
		"$n=$env:PACKETTRAIL_QOS_NAME\n" +
		"$policy=Get-NetQosPolicy -PolicyStore ActiveStore | Where-Object Name -CEQ $n\n" +
		"if ($env:PACKETTRAIL_QOS_ACTION -eq 'set') {\n" +
		"$rate=[UInt64]$env:PACKETTRAIL_QOS_RATE\n" +
		"if ($rate -eq 0) { if ($policy) { Remove-NetQosPolicy -Name $n -PolicyStore ActiveStore -Confirm:$false } }\n" +
		"elseif ($policy) { Set-NetQosPolicy -Name $n -PolicyStore ActiveStore -ThrottleRateActionBitsPerSecond $rate }\n" +
		"else { New-NetQosPolicy -Name $n -PolicyStore ActiveStore -AppPathNameMatchCondition $env:PACKETTRAIL_QOS_EXE -ThrottleRateActionBitsPerSecond $rate | Out-Null }\n" +
		"$policy=Get-NetQosPolicy -PolicyStore ActiveStore | Where-Object Name -CEQ $n\n" +
		"}\n" +
		"if ($policy) { [Console]::WriteLine([UInt64]$policy.ThrottleRateAction) } else { [Console]::WriteLine(0) }"
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return 0, err
	}
	bin := filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.CommandContext(ctx, bin, "-NoProfile", "-NonInteractive", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	cmd.Env = append(os.Environ(), "PACKETTRAIL_QOS_ACTION="+action, "PACKETTRAIL_QOS_NAME="+name,
		"PACKETTRAIL_QOS_RATE="+strconv.FormatUint(bits, 10), "PACKETTRAIL_QOS_EXE="+path)
	output, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return 0, ctx.Err()
	}
	if err != nil {
		message := strings.TrimSpace(string(output))
		if len(message) > 420 {
			message = message[:420]
		}
		return 0, fmt.Errorf("%w: %s", err, message)
	}
	return strconv.ParseUint(strings.TrimSpace(string(output)), 10, 64)
}
