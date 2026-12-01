import path from "node:path";

/** Only for fixture processes. Pass process.env in a test worker, a copy for a
 * child process. A test that needs product settings must opt in after isolation. */
export function isolateTestEnvironment(env, root, library) {
  for (const key of Object.keys(env)) {
    if (/^(SFL_|FIGURE_LIBRARY_|FIGURE_WORKSPACE_|FIGUREYA_|PERSONAL_MODULE_)/iu.test(key)) delete env[key];
  }
  Object.assign(env, {
    HOME: root, USERPROFILE: root,
    APPDATA: path.join(root, "config"), XDG_CONFIG_HOME: path.join(root, "config"),
    LOCALAPPDATA: path.join(root, "data"), XDG_DATA_HOME: path.join(root, "data"),
    XDG_CACHE_HOME: path.join(root, "cache"), SFL_DIAGNOSTICS_DIR: path.join(root, "diagnostics"),
    SFL_MCP_UPDATE_NOTICES: "0", SFL_OPEN_FIGURE_AUTO_REFRESH: "0",
  });
  if (library) {
    env.FIGURE_LIBRARY_DIR = library;
    env.SFL_PREVIEW_CACHE_DIR = path.join(library, "indexes", "preview-cache", "v1");
  }
  return env;
}
