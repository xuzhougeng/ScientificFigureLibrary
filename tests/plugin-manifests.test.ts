import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import { VERSION } from "../src/version.ts";
// @ts-expect-error -- the packaging helper is an intentionally untyped .mjs module.
const { assertPersonalSnapshotInventory, buildArchive, commonPluginFiles, PLUGIN_GALLERY_IMAGE, pluginPreviewDownloads, resolveInstalledMcpServer } = await import("../scripts/plugin-package-lib.mjs");

const root = path.resolve(import.meta.dirname, "..");
const WEBSITE = "https://xuzhougeng.github.io/ScientificFigureLibrary/";
const REPOSITORY = "https://github.com/xuzhougeng/ScientificFigureLibrary";
const DEVELOPERS = "xuzhougeng and jarxunlai";
const BRAND_ASSET = "assets/brand/sfl-logo.svg";
const FAVICON_ASSET = "assets/brand/sfl-favicon.svg";

function readJson(relative: string) {
  return JSON.parse(fs.readFileSync(path.join(root, relative), "utf8")) as Record<string, unknown>;
}

test("host plugin manifests share version, skill, and MCP identity", () => {
  const pkg = readJson("package.json");
  const wisp = readJson(".wisp-plugin/plugin.json");
  const codex = readJson(".codex-plugin/plugin.json");
  const claude = readJson(".claude-plugin/plugin.json");
  const cursor = readJson(".cursor-plugin/plugin.json");
  const codexMcp = readJson(".codex-plugin/mcp.json");
  const claudeMcp = readJson(".claude-plugin/mcp.json");
  const cursorMcp = readJson(".cursor-plugin/mcp.json");
  assert.equal(pkg.version, VERSION);
  assert.equal(wisp.version, VERSION);
  assert.equal(codex.version, VERSION);
  assert.equal(claude.version, VERSION);
  assert.equal(cursor.version, VERSION);
  assert.equal(wisp.id, "figure-library");
  assert.equal(codex.name, "figure-library");
  assert.equal(claude.name, "figure-library");
  assert.equal(cursor.name, "figure-library");
  assert.equal((pkg.files as string[]).includes(".mcp.json"), false);
  assert.equal((pkg.files as string[]).includes("mcp.json"), false);
  assert.equal((pkg.files as string[]).includes(".codex-plugin"), true);
  assert.equal((pkg.files as string[]).includes(".claude-plugin"), true);
  assert.equal((pkg.files as string[]).includes(".cursor-plugin"), true);
  assert.equal((pkg.files as string[]).includes(".pi-plugin"), true);
  assert.equal((pkg.files as string[]).includes(".dsh-plugin"), true);
  assert.equal((pkg.files as string[]).includes("dist"), true);
  // The shell name is short; existing launchers and npm installs keep their original identity.
  assert.equal(pkg.name, "scientific-figure-library");
  assert.deepEqual(pkg.bin, { sfl: "dist/index.js", "scientific-figure-library": "dist/index.js" });
  const lock = readJson("package-lock.json").packages as Record<string, {bin?: unknown}>;
  assert.deepEqual(lock[""]?.bin, pkg.bin);
  for (const keyword of ["pi", "pi-package", "pi-coding-agent", "dsh", "dsh-plugin", "deepseek-harness"]) {
    assert.equal((pkg.keywords as string[]).includes(keyword), true, keyword);
  }
  assert.match(String(pkg.description), /Pi/u);
  assert.match(String(pkg.description), /DeepSeek Harness \(dsh\)/u);

  const pi = pkg.pi as { extensions?: string[]; skills?: string[]; mcp?: unknown; image?: string };
  assert.deepEqual(pi.extensions, ["./.pi-plugin/extension.js"]);
  assert.deepEqual(pi.skills, ["./skills"]);
  assert.equal("mcp" in pi, false);
  assert.match(String(pi.image), /^https:\/\/raw\.githubusercontent\.com\/xuzhougeng\/ScientificFigureLibrary\/main\/docs\/assets\/sfl-gallery\.png$/u);
  assert.equal(fs.existsSync(path.join(root, ".pi-plugin/extension.js")), true);
  assert.equal(fs.existsSync(path.join(root, ".pi-plugin/mcp.json")), false);

  const dsh = pkg.dsh as {
    bundle?: { patch?: string };
    plugin?: { displayName?: string; summary?: Record<string, string> };
  };
  assert.equal(dsh.bundle?.patch, "./.dsh-plugin/cordis.patch.yml");
  assert.equal(dsh.plugin?.displayName, "Scientific Figure Library");
  assert.ok(dsh.plugin?.summary?.en?.includes("MCP"));
  assert.ok(dsh.plugin?.summary?.["zh-CN"]?.includes("Skill"));
  const exportsField = pkg.exports as Record<string, string>;
  assert.equal(exportsField["./dsh"], "./.dsh-plugin/index.js");
  assert.equal(exportsField["."], "./dist/index.js");
  const dshPatch = YAML.parse(fs.readFileSync(path.join(root, ".dsh-plugin/cordis.patch.yml"), "utf8")) as Array<{
    insert?: Array<{ id?: string; name?: string }>;
  }>;
  assert.equal(dshPatch[0]?.insert?.[0]?.id, "figure-library");
  assert.equal(dshPatch[0]?.insert?.[0]?.name, "scientific-figure-library/dsh");
  assert.equal(codex.skills, "./skills/");
  assert.equal(cursor.skills, "./skills/");
  assert.equal(codex.mcpServers, "./.codex-plugin/mcp.json");
  assert.equal(claude.mcpServers, "./.claude-plugin/mcp.json");
  assert.equal(cursor.mcpServers, "./.cursor-plugin/mcp.json");
  assert.deepEqual(wisp.skills, ["figure-library"].map((name) => `skills/${name}`));
  assert.equal(fs.existsSync(path.join(root, ".mcp.json")), false);

  assert.equal(pkg.homepage, WEBSITE);
  assert.equal(pkg.author, DEVELOPERS);
  assert.equal((pkg.repository as { url?: string }).url, REPOSITORY);

  const codexAuthor = codex.author as { name?: string; url?: string };
  const codexInterface = codex.interface as Record<string, unknown>;
  assert.equal(codex.homepage, WEBSITE);
  assert.equal(codex.repository, REPOSITORY);
  assert.equal(codexAuthor.name, DEVELOPERS);
  assert.equal(codexInterface.developerName, DEVELOPERS);
  assert.equal(codexInterface.websiteURL, WEBSITE);
  assert.equal(codexInterface.composerIcon, `./${BRAND_ASSET}`);
  assert.equal(codexInterface.logo, `./${BRAND_ASSET}`);
  assert.equal(codexInterface.logoDark, `./${BRAND_ASSET}`);
  assert.equal(codexInterface.brandColor, "#246C4E");
  assert.deepEqual(codexInterface.screenshots, []);

  assert.equal((claude.author as { name?: string }).name, DEVELOPERS);
  assert.equal(claude.homepage, WEBSITE);
  assert.equal(claude.repository, REPOSITORY);
  assert.equal("interface" in claude, false);
  assert.equal((cursor.author as { name?: string }).name, DEVELOPERS);
  assert.equal(cursor.homepage, WEBSITE);
  assert.equal(cursor.repository, REPOSITORY);
  assert.equal(cursor.logo, `./${BRAND_ASSET}`);
  assert.equal("interface" in cursor, false);
  assert.equal("email" in ((cursor.author as { email?: string }) ?? {}), false);
  assert.equal(wisp.author, DEVELOPERS);
  assert.equal("homepage" in wisp, false);
  assert.equal("logo" in wisp, false);

  const codexServers = codexMcp.mcpServers as Record<
    string,
    { command?: string; args?: string[]; cwd?: string }
  >;
  assert.equal(codexServers["figure-library"]?.command, "node");
  assert.deepEqual(codexServers["figure-library"]?.args, ["dist/index.js"]);
  assert.equal(codexServers["figure-library"]?.cwd, ".");

  const claudeServer = claudeMcp["figure-library"] as {
    command?: string;
    args?: string[];
    cwd?: string;
  };
  assert.equal(claudeServer.command, "node");
  assert.deepEqual(claudeServer.args, ["${CLAUDE_PLUGIN_ROOT}/dist/index.js"]);
  assert.equal(claudeServer.cwd, undefined);

  const cursorServers = cursorMcp.mcpServers as Record<
    string,
    { type?: string; command?: string; args?: string[]; cwd?: string }
  >;
  assert.equal(cursorServers["figure-library"]?.type, "stdio");
  assert.equal(cursorServers["figure-library"]?.command, "node");
  assert.deepEqual(cursorServers["figure-library"]?.args, ["${PLUGIN_ROOT}/dist/index.js"]);
  assert.equal(cursorServers["figure-library"]?.cwd, undefined);

  const wispServers = wisp.mcp_servers as Array<{
    id?: string;
    command?: string;
    args?: string[];
    cwd?: string;
  }>;
  assert.equal(wispServers[0]?.id, "figure-library");
  assert.equal(wispServers[0]?.command, "node");
  assert.deepEqual(wispServers[0]?.args, ["${WISP_PLUGIN_ROOT}/dist/index.js"]);
  assert.equal(wispServers[0]?.cwd, ".");

  const piExtension = fs.readFileSync(path.join(root, ".pi-plugin/extension.js"), "utf8");
  const dshAdapter = fs.readFileSync(path.join(root, ".dsh-plugin/index.js"), "utf8");
  const dshPatchText = fs.readFileSync(path.join(root, ".dsh-plugin/cordis.patch.yml"), "utf8");
  const hostConfigs = JSON.stringify({ codexMcp, claudeMcp, cursorMcp, wisp, pi, dsh, piExtension, dshAdapter, dshPatchText });
  assert.doesNotMatch(hostConfigs, /[A-Za-z]:[\\/](?:Users|home|scientific-figure-dev)[\\/]/u);
  assert.equal(fs.existsSync(path.join(root, "mcp.json")), false);
});

