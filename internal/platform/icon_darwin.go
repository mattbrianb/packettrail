package platform

import (
	"bytes"
	"errors"
	"runtime"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"

	"packettrail/internal/capture"
)

var appKit = sync.OnceValue(func() error {
	_, err := purego.Dlopen("/System/Library/Frameworks/AppKit.framework/AppKit", purego.RTLD_LAZY|purego.RTLD_GLOBAL)
	return err
})

// AppIcon returns the icon of the application that path belongs to, as a PNG.
// Other programs only have a generic icon, so for those the dashboard keeps its
// lettered tile.
func AppIcon(path string, size int) (png []byte, err error) {
	if _, app := capture.AppName(path + "/Contents/"); app != "" {
		path = app
	} else {
		return nil, errors.New("not an application")
	}
	if err := appKit(); err != nil {
		return nil, err
	}
	defer func() {
		if recover() != nil {
			png, err = nil, errors.New("could not read the icon")
		}
	}()
	runtime.LockOSThread() // for the autorelease pool
	defer runtime.UnlockOSThread()
	sel := objc.RegisterName
	class := func(name string) objc.ID { return objc.ID(objc.GetClass(name)) }
	pool := class("NSAutoreleasePool").Send(sel("new"))
	defer pool.Send(sel("drain"))

	icon := class("NSWorkspace").Send(sel("sharedWorkspace")).
		Send(sel("iconForFile:"), class("NSString").Send(sel("stringWithUTF8String:"), path))
	rect := nsRect{0, 0, float64(size), float64(size)}
	image := icon.Send(sel("CGImageForProposedRect:context:hints:"), unsafe.Pointer(&rect), objc.ID(0), objc.ID(0))
	if image == 0 {
		return nil, errors.New("no icon")
	}
	rep := class("NSBitmapImageRep").Send(sel("alloc")).Send(sel("initWithCGImage:"), image)
	defer rep.Send(sel("release"))
	const pngType = 4
	data := rep.Send(sel("representationUsingType:properties:"), pngType, class("NSDictionary").Send(sel("dictionary")))
	n := int(data.Send(sel("length")))
	if n == 0 {
		return nil, errors.New("no icon data")
	}
	return bytes.Clone(unsafe.Slice(objc.Send[*byte](data, sel("bytes")), n)), nil
}
