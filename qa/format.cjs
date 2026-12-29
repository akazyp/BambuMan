'use strict';
const assert = require('node:assert/strict');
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

  const toggle = dialog.getByRole('button', { name: /^切换包装/ });
  const expectFormat = async (label) => {
    assert.equal(await toggle.getAttribute('aria-label'), '切换包装，当前' + label);
    const box = await toggle.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44);
    assert.ok((await quick.first().getAttribute('aria-label')).endsWith(label));
  };
  await open('pe01009');
  // 保持同一部模拟手机在线。删除正被筛选的品牌后，不应留下隐藏的品牌/系列筛选。
  const brandFilter = p.getByLabel('筛选品牌');
  await brandFilter.selectOption('jayo');
  const jayo = brandFilter.locator('option[value="jayo"]');
  const del = await d.evaluate(async () => (await window.bambuApi.deleteBrand('jayo')).ok);
  assert.ok(del);
  await jayo.waitFor({ state: 'detached' });
  await quick.first().waitFor();
  assert.equal(await brandFilter.inputValue(), '');
  assert.equal(await search.inputValue(), 'pe01009');
  await d.evaluate(async () => {
    await window.bambuApi.restoreBuiltinBrand('jayo');
  });
  await jayo.waitFor({ state: 'attached' });
  console.log('ONLINE CATALOG PASS: deleted active mobile filter cleared, brand restored');
  await p.getByLabel('筛选品牌').selectOption('polymaker');
  await p.getByLabel('筛选系列').selectOption('ABS:PolyLite ABS');
  assert.equal(await quick.count(), 1);
  assert.match(await check.innerText(), /橙色[\s\S]*SKU PE01009/);
  await expectFormat('带料盘');
  // 手机保持手动选款打开时，自动包装跟随桌面偏好，选中规格与列表位置不变。
  await d.locator('aside nav').getByRole('button', { name: '设置', exact: true }).click();
  const defaults = d.getByRole('group', { name: '默认包装' });
  await defaults.getByRole('button', { name: '补充装' }).click();
  await dialog.getByRole('button', { name: '切换包装，当前补充装' }).waitFor();
  await expectFormat('补充装');
  await defaults.getByRole('button', { name: '带料盘' }).click();
  await dialog.getByRole('button', { name: '切换包装，当前带料盘' }).waitFor();
  await expectFormat('带料盘');
  await d.locator('aside nav').getByRole('button', { name: '收纳', exact: true }).click();
  await d.getByLabel('默认入库位置', { exact: true }).selectOption('1号防潮箱');
  await d.getByRole('button', { name: '重命名 1号防潮箱' }).click();
  await d.getByLabel('位置名称', { exact: true }).fill('一楼工作台');
  await d.getByLabel('位置名称', { exact: true }).press('Enter');
  await d.getByRole('button', { name: '重命名 一楼工作台' }).waitFor();
  await d.locator('aside nav').getByRole('button', { name: '设置', exact: true }).click();
  await shot('01-spool');
  await quick.click();
  const first = await info(1);
  const spec = first.specs.find((s) => s.id === first.spools[0].specId);
  assert.equal(first.specs.length, 2260);
  assert.equal(first.spools[0].format, 'spool');
  assert.equal(first.spools[0].location, '一楼工作台');
  console.log('MOBILE LOCATION PASS: subsequent quick-add used renamed default');
  assert.equal(spec.colorCode, undefined);
  assert.equal(spec.product.sku, 'PE01009');
  await toggle.click();
  await expectFormat('补充装');
  assert.equal(await search.inputValue(), 'pe01009');
  assert.equal(await p.getByLabel('筛选系列').inputValue(), 'ABS:PolyLite ABS');
  assert.equal(await p.getByLabel('筛选品牌').inputValue(), 'polymaker');
  assert.match(await dialog.getByRole('status').innerText(), /带料盘/);
  await flight.waitFor({ state: 'hidden' });
  await shot('02-switched');
  await quick.click();
  const second = await info(2);
  assert.deepEqual(
    second.spools.map((s) => s.format),
    ['refill', 'spool'],
  );
  assert.equal(second.spools[0].specId, spec.id);
  assert.deepEqual(first.settings, second.settings);
  await toggle.click();
  await expectFormat('带料盘');
  await size(320, 568);
  await shot('03-small');
  const last = dialog.getByRole('status').getByText('补充装', { exact: true });
  assert.ok(await last.evaluate((el) => el.scrollWidth <= el.clientWidth), '上一卷包装不能被裁切');
  assert.ok((await undo.boundingBox()).width >= 44);
  await undo.click();
  assert.equal((await info(1)).spools[0].id, first.spools[0].id);
  await size(390, 844);
  await toggle.click();
  await search.fill('6938936710233');
  assert.equal(await quick.count(), 1);
  assert.match(await check.innerText(), /条码/);
  await check.click();
  await btn('确认入库').waitFor();
  await p.getByText('SKU PE01009', { exact: true }).last().waitFor();
  assert.equal(await p.getByLabel('厂商色号').inputValue(), '');
  assert.match(await p.locator('body').innerText(), /245-265℃/);
  assert.equal(await p.getByRole('button', { name: '补充装', exact: true, pressed: true }).count(), 1);
  await shot('04-details');
  await btn('确认入库').click();
  const checked = await info(2);
  assert.equal(checked.spools[0].format, 'refill');
  assert.equal(checked.spools[0].specId, spec.id);
  await open('PA08001');
  await expectFormat('补充装');
  await toggle.click();
  await quick.click();
  const third = await info(3);
  assert.equal(third.spools[0].initialWeightG, 800);
  assert.equal(third.spools[0].format, 'spool');
  for (const [query, num, mat, grams] of [
    ['PJ03001', 4, 'PVB', 750],
    ['PC04001', 5, 'PC', 1000],
    ['PETG175T-PP1P1', 6, 'PETG', 1000],
    ['ABS+175B1P1', 7, 'ABS', 1000],
  ]) {
    await search.fill(query);
    assert.equal(await quick.count(), 1, query);
    await quick.click();
    const added = await info(num);
    assert.equal(added.spools[0].initialWeightG, grams, query);
    assert.equal(added.specs.find((s) => s.id === added.spools[0].specId).material, mat);
    await flight.waitFor({ state: 'hidden' });
  }
  await search.fill('PE01009');
  await dialog.getByRole('button', { name: '新建规格' }).click();
  assert.equal(await p.getByLabel('厂商色号').inputValue(), '');
  await btn('返回选款').click();
  await search.fill('Polymaker');
  const scroll = dialog.locator('div.overflow-y-auto').first();
  await scroll.evaluate((el) => (el.scrollTop = 435));
  const y = await scroll.evaluate((el) => el.scrollTop);
  assert.ok(y > 100);
  await toggle.click();
  assert.equal(await scroll.evaluate((el) => el.scrollTop), y);
  await expectFormat('补充装');
  await size(844, 390);
  await shot('05-wide');
  await toggle.click();
  await expectFormat('带料盘');
  await size(390, 844);
  await close();
  await p.getByRole('tab', { name: '查库存' }).click();
  await btn('手动查询').click();
  await search.fill('PE01009');
  await p.getByRole('button', { name: /^查询.*橙色/ }).waitFor();
  assert.equal(await btn(/^切换包装/).count(), 0);
  assert.equal((await state()).spools.length, 7);
  console.log('FORMAT PASS: both formats, filters, undo, explicit choice, sizes, lookup, SKU, EAN, weight');
};
