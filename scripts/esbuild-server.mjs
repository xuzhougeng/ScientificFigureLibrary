import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Standalone worker code is embedded into dist/index.js; packages need no
// extra entry point, source files, or installed JavaScript codec dependencies.
const worker = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ["src/transport-image-worker.ts"],
  bundle: true, platform: "node", format: "cjs", target: "node22",
  minify: true, write: false,
});

await esbuild.build({
  absWorkingDir: root,
  define: { __SFL_CODEC_WORKER__: JSON.stringify(worker.outputFiles[0].text) },
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: "dist/index.js",
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __nodeCreateRequire } from "node:module"; const require = __nodeCreateRequire(import.meta.url);',
  },
});
