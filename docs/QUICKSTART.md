# Scientific Figure Library quickstart

Choose the task you want to do first. The local app and a host on the same
machine can use the same explicitly bound Library; neither executes plotting code.

## Browse on this computer

1. [Install the standard package for your OS](INSTALL_LOCAL.md). It includes
   Node; choose `no-node` only to reuse an existing Node.js 22+ installation.
2. Launch SFL. If setup asks for a directory, open **设置 → 本机目录**.
   Choose a Library for your images, code and versions, and a workspace for
   working files. For a new workspace, choose an empty or new directory, not an
   arbitrary existing project. In the local Web client each path has its own
   plan and confirmation; leave already-bound paths alone.
3. Open **图库** and search for a figure, for example `volcano plot`. On the
   local Web client, expand **筛选** to narrow results; click a thumbnail for
   details or a title to select it. No MCP host or AI account is required.

## Connect a coding agent

- **Shell access only?** Use [one-shot commands](#shell-only-agent) for
  metadata. If you can keep a child process open, use a [CLI session](#persistent-cli-session)
  for candidate images, exact preview and approved operations. Neither requires MCP.
- **Already have the local app?** Open **连接外部工具**, select your host and
  copy its configuration. Keep the installed app in place: the host starts
  its own server using those executable paths. Restart the host and go to
  [First session](#first-session). You don't need a second server registration.
- **Using a host without the app?** Use Node.js 22+ and choose only your
  host's instructions: [Pi](#pi), [dsh](#deepseek-harness-dsh), [Wisp](#wisp-science),
  [Cursor](#cursor), or [a source build for a stdio host](#from-source).
  For Wisp and Cursor, use the matching plugin ZIP from the
  [release assets](https://github.com/xuzhougeng/ScientificFigureLibrary/releases)
  or build it as shown below. A plugin and a bare MCP configuration in the
  same host expose duplicate tools.

## Shell-only agent

The command is **`sfl`** (lowercase); the npm **package name is still
`scientific-figure-library`**. Do not install a package named `sfl`. The
old `scientific-figure-library` command remains an alias for the same entry
point, so existing scripts and MCP configurations need no edits. If your
existing installation has only the long command, reinstall the freshly
built candidate tarball below into that installation or a separate prefix.

This path needs Node.js 22+ in the environment **where the agent runs**. Use
the checkout containing the new commands, or a local npm tarball built from it.
The original 0.10.0 release does not include them. Don't assume an installed
version or `npm latest` has the commands: check that `sfl --help` lists **search,
describe and session** for the features you need. With no subcommand the executable starts stdio MCP
and waits for a host; `--local` still starts the local client.

**From this source checkout** (PowerShell 7, from the repository root):

```powershell
npm.cmd ci
npm.cmd run build
$entry = (Resolve-Path '.\dist\index.js').Path
node "$entry" --help
node "$entry" search "volcano plot" --limit 3 --json
```

**To install a freshly built tarball** without replacing another host's
binary, have the packager run `npm run package:npm` in this checkout. Copy the
resulting tarball to the agent's machine. From that checkout you can resolve
the exact path as below; if you received a copy, set `$tgz` to the quoted
absolute path of that file instead. The filename alone does not identify the build.

```powershell
$pkg = Get-Content -Raw '.\package.json' | ConvertFrom-Json
$tgz = (Resolve-Path -LiteralPath ".\release\$($pkg.name)-$($pkg.version).tgz").Path
$prefix = Join-Path $HOME 'SFL agent tools'
npm.cmd install --prefix "$prefix" --no-save "$tgz"
$sfl = Join-Path $prefix 'node_modules\.bin\sfl.cmd'
& $sfl --help
```

On Windows the desktop launcher is still **`SFL.exe`**. If a bare `sfl`
opens the desktop app or another command, run `Get-Command sfl -All` to see
what PowerShell resolved. Use the explicit `& $sfl` path above; don't use
`npx sfl` to resolve it, as that can fetch a different npm package.

On macOS/Linux, use `npm install --prefix "$HOME/sfl-agent-tools" --no-save "/path/to/the-built-package.tgz"`
and `"$HOME/sfl-agent-tools/node_modules/.bin/sfl" --help`.
No background server, npm global install or new desktop window is required.

**Search, then describe.** A successful command writes one UTF-8 JSON document
to stdout by default (`--json` is optional). `figure-library.cli.search.v1`
contains `query`, `total`, `candidates` and `sources`. Each candidate has
`title`, `templateId`, `sourceLabel` and a `ref` with **both** `providerId`
and `exactSelector`; when available, `matchEvidence` explains why it matched.
Pass just the `ref` to describe, **not** the whole candidate or result.

```powershell
# PowerShell 7, using the installed $sfl above. From source, use node "$entry"
# in place of & $sfl. Set native output and stdin encoding before non-ASCII JSON.
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$lines = & $sfl search "火山图" --limit 3 --json
$status = $LASTEXITCODE
$found = ($lines -join [Environment]::NewLine) | ConvertFrom-Json -Depth 100
if ($status -ne 0) { throw "$($found.error.code): $($found.error.message)" }
if ($found.candidates.Count -gt 0) {
    # Inspect the first match in this example, not an approval to use it.
    $refJson = $found.candidates[0].ref | ConvertTo-Json -Compress -Depth 100
    $refJson | & $sfl describe --ref-file - --json
}
```

A caller that already has the reference as a UTF-8 JSON file can instead run
`sfl describe --ref-file "C:\SFL work\ref.json" --json`.
The result is `figure-library.cli.describe.v1` with an `item` describing
that exact asset and its `item.ref`. If the source or version is unavailable,
report the failure; don't silently substitute another record with the same title.

Exit **0** means success, including an empty `candidates` array. Exit **2**
means invalid command arguments, invalid UTF-8/JSON, an invalid reference
envelope, or mismatched outer and selector provider IDs. Exit **1** means the
input could not be read, a source is unavailable, or the provider could not
resolve that exact identity (including malformed or stale provider-specific
identity data inside an otherwise valid envelope). On failure, read the single JSON
document on stdout: it has a `schema` and an `error` object with `code` and
`message`. Stderr is only for additional diagnostics; keep it separate
from stdout. These commands return metadata,
not images, a reusable MCP cursor, a preview receipt, or a materialization plan.

## Persistent CLI session

Use `sfl session` when the next request depends on what
you saw in the last one. The host starts **one** child, writes UTF-8 JSON Lines
to its stdin, and reads a reply line from stdout for each request. There is no
network listener. Running a new command for each line loses the session.
No-argument stdio MCP is a different protocol.

From a built checkout, try the [read-only Node example](../examples/cli-session.mjs):

```powershell
node "./examples/cli-session.mjs"
```

It uses Node's child-process API rather than shell quoting, so the same script
works on Windows and POSIX. With the npm prefix from the installation example,
the script is at `node "$prefix/node_modules/scientific-figure-library/examples/cli-session.mjs"`.
The example does not confirm a selection or apply a plan.

To see the whitelist **without** keeping a child open, run
`sfl session --list`; to inspect the inputs for one
operation, run `sfl session --help preview`. These
discovery commands print JSON and exit. For a host that already has a child
open, the equivalent **request lines** are:

```jsonl
{"id":1,"op":"help"}
{"id":2,"op":"help","args":{"op":"preview"}}
```

`help` lists supported operations. With `args.op`, it returns the actual
input schema; use it instead of guessing arguments from the command name.
For a first image: use `search`, pass that result set and candidate IDs to
`images`, then open the returned image block's **local path** in a host image
viewer. A path alone is not a displayed image. Only after the user selects a
candidate (or authorizes that specific review), request its exact `preview`.
Don't send `confirm` just because you received a challenge; review the exact
image first. Any materialization plan still needs separate approval before apply.

Check both levels of each reply: `ok:false` is a request/protocol error;
`ok:true` means a reply was delivered, **not** that the business operation
succeeded or was approved. Read `result.isError` and the business
`result.structuredContent.envelope` when present. Close stdin when done
and wait for exit: temporary image files are removed on normal shutdown.
Do not save their paths as durable references. See the
[session wire contract](PROTOCOL.md#local-cli-session-json-lines) for the
allowlist, error shape and lifetime rules.

## From source

```bash
git clone https://github.com/xuzhougeng/ScientificFigureLibrary.git
cd ScientificFigureLibrary
npm ci
npm run check
```

```json
{
  "mcpServers": {
    "figure-library": {
      "command": "node",
      "args": ["/absolute/path/to/ScientificFigureLibrary/dist/index.js"]
    }
  }
}
```

`FIGURE_LIBRARY_DIR` overrides the user locator (admin only).

## Wisp Science

```bash
npm run package:wisp
```

Install the generated ZIP from `release/` in **Settings → Plugins**, enable it
for the project, and start a new session.

For maintainers, packaging also emits a [Wisp update feed](WISP_UPDATES.md).
This is a release-side prerequisite; current Wisp installation steps still apply.

## Cursor

```bash
npm run package:cursor
```

Unzip the generated Cursor ZIP from `release/` so this file exists:

`~/.cursor/plugins/local/figure-library/.cursor-plugin/plugin.json`

The same folder must also contain plugin-root `mcp.json`, `dist/index.js`, and
`skills/`. Restart Cursor. Cursor's official marketplace is Git-based; this ZIP
is the local plugin path.

## Pi

For Pi installation, model setup, and a UMAP walkthrough, see the
[Chinese Pi tutorial](PI_TUTORIAL.zh-CN.md).

```bash
pi install npm:pi-mcp-adapter
pi install npm:scientific-figure-library
```

Restart Pi. The package loads the `figure-library` Skill and registers the
stdio MCP server through pi-mcp-adapter. Install from npm, not from a GitHub
URL: git checkouts do not include `dist/index.js`. If you already connected
the local SFL app with a copied MCP config, do not also install the npm
package — that duplicates tools.

From a local checkout after `npm run build` (development only):

```bash
pi install npm:pi-mcp-adapter
pi install /absolute/path/to/ScientificFigureLibrary
```

## DeepSeek Harness (dsh)

```bash
dsh plugin --profile web add scientific-figure-library
```

Restart the profile (`dsh --profile web` or `dsh web`). Install from npm, not
`github:xuzhougeng/ScientificFigureLibrary`: git checkouts do not include
`dist/index.js`. The bundle registers the Skill and mounts
`@deepseek-ai/dsh-mcp-client` against this package. Swap `web` for another
profile if needed. If you already connected the local SFL app with a profile
patch, do not also add the npm package.

## Ordinary MCP host (App optional)

After registering the stdio server, ask the host to call
`figure_library_get_skill` with no arguments. It returns the same core Skill
and a list of on-demand references; use their exact `document` IDs to read more.
You may instead install `skills/figure-library/` as a single local Skill. Keep
its reference files together. The other guidance topics are not separate Skills.

After setup, use `figure_library_search` to get candidate IDs and thumbnail URIs.
Call `figure_library_get_candidate_images` for the current page, or read its
thumbnail resources using MCP. Present those images with their candidate labels.
Use `figure_library_search_page` with the returned result set and cursor when
the user requests another page.

After selection, use `figure_library_preview_exact_headless` and
`figure_library_confirm_selection_headless`, then review and approve the normal
materialization Plan/Apply. Keep the same MCP connection throughout. Thumbnail
reads cannot replace exact preview confirmation. Host image display support
requires verification in the actual host; MCP resource URIs are not browser URLs.

## First session

1. Call `figure_library_open` or `figure_library_source_status`. A new install
   returns `setup_required` until both roots exist.
2. Ask for an **absolute path only for each missing binding**. Plan the global
   Library with `figure_library_plan_bind_global`, or the workspace with
   `figure_library_plan_bind_workspace`; apply each plan only after the user
   confirms that path. Never substitute the current project by default.
3. Ask for a figure you need and show the candidate images. An empty personal
   Library does not prevent searching the bundled catalogs. To search for your
   own figure in Local Published, import, review and publish its local Release.
4. Stop here if you only wanted inspiration. To copy a template into a project,
   review the exact preview, obtain its confirmation receipt, and show the
   `figure_library_plan_materialize` plan. Apply only after approval.

Full contract: [PROTOCOL.md](PROTOCOL.md).
