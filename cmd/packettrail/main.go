// Command packettrail is a portable per-application network traffic monitor.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"packettrail/internal/capture"
	"packettrail/internal/core"
	"packettrail/internal/enrich"
	"packettrail/internal/monitor"
	"packettrail/internal/peering"
	"packettrail/internal/platform"
	"packettrail/internal/store"
	"packettrail/internal/sysmon"
	"packettrail/internal/tools"
	"packettrail/internal/updater"
	"packettrail/internal/web"
)

var version = "1.0.0"

// Publisher and copyright, shown by --version and in the app's About section.
// Keep in step with winres/winres.json (the Windows file details).
const (
	publisher = "Matthew Burnett"
	copyright = "© 2026 Matthew Burnett"
)

type config struct {
	port       int
	dataDir    string
	noElevate  bool
	limited    bool
	browser    bool
	headless   bool
	selftest   int
	retention  int
	loopback   bool
	relaunched bool
	demo       bool
	noGeoDL    bool
	iperf3Path string
}

func main() {
	var c config
	flag.StringVar(&c.iperf3Path, "iperf3", "", "absolute path to an installed iperf3 executable")
	flag.IntVar(&c.port, "port", 47810, "dashboard port on 127.0.0.1 (falls back to a free port if taken)")
	flag.StringVar(&c.dataDir, "data", "", "data folder for history and GeoIP files (default: stable per-user PacketTrail folder)")
	flag.BoolVar(&c.noElevate, "no-elevate", false, "Windows: do not ask for administrator rights at start")
	flag.BoolVar(&c.limited, "limited", false, "force connections-only mode (no byte counts)")
	flag.BoolVar(&c.browser, "browser", false, "open the dashboard in the default browser instead of a window")
	flag.BoolVar(&c.headless, "headless", false, "do not open any UI; just capture and serve the dashboard")
	flag.IntVar(&c.selftest, "selftest", 0, "capture for N seconds, print a diagnostic report and exit")
	flag.IntVar(&c.retention, "retention", 90, "days of history to keep")
	flag.BoolVar(&c.loopback, "loopback", false, "include loopback (127.0.0.1 / ::1) traffic")
	flag.BoolVar(&c.relaunched, "relaunched", false, "internal: set when restarted elevated")
	flag.BoolVar(&c.demo, "demo", false, "test aid: real connections with synthetic byte counts, stored in packettrail-demo.db")
	flag.BoolVar(&c.noGeoDL, "no-geoip-download", false, "skip automatic GeoIP refresh after upgrading")
	showVersion := flag.Bool("version", false, "print version and exit")
	install := flag.Bool("install", false, "Linux: add PacketTrail to your applications menu, then exit")
	uninstall := flag.Bool("uninstall", false, "Linux: remove PacketTrail from your applications menu, then exit")
	limitHelper := flag.String("limit-helper", "", "internal: applies app bandwidth limits as root (macOS)")
	flag.Parse()
	if *limitHelper != "" {
		if err := runLimitHelper(*limitHelper); err != nil {
			fmt.Fprintln(os.Stderr, "limit helper:", err)
			os.Exit(1)
		}
		return
	}
	if *showVersion {
		fmt.Println("PacketTrail", version, runtime.GOOS+"/"+runtime.GOARCH)
		fmt.Println(copyright)
		return
	}
	if *install || *uninstall {
		os.Exit(launcher(*install))
	}

	dataDir, err := resolveDataDir(c.dataDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "data folder:", err)
		os.Exit(1)
	}
	c.dataDir = dataDir
	if c.selftest > 0 {
		os.Exit(selfTest(c))
	}

	logf, _ := os.OpenFile(filepath.Join(dataDir, "packettrail.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if logf != nil {
		trimLog(logf)
		log.SetOutput(io.MultiWriter(os.Stderr, logf))
	}
	log.Printf("packettrail %s starting (%s/%s), data folder %s", version, runtime.GOOS, runtime.GOARCH, dataDir)

	// Another instance already running? Just show it.
	if !c.relaunched {
		if url := probe(c.port); url != "" {
			log.Printf("already running at %s", url)
			if !c.headless {
				showRunning(url, c)
			}
			return
		}
	}

	if runtime.GOOS == "windows" && !platform.IsElevated() && !c.noElevate && !c.limited && !c.relaunched && !c.demo {
		if err := platform.RelaunchElevated(relaunchArgs()); err == nil {
			log.Printf("restarted with administrator rights")
			return
		} else {
			log.Printf("elevation not granted (%v): running in connections-only mode", err)
		}
	}
	releaseInstallMutex := platform.HoldInstallMutex()
	updatePath, err := run(c)
	releaseInstallMutex()
	if err != nil {
		log.Printf("fatal: %v", err)
		os.Exit(1)
	}
	if updatePath != "" {
		if err := platform.OpenUpdate(updatePath); err != nil {
			log.Printf("could not open update installer: %v", err)
			os.Exit(1)
		}
	}
}

