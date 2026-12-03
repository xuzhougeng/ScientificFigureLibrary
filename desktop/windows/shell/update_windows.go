//go:build windows

package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/sys/windows"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

const readySchema = "figure-library.pending-update.v1"
const manifestName = "install-manifest.json"

type updateFile struct {
	File   string `json:"file"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}
type pendingUpdate struct {
	Schema      string       `json:"schema"`
	Mode        string       `json:"mode"`
	Version     string       `json:"version"`
	SetupPath   string       `json:"setupPath"`
	SetupSHA256 string       `json:"setupSha256"`
	OldFiles    []updateFile `json:"oldFiles"`
	NewFiles    []updateFile `json:"newFiles"`
}

var coreVersion = `(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)`
var stableVersion = regexp.MustCompile(`^` + coreVersion + `$`)
var currentVersion = regexp.MustCompile(`^` + coreVersion + `(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)
var digestPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func newer(next, current string) bool {
	if len(next) > 64 || len(current) > 128 || !stableVersion.MatchString(next) {
		return false
	}
	installed := currentVersion.FindStringSubmatch(current)
	if installed == nil {
		return false
	}
	for _, part := range strings.Split(installed[4], ".") {
		if len(part) > 1 && part[0] == '0' && strings.Trim(part, "0123456789") == "" {
			return false
		}
	}
	a, b := strings.Split(next, "."), installed[1:4]
	for i := range a {
		if len(a[i]) != len(b[i]) {
			return len(a[i]) > len(b[i])
		}
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	return installed[4] != ""
}

// All mutable paths must be normal local drive paths, without aliases or any
// reparse point in existing ancestors (junctions are not always Go symlinks).
func checkedPath(name string, allowMissing bool) error {
	vol := filepath.VolumeName(name)
	if len(vol) != 2 || vol[1] != ':' || !filepath.IsAbs(name) || filepath.Clean(name) != name {
		return fmt.Errorf("不支持的更新路径：%s", name)
	}
	rest := strings.TrimPrefix(strings.TrimPrefix(name, vol), `\`)
	parts := strings.Split(rest, `\`)
	here := vol + `\`
	missing := false
	for i, part := range parts {
		if part == "" || !filepath.IsLocal(part) || strings.ContainsAny(part, `:*?"<>|~/`) || strings.TrimRight(part, ". ") != part {
			return fmt.Errorf("更新路径含有不安全的名称：%s", part)
		}
		here = filepath.Join(here, part)
		if missing {
			continue
		}
		ptr, e := windows.UTF16PtrFromString(here)
		if e != nil {
			return e
		}
		attr, e := windows.GetFileAttributes(ptr)
		if e != nil {
			if allowMissing && (errors.Is(e, windows.ERROR_FILE_NOT_FOUND) || errors.Is(e, windows.ERROR_PATH_NOT_FOUND)) {
				missing = true
				continue
			}
			return e
		}
		if attr&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || (i < len(parts)-1 && attr&windows.FILE_ATTRIBUTE_DIRECTORY == 0) {
			return fmt.Errorf("更新路径不是普通目录或文件：%s", here)
		}
	}
	return nil
}

// Keep the executable open without share-write/share-delete from digest check
// through CreateProcess. Never let Go resolve an executable through PATH.
func openReadOnly(name string) (*os.File, error) {
	if e := checkedPath(name, false); e != nil {
		return nil, e
	}
	ptr, e := windows.UTF16PtrFromString(name)
	if e != nil {
		return nil, e
	}
	h, e := windows.CreateFile(ptr, windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if e != nil {
		return nil, e
	}
	f := os.NewFile(uintptr(h), name)
	var info windows.ByHandleFileInformation
	e = windows.GetFileInformationByHandle(h, &info)
	if e != nil || info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		f.Close()
		if e == nil {
			e = fmt.Errorf("不是普通文件：%s", name)
		}
		return nil, e
	}
	return f, nil
}
func readJSON(name string, dst any) error {
	f, e := openReadOnly(name)
	if e != nil {
		return e
	}
	defer f.Close()
	const limit = 8 << 20
	b, e := io.ReadAll(io.LimitReader(f, limit+1))
	if e != nil {
		return e
	}
	if len(b) > limit {
		return errors.New("更新清单过大")
	}
	return json.Unmarshal(b, dst)
}
func hashReader(f *os.File) (string, int64, error) {
	s := sha256.New()
	n, e := io.Copy(s, f)
	return hex.EncodeToString(s.Sum(nil)), n, e
}
func hashFile(name string) (string, int64, error) {
	f, e := openReadOnly(name)
	if e != nil {
		return "", 0, e
	}
	defer f.Close()
	return hashReader(f)
}
func readPending(root string) (pendingUpdate, error) {
	var p pendingUpdate
	e := readJSON(filepath.Join(root, ".sfl-update", "ready.json"), &p)
	if e != nil {
		return p, e
	}
	if p.Schema != readySchema || len(p.Version) > 64 || !stableVersion.MatchString(p.Version) {
		return p, errors.New("待安装的更新清单无效")
	}
	switch p.Mode {
	case "installer":
		if !digestPattern.MatchString(p.SetupSHA256) || p.SetupPath == "" || p.NewFiles != nil || p.OldFiles != nil {
			return p, errors.New("安装器更新清单无效")
		}
	case "portable":
		if p.SetupPath != "" || p.SetupSHA256 != "" || len(p.OldFiles) == 0 || len(p.NewFiles) == 0 {
			return p, errors.New("便携更新清单无效")
		}
	default:
		return p, errors.New("不支持的更新方式")
	}
	return p, nil
}

var uninstallerName = regexp.MustCompile(`(?i)^unins[0-9]{3}\.(exe|dat)$`)

func installerMode(root string) (bool, error) {
	entries, e := os.ReadDir(root)
	if e != nil {
		return false, e
	}
	pairs := map[string]int{}
	for _, entry := range entries {
		n := strings.ToLower(entry.Name())
		if !uninstallerName.MatchString(n) {
			continue
		}
		f, e := openReadOnly(filepath.Join(root, entry.Name()))
		if e != nil {
			return false, e
		}
		info, statErr := f.Stat()
		f.Close()
		if statErr != nil || info.Size() == 0 {
			return false, errors.New("安装器文件不完整，请手动更新")
		}
		pairs[n[:8]]++
	}
	for _, count := range pairs {
		if count != 2 {
			return false, errors.New("安装器文件不完整，请手动更新")
		}
	}
	return len(pairs) > 0, nil
}
func checkMode(root string, mode string) error {
	b, e := installerMode(root)
	if e != nil {
		return e
	}
	if b != (mode == "installer") {
		return errors.New("更新包与当前安装方式不一致")
	}
	return nil
}
func installerCommand(root, local string, p pendingUpdate) (string, []string, error) {
	if e := checkedPath(root, false); e != nil {
		return "", nil, e
	}
	if e := checkMode(root, "installer"); e != nil {
		return "", nil, e
	}
	var old struct{ Schema, Target, RuntimeMode, Version string }
	if e := readJSON(filepath.Join(root, manifestName), &old); e != nil {
		return "", nil, e
	}
	if old.Schema != "figure-library.local-install.v1" || old.Target != "windows-x64" || old.RuntimeMode != "bundled" || !newer(p.Version, old.Version) {
		return "", nil, errors.New("安装目标或版本不匹配")
	}
	if local == "" {
		return "", nil, errors.New("找不到用户更新目录")
	}
	expected := filepath.Join(local, "ScientificFigureLibrary", "updates", p.Version, "ScientificFigureLibrary-"+p.Version+"-windows-x64-setup.exe")
	if !strings.EqualFold(p.SetupPath, expected) || !digestPattern.MatchString(p.SetupSHA256) {
		return "", nil, errors.New("安装器目录或摘要无效")
	}
	if e := checkedPath(expected, false); e != nil {
		return "", nil, e
	}
	return expected, []string{"/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SFLRESTART", "/DIR=" + root}, nil
}

type spawnUpdate func(exe string, args []string, dir string) error

func spawnDirect(exe string, args []string, dir string) error {
	cmd := exec.Command(exe, args...)
	cmd.Dir = dir
	if e := cmd.Start(); e != nil {
		return e
	}
	return cmd.Process.Release()
}
func startVerified(exe, digest string, args []string, dir string, release func(), spawn spawnUpdate) error {
	f, e := openReadOnly(exe)
	if e != nil {
		return e
	}
	defer f.Close()
	actual, _, e := hashReader(f)
	if e != nil {
		return e
	}
	if !digestPattern.MatchString(digest) || actual != digest {
		return errors.New("更新文件校验失败，未运行")
	}
	release()
	return spawn(exe, args, dir)
}
func helperLocation(local, hash string) string {
	return filepath.Join(local, "ScientificFigureLibrary", "updates", "helpers", hash, "SFL-updater.exe")
}
func copyHelper(exe, local string) (string, string, error) {
	f, e := openReadOnly(exe)
	if e != nil {
		return "", "", e
	}
	defer f.Close()
	digest, _, e := hashReader(f)
	if e != nil {
		return "", "", e
	}
	to := helperLocation(local, digest)
	if e := checkedPath(to, true); e != nil {
		return "", "", e
	}
	if e = os.MkdirAll(filepath.Dir(to), 0700); e != nil {
		return "", "", e
	}
	if e = checkedPath(filepath.Dir(to), false); e != nil {
		return "", "", e
	}
	if _, e = f.Seek(0, 0); e != nil {
		return "", "", e
	}
	out, e := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
	if errors.Is(e, os.ErrExist) { // Verify before execution; never overwrite an unknown file.
		return to, digest, nil
	}
	if e != nil {
		return "", "", e
	}
	_, e = io.Copy(out, f)
	if closeErr := out.Close(); e == nil {
		e = closeErr
	}
	if e != nil {
		os.Remove(to)
		return "", "", e
	}
	return to, digest, nil
}
func launchPortableHelper(root, local string, recovery bool, release func()) error {
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	if !strings.EqualFold(exe, filepath.Join(root, "SFL.exe")) || local == "" {
		return errors.New("仅支持从已安装的 SFL.exe 更新")
	}
	helper, digest, e := copyHelper(exe, local)
	if e != nil {
		return e
	}
	args := []string{"--finish-portable", root, "--parent-pid", strconv.Itoa(os.Getpid())}
	if recovery {
		args = append(args, "--recover-portable")
	}
	return startVerified(helper, digest, args, root, release, spawnDirect)
}

// Called only after a clean backend exit and after its Job handle was closed.
func handoffUpdate(root string, release func()) error {
	if _, e := os.Lstat(filepath.Join(root, ".sfl-update", "ready.json")); errors.Is(e, os.ErrNotExist) {
		return nil
	}
	p, e := readPending(root)
	if errors.Is(e, os.ErrNotExist) {
		return nil
	}
	if e != nil {
		return e
	}
	local := os.Getenv("LOCALAPPDATA")
	if e = checkMode(root, p.Mode); e != nil {
		return e
	}
	if p.Mode == "installer" {
		exe, args, e := installerCommand(root, local, p)
		if e != nil {
			return e
		}
		return startVerified(exe, p.SetupSHA256, args, root, release, spawnDirect)
	}
	if e = preparePortable(root, p); e != nil {
		return e
	}
	return launchPortableHelper(root, local, false, release)
}
func runPortableHelper(root string, pid int, recovery bool) error {
	if pid <= 0 || pid == os.Getpid() {
		return errors.New("缺少上一个 SFL 进程标识")
	}
	if e := checkedPath(root, false); e != nil {
		return e
	}
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	d, _, e := hashFile(exe)
	if e != nil {
		return e
	}
	if !strings.EqualFold(exe, helperLocation(os.Getenv("LOCALAPPDATA"), d)) {
		return errors.New("更新助手位置不正确")
	}
	h, e := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if e == nil {
		event, werr := windows.WaitForSingleObject(h, 30000)
		windows.CloseHandle(h)
		if werr != nil || event != windows.WAIT_OBJECT_0 {
			return errors.New("原 SFL 进程未退出，未更新")
		}
	} else if !errors.Is(e, windows.ERROR_INVALID_PARAMETER) {
		return e
	}
	release, first, e := singleInstance(mutexName)
	if e != nil {
		return e
	}
	owned := true
	defer func() {
		if owned {
			release()
		}
	}()
	if !first {
		return errors.New("另一 SFL 实例已打开，未更新")
	}
	if e = checkMode(root, "portable"); e != nil {
		return e
	}
	if recovery {
		found, e := portableRecoveryPending(root)
		if e != nil {
			return e
		}
		if !found {
			return errors.New("没有待恢复的更新")
		}
		if e = recoverPortable(root); e != nil {
			return e
		}
	} else {
		p, e := readPending(root)
		if e != nil {
			return e
		}
		if p.Mode != "portable" {
			return errors.New("不支持的更新模式")
		}
		if e = applyPortable(root, p); e != nil {
			return e
		}
	}
	// Do not relaunch a changed binary. The inventory was validated by the transaction.
	var installed struct {
		Schema, Target string
		Files          []updateFile
	}
	if e = readJSON(filepath.Join(root, manifestName), &installed); e != nil {
		return e
	}
	if installed.Schema != "figure-library.local-install.v1" || installed.Target != "windows-x64" {
		return errors.New("更新后目标无效")
	}
	for _, item := range installed.Files {
		if item.File == "SFL.exe" {
			return startVerified(filepath.Join(root, "SFL.exe"), item.SHA256, nil, root, func() { release(); owned = false }, spawnDirect)
		}
	}
	return errors.New("更新清单没有 SFL.exe")
}
