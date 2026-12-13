import { ZIP_PLUGIN_TARGETS, pluginManifestPath } from "./plugin-zip-targets.mjs";
import { isolateTestEnvironment } from "./test-environment.mjs";
import { assertExactToolInventory, assertUseToolInventory } from "./standard-tool-inventory.mjs";
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { promisify } from "node:util";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  assertFinalCommunitySnapshot,
  auditPackageContents,
  publishArtifactsToDirectory,
  publishReleaseArtifacts,
} from "./package-release-lib.mjs";
import { previewDownloadManifests } from "./preview-download-manifest.mjs";
import {
  ModuleCatalogIndex,
  PERSONAL_MODULE_REPOSITORY,
} from "../src/module-catalog.ts";
import { PERSONAL_MODULE_PROVIDER_ID } from "../src/providers.ts";

export const root = path.resolve(import.meta.dirname, "..");
const execFile = promisify(execFileCallback);
/** Gallery previews and thumbnails; brand assets stay packaged. */
export const PLUGIN_GALLERY_IMAGE = /^assets\/(?!brand\/).*\.(?:png|jpe?g|webp|gif)$/iu;

/**
 * Host-specific package scripts are public release entrypoints too. Recheck
 * the final bundled Community snapshot after build and before any candidate is
 * written so an empty development bootstrap cannot be labelled as the current product version.
 */
export async function assertPluginReleaseReady() {
  return assertFinalCommunitySnapshot({ repositoryRoot: root });
}

export async function readJson(relative) {
  return JSON.parse(await fs.readFile(path.join(root, relative), "utf8"));
}

export async function walk(directory, prefix) {
  const result = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...(await walk(absolute, relative)));
    else if (entry.isFile()) result.push(relative);
  }
  return result;
}

export function assertPersonalSnapshotInventory(snapshotFiles, declaredFiles) {
  const personalArchives = snapshotFiles.filter((relative) =>
    relative.toLocaleLowerCase("en-US").endsWith(".zip"),
  );
  if (personalArchives.length) {
    throw new Error(
      `personal module archive ZIPs must not enter a plugin: ${personalArchives.join(", ")}`,
    );
  }
  const declared = new Set(declaredFiles);
  for (const relative of snapshotFiles) {
    if (!declared.has(relative)) {
      throw new Error(`unexpected personal module snapshot file: ${relative}`);
    }
  }
  const snapshot = new Set(snapshotFiles);
  for (const relative of declared) {
    if (relative.startsWith("assets/personal-modules/") && !snapshot.has(relative)) {
      throw new Error(`missing declared personal module snapshot file: ${relative}`);
    }
  }
}

