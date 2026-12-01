import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { LibraryService } from "../library-service.ts";

/**
 * Explicit session commands, not a tunnel to arbitrary operations. In particular the
 * publish pair targets the local Working Revision lifecycle, never a hosted repository.
 */
const commands: ReadonlyMap<string, string> = new Map([
  ["search", "figure_library_search"],
  ["page", "figure_library_search_page"],
  ["catalog", "figure_library_list_catalog"],
  ["describe", "figure_library_describe"],
  ["images", "figure_library_get_candidate_images"],
  ["preview", "figure_library_preview_exact_headless"],
  ["confirm", "figure_library_confirm_selection_headless"],
  ["materialize-plan", "figure_library_plan_materialize"],
  ["materialize-apply", "figure_library_apply_materialize"],
  ["plot-task", "figure_library_create_plot_task_headless"],
  ["skill", "figure_library_get_skill"],
  ["sources", "figure_library_list_provider_sources"],
  ["status", "figure_library_source_status"],
  ["review", "figure_library_review_open"],
  ["working-preview", "figure_library_preview_working_revision"],
  ["history", "figure_library_template_history"],
  ["import-plan", "figure_library_plan_working_revision"],
  ["import-apply", "figure_library_apply_working_revision"],
  ["publish-plan", "figure_library_plan_publish_working_revision"],
  ["publish-apply", "figure_library_apply_publish_working_revision"],
]);

export class CliCoreOperationError extends Error {
  readonly code = "unknown_operation";
  constructor() {
    super("Unknown session operation. Use help to list supported operations.");
    this.name = "CliCoreOperationError";
  }
}

export function createCliCore(service: Pick<LibraryService, "operations" | "execute">) {
  function operation(op: string) {
    const name = commands.get(op);
    if (!name) throw new CliCoreOperationError();
    const definition = service.operations.operations.get(name);
    if (!definition) throw new Error(`Session operation is unavailable: ${op}`);
    return definition;
  }

  return {
    help(op?: string) {
      if (op === undefined) {
        return { operations: Array.from(commands.keys(), op => ({ op, title: operation(op).title ?? op })) };
      }
      const { title, description, inputSchema } = operation(op);
      const schema = inputSchema instanceof z.ZodType ? inputSchema : z.object(inputSchema);
      return { op, title: title ?? op, description: description ?? "", inputSchema: z.toJSONSchema(schema, { target: "draft-7", io: "input" }) };
    },
    async call(op: string, args: Record<string, unknown>): Promise<CallToolResult> {
      // Do not call definition.execute directly. The service owns validation,
      // request lifetime, result sets, preview receipts, pending plans and replay.
      return service.execute(operation(op).name, args);
    },
  };
}
