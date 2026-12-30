'use strict';
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { dragSpool } = require('./helpers.cjs');

module.exports = async ({ phonePage: m, desktopPage: d, takeShot, getDesktopState, assertNoOverflow }) => {
  const errors = [];
  for (const page of [m, d]) {
    page.setDefaultTimeout(5500);
    page.on('pageerror', (e) => errors.push(e.message));
  }
  const btn = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' });
  const nav = async (name) => {
    const tab = btn(d.locator('aside nav'), name);
    await tab.click();
    await tab.and(d.locator('[aria-current="page"]')).waitFor();
  };
  const shot = async (p, name) => {
    await p.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
          .map((a) => a.finished),
      ),
    );
    await assertNoOverflow(p, name);
    await takeShot(p, name + '.png');
  };
  const check = async (code, location, returnLocation) => {
    // 在测试进程等待实际查询结果，避免把异步谓词返回的 Promise 当成真值。
    const deadline = Date.now() + 4800;
    const status = location === slot ? 'in_ams' : 'opened';
    for (;;) {
      const r = (await getDesktopState(d)).spools.find((s) => s.specId === 'bambu-' + code);
      if (r?.location === location && r.returnLocation === returnLocation && r.status === status) return;
      if (Date.now() >= deadline) {
        assert.deepEqual(
          [r?.location, r?.returnLocation, r?.status],
          [location, returnLocation, status],
          '料卷 ' + code + ' 的位置、归位记录或状态未更新',
        );
      }
      await delay(120);
    }
  };
  const shelf = '耗材货架',
    box = '1号防潮箱',
    box2 = '2号防潮箱',
    slot = 'AMS 槽位 2';
  const modal = m.getByRole('dialog');
  const openPhone = async () => {
    await btn(m, '打印机').click();
    await btn(modal, /^AMS 1-2/).waitFor();
  };
  const phoneShelf = modal.getByLabel('取下后放到');
  await d.evaluate(async () => {
    const api = window.bambuApi;
    await api.addSpool({ specId: 'bambu-10200', status: 'opened', remainingG: 500, location: '1号防潮箱' });
    await api.addSpool({ specId: 'bambu-16401', status: 'opened', remainingG: 835, location: '2号防潮箱' });
  });
  await d.reload();
  await nav('收纳');
  const feed = d.locator(`[data-feed="${slot}"]`);
  const source = d.locator('[data-location="1号防潮箱"] button[draggable=true]');
  await dragSpool(d, source, feed);
  await check('10200', slot, box);
  // 写入和收纳页重绘是两步，先确认目标槽位出现了这卷料再切到打印机。
  await btn(feed, /红色.*在机/).waitFor();
  await nav('打印机');
  await btn(d, /AMS 槽位 2 红色/).click();
  const home = d.getByLabel('下机放回', { exact: true });
  assert.equal(await home.inputValue(), box);
  await shot(d, '02-在机料卷');
  await home.selectOption(shelf);
  await check('10200', slot, shelf);
  await d.keyboard.press('Escape');
  await btn(d, '换一卷关联').click();
  await btn(d.getByRole('dialog'), /橙黄色/).click();
  assert.equal(await d.getByLabel('取下后放到').inputValue(), shelf);
  await shot(d, '03-电脑换卷');
  await btn(d, '确认更换').click();
  await check('10200', shelf, undefined);
  await check('16401', slot, box2);
  await openPhone();
  await btn(modal, '取下').click();
  assert.equal(await phoneShelf.inputValue(), box2);
  await shot(m, '04-手机取下');
  await btn(modal, '确认取下').click();
  await check('16401', box2, undefined);
  await modal.waitFor({ state: 'hidden' });
  await openPhone();
  await btn(modal, /^AMS 1-2/).click();
  await btn(modal, /PLA Basic.*红色/).click();
  await btn(modal, '确认关联').click();
  await check('10200', slot, shelf);
  await modal.waitFor({ state: 'hidden' });
  await openPhone();
  await btn(modal, '更换').click();
  await btn(modal, /PLA Lite.*橙黄色/).click();
  assert.equal(await phoneShelf.inputValue(), shelf);
  await shot(m, '05-手机换卷');
  await phoneShelf.selectOption(box);
  await btn(modal, '确认更换').click();
  await check('10200', box, undefined);
  await check('16401', slot, box2);
  await btn(d, /AMS 槽位 2 橙黄色/).click();
  assert.equal(await home.inputValue(), box2);
  await btn(d, '取下').click();
  await check('16401', box2, undefined);
  await d.keyboard.press('Escape');
  await nav('收纳');
  await source.waitFor();
  await d.locator('[data-location="2号防潮箱"] button[draggable=true]').waitFor();
  assert.equal(await d.locator('[data-location="未分配"] button[draggable=true]').count(), 0);
  await shot(d, '06-两卷归位');
  // 与上面的原生拖放互补。同一帧内完成拖动，覆盖慢渲染时快速松手和取消的情况。
  const quickDrag = async (cancel) => {
    const accepted = await source.evaluate(
      (button, { slot, cancel }) => {
        const target = document.querySelector(`[data-feed="${slot}"]`);
        const dataTransfer = new DataTransfer();
        const fire = (el, type) =>
          el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
        fire(button, 'dragstart');
        const allowed = !fire(target, 'dragover');
        if (allowed && !cancel) fire(target, 'drop');
        fire(button, 'dragend');
        return allowed;
      },
      { slot, cancel },
    );
    assert.ok(accepted, '下一帧绘制前也应接受机内槽位拖放');
    await d.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await d.getByText('用完了，拖到这里').count(), 0);
  };
  await quickDrag(true);
  await check('10200', box, undefined);
  await quickDrag(false);
  await check('10200', slot, box);
  await btn(feed, /红色.*在机/).waitFor();
  await btn(d, '撤销').last().click();
  await check('10200', box, undefined);
  await source.waitFor();
  await check('16401', box2, undefined);
  assert.deepEqual((await getDesktopState(d)).spools.map((s) => s.remainingG).sort(), [500, 835]);
  assert.deepEqual(errors, []);
  console.log(
    'RETURN UI PASS: drag, home edit, desktop and mobile replacement, both rolls returned, fast drop, cancel, undo',
  );
};
