package web

import "testing"

func TestProbeFilter(t *testing.T) {
	for _, f := range []string{"AS8075+ZA", "AS4294967295+US"} {
		if !validProbeFilter(f) {
			t.Errorf("rejected %q", f)
		}
	}
	for _, f := range []string{"AS0+ZA", "AS4294967296+ZA", "AS8075", "AS123+ZA,DE", "AS1+123", "AS8+ZA\n"} {
		if validProbeFilter(f) {
			t.Errorf("accepted %q", f)
		}
	}
}
