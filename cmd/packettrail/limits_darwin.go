package main

import (
	"packettrail/internal/capture"
	"packettrail/internal/core"
	"packettrail/internal/shaper"
	"packettrail/internal/web"
)

func runLimitHelper(socket string) error { return shaper.RunHelper(socket) }

func newAppLimits(c capture.Capturer, eng *core.Engine) (web.AppLimits, func()) {
	src, ok := c.(shaper.Source)
	if !ok {
		return nil, func() {} // demo mode, or capture did not start
	}
	m := shaper.NewManager(src, func() map[string][2]float64 {
		rates, _ := eng.AppRates(0)
		out := make(map[string][2]float64, len(rates))
		for k, r := range rates {
			out[k] = [2]float64{r.Out * 8 / 1000, r.In * 8 / 1000}
		}
		return out
	})
	return m, m.Close
}
