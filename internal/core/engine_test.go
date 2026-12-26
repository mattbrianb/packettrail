package core

import (
	"net/netip"
	"testing"
	"time"

	"packettrail/internal/capture"
)

func TestAppParts(t *testing.T) {
	e := NewEngine(nil)
	send := func(p capture.ProcInfo, in uint64) {
		e.Flows([]capture.FlowEvent{{Time: time.Now(), PID: p.PID, Proc: &p, Proto: capture.TCP, Dir: capture.DirOut, In: in,
			Local: netip.MustParseAddrPort("192.0.2.1:50000"), Remote: netip.MustParseAddrPort("198.51.100.1:443")}})
	}
	const app = "/Applications/Browser.app"
	send(capture.ProcInfo{PID: 1, Name: "Browser", Key: "browser", App: app, Path: app + "/Contents/MacOS/Browser"}, 10)
	if p := e.Apps()["browser"].Parts; p != nil {
		t.Errorf("a single executable was listed as parts: %+v", p)
	}
	send(capture.ProcInfo{PID: 2, Name: "Browser", Key: "browser", App: app, Path: app + "/Contents/Helpers/Browser Helper"}, 300)
	send(capture.ProcInfo{PID: 3, Name: "tool", Key: "tool", Path: "/usr/bin/tool"}, 7)
	apps := e.Apps()
	b := apps["browser"]
	if len(apps) != 2 || b.Path != app || len(b.PIDs) != 2 || len(b.Parts) != 2 {
		t.Fatalf("apps = %+v", apps)
	}
	if p := b.Parts[1]; p.Name != "Browser Helper" || p.In != 300 || len(p.PIDs) != 1 || p.PIDs[0] != 2 {
		t.Errorf("helper = %+v", p)
	}
	if apps["tool"].Parts != nil {
		t.Error("a plain program has parts")
	}
}
