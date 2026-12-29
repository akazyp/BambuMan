// 把 build/icon.cjs 渲染成各尺寸 PNG，再用系统自带的 iconutil 生成 icns
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { iconSvg } = require('../build/icon.cjs');

const build = path.resolve(__dirname, '../build');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'icon-'));
app.setPath('userData', path.join(tmp, 'data'));
app.dock?.hide();

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false });
    await win.loadURL('about:blank');
    const png = async (px) => {
      const url = await win.webContents.executeJavaScript(`(async () => {
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(iconSvg(px))});
        await img.decode();
        const c = document.createElement('canvas');
        c.width = c.height = ${px};
        c.getContext('2d').drawImage(img, 0, 0, ${px}, ${px});
        return c.toDataURL('image/png');
      })()`);
      return Buffer.from(url.split(',')[1], 'base64');
    };
    const set = path.join(tmp, 'icon.iconset');
    fs.mkdirSync(set);
    for (const s of [16, 32, 128, 256, 512]) {
      fs.writeFileSync(path.join(set, `icon_${s}x${s}.png`), await png(s));
      fs.writeFileSync(path.join(set, `icon_${s}x${s}@2x.png`), await png(s * 2));
    }
    execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(build, 'icon.icns')]);
    fs.writeFileSync(path.join(build, 'icon.png'), await png(1024));
    const assets = path.resolve(__dirname, '../src/desktop/assets');
    fs.mkdirSync(assets, { recursive: true });
    fs.writeFileSync(path.join(assets, 'icon.png'), await png(256));
    if (process.argv[2]) fs.cpSync(set, process.argv[2], { recursive: true });
    console.log('icon ok');
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  }
  app.exit(process.exitCode ?? 0);
});
