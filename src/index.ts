import process from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.ts";
import { CLI_NAME, VERSION } from "./version.ts";
import { launchLocalClient } from "./local/launch.ts";
import { runMetadataCli, writeCliError } from "./metadata-cli.ts";
import { runSessionCli } from "./session-cli.ts";

const args = process.argv.slice(2);
const [command, ...rest] = args;
const local = args.includes("--local") && args.every(arg => ["--local", "--stdio", "--quiet", "--no-open", "--help", "-h", "--version"].includes(arg));

if (command === "search" || command === "catalog" || command === "describe") {
  await runMetadataCli(command, rest);
} else if (command === "session") {
  try { await runSessionCli(rest); }
  catch { console.error("SFL session ended unexpectedly. No session handles can be reused."); process.exitCode = 1; }
} else if (command === "--help" || command === "-h" || (local && (args.includes("--help") || args.includes("-h")))) {
  console.log(`Scientific Figure Library ${VERSION}

Usage:
  ${CLI_NAME}                          Start the MCP server over stdio
  ${CLI_NAME} catalog [--family-group <id>] [--domain <id>] [--limit N] [--json]
  ${CLI_NAME} search <query> [--limit N] [--json]
  ${CLI_NAME} describe --ref-file <path|-> [--include-code] [--json]
  ${CLI_NAME} session                  Use core library operations over JSON Lines
  ${CLI_NAME} --local [--no-open]      Start the local library client
  ${CLI_NAME} --local --stdio          Start the local client with MCP

catalog, search and describe return metadata (and optional read-only code) as JSON without an MCP host.
Use ${CLI_NAME} <command> --help for inputs. With no arguments stdout is reserved for MCP.`);
} else if (command === "--version" || (local && args.includes("--version"))) {
  console.log(VERSION);
} else if (local || !args.length || (command === "--stdio" && !rest.length)) {
  try {
    if (local) await launchLocalClient(args);
    else {
      const server = await createServer();
      await server.connect(new StdioServerTransport());
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
} else {
  writeCliError("invalid_arguments", `Unknown command or option. Run ${CLI_NAME} --help.`, 2);
}
