'use strict';
// 运行当前开发构建，单独的用户目录。只使用内置示例和生成的测试模型。
const { _electron } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {
  verifyRuntimeIsolation,
  installMainProcessMocks,
  closeApp,
  safeRmDir,
  queueOpenDialog,
} = require('./helpers.cjs');

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-settings-'));
  const out = path.resolve(process.env.QA_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'ui-out-')));
  fs.mkdirSync(out, { recursive: true });
  let app;
  try {
    const env = { ...process.env };
    delete env.VITE_DEV_SERVER_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({
      executablePath: process.env.APP_BIN || require('electron'),
      args: [...(process.env.APP_BIN ? [] : [process.cwd()]), '--user-data-dir=' + root],
      env,
    });
    const p = await app.firstWindow();
    p.setDefaultTimeout(6500);
    await p.locator('aside nav').waitFor();
    assert.equal((await verifyRuntimeIsolation(app, p, root)).spoolsCount, 0);
    await installMainProcessMocks(app);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const nav = (name) => p.locator('aside nav').getByRole('button', { name, exact: true }).click();
    const btn = (name) => p.getByRole('button', { name, exact: true });
    const resize = (w, h) =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [w, h],
      );
    const shot = async (name, delay = 650) => {
      await p.mouse.move(18, 25);
      await p.waitForTimeout(delay);
      await p.screenshot({ path: path.join(out, name + '.png') });
      const issues = await p.evaluate(() =>
        [...document.querySelectorAll('main header button, [role=dialog] footer button')]
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.right > innerWidth + 1 || r.left < 0 || r.bottom > innerHeight + 1;
          })
          .map((e) => e.innerText),
      );
      assert.deepEqual(issues, []);
      console.log(name);
    };
    await resize(1320, 860);
    await btn('先看示例').click();
    await btn('清掉示例').waitFor();
    await nav('设置');
    await p.locator('.toasts > div').first().waitFor({ state: 'hidden' });
    assert.equal(await btn('品牌管理').count(), 0);
    assert.equal(await btn('存放位置').count(), 0);
    const destination = p.getByLabel('默认入库位置', { exact: true });
    if (process.env.CONTINUOUS) {
      const position = p.getByLabel('位置名称', { exact: true });
      const state = () => p.evaluate(() => window.bambuApi.getState());
      await nav('收纳');
      await btn('重命名 1号防潮箱').click();
      await position.fill('工作台');
      await position.press('Tab');
      await destination.selectOption('工作台');
      await btn('重命名 工作台').waitFor();
      await p.waitForFunction(() =>
        window.bambuApi.getState().then((s) => s.settings.defaultScanLocation === '工作台'),
      );
      const after = await state();
      assert.equal(after.settings.defaultScanLocation, '工作台');
      assert.equal(after.spools.filter((s) => s.location === '工作台').length, 3);
      assert.equal(await destination.inputValue(), '工作台');
      await btn('重命名 工作台').click();
      await position.fill('第二个名称');
      await btn('重命名 2号防潮箱').click();
      await position.fill('第三个名称');
      await nav('品牌');
      await btn('品牌管理').click();
      const tare = p.getByLabel('默认空盘重（克）', { exact: true });
      await btn('编辑大简空盘重').click();
      await tare.fill('150');
      await btn('编辑兰博空盘重').click();
      await tare.fill('199');
      await nav('设置');
      await btn('库存与扫码').click();
      const result = await state();
      assert.equal(result.settings.defaultScanLocation, '第二个名称');
      assert.equal(result.spools.filter((s) => s.location === '第三个名称').length, 5);
      assert.equal(result.brands.find((b) => b.id === 'greatsimple').defaultSpoolTareG, 150);
      assert.equal(result.brands.find((b) => b.id === 'lanbo').defaultSpoolTareG, 199);
      assert.deepEqual(errors, []);
      console.log('CONTINUOUS PASS');
      return;
    }
    await shot('01-general');
    if (process.env.BASELINE) {
      await btn('数据来源和许可').scrollIntoViewIfNeeded();
      await shot('02-brands');
      await resize(1020, 680);
      await shot('03-small');
      return;
    }
    const dialog = p.getByRole('dialog');
    const read = () => p.evaluate(() => window.bambuApi.getState());
    const original = await read();
    const settle = async () => p.locator('.toasts > div').first().waitFor({ state: 'hidden' });
    const finished = async () => dialog.waitFor({ state: 'detached' });
    await nav('品牌');
    await btn('品牌管理').click();
    const row = (name) =>
      p.getByRole('row').filter({ has: p.locator('th[scope="row"]').filter({ hasText: name }) });
    assert.equal(await row('大简').count(), 1);
    await shot('02-brands');
    await btn('暂无色卡 2').click();
    await row('大简').waitFor();
    await row('兰博').waitFor();
    await shot('03-expanded');
    const tare = p.getByLabel('默认空盘重（克）', { exact: true });
    const noDialog = async () => assert.equal(await dialog.count(), 0);
    assert.equal(await p.getByText('调整盘重', { exact: true }).count(), 0);
    await row('大简').getByText('200 g', { exact: true }).click();
    await noDialog();
    assert.equal(await tare.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), '200');
    for (const v of ['', '-1', '1.5', '5001', '10e2']) {
      await tare.fill(v);
      await tare.press('Enter');
      assert.equal(await tare.getAttribute('aria-invalid'), 'true');
    }
    await tare.fill('123');
    await tare.press('Escape');
    assert.deepEqual((await read()).brands, original.brands);
    await btn('编辑大简空盘重').press('Enter');
    await tare.fill('188');
    await shot('04-adjust');
    await tare.press('Enter');
    await row('大简').getByText('188 g', { exact: true }).waitFor();
    await shot('04a-override');
    await p.reload();
    await nav('品牌');
    await btn('品牌管理').click();
    await p.getByPlaceholder('搜索品牌或简称').fill('GreatSimple');
    await row('大简').waitFor();
    assert.equal((await read()).brands.find((b) => b.id === 'greatsimple').defaultSpoolTareG, 188);
    await btn('恢复内置值 200 g').click();
    await row('大简').getByText('200 g', { exact: true }).waitFor();
    assert.deepEqual((await read()).brands, original.brands);
    await btn('清空搜索').click();
    await btn('删除品牌 拓竹').click();
    await dialog.getByText(/14 卷耗材记录/).waitFor();
    assert.equal(await btn('确认删除').count(), 0);
    await dialog.getByText('关闭', { exact: true }).click();
    await btn('暂无色卡 2').click();
    await settle();
    await btn('删除品牌 大简').click();
    await shot('04b-remove');
    await btn('取消').click();
    assert.deepEqual((await read()).brands, original.brands);
    for (const name of ['大简', '兰博']) {
      await btn('删除品牌 ' + name).click();
      await btn('确认删除').click();
      await finished();
      assert.ok(!(await read()).brands.some((b) => b.shortName === name));
    }
    await p.reload();
    await nav('品牌');
    await btn('品牌管理').click();
    assert.equal(await row('大简').count(), 0);
    assert.equal(await row('兰博').count(), 0);
    await btn('已删除 2').click();
    await settle();
    await shot('04c-recover');
    for (const name of ['大简', '兰博']) {
      await btn('恢复品牌 ' + name).click();
      await btn('恢复品牌 ' + name).waitFor({ state: 'detached' });
    }
    assert.deepEqual((await read()).brands, original.brands);
    assert.deepEqual((await read()).spools, original.spools);
    await btn('添加品牌').click();
    await p.getByLabel('品牌全称').fill('兰博');
    await p.getByRole('alert').filter({ hasText: /同名/ }).waitFor();
    assert.equal(await btn('添加').isDisabled(), true);
    await p.getByLabel('品牌全称').fill('测试品牌 Alpha');
    await p.getByLabel('简称', { exact: true }).fill('测试品牌');
    await p.getByLabel('默认空盘重（克）').fill('0');
    await settle();
    await shot('05-add');
    await btn('添加').click();
    await finished();
    const custom = (await read()).brands.find((b) => b.name === '测试品牌 Alpha');
    assert.equal(custom.defaultSpoolTareG, 0);
    await row('测试品牌 Alpha').getByText('0 g', { exact: true }).click();
    await tare.fill('195');
    await p.getByPlaceholder('搜索品牌或简称').click();
    await row('测试品牌 Alpha').getByText('195 g', { exact: true }).waitFor();
    await btn('编辑品牌 测试品牌').click();
    await p.getByLabel('品牌全称').fill('测试品牌 Beta');
    await p.getByLabel('简称', { exact: true }).fill('样例');
    assert.equal(await tare.count(), 0);
    await btn('保存').click();
    await finished();
    await row('测试品牌 Beta').waitFor();
    assert.equal((await read()).brands.find((b) => b.id === custom.id).defaultSpoolTareG, 195);
    await btn('编辑品牌 样例').click();
    await settle();
    await shot('06-edit');
    await btn('取消').click();
    await finished();
    await btn('删除品牌 样例').click();
    await shot('07-delete');
    await btn('取消').click();
    assert.ok((await read()).brands.some((b) => b.id === custom.id));
    await btn('删除品牌 样例').click();
    await btn('确认删除').click();
    await finished();
    assert.deepEqual((await read()).brands, original.brands);
    await p.getByPlaceholder('搜索品牌或简称').fill('兰博');
    await btn('为兰博添加颜色').click();
    const selectBrand = dialog.locator('select').filter({ has: p.locator('option[value=lanbo]') });
    assert.equal(await selectBrand.inputValue(), 'lanbo');
    assert.equal(await p.getByRole('switch', { name: '同时入库一卷' }).getAttribute('aria-checked'), 'false');
    await settle();
    await shot('08-new-color');
    await dialog.getByLabel('颜色名称').fill('测试颜色');
    await btn('保存').click();
    await finished();
    assert.equal((await read()).specs.filter((s) => s.brandId === 'lanbo').length, 1);
    await btn('清空搜索').click();
    await row('兰博').waitFor();
    await btn('查看兰博色卡').click();
    await p.getByText('兰博', { exact: true }).first().waitFor();
    await p.getByPlaceholder(/搜品牌、颜色/).fill('测试颜色');
    await btn('编辑规格 测试颜色').click();
    await dialog.getByLabel('颜色名称').fill('样例蓝');
    await btn('保存').click();
    await finished();
    await p.getByPlaceholder(/搜品牌、颜色/).fill('样例蓝');
    await btn('编辑规格 样例蓝').waitFor();
    await btn('查看详情').click();
    await p.getByRole('button', { name: '编辑规格 样例蓝' }).last().click();
    await dialog.getByLabel('颜色名称').waitFor();
    await dialog.getByRole('button', { name: '取消' }).click();
    await p.keyboard.press('Escape');
    await nav('收纳');
    await settle();
    await shot('09-places');
    assert.equal(await btn('重命名 未分配').count(), 0);
    assert.equal(await btn('重命名 AMS 槽位 1').count(), 0);
    const chosen = async (n) => {
      await p.waitForFunction(
        (n) => window.bambuApi.getState().then((s) => s.settings.defaultScanLocation === n),
        n,
      );
      assert.equal(await destination.inputValue(), n);
    };
    assert.equal(await p.getByText('改名', { exact: true }).count(), 0);
    assert.equal(await p.getByText('设为默认', { exact: true }).count(), 0);
    await destination.selectOption('1号防潮箱');
    await chosen('1号防潮箱');
    await btn('重命名 1号防潮箱').click();
    await noDialog();
    const nameInput = p.getByLabel('位置名称', { exact: true });
    assert.equal(await nameInput.inputValue(), '1号防潮箱');
    for (const invalid of ['   ', '  2号防潮箱  ', 'AMS 槽位 5', '未分配']) {
      await nameInput.fill(invalid);
      await nameInput.press('Enter');
      assert.equal(await nameInput.getAttribute('aria-invalid'), 'true');
    }
    await nameInput.fill('取消这个名称');
    await nameInput.press('Escape');
    await btn('重命名 1号防潮箱').waitFor();
    assert.deepEqual((await read()).spools, original.spools);
    await btn('重命名 1号防潮箱').click();
    await nameInput.fill('工作台防潮箱');
    await nameInput.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    assert.equal(await nameInput.count(), 1);
    await settle();
    await shot('09b-rename');
    await nameInput.fill('  工作台防潮箱  ');
    await nameInput.press('Enter');
    await btn('重命名 工作台防潮箱').waitFor();
    await p.reload();
    await nav('收纳');
    await chosen('工作台防潮箱');
    assert.deepEqual(
      (await read()).spools,
      original.spools.map((s) => (s.location === '1号防潮箱' ? { ...s, location: '工作台防潮箱' } : s)),
    );
    assert.equal((await read()).settings.locations.includes('1号防潮箱'), false);
    await shot('09c-renamed');
    await nav('收纳');
    assert.equal(await p.getByRole('button', { name: /，工作台防潮箱$/ }).count(), 3);
    assert.equal(await p.getByRole('button', { name: /，1号防潮箱$/ }).count(), 0);
    await btn('重命名 工作台防潮箱').click();
    await nameInput.fill('1号防潮箱');
    await shot('09d-shelf');
    await nameInput.press('Tab');
    await btn('重命名 1号防潮箱').waitFor();
    await nav('收纳');
    await chosen('1号防潮箱');
    await destination.selectOption('未分配');
    await p.getByPlaceholder('搜颜色或位置').fill('没有结果');
    assert.equal(await btn('删除位置 1号防潮箱').count(), 0);
    await btn('清空搜索').click();
    await btn('添加位置').click();
    await p.getByLabel('新位置').fill(' 1号防潮箱 ');
    assert.ok(await btn('添加').isDisabled());
    await p.getByLabel('新位置').fill('测试位置');
    await shot('09e-new');
    await btn('添加').click();
    await finished();
    await destination.selectOption('测试位置');
    await chosen('测试位置');
    assert.equal(await btn('删除位置 测试位置').count(), 0);
    await destination.selectOption('未分配');
    await chosen('未分配');
    await btn('删除位置 测试位置').click();
    await btn('确认移除').click();
    await btn('重命名 测试位置').waitFor({ state: 'detached' });
    assert.deepEqual((await read()).settings.locations, original.settings.locations);
    await nav('设置');
    await btn('数据与备份').click();
    await settle();
    await shot('10-data');
    const current = await read();
    const backup = path.join(root, 'settings-preview.json');
    fs.writeFileSync(backup, JSON.stringify(current));
    await queueOpenDialog(app, [backup]);
    await btn('从备份恢复').click();
    await shot('11-preview-cancelled');
    const preview = await app.evaluate(() => globalThis.__qaMocks.confirmations.at(-1));
    assert.match(preview.title, /恢复前核对/);
    assert.equal(preview.buttons[preview.defaultId], '取消');
    assert.deepEqual(await read(), current, '取消恢复必须完整保留状态');
    await resize(1020, 680);
    await nav('品牌');
    await btn('品牌管理').click();
    await shot('12-small');
    await nav('设置');
    await btn('库存与扫码').click();
    await shot('13-general-small');
    const threshold = p.getByRole('slider', { name: '低库存阈值' });
    await threshold.press('ArrowRight');
    await p.waitForFunction(() =>
      window.bambuApi.getState().then((s) => s.settings.lowStockThresholdG === 350),
    );
    const bar = await threshold.boundingBox();
    await p.mouse.move(bar.x + bar.width * 0.32, bar.y + bar.height / 2);
    await p.mouse.down();
    await p.mouse.move(bar.x + bar.width * 0.85, bar.y + bar.height / 2, { steps: 6 });
    await p.mouse.up();
    await p.waitForFunction(() =>
      window.bambuApi.getState().then((s) => s.settings.lowStockThresholdG >= 800),
    );
    await btn('补充装').click();
    await btn('编辑低库存阈值').click();
    const grams = p.getByLabel('低库存阈值（克）', { exact: true });
    await grams.fill('277');
    await grams.press('Enter');
    assert.equal(await grams.getAttribute('aria-invalid'), 'true');
    await grams.fill('450');
    await grams.press('Enter');
    await p.waitForFunction(() =>
      window.bambuApi.getState().then((s) => s.settings.lowStockThresholdG === 450),
    );
    assert.equal(await threshold.inputValue(), '450');
    await nav('收纳');
    await destination.selectOption('1号防潮箱');
    await p.waitForFunction(() =>
      window.bambuApi
        .getState()
        .then(
          (s) => s.settings.defaultScanFormat === 'refill' && s.settings.defaultScanLocation === '1号防潮箱',
        ),
    );
    assert.deepEqual((await read()).spools, original.spools);
    await nav('收纳');
    await shot('14-places-small');
    await nav('设置');
    await btn('数据与备份').click();
    await shot('15-data-small');
    const blocked = await p.evaluate(() => window.bambuApi.deleteBrand('lanbo'));
    assert.equal(blocked.ok, false);
    await p.evaluate(async () => {
      const api = window.bambuApi;
      const state = await api.getState();
      for (const sp of state.spools.filter((s) => s.location === '1号防潮箱')) {
        await api.updateSpool(sp.id, { status: 'empty' });
      }
    });
    await p.reload();
    await nav('收纳');
    assert.equal(await p.getByRole('button', { name: /，1号防潮箱$/ }).count(), 3);
    await destination.selectOption('未分配');
    await chosen('未分配');
    assert.equal(await btn('删除位置 1号防潮箱').count(), 0);
    await btn('重命名 1号防潮箱').click();
    await nameInput.fill('仅有用完记录的箱子');
    await nameInput.press('Enter');
    await btn('重命名 仅有用完记录的箱子').waitFor();
    assert.equal(
      (await read()).spools.filter((s) => s.location === '仅有用完记录的箱子' && s.status === 'empty').length,
      3,
    );
    await settle();
    await shot('16-empty-history');
    assert.deepEqual(errors, []);
    await verifyRuntimeIsolation(app, p, root);
    console.log('SETTINGS PASS');
  } finally {
    await closeApp(app);
    safeRmDir(root);
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
