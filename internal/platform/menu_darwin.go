package platform

import (
	"unsafe"

	"github.com/ebitengine/purego/objc"
)

type menuItem struct {
	title, action, key string // no title: a separator; an upper-case key adds Shift
	window             bool   // send the action to the window, not to what has the focus
}

// macOS sends Cmd+A, Cmd+C, Cmd+V and the like to a text field through the menu
// bar, so without an Edit menu they do nothing. Quit closes the window, which
// shuts the app down in order; terminate: would end the process at once.
var appMenus = []struct {
	title string
	items []menuItem
}{
	{"Packet Trail", []menuItem{
		{"Hide Packet Trail", "hide:", "h", false},
		{},
		{"Quit Packet Trail", "performClose:", "q", true},
	}},
	{"Edit", []menuItem{
		{"Undo", "undo:", "z", false},
		{"Redo", "redo:", "Z", false},
		{},
		{"Cut", "cut:", "x", false},
		{"Copy", "copy:", "c", false},
		{"Paste", "paste:", "v", false},
		{"Select All", "selectAll:", "a", false},
	}},
	{"Window", []menuItem{
		{"Minimize", "performMiniaturize:", "m", true},
		{"Close", "performClose:", "w", true},
	}},
}

// setMenu gives the app its menu bar. Call it on the main thread.
func setMenu(win unsafe.Pointer) {
	defer func() { recover() }() // the window works without a menu
	sel := objc.RegisterName
	str := func(s string) objc.ID {
		return objc.ID(objc.GetClass("NSString")).Send(sel("stringWithUTF8String:"), s)
	}
	newMenu := func(title string) objc.ID {
		return objc.ID(objc.GetClass("NSMenu")).Send(sel("alloc")).Send(sel("initWithTitle:"), str(title))
	}
	bar := newMenu("")
	for _, m := range appMenus {
		menu := newMenu(m.title)
		for _, it := range m.items {
			if it.title == "" {
				menu.Send(sel("addItem:"), objc.ID(objc.GetClass("NSMenuItem")).Send(sel("separatorItem")))
				continue
			}
			item := menu.Send(sel("addItemWithTitle:action:keyEquivalent:"), str(it.title), sel(it.action), str(it.key))
			if it.window && win != nil {
				item.Send(sel("setTarget:"), objc.ID(win))
			}
		}
		top := bar.Send(sel("addItemWithTitle:action:keyEquivalent:"), str(m.title), objc.SEL(0), str(""))
		top.Send(sel("setSubmenu:"), menu)
	}
	objc.ID(objc.GetClass("NSApplication")).Send(sel("sharedApplication")).Send(sel("setMainMenu:"), bar)
}
