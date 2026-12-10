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

	script := "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n" +
		"$n=$env:PACKETTRAIL_QOS_NAME\n" +
		"$policy=Get-NetQosPolicy -PolicyStore ActiveStore | Where-Object Name -EQ $n\n" +
		"if ($env:PACKETTRAIL_QOS_ACTION -eq 'set') {\n" +
		"$rate=[UInt64]$env:PACKETTRAIL_QOS_RATE\n" +
		"if ($rate -eq 0) { if ($policy) { Remove-NetQosPolicy -Name $n -PolicyStore ActiveStore -Confirm:$false } }\n" +
		"elseif ($policy) { Set-NetQosPolicy -Name $n -PolicyStore ActiveStore -ThrottleRateActionBitsPerSecond $rate }\n" +
		"else { try { New-NetQosPolicy -Name $n -PolicyStore ActiveStore -AppPathNameMatchCondition $env:PACKETTRAIL_QOS_EXE -ThrottleRateActionBitsPerSecond $rate | Out-Null } catch { if ($_.Exception.Message -notmatch 'already exists' -and $_.Exception.NativeErrorCode -ne 'AlreadyExists') { throw }; Set-NetQosPolicy -Name $n -PolicyStore ActiveStore -ThrottleRateActionBitsPerSecond $rate } }\n" +
		"$policy=Get-NetQosPolicy -PolicyStore ActiveStore | Where-Object Name -EQ $n\n" +
		"}\n" +
		"if ($policy) { [Console]::WriteLine([UInt64]$policy.ThrottleRateAction) } else { [Console]::WriteLine(0) }"
	output, err := runQoS(ctx, script, action, name, path, bits)
	if err != nil {
		return 0, err
	}
	return strconv.ParseUint(strings.TrimSpace(string(output)), 10, 64)
}

func runQoS(ctx context.Context, script, action, name, path string, bits uint64) ([]byte, error) {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return nil, err
	}
	bin := filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.CommandContext(ctx, bin, "-NoProfile", "-NonInteractive", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	cmd.Env = append(os.Environ(), "PACKETTRAIL_QOS_ACTION="+action, "PACKETTRAIL_QOS_NAME="+name,
		"PACKETTRAIL_QOS_RATE="+strconv.FormatUint(bits, 10), "PACKETTRAIL_QOS_EXE="+path)
	output, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		message, _, _ := strings.Cut(strings.TrimSpace(string(output)), "\n")
		message = strings.TrimSpace(message)
		if len(message) > 420 {
			message = message[:420]
		}
		return nil, fmt.Errorf("%w: %s", err, message)
	}
	return output, nil
}

func previewLimits(ctx context.Context, action, id string) ([]byte, error) {
	script := "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n" +
		"$policies=Get-NetQosPolicy -PolicyStore ActiveStore | Where-Object {$_.Name -match '^PacketTrailPreview-[0-9a-f]{26}$'}\n" +
		"if ($env:PACKETTRAIL_QOS_ACTION -eq 'reset') { foreach ($p in $policies) { if (!$env:PACKETTRAIL_QOS_NAME -or $p.Name -eq $env:PACKETTRAIL_QOS_NAME) { Remove-NetQosPolicy -Name $p.Name -PolicyStore ActiveStore -Confirm:$false } } }\n" +
		"else { $items=@($policies | ForEach-Object { @{ id=$_.Name; path=[string]$_.AppPathNameMatchCondition; kbps=[UInt64]($_.ThrottleRateAction/1000) } }); ConvertTo-Json -InputObject $items -Compress }"
	return runQoS(ctx, script, action, id, "", 0)
}
