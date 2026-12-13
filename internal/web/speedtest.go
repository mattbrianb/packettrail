package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const speedEndpoint = "https://speed.cloudflare.com"
const speedDownloadBytes = 20_000_000
const speedUploadBytes = 8_000_000
const sustainedSpeedTime = 10 * time.Second
const sustainedSpeedBytes = 250_000_000
const sustainedDownloadBytes = 50_000_000

var errSpeedForbidden = errors.New("Cloudflare rejected the request (HTTP 403)")

var speedSlot = make(chan struct{}, 1)

type speedReader struct {
	io.Reader
	count int64
}

func (r *speedReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	r.count += int64(n)
	return n, err
}

type speedUpdate func(phase string, sent, total int64, elapsed time.Duration)

func speedTransfer(ctx context.Context, phase, method, path string, payload []byte, expect int64, update speedUpdate) (int64, time.Duration, string, error) {
	var body io.Reader
	if payload != nil {
		body = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, speedEndpoint+path, body)
	if err != nil {
		return 0, 0, "", err
	}
	start := time.Now()
	last := start
	progress := func(n, total int64) {
		now := time.Now()
		if n < total && now.Sub(last) < 100*time.Millisecond {
			return
		}
		last = now
		update(phase, min(n, total), total, now.Sub(start))
	}
	if payload != nil {
		reader := &speedReader{Reader: bytes.NewReader(payload)}
		req.Body = io.NopCloser(speedProgressReader{reader, func(n int64) { progress(n, int64(len(payload))) }})
		req.GetBody = nil
	}
	req.Header.Set("Accept-Encoding", "identity")
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("Content-Type", "application/octet-stream")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, 0, "", err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusTooManyRequests {
		retry := res.Header.Get("Retry-After")
		if seconds, err := strconv.Atoi(retry); err == nil && seconds > 0 {
			return 0, 0, "", fmt.Errorf("Cloudflare is rate-limiting speed tests. Try again in %d seconds", seconds)
		}
		if until, err := http.ParseTime(retry); err == nil && time.Until(until) > 0 {
			return 0, 0, "", fmt.Errorf("Cloudflare is rate-limiting speed tests. Try again in %d seconds", int(time.Until(until).Seconds())+1)
		}
		return 0, 0, "", fmt.Errorf("Cloudflare is rate-limiting speed tests. Wait a minute before trying again")
	}
	if res.StatusCode == http.StatusForbidden {
		return 0, 0, "", errSpeedForbidden
	}
	if res.StatusCode != http.StatusOK {
		return 0, 0, "", fmt.Errorf("Cloudflare returned HTTP %d", res.StatusCode)
	}
	edge := ""
	if _, code, found := strings.Cut(res.Header.Get("CF-Ray"), "-"); found && len(code) == 3 {
		edge = code
	}
	if expect == 0 {
		return 0, time.Since(start), edge, nil
	}
	reader := &speedReader{Reader: io.LimitReader(res.Body, expect+1)}
	n, err := io.Copy(io.Discard, speedProgressReader{reader, func(n int64) { progress(n, expect) }})
	return n, time.Since(start), edge, err
}

type speedProgressReader struct {
	reader   *speedReader
	progress func(int64)
}

func (r speedProgressReader) Read(p []byte) (int, error) {
	n, err := r.reader.Read(p)
	if n > 0 {
		r.progress(r.reader.count)
	}
	return n, err
}

type speedPhaseResult struct {
	bytes   int64
	elapsed time.Duration
	edge    string
	samples []float64
}

func (r speedPhaseResult) mbps() float64 {
	if len(r.samples) > 0 {
		slices.Sort(r.samples)
		index := float64(len(r.samples)-1) * 0.9
		lower := int(index)
		fraction := index - float64(lower)
		return r.samples[lower] + fraction*(r.samples[min(lower+1, len(r.samples)-1)]-r.samples[lower])
	}
	if r.elapsed <= 0 {
		return 0
	}
	return float64(r.bytes) * 8 / 1e6 / r.elapsed.Seconds()
}

