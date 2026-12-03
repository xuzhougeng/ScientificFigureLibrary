//go:build windows

package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// All roots contain synthetic packages and live under t.TempDir(); no real
// installation, executable, release server, registry, or elevation is needed.
func portableTestWrite(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
}
func portableTestJSON(t *testing.T, v any) []byte {
	t.Helper()
	buf, e := json.Marshal(v)
	if e != nil {
		t.Fatal(e)
	}
	return buf
}
func portableTestPackage(t *testing.T, root, version, mode string, files map[string]string) []updateFile {
	t.Helper()
	out := []updateFile{}
	record := func(k string, v []byte) {
		portableTestWrite(t, portableFile(root, k), v)
		out = append(out, updateFile{File: k, Bytes: int64(len(v)), SHA256: fmt.Sprintf("%x", sha256.Sum256(v))})
	}
	keys := make([]string, 0, len(files))
	for k := range files {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		record(k, []byte(files[k]))
	}
	record(portableManifest, portableTestJSON(t, map[string]any{"schema": "figure-library.local-install.v1", "version": version, "target": "windows-x64", "runtimeMode": mode, "files": out, "minimumNodeMajor": 22}))
	return out
}
func portableTestFixture(t *testing.T) (portableLayout, pendingUpdate) {
	t.Helper()
	// Some Windows CI images expose TEMP with an 8.3 alias. Use the long
	// spelling of our own existing fixture; production rejects alias inputs.
	short, e := windows.UTF16PtrFromString(t.TempDir())
	portableMust(t, e)
	buf := make([]uint16, 32768)
	n, e := windows.GetLongPathName(short, &buf[0], uint32(len(buf)))
	portableMust(t, e)
	if n >= uint32(len(buf)) {
		t.Fatal("temporary root too long")
	}
	l := portablePaths(windows.UTF16ToString(buf[:n]))
	p := pendingUpdate{Schema: readySchema, Mode: "portable", Version: "0.11.0"}
	p.OldFiles = portableTestPackage(t, l.root, "0.10.0", "system", map[string]string{portableLauncher: "old shell", "dist/backend": "old backend", "assets/old": "obsolete", "unchanged": "same"})
	p.NewFiles = portableTestPackage(t, l.stage, p.Version, "system", map[string]string{portableLauncher: "new shell", "dist/backend": "new backend", "assets/new": "addition", "unchanged": "same"})
	portableTestWrite(t, l.ready, portableTestJSON(t, p))
	return l, p
}
func portableMust(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}
func portableAssertText(t *testing.T, path, expected string) {
	t.Helper()
	s, e := os.ReadFile(path)
	if e != nil || string(s) != expected {
		t.Fatalf("%s: got %q, %v", path, s, e)
	}
}
func portableBeginTest(t *testing.T, l portableLayout, p pendingUpdate) (portableInventory, portableInventory) {
	t.Helper()
	portableMust(t, preparePortable(l.root, p))
	a, b, e := portableInventories(p)
	portableMust(t, e)
	portableMust(t, os.Mkdir(l.tx, 0700))
	portableMust(t, portableMove(l.ready, l.active, false))
	return a, b
}

func TestPortableApply(t *testing.T) {
	l, p := portableTestFixture(t)
	a, b, e := portableInventories(p)
	portableMust(t, e)
	portableTestWrite(t, portableFile(l.root, "assets/my-notes"), []byte("mine"))
	portableMust(t, preparePortable(l.root, p))
	portableAssertText(t, portableFile(l.root, portableLauncher), "old shell")
	portableMust(t, applyPortable(l.root, p))
	portableMust(t, portableVerifyTree(l.root, b, a))
	portableAssertText(t, portableFile(l.root, "assets/my-notes"), "mine")
	portableMust(t, portableAbsent(filepath.Dir(l.tx)))
	if e := applyPortable(l.root, p); e == nil {
		t.Fatal("replayed completed descriptor")
	}
}
func TestPortableForeignStageFileSurvivesCleanup(t *testing.T) {
	l, p := portableTestFixture(t)
	path := portableFile(l.stage, "assets/user-content")
	portableTestWrite(t, path, []byte("mine"))
	portableMust(t, applyPortable(l.root, p))
	portableAssertText(t, path, "mine")
	portableMust(t, portableAbsent(l.tx))
}
func TestPortableEmptyJournalBeforeActivation(t *testing.T) {
	l, p := portableTestFixture(t)
	portableMust(t, os.Mkdir(l.tx, 0700))
	if s, e := portableRecoveryPending(l.root); e != nil || s {
		t.Fatalf("unexpected recovery %v %v", s, e)
	}
	portableMust(t, applyPortable(l.root, p))
}

