// Check the exact indexed blobs instead of scanning an unrelated user's working data or ignored files.
import { execFileSync } from 'node:child_process';
import { TextDecoder } from 'node:util';
import { posix } from 'node:path';
const whitelist = [
  /^(?:LICENSE|README\.md|CHANGELOG\.md|CONTRIBUTING\.md|CODE_OF_CONDUCT\.md|SECURITY\.md|THIRD_PARTY_NOTICES\.md|\.editorconfig|\.gitignore|\.gitattributes|\.nvmrc|\.prettierignore|\.prettierrc\.json|eslint\.config\.mjs|vite\.config\.ts|(?:mobile|index)\.html|package(?:-lock)?\.json|tsconfig\.json|release-manifest\.json)$/,
  /^\.github\/(?:dependabot\.yml|ISSUE_TEMPLATE\/[a-z_-]+\.yml|pull_request_template\.md|workflows\/[a-z-]+\.yml)$/,
  /^docs\/(?:[a-z0-9-]+\.md|screenshots\/[a-z0-9-]+\.png)$/,
  /^build\/(?:icon\.(?:cjs|png|icns)|entitlements\.mac\.plist)$/,
  /^licenses\/(?:npm|OpenFilamentDatabase|SpoolmanDB)\.txt$/,
  /^native\/[A-Za-z0-9_-]+\.swift$/,
  /^qa\/(?:background|desktop|feeds|format|graphics|helpers|interface|learning|live|manual|onboarding|palette|phone|quick|records|return-location|settings|storage|table|window)\.cjs$/,
  /^(?:electron|src|tests|scripts)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:ts|tsx|cjs|mjs|css)$/,
  /^src\/(?:shared\/(?:openFilaments|bambuOfficialData)\.json|desktop\/assets\/icon\.png)$/,
];
const blocked = [
  ['private path', /\/(?:Users|Volumes)\/[\p{L}\d_.-]+\/|[A-Z]:\\Users\\[^\\]+\\/iu],
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  [
    'access token',
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[a-zA-Z0-9_]{40,}|[AS]KIA[A-Z0-9]{16}|sk-(?:proj-)?[A-Za-z0-9_-]{32,})\b/,
  ],
  ['session link', /(?:[?&#]token=|Bearer\s+)[a-f\d]{32,}/i],
  ['device identifier', /["']?(?:serial|protectedAccessCode)["']?\s*[:=]\s*["'][A-Za-z\d+/=]{13,}["']/i],
  ['credential in URL', /\bhttps?:\/\/[^\s/@]+:[^\s/@]+@/i],
  ['local catalog reference', /\b(?:filamentIncrement|brandCatalogData)\.json\b/],
];
const failures = [];
const names = new Set();
const paths = new Set();
const documents = new Map();
const git = (...args) => execFileSync('git', args, { maxBuffer: 8 * 1024 * 1024 });
const decoder = new TextDecoder('utf8', { fatal: true });
const files = git('ls-files', '--stage', '-z').toString().split('\0').filter(Boolean);
if (!files.length) throw new Error('No Git index. Stage the public files first.');
for (const record of files) {
  const line = record.match(/^100(?:644|755) ([0-9a-f]{40,64}) 0\t([^\t\r\n]+)$/);
  if (!line) {
    failures.push('Unsupported file type, conflict or path');
    continue;
  }
  const [, oid, file] = line;
  const name = file.toLowerCase();
  if (
    names.has(name) ||
    !whitelist.some((re) => re.test(file)) ||
    file.includes('import-filament-increment') ||
    file.includes('..')
  ) {
    failures.push('Unexpected path or duplicate name: ' + JSON.stringify(file));
    continue;
  }
  names.add(name);
  paths.add(file);
  if (Number(git('cat-file', '-s', oid)) > 2_000_000) {
    failures.push('Oversized file: ' + file);
    continue;
  }
  const data = git('cat-file', 'blob', oid);
  if (file.endsWith('.png')) {
    if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || data.includes('eXIf'))
      failures.push('Invalid or unsanitized PNG: ' + file);
    continue;
  }
  if (file.endsWith('.icns')) {
    if (data.subarray(0, 4).toString() !== 'icns') failures.push('Invalid icon: ' + file);
    continue;
  }
  const text = decoder.decode(data);
  if (file.endsWith('.md')) documents.set(file, text);
  if (text.includes('\0')) failures.push('Binary material in ' + file);
  for (const [description, pattern] of blocked)
    if ((file !== '.gitignore' || description !== 'local catalog reference') && pattern.test(text))
      failures.push(description + ' in ' + file);
}
for (const [file, content] of documents) {
  for (const link of content.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"/g)) {
    const url = link[1] || link[2];
    if (/^(?:https:\/\/|mailto:|#)/i.test(url)) continue;
    const relative = url.split(/[?#]/)[0];
    if (!relative || relative.startsWith('/') || !paths.has(posix.join(posix.dirname(file), relative)))
      failures.push('Missing or non-portable link in ' + file + ': ' + url);
  }
}
for (const file of [
  'package.json',
  'package-lock.json',
  'license',
  'readme.md',
  'changelog.md',
  'third_party_notices.md',
  'security.md',
  'contributing.md',
  'code_of_conduct.md',
  '.github/workflows/verify.yml',
  '.github/workflows/release.yml',
  '.github/workflows/integrate.yml',
  '.github/workflows/review-signal.yml',
  'src/shared/openfilaments.json',
  'src/shared/bambuofficialdata.json',
]) {
  if (!names.has(file)) failures.push('Missing required file: ' + file);
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else console.log('Public source file checks passed: ' + files.length);