func runSpeedTransfer(ctx context.Context, phase string, limit int64, sustained bool, update speedUpdate) (speedPhaseResult, error) {
	if !sustained {
		return runSpeedStream(ctx, phase, limit, false, update)
	}
	if phase == "download" {
		// One request avoids restarting the download repeatedly during the timed phase.
		downloadCtx, cancel := context.WithTimeout(ctx, sustainedSpeedTime)
		defer cancel()
		n, elapsed, edge, err := speedTransfer(downloadCtx, phase, http.MethodGet, fmt.Sprintf("/__down?bytes=%d", limit), nil, limit, update)
		result := speedPhaseResult{bytes: n, elapsed: elapsed, edge: edge}
		if ctx.Err() == nil && errors.Is(downloadCtx.Err(), context.DeadlineExceeded) && n > 0 && errors.Is(err, context.DeadlineExceeded) {
			return result, nil
		}
		if err == nil && n != limit {
			err = fmt.Errorf("expected %d transferred bytes, got %d", limit, n)
		}
		return result, err
	}
	const streams = 2
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	start := time.Now()
	var mu sync.Mutex
	var progress [streams]int64
	var lastUpdate time.Time
	type outcome struct {
		result   speedPhaseResult
		err      error
		finished time.Time
	}
	completed := make(chan outcome, streams)
	for i := 0; i < streams; i++ {
		go func(index int) {
			report := func(_ string, n, _ int64, _ time.Duration) {
				mu.Lock()
				defer mu.Unlock()
				progress[index] = n
				now := time.Now()
				if now.Sub(lastUpdate) < 100*time.Millisecond {
					return
				}
				lastUpdate = now
				var sum int64
				for _, n := range progress {
					sum += n
				}
				update(phase, sum, limit, now.Sub(start))
			}
			result, err := runSpeedStream(ctx, phase, limit/streams, true, report)
			completed <- outcome{result, err, time.Now()}
		}(i)
	}
	var total speedPhaseResult
	var firstErr error
	for i := 0; i < streams; i++ {
		stream := <-completed
		if stream.err != nil && firstErr == nil {
			firstErr = stream.err
			cancel()
		}
		total.bytes += stream.result.bytes
		total.elapsed = max(total.elapsed, stream.finished.Sub(start))
		if stream.result.edge != "" {
			total.edge = stream.result.edge
		}
	}
	return total, firstErr
}

func runSpeedStream(ctx context.Context, phase string, limit int64, sustained bool, update speedUpdate) (speedPhaseResult, error) {
	if sustained {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, sustainedSpeedTime)
		defer cancel()
	}
	start := time.Now()
	maxChunk := int64(speedDownloadBytes)
	var payload []byte
	if phase == "upload" {
		maxChunk = speedUploadBytes
		payload = make([]byte, maxChunk)
	}
	chunk := maxChunk
	if sustained {
		chunk = maxChunk
	}
	var result speedPhaseResult
	for ctx.Err() == nil && result.bytes < limit {
		remaining := sustainedSpeedTime - time.Since(start)
		if sustained && remaining < 150*time.Millisecond && result.bytes > 0 {
			break
		}
		size := min(chunk, limit-result.bytes)
		base := result.bytes
		report := func(_ string, n, _ int64, _ time.Duration) {
			update(phase, base+n, limit, time.Since(start))
		}
		var n int64
		var elapsed time.Duration
		var edge string
		var err error
		if phase == "upload" {
			_, elapsed, edge, err = speedTransfer(ctx, phase, http.MethodPost, "/__up", payload[:size], 0, report)
			if err == nil {
				n = size
			}
		} else {
			n, elapsed, edge, err = speedTransfer(ctx, phase, http.MethodGet, fmt.Sprintf("/__down?bytes=%d", size), nil, size, report)
		}
		if n > 0 {
			result.bytes += n
			result.elapsed = time.Since(start)
		}
		if edge != "" {
			result.edge = edge
		}
		if err != nil {
			if sustained && ctx.Err() == context.DeadlineExceeded && result.bytes > 0 {
				break
			}
			return result, err
		}
		if n != size {
			return result, fmt.Errorf("expected %d transferred bytes, got %d", size, n)
		}
		if sustained && elapsed > 0 {
			nextWindow := min(4*time.Second, max(150*time.Millisecond, (sustainedSpeedTime-time.Since(start))*3/4))
			chunk = int64(min(float64(maxChunk), max(128_000, float64(size)*float64(nextWindow)/float64(elapsed))))
		}
	}
	if !sustained && result.bytes != limit {
		return result, fmt.Errorf("transfer stopped before reaching %d bytes", limit)
	}
	if result.bytes == 0 {
		return result, fmt.Errorf("no transfer completed within the measurement window")
	}
	return result, nil
}

