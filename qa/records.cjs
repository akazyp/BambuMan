'use strict';
const assert = require('node:assert/strict');
const { isolatedWindow } = require('./window.cjs');

isolatedWindow(
  async ({ p, nav, btn, resize, state, shot }) => {
    await resize(1020, 680);
    await nav('记录');
    const modal = p.getByRole('dialog');
    await btn('核对实物').waitFor();
    await shot('01-pending');
    await btn('核对实物').click();
    await btn('录入称重', modal).click();
    for (let i = 0; i < 2; i++) await btn(/选择$/, modal).first().click();
    const fields = modal.getByRole('spinbutton');
    await fields.first().fill('1100');
    await fields.nth(1).fill('415');
    assert.equal(await btn('保存称重并完成').isDisabled(), true);
    await fields.first().fill('765');
    await shot('02-weigh');
    await btn('保存称重并完成').click();
    await modal.waitFor({ state: 'hidden' });
    const data = await state();
    assert.deepEqual(data.spools.map((s) => s.remainingG).sort(), [415, 765]);
    assert.equal(data.reviews[0].adjustments.length, 2);
    await btn('已核对').click();
    await p.getByText(/765 g/).first().waitFor();
    await shot('03-completed');
    await nav('库存');
    await nav('记录');
    assert.equal(await btn('核对实物').count(), 0);
    console.log('REVIEW PASS: constrained inputs, multi-roll adjustments and history');
  },
  (db) => {
    for (const specId of ['bambu-10200', 'bambu-10501'])
      db.quickAddBySpecId(specId, { count: 1, status: 'opened' });
    db.recordPrintReview({
      printerNo: 1,
      jobKey: 'qa-demo-1',
      subtaskName: '双配色样件',
      sourceFile: '样件.3mf',
      plate: 2,
      reason: '打印期间换卷、称重或槽位识别中断，未扣料',
    });
  },
).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
