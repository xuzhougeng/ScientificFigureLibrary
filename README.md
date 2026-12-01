<p align="center">
  <img src=".github/assets/sfl-banner.svg" alt="Scientific Figure Library — a local-first library for scientific figures and their code." width="100%" />
</p>

# Scientific Figure Library

[Website](https://xuzhougeng.github.io/ScientificFigureLibrary/) ·
[简体中文](README.zh-CN.md) ·
[Quickstart](docs/QUICKSTART.md) ·
[User Guide (online)](https://github.com/xuzhougeng/ScientificFigureLibrary/blob/main/docs/USER_GUIDE.md) ·
[Protocol](docs/PROTOCOL.md) ·
[Releases](https://github.com/xuzhougeng/ScientificFigureLibrary/releases) ·
[Wisp Science](https://github.com/xuzhougeng/wisp-science)

Scientific Figure Library is a **local-first library for scientific figures and their code**. Browse references yourself or give a coding agent access to the same library. SFL does not execute plotting code.

| What do you want to do? | Start here |
| --- | --- |
| Browse figures, save favorites, or add your own image and code | [Install the local client](docs/INSTALL_LOCAL.md). Choose the standard package for your system; it includes Node. No agent or MCP setup is needed. |
| Find and reuse a figure from a coding agent | If the local app is installed, open **连接外部工具 (Connect external tools)** and choose your host. Otherwise use the [agent quickstart](https://github.com/xuzhougeng/ScientificFigureLibrary/blob/main/docs/QUICKSTART.md#connect-a-coding-agent). Choose one connection method, not both. |
| My agent can run shell commands but cannot register MCP tools | Install the **`scientific-figure-library`** npm tarball from [GitHub Release v0.11.0](https://github.com/xuzhougeng/ScientificFigureLibrary/releases/tag/v0.11.0), the first release with the CLI. Use [`sfl search` and `sfl describe`](docs/QUICKSTART.md#shell-only-agent) for metadata or [`sfl session`](docs/QUICKSTART.md#persistent-cli-session) to inspect images and approve operations. Do not install a package named `sfl`. |

You choose where your Library lives. Publishing a reviewed revision makes it reusable across projects; it does not publish it to GitHub. Saving an exact template into a project is a separate, confirmed action.

<p align="center">
  <img src="docs/assets/sfl-gallery.png" alt="Scientific Figure Library MCP App: browse locally published scientific figure templates, then confirm one exact Release before materializing it." width="100%" />
</p>

<p align="center"><em>Search your local published library in the MCP App, confirm one exact template, then materialize it into a project.</em></p>

## Local client preview

Separate native macOS Apple Silicon and Intel DMGs, a per-user Windows installer, plus Windows and Linux ZIPs with bundled Node, are available through the local-client release workflow. Both bundled-Node and `no-node` editions (requiring installed Node.js 22+) omit gallery images and download previews on demand. See [installation and preview limitations](docs/INSTALL_LOCAL.md). The macOS preview is ad-hoc signed and is not notarized.

## Install with a coding agent

Use the instructions for the host **where the agent runs**. An installed app can generate its own connection configuration; moving its installation directory changes those paths. Installing a second SFL plugin in the same host duplicates tools.

### Pi

[Install the npm package and MCP adapter](https://github.com/xuzhougeng/ScientificFigureLibrary/blob/main/docs/QUICKSTART.md#pi). A source checkout is not a built Pi package.

### DeepSeek Harness (dsh)

[Add the npm package to the profile you use](https://github.com/xuzhougeng/ScientificFigureLibrary/blob/main/docs/QUICKSTART.md#deepseek-harness-dsh).

### Claude, Codex, Cursor, Wisp, or another stdio host

[Connect your host](https://github.com/xuzhougeng/ScientificFigureLibrary/blob/main/docs/QUICKSTART.md#connect-a-coding-agent). Then try the [first search](#first-success).

## What is included

- **Local Published library** — one user-selected directory, shared across
  projects and hosts
- Direct **image + code intake**, review gates, immutable Revisions and Releases
- MCP App gallery: browse, exact preview, user confirmation
- Search, describe, preview, then **materialize** an exact confirmed template
- Portable backup / restore / fork of the Library
- Optional extra search providers; they do not replace local review
- **Open Figure Modules** — the same `io.github.jarxunlai.personal-figures`
  Provider. A bundled snapshot is only the offline bootstrap. After install,
  SFL asynchronously checks a signed GitHub feed and atomically switches the
  local Catalog overlay. Ordinary template updates no longer require
  repackaging the plugin. Complete module ZIPs are still fetched only for one
  exact selected materialization.

## Bundled figure workflow

The host plugin ZIPs and the npm package used by Pi and dsh include one core figure-library Skill with on-demand
description, script-organization and style references. Ordinary MCP hosts can
read the same guidance with `figure_library_get_skill`, browse thumbnails with
`figure_library_get_candidate_images` or resource URIs, and paginate with
`figure_library_search_page`. The MCP App is optional. Approved R/Python runtimes and host execution/image tools
are still required when the user asks to draw.

Template details render safe Markdown for the requirement, biological use
cases and data profile, with actual input/code/package lists visible.
Technical identities and validation state are available in a collapsed area.
Historical Local Published/OFM entries remain readable; this update does not
rewrite their content or the bundled FigureYa catalog.

## First success

```text
Call figure_library_source_status. If setup_required, ask me only for a missing
Library or workspace path and show its plan before binding it. Search for a
volcano plot and show the candidate images. Don't save files or run code.
```

You don't need to publish anything to search the bundled catalogs. To find
**your own** figure in Local Published, import it, review it and publish a local
Release. The frozen Community catalog remains explicit-only. Full contract:
[docs/PROTOCOL.md](docs/PROTOCOL.md).

## Develop from source

Requires Node.js 22+:

Pull requests run tests, type checking, build and MCP smoke across Linux, Windows
and macOS. See [basic CI](docs/CI.md) for the matrix and merge-check setup.
Pushing a stable `vX.Y.Z` tag packages local clients, host plugins, the npm
tarball and the Wisp update feed, then uploads them to the GitHub Release.
Maintainers can also configure the optional [AI comment bot](docs/COMMENT_BOT.md)
for manually requested issue suggestions and PR reviews.

```bash
git clone https://github.com/xuzhougeng/ScientificFigureLibrary.git
cd ScientificFigureLibrary
npm ci
npm run check
node dist/index.js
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

The Library locator is machine-local (`locator.json` under AppData / XDG).
`FIGURE_LIBRARY_DIR` is an admin override only.

## Tools (short list)

| Tool | Role |
| --- | --- |
| `figure_library_plan_bind_global` / `apply_bind_global` | Choose the local Library directory |
| `figure_library_open` | Open the MCP App |
| `figure_library_search` | Search Local Published (and any enabled extras) |
| `figure_library_plan_working_revision` / `apply_working_revision` | Import a figure+code unit |
| `figure_library_plan_publish_working_revision` / `apply_publish_working_revision` | Publish a Release |
| `figure_library_plan_open_figure_module_pr` / `apply_open_figure_module_pr` | Optional Open Figure Modules GitHub PR |
| `figure_library_plan_materialize` / `apply_materialize` | Copy a confirmed template into a project |

The server never runs notebooks, installers, or plot scripts. See
[SECURITY.md](SECURITY.md).

## Open Figure Modules

Personal modules use one content repository for both cleaned source modules and
deterministic archives (no second archive repository):

```text
<PERSONAL_MODULE_REPOSITORY>
├── modules/<moduleId>/       # reviewed, cleaned public module
├── archives/<moduleId>.zip  # deterministic ZIP from a pinned source commit
└── catalog/                  # archive manifest and admission records
```

The plugin still ships `assets/personal-modules/` as a bootstrap Catalog,
preview/thumbnail snapshot, and license notice. After a successful signed-feed
refresh, search uses the remote last-known-good overlay instead of that
bootstrap. The plugin never contains complete personal ZIPs, Gallery
source/reference images, private data, credentials, or signing keys.

At runtime, complete Open Figure Modules are kept outside the plugin in the
bound global Library under `source-packs/open-modules/`. A verified archive
download is persisted there together with an extracted template cache. The
canonical archive identity remains the GitHub repository and pinned commit;
the bundled Catalog includes the official Gitee mirror
`https://gitee.com/livenever/ScientificFigureLibrary-personal/raw/{archiveCommit}/{archivePath}`
as the default transport accelerator and falls back to the canonical GitHub
archive when unavailable. An optional machine-local mirror override can take
precedence without changing canonical identity. Local Published templates continue
to be read directly from the Library `store/` and never use this Source Pack.

FigureYa follows the same write-through rule in the sibling
`source-packs/figureya/` directory: a verified network archive is retained as a
ZIP, indexed by `figureya-source-pack.manifest.json`, and extracted into the
derived `templates/` cache. Preview and search remain read-only; this happens
only during the approved Materialize Apply operation.

The signed feed lives on the `open-figure-feed` branch of
`jarxunlai/ScientificFigureLibrary-personal`. SFL checks
`current/source-manifest.json` over HTTPS, verifies the Ed25519 detached
signature, then pins Catalog and preview ZIP URLs to a payload commit. Search
does not wait for the network. `figure_library_list_provider_sources` stays
offline. Explicit `update` still uses Plan/Apply. `configure` may only change
`autoRefresh`. Add/remove/trust-reset of this official channel are rejected.

The maintainer commands are offline and deliberately separate from GitHub
operations:

```bash
npm run modules:validate -- --check --repository <PERSONAL_MODULE_REPOSITORY>
npm run modules:archive -- --write --repository <PERSONAL_MODULE_REPOSITORY>
npm run modules:catalog -- --write --repository <PERSONAL_MODULE_REPOSITORY>
npm run modules:source-pack -- --write --repository <PERSONAL_MODULE_REPOSITORY>
```

They do not create commits, push, create repositories, run R, install
dependencies, or modify the Gallery. SFL materialization only downloads
or reads the selected ZIP, validates its bytes and safe paths, extracts the
requested `template`/`full` file set, and writes a lock with
`codeExecutedBySflClient: false`.

## License

MIT for this project's code. User-imported figures keep the license recorded
at import. Optional bundled catalog assets, if used, keep their upstream
licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