func runSampledSpeedTransfer(ctx context.Context, phase string, update speedUpdate) (speedPhaseResult, error) {
	const small = 1_000_000
	large := int64(10_000_000)
	if phase == "upload" {
		large = speedUploadBytes
	}
	sizes := []int64{small, small, small, small, large, large, large}
	limit := 4*small + 3*large
	var payload []byte
	if phase == "upload" {
		payload = make([]byte, large)
	}
	start := time.Now()
	var result speedPhaseResult
	for _, size := range sizes {
		method, path := http.MethodGet, fmt.Sprintf("/__down?bytes=%d", size)
		expect := size
		var body []byte
		if phase == "upload" {
			method, path, expect = http.MethodPost, "/__up", 0
			body = payload[:size]
		}
		report := func(_ string, n, _ int64, _ time.Duration) {
			update(phase, result.bytes+n, limit, time.Since(start))
		}
		n, elapsed, edge, err := speedTransfer(ctx, phase, method, path, body, expect, report)
		if err != nil {
			return result, err
		}
		if phase == "upload" {
			n = size
		}
		if n != size || elapsed <= 0 {
			return result, fmt.Errorf("incomplete throughput sample")
		}
		result.samples = append(result.samples, float64(n)*8/1e6/elapsed.Seconds())
		result.bytes += n
		result.elapsed += elapsed
		result.edge = edge
	}
	return result, nil
}
func (s *Server) speedTest(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	mode := query.Get("mode")
	server := query.Get("server")
	var iperfHost string
	var iperfPort int
	switch server {
	case "", "cloudflare":
	case "iperf3":
		iperfHost = strings.TrimSpace(query.Get("host"))
		if addr, err := netip.ParseAddr(strings.Trim(iperfHost, "[]")); err == nil {
			if err := checkUnicast(addr.Unmap()); err != nil {
				writeErr(w, 400, "Enter a unicast IP address.")
				return
			}
			iperfHost = addr.String()
		} else if len(iperfHost) > 253 || !toolHostRe.MatchString(iperfHost) {
			writeErr(w, 400, "Enter an iperf3 hostname or IP address.")
			return
		}
		iperfPort, _ = strconv.Atoi(query.Get("port"))
		if iperfPort < 1 || iperfPort > 65535 || mode != "sustained" {
			writeErr(w, 400, "Enter a valid port and select the 10-second test.")
			return
		}
	default:
		writeErr(w, 400, "Choose a listed speed test server.")
		return
	}
	sustained := mode == "sustained"
	downloadBytes, uploadBytes := int64(speedDownloadBytes), int64(speedUploadBytes)
	switch mode {
	case "", "quick", "28", "sampled":
	case "7":
		downloadBytes, uploadBytes = 5_000_000, 2_000_000
	case "70":
		downloadBytes, uploadBytes = 50_000_000, 20_000_000
	case "140":
		downloadBytes, uploadBytes = 100_000_000, 40_000_000
	case "280":
		downloadBytes, uploadBytes = 200_000_000, 80_000_000
	case "sustained":
		downloadBytes, uploadBytes = sustainedDownloadBytes, sustainedSpeedBytes
	default:
		writeErr(w, 400, "Choose a listed speed test preset.")
		return
	}
	select {
	case speedSlot <- struct{}{}:
		defer func() { <-speedSlot }()
	default:
		writeErr(w, 429, "A speed test is already running.")
		return
	}
	timeout := 65 * time.Second
	if !sustained && downloadBytes > speedDownloadBytes {
		timeout = 3 * time.Minute
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	encoder := json.NewEncoder(w)
	controller := http.NewResponseController(w)
	var streamMu sync.Mutex
	send := func(fields map[string]any) {
		streamMu.Lock()
		defer streamMu.Unlock()
		if encoder.Encode(fields) != nil || controller.Flush() != nil {
			cancel()
		}
	}
	if server == "iperf3" {
		s.runIperfSpeedTest(ctx, iperfHost, iperfPort, send)
		return
	}
	update := func(phase string, n, total int64, elapsed time.Duration) {
		rate := 0.0
		if elapsed > 0 {
			rate = float64(n) * 8 / 1e6 / elapsed.Seconds()
		}
		fields := map[string]any{"phase": phase, "bytes": n, "total": total, "mbps": rate}
		if sustained {
			fields["seconds"] = elapsed.Seconds()
			fields["duration"] = sustainedSpeedTime.Seconds()
		}
		send(fields)
	}
	stage := func(phase string) { send(map[string]any{"phase": phase}) }
	fail := func(message string) { send(map[string]any{"phase": "error", "message": message}) }
	stage("latency")
	_, latency, edge, err := speedTransfer(ctx, "latency", http.MethodGet, "/__down?bytes=0", nil, 0, update)
	if err != nil {
		fail("Latency check failed: " + err.Error())
		return
	}
	send(map[string]any{"phase": "download", "edge": edge, "httpMs": float64(latency.Microseconds()) / 1000})
	runPhase := func(phase string, limit int64) (speedPhaseResult, error) {
		if mode == "sampled" {
			return runSampledSpeedTransfer(ctx, phase, update)
		}
		return runSpeedTransfer(ctx, phase, limit, sustained, update)
	}
	down, err := runPhase("download", downloadBytes)
	downloadRejected := errors.Is(err, errSpeedForbidden)
	if err != nil && (!downloadRejected || ctx.Err() != nil) {
		fail("Download test did not complete: " + err.Error())
		return
	}
	if downloadRejected {
		send(map[string]any{"phase": "upload", "downloadRejected": true})
	} else {
		send(map[string]any{"phase": "upload", "edge": down.edge, "downloadMbps": down.mbps(), "downloadSeconds": down.elapsed.Seconds()})
	}
	up, err := runPhase("upload", uploadBytes)
	if err != nil {
		message := "Upload test did not complete: " + err.Error()
		if downloadRejected {
			message = "Cloudflare blocked the download (HTTP 403). " + message
		}
		fail(message)
		return
	}
	send(map[string]any{"phase": "done", "edge": up.edge, "uploadMbps": up.mbps(), "uploadSeconds": up.elapsed.Seconds(), "downloadRejected": downloadRejected})
}
