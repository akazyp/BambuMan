'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
module.exports = async ({
  phonePage: p,
  desktopPage: d,
  electronApp,
  takeShot,
  getDesktopState,
  waitForSpoolCount,
  assertNoOverflow,
}) => {
  p.setDefaultTimeout(6000);
  const win = await electronApp.browserWindow(p);
  const size = async (width, height) => {
    await win.evaluate(
      (w, dims) => {
        w.setResizable(true);
        w.setContentSize(...dims);
      },
      [width, height],
    );
    await p.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
  };
  const state = () => getDesktopState(d);
  const wait = (n) => waitForSpoolCount(d, n, 4500);
  const btn = (name) => p.getByRole('button', { name, exact: typeof name === 'string' });
  const dialog = p.getByRole('dialog', { name: '手动录入' });
  const search = p.getByLabel('搜索耗材');
  const quick = dialog.getByRole('button', { name: /^直接入库 1 卷/ });
  const check = dialog.getByRole('button', { name: /^核对/ });
  const undo = dialog.getByRole('button', { name: '撤销', exact: true });
  const flight = p.locator('.quick-add-flight');
  const close = async () => {
    await dialog.getByRole('button', { name: '关闭' }).click();
    await dialog.waitFor({ state: 'hidden' });
  };
  const open = async (q) => {
    await btn('手动录入').click();
    await search.fill(q);
    await p.getByText('正在更新目录…').waitFor({ state: 'hidden' });
    await p.waitForTimeout(300);
  };
  const shot = async (name) => {
    await assertNoOverflow(p, name);
    await takeShot(p, name + '.png');
  };
  const info = async (n) => {
    const s = await wait(n);
    assert.equal(s.labelMemory.length, 0);
    return s;
  };
  let manualCount = 0;
  p.on('request', (r) => {
    if (r.url().includes('/api/manual') && r.method() === 'POST') manualCount++;
  });
  await open('G021');
  await shot('01-row');
  const a = await check.boundingBox(),
    b = await quick.boundingBox();
  assert.ok(a.width > 145 && a.height >= 44 && b.width >= 44 && b.height >= 44 && b.x - a.x - a.width >= 7);
  await check.click();
  await btn('确认入库').waitFor();
  assert.equal((await state()).spools.length, 0);
  await shot('02-detail');
  await btn('返回选款').click();
  assert.equal(await search.inputValue(), 'G021');
  await quick.dblclick({ delay: 35 });
  await flight.waitFor();
  const anim = await flight.evaluate((el) => el.getAnimations().map((a) => a.animationName));
  assert.ok(anim.includes('quick-add-rise'));
  await p.waitForTimeout(151);
  await p.screenshot({ path: path.join(process.env.QA_OUT, '03-flying.png') });
  const st = await info(1);
  assert.equal(st.spools[0].format, 'spool');
  assert.equal(st.spools[0].initialWeightG, 1000);
  assert.equal(st.specs.find((x) => x.id === st.spools[0].specId).colorCode, 'G021');
  assert.equal(manualCount, 1);
  assert.match(await check.innerText(), /1 卷/);
  await flight.waitFor({ state: 'hidden' });
  await shot('04-receipt');
  await quick.click();
  await info(2);
  await undo.click();
  assert.equal((await info(1)).spools[0].id, st.spools[0].id);
  await dialog.getByText('已撤销').waitFor();
  assert.match(await check.innerText(), /1 卷/);
  await shot('05-undone');
  await close();
  await btn('补充装').click();
  await open('10502');
  await quick.click();
  assert.equal((await info(2)).spools[0].format, 'refill');
  await close();
  await btn(/同款\s*\+1/).click();
  assert.equal((await info(3)).spools[0].format, 'refill');
  await btn('撤销').click();
  await info(2);
  await open('黑色');
  await p.getByLabel('筛选品牌').selectOption('sunlu');
  await p.getByLabel('筛选系列').selectOption('PLA:PLA+');
  await quick.first().click();
  const noCode = await info(3);
  assert.equal(noCode.specs.find((x) => x.id === noCode.spools[0].specId).brandId, 'sunlu');
  await flight.waitFor({ state: 'hidden' });
  await check.first().click();
  await btn('2.85').click();
  await btn('500g').click();
  await btn('确认入库').click();
  const wide = await info(4);
  await open('黑色');
  await p.getByLabel('筛选品牌').selectOption('sunlu');
  await p.getByLabel('筛选系列').selectOption('PLA:PLA+');
  await shot('06-variants');
  await dialog.getByRole('button', { name: /^直接入库.*2\.85 mm.*500 g/ }).click();
  const again = await info(5);
  assert.equal(again.spools[0].specId, wide.spools[0].specId);
  assert.equal(again.spools[0].initialWeightG, 500);
  await flight.waitFor({ state: 'hidden' });
  await p.getByLabel('筛选品牌').selectOption('');
  await search.fill('');
  const scroll = dialog.locator('.overflow-y-auto').last();
  const snap = () =>
    scroll.evaluate((el) => ({
      scroll: el.scrollTop,
      rows: [...el.querySelectorAll('button')]
        .filter((b) => b.ariaLabel?.startsWith('直接入库'))
        .map((b) => b.ariaLabel),
    }));
  await quick.nth(14).scrollIntoViewIfNeeded();
  const pre = await snap();
  assert.ok(pre.scroll > 0);
  await quick.nth(14).click();
  await info(6);
  await flight.waitFor({ state: 'hidden' });
  assert.deepEqual(await snap(), pre);
  await shot('07-list');
  await search.fill('10502');
  for (const [w, h] of [
    [320, 568],
    [375, 667],
    [844, 390],
    [390, 844],
  ]) {
    await size(w, h);
    await shot('size-' + w + 'x' + h);
    const left = await check.first().boundingBox(),
      right = await quick.first().boundingBox();
    assert.ok(
      right.width >= 44 &&
        right.height >= 44 &&
        left.x + left.width < right.x &&
        right.x + right.width <= w &&
        right.y + right.height <= h,
    );
  }
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await quick.click();
  await info(7);
  await undo.waitFor();
  assert.equal(await flight.isVisible(), false);
  await undo.click();
  await info(6);
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  // 在隔离的测试窗口中丢掉成功响应，保留电脑端的真实写入。
  await p.evaluate(() => {
    const saved = window.fetch;
    window.fetch = async (...args) => {
      if (!String(args[0]).includes('/api/manual')) return saved(...args);
      window.fetch = saved;
      const res = await saved(...args);
      await res.json();
      await new Promise((r) => setTimeout(r, 450));
      throw new TypeError('test-only connection loss');
    };
  });
  const baseline = manualCount;
  const before = (await state()).spools.filter((s) => s.specId === 'bambu-10502').length;
  await quick.click();
  await info(7);
  assert.equal(await flight.count(), 0);
  assert.ok(await quick.isDisabled());
  await btn('刷新库存').waitFor();
  assert.equal(manualCount, baseline + 1);
  assert.equal(await flight.count(), 0);
  await shot('08-lost-response');
  await btn('刷新库存').click();
  await p.getByText('正在更新目录…').waitFor({ state: 'hidden' });
  assert.ok((await check.innerText()).includes(before + 1 + ' 卷'));
  assert.equal(manualCount, baseline + 1);
  await p.route(
    '**/api/manual**',
    (route) => route.fulfill({ status: 409, json: { error: '目录有变化，请重新选款' } }),
    { times: 1 },
  );
  await quick.click();
  await dialog.getByText('目录有变化，请重新选款').waitFor();
  assert.equal(await flight.count(), 0);
  assert.equal((await state()).spools.length, 7);
  assert.ok(await quick.isDisabled());
  await btn('刷新库存').click();
  await p.getByText('正在更新目录…').waitFor({ state: 'hidden' });
  await quick.click();
  await info(8);
  await close();
  await p.getByRole('tab', { name: '查库存' }).click();
  await btn('手动查询').click();
  await search.fill('10502');
  await p.getByText('正在更新目录…').waitFor({ state: 'hidden' });
  assert.equal(await btn(/^直接入库/).count(), 0);
  await btn(/^查询.*10502/).click();
  await p.getByText('查到库存').waitFor();
  assert.equal((await state()).spools.length, 8);
  console.log(
    'QUICK PASS: review, geometry, rapid taps, animation, undo, format, repeat, no code, size, stable order, reduced motion, rejection, lookup',
  );
};
