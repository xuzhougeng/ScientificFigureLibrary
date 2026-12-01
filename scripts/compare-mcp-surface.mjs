// Compare two already-built servers. This is a read-only compatibility check,
// not an end-to-end exercise of the listed operations.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { isolateTestEnvironment } from "./test-environment.mjs";

const [, , before, after] = process.argv;
if (!before || !after) throw new Error("Usage: node scripts/compare-mcp-surface.mjs <before/dist/index.js> <after/dist/index.js>");

async function allPages(list, key) {
  const items = [];
  let cursor;
  do {
    const page = await list(cursor ? { cursor } : {});
    items.push(...page[key]);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

async function observe(entry, profile, scratch) {
  const home = await fs.mkdtemp(path.join(scratch, "host-"));
  const client = new Client({ name: "sfl-surface-check", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [path.resolve(entry)], cwd: home, stderr: "inherit",
      env: { ...isolateTestEnvironment({ ...process.env }, home), SFL_TOOL_PROFILE: profile },
    }));
    return {
      identity: client.getServerVersion(), capabilities: client.getServerCapabilities(), instructions: client.getInstructions(),
      tools: await allPages(p => client.listTools(p), "tools"),
      resources: await allPages(p => client.listResources(p), "resources"),
      templates: await allPages(p => client.listResourceTemplates(p), "resourceTemplates"),
    };
  } finally { await client.close(); }
}

const scratch = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "sfl-contract-"));
try {
  for (const profile of ["use", "author", "full"]) {
    const previous = await observe(before, profile, scratch);
    const current = await observe(after, profile, scratch);
    for (const key of Object.keys(previous)) {
      try { assert.deepEqual(current[key], previous[key]); }
      catch (error) { throw new Error(`${profile}: ${key} changed`, { cause: error }); }
    }
    console.log(`${profile}: identical capabilities, instructions, identity, ${current.tools.length} tools, ${current.resources.length} resources, ${current.templates.length} templates`);
  }
} finally { await fs.rm(scratch, { recursive: true, force: true }); }
