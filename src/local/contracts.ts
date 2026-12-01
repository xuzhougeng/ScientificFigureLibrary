import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** One reference-cache/status request covers a local copy/cache selection. */
export const MAX_REFERENCE_BATCH = 12;

/** Private local-client operations. These are not model-callable confirmation tools. */
export interface LocalOperations {
  preview(input: unknown): Promise<CallToolResult>;
  confirm(input: unknown): Promise<CallToolResult>;
  library(): Promise<CallToolResult>;
  asset(input: unknown): Promise<CallToolResult>;
  gallery(input: unknown): Promise<CallToolResult>;
  galleryPage(input: unknown): Promise<CallToolResult>;
}
