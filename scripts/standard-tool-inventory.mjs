/** Frozen full-profile compatibility contract. Never derive this from the live registry. */
export const STANDARD_TOOL_NAMES = Object.freeze([
  "figure_library_apply_adopt_versioning",
  "figure_library_apply_bind_global",
  "figure_library_apply_bind_workspace",
  "figure_library_apply_bundle_export",
  "figure_library_apply_discard_working_revision",
  "figure_library_apply_full_restore",
  "figure_library_apply_materialize",
  "figure_library_apply_open_figure_module_pr",
  "figure_library_apply_provider_source_change",
  "figure_library_apply_publication_export",
  "figure_library_apply_publication_pr",
  "figure_library_apply_publish",
  "figure_library_apply_publish_working_revision",
  "figure_library_apply_recover_write_lock",
  "figure_library_apply_restore_release",
  "figure_library_apply_review_gate_update",
  "figure_library_apply_template_bundle_import",
  "figure_library_apply_working_revision",
  "figure_library_confirm_selection",
  "figure_library_confirm_selection_headless",
  "figure_library_create_plot_task_headless",
  "figure_library_describe",
  "figure_library_diff_revisions",
  "figure_library_get_skill",
  "figure_library_get_candidate_images",
  "figure_library_export_diagnostics",
  "figure_library_github_auth_instructions",
  "figure_library_github_auth_status",
  "figure_library_list_catalog",
  "figure_library_list_provider_sources",
  "figure_library_network_status",
  "figure_library_network_test",
  "figure_library_update_status",
  "figure_library_open",
  "figure_library_plan_adopt_versioning",
  "figure_library_plan_bind_global",
  "figure_library_plan_bind_workspace",
  "figure_library_plan_bundle_export",
  "figure_library_plan_discard_working_revision",
  "figure_library_plan_full_restore",
  "figure_library_plan_materialize",
  "figure_library_plan_open_figure_module_pr",
  "figure_library_plan_provider_source_change",
  "figure_library_plan_publication_export",
  "figure_library_plan_publication_pr",
  "figure_library_plan_publish",
  "figure_library_plan_publish_working_revision",
  "figure_library_plan_recover_write_lock",
  "figure_library_plan_restore_release",
  "figure_library_plan_review_gate_update",
  "figure_library_plan_template_bundle_import",
  "figure_library_plan_working_revision",
  "figure_library_preview",
  "figure_library_preview_exact",
  "figure_library_preview_exact_headless",
  "figure_library_preview_working_revision",
  "figure_library_record_ui_event",
  "figure_library_review_open",
  "figure_library_search",
  "figure_library_search_page",
  "figure_library_source_status",
  "figure_library_template_history",
].sort());

/** Frozen default (`use`) profile contract for out-of-the-box external Agent sessions. */
export const DEFAULT_USE_TOOL_NAMES = Object.freeze([
  "figure_library_apply_bind_global",
  "figure_library_apply_bind_workspace",
  "figure_library_apply_materialize",
  "figure_library_apply_recover_write_lock",
  "figure_library_confirm_selection",
  "figure_library_confirm_selection_headless",
  "figure_library_create_plot_task_headless",
  "figure_library_describe",
  "figure_library_export_diagnostics",
  "figure_library_get_candidate_images",
  "figure_library_get_skill",
  "figure_library_list_catalog",
  "figure_library_list_provider_sources",
  "figure_library_network_status",
  "figure_library_network_test",
  "figure_library_open",
  "figure_library_plan_bind_global",
  "figure_library_plan_bind_workspace",
  "figure_library_plan_materialize",
  "figure_library_plan_recover_write_lock",
  "figure_library_preview",
  "figure_library_preview_exact",
  "figure_library_preview_exact_headless",
  "figure_library_record_ui_event",
  "figure_library_search",
  "figure_library_search_page",
  "figure_library_source_status",
  "figure_library_update_status",
].sort());

function assertInventory(tools, expected, label) {
  const names = tools.map(tool => tool.name).sort();
  if (names.length !== expected.length || names.some((name, i) => name !== expected[i])) {
    const missing = expected.filter(name => !names.includes(name));
    const unexpected = names.filter(name => !expected.includes(name));
    throw new Error(`${label} tool inventory differs: missing=${JSON.stringify(missing)} unexpected=${JSON.stringify(unexpected)}`);
  }
  return names;
}

/** @param {{ name: string }[]} tools @param {string} label */
export function assertExactToolInventory(tools, label) {
  return assertInventory(tools, STANDARD_TOOL_NAMES, label);
}

/** @param {{ name: string }[]} tools @param {string} label */
export function assertUseToolInventory(tools, label) {
  return assertInventory(tools, DEFAULT_USE_TOOL_NAMES, label);
}
