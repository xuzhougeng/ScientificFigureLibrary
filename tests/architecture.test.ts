import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
// @ts-expect-error The repository CLI is native ESM JavaScript.
import { architectureErrors, dependencies } from "../scripts/architecture.mjs";

function inspect(files: Record<string, string>): string[] {
  return architectureErrors(new Map(Object.entries(files).map(([f, code]) => [f, dependencies(f, code)])));
}

test("product dependency directions hold in the checkout", () => {
  const script = path.resolve(import.meta.dirname, "../scripts/architecture.mjs");
  assert.match(execFileSync(process.execPath, [script], { encoding: "utf8" }), /0 violations\./u);
});

test("erased imports do not initialize modules; re-exports and literal lazy imports do", () => {
  const graph = {
    "src/a.ts": 'export * from "./b.ts"',
    "src/b.ts": 'import { type A } from "./a.ts"; export type { A as X } from "./a.ts"; type T = import("./a.ts").A',
  };
  assert.deepEqual(inspect(graph), []);
  assert.deepEqual(inspect({ ...graph, "src/b.ts": 'const get = () => import("./a.ts")' }),
    ["Runtime cycle: src/a.ts -> src/b.ts -> src/a.ts"]);
});

test("reject transitive browser/Node dependencies and inner imports of outer adapters", () => {
  const errors = inspect({
    "app/main.ts": 'import "../src/shared.js";',
    "src/shared.ts": 'export * from "./io.ts";',
    "src/io.ts": 'import "node:fs";',
    "src/command.ts": 'import "./mcp-adapter.ts"; import "./metadata-cli.ts";',
    "src/metadata-cli.ts": 'import "@modelcontextprotocol/sdk/server/stdio.js";',
    "src/local/http.ts": 'import "../server.ts";',
    "src/registry.ts": 'import "@modelcontextprotocol/sdk/server/mcp.js";',
    "src/foo.ts": 'import "../app/main.ts"; import "../scripts/build.mjs";',
    "scripts/build.mjs": "",
  });
  for (const expected of [
    "app/main.ts -> src/shared.ts -> src/io.ts -> node:fs",
    "src/command.ts -> src/mcp-adapter.ts", "src/local/http.ts -> src/server.ts",
    "src/command.ts -> src/metadata-cli.ts", "src/metadata-cli.ts -> @modelcontextprotocol/sdk/server/stdio.js",
    "src/registry.ts -> @modelcontextprotocol/sdk/server/mcp.js",
    "src/foo.ts -> app/main.ts", "src/foo.ts -> scripts/build.mjs",
  ]) assert.ok(errors.some(message => message.endsWith(expected)), expected);
});

test("sharing a rule cannot make independent sources initialize another store", () => {
  const files = {
    "src/module-catalog.ts": 'import "./search-ranking.ts"; import type { V } from "./versioned-library.ts";',
    "src/search-ranking.ts": 'export * from "./shared.ts";',
    "src/shared.ts": 'import "./catalog.ts";',
    "src/catalog.ts": 'import "node:fs";',
  };
  const errors = inspect(files);
  assert.ok(errors.includes("Independent source loads another store: src/module-catalog.ts -> src/search-ranking.ts -> src/shared.ts -> src/catalog.ts"));
  assert.ok(errors.includes("Pure domain rule reaches server runtime: src/search-ranking.ts -> src/shared.ts -> src/catalog.ts -> node:fs"));
  assert.deepEqual(inspect({ ...files, "src/shared.ts": 'export type { C } from "./catalog.ts";' }), []);
});
