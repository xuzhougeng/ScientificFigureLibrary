import os from "node:os";
import path from "node:path";

export interface UserStatePathOptions {
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  homedir?: string;
}

/** Per-user application paths, never the selected Library or workspace.
 * Read the environment at call time; embedders can supply an explicit host.
 */
export function userStatePaths(options: UserStatePathOptions = {}) {
  const windows = (options.platform ?? process.platform) === "win32";
  const env = options.env ?? process.env;
  const home = options.homedir ?? os.homedir();
  const paths = windows ? path.win32 : path.posix;
  const app = windows ? "ScientificFigureLibrary" : "scientific-figure-library";
  const config = windows
    ? env.APPDATA?.trim() || paths.join(home, "AppData", "Roaming")
    : env.XDG_CONFIG_HOME?.trim() || paths.join(home, ".config");
  const data = windows
    ? env.LOCALAPPDATA?.trim() || paths.join(home, "AppData", "Local")
    : env.XDG_DATA_HOME?.trim() || paths.join(home, ".local", "share");
  return {
    config: (...segments: string[]) => paths.join(config, app, ...segments),
    data: (...segments: string[]) => paths.join(data, app, ...segments),
  };
}