export async function commonPluginFiles() {
  await ModuleCatalogIndex.load(
    path.join(root, "assets", "personal-modules"),
    {
      expectedProviderId: PERSONAL_MODULE_PROVIDER_ID,
      expectedRepository: PERSONAL_MODULE_REPOSITORY,
      validatePreviews: true,
    },
  );
  const files = [
    "dist/index.js",
    "dist/mcp-app.html",
    "dist/local-app.html",
    "docs/GLOBAL_LIBRARY_0.6.md",
    "docs/PROTOCOL.md",
    "docs/INSTALL_LOCAL.md",
    "docs/QUICKSTART.md",
    "examples/cli-session.mjs",

    "assets/catalog.json",
    "assets/FIGUREYA_LICENSE.txt",
    "assets/figureya-preview.manifest.json",
    "assets/figureya-source-pack.manifest.json",
    "assets/figureya-taxonomy.json",
    "assets/personal-modules/module-catalog.json",
    "assets/personal-modules/module-preview.manifest.json",
    "assets/personal-modules/module-source-pack.manifest.json",
    "assets/personal-modules/PERSONAL_MODULES_LICENSE.txt",
    "LICENSE",
    "README.md",
    "README.zh-CN.md",
    "THIRD_PARTY_NOTICES.md",
  ];
  const skillRoot = path.join(root, "skills", "figure-library");
  for (const relative of [
    "SKILL.md", "agents/openai.yaml", "assets/sfl-logo.svg",
    "references/library-workflows.md",
    "references/figure-description/GUIDE.md",
    "references/figure-organization/GUIDE.md", "references/figure-organization/NOTICE.md",
    "references/figure-style/GUIDE.md", "references/figure-style/kernel.py",
    "references/figure-style/LICENSE", "references/figure-style/NOTICE.md",
  ]) {
    await fs.access(path.join(skillRoot, relative));
  }
  files.push(...(await walk(skillRoot, "skills/figure-library")).filter((file) => !file.includes("/__pycache__/") && !file.endsWith(".pyc")));
  files.push(...(await walk(path.join(root, "assets", "brand"), "assets/brand")));
  files.push(...(await walk(path.join(root, "assets", "licenses"), "assets/licenses")));
  const personalPreviewManifest = await readJson(
    "assets/personal-modules/module-preview.manifest.json",
  );
  if (
    personalPreviewManifest.schema !== "figure-library.module-preview-manifest.v1" ||
    !Array.isArray(personalPreviewManifest.entries)
  ) {
    throw new Error("personal module preview manifest is invalid for packaging");
  }
  const personalPreviewFiles = personalPreviewManifest.entries.map((entry, index) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      (entry.role !== "primary" && entry.role !== "thumbnail") ||
      typeof entry.path !== "string" ||
      !entry.path ||
      entry.path.includes("\\") ||
      path.posix.isAbsolute(entry.path) ||
      path.posix.normalize(entry.path) !== entry.path ||
      entry.path.split("/").some((segment) => !segment || segment === "." || segment === "..") ||
      (entry.role === "primary" && !entry.path.startsWith("previews/")) ||
      (entry.role === "thumbnail" && !entry.path.startsWith("thumbs/"))
    ) {
      throw new Error(`personal module preview manifest entry ${index} has an invalid path`);
    }
    return `assets/personal-modules/${entry.path}`;
  });
  if (new Set(personalPreviewFiles).size !== personalPreviewFiles.length) {
    throw new Error("personal module preview manifest contains duplicate paths");
  }
  const personalSnapshotFiles = await walk(
    path.join(root, "assets", "personal-modules"),
    "assets/personal-modules",
  );
  // The repository snapshot still holds every image (the download source);
  // only the control files enter the plugin.
  assertPersonalSnapshotInventory(personalSnapshotFiles, [...files, ...personalPreviewFiles]);
  files.push(...(await walk(path.join(root, "assets", "community"), "assets/community")));
  const packagedImages = files.filter((file) => PLUGIN_GALLERY_IMAGE.test(file));
  if (packagedImages.length) {
    throw new Error(`plugin packages download gallery images on demand; remove ${packagedImages.join(", ")}`);
  }
  return files;
}

/**
 * Pinned preview download manifests for FigureYa and Open Figure Modules, the
 * same as the npm and local packages. Images are fetched on demand from the
 * packaging commit, so that commit must be pushed and assets/ must match it.
 */
