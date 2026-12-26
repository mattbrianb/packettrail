package platform

import (
	"bytes"
	"image/png"
	"testing"
)

func TestAppIcon(t *testing.T) {
	for _, path := range []string{"/System/Library/CoreServices/Finder.app", "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder"} {
		b, err := AppIcon(path, 64)
		if err != nil {
			t.Fatal(err)
		}
		img, err := png.Decode(bytes.NewReader(b))
		if err != nil || img.Bounds().Dx() < 64 || img.Bounds().Dx() > 256 {
			t.Errorf("%s: %v %v", path, img.Bounds(), err)
		}
	}
	if _, err := AppIcon("/usr/bin/true", 64); err == nil {
		t.Error("a plain program got an icon")
	}
}
