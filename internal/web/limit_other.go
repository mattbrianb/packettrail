//go:build !windows

package web

import (
	"context"
	"errors"
)

func applyUploadLimit(context.Context, string, string, string, uint64) (uint64, error) {
	return 0, errors.New("Windows QoS is unavailable on this platform")
}

func previewLimits(context.Context, string, string) ([]byte, error) {
	return nil, errors.New("Windows QoS is unavailable on this platform")
}
