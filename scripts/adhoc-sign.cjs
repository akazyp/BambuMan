// 无开发者证书时为本机验收补临时签名。重签后 macOS 可能重新询问本地网络权限。
// 有证书时 electron-builder 随后会用正式签名覆盖。
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async ({ appOutDir, packager, electronPlatformName }) => {
  if (electronPlatformName !== 'darwin') return;
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '-s', '-', app], { stdio: 'inherit' });
};
