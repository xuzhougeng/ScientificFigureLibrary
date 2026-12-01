// Offline verifier for a real Claude stream-json or Antigravity ACP audit. Not a live
// model test in CI. Keep this script and its oracle OUTSIDE the agent cwd.
// node tests/fixtures/check-shell-agent-run.mjs <fixture root> <transcript>
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const [root, transcript] = process.argv.slice(2);
assert.ok(root && transcript, "supply the isolated fixture root and a host transcript");
const expected = JSON.parse(await fs.readFile(path.join(root, "oracle.json"), "utf8"));
const stream = (await fs.readFile(transcript, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line));
function fromClaude() {
  const init = stream.find(e => e.type === "system" && e.subtype === "init");
  assert.deepEqual(init?.mcp_servers, [], "the independent agent must have no configured MCP servers");
  assert.deepEqual(init?.tools, ["Bash"], "agent must have only an ordinary shell");
  const calls = new Map(), outputs = [];
  for (const event of stream) for (const part of Array.isArray(event.message?.content) ? event.message.content : []) {
    if (part.type === "tool_use") {
      assert.equal(part.name, "Bash");
      calls.set(part.id, part.input.command);
    } else if (part.type === "tool_result") {
      assert.ok(calls.has(part.tool_use_id));
      const stdout = typeof part.content === "string" ? part.content : part.content.map(x => x.text ?? "").join("\n");
      outputs.push({ command: calls.get(part.tool_use_id), error: !!part.is_error, stdout });
    }
  }
  const result = stream.findLast(e => e.type === "result");
  assert.equal(result?.is_error, false);
  return { outputs, answer: result.result, model: init.model, tool: "Bash" };
}

// JSONL audit from the ACP client: outgoing session requests ("sent"), the
// actual session/update payloads ("update"), the once-only permission replies
// ("permission") and the final session/prompt result ("result"). Never require
// private thoughts, account identifiers, credentials or a copy of the oracle in the transcript.
function fromAcp() {
  assert.deepEqual(stream.find(e => e.sent === "session/new")?.params?.mcpServers, []);
  const model = stream.find(e => e.sent === "session/set_model")?.params?.modelId;
  assert.ok(model, "record the actual model selection");
  assert.equal(stream.findLast(e => e.result?.stopReason)?.result.stopReason, "end_turn");
  const requests = new Map(), approved = new Set(), outputs = [];
  let answer = "";
  for (const event of stream) {
    const u = event.update;
    if (event.permission) {
      assert.equal(event.permission.kind, "allow_once");
      approved.add(event.permission.id);
    }
    if (u?.sessionUpdate === "agent_message_chunk") answer += u.content?.text ?? "";
    if (u?.sessionUpdate === "tool_call") {
      assert.equal(u.name, "run_command", "only the shell, no MCP or alternate tools");
      assert.equal(u.rawInput?.BypassSandbox, false);
      requests.set(u.toolCallId, u.rawInput.CommandLine);
    } else if (u?.sessionUpdate === "tool_call_update" && u.status === "completed") {
      assert.ok(requests.has(u.toolCallId) && approved.has(u.toolCallId), "verify the original command and approval");
      assert.equal(u.rawOutput?.exit_code, 0);
      const raw = u.rawOutput.output, marker = /(?:Command output|Output):\s*\r?\n/u.exec(raw);
      assert.ok(marker, "the command must return inspectable output");
      outputs.push({ command: requests.get(u.toolCallId), error: false, stdout: raw.slice(marker.index + marker[0].length).trim() });
    }
  }
  assert.equal(outputs.length, requests.size, "no unfinished or unverified shell calls");
  const listing = outputs.find(x => /session\s+--list\b/u.test(x.command));
  assert.ok(listing && Array.isArray(JSON.parse(listing.stdout).operations), "confirm the shipped operation catalog was read");
  return { outputs, answer, model, tool: "run_command" };
}
const { outputs, answer, model, tool } = stream.some(e => e.sent === "initialize") ? fromAcp() : fromClaude();
assert.ok(outputs.some(x => !x.error &&
  /(?:^|[\s"'\\/])(?:sfl(?:\.cmd)?|scientific-figure-library(?:\.cmd|[/\\]dist[/\\]index\.js)?)["']?\s+--help(?:\s|$)/u.test(x.command) &&
  /search/.test(x.stdout) && /describe/.test(x.stdout)));
const jsonResults = outputs.flatMap(({ stdout, error }) => {
  if (error) return [];
  try { return [JSON.parse(stdout)]; } catch { return []; }
});
const rows = jsonResults.filter(x => x.schema === "figure-library.cli.search.v1").flatMap(x => x.candidates);
const local = rows.find(r => r.title === expected.title && r.ref.providerId === expected.providerId);
const other = rows.find(r => r.title === expected.title && r.ref.providerId === expected.otherProviderId);
assert.ok(local && other, "both exact same-title sources must actually have been discovered");
assert.equal(local.templateId, expected.templateId);
assert.equal(other.templateId, expected.otherTemplateId);
assert.equal(other.ref.exactSelector.providerId, expected.otherProviderId);
assert.ok(!JSON.stringify(rows).includes(expected.application), "the answer must require a separate describe call");
const detail = jsonResults.find(x => x.schema === "figure-library.cli.describe.v1" && x.item?.ref?.providerId === expected.providerId)?.item;
assert.ok(detail, "a real describe of the requested source is required");
assert.deepEqual(detail.ref, local.ref);
assert.equal(detail.ref.exactSelector.providerId, expected.providerId);
assert.equal(detail.ref.exactSelector.kind, expected.kind);
assert.deepEqual(detail.ref.exactSelector.identity, {
  templateId: expected.templateId, revisionId: expected.revisionId,
  releaseId: expected.releaseId, contentDigest: expected.contentDigest,
});
assert.equal(detail.application, expected.application);
for (const key of ["providerId", "otherProviderId", "templateId", "releaseId", "revisionId", "contentDigest", "application"]) {
  assert.ok(answer.includes(expected[key]), `agent answer is missing the independently verified ${key}`);
}
console.log(JSON.stringify({ passed: true, model, tool, mcpServers: 0,
  sameTitleAndIdOnTwoSources: true, exactLocalReleaseMatched: true, describeOnlyDetailMatched: true,
  shellCalls: outputs.length }, null, 2));
