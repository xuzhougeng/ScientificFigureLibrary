//go:build windows

package main

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"

	"golang.org/x/sys/windows"
)

// No directory tree is ever swapped or recursively removed. The validated ready
// descriptor becomes the journal by a same-volume, no-replace rename. The only
// process allowed to apply or recover is the external helper, under its mutex,
// after the live shell has exited. SFL.exe stays at its launch path throughout.
const portableManifest = "install-manifest.json"
const portableLauncher = "SFL.exe"
const portableArea = ".sfl-update"

var portableDigest = regexp.MustCompile(`^[0-9a-f]{64}$`)
var portableDevice = regexp.MustCompile(`(?i)^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|(?:COM|LPT)[0-9¹²³])$`)
var portableUninstaller = regexp.MustCompile(`(?i)^unins[0-9]+\.(?:exe|dat|msg)$`)

type portableInventory map[string]updateFile
type portableLayout struct{ root, stage, tx, backup, ready, active, committed string }

func portablePaths(root string) portableLayout {
	area := filepath.Join(root, portableArea)
	tx := filepath.Join(area, "transaction")
	return portableLayout{root, filepath.Join(area, "staged"), tx, filepath.Join(tx, "old"), filepath.Join(area, "ready.json"), filepath.Join(tx, "active.json"), filepath.Join(tx, "committed.json")}
}
func portableFile(base, rel string) string { return filepath.Join(base, filepath.FromSlash(rel)) }

// Reject NT aliases, ADS, short names, invalid separators and aliased ancestors,
// including file/directory and casing changes between the two inventories.
func portableNames(files []updateFile) (portableInventory, error) {
	if len(files) < 2 || len(files) > 8193 {
		return nil, errors.New("invalid portable inventory size")
	}
	out := portableInventory{}
	total := int64(0)
	for _, f := range files {
		if f.Bytes < 0 || f.Bytes > 200<<20 || !portableDigest.MatchString(f.SHA256) || len(f.File) > 768 {
			return nil, errors.New("invalid portable inventory record")
		}
		total += f.Bytes
		parts := strings.Split(f.File, "/")
		if len(parts) > 32 || strings.EqualFold(parts[0], portableArea) || portableUninstaller.MatchString(parts[0]) {
			return nil, fmt.Errorf("reserved portable path %q", f.File)
		}
		for _, s := range parts {
			stem, _, _ := strings.Cut(s, ".")
			if !filepath.IsLocal(s) || s == "." || s == ".." || strings.HasSuffix(s, ".") || strings.HasSuffix(s, " ") || strings.ContainsAny(s, `\<>:"|?*~`) || strings.ContainsFunc(s, func(c rune) bool { return c < 32 || c == 127 }) || portableDevice.MatchString(strings.TrimRight(stem, " ")) {
				return nil, fmt.Errorf("unsafe portable path %q", f.File)
			}
		}
		if _, ok := out[f.File]; ok {
			return nil, fmt.Errorf("duplicate portable path %q", f.File)
		}
		out[f.File] = f
	}
	if total > 516<<20 || out[portableManifest].Bytes <= 0 || out[portableManifest].Bytes > 4<<20 || out[portableLauncher].Bytes <= 0 {
		return nil, errors.New("missing launcher/manifest or excessive portable inventory")
	}
	return out, nil
}
func portableInventories(p pendingUpdate) (portableInventory, portableInventory, error) {
	if p.Mode != "portable" || p.Schema != readySchema || p.SetupPath != "" || p.SetupSHA256 != "" || len(p.Version) > 64 || !stableVersion.MatchString(p.Version) {
		return nil, nil, errors.New("unexpected portable descriptor")
	}
	a, e := portableNames(p.OldFiles)
	if e != nil {
		return nil, nil, e
	}
	b, e := portableNames(p.NewFiles)
	if e != nil {
		return nil, nil, e
	}
	type node struct {
		name string
		file bool
	}
	seen := map[string]node{}
	for _, set := range []portableInventory{a, b} {
		for name := range set {
			prefix := ""
			for _, part := range strings.Split(name, "/") {
				if prefix != "" {
					prefix += "/"
				}
				prefix += part
				k := strings.ToUpper(prefix)
				n := node{prefix, prefix == name}
				if prev, ok := seen[k]; ok && prev != n {
					return nil, nil, fmt.Errorf("aliased portable path %q", name)
				}
				seen[k] = n
			}
		}
	}
	return a, b, nil
}