export async function pluginPreviewDownloads(options = {}) {
  const repositoryRoot = options.repositoryRoot ?? root;
  const { stdout: dirty } = options.requireCleanAssets === false
    ? { stdout: "" }
    : await execFile("git", ["status", "--porcelain", "--untracked-files=all", "--", "assets"], { cwd: repositoryRoot });
  if (dirty.trim()) {
    throw new Error(`assets/ differs from HEAD; commit it before packaging so on-demand previews resolve:\n${dirty.trim()}`);
  }
  const commit = options.commit ?? (await execFile("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot })).stdout.trim();
  const repository = options.repository ?? process.env.GITHUB_REPOSITORY ?? "xuzhougeng/ScientificFigureLibrary";
  return (await previewDownloadManifests(repositoryRoot, repository, commit)).manifests;
}

export function packagedServerHasAppUri(source, version) {
  const literalUri = `ui://figure-library/candidates-v${version}.html`;
  if (source.includes(literalUri)) return true;
  const derivedTemplate = "ui://figure-library/candidates-v${VERSION}.html";
  const hasVersion =
    source.includes(`version: "${version}"`) || source.includes(`"version": "${version}"`);
  return source.includes(derivedTemplate) && hasVersion;
}

export function assertPackagedGuidance({ packagedReadme, packagedProtocol, packagedSkill, packagedServer, packagedApp, version }) {
  const versionedAppUri = `ui://figure-library/candidates-v${version}.html`;
  if (
    !packagedReadme.includes("local-first") ||
    !packagedReadme.includes("docs/QUICKSTART.md") ||
    !packagedProtocol.includes("0.5.2 review truthfulness") ||
    !packagedProtocol.includes("0.5.3 transport image adapter") ||
    !packagedProtocol.includes("figure_library_preview_working_revision") ||
    !packagedProtocol.includes("canonical_preview_override_required") ||
    !packagedProtocol.includes("three-part validation state") ||
    !packagedProtocol.includes("Structured diagnostics and export") ||
    !packagedProtocol.includes("figure_library_search_page") ||
    !packagedProtocol.includes("figure_library_create_plot_task_headless") ||
    !packagedProtocol.includes("figure_library_list_provider_sources") ||
    !packagedProtocol.includes("figure_library_plan_publication_export") ||
    !packagedProtocol.includes("figure_library_plan_publication_pr") ||
    !packagedProtocol.includes("updateModelContext.text") ||
    !packagedSkill.includes(`Scientific Figure Library ${version}`) ||
    (!packagedSkill.includes("Materialization protocol v3") && !packagedSkill.includes("Materialization protocol v2")) ||
    !packagedSkill.includes("figure_library_get_skill") ||
    !packagedSkill.includes("figure_library_get_candidate_images") ||
    !packagedSkill.includes("figure_library_search_page") ||
    !packagedSkill.includes("references/library-workflows.md") ||
    !packagedSkill.includes("references/figure-description/GUIDE.md") ||
    !packagedSkill.includes("references/figure-organization/GUIDE.md") ||
    !packagedSkill.includes("references/figure-style/GUIDE.md") ||
    !packagedSkill.includes("figure_library_preview_exact_headless") ||
    !packagedSkill.includes("figure_library_export_diagnostics")
  ) {
    throw new Error("packaged current-version guidance is incomplete");
  }
  if (!packagedServerHasAppUri(packagedServer, version)) {
    throw new Error(`packaged server omitted ${versionedAppUri}`);
  }
  for (const marker of [
    "figure_library_get_skill",
    "figure_library_get_candidate_images",
    "figure_library_search_page",
    "figure-library.app-plot-task-handoff.v2",
    "figure_library_preview_exact_headless",
    "figure_library_create_plot_task_headless",
    "figure_library_preview_working_revision",
    "updateModelContextFallback",
    "figure_library_record_ui_event",
    "figure_library_export_diagnostics",
    "figure_library_list_provider_sources",
    "figure_library_plan_provider_source_change",
    "figure_library_plan_publication_export",
    "figure_library_plan_publication_pr",
    "io.github.jarxunlai.personal-figures",
    "module-archive.v1",
    "Open Figure Modules",
    "transport-image-v1",
    "requestDisplayMode",
    "https://xuzhougeng.github.io/ScientificFigureLibrary/",
    "data:image/svg+xml;base64",
  ]) {
    if (!packagedServer.includes(marker) && !packagedApp.includes(marker)) {
      throw new Error(`packaged server omitted ${marker}`);
    }
  }
  for (const marker of [
    "candidate-dialog",
    "查看详情",
    "查看精确预览",
    "确认并交给 Agent",
    "选择并交给 Agent 审核",
    "展开浏览",
    "保持可见",
    "data-display-mode",
    "brand-logo",
    "sfl-icon",
  ]) {
    if (!packagedApp.includes(marker)) {
      throw new Error(`packaged MCP App omitted ${marker}`);
    }
  }
}

export async function buildArchive(relativeFiles, generatedFiles = new Map()) {
  const archive = {};
  for (const relative of [...relativeFiles].sort()) {
    archive[relative] = new Uint8Array(await fs.readFile(path.join(root, relative)));
  }
  for (const [relative, bytes] of generatedFiles) {
    if (archive[relative]) throw new Error(`generated plugin file would replace a repository file: ${relative}`);
    archive[relative] = new Uint8Array(bytes);
  }
  return archive;
}

export async function writeVerifiedZip(archive, baseName) {
  const zip = zipSync(archive, { level: 6, mtime: new Date(2000, 0, 1, 0, 0, 0) });
  const unpacked = unzipSync(zip);
  const expectedFiles = Object.keys(archive).sort();
  const actualFiles = Object.keys(unpacked).sort();
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error(`${baseName} contents differ from the authoritative package inventory`);
  }
  for (const relative of expectedFiles) {
    const expected = archive[relative];
    const actual = unpacked[relative];
    if (
      !expected ||
      !actual ||
      createHash("sha256").update(actual).digest("hex") !==
        createHash("sha256").update(expected).digest("hex")
    ) {
      throw new Error(`${baseName} byte verification failed for ${relative}`);
    }
  }
  auditPackageContents(unpacked, { label: baseName, repositoryRoot: root });
  const sha256 = createHash("sha256").update(zip).digest("hex");
  return {
    unpacked,
    zip,
    sha256,
    actualFiles,
    baseName,
    outputPath: path.join(root, "release", baseName),
  };
}

export async function publishVerifiedZip(candidate, extraArtifacts = new Map()) {
  const checksumName = `${candidate.baseName}.sha256`;
  if (extraArtifacts.has(candidate.baseName) || extraArtifacts.has(checksumName)) {
    throw new Error("extra artifacts must not replace the verified ZIP or checksum");
  }
  const stagingDirectory = process.env.SFL_RELEASE_STAGING_DIR;
  const artifacts = new Map([
    [candidate.baseName, candidate.zip],
    [checksumName, strToU8(`${candidate.sha256}  ${candidate.baseName}\n`)],
    ...extraArtifacts,
  ]);
  const releaseDirectory = stagingDirectory ? path.resolve(stagingDirectory) : path.join(root, "release");
  if (stagingDirectory) await publishArtifactsToDirectory(releaseDirectory, artifacts);
  else await publishReleaseArtifacts(root, artifacts);
  candidate.outputPath = path.join(releaseDirectory, candidate.baseName);
  /* The bytes were audited before this point; now verify the filesystem
   * transaction that will either be the final release or an all-host staging
   * directory owned by package-plugins.mjs. */
  const writtenZip = new Uint8Array(await fs.readFile(candidate.outputPath));
  const writtenChecksum = (
    await fs.readFile(path.join(releaseDirectory, checksumName), "utf8")
  ).trim();
  if (
    createHash("sha256").update(writtenZip).digest("hex") !== candidate.sha256 ||
    writtenChecksum !== `${candidate.sha256}  ${candidate.baseName}`
  ) {
    throw new Error(`written ${candidate.baseName} or SHA-256 sidecar failed verification`);
  }
  return candidate.outputPath;
}

export function utf8(bytes) {
  return strFromU8(bytes);
}

function replacePluginRoot(value, variable, pluginRoot) {
  return value.replaceAll(variable, pluginRoot.replaceAll("\\", "/"));
}

async function extractArchive(unpacked, pluginRoot) {
  for (const [relative, bytes] of Object.entries(unpacked)) {
    const target = path.join(pluginRoot, ...relative.split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
  }
}

async function readInstalledJson(pluginRoot, relative) {
  return JSON.parse(await fs.readFile(path.resolve(pluginRoot, relative), "utf8"));
}

/** Read the *extracted* manifest and verify the actual command before launching
 * it. These host formats are distinct published contracts, not interchangeable. */
export async function resolveInstalledMcpServer(host, pluginRoot, foreignProjectDirectory, version) {
  const target = ZIP_PLUGIN_TARGETS.find(row => row.id === host);
  if (!target) throw new Error(`unsupported plugin smoke host: ${host}`);
  const manifest = await readInstalledJson(pluginRoot, pluginManifestPath(host));
  if ((host === "wisp" ? manifest.id : manifest.name) !== "figure-library" || manifest.version !== version) {
    throw new Error(`packaged ${host} manifest identity/version is inconsistent`);
  }
  let server;
  if (host === "wisp") {
    server = manifest.mcp_servers?.find((entry) => entry.id === "figure-library");
  } else {
    const relative = `.${host}-plugin/mcp.json`;
    if (manifest.mcpServers !== "./" + relative) throw new Error(`packaged ${host} manifest MCP path is inconsistent`);
    const config = await readInstalledJson(pluginRoot, relative);
    if (host === "cursor" && JSON.stringify(await readInstalledJson(pluginRoot, "mcp.json")) !== JSON.stringify(config)) {
      throw new Error("packaged Cursor root and nested MCP configs differ");
    }
    server = host === "claude" ? config["figure-library"] : config.mcpServers?.["figure-library"];
  }
  const variable = target.rootVariable;
  const entrypoint = variable ? variable + "/dist/index.js" : "dist/index.js";
  if (server?.command !== "node" || JSON.stringify(server.args) !== JSON.stringify([entrypoint]) ||
      (host === "cursor" && server.type !== "stdio") || (host === "codex" && server.cwd !== ".")) {
    throw new Error(`packaged ${host} MCP config does not launch the plugin entrypoint`);
  }
  return {
    ...server,
    args: variable ? server.args.map(arg => replacePluginRoot(arg, variable, pluginRoot)) : server.args,
    cwd: host === "codex" ? path.resolve(pluginRoot, server.cwd) : foreignProjectDirectory,
    observedTaskCwd: foreignProjectDirectory,
  };
}

function withTimeout(promise, milliseconds, label) {
  let timeout;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`${label} timed out after ${milliseconds} ms`)), milliseconds);
    }),
  ]).finally(() => clearTimeout(timeout));
}

