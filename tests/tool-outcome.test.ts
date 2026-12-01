import assert from "node:assert/strict";
import test from "node:test";
import { lifecycleTerminal, outcome, structuredConfirmationTerminal, terminal } from "../src/tool-outcome.ts";

test("v1 text layouts preserve field order, punctuation and separate machine-readable confirmations", () => {
  const envelope = outcome("needs_user_input", "fixture", "some summary", "ask_user", ["a", "b"]);
  const prefix = "OUTCOME: needs_user_input\nTERMINAL: true\nRETRY_SAME_CALL: false\nCODE: fixture\n";
  const structured = {
    schema: "figure-library.tool-outcome.v1", outcome: "needs_user_input", terminal: true,
    retrySameCall: false, code: "fixture", summary: "some summary", nextAction: "ask_user",
    missingConfirmations: ["a", "b"],
  };
  for (const [render, tail] of [
    [terminal, "NEXT_ACTION: ask_user\nMISSING_CONFIRMATIONS: a,b\nsome summary"],
    [structuredConfirmationTerminal, "NEXT_ACTION: ask_user\nsome summary"],
    [lifecycleTerminal, "SUMMARY: some summary\nMISSING_CONFIRMATIONS: a, b\nNEXT_ACTION: ask_user"],
  ] as const) {
    const result = render(envelope, { extra: 7 }, ["DETAIL: e"]);
    assert.deepEqual(result, {
      content: [{ type: "text", text: prefix + tail + "\nDETAIL: e" }],
      structuredContent: { envelope: structured, extra: 7 },
    });
  }

  const ok = outcome("ok", "ready", "Ready", undefined, []);
  assert.equal(ok.nextAction, "none");
  assert.ok(!("missingConfirmations" in ok));
  assert.deepEqual(terminal(ok, {}, [], { private: true })._meta, { private: true });
});
