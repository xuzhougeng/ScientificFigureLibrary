import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { mountOperations } from "../../src/mcp-adapter.ts";
import { OperationRegistry } from "../../src/service/operations.ts";

/** Exercise a command group through the same adapter and protocol as the production server. */
export async function startOperationClient(define: (operations: OperationRegistry) => unknown) {
  const registry = new OperationRegistry();
  await define(registry);
  const server = new McpServer({ name: "operation-test-server", version: "1" });
  mountOperations(server, registry);
  const client = new Client({ name: "operation-test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}