test("ZIP verification checks the extracted host manifests, including Cursor's root mirror", async t => {
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sfl manifest contract-"));
  t.after(() => fs.rmSync(pluginRoot, { recursive: true, force: true }));
  const foreign = path.join(pluginRoot, "foreign cwd");
  const write = (file: string, value: unknown) => fs.writeFileSync(path.join(pluginRoot, file), JSON.stringify(value));
  for (const host of ["codex", "claude", "wisp", "cursor"]) {
    const prefix = `.${host}-plugin`;
    const manifestPath = `${prefix}/plugin.json`;
    const configPath = `${prefix}/mcp.json`;
    fs.mkdirSync(path.join(pluginRoot, prefix));
    const manifest = readJson(manifestPath);
    write(manifestPath, manifest);
    if (host !== "wisp") write(configPath, readJson(configPath));
    if (host === "cursor") write("mcp.json", readJson(configPath));
    const resolve = () => resolveInstalledMcpServer(host, pluginRoot, foreign, VERSION);
    const launch = await resolve();
    assert.equal(launch.cwd, host === "codex" ? pluginRoot : foreign);
    const serverPath = path.resolve(launch.cwd, launch.args[0]);
    assert.equal(serverPath, path.join(pluginRoot, "dist/index.js"));
    write(manifestPath, { ...manifest, version: "different" });
    await assert.rejects(resolve, /identity\/version/u);
    write(manifestPath, manifest);
    if (host === "cursor") {
      write("mcp.json", {});
      await assert.rejects(resolve, /root and nested/u);
      write("mcp.json", readJson(configPath));
    }
    if (host === "wisp") write(manifestPath, { ...manifest, mcp_servers: [] });
    else {
      write(configPath, { mcpServers: {}, "figure-library": {} });
      if (host === "cursor") write("mcp.json", { mcpServers: {}, "figure-library": {} });
    }
    await assert.rejects(resolve, /plugin entrypoint/u);
  }
});

