import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { bundledPreferencesFile } from "../src/bundled-provider-preferences.ts";
import { defaultLibraryLocatorPath } from "../src/library-runtime.ts";
import { FavoriteStore } from "../src/local/favorites.ts";
import { networkAccessFile } from "../src/network-access.ts";
import { officialOpenFigurePaths } from "../src/open-figure-official-channel.ts";
import { providerSourcePaths } from "../src/provider-sources.ts";
import { defaultWorkspaceLocatorPath } from "../src/workspace-runtime.ts";

// No disk access: these locations are a compatibility contract, not new homes
// chosen for convenience. A refactor may not silently select a new Library.
test("locator, provider registry and official overlay keep config separate from immutable provider data", () => {
  for (const [options, config, data, paths] of [
    [{ platform: "win32", homedir: "C:\\Users\\A", env: { APPDATA: "  ", LOCALAPPDATA: "" } },
      "C:\\Users\\A\\AppData\\Roaming\\ScientificFigureLibrary", "C:\\Users\\A\\AppData\\Local\\ScientificFigureLibrary", path.win32],
    [{ platform: "linux", homedir: "/home/a", env: { XDG_CONFIG_HOME: " /cfg ", XDG_DATA_HOME: " /data " } },
      "/cfg/scientific-figure-library", "/data/scientific-figure-library", path.posix],
    [{ platform: "darwin", homedir: "/Users/a", env: {} },
      "/Users/a/.config/scientific-figure-library", "/Users/a/.local/share/scientific-figure-library", path.posix],
  ] as const) {
    assert.equal(defaultLibraryLocatorPath(options), paths.join(config, "locator.json"));
    assert.equal(defaultWorkspaceLocatorPath(options), paths.join(config, "workspace-locator.json"));
    assert.equal(providerSourcePaths(options).registryFile, paths.join(config, "provider-sources.json"));
    assert.equal(providerSourcePaths(options).dataRoot, paths.join(data, "provider-sources"));
    assert.equal(officialOpenFigurePaths(options).configFile, paths.join(config, "open-figure-modules.json"));
    assert.equal(officialOpenFigurePaths(options).dataRoot, paths.join(data, "provider-sources", "official-open-figure-modules"));
    assert.equal(providerSourcePaths({ ...options, dataRoot: "custom", registryFile: "registry" }).registryFile, "registry");
    assert.equal(providerSourcePaths({ ...options, dataRoot: "custom" }).dataRoot, "custom");
    assert.equal(officialOpenFigurePaths({ ...options, configFile: "override", dataRoot: "state" }).configFile, "override");
    assert.equal(officialOpenFigurePaths({ ...options, dataRoot: "state" }).stateFile, paths.join("state", "active-state.json"));
  }
});

test("unrelated preferences and locators live under the same native user configuration directory", () => {
  const directory = path.dirname(defaultLibraryLocatorPath());
  assert.equal(new FavoriteStore().directory, path.join(directory, "favorites"));
  assert.equal(networkAccessFile(), path.join(directory, "network-access.json"));
  assert.equal(bundledPreferencesFile(), path.join(directory, "bundled-provider-preferences.json"));
  assert.equal(defaultWorkspaceLocatorPath(), path.join(directory, "workspace-locator.json"));
});
