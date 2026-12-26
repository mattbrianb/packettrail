package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	iperf3 "github.com/appshubcc/go-iperf3"
)

type iperfMeasurement struct {
	BitsPerSecond float64 `json:"bits_per_second"`
	Seconds       float64 `json:"seconds"`
	Bytes         int64   `json:"bytes"`
}

func (s *Server) runIperfSpeedTest(ctx context.Context, host string, port int, send func(map[string]any)) {
	fail := func(message string) { send(map[string]any{"phase": "error", "message": message}) }
	path := s.opts.Iperf3Path
	if path == "" && runtime.GOOS != "windows" {
		var err error
		path, err = exec.LookPath("iperf3")
		if err != nil {
			fail("iperf3 is required for this server. Put iperf3 on PATH or launch PacketTrail with --iperf3 pointing to its executable.")
			return
		}
	}
	if path != "" && !filepath.IsAbs(path) {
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

type iperfInterval struct {
	Sum iperfMeasurement `json:"sum"`
}

type iperfEnd struct {
	Received iperfMeasurement `json:"sum_received"`
}

const iperfSeconds = 10

// iperfMeasure runs one direction and reports every one-second interval as it
// happens. Clients older than iperf3 3.17 cannot stream JSON, so they report
// the elapsed time while running and their intervals at the end.
func iperfMeasure(ctx context.Context, path, host string, port int, phase string, send func(map[string]any)) (iperfMeasurement, error) {
	send(map[string]any{"phase": phase})
	if path == "" {
		return iperfNative(ctx, host, port, phase, send)
	}
	args := []string{"-c", host, "-p", strconv.Itoa(port), "-t", strconv.Itoa(iperfSeconds), "-i", "1", "--connect-timeout", "5000"}
	if phase == "download" {
		args = append(args, "-R")
	}
	result, unsupported, err := iperfStream(ctx, path, host, port, append(args, "--json-stream"), phase, send)
	if unsupported {
		return iperfBatch(ctx, path, host, port, append(args, "-J"), phase, send)
	}
	return result, err
}

func iperfReport(phase string, send func(map[string]any)) func(iperfMeasurement) {
	var elapsed float64
	var transferred int64
	return func(m iperfMeasurement) {
		elapsed += m.Seconds
		transferred += m.Bytes
		send(map[string]any{"phase": phase, "bytes": transferred, "total": transferred, "mbps": m.BitsPerSecond / 1e6, "seconds": elapsed, "duration": iperfSeconds})
	}
}

func iperfResult(ctx context.Context, message string, runErr error, received iperfMeasurement, host string, port int) (iperfMeasurement, error) {
	switch {
	case ctx.Err() != nil:
		return iperfMeasurement{}, ctx.Err()
	case message != "":
		return iperfMeasurement{}, errors.New(strings.SplitN(message, "\n", 2)[0])
	case runErr != nil:
		return iperfMeasurement{}, fmt.Errorf("could not complete the connection to %s: %w", netipOrHostPort(host, port), runErr)
	case received.Seconds <= 0:
		return iperfMeasurement{}, errors.New("no TCP throughput result was returned")
	}
	return received, nil
}

// iperfStream reads one JSON event per line. unsupported means the client
// rejected --json-stream before connecting.
func iperfStream(ctx context.Context, path, host string, port int, args []string, phase string, send func(map[string]any)) (result iperfMeasurement, unsupported bool, err error) {
	cmd := exec.CommandContext(ctx, path, args...)
	hideIperfConsole(cmd)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return result, false, err
	}
	if err := cmd.Start(); err != nil {
		return result, false, err
	}
	report := iperfReport(phase, send)
	var end iperfEnd
	message := ""
	events := 0
	decoder := json.NewDecoder(stdout)
	for {
		var event struct {
			Event string          `json:"event"`
			Data  json.RawMessage `json:"data"`
		}
		if decoder.Decode(&event) != nil {
			break
		}
		events++
		switch event.Event {
		case "interval":
			var interval iperfInterval
			if json.Unmarshal(event.Data, &interval) == nil && interval.Sum.Seconds > 0 {
				report(interval.Sum)
			}
		case "error":
			json.Unmarshal(event.Data, &message)
		case "end":
			json.Unmarshal(event.Data, &end)
		}
	}
	io.Copy(io.Discard, stdout) // let the client exit if its output was not JSON
	runErr := cmd.Wait()
	if runErr != nil && events == 0 && ctx.Err() == nil && strings.Contains(stderr.String(), "json-stream") {
		return result, true, nil
	}
	result, err = iperfResult(ctx, message, runErr, end.Received, host, port)
	return result, false, err
}

func iperfBatch(ctx context.Context, path, host string, port int, args []string, phase string, send func(map[string]any)) (iperfMeasurement, error) {
	cmd := exec.CommandContext(ctx, path, args...)
	hideIperfConsole(cmd)
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	stop, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for seconds := 1; ; seconds++ {
			select {
			case <-stop:
				return
			case <-ticker.C:
				send(map[string]any{"phase": phase, "seconds": min(seconds, iperfSeconds), "duration": iperfSeconds})
			}
		}
	}()
	runErr := cmd.Run()
	close(stop)
	<-stopped
	var data struct {
		Error     string          `json:"error"`
		Intervals []iperfInterval `json:"intervals"`
		End       iperfEnd        `json:"end"`
	}
	json.Unmarshal(stdout.Bytes(), &data)
	result, err := iperfResult(ctx, data.Error, runErr, data.End.Received, host, port)
	if err != nil {
		return result, err
	}
	report := iperfReport(phase, send)
	for _, interval := range data.Intervals {
		report(interval.Sum)
	}
	return result, nil
}

