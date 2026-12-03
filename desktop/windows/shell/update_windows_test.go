//go:build windows

package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// These tests never start an installer, read a real install, query the registry,
// or acquire the user's desktop mutex. The runner captures the exact argv.
func installerFixture(t *testing.T) (string, string, pendingUpdate) {
	t.Helper()
	l, _ := portableTestFixture(t)
	local := filepath.Join(l.root, "profile data")
	root := filepath.Join(l.root, "实际 SFL & (study)")
	portableTestPackage(t, root, "0.11.0", "bundled", map[string]string{"SFL.exe": "fake shell"})
	for _, n := range []string{"unins000.exe", "unins000.dat"} {
		portableTestWrite(t, filepath.Join(root, n), []byte("fixture"))
	}
	v := "0.12.0"
	exe := filepath.Join(local, "ScientificFigureLibrary", "updates", v, "ScientificFigureLibrary-"+v+"-windows-x64-setup.exe")
	content := []byte("not an executable")
	portableTestWrite(t, exe, content)
	p := pendingUpdate{Schema: readySchema, Mode: "installer", Version: v, SetupPath: exe, SetupSHA256: fmt.Sprintf("%x", sha256.Sum256(content))}
	portableTestWrite(t, filepath.Join(root, ".sfl-update", "ready.json"), portableTestJSON(t, p))
	return root, local, p
}
func TestInstallerCommandValidatesReleaseAndKeepsArgumentsSeparate(t *testing.T) {
	root, local, p := installerFixture(t)
	loaded, e := readPending(root)
	portableMust(t, e)
	if loaded.SetupPath != p.SetupPath {
		t.Fatal("wrong setup path")
	}
	exe, args, e := installerCommand(root, local, p)
	portableMust(t, e)
	if exe != p.SetupPath || !slices.Equal(args, []string{"/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SFLRESTART", "/DIR=" + root}) {
		t.Fatalf("unexpected installer command %q %q", exe, args)
	}
	order := ""
	portableMust(t, startVerified(exe, p.SetupSHA256, args, root, func() { order += "release;" }, func(got string, a []string, dir string) error {
		if got != exe || dir != root || !slices.Equal(a, args) {
			t.Fatal("argument drift")
		}
		if e := os.WriteFile(got, []byte("changed"), 0600); e == nil {
			t.Fatal("installer not pinned during launch")
		}
		order += "spawn"
		return nil
	}))
	if order != "release;spawn" {
		t.Fatal(order)
	}
}
func TestInstallerRejectsTamperingOrWrongModeBeforeHandoff(t *testing.T) {
	root, local, p := installerFixture(t)
	for _, v := range []string{"../0.12.0", "0.11.0", "0.10.0", "01.12.0"} {
		bad := p
		bad.Version = v
		if _, _, e := installerCommand(root, local, bad); e == nil {
			t.Fatal(v)
		}
	}
	for _, name := range []string{filepath.Join(root, "other.exe"), p.SetupPath + ":data", strings.Replace(p.SetupPath, "0.12.0", "0.13.0", 1)} {
		bad := p
		bad.SetupPath = name
		if _, _, e := installerCommand(root, local, bad); e == nil {
			t.Fatal(name)
		}
	}
	bad := p
	bad.SetupSHA256 = "invalid"
	if _, _, e := installerCommand(root, local, bad); e == nil {
		t.Fatal("bad hash accepted")
	}
	portableTestWrite(t, p.SetupPath, []byte("tampered"))
	if e := startVerified(p.SetupPath, p.SetupSHA256, nil, root, func() { t.Fatal("released early") }, func(string, []string, string) error { t.Fatal("executed"); return nil }); e == nil {
		t.Fatal("accepted changed installer")
	}
	portableMust(t, os.Remove(filepath.Join(root, "unins000.dat")))
	if _, _, e := installerCommand(root, local, p); e == nil {
		t.Fatal("orphan uninstaller marker")
	}
	portableMust(t, os.Remove(filepath.Join(root, "unins000.exe")))
	if _, _, e := installerCommand(root, local, p); e == nil {
		t.Fatal("portable treated as Inno")
	}
}
func TestUpdateReadyDescriptorAndHelperAreScoped(t *testing.T) {
	root, local, p := installerFixture(t)
	for _, bad := range []pendingUpdate{{Schema: "wrong", Mode: p.Mode, Version: p.Version, SetupPath: p.SetupPath, SetupSHA256: p.SetupSHA256}, {Schema: readySchema, Mode: "installer", Version: p.Version, SetupPath: p.SetupPath, SetupSHA256: p.SetupSHA256, NewFiles: []updateFile{}}, {Schema: readySchema, Mode: "portable", Version: p.Version, SetupPath: p.SetupPath}, {Schema: readySchema, Mode: "other", Version: p.Version}} {
		portableTestWrite(t, filepath.Join(root, ".sfl-update", "ready.json"), portableTestJSON(t, bad))
		if _, e := readPending(root); e == nil {
			t.Fatal(bad.Mode)
		}
	}
	exe := filepath.Join(root, "SFL.exe")
	h, d, e := copyHelper(exe, local)
	portableMust(t, e)
	if h != helperLocation(local, d) {
		t.Fatal("unexpected helper cache")
	}
	portableTestWrite(t, h, []byte("unrelated"))
	h2, d2, e := copyHelper(exe, local)
	portableMust(t, e)
	if h2 != h || d2 != d {
		t.Fatal("changed helper path")
	}
	if e := startVerified(h2, d2, nil, root, func() { t.Fatal("released for changed helper") }, func(string, []string, string) error { return errors.New("unexpected runner") }); e == nil {
		t.Fatal("accepted helper collision")
	}
	saved, e := os.ReadFile(h)
	portableMust(t, e)
	if string(saved) != "unrelated" {
		t.Fatal("overwrote unrelated helper")
	}
}
func TestDesktopBackendOwnsMarkerAndLoadingPageHonorsReducedMotion(t *testing.T) {
	root, _, _ := installerFixture(t)
	portableTestWrite(t, filepath.Join(root, "runtime-mode.json"), []byte(`{"mode":"bundled"}`))
	portableTestWrite(t, filepath.Join(root, "runtime", "node.exe"), []byte("test"))
	t.Setenv("SFL_DESKTOP_SHELL", "wrong")
	s, e := backendService(root, false)
	portableMust(t, e)
	if !slices.Contains(s.env, "SFL_DESKTOP_SHELL=windows") || slices.Contains(s.env, "SFL_DESKTOP_SHELL=wrong") {
		t.Fatal("shell marker not controlled by launcher")
	}
	if !strings.Contains(loadingPage, "prefers-reduced-motion:no-preference") || !strings.Contains(loadingPage, `role="status"`) {
		t.Fatal("loading accessibility")
	}
}
func TestUpdaterStableVersionComparison(t *testing.T) {
	for _, row := range []struct {
		a, b string
		want bool
	}{{"0.11.2", "0.11.1", true}, {"10.0.0", "9.9.9", true}, {"0.11.0", "0.11.0-rc.1", true}, {"0.11.0", "0.11.0+7", false}, {"01.0.0", "0.1.0", false}, {"1.0.0", "1.0.0-05", false}} {
		if newer(row.a, row.b) != row.want {
			t.Fatalf("%s %s", row.a, row.b)
		}
	}
}
