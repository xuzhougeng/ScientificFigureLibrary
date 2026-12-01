import { spawn } from "node:child_process";
import os from "node:os";
import { canonicalJson, compareCanonicalStrings } from "./canonical-json.ts";
import { gitBlobSha1 } from "./git-blob.ts";

export const GITHUB_HOST = "github.com" as const;

const MAX_GH_OUTPUT_BYTES = 150 * 1024 * 1024;

const GIT_HASH = /^[a-f0-9]{40}$/u;

export type GhFailureKind =
  | "cli_missing"
  | "not_authenticated"
  | "credential_invalid"
  | "insufficient_scope"
  | "github_unreachable"
  | "not_found"
  | "conflict"
  | "command_failed";

export interface GhCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  errorCode?: string;
}

export interface GhRunner {
  run(
    args: readonly string[],
    options?: { stdin?: string; timeoutMs?: number },
  ): Promise<GhCommandResult>;
}

export class GhInvocationError extends Error {
  readonly kind: GhFailureKind;
  readonly operation: string;

  constructor(kind: GhFailureKind, operation: string) {
    super(`GitHub CLI ${operation} failed (${kind})`);
    this.kind = kind;
    this.operation = operation;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function classifyGhFailure(result: GhCommandResult): GhFailureKind {
  if (result.errorCode === "ENOENT" || result.exitCode === 127) return "cli_missing";
  const safe = `${result.stderr}\n${result.stdout}`.toLocaleLowerCase("en-US");
  if (/not logged|authenticate|authentication required|no oauth token/u.test(safe)) return "not_authenticated";
  if (/bad credentials|http 401|authentication token is invalid/u.test(safe)) return "credential_invalid";
  if (/http 403|resource not accessible|insufficient scope|requires .* scope/u.test(safe)) return "insufficient_scope";
  if (/could not resolve|connection (?:refused|reset)|timed out|network is unreachable|http 5\d\d/u.test(safe)) {
    return "github_unreachable";
  }
  if (/http 404|not found/u.test(safe)) return "not_found";
  if (/http 409|http 422|reference already exists|unprocessable/u.test(safe)) return "conflict";
  return "command_failed";
}

function assertSafeGhArguments(args: readonly string[]) {
  const joined = args.join(" ").toLocaleLowerCase("en-US");
  if (
    joined.includes("auth token") || joined.includes("--show-token") ||
    joined.includes("hosts.yml") || joined.includes("--verbose")
  ) throw new Error("forbidden GitHub CLI credential or verbose operation");
  if (args[0] !== "auth" && args[0] !== "api") {
    throw new Error("only official gh auth status and gh api operations are allowed");
  }
  if (args[0] === "auth" && args[1] !== "status") {
    throw new Error("SFL never starts GitHub authentication or reads tokens");
  }
}

/** Spawn the official CLI without a shell or a git remote dependency. */
export function createGhCliRunner(): GhRunner {
  return {
    async run(args, options = {}) {
      assertSafeGhArguments(args);
      return await new Promise<GhCommandResult>((resolve) => {
        const child = spawn("gh", [...args], {
          shell: false,
          windowsHide: true,
          cwd: os.tmpdir(),
          stdio: ["pipe", "pipe", "pipe"],
          env: process.env,
        });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let total = 0;
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        const finish = (result: GhCommandResult) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve(result);
        };
        child.on("error", (error: NodeJS.ErrnoException) => {
          finish({ exitCode: -1, stdout: "", stderr: "", errorCode: error.code });
        });
        const collect = (target: Buffer[], chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > MAX_GH_OUTPUT_BYTES) {
            child.kill();
            finish({ exitCode: -1, stdout: "", stderr: "", errorCode: "OUTPUT_LIMIT" });
          } else target.push(chunk);
        };
        child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk));
        child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
        child.on("close", (code) => {
          finish({
            exitCode: code ?? -1,
            stdout: Buffer.concat(stdout).toString("utf8"),
            stderr: Buffer.concat(stderr).toString("utf8"),
          });
        });
        timer = setTimeout(() => {
          child.kill();
          finish({ exitCode: -1, stdout: "", stderr: "", errorCode: "TIMEOUT" });
        }, options.timeoutMs ?? 60_000);
        child.stdin.end(options.stdin, "utf8");
      });
    },
  };
}

async function runGh(runner: GhRunner, args: readonly string[], options?: { stdin?: string; timeoutMs?: number }) {
  assertSafeGhArguments(args);
  const result = await runner.run(args, options);
  if (result.exitCode !== 0) throw new GhInvocationError(classifyGhFailure(result), args.slice(0, 3).join(" "));
  return result.stdout;
}

export async function ghJson<T>(
  runner: GhRunner,
  endpoint: string,
  options: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const args = ["api", endpoint, "--hostname", GITHUB_HOST];
  if (options.method && options.method !== "GET") args.push("--method", options.method);
  if (options.body !== undefined) args.push("--input", "-");
  const output = await runGh(runner, args, {
    ...(options.body !== undefined ? { stdin: canonicalJson(options.body) } : {}),
    timeoutMs: options.timeoutMs,
  });
  try {
    return JSON.parse(output) as T;
  } catch {
    throw new GhInvocationError("command_failed", `parse ${endpoint}`);
  }
}

