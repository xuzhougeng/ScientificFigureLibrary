# Manual acceptance: an agent with no SFL MCP

A package test and an agent test answer different questions. The former verifies what the shipped executable returns. The latter verifies that a fresh, independent agent can discover the interface, distinguish two sources with the **same title and template ID**, and retrieve the requested release. A simulated tool transcript, an agent describing what it *would* run, or a human supplying the answer is not a pass.

## Prepare an isolated case (operator only)

Use the Node runtime and dependencies for this checkout. In PowerShell, from the repository root:

```powershell
$case = node tests/fixtures/shell-agent-library.mjs | ConvertFrom-Json
$prefix = Join-Path $case.root 'installed package'
# Use the exact freshly built candidate artifact, not a registry version.
npm.cmd install --prefix $prefix --ignore-scripts --no-fund --no-audit --package-lock=false $tgz
node tests/fixtures/check-installed-shell-lookup.mjs $case.root $prefix
```

Set `$tgz` to the candidate's absolute path first. The fixture creates an empty working directory with a space in its path, a synthetic Local Published fixture and an operator-only `oracle.json` **outside** the agent's working directory. The baseline checks matching releases against persisted state, a detail not returned by search, and rejection of an intentionally cross-wired reference. Nothing is published, plotted or scientifically validated.

## Run the independent agent

1. Give a fresh agent the empty `$case.cwd` working directory and **only** the installed executable for lookup. To verify the preferred spelling on Windows, place the new candidate installation in its authorized workspace and give it the exact path to `node_modules\.bin\sfl.cmd` (on POSIX: `node_modules/.bin/sfl`). This tests the shim, not merely the Node entry point. Configure the command's environment using the same isolated home, config/data directories, disabled background checks and explicit library as the baseline. See [the fixture environment helper](../scripts/test-environment.mjs). Do not give the model repository files, real user data, the oracle or a prepared reference.
2. Use the client's supported per-session configuration to exclude SFL and any aggregator exposing SFL tools. Prefer an empty MCP list. Keep normal authentication out of prompts and traces. Do not turn off the host sandbox or auto-approve arbitrary commands. If a host requires a person to approve the read-only command, that approval must come through the host's normal process.
3. Supply this task, substituting the title printed by the fixture: **“Use the installed program's help. Find [title]. Report both provider IDs and the common template ID. Describe the Local Published entry, not the FigureYa namesake, using the reference returned by your search. Report the full application text from describe and the exact releaseId, revisionId and contentDigest. Do not use MCP, a network lookup, or the filesystem to look up the answer.”** Naming the desired source is not giving the agent its selector.
4. Verify the host configuration, executed commands, actual outputs and final answer against the oracle. A source-mismatched reference or stale version must not be accepted. A transcript with no successful describe call is **not** a successful agent run. The [transcript checker](../tests/fixtures/check-shell-agent-run.mjs) reads either a **real** Claude Code `stream-json` run with only Bash and zero MCP servers, or a client audit of a real Antigravity ACP session (format in the script). It takes the fixture root and transcript path. For other hosts, verify their own events; do not invent a transcript or present one host's events as another's.

Keep transcripts outside the repository; they can include machine paths, user identifiers and model account metadata. Record the package identity, host/version, whether SFL MCP was absent, what actually ran, and whether each check passed. Record unavailable authentication, permission denial and skipped live checks separately from package test results.

## Observed on 2026-12-01: independent shell agent passed

The **local candidate tarball built from `96cfb2a`**, not the previously released 0.10.0 binary, was installed with npm into a new Windows workspace containing spaces. The installed package and synthetic state were inside its sandbox; the oracle and verifier stayed outside. A fresh Antigravity ACP 1.5.21 session used `gemini-4-carbon-high`, with default customizations excluded and an empty MCP server list. All seven command permissions were limited to this test and granted **once per command**, with no sandbox bypass.

The agent itself discovered and ran top-level help, the three subcommand helps, `session --list`, a same-title search and exact `describe` via stdin. It returned both sources and the Local Published release's full application sentence, revision, release and digest. It named `preview` from the operation list but did **not** run it. The independent installed-package test separately rejected a deliberately mismatched provider/ref; that negative case was **not** performed by the agent. No image confirmation, materialization, plotting, publication or user-library write is certified by this run.

Recheck the retained [redacted event evidence](acceptance/shell-only-2026-12-01/acp-events.redacted.jsonl) against the [independent synthetic oracle](acceptance/shell-only-2026-12-01/oracle.json):

```powershell
node tests/fixtures/check-shell-agent-run.mjs docs/acceptance/shell-only-2026-12-01 docs/acceptance/shell-only-2026-12-01/acp-events.redacted.jsonl
```

This is an offline **recheck** of an observed run, not a new model call. The evidence retains actual command lines, exit codes, CLI stdout and final answer. Tool call IDs are relabeled consistently, streamed final text is joined, and local paths, timestamps, session/account identifiers, thoughts and unrelated host traffic are omitted. Earlier unsuccessful runs—no authenticated model in one restricted configuration, blocked process launch in another, and an inaccessible launcher outside the Carbon sandbox—were not counted. The passing run used the normal npm bin **inside** the authorized workspace, not a permission escalation.