/**
 * Extract a built plugin to a path containing spaces, simulate the Host's
 * plugin-root contract while the task cwd is a different project, and perform
 * real MCP initialize + tools/list exchanges with the packaged stdio server.
 */
export async function smokePackagedPlugin({ host, unpacked, version }) {
  auditPackageContents(unpacked, { label: `${host} plugin`, repositoryRoot: root });
  const smokeDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), `scientific figure library ${host} plugin smoke-`),
  );
  const pluginRoot = path.join(smokeDirectory, "installed plugin with spaces");
  const foreignProjectDirectory = path.join(smokeDirectory, "unrelated project cwd");
  const isolatedUserState = path.join(smokeDirectory, "isolated user state");
  await fs.mkdir(pluginRoot, { recursive: true });
  await fs.mkdir(foreignProjectDirectory, { recursive: true });
  await fs.mkdir(isolatedUserState, { recursive: true });

  let client;
  let stderr = "";
  try {
    await extractArchive(unpacked, pluginRoot);
    const server = await resolveInstalledMcpServer(host, pluginRoot, foreignProjectDirectory, version);
    if (server.command !== "node" || !Array.isArray(server.args) || !server.args.length) {
      throw new Error(`${host} MCP server command/args are incomplete`);
    }
    if (server.observedTaskCwd !== foreignProjectDirectory) {
      throw new Error(`${host} smoke did not begin from the foreign task cwd`);
    }
    if (host === "codex" && server.cwd !== pluginRoot) {
      throw new Error("Codex cwd was not resolved from the installed plugin root");
    }
    if (host !== "codex" && !path.isAbsolute(server.args[0])) {
      throw new Error(`${host} did not resolve its server entry to the installed plugin root`);
    }

    const environment = isolateTestEnvironment({ ...process.env }, isolatedUserState);

    client = new Client({ name: `sfl-${host}-foreign-cwd-smoke`, version });
    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      cwd: server.cwd,
      env: environment,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk) => {
      if (stderr.length < 32_768) stderr += chunk.toString();
    });
    await withTimeout(client.connect(transport), 20_000, `${host} MCP initialize`);
    const listed = await withTimeout(client.listTools(), 20_000, `${host} MCP tools/list`);
    const names = assertUseToolInventory(listed.tools, `${host} plugin (default use profile)`);
    const fullClient = new Client({ name: `sfl-${host}-foreign-cwd-full-smoke`, version });
    try {
      const fullTransport = new StdioClientTransport({
        command: server.command,
        args: server.args,
        cwd: server.cwd,
        env: { ...environment, SFL_TOOL_PROFILE: "full" },
        stderr: "pipe",
      });
      await withTimeout(fullClient.connect(fullTransport), 20_000, `${host} MCP full initialize`);
      const fullListed = await withTimeout(fullClient.listTools(), 20_000, `${host} MCP full tools/list`);
      assertExactToolInventory(fullListed.tools, `${host} plugin (full profile)`);
    } finally {
      await fullClient.close().catch(() => undefined);
    }
    const skillFiles = Object.keys(unpacked).filter((file) => file.endsWith("/SKILL.md"));
    if (JSON.stringify(skillFiles) !== JSON.stringify(["skills/figure-library/SKILL.md"])) {
      throw new Error(`${host} must package exactly one core Skill`);
    }
    const guidance = await withTimeout(client.callTool({ name: "figure_library_get_skill", arguments: {} }), 20_000, `${host} MCP guidance`);
    if (guidance.structuredContent?.text !== utf8(unpacked[skillFiles[0]])) {
      throw new Error(`${host} MCP guidance differs from the packaged Skill`);
    }
    for (const document of guidance.structuredContent.documents) {
      const resource = await withTimeout(client.readResource({ uri: document.uri }), 20_000, `${host} guidance resource`);
      if (resource.contents[0]?.text !== utf8(unpacked[`skills/figure-library/${document.document}`])) {
        throw new Error(`${host} guidance resource differs from ${document.document}`);
      }
    }
    return { host, toolCount: names.length, pluginRoot, foreignProjectDirectory };
  } catch (error) {
    const detail = stderr.trim() ? `\npackaged server stderr:\n${stderr.trim()}` : "";
    throw new Error(`${host} foreign-cwd plugin smoke failed: ${error.message}${detail}`, {
      cause: error,
    });
  } finally {
    await client?.close().catch(() => undefined);
    await fs.rm(smokeDirectory, { recursive: true, force: true });
  }
}
