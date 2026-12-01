import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type ToolOutcome =
  | "ok"
  | "needs_user_input"
  | "needs_user_confirmation"
  | "applied"
  | "replayed"
  | "blocked"
  | "not_found"
  | "conflict"
  | "failed";

export type ToolNextAction =
  | "none"
  | "ask_user"
  | "review_plan"
  | "apply_confirmed_plan"
  | "create_new_plan"
  | "inspect_review"
  | "preview_selected_candidate"
  | "stop_other_writers"
  | "rebind_library"
  | "rebind_workspace";

export interface ToolOutcomeEnvelope {
  schema: "figure-library.tool-outcome.v1";
  outcome: ToolOutcome;
  terminal: true;
  retrySameCall: false;
  code: string;
  summary: string;
  nextAction: ToolNextAction;
  missingConfirmations?: string[];
}

export function outcome(
  result: ToolOutcomeEnvelope["outcome"],
  code: string,
  summary: string,
  nextAction: ToolOutcomeEnvelope["nextAction"] = "none",
  missingConfirmations?: string[],
): ToolOutcomeEnvelope {
  return {
    schema: "figure-library.tool-outcome.v1",
    outcome: result,
    terminal: true,
    retrySameCall: false,
    code,
    summary,
    nextAction,
    ...(missingConfirmations?.length ? { missingConfirmations } : {}),
  };
}

// These v1 text layouts have existing text-only hosts. Structured fields are identical.
type TextLayout = "standard" | "structured_confirmations" | "lifecycle";

export function outcomeText(envelope: ToolOutcomeEnvelope, lines: string[] = [], layout: TextLayout = "standard") {
  const { outcome, code, summary, nextAction, missingConfirmations: missing } = envelope;
  const next = `NEXT_ACTION: ${nextAction}`;
  return [
    `OUTCOME: ${outcome}`, "TERMINAL: true", "RETRY_SAME_CALL: false", `CODE: ${code}`,
    ...(layout === "lifecycle" ? [
      `SUMMARY: ${summary}`,
      ...(missing?.length ? [`MISSING_CONFIRMATIONS: ${missing.join(", ")}`] : []),
      next,
    ] : [
      next,
      ...(layout === "standard" && missing?.length ? [`MISSING_CONFIRMATIONS: ${missing.join(",")}`] : []),
      summary,
    ]),
    ...lines,
  ].join("\n");
}

function terminalRenderer(layout: TextLayout) {
  return (envelope: ToolOutcomeEnvelope, details: Record<string, unknown> = {}, lines: string[] = [], meta?: Record<string, unknown>): CallToolResult => ({
    content: [{ type: "text", text: outcomeText(envelope, lines, layout) }],
    structuredContent: { envelope, ...details },
    ...(meta ? { _meta: meta } : {}),
  });
}

export const terminal = terminalRenderer("standard");
export const structuredConfirmationTerminal = terminalRenderer("structured_confirmations");
export const lifecycleTerminal = terminalRenderer("lifecycle");
