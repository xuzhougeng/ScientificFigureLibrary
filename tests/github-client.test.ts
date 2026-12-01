import assert from "node:assert/strict";
import test from "node:test";
import { GhInvocationError, optionalGhJson, readAuthAccount, readVerifiedBlob, type GhRunner } from "../src/github-client.ts";
import { gitBlobSha1 } from "../src/git-blob.ts";

test("both publication channels distinguish an absent resource from a failed request", async () => {
  const fail = (stderr: string): GhRunner => ({ async run() { return { exitCode: 1, stdout: "", stderr }; } });
  assert.equal(await optionalGhJson(fail("HTTP 404"), "repos/org/repo"), undefined);
  await assert.rejects(optionalGhJson(fail("HTTP 403"), "repos/org/repo"),
    (error: unknown) => error instanceof GhInvocationError && error.kind === "insufficient_scope");
});

test("account verification reads the active identity and returns only the login and storage verdict", async () => {
  const calls: string[][] = [];
  const runner: GhRunner = { async run(args) {
    calls.push([...args]);
    const stdout = args[0] === "auth"
      ? JSON.stringify({ hosts: { "github.com": [{ active: true, state: "success", login: "Example", tokenSource: "keyring" }] } })
      : "example\n";
    return { exitCode: 0, stderr: "", stdout };
  } };
  assert.deepEqual(await readAuthAccount(runner), { login: "example", secureStorageVerified: true });
  assert.deepEqual(calls, [
    ["auth", "status", "--active", "--hostname", "github.com", "--json", "hosts"],
    ["api", "user", "--jq", ".login", "--hostname", "github.com"],
  ]);
});

test("Git blobs are verified by Git object identity, with optional independent size checking", async () => {
  const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
  assert.equal(gitBlobSha1(new Uint8Array()), emptyBlob);
  const runner: GhRunner = { async run() { return { exitCode: 0, stderr: "", stdout: '{"encoding":"base64","content":""}' }; } };
  assert.deepEqual(await readVerifiedBlob(runner, "org/repo", "catalog", emptyBlob), new Uint8Array());
  await assert.rejects(readVerifiedBlob(runner, "org/repo", "catalog", emptyBlob, 1), /blob identity mismatch/u);
  await assert.rejects(readVerifiedBlob(runner, "org/repo", "catalog", "0".repeat(40)), /blob identity mismatch/u);
});
