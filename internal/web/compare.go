package web

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"strings"
	"time"

	"packettrail/internal/enrich"
	"packettrail/internal/tools"
)

var comparisonSlot = make(chan struct{}, 1)
var measurementID = regexp.MustCompile("^[A-Za-z0-9_-]{1,80}$")

func comparisonTarget(ctx context.Context, name string) netip.Addr {
	if name == "" || len(name) > 253 || strings.ContainsAny(name, "/?#%\\ \t\r\n") {
		return netip.Addr{}
	}
	addr, err := netip.ParseAddr(name)
	if err != nil {
		addrs, err := net.DefaultResolver.LookupNetIP(ctx, "ip", name)
		if err != nil || len(addrs) == 0 {
			return netip.Addr{}
		}
		addr = addrs[0]
	}
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.Zone() != "" || enrich.Scope(addr) != "" {
		return netip.Addr{}
	}
	return addr
}

func (s *Server) globalping(ctx context.Context, method, path string, body io.Reader, result any) error {
	req, err := http.NewRequestWithContext(ctx, method, "https://api.globalping.io/v1/measurements"+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "PacketTrail/"+s.opts.Version+" (https://github.com/mattbrianb/packettrail)")
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusTooManyRequests {
		return fmt.Errorf("Globalping rate limit reached. Try again later.")
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("Globalping returned HTTP %d. Check the target and locations.", res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 256<<10)).Decode(result)
}

func (s *Server) comparePings(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Target    string
		Locations []string
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil || len(in.Locations) == 0 || len(in.Locations) > 3 {
		writeErr(w, 400, "Choose one to three probe locations.")
		return
	}
	locations := make([]map[string]string, 0, len(in.Locations))
	for _, name := range in.Locations {
		name = strings.TrimSpace(name)
		if name == "" || len(name) > 100 || strings.ContainsAny(name, "\r\n\x00") {
			writeErr(w, 400, "Enter a city, country or network for each probe location.")
			return
		}
		locations = append(locations, map[string]string{"magic": name})
	}
	select {
	case comparisonSlot <- struct{}{}:
		defer func() { <-comparisonSlot }()
	default:
		writeErr(w, 429, "A comparison is already running.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
	defer cancel()
	addr := comparisonTarget(ctx, strings.TrimSpace(in.Target))
	if !addr.IsValid() {
		writeErr(w, 400, "Enter a resolvable public IP address or hostname.")
		return
	}
	const packets = 4
	payload, _ := json.Marshal(map[string]any{
		"type": "ping", "target": addr.String(), "locations": locations,
		"limit": len(locations), "measurementOptions": map[string]int{"packets": packets},
	})
	var created struct{ ID string }
	if err := s.globalping(ctx, http.MethodPost, "", bytes.NewReader(payload), &created); err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	if !measurementID.MatchString(created.ID) {
		writeErr(w, 502, "Globalping returned an invalid measurement ID.")
		return
	}
	local := make(chan []float64, 1)
	go func() {
		probe := tools.PingProbe(tools.Echo, addr)
		samples := make([]float64, 0, packets)
		for i := 0; i < packets && ctx.Err() == nil; i++ {
			samples = append(samples, probe(ctx).RTT)
		}
		local <- samples
	}()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			writeErr(w, 504, "The comparison timed out.")
			return
		case <-ticker.C:
		}
		var result struct {
			Status  string
			Results json.RawMessage
		}
		if err := s.globalping(ctx, http.MethodGet, "/"+created.ID, nil, &result); err != nil {
			writeErr(w, 502, err.Error())
			return
		}
		if result.Status == "in-progress" {
			continue
		}
		select {
		case samples := <-local:
			writeJSON(w, map[string]any{"target": addr.String(), "local": samples, "remote": result.Results})
		case <-ctx.Done():
			writeErr(w, 504, "The local comparison timed out.")
		}
		return
	}
}
