package platform

import (
	"unsafe"

	"github.com/ebitengine/purego"
)

// windowSize is the starting size of the GTK window; the window manager
// shrinks it to fit smaller screens.
func windowSize() (w, h int) { return 1280, 820 }

func placeWindow(win unsafe.Pointer) {}

func setMenu(win unsafe.Pointer) {}

// raiseWindow must run on the main thread. Some Wayland desktops only mark the
// window as wanting attention.
func raiseWindow(win unsafe.Pointer) {
	defer func() { recover() }()
	var present func(unsafe.Pointer)
	purego.RegisterLibFunc(&present, purego.RTLD_DEFAULT, "gtk_window_present")
	present(win)
}
