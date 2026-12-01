import packageJson from "../package.json" with { type: "json" };

export const VERSION = packageJson.version;

/** Preferred shell spelling; package.json also installs the legacy executable alias. */
export const CLI_NAME = "sfl" satisfies keyof typeof packageJson.bin;