test("brand and Skill UI assets are self-contained, portable, and consistent", async () => {
  const canonical = fs.readFileSync(path.join(root, BRAND_ASSET));
  const canonicalText = canonical.toString("utf8");
  assert.ok(canonical.byteLength > 0 && canonical.byteLength < 32 * 1024);
  assert.match(canonicalText.trimStart(), /^(?:<\?xml[^>]*>\s*)?<svg\b/iu);
  assert.doesNotMatch(canonicalText, /<script\b|<image\b|<foreignObject\b/iu);
  assert.doesNotMatch(
    canonicalText,
    /(?:href|src|xlink:href)\s*=\s*["']https?:\/\//iu,
  );
  // Shipped icons are copies of the editable kit; a recolor must update both.
  for (const [shipped, source] of [
    [BRAND_ASSET, "01-app-primary.svg"],
    [FAVICON_ASSET, "13-icon-16.svg"],
    ["docs/assets/logo.svg", "01-app-primary.svg"],
    ["docs/assets/logo-nav.svg", "11-icon-32.svg"],
    ["docs/assets/favicon.svg", "13-icon-16.svg"],
  ] as const) {
    assert.deepEqual(
      fs.readFileSync(path.join(root, shipped)),
      fs.readFileSync(path.join(root, "design/brand/svg", source)),
      `${shipped} matches ${source}`,
    );
  }

  const skillDirectories = fs
    .readdirSync(path.join(root, "skills"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.ok(skillDirectories.includes("figure-library"));
  for (const skillName of skillDirectories) {
    const skillRoot = path.join(root, "skills", skillName);
    if (!fs.existsSync(path.join(skillRoot, "SKILL.md"))) continue;
    const source = fs.readFileSync(path.join(skillRoot, "SKILL.md"), "utf8");
    const frontmatter = YAML.parse(source.match(/^---\r?\n([\s\S]*?)\r?\n---/u)![1]!);
    assert.equal(frontmatter.name, skillName);
    assert.ok(typeof frontmatter.description === "string" && frontmatter.description.trim());
    const metadataPath = path.join(skillRoot, "agents", "openai.yaml");
    const logoPath = path.join(skillRoot, "assets", "sfl-logo.svg");
    assert.equal(fs.existsSync(metadataPath), true, `${skillName} openai.yaml`);
    assert.equal(fs.existsSync(logoPath), true, `${skillName} brand asset`);
    assert.deepEqual(fs.readFileSync(logoPath), canonical, `${skillName} Logo bytes`);
    const metadata = YAML.parse(fs.readFileSync(metadataPath, "utf8")) as {
      interface?: Record<string, unknown>;
    };
    assert.equal(metadata.interface?.brand_color, "#246C4E");
    assert.equal(metadata.interface?.icon_small, "./assets/sfl-logo.svg");
    assert.equal(metadata.interface?.icon_large, "./assets/sfl-logo.svg");
    assert.ok(String(metadata.interface?.default_prompt ?? "").includes(skillName === "figure-library" ? skillName : `${skillName}`));
  }

  const codex = readJson(".codex-plugin/plugin.json");
  const iconPaths = ["composerIcon", "logo", "logoDark"].map(
    (field) => String((codex.interface as Record<string, unknown>)[field]),
  );
  for (const iconPath of iconPaths) {
    assert.match(iconPath, /^\.\/[A-Za-z0-9._/-]+$/u);
    assert.equal(iconPath.includes(".."), false);
    assert.equal(path.posix.isAbsolute(iconPath), false);
    assert.equal(fs.existsSync(path.join(root, iconPath)), true);
  }

  const files = await commonPluginFiles();
  assert.deepEqual(files.filter((file: string) => file.endsWith("/SKILL.md")), ["skills/figure-library/SKILL.md"]);
  assert.ok(files.every((file: string) => !file.includes("__pycache__") && !file.endsWith(".pyc")));
  assert.ok(files.every((file: string) => !file.startsWith("design/")));
  for (const required of [
    BRAND_ASSET,
    FAVICON_ASSET,
    "skills/figure-library/agents/openai.yaml",
    "skills/figure-library/assets/sfl-logo.svg",
    "skills/figure-library/references/figure-description/GUIDE.md",
    "skills/figure-library/references/figure-organization/GUIDE.md",
    "skills/figure-library/references/figure-organization/NOTICE.md",
    "skills/figure-library/references/figure-style/GUIDE.md",
    "skills/figure-library/references/figure-style/kernel.py",
    "skills/figure-library/references/figure-style/LICENSE",
    "skills/figure-library/references/figure-style/NOTICE.md",
    "assets/licenses/markdown-it.txt",
    "assets/licenses/dompurify.txt",
  ]) {
    assert.ok(files.includes(required), required);
  }
});

test("bundled personal module snapshot is declared without archive ZIPs", () => {
  const snapshot = path.join(root, "assets", "personal-modules");
  for (const relative of [
    "module-catalog.json",
    "module-preview.manifest.json",
    "module-source-pack.manifest.json",
    "PERSONAL_MODULES_LICENSE.txt",
  ]) {
    assert.equal(fs.existsSync(path.join(snapshot, relative)), true, relative);
  }
  const walk = (directory: string): string[] =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const absolute = path.join(directory, entry.name);
      return entry.isDirectory() ? walk(absolute) : [absolute];
    });
  assert.equal(
    walk(snapshot).some((file) => file.toLocaleLowerCase("en-US").endsWith(".zip")),
    false,
  );
});

test("plugin packaging rejects personal archives and undeclared snapshot files", async () => {
  const files = await commonPluginFiles();
  assert.ok(files.includes("assets/personal-modules/module-catalog.json"));
  assert.ok(files.includes("assets/personal-modules/PERSONAL_MODULES_LICENSE.txt"));
  assert.equal(files.some((file: string) => file.endsWith(".zip")), false);
  assert.throws(
    () =>
      assertPersonalSnapshotInventory(
        ["assets/personal-modules/archives/example.zip"],
        files,
      ),
    /must not enter a plugin/u,
  );
  assert.throws(
    () =>
      assertPersonalSnapshotInventory(
        ["assets/personal-modules/private-state.json"],
        files,
      ),
    /unexpected personal module snapshot file/u,
  );
  assert.throws(
    () =>
      assertPersonalSnapshotInventory(
        [],
        ["assets/personal-modules/previews/example/preview.png"],
      ),
    /missing declared personal module snapshot file/u,
  );
});

test("plugin packages carry catalog metadata and pinned download manifests, not gallery images", async () => {
  const files: string[] = await commonPluginFiles();
  assert.deepEqual(files.filter((file) => PLUGIN_GALLERY_IMAGE.test(file)), []);
  assert.ok(files.includes(BRAND_ASSET));
  for (const control of ["assets/catalog.json", "assets/figureya-preview.manifest.json", "assets/personal-modules/module-catalog.json", "assets/personal-modules/module-preview.manifest.json"]) {
    assert.ok(files.includes(control), control);
  }
  const commit = "a".repeat(40);
  const manifests: Map<string, Uint8Array> = await pluginPreviewDownloads({ commit, repository: "owner/repo", requireCleanAssets: false });
  assert.deepEqual([...manifests.keys()].sort(), ["assets/personal-modules/preview-downloads.json", "assets/preview-downloads.json"]);
  for (const [relative, bytes] of manifests) {
    const manifest = JSON.parse(Buffer.from(bytes).toString("utf8")) as { schema: string; repository: string; commit: string; files: Array<{ path: string; bytes: number }> };
    assert.equal(manifest.schema, "figure-library.preview-downloads.v1");
    assert.equal(manifest.repository, "owner/repo");
    assert.equal(manifest.commit, commit);
    assert.ok(manifest.files.length > 0, relative);
    // Every pinned image exists in the repository snapshot that the commit publishes.
    const prefix = path.posix.dirname(relative);
    for (const file of manifest.files) {
      assert.equal(fs.statSync(path.join(root, prefix, file.path)).size, file.bytes, file.path);
      assert.equal(files.includes(path.posix.join(prefix, file.path)), false, file.path);
    }
  }
  const archive = await buildArchive(["README.md"], manifests);
  assert.ok(archive["assets/preview-downloads.json"]);
  await assert.rejects(buildArchive(["README.md"], new Map([["README.md", new Uint8Array()]])), /would replace a repository file/u);
});
