// 让 macOS 每次都看到同一个开发应用。构建产物放在签名范围外，不随代码改动重签。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const electron = require('electron');
const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const prepareOnly = args[0] === '--prepare';
const name = 'BambuMan 开发版';
const parent = path.join(root, 'dev-app');
const app = path.join(parent, name + '.app');
const binary = path.join(app, 'Contents/MacOS/BambuManDev');
const resources = 'Contents/Resources/app';
const electronVersion = require('electron/package.json').version;
const { NSLocalNetworkUsageDescription } = require('../package.json').build.mac.extendInfo;
const manifest = JSON.stringify({
  name: 'bambuman-development',
  productName: name,
  version: require('../package.json').version,
  electronVersion,
  main: 'main.cjs',
  shellRevision: 1,
  arch: process.arch,
  NSLocalNetworkUsageDescription,
});
function prepare() {
  const finalManifest = path.join(app, resources, 'package.json');
  if (
    fs.existsSync(binary) &&
    fs.existsSync(finalManifest) &&
    fs.readFileSync(finalManifest, 'utf8') === manifest
  )
    return;
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.prepare-'));
  try {
    const target = path.join(stage, name + '.app');
    execFileSync('/usr/bin/ditto', [path.resolve(electron, '../../..'), target]);
    const contents = path.join(target, 'Contents');
    const plist = path.join(contents, 'Info.plist');
    for (const [key, value] of Object.entries({
      CFBundleIdentifier: 'com.bambuman.dev',
      CFBundleName: name,
      CFBundleDisplayName: name,
      CFBundleExecutable: 'BambuManDev',
      NSLocalNetworkUsageDescription,
    })) {
      execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist]);
    }
    fs.renameSync(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS/BambuManDev'));
    fs.copyFileSync(path.join(root, 'build/icon.icns'), path.join(contents, 'Resources/electron.icns'));
    const entry = path.join(target, resources);
    fs.mkdirSync(entry);
    fs.writeFileSync(path.join(entry, 'package.json'), manifest);
    fs.writeFileSync(
      path.join(entry, 'main.cjs'),
      [
        "const path = require('node:path');",
        "const root = path.resolve(process.resourcesPath, '../../../..');",
        "const main = path.join(root, 'dist-electron/main.cjs');",
        "if (require('node:fs').existsSync(main)) require(main);",
        "else { const {app,dialog} = require('electron'); dialog.showErrorBox('找不到开发构建','请把开发版放在项目的 dev-app 目录，并运行 npm run build。'); app.quit(); }",
      ].join('\n'),
    );
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '-s', '-', target]);
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--deep', target]);
    const previous = path.join(stage, 'previous.app');
    if (fs.existsSync(app)) fs.renameSync(app, previous);
    try {
      fs.renameSync(target, app);
    } catch (err) {
      if (fs.existsSync(previous)) fs.renameSync(previous, app);
      throw err;
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (process.platform === 'darwin') prepare();
if (!prepareOnly) {
  const mac = process.platform === 'darwin';
  const child = spawn(mac ? binary : electron, mac ? args : ['.', ...args], { cwd: root, stdio: 'inherit' });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => child.kill(signal));
  child.once('exit', (code) => {
    process.exitCode = code ?? 0;
  });
}
