//go:build windows

// Command SFL is the Windows desktop shell for Scientific Figure Library. It
// starts the packaged Node backend without a console window, shows the local
// web UI in a WebView2 window and stops the backend when the window closes.
// Without the WebView2 runtime it falls back to the default browser.
package main

import (
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	webview2 "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
)

const (
	appTitle     = "Scientific Figure Library"
	windowClass  = "webview" // registered by go-webview2
	mutexName    = `Local\ScientificFigureLibrary.Desktop`
	startTimeout = 90 * time.Second
	stopTimeout  = 10 * time.Second
)

// externalLinks keeps the window on the local client: links and window.open
// calls that leave it go to the default browser through sflOpenExternal.
const externalLinks = `(() => {
  const external = (value) => {
    try {
      const target = new URL(String(value), location.href);
      return (target.protocol === "https:" || target.protocol === "http:") && target.origin !== location.origin ? target.href : "";
    } catch { return ""; }
  };
  document.addEventListener("click", (event) => {
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const href = anchor ? external(anchor.href) : "";
    if (!href) return;
    event.preventDefault();
    window.sflOpenExternal(href);
  }, true);
  const open = window.open;
  window.open = function (value, ...rest) {
    const href = value ? external(value) : "";
    if (!href) return open.call(window, value, ...rest);
    window.sflOpenExternal(href);
    return null;
  };
})();`

