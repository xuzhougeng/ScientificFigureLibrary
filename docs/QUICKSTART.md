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
