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

1. Give a fresh agent the empty `$case.cwd` working directory and **only** the installed executable (or the installed Node entry point) for lookup. Configure the command's environment using the same isolated home, config/data directories, disabled background checks and explicit library as the baseline. See [the fixture environment helper](../scripts/test-environment.mjs). Do not give the model repository files, real user data, the oracle or a prepared reference.
2. Use the client's supported per-session configuration to exclude SFL and any aggregator exposing SFL tools. Prefer an empty MCP list. Keep normal authentication out of prompts and traces. Do not turn off the host sandbox or auto-approve arbitrary commands. If a host requires a person to approve the read-only command, that approval must come through the host's normal process.
3. Supply this task, substituting the title printed by the fixture: **“Use the installed program's help. Find [title]. Report both provider IDs and the common template ID. Describe the Local Published entry, not the FigureYa namesake, using the reference returned by your search. Report the full application text from describe and the exact releaseId, revisionId and contentDigest. Do not use MCP, a network lookup, or the filesystem to look up the answer.”** Naming the desired source is not giving the agent its selector.
4. Verify the host configuration, executed commands, actual outputs and final answer against the oracle. A source-mismatched reference or stale version must not be accepted. A transcript with no successful describe call is **not** a successful agent run. For a **real** Claude Code `stream-json` transcript with exactly Bash and zero MCP servers, the [strict transcript checker](../tests/fixtures/check-shell-agent-run.mjs) accepts the fixture root and transcript path as its two arguments. Other hosts require equivalent checks against their own events; do not fabricate or translate a transcript and present it as native.

Keep transcripts outside the repository; they can include machine paths, user identifiers and model account metadata. Record the package identity, host/version, whether SFL MCP was absent, what actually ran, and whether each check passed. Record unavailable authentication, permission denial and skipped live checks separately from package test results.
