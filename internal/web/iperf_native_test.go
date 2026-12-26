package web

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"strconv"
	"testing"
	"time"
)

func TestNativeIperfCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := iperfNative(ctx, "127.0.0.1", 5201, "upload", func(map[string]any) {})
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestNativeIperfInterop(t *testing.T) {
	path := os.Getenv("PACKETTRAIL_IPERF3_TEST_SERVER")
	if path == "" {
		t.Skip("set PACKETTRAIL_IPERF3_TEST_SERVER to a reference iperf3 executable")
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "-s", "-B", "127.0.0.1", "-p", strconv.Itoa(port))
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cancel(); cmd.Wait() }()
	time.Sleep(600 * time.Millisecond)
	for _, phase := range []string{"download", "upload"} {
		var progress int64
		m, err := iperfMeasure(ctx, "", "127.0.0.1", port, phase, func(event map[string]any) {
			if n, ok := event["bytes"].(int64); ok && event["phase"] == phase {
				progress = n
			}
		})
		t.Log(phase, m, progress)
		if err != nil || m.BitsPerSecond <= 0 || m.Bytes <= 0 || m.Seconds < 9 || progress <= 0 {
			t.Fatalf("%s failed: %v", phase, err)
		}
	}
}
