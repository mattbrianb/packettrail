package web

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"packettrail/internal/platform"
)

var limitMu sync.Mutex

func (s *Server) registerTrafficLimits(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/traffic-limit", s.trafficLimit)
	mux.HandleFunc("POST /api/traffic-limit", s.trafficLimit)
}

func (s *Server) trafficLimit(w http.ResponseWriter, r *http.Request) {
	if runtime.GOOS != "windows" || s.opts.HostName != "" {
		writeErr(w, 400, "Upload limits are available in Windows live capture.")
		return
	}
	if !platform.IsElevated() {
		writeErr(w, 403, "Restart PacketTrail as administrator to manage upload limits.")
		return
	}
	path := s.appMeta()[r.URL.Query().Get("app")].Path
	if !filepath.IsAbs(path) || strings.HasPrefix(path, "\\\\") || !strings.EqualFold(filepath.Ext(path), ".exe") || strings.ContainsAny(path, "*?\x00") {
		writeErr(w, 400, "This application has no supported local executable path.")
		return
	}
	var in struct{ Kbps uint64 }
	action := "get"
	if r.Method == http.MethodPost {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&in); err != nil || in.Kbps > 1000000 || (in.Kbps > 0 && in.Kbps < 10) {
			writeErr(w, 400, "Enter an upload limit between 10 and 1,000,000 kbps, or remove the limit.")
			return
		}
		action = "set"
	}
	name := fmt.Sprintf("PacketTrailPreview-%x", sha256.Sum256([]byte(strings.ToLower(filepath.Clean(path)))))[:45]
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	limitMu.Lock()
	defer limitMu.Unlock()
	if ctx.Err() != nil {
		writeErr(w, 504, "The upload limit request timed out.")
		return
	}
	bits, err := applyUploadLimit(ctx, action, name, path, in.Kbps*1000)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			writeErr(w, 504, "Windows took too long. Refresh to check the policy before retrying.")
		} else {
			writeErr(w, 502, "Windows could not read or change its QoS policy: "+err.Error())
		}
		return
	}
	writeJSON(w, map[string]uint64{"kbps": bits / 1000})
}
