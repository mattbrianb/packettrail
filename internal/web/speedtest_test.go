package web

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type speedTestTransport func(*http.Request) (*http.Response, error)

func (f speedTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestSpeedTestUploadAfterForbiddenDownload(t *testing.T) {
	original := http.DefaultClient
	t.Cleanup(func() { http.DefaultClient = original })
	var methods []string
	http.DefaultClient = &http.Client{Transport: speedTestTransport(func(r *http.Request) (*http.Response, error) {
		// Ensure mock transfers span a clock tick on Windows.
		time.Sleep(2 * time.Millisecond)
		methods = append(methods, r.Method)
		if r.Body != nil {
			defer r.Body.Close()
			if _, err := io.Copy(io.Discard, r.Body); err != nil {
				return nil, err
			}
		}
		status := http.StatusOK
		body := ""
		if r.Method == http.MethodGet && r.URL.Query().Get("bytes") != "0" {
			if len(methods) == 2 {
				body = strings.Repeat("x", 1_000_000)
			} else {
				status = http.StatusForbidden
			}
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	res := httptest.NewRecorder()
	(&Server{}).speedTest(res, httptest.NewRequest(http.MethodPost, "/api/speed-test", nil))
	body := res.Body.String()
	if strings.Join(methods, ",") != "GET,GET,GET,POST,POST,POST,POST,POST,POST,POST" || !strings.Contains(body, `"phase":"done"`) ||
		!strings.Contains(body, `"downloadRejected":true`) || strings.Contains(body, `"downloadMbps"`) {
		t.Fatalf("expected upload-only result after a blocked download, got %v and %s", methods, body)
	}
}

func TestCloudflareRejectsRemovedModes(t *testing.T) {
	for _, mode := range []string{"quick", "7", "28", "70", "140", "280", "sustained"} {
		res := httptest.NewRecorder()
		(&Server{}).speedTest(res, httptest.NewRequest(http.MethodPost, "/api/speed-test?mode="+mode, nil))
		if res.Code != http.StatusBadRequest {
			t.Errorf("mode %s: got HTTP %d", mode, res.Code)
		}
	}
}
