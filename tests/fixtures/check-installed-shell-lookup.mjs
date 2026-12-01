// Independent package baseline (NOT an agent test). Load the oracle produced
// by shell-agent-library.mjs and exercise the installed artifact as a process.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { isolateTestEnvironment } from "../../scripts/test-environment.mjs";

const [root, prefix] = process.argv.slice(2);
assert.ok(root && prefix, "usage: node check-installed-shell-lookup.mjs <fixture root> <npm install --prefix directory>");
const expected = JSON.parse(await fs.readFile(path.join(root, "oracle.json"), "utf8"));
const user = path.join(root, "isolated user");
const env = isolateTestEnvironment({ ...process.env }, user, path.join(user, "library"));
const cwd = path.join(root, "neutral agent workspace");
const entry = path.resolve(prefix, "node_modules", "scientific-figure-library", "dist", "index.js");
const call = (args, input) => {
  const result = spawnSync(process.execPath, [entry, ...args], { cwd, env, input, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (result.error) throw result.error;
  return result;
};
const help = call(["--help"]);
assert.equal(help.status, 0);
assert.match(help.stdout, /search <query>/);
assert.match(help.stdout, /describe --ref-file/);
const search = call(["search", expected.title, "--limit", "4", "--json"]);
assert.equal(search.status, 0, search.stderr);
const rows = JSON.parse(search.stdout).candidates.filter(row => row.title === expected.title && row.templateId === expected.templateId);
assert.deepEqual(rows.map(r => r.ref.providerId).sort(), [expected.providerId, expected.otherProviderId].sort());
assert.ok(!search.stdout.includes(expected.application), "the full disambiguating detail must not leak in search");
const local = rows.find(r => r.ref.providerId === expected.providerId).ref;
const describe = ref => call(["describe", "--ref-file", "-", "--json"], JSON.stringify(ref));
const found = describe(local);
assert.equal(found.status, 0, found.stderr);
const { item } = JSON.parse(found.stdout);
assert.deepEqual(item.ref, local);
assert.equal(item.application, expected.application);
assert.equal(item.ref.exactSelector.kind, expected.kind);
assert.deepEqual(item.ref.exactSelector.identity, {
  templateId: expected.templateId, revisionId: expected.revisionId,
  releaseId: expected.releaseId, contentDigest: expected.contentDigest,
});
const mismatched = describe({ ...local, providerId: expected.otherProviderId });
assert.equal(mismatched.status, 2);
assert.equal(JSON.parse(mismatched.stdout).error.code, "invalid_ref");
console.log("Installed CLI baseline passed: two same-title/same-ID sources, exact local release, describe-only detail, mismatched ref rejected.");
