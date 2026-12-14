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
	"strconv"
	"strings"
	"sync"
	"time"

	"packettrail/internal/enrich"
	"packettrail/internal/tools"
)

var comparisonSlot = make(chan struct{}, 1)
var publicDNSName = regexp.MustCompile("(?i)^[a-z0-9_][a-z0-9_.-]{0,251}\\.[a-z][a-z0-9-]*\\.?$")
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
	if res.StatusCode == http.StatusUnprocessableEntity {
		var problem struct{ Error struct{ Type string } }
		if json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&problem) == nil && problem.Error.Type == "no_probes_found" {
			return fmt.Errorf("Globalping has no available probes matching this selection. Try another network or location.")
		}
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("Globalping returned HTTP %d. Check the target and locations.", res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 256<<10)).Decode(result)
}

type probePlace struct {
	Magic   string
	Country string
	City    string
}

var probeMagic = regexp.MustCompile(`^AS[1-9][0-9]{0,9}\+[A-Z]{2}$`)
var probeCountry = regexp.MustCompile("^[A-Z]{2}$")
var probeCache struct {
	sync.Mutex
	at     time.Time
	places []map[string]any
}

func (s *Server) globalpingPlaces(w http.ResponseWriter, r *http.Request) {
	probeCache.Lock()
	defer probeCache.Unlock()
	if time.Since(probeCache.at) < 2*time.Minute {
		writeJSON(w, probeCache.places)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.globalping.io/v1/probes", nil)
	if err != nil {
		writeErr(w, 502, "Could not request the Globalping probe directory.")
		return
	}
	req.Header.Set("User-Agent", "PacketTrail/"+s.opts.Version+" (https://github.com/mattbrianb/packettrail)")
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		writeErr(w, 502, "Globalping probe availability could not be loaded.")
		return
	}
	defer response.Body.Close()
	var probes []struct{ Location probePlace }
	if response.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(response.Body, 12<<20)).Decode(&probes) != nil {
		writeErr(w, 502, "Globalping probe availability could not be loaded.")
		return
	}
	counts := make(map[probePlace]int)
	for _, p := range probes {
		if !probeCountry.MatchString(p.Location.Country) {
			continue
		}
		counts[probePlace{Country: p.Location.Country}]++
		if p.Location.City != "" {
			counts[p.Location]++
		}
	}
	places := make([]map[string]any, 0, len(counts))
	for place, count := range counts {
		places = append(places, map[string]any{"country": place.Country, "city": place.City, "online": count})
	}
	probeCache.places, probeCache.at = places, time.Now()
	writeJSON(w, places)
}

func (s *Server) comparePings(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Target    string
		Kind      string
		Record    string
		Path      string
		Count     int
		Locations []probePlace
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil ||
		in.Count < 1 || in.Count > 10 || len(in.Locations) == 0 || len(in.Locations) > in.Count {
		writeErr(w, 400, "Choose 1–10 probes and at least one probe per selected location.")
		return
	}
	locations := make([]map[string]any, 0, len(in.Locations))
	seen := make(map[probePlace]bool)
	for _, place := range in.Locations {
		place.Country = strings.ToUpper(strings.TrimSpace(place.Country))
		place.City = strings.TrimSpace(place.City)
		if place.Magic != "" {
			if !validProbeFilter(place.Magic) || place.Country != "" || place.City != "" || seen[place] {
				writeErr(w, 400, "Choose a distinct ASN and country such as AS8075+ZA.")
				return
			}
			seen[place] = true
			locations = append(locations, map[string]any{"magic": place.Magic})
			continue
		}
		if !probeCountry.MatchString(place.Country) || len(place.City) > 100 || strings.ContainsAny(place.City, "\r\n\x00") || seen[place] {
			writeErr(w, 400, "Choose distinct countries or cities from the probe list.")
			return
		}
		seen[place] = true
		entry := map[string]any{"country": place.Country}
		if place.City != "" {
			entry["city"] = place.City
		}
		locations = append(locations, entry)
	}
	select {
	case comparisonSlot <- struct{}{}:
		defer func() { <-comparisonSlot }()
	default:
		writeErr(w, 429, "A comparison is already running.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 65*time.Second)
	defer cancel()
	const packets = 4
	target := strings.TrimSpace(in.Target)
	addr := netip.Addr{}
	kind := in.Kind
	if kind == "" {
		kind = "ping"
	}
	options := map[string]any{}
	switch kind {
	case "ping", "traceroute", "mtr":
		addr = comparisonTarget(ctx, target)
		if !addr.IsValid() {
			writeErr(w, 400, "Enter a resolvable public IP address or hostname.")
			return
		}
		target = addr.String()
		if kind != "traceroute" {
			options["packets"] = packets
		}
	case "dns":
		if !publicDNSName.MatchString(target) || strings.HasSuffix(strings.ToLower(strings.TrimSuffix(target, ".")), ".local") {
			writeErr(w, 400, "Enter a public domain name for the DNS query.")
			return
		}
		switch in.Record {
		case "A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "HTTPS":
			options["query"] = map[string]string{"type": in.Record}
		default:
			writeErr(w, 400, "Choose a supported DNS record type.")
			return
		}
	case "http":
		addr = comparisonTarget(ctx, target)
		if !publicDNSName.MatchString(target) || !addr.IsValid() {
			writeErr(w, 400, "Enter a public hostname for the HTTPS test.")
			return
		}
		if !strings.HasPrefix(in.Path, "/") || len(in.Path) > 200 || strings.ContainsAny(in.Path, "?#\\\r\n\t ") {
			writeErr(w, 400, "Enter a path starting with /, without a query string.")
			return
		}
		options["protocol"] = "HTTPS"
		options["request"] = map[string]string{"method": "HEAD", "path": in.Path}
	default:
		writeErr(w, 400, "Choose a supported Globalping test.")
		return
	}
	payload, _ := json.Marshal(map[string]any{
		"type": kind, "target": target, "locations": locations, "limit": in.Count,
		"measurementOptions": options,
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
	local := make(chan any, 1)
	if kind == "ping" {
		go func() {
			probe := tools.PingProbe(tools.Echo, addr)
			samples := make([]float64, 0, packets)
			for i := 0; i < packets && ctx.Err() == nil; i++ {
				samples = append(samples, probe(ctx).RTT)
			}
			local <- samples
		}()
	} else if kind == "dns" || kind == "http" {
		go func() { local <- localComparison(ctx, kind, target, in.Record, in.Path, addr) }()
	} else {
		local <- nil
	}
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
			writeJSON(w, map[string]any{"target": target, "kind": kind, "requested": in.Count, "local": samples, "remote": result.Results})
		case <-ctx.Done():
			writeErr(w, 504, "The local comparison timed out.")
		}
		return
	}
}

func validProbeFilter(filter string) bool {
	if !probeMagic.MatchString(filter) {
		return false
	}
	_, err := strconv.ParseUint(filter[2:len(filter)-3], 10, 32)
	return err == nil
}