func netipOrHostPort(host string, port int) string {
	if ip, err := netip.ParseAddr(host); err == nil {
		return netip.AddrPortFrom(ip, uint16(port)).String()
	}
	return host + ":" + strconv.Itoa(port)
}

// iperfNative uses the same single TCP stream as the CLI, reversed for download.
func iperfNative(ctx context.Context, host string, port int, phase string, send func(map[string]any)) (iperfMeasurement, error) {
	direction := iperf3.Upload
	if phase == "download" {
		direction = iperf3.Download
	}
	report := iperfReport(phase, send)
	var previous float64
	cfg := iperf3.ClientConfig{
		Hosts:     []string{host},
		Port:      port,
		Direction: direction,
		Duration:  iperfSeconds * time.Second,
		Dial:      (&net.Dialer{Timeout: 5 * time.Second}).DialContext,
		OnUpdate: func(s iperf3.State) {
			if s.Phase != iperf3.PhaseRunning || s.Elapsed <= previous {
				return
			}
			dt := s.Elapsed - previous
			previous = s.Elapsed
			rate := s.Upload
			if direction == iperf3.Download {
				rate = s.Download
			}
			report(iperfMeasurement{BitsPerSecond: rate, Seconds: dt, Bytes: int64(rate*dt/8 + 0.5)})
		},
	}
	result := iperf3.RunClient(ctx, cfg)
	// Some single-session servers briefly close their listener between tests.
	for retry := 0; retry < 3 && phase == "upload" && previous == 0 &&
		(result.Error == iperf3.ErrorBusy || result.Error == iperf3.ErrorRefused); retry++ {
		select {
		case <-ctx.Done():
			return iperfMeasurement{}, ctx.Err()
		case <-time.After(250 * time.Millisecond):
			result = iperf3.RunClient(ctx, cfg)
		}
	}
	flow := result.UploadResult
	if direction == iperf3.Download {
		flow = result.DownloadResult
	}
	var m iperfMeasurement
	if flow != nil {
		m = iperfMeasurement{BitsPerSecond: flow.Bitrate, Seconds: result.Elapsed, Bytes: int64(flow.Bytes)}
	}
	return iperfResult(ctx, result.Error, nil, m, host, port)
}
