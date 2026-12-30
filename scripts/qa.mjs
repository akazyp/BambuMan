// All scenarios use temporary Electron profiles and generated fixtures. Run one at a time to avoid focus contention.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const packaged = [['desktop'], ['phone'], ['onboarding']];
const core = [...packaged, ['records'], ['palette'], ['table'], ['background'], ['graphics']];
const scenarios = [
  ...core,
  ['storage'],
  ['interface'],
  ['desktop', 'QA_FLEET'],
  ['desktop', 'QA_CATALOG'],
  ['phone', 'MULTI'],
  ['phone', 'RETURN_CASES'],
  ['phone', 'FEED_CASES'],
  ['phone', 'LABEL_CASES'],
  ['phone', 'FORMAT'],
  ['phone', 'QUICK'],
  ['learning'],
  ['settings'],
  ['settings', 'CONTINUOUS'],
  ['live'],
];
const mode = process.argv[2] ?? '--core';
if (!['--core', '--all', '--package'].includes(mode)) throw new Error('Choose --core, --all or --package');
if (process.platform !== 'darwin') throw new Error('Desktop and Vision checks require a macOS session.');
const out = process.env.QA_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-ui-'));
const inherited = { ...process.env };
for (const key of [
  'QA_COPY',
  'TEST_DIR',
  'BASELINE',
  'VITE_DEV_SERVER_URL',
  'ELECTRON_RUN_AS_NODE',
  ...scenarios.map((s) => s[1]).filter(Boolean),
])
  delete inherited[key];
if (mode === '--package' && !inherited.APP_BIN) throw new Error('APP_BIN is required');
const selected = mode === '--all' ? scenarios : mode === '--package' ? packaged : core;
for (const [script, flag] of selected) {
  const name = script + (flag ? '-' + flag : '');
  const dir = path.resolve(out, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  console.log('▶ ' + name);
  execFileSync(process.execPath, ['qa/' + script + '.cjs'], {
    cwd: root,
    env: { ...inherited, BAMBUMAN_QA_LOOPBACK: '1', QA_OUT: dir, ...(flag ? { [flag]: '1' } : {}) },
    stdio: 'inherit',
    timeout: 5 * 60 * 1000,
  });
}
console.log('UI scenarios passed: ' + selected.length);