const loadingPage = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Scientific Figure Library</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f7f4;color:#23382d;font:16px/1.55 system-ui,"Segoe UI","Microsoft YaHei UI",sans-serif}aside{position:fixed;inset:0 auto 0 0;width:232px;padding:32px 18px;background:#edf1eb;border-right:1px solid #dce4db;font-weight:650}main{margin-left:232px;padding:36px clamp(24px,3.2vw,56px)}h1{font-size:30px;margin:0 0 6px}p{margin:0 0 28px;color:#506354}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:22px}i{height:165px;border:1px solid #dce4db;border-radius:12px;background:#e7ede7}aside i{display:block;height:18px;width:70%;margin-top:20px}aside i:first-child{margin-top:42px}
@media(prefers-reduced-motion:no-preference){.cards i{animation:pulse 1.5s ease-in-out infinite alternate}@keyframes pulse{to{opacity:.6}}}@media(max-width:760px){aside{position:static;width:auto;padding:16px 24px}aside div{display:none}main{margin:0;padding:24px}}
</style></head><body><aside>Scientific Figure Library<div aria-hidden="true"><i></i><i></i><i></i></div></aside><main><h1>图库</h1><p role="status">正在启动本地服务…</p><div class="cards" aria-hidden="true"><i></i><i></i><i></i></div></main></body></html>`

func main() {
	runtime.LockOSThread()
	enableDpiAwareness()
	smoke := flag.Bool("smoke", false, "start the backend, check it and stop it without any window")
	browser := flag.Bool("browser", false, "use the default browser instead of a WebView2 window")
	finishRoot := flag.String("finish-portable", "", "internal: finish a staged Windows update")
	parentPID := flag.Int("parent-pid", 0, "internal: wait for exiting shell")
	recoverPending := flag.Bool("recover-portable", false, "internal: recover interrupted update")
	flag.Parse()
	if *finishRoot != "" {
		if err := runPortableHelper(*finishRoot, *parentPID, *recoverPending); err != nil {
			showError(0, err.Error())
			os.Exit(1)
		}
		return
	}
	root, err := installRoot()
	if err == nil && *smoke {
		err = runSmoke(root)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if err == nil {
		err = run(root, *browser)
	}
	if err != nil {
		showError(0, err.Error())
		os.Exit(1)
	}
}

func installRoot() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Dir(exe), nil
}

func dataDir() string {
	if base := os.Getenv("LOCALAPPDATA"); base != "" {
		return filepath.Join(base, "ScientificFigureLibrary")
	}
	base, _ := os.UserCacheDir()
	return filepath.Join(base, "ScientificFigureLibrary")
}

// openLog keeps the current and the previous session's backend output.
func openLog() (*os.File, string, error) {
	dir := filepath.Join(dataDir(), "logs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, "", err
	}
	current := filepath.Join(dir, "desktop.log")
	os.Rename(current, filepath.Join(dir, "desktop.previous.log"))
	file, err := os.Create(current)
	return file, current, err
}

func run(root string, useBrowser bool) error {
	release, first, err := singleInstance(mutexName)
	if err != nil {
		return err
	}
	release = sync.OnceFunc(release)
	defer release()
	if !first {
		if !focusWindow(windowClass, appTitle) {
			showInfo(0, "Scientific Figure Library 已在运行。")
		}
		return nil
	}
	// Older installations (including roots with user-selected junctions) can
	// still launch normally. Validate update paths only if a journal exists.
	if _, probe := os.Lstat(filepath.Join(root, ".sfl-update", "transaction")); !errors.Is(probe, os.ErrNotExist) {
		if recovery, err := portableRecoveryPending(root); err != nil {
			return err
		} else if recovery {
			return launchPortableHelper(root, os.Getenv("LOCALAPPDATA"), true, release)
		}
	}
	log, logPath, err := openLog()
	if err != nil {
		return fmt.Errorf("无法创建日志文件：%v", err)
	}
	defer log.Close()
	if version, _ := webviewloader.GetInstalledVersion(); version == "" {
		useBrowser = true
	}
	if !useBrowser {
		err = runInWindow(root, log, logPath)
	} else {
		err = runInBrowser(root, log, logPath)
	}
	if errors.Is(err, errClosedDuringStartup) {
		return nil
	}
	if err != nil {
		return err
	}
	return handoffUpdate(root, release)
}

func withLog(err error, logPath string) error {
	return fmt.Errorf("%v\n\n日志：%s", err, logPath)
}

// runInBrowser has the backend open the default browser itself, exactly like
// Start SFL.cmd, and lives until the page's quit button stops the backend.
func runInBrowser(root string, log *os.File, logPath string) error {
	svc, err := backendService(root, true)
	if err != nil {
		return err
	}
	p, err := start(svc, log, startTimeout)
	if err != nil {
		return withLog(err, logPath)
	}
	<-p.done
	p.stop(stopTimeout) // Close the Job handle before installer handoff, even in browser mode.
	if p.err != nil {
		return withLog(fmt.Errorf("%s意外退出：%v", p.name, p.err), logPath)
	}
	return nil
}

var errClosedDuringStartup = errors.New("窗口在本地服务启动前已关闭")

func runInWindow(root string, log *os.File, logPath string) error {
	svc, err := backendService(root, false)
	if err != nil {
		return err
	}
	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     os.Getenv("SFL_WEBVIEW_DEBUG") == "1",
		DataPath:  filepath.Join(dataDir(), "WebView2"),
		AutoFocus: true,
		WindowOptions: webview2.WindowOptions{
			Title:  appTitle,
			Width:  1280,
			Height: 840,
			IconId: 1,
			Center: true,
		},
	})
	if w == nil {
		// go-webview2 shows the window before embedding fails; remove it.
		if hwnd := findWindow(windowClass, appTitle); hwnd != 0 {
			destroyWindow(hwnd)
		}
		fmt.Fprintln(log, "[SFL desktop] WebView2 could not start; using the default browser")
		return runInBrowser(root, log, logPath)
	}
	w.SetSize(960, 640, webview2.HintMin)
	w.Init(externalLinks)
	if err := w.Bind("sflOpenExternal", openExternal); err != nil {
		return err
	}
	w.SetHtml(loadingPage)

	var closing atomic.Bool
	type startup struct {
		proc *process
		err  error
	}
	started := make(chan startup, 1)
	go func() {
		p, err := start(svc, log, startTimeout)
		started <- startup{p, err}
		if closing.Load() {
			return
		}
		if err != nil {
			w.Dispatch(func() { w.Destroy() })
			return
		}
		w.Dispatch(func() {
			if !closing.Load() {
				w.Navigate(p.launch.URL)
			}
		})
		<-p.done
		if !closing.Load() {
			w.Dispatch(func() { w.Destroy() })
		}
	}()
	w.Run()
	closing.Store(true)
	// Even closing the startup skeleton must not leave the Node process running.
	select {
	case state := <-started:
		if state.err != nil {
			return withLog(state.err, logPath)
		}
		state.proc.stop(stopTimeout)
		if state.proc.err != nil {
			return withLog(state.proc.err, logPath)
		}
	default:
		state := <-started
		if state.proc != nil {
			state.proc.stop(stopTimeout)
		}
		return errClosedDuringStartup
	}
	return nil
}

// runSmoke exercises node resolution, the launch handshake, an authenticated
// request and a clean shutdown, for packaging checks without a desktop.
func runSmoke(root string) error {
	svc, err := backendService(root, false)
	if err != nil {
		return err
	}
	p, err := start(svc, os.Stderr, startTimeout)
	if err != nil {
		return err
	}
	response, err := p.request(http.MethodGet, "/api/state")
	if err != nil {
		p.kill()
		return err
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		p.kill()
		return fmt.Errorf("/api/state returned %s", response.Status)
	}
	p.stop(stopTimeout)
	if p.err != nil {
		return errors.New("backend did not exit cleanly: " + p.err.Error())
	}
	fmt.Printf("SFL desktop smoke passed: %s %s\n", svc.command, p.launch.Version)
	return nil
}
