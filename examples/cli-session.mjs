// Read-only example: no MCP registration, automatic selection, confirmation or changes to figure records.
// Run with Node 22+ from source (after build) or from an installed npm package.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const child = spawn(process.execPath, [entry, "session"], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
const finished = once(child, "close");
const replies = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
let sequence = 0;
async function call(op, args = {}) {
  const id = ++sequence;
  child.stdin.write(JSON.stringify({ id, op, args }) + "\n");
  const line = await replies.next();
  if (line.done) throw new Error("CLI closed without a reply");
  const reply = JSON.parse(line.value);
  if (reply.id !== id || !reply.ok) throw new Error(reply.error?.message ?? "Unexpected CLI reply");
  return reply.result;
}

try {
  const { operations } = await call("help");
  const result = await call("search", { query: process.argv[2] ?? "volcano", limit: 3 });
  const { envelope, candidates = [] } = result.structuredContent;
  if (result.isError || envelope?.outcome !== "ok") throw new Error(envelope?.summary ?? "Search did not complete");
  console.log(JSON.stringify({ operations: operations.map(x => x.op), candidates: candidates.map(c => ({
    title: c.title, sourceLabel: c.sourceLabel, ref: { providerId: c.providerId, exactSelector: c.exactSelector },
  })) }, null, 2));
  // A real host can keep this same process open, present the choices, and wait
  // for the user's selection. Do not send confirm/apply on its behalf here.
} finally {
  child.stdin.end();
  const [status] = await finished;
  if (status !== 0) process.exitCode = 1;
}
