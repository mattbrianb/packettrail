package capture

import "testing"

func TestAppName(t *testing.T) {
	for _, c := range []struct{ path, name, app string }{
		{"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Google Chrome", "/Applications/Google Chrome.app"},
		{"/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper", "Google Chrome", "/Applications/Google Chrome.app"},
		{"/usr/libexec/nsurlsessiond", "nsurlsessiond", ""},
		{"/Users/x/my.app.d/tool", "tool", ""},
		{"curl", "curl", ""},
	} {
		if name, app := AppName(c.path); name != c.name || app != c.app {
			t.Errorf("AppName(%q) = %q, %q", c.path, name, app)
		}
	}
}

func TestPathKey(t *testing.T) {
	for path, want := range map[string]string{
		"/Applications/Sample.app/Contents/Frameworks/Sample Helper.app/Contents/MacOS/Sample Helper": "Sample",
		"/opt/x/sample.app/Contents/MacOS/sample":                                                     "sample",
		"/usr/local/bin/Tool": "tool",
	} {
		if got := PathKey(path); got != want {
			t.Errorf("PathKey(%q) = %q, want %q", path, got, want)
		}
	}
}