// Returns nil info for an absent suffix; never interpret access denied, a
// non-directory ancestor, or any reparse point as an absent file.
func portableStat(path string) (fs.FileInfo, error) {
	if err := checkedPath(path, true); err != nil {
		return nil, err
	}
	i, e := os.Lstat(path)
	if errors.Is(e, fs.ErrNotExist) {
		return nil, nil
	}
	return i, e
}
func portableMatch(path string, expected updateFile) (exists, matches bool, err error) {
	i, e := portableStat(path)
	if e != nil || i == nil {
		return false, false, e
	}
	if !i.Mode().IsRegular() {
		return true, false, fmt.Errorf("not a regular portable file: %s", path)
	}
	if i.Size() != expected.Bytes {
		return true, false, nil
	}
	h, n, e := hashFile(path)
	return true, e == nil && n == expected.Bytes && h == expected.SHA256, e
}
func portableVerify(path string, f updateFile) error {
	_, ok, e := portableMatch(path, f)
	if e != nil {
		return e
	}
	if !ok {
		return fmt.Errorf("missing or modified portable file: %s", path)
	}
	return nil
}
func portableAbsent(path string) error {
	i, e := portableStat(path)
	if e != nil {
		return e
	}
	if i != nil {
		return fmt.Errorf("won't overwrite existing path: %s", path)
	}
	return nil
}

type portableManifestInfo struct {
	Schema, Version, Target, RuntimeMode string
	Files                                []updateFile
}

func portableReadManifest(set portableInventory, bases ...string) (portableManifestInfo, error) {
	var m portableManifestInfo
	for _, base := range bases {
		name := portableFile(base, portableManifest)
		_, ok, e := portableMatch(name, set[portableManifest])
		if e != nil {
			return m, e
		}
		if !ok {
			continue
		}
		if e := readJSON(name, &m); e != nil {
			return m, e
		}
		if m.Schema != "figure-library.local-install.v1" || m.Target != "windows-x64" || (m.RuntimeMode != "bundled" && m.RuntimeMode != "system") || len(m.Files)+1 != len(set) {
			return m, errors.New("unexpected portable install manifest")
		}
		seen := map[string]bool{}
		for _, f := range m.Files {
			item, present := set[f.File]
			if !present || f.File == portableManifest || seen[f.File] || item != f {
				return m, errors.New("descriptor does not match install manifest")
			}
			seen[f.File] = true
		}
		return m, nil
	}
	return m, errors.New("no verified copy of the portable manifest")
}
func portableVersions(a, b portableManifestInfo, p pendingUpdate) error {
	if a.RuntimeMode != b.RuntimeMode || b.Version != p.Version || !newer(b.Version, a.Version) {
		return errors.New("incompatible portable runtime or version")
	}
	return nil
}
func portableRootOK(root string) error {
	if !filepath.IsAbs(root) || filepath.Dir(root) == root {
		return errors.New("not a portable installation root")
	}
	if e := checkedPath(root, false); e != nil {
		return e
	}
	es, e := os.ReadDir(root)
	if e != nil {
		return e
	}
	for _, v := range es {
		if portableUninstaller.MatchString(v.Name()) {
			return errors.New("installer-managed directory is not portable")
		}
	}
	return nil
}
func portableCheckExternal(root string) error {
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	i, e := os.Stat(exe)
	if e != nil {
		return e
	}
	j, e := portableStat(portableFile(root, portableLauncher))
	if e != nil {
		return e
	}
	if j == nil || !j.Mode().IsRegular() {
		return errors.New("missing or invalid live launcher")
	}
	if os.SameFile(i, j) {
		return errors.New("portable apply requires an external helper")
	}
	return nil
}
func preparePortable(root string, p pendingUpdate) error {
	l := portablePaths(root)
	if e := portableRootOK(root); e != nil {
		return e
	}
	old, next, e := portableInventories(p)
	if e != nil {
		return e
	}
	var disk pendingUpdate
	if e := readJSON(l.ready, &disk); e != nil {
		return e
	}
	if !reflect.DeepEqual(disk, p) {
		return errors.New("pending portable descriptor changed")
	}
	// An empty transaction directory can remain if the helper died between
	// creating it and the first atomic journal rename. No payload was touched.
	if i, e := portableStat(l.tx); e != nil {
		return e
	} else if i != nil {
		if !i.IsDir() {
			return errors.New("portable journal location is not a directory")
		}
		entries, e := os.ReadDir(l.tx)
		if e != nil {
			return e
		}
		if len(entries) != 0 {
			return errors.New("existing portable transaction requires review")
		}
	}
	a, e := portableReadManifest(old, root)
	if e != nil {
		return e
	}
	b, e := portableReadManifest(next, l.stage)
	if e != nil {
		return e
	}
	if e := portableVersions(a, b, p); e != nil {
		return e
	}
	for name, f := range old {
		if e := portableVerify(portableFile(root, name), f); e != nil {
			return e
		}
	}
	for name, f := range next {
		if e := portableVerify(portableFile(l.stage, name), f); e != nil {
			return e
		}
		if _, owned := old[name]; !owned {
			if e := portableAbsent(portableFile(root, name)); e != nil {
				return e
			}
		}
	}
	return nil
}

