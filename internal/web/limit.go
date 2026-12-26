package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"packettrail/internal/platform"
)

var limitMu sync.Mutex
var limitID = regexp.MustCompile("(?i)^PacketTrailPreview-[0-9a-f]{26}$")

func (s *Server) registerTrafficLimits(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/traffic-limit", s.trafficLimit)
	mux.HandleFunc("POST /api/traffic-limit", s.trafficLimit)
	mux.HandleFunc("GET /api/traffic-limits", s.manageLimits)
	mux.HandleFunc("POST /api/traffic-limits/reset", s.manageLimits)
}

func (s *Server) trafficLimit(w http.ResponseWriter, r *http.Request) {
	if s.opts.Limits != nil {
		s.appLimit(w, r)
		return
	}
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

func (s *Server) manageLimits(w http.ResponseWriter, r *http.Request) {
	if s.opts.Limits != nil {
		s.manageAppLimits(w, r)
		return
	}
	if runtime.GOOS != "windows" || s.opts.HostName != "" || !platform.IsElevated() {
		writeErr(w, 403, "Open live PacketTrail as administrator on Windows to manage limits.")
		return
	}
	action := "list"
	id := ""
	if r.Method == http.MethodPost {
		var input struct {
			ID  string
			All bool
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&input) != nil ||
			(input.All && input.ID != "") || (!input.All && !limitID.MatchString(input.ID)) {
			writeErr(w, 400, "Choose a PacketTrail limit to reset.")
			return
		}
		action, id = "reset", input.ID
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	limitMu.Lock()
	defer limitMu.Unlock()
	result, err := previewLimits(ctx, action, id)
	if err != nil {
		writeErr(w, 502, "Could not manage the Windows QoS limits: "+err.Error())
		return
	}
	if action == "reset" {
		writeJSON(w, map[string]bool{"reset": true})
		return
	}
	result = bytes.TrimPrefix(bytes.TrimSpace(result), []byte{0xef, 0xbb, 0xbf})
	if !json.Valid(result) {
		writeErr(w, 502, "Windows returned an unreadable limit list.")
		return
	}
	writeJSON(w, json.RawMessage(result))
}
