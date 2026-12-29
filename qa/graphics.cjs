'use strict';
const assert = require('node:assert/strict');
const { isolatedWindow } = require('./window.cjs');

isolatedWindow(async ({ p, btn, state, resize, shot }) => {
  await resize(1020, 680);
  const supported = await p.evaluate(() => {
    const probe = document.createElement('canvas').getContext('webgl2');
    const ok = Boolean(probe && !probe.isContextLost());
    probe?.getExtension('WEBGL_lose_context')?.loseContext();
    const get = HTMLCanvasElement.prototype.getContext;
    window.restoreGraphics = () => {
      HTMLCanvasElement.prototype.getContext = get;
    };
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return /webgl/i.test(type) ? null : get.call(this, type, ...args);
    };
    return ok;
  });
  await btn('先看示例').click();
  await btn('清掉示例').waitFor();
  await p.locator('.toasts > div').first().waitFor({ state: 'hidden' });
  const initial = (await state()).spools;
  assert.ok(initial.length > 1);
  const flat = p.locator('[data-inventory-preview=flat]');
  const retry = btn('重试三维显示');
  const current = p.locator('#stock-current');
  const preview = p.getByRole('region', { name: '耗材料卷展示区' });
  const picker = p.getByLabel('目标颜色', { exact: true });
  const size = await picker.boundingBox();
  assert.ok(size && size.width >= 24 && size.height >= 24, '取色控件尺寸不够');
  await flat.waitFor();
  await preview.waitFor();
  await p.getByRole('group', { name: '每卷余量' }).waitFor();
  const first = await current.innerText();
  await btn('下一款耗材').click();
  await p.waitForFunction((text) => document.querySelector('#stock-current')?.innerText !== text, first);
  await p.keyboard.press('ArrowLeft');
  await p.waitForFunction((text) => document.querySelector('#stock-current')?.innerText === text, first);
  await shot('01-flat-flow');
  await flat.getByRole('button', { name: /查看.*料卷详情/ }).click();
  await p.getByLabel('剩余克重').waitFor();
  await p.keyboard.press('Escape');
  await p.getByLabel('剩余克重').waitFor({ state: 'hidden' });
  await btn('色墙').click();
  await flat.getByRole('button', { name: /卷/ }).first().waitFor();
  await picker.fill('#1200ef');
  await flat
    .getByText(/色差 \d+\.\d/)
    .first()
    .waitFor();
  await shot('02-flat-wall');
  await btn('清除目标色').click();
  await flat.getByRole('button', { name: /卷/ }).first().click();
  await p.getByLabel('剩余克重').waitFor();
  await p.keyboard.press('Escape');
  await btn('流转').click();
  await btn('下一款耗材').waitFor();
  await p.evaluate(() => window.restoreGraphics());
  await retry.click();
  if (supported) {
    const canvas = preview.locator('canvas');
    await canvas.waitFor();
    await preview.focus();
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('Enter');
    await p.getByLabel('剩余克重').waitFor();
    await p.keyboard.press('Escape');
    await canvas.evaluate((el) => el.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
    await flat.waitFor();
  }
  await retry.waitFor();
  await btn('下一款耗材').waitFor();
  await btn('列表').click();
  await btn('色墙').click();
  await btn('流转').waitFor();
  assert.deepEqual((await state()).spools, initial);
  console.log(
    'GRAPHICS PASS: flat inventory, keyboard, color matching and list.',
    supported ? 'Restored WebGL2 and handled loss.' : '2D without GPU.',
  );
}).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