// MoveFileEx without REPLACE_EXISTING is used for every ordinary move. Only the
// launcher needs replacement semantics, immediately after rechecking both files.
func portableMove(src, dst string, replace bool) error {
	if e := checkedPath(src, false); e != nil {
		return e
	}
	if e := checkedPath(dst, true); e != nil {
		return e
	}
	if e := os.MkdirAll(filepath.Dir(dst), 0700); e != nil {
		return e
	}
	if e := checkedPath(filepath.Dir(dst), false); e != nil {
		return e
	}
	s, e := windows.UTF16PtrFromString(src)
	if e != nil {
		return e
	}
	d, e := windows.UTF16PtrFromString(dst)
	if e != nil {
		return e
	}
	flags := uint32(windows.MOVEFILE_WRITE_THROUGH)
	if replace {
		flags |= windows.MOVEFILE_REPLACE_EXISTING
	}
	if e = windows.MoveFileEx(s, d, flags); e != nil {
		return fmt.Errorf("move %s to %s: %w", src, dst, e)
	}
	return nil
}
func portableCopy(src, dst string, f updateFile) error {
	if e := portableVerify(src, f); e != nil {
		return e
	}
	if e := portableAbsent(dst); e != nil {
		return e
	}
	if e := os.MkdirAll(filepath.Dir(dst), 0700); e != nil {
		return e
	}
	if e := checkedPath(dst, true); e != nil {
		return e
	}
	in, e := openReadOnly(src)
	if e != nil {
		return e
	}
	defer in.Close()
	out, e := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	_, e = io.Copy(out, io.LimitReader(in, f.Bytes+1))
	if e == nil {
		e = out.Sync()
	}
	e = errors.Join(e, out.Close())
	if e != nil {
		return e
	}
	return portableVerify(dst, f)
}
func portableChanged(a, b portableInventory) []string {
	seen := map[string]bool{}
	for k, f := range a {
		if b[k] != f {
			seen[k] = true
		}
	}
	for k, f := range b {
		if a[k] != f {
			seen[k] = true
		}
	}
	names := make([]string, 0, len(seen))
	for k := range seen {
		if k != portableLauncher {
			names = append(names, k)
		}
	}
	sort.Strings(names)
	if seen[portableLauncher] {
		names = append(names, portableLauncher)
	}
	return names
}
func portableInstallOne(l portableLayout, name string, old, next portableInventory) error {
	before, had := old[name]
	after, has := next[name]
	live := portableFile(l.root, name)
	saved := portableFile(l.backup, name)
	stage := portableFile(l.stage, name)
	shell := name == portableLauncher
	if has {
		if e := portableVerify(stage, after); e != nil {
			return e
		}
	}
	if had {
		if e := portableVerify(live, before); e != nil {
			return e
		}
		if shell {
			if e := portableCopy(live, saved, before); e != nil {
				return e
			}
		} else if e := portableMove(live, saved, false); e != nil {
			return e
		}
	} else if e := portableAbsent(live); e != nil {
		return e
	}
	if has {
		if shell {
			if e := portableVerify(live, before); e != nil {
				return e
			}
		}
		return portableMove(stage, live, shell)
	}
	return nil
}
func portableVerifyTree(root string, want, prior portableInventory) error {
	for n, f := range want {
		if e := portableVerify(portableFile(root, n), f); e != nil {
			return e
		}
	}
	for n := range prior {
		if _, ok := want[n]; !ok {
			if e := portableAbsent(portableFile(root, n)); e != nil {
				return e
			}
		}
	}
	return nil
}

