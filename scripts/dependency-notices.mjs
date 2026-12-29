// Create a deterministic notice file for runtime dependencies, including bundled renderer code.
// electron-builder copies the matching Chromium and Electron distribution notices separately.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const bundled = new Set([
  'react',
  'react-dom',
  'scheduler',
  'loose-envify',
  'js-tokens',
  'lucide-react',
  'three',
  'tailwindcss',
  'electron',
]);
const entries = new Map();
for (const [relative, item] of Object.entries(lock.packages)) {
  if (!relative) continue;
  const name = relative.split('node_modules/').at(-1);
  if (item.dev && !bundled.has(name)) continue;
  const dir = path.resolve(root, relative);
  if (!dir.startsWith(path.join(root, 'node_modules') + path.sep))
    throw new Error('Unexpected dependency path');
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  if (pkg.name !== name || item.version !== pkg.version)
    throw new Error('Please run npm ci first (' + name + ').');
  const key = name + '@' + item.version;
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^(?:license|licence|notice|copying)(?:$|[.-])/i.test(f))
    .sort();
  if (!files.length) throw new Error('Missing license text for ' + key);
  const content = files
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replaceAll('\r\n', '\n').trimEnd())
    .join('\n\n');
  if (!content) throw new Error('Empty license for ' + key);
  entries.set(key, content);
}
const text = [
  'BambuMan · npm dependency notices',
  'Generated from package-lock.json using node scripts/dependency-notices.mjs.',
  '',
  ...Array.from(entries.keys())
    .sort()
    .map((key) => '='.repeat(70) + '\n' + key + '\n\n' + entries.get(key) + '\n'),
].join('\n');
const target = path.join(root, 'licenses/npm.txt');
if (process.argv.includes('--check')) {
  if (fs.readFileSync(target, 'utf8') !== text)
    throw new Error('Run node scripts/dependency-notices.mjs and review the changes.');
} else fs.writeFileSync(target, text);
console.log(entries.size + ' npm license notices verified.');
