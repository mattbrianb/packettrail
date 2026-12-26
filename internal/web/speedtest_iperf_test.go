//go:build !windows

package web

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeIperf installs a shell script that stands in for the iperf3 client.
func fakeIperf(t *testing.T, script string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "iperf3")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestIperfReportsIntervalsWhileRunning(t *testing.T) {
	path := fakeIperf(t, `
echo '{"event":"start","data":{}}'
echo '{"event":"interval","data":{"sum":{"seconds":1,"bytes":125000000,"bits_per_second":1e9}}}'
sleep 1
echo '{"event":"end","data":{"sum_received":{"seconds":10,"bytes":1,"bits_per_second":9e8}}}'
`)
	start := time.Now()
	var first time.Duration
	result, err := iperfMeasure(context.Background(), path, "192.0.2.1", 5201, "upload", func(event map[string]any) {
		if event["mbps"] != nil && first == 0 {
			first = time.Since(start)
		}
	})
	total := time.Since(start)
	if err != nil || result.BitsPerSecond != 9e8 {
		t.Fatalf("result %+v, %v", result, err)
	}
	if first == 0 || total-first < 700*time.Millisecond {
		t.Fatalf("the first interval arrived after %v of %v; it must not wait for the end", first, total)
	}
}

func TestIperfFallsBackWithoutJSONStream(t *testing.T) {
	path := fakeIperf(t, `
case "$*" in *--json-stream*) echo "iperf3: unrecognized option '--json-stream'" >&2; exit 1;; esac
echo '{"intervals":[{"sum":{"seconds":1,"bytes":5,"bits_per_second":2e6}}],"end":{"sum_received":{"seconds":10,"bytes":5,"bits_per_second":3e6}}}'
`)
	rates := 0
	result, err := iperfMeasure(context.Background(), path, "192.0.2.1", 5201, "download", func(event map[string]any) {
		if event["mbps"] != nil {
			rates++
		}
	})
	if err != nil || result.BitsPerSecond != 3e6 || rates != 1 {
		t.Fatalf("result %+v, %d rates, %v", result, rates, err)
	}
}

func TestIperfReportsServerError(t *testing.T) {
	path := fakeIperf(t, `
echo '{"event":"error","data":"the server is busy running a test. try again later"}'
echo '{"event":"end","data":{}}'
exit 1
`)
	_, err := iperfMeasure(context.Background(), path, "192.0.2.1", 5201, "upload", func(map[string]any) {})
	if err == nil || !strings.Contains(err.Error(), "server is busy") {
		t.Fatalf("got %v", err)
	}
}