// Flush the journal itself before its atomic publication. The OS may otherwise
// defer the backend's descriptor write even after close. Directory renames use
// MoveFileEx WRITE_THROUGH; the previous launcher copy is flushed separately.
func portableFlushReady(name string) error {
	if e := checkedPath(name, false); e != nil {
		return e
	}
	ptr, e := windows.UTF16PtrFromString(name)
	if e != nil {
		return e
	}
	h, e := windows.CreateFile(ptr, windows.GENERIC_READ|windows.GENERIC_WRITE, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if e != nil {
		return e
	}
	defer windows.CloseHandle(h)
	var info windows.ByHandleFileInformation
	if e = windows.GetFileInformationByHandle(h, &info); e != nil {
		return e
	}
	if info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		return errors.New("unsafe journal file")
	}
	return windows.FlushFileBuffers(h)
}
func applyPortable(root string, p pendingUpdate) error {
	if e := preparePortable(root, p); e != nil {
		return e
	}
	if e := portableCheckExternal(root); e != nil {
		return e
	}
	l := portablePaths(root)
	a, b, _ := portableInventories(p)
	if e := portableFlushReady(l.ready); e != nil {
		return e
	}
	if e := os.Mkdir(l.tx, 0700); e != nil && !errors.Is(e, fs.ErrExist) {
		return e
	}
	if e := checkedPath(l.tx, false); e != nil {
		return e
	}
	entries, e := os.ReadDir(l.tx)
	if e != nil {
		return e
	}
	if len(entries) != 0 {
		return errors.New("portable journal directory is not empty")
	}
	if e := portableMove(l.ready, l.active, false); e != nil {
		return e
	}
	var disk pendingUpdate
	if e := readJSON(l.active, &disk); e != nil {
		return e
	}
	if !reflect.DeepEqual(disk, p) {
		return errors.New("portable journal differs from verified descriptor")
	}
	var failure error
	for _, name := range portableChanged(a, b) {
		if failure = portableInstallOne(l, name, a, b); failure != nil {
			break
		}
	}
	if failure == nil {
		failure = portableVerifyTree(root, b, a)
	}
	if failure == nil {
		failure = portableMove(l.active, l.committed, false)
	}
	if failure != nil {
		if rollback := recoverPortable(root); rollback != nil {
			return fmt.Errorf("update failed: %w; recovery incomplete: %w", failure, rollback)
		}
		return fmt.Errorf("update failed; prior version restored: %w", failure)
	}
	return portableFinish(l, p, a, b)
}

