package web

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"packettrail/internal/shaper"
)

// AppLimits limits download, upload and total bandwidth per application.
type AppLimits interface {
	Get(app string) shaper.Limit
	Set(ctx context.Context, app, name, path string, l shaper.Limit) error
	List() ([]shaper.Active, error)
	Reset(app string, all bool) error
}

func (s *Server) appLimit(w http.ResponseWriter, r *http.Request) {
	key := r.URL.Query().Get("app")
	app, ok := s.appMeta()[key]
	if !ok {
		writeErr(w, 400, "This application is no longer listed.")
		return
	}
	if r.Method == http.MethodPost {
		var l shaper.Limit
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&l); err != nil {
			writeErr(w, 400, "Enter limits between 10 and 1,000,000 kbps, or leave them empty.")
			return
		}
		if err := l.Validate(); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		// Long enough to type a password.
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
		defer cancel()
		if err := s.opts.Limits.Set(ctx, key, app.Name, app.Path, l); err != nil {
			writeErr(w, 502, err.Error())
			return
		}
	}
	writeJSON(w, s.opts.Limits.Get(key))
}

func (s *Server) manageAppLimits(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var in struct {
			ID  string
			All bool
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&in) != nil || in.All == (in.ID != "") {
			writeErr(w, 400, "Choose a PacketTrail limit to reset.")
			return
		}
		if err := s.opts.Limits.Reset(in.ID, in.All); err != nil {
			writeErr(w, 502, err.Error())
			return
		}
		writeJSON(w, map[string]bool{"reset": true})
		return
	}
	list, err := s.opts.Limits.List()
	if err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	writeJSON(w, list)
}
