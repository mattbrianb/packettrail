package web

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const speedEndpoint = "https://speed.cloudflare.com"
const speedDownloadBytes = 20_000_000
const speedUploadBytes = 8_000_000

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

func (s *Server) speedTest(w http.ResponseWriter, r *http.Request) {
	select {
	case speedSlot <- struct{}{}:
		defer func() { <-speedSlot }()
	default:
		writeErr(w, 429, "A speed test is already running.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 65*time.Second)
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
	update := func(phase string, n, total int64, elapsed time.Duration) {
		rate := 0.0
		if elapsed > 0 {
			rate = float64(n) * 8 / 1e6 / elapsed.Seconds()
		}
		send(map[string]any{"phase": phase, "bytes": n, "total": total, "mbps": rate})
	}
	stage := func(phase string) { send(map[string]any{"phase": phase}) }
	fail := func(message string) { send(map[string]any{"phase": "error", "message": message}) }
	stage("latency")
	_, latency, edge, err := speedTransfer(ctx, "latency", http.MethodGet, "/__down?bytes=0", nil, 0, update)
	if err != nil {
		fail("Latency check failed: " + err.Error())
		return
	}
	send(map[string]any{"phase": "download", "server": "speed.cloudflare.com", "edge": edge, "httpMs": float64(latency.Microseconds()) / 1000, "total": speedDownloadBytes})
	down, dt, edgeDown, err := speedTransfer(ctx, "download", http.MethodGet, fmt.Sprintf("/__down?bytes=%d", speedDownloadBytes), nil, speedDownloadBytes, update)
	if err != nil || down != speedDownloadBytes {
		fail("Download test did not complete.")
		return
	}
	send(map[string]any{"phase": "upload", "edge": edgeDown, "downloadMbps": float64(down) * 8 / 1e6 / dt.Seconds(), "total": speedUploadBytes})
	_, ut, edgeUp, err := speedTransfer(ctx, "upload", http.MethodPost, "/__up", make([]byte, speedUploadBytes), 0, update)
	if err != nil {
		fail("Upload test failed: " + err.Error())
		return
	}
	send(map[string]any{"phase": "done", "edge": edgeUp, "uploadMbps": speedUploadBytes * 8 / 1e6 / ut.Seconds()})
}