// A verified live old file needs no undo. An installed new file can be moved
// back only if its corresponding stage slot is absent. A foreign edit or an
// ambiguous combination of slots blocks rollback without destroying evidence.
func portableUndoOne(l portableLayout, name string, old, next portableInventory) error {
	before, had := old[name]
	after, has := next[name]
	live := portableFile(l.root, name)
	saved := portableFile(l.backup, name)
	stage := portableFile(l.stage, name)
	if had {
		_, ok, e := portableMatch(live, before)
		if e != nil || ok {
			return e
		}
		if e := portableVerify(saved, before); e != nil {
			return e
		}
	}
	i, e := portableStat(live)
	if e != nil {
		return e
	}
	if i != nil {
		if !has {
			return fmt.Errorf("unexpected live file during rollback: %s", name)
		}
		if e := portableVerify(live, after); e != nil {
			return e
		}
		if e := portableAbsent(stage); e != nil {
			return e
		}
		if name == portableLauncher {
			return portableMove(saved, live, true)
		}
		if e := portableMove(live, stage, false); e != nil {
			return e
		}
	}
	if had {
		return portableMove(saved, live, false)
	}
	return nil
}
func portableState(l portableLayout) (string, error) {
	state := ""
	for _, p := range []string{l.active, l.committed} {
		i, e := portableStat(p)
		if e != nil {
			return "", e
		}
		if i != nil {
			if !i.Mode().IsRegular() || state != "" {
				return "", errors.New("ambiguous portable recovery journals")
			}
			state = p
		}
	}
	return state, nil
}
func portableRecoveryPending(root string) (bool, error) {
	s, e := portableState(portablePaths(root))
	return s != "", e
}
func recoverPortable(root string) error {
	l := portablePaths(root)
	if e := portableRootOK(root); e != nil {
		return e
	}
	if e := portableCheckExternal(root); e != nil {
		return e
	}
	state, e := portableState(l)
	if e != nil {
		return e
	}
	if state == "" {
		return errors.New("no portable recovery journal")
	}
	var p pendingUpdate
	if e := readJSON(state, &p); e != nil {
		return e
	}
	a, b, e := portableInventories(p)
	if e != nil {
		return e
	}
	if state == l.committed {
		return portableFinish(l, p, a, b)
	}
	om, e := portableReadManifest(a, root, l.backup)
	if e != nil {
		return e
	}
	nm, e := portableReadManifest(b, l.stage, root)
	if e != nil {
		return e
	}
	if e := portableVersions(om, nm, p); e != nil {
		return e
	}
	for _, n := range portableChanged(a, b) {
		if e := portableUndoOne(l, n, a, b); e != nil {
			return e
		}
	}
	if e := portableVerifyTree(root, a, b); e != nil {
		return e
	}
	return portableMove(l.active, filepath.Join(l.tx, "failed-ready.json"), false)
}

// Only remove individual files known by name, length and digest; ignore absent
// ones on replay. Removing directories is non-recursive, so unrelated files
// (including an executing helper) survive even a post-commit cleanup.
func portableCleanFiles(base string, files portableInventory) error {
	dirs := map[string]bool{base: true}
	for name, f := range files {
		path := portableFile(base, name)
		i, ok, e := portableMatch(path, f)
		if e != nil {
			return e
		}
		if i {
			if !ok {
				return fmt.Errorf("modified recovery file retained: %s", path)
			}
			if e := os.Remove(path); e != nil {
				return e
			}
		}
		for d := filepath.Dir(path); d != base; d = filepath.Dir(d) {
			dirs[d] = true
		}
	}
	list := make([]string, 0, len(dirs))
	for d := range dirs {
		list = append(list, d)
	}
	sort.Slice(list, func(i, j int) bool { return len(list[i]) > len(list[j]) })
	for _, d := range list {
		if e := portableRemoveEmpty(d); e != nil {
			return e
		}
	}
	return nil
}
func portableRemoveEmpty(dir string) error {
	i, e := portableStat(dir)
	if e != nil || i == nil {
		return e
	}
	if !i.IsDir() {
		return fmt.Errorf("expected update directory %s", dir)
	}
	e = os.Remove(dir)
	if errors.Is(e, windows.ERROR_DIR_NOT_EMPTY) || errors.Is(e, fs.ErrNotExist) {
		return nil
	}
	return e
}
func portableFinish(l portableLayout, p pendingUpdate, a, b portableInventory) error {
	m, e := portableReadManifest(b, l.root)
	if e != nil {
		return e
	}
	if m.Version != p.Version {
		return errors.New("incorrect committed portable version")
	}
	if e := portableVerifyTree(l.root, b, a); e != nil {
		return e
	}
	if e := portableCleanFiles(l.stage, b); e != nil {
		return e
	}
	if e := portableCleanFiles(l.backup, a); e != nil {
		return e
	}
	if e := checkedPath(l.committed, false); e != nil {
		return e
	}
	if e := os.Remove(l.committed); e != nil {
		return e
	}
	if e := portableRemoveEmpty(l.tx); e != nil {
		return e
	}
	return portableRemoveEmpty(filepath.Dir(l.tx))
}