export async function optionalGhJson<T>(runner: GhRunner, endpoint: string): Promise<T | undefined> {
  try {
    return await ghJson<T>(runner, endpoint);
  } catch (error) {
    if (error instanceof GhInvocationError && error.kind === "not_found") return undefined;
    throw error;
  }
}

function secureStorageFromTokenSource(value: unknown) {
  return typeof value === "string" && /(?:keyring|keychain|credential manager|wincred|secret service|libsecret)/iu.test(value);
}

export async function readAuthAccount(runner: GhRunner) {
  const authOutput = await runGh(runner, ["auth", "status", "--active", "--hostname", GITHUB_HOST, "--json", "hosts"]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(authOutput) as unknown;
  } catch {
    throw new GhInvocationError("command_failed", "parse auth status");
  }
  const hostEntries = isRecord(parsed) && isRecord(parsed.hosts) ? parsed.hosts[GITHUB_HOST] : undefined;
  const entries = Array.isArray(hostEntries) ? hostEntries : [];
  const active = entries.find((entry) => isRecord(entry) && entry.active === true);
  if (!isRecord(active)) throw new GhInvocationError("not_authenticated", "auth status");
  if (active.state !== "success") throw new GhInvocationError("credential_invalid", "auth status");
  // Keep the identity check equivalent to the documented `gh api user --jq .login`.
  const loginOutput = await runGh(runner, ["api", "user", "--jq", ".login", "--hostname", GITHUB_HOST]);
  const login = loginOutput.trim();
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u.test(login)) {
    throw new GhInvocationError("credential_invalid", "api user");
  }
  if (typeof active.login === "string" && active.login.toLocaleLowerCase("en-US") !== login.toLocaleLowerCase("en-US")) {
    throw new GhInvocationError("credential_invalid", "account identity mismatch");
  }
  return { login, secureStorageVerified: secureStorageFromTokenSource(active.tokenSource) };
}

export async function getBaseIdentity(runner: GhRunner, repository: string, branch: string) {
  const ref = await ghJson<Record<string, unknown>>(runner, `repos/${repository}/git/ref/heads/${branch}`);
  const object = isRecord(ref.object) ? ref.object : undefined;
  const baseCommit = object && typeof object.sha === "string" ? object.sha : "";
  if (!GIT_HASH.test(baseCommit)) throw new Error("GitHub base ref did not return a commit SHA");
  const commit = await ghJson<Record<string, unknown>>(runner, `repos/${repository}/git/commits/${baseCommit}`);
  const tree = isRecord(commit.tree) ? commit.tree : undefined;
  const baseTree = tree && typeof tree.sha === "string" ? tree.sha : "";
  if (!GIT_HASH.test(baseTree)) throw new Error("GitHub base commit did not return a tree SHA");
  return { baseCommit, baseTree };
}

export function repositoryContentsEndpoint(repository: string, ref: string, filePath: string) {
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  return `repos/${repository}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
}

export async function readVerifiedBlob(runner: GhRunner, repository: string, filePath: string, sha: string, expectedBytes?: number) {
  const blob = await ghJson<Record<string, unknown>>(runner, `repos/${repository}/git/blobs/${sha}`, { timeoutMs: 120_000 });
  if (blob.encoding !== "base64" || typeof blob.content !== "string") throw new Error(`GitHub blob is not base64: ${filePath}`);
  const bytes = new Uint8Array(Buffer.from(blob.content.replace(/\s/gu, ""), "base64"));
  if ((expectedBytes !== undefined && bytes.byteLength !== expectedBytes) || gitBlobSha1(bytes) !== sha) {
    throw new Error(`GitHub blob identity mismatch: ${filePath}`);
  }
  return bytes;
}

export async function repositoryPathExists(runner: GhRunner, repository: string, ref: string, filePath: string) {
  const endpoint = repositoryContentsEndpoint(repository, ref, filePath);
  return (await optionalGhJson(runner, endpoint)) !== undefined;
}

export async function createBlobs(runner: GhRunner, repository: string, files: Map<string, Uint8Array>) {
  const blobs = new Map<string, string>();
  for (const [filePath, bytes] of [...files.entries()].sort(([left], [right]) => compareCanonicalStrings(left, right))) {
    const result = await ghJson<Record<string, unknown>>(runner, `repos/${repository}/git/blobs`, {
      method: "POST",
      body: { content: Buffer.from(bytes).toString("base64"), encoding: "base64" },
      timeoutMs: 120_000,
    });
    if (typeof result.sha !== "string" || !GIT_HASH.test(result.sha) || result.sha !== gitBlobSha1(bytes)) {
      throw new Error(`GitHub returned a mismatched blob identity for ${filePath}`);
    }
    blobs.set(filePath, result.sha);
  }
  return blobs;
}
