package main

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestAskToShow(t *testing.T) {
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/show" || r.Header.Get("X-PacketTrail") != "1" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
		}
		w.WriteHeader(status)
	}))
	defer srv.Close()
	if !askToShow(srv.URL + "/") {
		t.Error("shown window not reported")
	}
	// No window, or an older version without the endpoint.
	for _, status = range []int{http.StatusConflict, http.StatusNotFound, http.StatusMethodNotAllowed} {
		if askToShow(srv.URL + "/") {
			t.Errorf("status %d taken as shown", status)
		}
	}
}

func TestWindowShowerWaitsForStartup(t *testing.T) {
	var expected, open atomic.Bool
	show := windowShower(&expected, open.Load, 2*time.Second)
	if show() {
		t.Fatal("showed a window that does not exist")
	}
	expected.Store(true)
	time.AfterFunc(120*time.Millisecond, func() { open.Store(true) })
	if !show() {
		t.Error("did not wait for the window that was opening")
	}
	open.Store(false)
	time.AfterFunc(120*time.Millisecond, func() { expected.Store(false) })
	start := time.Now()
	if show() || time.Since(start) > time.Second {
		t.Error("kept waiting after the window failed to open")
	}
}
