#!/usr/bin/env node
// Each Node test worker gets its own user/config roots. Windows APPDATA matters
// independently of XDG_CONFIG_HOME; otherwise tests can read real proxy/overlay state.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const parent = await fs.realpath(os.tmpdir());
const root = await fs.mkdtemp(path.join(parent, 'sfl-test-user-state-'));
const preload = `
import fs from 'node:fs'; import path from 'node:path';
import { isolateTestEnvironment } from ${JSON.stringify(new URL("./test-environment.mjs", import.meta.url).href)};
const home = path.join(${JSON.stringify(root)}, 'worker-' + process.pid);
fs.mkdirSync(home, { recursive: true });
isolateTestEnvironment(process.env, home);
`;
try {
  const args = process.argv.slice(2);
  const files = args.some(arg => arg.endsWith('.test.ts'))
    ? [] : (await fs.readdir('tests')).filter(f => f.endsWith('.test.ts')).map(f => path.join('tests', f));
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`,
    '--test', ...args, ...files], {
    stdio: 'inherit', windowsHide: true,
  });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject); child.once('exit', code => resolve(code ?? 1));
  });
} finally {
  // Only the exact scratch directory created above is eligible for cleanup.
  if (path.dirname(await fs.realpath(root)) !== parent) throw new Error('test cleanup escaped scratch parent');
  await fs.rm(root, { recursive: true, force: true });
}
