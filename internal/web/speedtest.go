package web

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"time"
)

const speedEndpoint = "https://speed.cloudflare.com"
const speedDownloadBytes = 20_000_000
const speedUploadBytes = 8_000_000

var speedSlot = make(chan struct{}, 1)

func speedTransfer(ctx context.Context, method, path string, body io.Reader, maxBytes int64) (int64, time.Duration, error) {
	req, err := http.NewRequestWithContext(ctx, method, speedEndpoint+path, body)
	if err != nil {
		return 0, 0, err
	}
	req.Header.Set("Accept-Encoding", "identity")
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("Content-Type", "application/octet-stream")
	start := time.Now()
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, 0, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 0, 0, fmt.Errorf("Cloudflare returned HTTP %d", res.StatusCode)
	}
	n, err := io.Copy(io.Discard, io.LimitReader(res.Body, maxBytes))
	return n, time.Since(start), err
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
	_, latency, err := speedTransfer(ctx, http.MethodGet, "/__down?bytes=0", nil, 4096)
	if err != nil {
		writeErr(w, 502, "Latency check failed: "+err.Error())
		return
	}
	down, downloadTime, err := speedTransfer(ctx, http.MethodGet, fmt.Sprintf("/__down?bytes=%d", speedDownloadBytes), nil, speedDownloadBytes+1)
	if err != nil || down != speedDownloadBytes {
		writeErr(w, 502, "Download test did not complete.")
		return
	}
	_, uploadTime, err := speedTransfer(ctx, http.MethodPost, "/__up", bytes.NewReader(make([]byte, speedUploadBytes)), 4096)
	if err != nil {
		writeErr(w, 502, "Upload test failed: "+err.Error())
		return
	}
	writeJSON(w, map[string]float64{
		"downloadMbps": float64(down) * 8 / 1e6 / downloadTime.Seconds(),
		"uploadMbps":   speedUploadBytes * 8 / 1e6 / uploadTime.Seconds(),
		"httpMs":       float64(latency.Microseconds()) / 1000,
	})
}
