'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolatedWindow } = require('./window.cjs');
const { queueSaveDialog } = require('./helpers.cjs');

isolatedWindow(
  async ({ root, out, p, nav, btn, shot, resize, app, state }) => {
    await resize(1020, 680);
    await btn('列表').click();
    const table = p.getByRole('table', { name: '逐卷盘点' });
    await table.waitFor();
    await btn('剩余克数').click();
    assert.equal(await table.locator('tbody tr').count(), 4);
    assert.match(await table.locator('tbody tr').first().innerText(), /100 g/);
    await shot('01-list');
    await p.getByLabel('筛选状态').selectOption('low');
    assert.equal(await table.locator('tbody tr').count(), 2);
    await p.getByLabel('选择本页可移动料卷').check();
    assert.equal(await btn('批量移动').isEnabled(), true);
    const protectedFile = path.join(root, 'table.csv');
    await queueSaveDialog(app, protectedFile);
    await btn('导出所选 2 卷').click();
    await p.getByText(/请另存到其他位置/).waitFor();
    assert.equal(fs.existsSync(protectedFile), false);
    const file = path.join(out, 'table.csv');
    await queueSaveDialog(app, file);
    await btn('导出所选 2 卷').click();
    await p.getByText('已导出 2 卷的盘点清单').waitFor();
    assert.equal(fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).length, 3);
    await btn('批量移动').click();
    await p.getByLabel('新收纳位置').selectOption('2号防潮箱');
    await shot('02-batch');
    await btn('确认移动').click();
    await p.getByRole('dialog').waitFor({ state: 'hidden' });
    const moved = table.getByText('2号防潮箱', { exact: true });
    await moved.nth(1).waitFor();
    assert.equal((await state()).spools.filter((r) => r.location === '2号防潮箱').length, 2);
    await btn('撤销').click();
    await moved.first().waitFor({ state: 'detached' });
    assert.equal((await state()).spools.filter((r) => r.location === '耗材货架').length, 4);
    await btn('选款入库').click();
    await p.locator('main h1').filter({ hasText: '品牌' }).waitFor();
    await nav('库存');
    await table.waitFor();
    assert.equal(await table.locator('tbody tr').count(), 4);
    await btn('色墙').click();
    await btn('流转').waitFor();
    await shot('03-wall');
    console.log('TABLE PASS: ordering, low stock, selection, actual CSV, move, undo, remembered view');
  },
  (db) => {
    for (const [specId, remainingG] of [
      ['bambu-10200', 100],
      ['bambu-10501', 210],
      ['bambu-11101', 740],
      ['bambu-16401', 940],
    ]) {
      db.addSpool({ specId, remainingG, status: 'opened', location: '耗材货架' });
    }
  },
).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
