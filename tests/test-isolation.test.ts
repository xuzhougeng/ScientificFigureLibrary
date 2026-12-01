import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("targeted runner only executes selected files and removes inherited product locations", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sfl-runner-fixture-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "tests");
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "selected.test.ts"), `
    import assert from "node:assert/strict";
    import path from "node:path";
    import test from "node:test";
    test("selected fixture", () => {
      assert.equal(process.env.FIGURE_LIBRARY_DIR, undefined);
      assert.equal(process.env.SFL_PREVIEW_CACHE_DIR, undefined);
      assert.equal(process.env.SFL_WORKSPACE_LOCATOR_PATH, undefined);
      assert.equal(process.env.PERSONAL_MODULE_SOURCE_PACK_DIR, undefined);
      assert.equal(process.env.SFL_DIAGNOSTICS_DIR, path.join(process.env.HOME, "diagnostics"));
      assert.equal(path.basename(process.env.HOME), "worker-" + process.pid);
    });
  `);
  await fs.writeFile(path.join(dir, "unselected.test.ts"), 'throw new Error("unselected fixture ran")');
  const env = { ...process.env, FIGURE_LIBRARY_DIR: "outside", SFL_DIAGNOSTICS_DIR: "outside",
    SFL_PREVIEW_CACHE_DIR: "outside", SFL_WORKSPACE_LOCATOR_PATH: "outside", PERSONAL_MODULE_SOURCE_PACK_DIR: "outside" };
  // The fixture launches its own test runner, not a child worker in this test.
  delete (env as NodeJS.ProcessEnv).NODE_TEST_CONTEXT;
  const { stdout } = await promisify(execFile)(process.execPath,
    [path.resolve(import.meta.dirname, "../scripts/test-isolated.mjs"), "tests/selected.test.ts"],
    { cwd: root, env, windowsHide: true });
  assert.match(stdout, /selected fixture/u);
});