// launcher adds or removes the Linux applications-menu entry.
func launcher(add bool) int {
	if !add {
		if err := platform.UninstallLauncher(); err != nil {
			fmt.Fprintln(os.Stderr, "uninstall:", err)
			return 1
		}
		fmt.Println("Removed PacketTrail from your applications menu.")
		return 0
	}
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "install:", err)
		return 1
	}
	entry, err := platform.InstallLauncher(exe)
	if err != nil {
		fmt.Fprintln(os.Stderr, "install:", err)
		return 1
	}
	fmt.Println("Added PacketTrail to your applications menu:", entry)
	fmt.Println("It runs", exe, "- keep the file there, or run --install again after moving it.")
	return 0
}

func relaunchArgs() []string {
	args := []string{}
	for _, a := range os.Args[1:] {
		if a != "-relaunched" && a != "--relaunched" {
			args = append(args, a)
		}
	}
	return append(args, "--relaunched")
}

// resolveDataDir uses stable per-user storage. A temporary extraction folder
// must never become the default home for history or GeoIP databases.
// --data remains available for explicit portable installations.
func resolveDataDir(flagVal string) (string, error) {
	try := func(d string) bool {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return false
		}
		f, err := os.CreateTemp(d, ".write-test-*")
		if err != nil {
			return false
		}
		f.Close()
		os.Remove(f.Name())
		return true
	}
	if flagVal != "" {
		if !try(flagVal) {
			return "", fmt.Errorf("%s is not writable", flagVal)
		}
		return filepath.Abs(flagVal)
	}
	cfg, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	d := filepath.Join(cfg, "packettrail")
	if !try(d) {
		return "", fmt.Errorf("data folder %s is not writable", d)
	}
	return d, nil
}

func trimLog(f *os.File) {
	if st, err := f.Stat(); err == nil && st.Size() > 5<<20 {
		f.Truncate(0)
		f.Seek(0, io.SeekStart)
	}
}

// probe returns the dashboard URL if a packettrail instance answers on port.
func probe(port int) string {
	url := fmt.Sprintf("http://127.0.0.1:%d/", port)
	cl := http.Client{Timeout: 700 * time.Millisecond}
	resp, err := cl.Get(url + "api/status")
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if strings.Contains(string(b), `"app":"packettrail"`) {
		return url
	}
	return ""
}

// showRunning brings the copy that is already running to the front. If it has
// no window (it was started with --headless or --browser), this process shows
// one. The browser is only for --browser, or when no app window is possible.
func showRunning(url string, c config) {
	if c.browser {
		platform.OpenURL(url)
		return
	}
	if askToShow(url) {
		return
	}
	release := platform.HoldInstallMutex()
	defer release()
	if platform.RunWindow(url, c.dataDir, "Packet Trail") {
		return
	}
	if closed := platform.OpenAppWindow(url, c.dataDir); closed != nil {
		<-closed
		return
	}
	platform.OpenURL(url)
}

