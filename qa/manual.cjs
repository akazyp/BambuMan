const assert = require('node:assert/strict');
const { setPhoneViewport } = require('./helpers.cjs');
module.exports = async ({
  phonePage: p,
  desktopPage: d,
  takeShot,
  getDesktopState,
  waitForSpoolCount,
  assertNoOverflow,
}) => {
  p.setDefaultTimeout(6500);
  const btn = (name) => p.getByRole('button', { name, exact: typeof name === 'string' });
  const search = p.getByLabel('搜索耗材');
  const code = p.getByLabel('厂商色号');
  const state = () => getDesktopState(d);
  const wait = (n) => waitForSpoolCount(d, n, 4500);
  const shot = async (name) => {
    await p.waitForTimeout(280);
    await assertNoOverflow(p, name);
    await takeShot(p, name + '.png');
  };
  async function open(q = '', lookup = false) {
    await btn(lookup ? '手动查询' : '手动录入').click();
    await search.fill(q);
    await p.getByText('正在更新目录…').waitFor({ state: 'hidden' });
  }
  async function stock(n) {
    const res = p.waitForResponse((r) => r.url().includes('/api/manual'));
    await btn('确认入库').click();
    const answer = await res;
    if (!answer.ok()) throw Error((await answer.json()).error);
    const st = await wait(n);
    assert.equal(st.labelMemory.length, 0);
    return st;
  }
  const size = (width, height) => setPhoneViewport(p, width, height);
  await open('g021');
  await shot('02-letter-code');
  await btn(/橙色.*G021/).click();
  await btn('500g').click();
  await btn('增加卷数').click();
  await shot('03-confirm');
  let st = await stock(2);
  const first = st.specs.find((s) => s.id === st.spools[0].specId);
  assert.equal(first.brandId, 'cailab');
  assert.equal(first.colorCode, 'G021');
  assert.ok(st.spools.every((s) => s.initialWeightG === 500));
  await btn(/同款\s*\+1/).click();
  st = await wait(3);
  assert.ok(st.spools.every((s) => s.initialWeightG === 500 && s.specId === first.id));
  await btn(/撤销/).click();
  await wait(2);
  await open('黑色');
  await p.getByLabel('筛选品牌').selectOption('sunlu');
  await p.getByLabel('筛选系列').selectOption('PLA:PLA+');
  await shot('04-no-code');
  await btn(/黑色.*三绿/)
    .first()
    .click();
  assert.equal(await code.inputValue(), '');
  st = await stock(3);
  assert.equal(st.specs.find((s) => s.id === st.spools[0].specId).brandId, 'sunlu');
  const newOne = async (q, brand, color, n) => {
    await open(q);
    await btn('新建规格').click();
    assert.equal(await code.inputValue(), q);
    await p.locator('#confirm-brand-input').fill(brand);
    await btn('PETG').first().click();
    await p.locator('#confirm-color-input').fill(color);
    if (q === '040') await shot('05-new');
    const s = await stock(n);
    const sp = s.specs.find((spec) => spec.id === s.spools[0].specId);
    assert.equal(sp.colorCode ?? '', q);
    assert.equal(sp.colorName, color);
    return sp.id;
  };
  const qid = await newOne('040', '七竹', '哑光大理石', 4);
  await open('40');
  assert.equal(await btn(/哑光大理石.*040/).count(), 0);
  await search.fill('０４０');
  await shot('06-zero');
  await btn(/哑光大理石.*040/).click();
  assert.equal((await stock(5)).spools[0].specId, qid);
  await newOne('0007', '新厂牌', '石榴红', 6);
  await newOne('', '无号样例', '冰蓝色', 7);
  const cid = await newOne('10502', '新厂牌', '夜蓝', 8);
  await open('10502');
  await p.getByText('同号有多款，请核对规格').waitFor();
  await search.press('Enter');
  assert.equal((await state()).spools.length, 8);
  await shot('07-collision');
  for (const [w, h] of [
    [320, 568],
    [375, 667],
    [844, 390],
    [390, 844],
  ]) {
    await size(w, h);
    await shot('size-' + w + 'x' + h);
  }
  await btn(/夜蓝.*10502/).click();
  assert.equal((await stock(9)).spools[0].specId, cid);
  await btn(/同款\s*\+1/).click();
  assert.equal((await wait(10)).spools[0].specId, cid);
  await p.getByRole('tab', { name: '查库存' }).click();
  await open('七竹 040', true);
  assert.equal(await btn('新建规格').count(), 0);
  await btn(/哑光大理石.*040/).click();
  await p.getByText('查到库存').waitFor();
  await p.getByText('合计剩余 2 kg', { exact: true }).waitFor();
  await shot('08-lookup');
  await btn('扫描记录').click();
  await p.getByRole('dialog', { name: '本次扫描记录' }).waitFor();
  const history = p.getByRole('region', { name: '扫描记录明细' });
  await history.focus();
  assert.equal(await history.evaluate((el) => el === document.activeElement), true);
  await history.press('End');
  await p.waitForFunction(() => {
    const view = document.querySelector('[aria-label="扫描记录明细"]');
    return view && (view.scrollHeight <= view.clientHeight || view.scrollTop > 0);
  });
  await history.press('Home');
  await shot('08-history');
  await btn('关闭').click();
  assert.equal((await state()).spools.length, 10);
  assert.equal((await state()).labelMemory.length, 0);
  await p.getByRole('tab', { name: '入库', exact: true }).click();
  await open('g021');
  await btn(/橙色.*G021/).click();
  await btn('2.85').click();
  await shot('09-diameter');
  st = await stock(11);
  const changed = st.specs.find((s) => s.id === st.spools[0].specId);
  assert.equal(changed.diameterMm, 2.85);
  assert.notEqual(changed.id, first.id);
  await open('G021');
  await p.getByText('同号有多款，请核对规格').waitFor();
  assert.equal(await btn(/橙色.*G021/).count(), 2);
  await shot('10-diameters');
  console.log('MULTI PASS');
};
