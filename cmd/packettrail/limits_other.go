//go:build !darwin && !windows

package main

import (
	"errors"

	"packettrail/internal/capture"
	"packettrail/internal/core"
	"packettrail/internal/web"
)

func runLimitHelper(string) error { return errors.New("only used on macOS") }

func newAppLimits(capture.Capturer, *core.Engine) (web.AppLimits, func()) { return nil, func() {} }