// askToShow asks the running copy to show its window and reports whether it did.
func askToShow(url string) bool {
	platform.AllowForeground()
	req, err := http.NewRequest(http.MethodPost, url+"api/show", nil)
	if err != nil {
		return false
	}
	req.Header.Set("X-PacketTrail", "1")
	cl := http.Client{Timeout: showWait + 2*time.Second}
	resp, err := cl.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

// showWait covers a second launch while the first window is still opening.
const showWait = 5 * time.Second

// windowShower returns the function behind /api/show. While expected is set a
// window is on its way, so it waits for it.
func windowShower(expected *atomic.Bool, show func() bool, wait time.Duration) func() bool {
	return func() bool {
		for deadline := time.Now().Add(wait); ; time.Sleep(50 * time.Millisecond) {
			if show() {
				return true
			}
			if !expected.Load() || time.Now().After(deadline) {
				return false
			}
		}
	}
}

type nullCapture struct{ err string }

func (n nullCapture) Start(capture.Sink) error { return nil }
func (n nullCapture) Stop()                    {}
func (n nullCapture) Status() capture.Status {
	return capture.Status{Backend: "none", Mode: "none", Error: n.err}
}

func run(c config) (string, error) {
	dbName := "packettrail.db"
	if c.demo {
		dbName = "packettrail-demo.db"
	}
	_, historyErr := os.Stat(filepath.Join(c.dataDir, dbName))
	st, err := store.Open(filepath.Join(c.dataDir, dbName))
	if err != nil {
		return "", fmt.Errorf("open history database: %w", err)
	}
	defer st.Close()
	enr := enrich.New(c.dataDir, st)
	defer enr.Close()

	capt, procs := capture.New(capture.Options{Unprivileged: c.limited})
	if c.demo {
		capt = newDemoCapture()
	}
	eng := core.NewEngine(procs)
	eng.Loopback = c.loopback
	eng.DNS.Load(st.LoadDNS(time.Now().Add(-14 * 24 * time.Hour).Unix()))
	var active capture.Capturer = capt
	if err := capt.Start(eng.Sink()); err != nil {
		log.Printf("capture failed to start: %v", err)
		active = nullCapture{err: err.Error()}
	} else {
		s := capt.Status()
		log.Printf("capture: %s (%s mode) %s", s.Backend, s.Mode, s.Detail)
	}

	mons := monitor.New(st, tools.Echo)
	if err := mons.Start(); err != nil {
		log.Printf("monitors: %v", err)
	}
	defer mons.Stop()
	sys := sysmon.New(2 * time.Second)
	sys.Start()
	defer sys.Stop()

	var flushMu sync.Mutex
	flush := func() {
		flushMu.Lock()
		defer flushMu.Unlock()
		mons.Flush()
		f, s, a := eng.TakePending()
		d := eng.DNS.TakeDirty()
		if err := st.Write(f, s, a, d); err != nil {
			log.Printf("history write failed: %v", err)
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var bg sync.WaitGroup
	if !c.demo && !c.noGeoDL {
		marker := filepath.Join(c.dataDir, "geoip-app-version")
		previous, readErr := os.ReadFile(marker)
		if string(previous) != version {
			bg.Add(1)
			go func() {
				defer bg.Done()
				if historyErr == nil || readErr == nil {
					if err := enr.RefreshAfterUpgrade(ctx); err != nil {
						log.Printf("GeoIP upgrade refresh: %v", err)
						return
					}
				}
				if err := os.WriteFile(marker, []byte(version), 0600); err != nil {
					log.Printf("GeoIP version marker: %v", err)
				}
			}()
		}
	}
	bg.Add(1)
	go func() {
		defer bg.Done()
		ft := time.NewTicker(10 * time.Second)
		mt := time.NewTicker(time.Minute)
		defer ft.Stop()
		defer mt.Stop()
		lastMaint := time.Time{}
		for {
			select {
			case <-ctx.Done():
				return
			case <-ft.C:
				flush()
			case <-mt.C:
				eng.Maintain()
				if time.Since(lastMaint) > time.Hour {
					lastMaint = time.Now()
					flushMu.Lock()
					if err := st.Maintain(c.retention); err != nil {
						log.Printf("history maintenance: %v", err)
					}
					flushMu.Unlock()
				}
			}
		}
	}()

	shutdown := make(chan struct{})
	pendingUpdate := make(chan string, 1)
	var shutOnce sync.Once
	stop := func() { shutOnce.Do(func() { close(shutdown); platform.CloseWindow() }) }

	updateDir := platform.DownloadsDir()
	if updateDir == "" {
		updateDir = filepath.Join(c.dataDir, "updates")
	}
	updates := updater.New(version, updateDir)
	go updates.Run(ctx)
	var window atomic.Bool // the app window is open or on its way
	window.Store(!c.headless && !c.browser)
	opts := web.Options{
		Show:       windowShower(&window, platform.ShowWindow, showWait),
		Iperf3Path: c.iperf3Path,
		System:     sys,
		Updater:    updates,
		Version:    version,
		Copyright:  copyright,
		HostName:   map[bool]string{true: "DEMO-PC"}[c.demo],
		DataDir:    c.dataDir,
		CanElevate: platform.CanElevate() && !platform.IsElevated(),
		Flush:      flush,
		OpenURL:    platform.OpenURL,
		Reveal:     platform.Reveal,
		ListSep:    platform.ListSeparator(),
		ExportDir:  platform.DownloadsDir(),
		AppIcon:    platform.AppIcon,
		Monitors:   mons,
		Gateway:    platform.DefaultGateway,
		DNSServers: platform.DNSServers,
		Peering:    peering.NewDetector(st, enr, tools.Echo),
		PeeringDB:  peering.NewClient(st),
	}
	if opts.ExportDir == "" {
		opts.ExportDir = filepath.Join(c.dataDir, "exports")
	}
	opts.OpenUpdate = func(path string) error {
		if runtime.GOOS == "windows" {
			select {
			case pendingUpdate <- path:
				go stop()
				return nil
			default:
				return fmt.Errorf("update installer is already opening")
			}
		}
		return platform.OpenUpdate(path)
	}
	if opts.CanElevate {
		opts.Elevate = func() error {
			if err := platform.RelaunchElevated(relaunchArgs()); err != nil {
				return err
			}
			go func() { time.Sleep(300 * time.Millisecond); stop() }()
			return nil
		}
	}
	limits, closeLimits := newAppLimits(active, eng)
	defer closeLimits()
	opts.Limits = limits
	srv := web.New(eng, st, enr, active, opts)

	l, err := listenWait(c.port, c.relaunched)
	if err != nil {
		return "", err
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/", l.Addr().(*net.TCPAddr).Port)
	hs := &http.Server{Handler: srv.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go hs.Serve(l)
	log.Printf("dashboard: %s", url)

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	go func() {
		select {
		case <-sig:
			stop()
		case <-shutdown:
		}
	}()

	runWindow := func() bool {
		defer window.Store(false)
		return platform.RunWindow(url, c.dataDir, "Packet Trail")
	}
	switch {
	case c.headless:
		fmt.Println("Dashboard:", url, "(Ctrl+C to stop)")
		<-shutdown
	case !c.browser && runWindow():
		stop() // window closed
	default:
		fmt.Println("Dashboard:", url, "(Ctrl+C to stop)")
		var closed <-chan struct{} // set when the dashboard has its own app window
		if !c.browser {
			closed = platform.OpenAppWindow(url, c.dataDir)
		}
		if closed == nil {
			if err := platform.OpenURL(url); err != nil {
				fmt.Println("Open this address in your browser:", url)
			}
		}
		if runtime.GOOS == "linux" && !platform.LauncherInstalled() {
			fmt.Println("Tip: run PacketTrail with --install to add it to your applications menu.")
		}
		select {
		case <-shutdown:
		case <-closed: // closing the app window quits PacketTrail, as with the native window
			stop()
		}
	}

	log.Printf("shutting down")
	sctx, scancel := context.WithTimeout(context.Background(), 2*time.Second)
	hs.Shutdown(sctx)
	scancel()
	capt.Stop()
	cancel()
	bg.Wait()
	flush()
	select {
	case path := <-pendingUpdate:
		return path, nil
	default:
		return "", nil
	}
}

// listenWait binds the dashboard port. After an elevated restart the old
// instance may still hold the port for a moment, so wait for it.
func listenWait(port int, wait bool) (net.Listener, error) {
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	deadline := time.Now().Add(10 * time.Second)
	for {
		l, err := net.Listen("tcp", addr)
		if err == nil {
			return l, nil
		}
		if !wait || time.Now().After(deadline) {
			log.Printf("port %d unavailable (%v); using a random port", port, err)
			return net.Listen("tcp", "127.0.0.1:0")
		}
		time.Sleep(250 * time.Millisecond)
	}
}
