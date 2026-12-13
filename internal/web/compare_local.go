package web

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/dns/dnsmessage"
	"packettrail/internal/platform"
)

func localComparison(ctx context.Context, kind, target, record, path string, addr netip.Addr) map[string]any {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	start := time.Now()
	var result map[string]any
	var err error
	if kind == "dns" {
		result, err = localDNS(ctx, target, record)
	} else {
		transport := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, net.JoinHostPort(addr.String(), "443"))
		}}
		defer transport.CloseIdleConnections()
		endpoint := url.URL{Scheme: "https", Host: target, Path: path}
		var req *http.Request
		req, err = http.NewRequestWithContext(ctx, "HEAD", endpoint.String(), nil)
		if err == nil {
			var resp *http.Response
			resp, err = transport.RoundTrip(req)
			if err == nil {
				resp.Body.Close()
				result = map[string]any{"statusCode": resp.StatusCode, "rawOutput": fmt.Sprintf("HEAD %s\n%s %s", req.URL, resp.Proto, resp.Status)}
			}
		}
	}
	if err != nil {
		return map[string]any{"status": "Failed", "rawOutput": err.Error()}
	}
	result["timings"] = map[string]float64{"total": float64(time.Since(start)) / float64(time.Millisecond)}
	return result
}

func localDNS(ctx context.Context, target, record string) (map[string]any, error) {
	types := map[string]dnsmessage.Type{"A": 1, "AAAA": 28, "CNAME": 5, "MX": 15, "NS": 2, "TXT": 16, "SOA": 6, "HTTPS": 65}
	name, err := dnsmessage.NewName(strings.TrimSuffix(target, ".") + ".")
	if err != nil {
		return nil, err
	}
	q := dnsmessage.Message{Header: dnsmessage.Header{ID: 1, RecursionDesired: true}, Questions: []dnsmessage.Question{{Name: name, Type: types[record], Class: dnsmessage.ClassINET}}}
	packet, err := q.Pack()
	if err != nil {
		return nil, err
	}
	servers := platform.DNSServers()
	if len(servers) == 0 {
		return nil, fmt.Errorf("No local DNS server found")
	}
	for _, server := range servers {
		var reply dnsmessage.Message
		reply, err = queryLocalDNS(ctx, server, packet)
		if err != nil {
			continue
		}
		answers := make([]string, 0, len(reply.Answers))
		for _, answer := range reply.Answers {
			var value string
			switch r := answer.Body.(type) {
			case *dnsmessage.AResource:
				value = netip.AddrFrom4(r.A).String()
			case *dnsmessage.AAAAResource:
				value = netip.AddrFrom16(r.AAAA).String()
			case *dnsmessage.MXResource:
				value = fmt.Sprintf("%d %s", r.Pref, r.MX)
			case *dnsmessage.CNAMEResource:
				value = r.CNAME.String()
			case *dnsmessage.NSResource:
				value = r.NS.String()
			case *dnsmessage.TXTResource:
				value = strings.Join(r.TXT, " ")
			case *dnsmessage.UnknownResource:
				value = fmt.Sprintf("TYPE%d %x", r.Type, r.Data)
			default:
				value = fmt.Sprint(r)
			}
			answers = append(answers, answer.Header.Name.String()+"  "+value)
		}
		return map[string]any{"answers": answers, "statusCodeName": strings.TrimPrefix(reply.RCode.String(), "RCode"), "rawOutput": "Resolver: " + server.String() + "\n" + strings.Join(answers, "\n")}, nil
	}
	return nil, err
}

// DNS over TCP carries the complete response, including large TXT and HTTPS records.
func queryLocalDNS(ctx context.Context, server netip.Addr, packet []byte) (dnsmessage.Message, error) {
	var reply dnsmessage.Message
	conn, err := (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(server.String(), "53"))
	if err != nil {
		return reply, err
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	conn.SetDeadline(deadline)
	frame := binary.BigEndian.AppendUint16(nil, uint16(len(packet)))
	if _, err = conn.Write(append(frame, packet...)); err != nil {
		return reply, err
	}
	if _, err = io.ReadFull(conn, frame); err != nil {
		return reply, err
	}
	body := make([]byte, binary.BigEndian.Uint16(frame))
	if _, err = io.ReadFull(conn, body); err != nil {
		return reply, err
	}
	err = reply.Unpack(body)
	return reply, err
}
