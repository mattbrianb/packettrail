package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

type iperfMeasurement struct {
	BitsPerSecond float64 `json:"bits_per_second"`
	Seconds       float64 `json:"seconds"`
	Bytes         int64   `json:"bytes"`
}

func (s *Server) runIperfSpeedTest(ctx context.Context, host string, port int, send func(map[string]any)) {
	fail := func(message string) { send(map[string]any{"phase": "error", "message": message}) }
	path := s.opts.Iperf3Path
	if path == "" && runtime.GOOS == "windows" {
		if exe, err := os.Executable(); err == nil {
			bundled := filepath.Join(filepath.Dir(exe), "tools", "iperf3", "iperf3.exe")
			if info, err := os.Stat(bundled); err == nil && info.Mode().IsRegular() {
				path = bundled
			}
		}
	}
	if path == "" {
		var err error
		path, err = exec.LookPath("iperf3")
		if err != nil {
			fail("iperf3 is required for this server. Put iperf3 on PATH or launch PacketTrail with --iperf3 pointing to its executable.")
			return
		}
	}
	if !filepath.IsAbs(path) {
		fail("Configure iperf3 with an absolute executable path.")
		return
	}
	download, err := iperfMeasure(ctx, path, host, port, "download", send)
	if err != nil {
		fail("iperf3 download: " + err.Error())
		return
	}
	send(map[string]any{"phase": "upload", "downloadMbps": download.BitsPerSecond / 1e6, "downloadSeconds": download.Seconds})
	upload, err := iperfMeasure(ctx, path, host, port, "upload", send)
	if err != nil {
		fail("iperf3 upload: " + err.Error())
		return
	}
	send(map[string]any{"phase": "done", "uploadMbps": upload.BitsPerSecond / 1e6, "uploadSeconds": upload.Seconds})
}

func iperfMeasure(ctx context.Context, path, host string, port int, phase string, send func(map[string]any)) (iperfMeasurement, error) {
	send(map[string]any{"phase": phase})
	args := []string{"-c", host, "-p", strconv.Itoa(port), "-t", "10", "-i", "1", "-J", "--connect-timeout", "5000"}
	if phase == "download" {
		args = append(args, "-R")
	}
	cmd := exec.CommandContext(ctx, path, args...)
	hideIperfConsole(cmd)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	runErr := cmd.Run()
	var data struct {
		Error     string `json:"error"`
		Intervals []struct {
			Sum iperfMeasurement `json:"sum"`
		} `json:"intervals"`
		End struct {
			Received iperfMeasurement `json:"sum_received"`
		} `json:"end"`
	}
	decodeErr := json.Unmarshal(stdout.Bytes(), &data)
	if ctx.Err() != nil {
		return iperfMeasurement{}, ctx.Err()
	}
	if data.Error != "" {
		return iperfMeasurement{}, errors.New(strings.SplitN(data.Error, "\n", 2)[0])
	}
	if runErr != nil {
		return iperfMeasurement{}, fmt.Errorf("could not complete the connection to %s: %w", netipOrHostPort(host, port), runErr)
	}
	if decodeErr != nil || data.End.Received.Seconds <= 0 {
		return iperfMeasurement{}, errors.New("no TCP throughput result was returned")
	}
	var elapsed float64
	var bytesTransferred int64
	for _, interval := range data.Intervals {
		elapsed += interval.Sum.Seconds
		bytesTransferred += interval.Sum.Bytes
		send(map[string]any{"phase": phase, "bytes": bytesTransferred, "total": bytesTransferred, "mbps": interval.Sum.BitsPerSecond / 1e6, "seconds": elapsed, "duration": data.End.Received.Seconds})
	}
	return data.End.Received, nil
}

func netipOrHostPort(host string, port int) string {
	if ip, err := netip.ParseAddr(host); err == nil {
		return netip.AddrPortFrom(ip, uint16(port)).String()
	}
	return host + ":" + strconv.Itoa(port)
}
