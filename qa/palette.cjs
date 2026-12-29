'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { isolatedWindow } = require('./window.cjs');
const { buildColoredThreeMf, queueOpenDialog, queueSaveDialog } = require('./helpers.cjs');

isolatedWindow(
  async ({ root, out: folder, p, app, nav, btn, resize, shot }) => {
    await resize(1020, 680);
    const model = path.join(root, '混材测试.3mf'),
      out = path.join(folder, '副本.3mf');
    buildColoredThreeMf(model, { mixed: true });
    await nav('配色');
    const supported = await p.evaluate(() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      const supported = Boolean(probe && !probe.isContextLost());
      probe?.getExtension('WEBGL_lose_context')?.loseContext();
      const get = HTMLCanvasElement.prototype.getContext;
      window.restoreGraphics = () => {
        HTMLCanvasElement.prototype.getContext = get;
      };
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        return /webgl/i.test(type) ? null : get.call(this, type, ...args);
      };
      return supported;
    });
    await queueOpenDialog(app, [model]);
    await btn('打开 .3mf 模型').click();
    await btn('重试三维预览').waitFor();
    await p
      .getByText(/缺 20 g/)
      .first()
      .waitFor();
    await p.getByText('PETG →').waitFor();
    assert.ok(await btn('导出 .3mf').isEnabled());
    const checkFlatImage = async () => {
      const image = p.getByLabel('模型配色二维预览');
      await image.waitFor();
      await p.waitForFunction(() => {
        const el = document.querySelector('canvas[aria-label="模型配色二维预览"]');
        if (!el) return false;
        const ctx = el.getContext('2d');
        const pixels = ctx.getImageData(0, 0, el.width, el.height).data;
        let painted = 0;
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i] && ++painted > 1000) return true;
        return false;
      });
    };
    await checkFlatImage();
    await shot('01-fallback');
    await p.evaluate(() => window.restoreGraphics());
    await btn('重试三维预览').click();
    if (supported) {
      const webgl = p.locator('main canvas:not([aria-label])').first();
      await webgl.waitFor();
      await shot('02-retry');
      await webgl.evaluate((el) => el.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
    } else {
      await btn('重试三维预览').waitFor();
      await shot('02-retry-flat');
      console.log('WebGL2 unavailable on this host. Checking a second rendered 2D preview after retry.');
    }
    await btn('重试三维预览').waitFor();
    await checkFlatImage();
    await btn('移除这个颜色').first().click();
    await p.getByLabel('颜色色值').fill('#331122');
    await btn('加颜色').click();
    await p.getByText('仅供参考，不写入模型').waitFor();
    await btn('导出 .3mf').click();
    const dialog = p.getByRole('dialog');
    await dialog.getByText('保留原色', { exact: true }).waitFor();
    await shot('03-confirm');
    await queueSaveDialog(app, out);
    await btn('仅改颜色并另存').click();
    await p.getByText(/副本颜色已核对/).waitFor();
    const project = (f) =>
      JSON.parse(
        execFileSync('/usr/bin/unzip', ['-p', f, 'Metadata/project_settings.config'], { encoding: 'utf8' }),
      );
    const old = project(model),
      next = project(out);
    assert.deepEqual(next.filament_colour, ['#00AE42', '#00FF00', '#FF0000']);
    assert.deepEqual({ ...next, filament_colour: old.filament_colour }, old);
    await nav('库存');
    assert.ok(fs.statSync(out).size > 0);
    console.log(
      'PALETTE PASS: mixed, shortage, retry, immutable slots, colors only.',
      supported ? 'WebGL2 restored and lost.' : '2D only.',
    );
  },
  (db) => {
    for (const [material, colorName, colorHex] of [
      ['PLA', '测试红', '#FF0000'],
      ['PETG', '测试绿', '#00FF00'],
    ]) {
      const spec = db.addSpec({
        brandId: 'esun',
        series: material,
        material,
        colorName,
        colorHex,
        netWeightG: 1000,
      }).spec;
      db.addSpool({ specId: spec.id, remainingG: 100, status: 'opened' });
    }
  },
).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
