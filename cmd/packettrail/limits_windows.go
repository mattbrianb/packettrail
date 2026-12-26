package main

import (
	"errors"
	"packettrail/internal/capture"
	"packettrail/internal/core"
	"packettrail/internal/shaper"
	"packettrail/internal/web"
)

func runLimitHelper(string) error { return errors.New("only used on macOS") }

func newAppLimits(c capture.Capturer, _ *core.Engine) (web.AppLimits, func()) {
	if c.Status().Backend == "demo" {
		return nil, func() {}
	}
	m := shaper.NewWindowsManager()
	return m, m.Close
}
