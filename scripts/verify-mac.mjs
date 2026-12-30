// Read-only verification of the *mounted* release images. No writes to a real inventory.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { listPackage, extractFile } from '@electron/asar';

if (process.platform !== 'darwin') throw new Error('Requires macOS');
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = path.resolve(process.env.DMG_DIR || path.join(root, 'release'));
const { version, build } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const checksums = [];
function run(bin, ...args) {
  return execFileSync('/usr/bin/' + bin, args, {
    encoding: 'utf8',
    timeout: 180000,
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}
function verifyInstaller(mount, platform) {
  const info = execFileSync('/usr/sbin/diskutil', ['info', '-plist', mount]);
  const volume = execFileSync('/usr/bin/plutil', ['-extract', 'VolumeName', 'raw', '-o', '-', '-'], {
    input: info,
    encoding: 'utf8',
  }).trim();
  assert.equal(
    volume,
    'BambuMan ' + version + '-' + platform,
    'Finder must identify both the version and architecture',
  );
  const link = path.join(mount, 'Applications');
  assert.equal(fs.readlinkSync(link), '/Applications', 'Unexpected installation target');
  const finder = fs.readFileSync(path.join(mount, '.DS_Store'));
  assert.ok(finder.includes('.background.tiff'), 'Missing Finder background reference');
  assert.ok(finder.includes('{720, 536}'), 'Unexpected Finder window size');
  // The pinned dmg-builder writes UTF-16BE filenames and Iloc records in the Finder store.
  for (const [file, item] of [
    ['BambuMan.app', build.dmg.contents[0]],
    ['Applications', build.dmg.contents[1]],
  ]) {
    const record = Buffer.concat([Buffer.from(file, 'utf16le').swap16(), Buffer.from('Ilocblob')]);
    const start = finder.indexOf(record);
    assert.ok(start >= 0, 'Missing icon placement: ' + file);
    const position = start + record.length + 4;
    assert.equal(finder.readUInt32BE(position), item.x);
    assert.equal(finder.readUInt32BE(position + 4), item.y);
  }
  const tiff = run('tiffutil', '-info', path.join(mount, '.background.tiff'));
  assert.match(tiff, /Image Width: 720 Image Length: 536/);
  assert.match(tiff, /Image Width: 1440 Image Length: 1072/);
  console.log('Verified Finder layout, both background resolutions and Applications link.');
}
for (const [platform, arch] of [
  ['arm64', 'arm64'],
  ['x64', 'x86_64'],
]) {
  const file = 'BambuMan-' + version + '-' + platform + '.dmg';
  const dmg = path.join(dir, file);
  assert.ok(fs.statSync(dmg).size > 1e6, 'Invalid image');
  console.log('Verifying ' + file);
  run('hdiutil', 'verify', '-quiet', dmg);
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-mount-'));
  let mounted = false;
  try {
    run('hdiutil', 'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg);
    mounted = true;
    verifyInstaller(mount, platform);
    const app = path.join(mount, 'BambuMan.app');
    const binary = path.join(app, 'Contents/MacOS/BambuMan');
    const resources = path.join(app, 'Contents/Resources');
    const unpacked = path.join(resources, 'app.asar.unpacked');
    const plist = path.join(app, 'Contents/Info.plist');
    run('codesign', '--verify', '--deep', '--strict', '--all-architectures', app);
    assert.equal(run('lipo', '-archs', binary), arch);
    const get = (key) => run('plutil', '-extract', key, 'raw', '-o', '-', plist);
    assert.equal(get('CFBundleShortVersionString'), version);
    assert.equal(get('LSMinimumSystemVersion'), build.mac.minimumSystemVersion);
    assert.equal(get('CFBundleIdentifier'), build.appId);
    assert.equal(get('NSLocalNetworkUsageDescription'), build.mac.extendInfo.NSLocalNetworkUsageDescription);
    const ocr = path.join(unpacked, 'dist-electron/bambu-ocr');
    assert.deepEqual(run('lipo', '-archs', ocr).split(/\s+/).sort(), ['arm64', 'x86_64']);
    run('codesign', '--verify', '--strict', '--all-architectures', ocr);
    for (const name of [
      'THIRD_PARTY_NOTICES.md',
      'LICENSE',
      'licenses/npm.txt',
      'licenses/SpoolmanDB.txt',
      'licenses/OpenFilamentDatabase.txt',
    ]) {
      assert.ok(
        fs.readFileSync(path.join(unpacked, name)).equals(fs.readFileSync(path.join(root, name))),
        name + ' is missing or out of date',
      );
    }
    for (const name of ['LICENSE.electron.txt', 'LICENSES.chromium.html'])
      assert.ok(fs.statSync(path.join(resources, name)).size > 1000);
    const archive = path.join(resources, 'app.asar');
    const contents = listPackage(archive);
    assert.equal(JSON.parse(extractFile(archive, 'package.json').toString()).version, version);
    for (const name of [
      'dist/index.html',
      'dist/mobile.html',
      'dist-electron/main.cjs',
      'dist/entries.json',
      'dist-electron/preload.cjs',
      'dist-electron/model-worker.cjs',
    ])
      assert.ok(contents.includes('/' + name), name);
    for (const item of contents) {
      assert.doesNotMatch(
        item,
        /^\/(?:private|backup|qa|tests|scripts|research|\.git)\b|(?:filamentIncrement|brandCatalogData|user-data|bambuman-db|\.env|\.pem$|\.sqlite)/i,
      );
      assert.doesNotMatch(
        item,
        /\/node_modules\/(?:electron-builder|app-builder-lib|electron-winstaller|inflight|boolean|rimraf|glob)(?:\/|$)/,
      );
      if (item.startsWith('/node_modules/')) continue;
      assert.doesNotMatch(item, /\.map$/);
      if (!/\.(?:js|cjs|html|json|css)$/.test(item)) continue;
      const text = extractFile(archive, item.slice(1)).toString();
      assert.doesNotMatch(
        text,
        /\/(?:Volumes|Users)\/[\p{L}\d_-]+\/|BEGIN [A-Z ]*PRIVATE KEY|(?:filamentIncrement|brandCatalogData)\.json/u,
        'Unexpected content in ' + item,
      );
    }
    if (
      process.argv.includes('--exercise') &&
      (process.arch === platform || process.argv.includes('--rosetta'))
    ) {
      execFileSync(process.execPath, ['scripts/qa.mjs', '--package'], {
        cwd: root,
        env: {
          ...process.env,
          APP_BIN: binary,
          ...(process.env.QA_OUT ? { QA_OUT: path.join(process.env.QA_OUT, platform) } : {}),
        },
        stdio: 'inherit',
        timeout: 700000,
      });
    }
    console.log('Verified ' + arch + ' application, notices, minimum OS and universal OCR.');
  } finally {
    if (mounted) run('hdiutil', 'detach', '-quiet', mount);
    if (fs.existsSync(mount)) fs.rmdirSync(mount);
  }
  const hash = createHash('sha256');
  for await (const part of fs.createReadStream(dmg)) hash.update(part);
  checksums.push(hash.digest('hex') + '  ' + file);
}
fs.writeFileSync(path.join(dir, 'SHA256SUMS'), checksums.join('\n') + '\n');
console.log(checksums.join('\n'));
