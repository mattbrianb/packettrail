//go:build !windows && !darwin

package platform

import "errors"

// AppIcon is not implemented here; the dashboard falls back to a
// lettered tile.
func AppIcon(path string, size int) ([]byte, error) { return nil, errors.New("not supported") }
