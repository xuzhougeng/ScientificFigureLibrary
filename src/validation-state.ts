/** Immutable validation evidence has three independent axes. Host input
 * uses asset IDs, but stored revisions and search results use logical paths. */
export const VALIDATION_STATE_SCHEMA = "figure-library.validation-state.v1" as const;
export const PLOT_EXECUTION_STATUSES = ["not_run", "passed", "failed"] as const;
export const PLOT_EXECUTION_SCOPES = ["synthetic_data", "example_data", "real_data", "unknown"] as const;
export const UPSTREAM_WORKFLOW_STATUSES = ["unknown", "not_run", "partial", "passed", "failed", "not_applicable"] as const;
export const SCIENTIFIC_VALIDATION_STATUSES = ["not_assessed", "limited", "validated", "rejected", "not_applicable"] as const;
export const SCIENTIFIC_DECISION_SOURCES = ["user", "external_review"] as const;

export type PlotExecutionStatus = typeof PLOT_EXECUTION_STATUSES[number];
export interface ValidationStateV1 {
  schema: typeof VALIDATION_STATE_SCHEMA;
  plotExecution: {
    status: PlotExecutionStatus;
    scope: typeof PLOT_EXECUTION_SCOPES[number];
    evidenceAssetPaths?: string[];
  };
  upstreamWorkflow: {
    status: typeof UPSTREAM_WORKFLOW_STATUSES[number];
    scope?: string;
    evidenceAssetPaths?: string[];
  };
  scientificValidation: {
    status: typeof SCIENTIFIC_VALIDATION_STATUSES[number];
    decisionSource?: typeof SCIENTIFIC_DECISION_SOURCES[number];
    assessmentAssetPath?: string;
  };
}

export function isPlotExecutionStatus(value: unknown): value is PlotExecutionStatus {
  return PLOT_EXECUTION_STATUSES.some(status => status === value);
}

/** A legacy plot status says nothing about data scope, the upstream workflow
 * or scientific assessment. Never infer any of those from a successful plot. */
export function legacyValidationState(status: PlotExecutionStatus | "unknown" | undefined): ValidationStateV1 {
  return {
    schema: VALIDATION_STATE_SCHEMA,
    plotExecution: { status: isPlotExecutionStatus(status) ? status : "not_run", scope: "unknown" },
    upstreamWorkflow: { status: "unknown" },
    scientificValidation: { status: "not_assessed" },
  };
}
