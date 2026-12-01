import { ZIP_PLUGIN_TARGETS, pluginManifestPath, pluginZipName } from "./plugin-zip-targets.mjs";
import { strToU8 } from "fflate";
import { buildWispUpdateManifest, WISP_UPDATE_MANIFEST } from "./wisp-update-manifest.mjs";
import {
  assertPluginReleaseReady, assertPackagedGuidance, buildArchive, commonPluginFiles,
  pluginPreviewDownloads, publishVerifiedZip, readJson, smokePackagedPlugin,
  utf8, writeVerifiedZip,
} from "./plugin-package-lib.mjs";

/** Used by all four public direct entrypoints. Never publish before the installed
 * host launch, exact tool inventory and packaged guidance have been verified. */
export async function packageHostPlugin(host) {
  if (!ZIP_PLUGIN_TARGETS.some(target => target.id === host)) throw new Error(`Unsupported plugin ZIP host: ${host}`);
  await assertPluginReleaseReady();
  const { version, engines } = await readJson("package.json");
  const manifestPath = pluginManifestPath(host);
  const configPath = `.${host}-plugin/mcp.json`;
  if ((await readJson(manifestPath)).version !== version) {
    throw new Error(`package.json and ${host} plugin versions differ`);
  }

  const files = [manifestPath, ...(host === "wisp" ? [] : [configPath]), ...await commonPluginFiles()];
  const archive = await buildArchive(files, await pluginPreviewDownloads());
  // Cursor also discovers this config at the plugin root; the source checkout
  // deliberately has no root MCP configuration.
  if (host === "cursor") archive["mcp.json"] = archive[configPath];
  const candidate = await writeVerifiedZip(archive, pluginZipName(host, version));
  const { unpacked, sha256, actualFiles } = candidate;
  assertPackagedGuidance({
    packagedReadme: utf8(unpacked["README.md"]),
    packagedProtocol: utf8(unpacked["docs/PROTOCOL.md"]),
    packagedSkill: utf8(unpacked["skills/figure-library/SKILL.md"]),
    packagedServer: utf8(unpacked["dist/index.js"]),
    packagedApp: utf8(unpacked["dist/mcp-app.html"]),
    version,
  });
  const smoke = await smokePackagedPlugin({ host, unpacked, version });
  const extras = new Map();
  if (host === "wisp") {
    const update = buildWispUpdateManifest({ version, nodeEngine: engines.node, candidate });
    extras.set(WISP_UPDATE_MANIFEST, strToU8(`${JSON.stringify(update, null, 2)}\n`));
  }
  const outputPath = await publishVerifiedZip(candidate, extras);
  console.log(`${outputPath}\nSHA-256 ${sha256}\nVerified ${actualFiles.length} packaged files; foreign-cwd initialize/tools-list exposed ${smoke.toolCount} tools`);
}