func TestPortableRejectsUnownedOrChanged(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*testing.T, portableLayout, *pendingUpdate)
	}{
		{"new collision", func(t *testing.T, l portableLayout, p *pendingUpdate) {
			portableTestWrite(t, portableFile(l.root, "assets/new"), []byte("do not touch"))
		}},
		{"new directory collision", func(t *testing.T, l portableLayout, p *pendingUpdate) {
			portableMust(t, os.Mkdir(portableFile(l.root, "assets/new"), 0700))
		}},
		{"modified old", func(t *testing.T, l portableLayout, p *pendingUpdate) {
			portableTestWrite(t, portableFile(l.root, "dist/backend"), []byte("user edit"))
		}},
		{"modified staged", func(t *testing.T, l portableLayout, p *pendingUpdate) {
			portableTestWrite(t, portableFile(l.stage, "dist/backend"), []byte("tampered"))
		}},
		{"descriptor expands ownership", func(t *testing.T, l portableLayout, p *pendingUpdate) {
			rogue := p.OldFiles[0]
			rogue.File = "my-data"
			p.OldFiles = append(p.OldFiles, rogue)
			portableTestWrite(t, l.ready, portableTestJSON(t, p))
		}},
		{"descriptor changed", func(t *testing.T, l portableLayout, p *pendingUpdate) { portableTestWrite(t, l.ready, []byte(`{}`)) }},
		{"incorrect version", func(t *testing.T, l portableLayout, p *pendingUpdate) {
			p.Version = "0.9.9"
			portableTestWrite(t, l.ready, portableTestJSON(t, p))
		}},
		{"runtime switch", func(t *testing.T, l portableLayout, p *pendingUpdate) {
			p.NewFiles = portableTestPackage(t, l.stage, p.Version, "bundled", map[string]string{portableLauncher: "alternate"})
			portableTestWrite(t, l.ready, portableTestJSON(t, p))
		}},
		{"installer markers", func(t *testing.T, l portableLayout, p *pendingUpdate) {
			portableTestWrite(t, portableFile(l.root, "Unins000.dat"), []byte("Inno"))
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l, p := portableTestFixture(t)
			tc.change(t, l, &p)
			if e := applyPortable(l.root, p); e == nil {
				t.Fatal("unsafe update accepted")
			}
			portableMust(t, portableAbsent(l.tx))
			portableAssertText(t, portableFile(l.root, portableLauncher), "old shell")
		})
	}
}
func TestPortableRejectsAliasedInventory(t *testing.T) {
	_, p := portableTestFixture(t)
	for _, name := range []string{"", ".", "file ", "..", "a/../b", "C:relative", "//server/x", `nested\file`, "data:stream", "data/NUL.txt", "com³.dat", "Lpt0", "name.", "name /x", "conin$", "short~1/s", ".SfL-UpdatE/a", "unins123.exe", "dist", "dist/backend/x", "DIST/other", "UNCHANGED", "dist/backend"} {
		t.Run(strings.ReplaceAll(name, "/", "_"), func(t *testing.T) {
			v := p
			entry := p.NewFiles[0]
			entry.File = name
			v.NewFiles = append(append([]updateFile{}, p.NewFiles...), entry)
			if _, _, e := portableInventories(v); e == nil {
				t.Fatalf("allowed alias %q", name)
			}
		})
	}
}

