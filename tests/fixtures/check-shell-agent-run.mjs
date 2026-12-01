// Offline verifier for a real Claude Code stream-json transcript. Not a live
// model test in CI. Keep this script and its oracle OUTSIDE the agent cwd.
// node tests/fixtures/check-shell-agent-run.mjs <fixture root> <transcript>
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const [root, transcript] = process.argv.slice(2);
assert.ok(root && transcript, "supply the isolated fixture root and a stream-json transcript");
const expected = JSON.parse(await fs.readFile(path.join(root, "oracle.json"), "utf8"));
const stream = (await fs.readFile(transcript, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line));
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
assert.ok(outputs.some(x => !x.error &&
  /(?:scientific-figure-library(?:\.cmd)?|scientific-figure-library[/\\]dist[/\\]index\.js["']?)\s+--help/.test(x.command) &&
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
const result = stream.findLast(e => e.type === "result");
assert.equal(result?.is_error, false);
for (const key of ["providerId", "otherProviderId", "templateId", "releaseId", "revisionId", "contentDigest", "application"]) {
  assert.ok(result.result.includes(expected[key]), `agent answer is missing the independently verified ${key}`);
}
console.log(JSON.stringify({ passed: true, model: init.model, tool: "Bash", mcpServers: 0,
  sameTitleAndIdOnTwoSources: true, exactLocalReleaseMatched: true, describeOnlyDetailMatched: true,
  shellCalls: outputs.length }, null, 2));