// Exercise each power-loss boundary: before any move, after every source is
// backed up, after publication of each file, and on either side of commit.
func TestPortableCrashRollback(t *testing.T) {
	_, p := portableTestFixture(t)
	a, b, e := portableInventories(p)
	portableMust(t, e)
	names := portableChanged(a, b)
	if names[len(names)-1] != portableLauncher {
		t.Fatal("launcher not last")
	}
	for cut := 0; cut <= len(names); cut++ {
		t.Run(fmt.Sprint(cut), func(t *testing.T) {
			l, p := portableTestFixture(t)
			a, b := portableBeginTest(t, l, p)
			for _, name := range names[:cut] {
				portableMust(t, portableInstallOne(l, name, a, b))
			}
			if cut < len(names) {
				name := names[cut]
				if before, ok := a[name]; ok {
					live := portableFile(l.root, name)
					saved := portableFile(l.backup, name)
					if name == portableLauncher {
						portableMust(t, portableCopy(live, saved, before))
					} else {
						portableMust(t, portableMove(live, saved, false))
					}
				}
			}
			s, e := portableRecoveryPending(l.root)
			if e != nil || !s {
				t.Fatalf("missing recovery %t %v", s, e)
			}
			portableMust(t, recoverPortable(l.root))
			portableMust(t, portableVerifyTree(l.root, a, b))
			s, e = portableRecoveryPending(l.root)
			if e != nil || s {
				t.Fatal(s, e)
			}
			portableMust(t, portableAbsent(l.ready))
			if _, e := os.Stat(filepath.Join(l.tx, "failed-ready.json")); e != nil {
				t.Fatal(e)
			}
		})
	}
}
func TestPortableInterruptedCommitCleanup(t *testing.T) {
	l, p := portableTestFixture(t)
	a, b := portableBeginTest(t, l, p)
	for _, name := range portableChanged(a, b) {
		portableMust(t, portableInstallOne(l, name, a, b))
	}
	portableMust(t, portableMove(l.active, l.committed, false))
	portableMust(t, os.Remove(portableFile(l.backup, "dist/backend")))
	portableTestWrite(t, filepath.Join(l.backup, "user-file"), []byte("preserve"))
	portableMust(t, recoverPortable(l.root))
	portableMust(t, portableVerifyTree(l.root, b, a))
	portableAssertText(t, filepath.Join(l.backup, "user-file"), "preserve")
	portableMust(t, portableAbsent(l.committed))
}
func TestPortablePreservesForeignEditDuringRecovery(t *testing.T) {
	l, p := portableTestFixture(t)
	a, b := portableBeginTest(t, l, p)
	portableMust(t, portableInstallOne(l, "dist/backend", a, b))
	name := portableFile(l.root, "dist/backend")
	portableTestWrite(t, name, []byte("user intervened"))
	if e := recoverPortable(l.root); e == nil {
		t.Fatal("clobbered a foreign change")
	}
	portableAssertText(t, name, "user intervened")
	portableMust(t, portableVerify(portableFile(l.backup, "dist/backend"), a["dist/backend"]))
	found, e := portableRecoveryPending(l.root)
	if !found || e != nil {
		t.Fatal(found, e)
	}
}
func TestPortableLockedLiveShellTriggersRollback(t *testing.T) {
	l, p := portableTestFixture(t)
	f, e := openReadOnly(portableFile(l.root, portableLauncher))
	portableMust(t, e)
	defer f.Close()
	if e := applyPortable(l.root, p); e == nil || !strings.Contains(e.Error(), "prior version restored") {
		t.Fatalf("did not roll back locked image: %v", e)
	}
	a, b, e := portableInventories(p)
	portableMust(t, e)
	portableMust(t, portableVerifyTree(l.root, a, b))
	portableMust(t, portableAbsent(l.ready))
}
func TestPortableRejectsJunction(t *testing.T) {
	l, p := portableTestFixture(t)
	dir := portableFile(l.root, "assets")
	outside := filepath.Join(t.TempDir(), "elsewhere")
	portableMust(t, os.Rename(dir, outside)) // Directory junctions do not require developer mode or admin rights.
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"), "/d", "/c", "mklink", "/J", dir, outside)
	msg, e := cmd.CombinedOutput()
	if e != nil {
		t.Skipf("junction unavailable: %v %s", e, msg)
	}
	t.Cleanup(func() { _ = os.Remove(dir) })
	if e := applyPortable(l.root, p); e == nil {
		t.Fatal("crossed a junction")
	}
	portableAssertText(t, filepath.Join(outside, "old"), "obsolete")
	portableMust(t, portableAbsent(l.tx))
}
