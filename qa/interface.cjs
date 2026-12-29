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
  buildColoredThreeMf,
  queueOpenDialog,
} = require('./helpers.cjs');

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-visual-'));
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
    await shot('01-start');
    await btn('先看示例').click();
    await btn('清掉示例').waitFor();
    await p.locator('.toasts > div').first().waitFor({ state: 'hidden' });
    await shot('02-flow');
    await btn('色墙').click();
    await shot('03-wall', 1300);
    await btn('流转').click();
    await p.waitForTimeout(820);
    await p.locator('main h1').click({ force: true });
    await p.keyboard.press('Enter');
    await p.getByLabel('剩余克重').waitFor();
    await shot('04-detail');
    const grams = p.getByLabel('剩余克重');
    const oldValue = Number(await grams.inputValue());
    await grams.fill(String(Math.max(1, oldValue - 5)));
    await grams.press('Enter');
    await p.getByText(/手工校正 · /).waitFor();
    await shot('04-source');
    await btn('更换颜色').click();
    await shot('04-recolor');
    await p.keyboard.press('Escape');
    await resize(1020, 680);
    await shot('05-small-detail');
    await btn('关闭').click();
    await shot('05-small-flow');
    await btn('列表').click();
    await shot('05-small-list');
    await btn('流转').click();
    await nav('收纳');
    await shot('06-small-storage');
    await resize(1320, 860);
    await shot('07-storage');
    await nav('品牌');
    await p.locator('[data-spec]').nth(2).click();
    await shot('08-catalog');
    await btn('品牌管理').click();
    await btn('添加品牌').click();
    await shot('08-brand');
    await p.keyboard.press('Escape');
    await btn('返回色卡').click();
    await resize(1020, 680);
    await shot('09-small-catalog');
    const named = btn('显示色名和色号');
    await named.click();
    const namedChip = p.locator('[data-spec="bambu-10501"]');
    await namedChip.click();
    assert.match(await namedChip.innerText(), /10501/);
    await p.locator('[data-spec="bambu-11101"]').hover();
    await p.getByText('预览中，点选色卡后可入库').waitFor();
    assert.equal(await p.locator('[data-selected-color]').getAttribute('data-selected-color'), 'bambu-10501');
    await shot('09-named');
    await nav('库存');
    await nav('品牌');
    assert.equal(await named.getAttribute('aria-pressed'), 'true');
    await named.click();
    await btn('自定义颜色').click();
    await shot('10-edit');
    await p.keyboard.press('Escape');
    await resize(1320, 860);
    await nav('配色');
    await shot('11-model-start');
    const model = path.join(root, '配色测试.3mf');
    buildColoredThreeMf(model);
    await queueOpenDialog(app, [model]);
    await btn('打开 .3mf 模型').click();
    await btn('导出 .3mf').waitFor();
    await p.locator('.toasts > div').first().waitFor({ state: 'hidden' });
    await shot('12-model');
    await p
      .getByRole('button', { name: /为 .* 换一个颜色/ })
      .first()
      .click();
    await shot('12-picker');
    await p.keyboard.press('Escape');
    await nav('打印机');
    await shot('13-ams');
    await btn('连接打印机').click();
    await p.getByRole('dialog', { name: '连接打印机' }).waitFor();
    await shot('13-config');
    await p.keyboard.press('Escape');
    // 使用已载入的示例料卷构造状态事件，不连接设备。
    const state = await p.evaluate(() => window.bambuApi.getState());
    const stock = state.spools.find((sp) => sp.status === 'in_ams');
    const variant = state.specs.find((spec) => spec.id === stock.specId);
    const trays = [0, 1, 2, 3].map((trayId) => ({
      amsId: 0,
      trayId,
      slotLabel: 'AMS 槽位 ' + (trayId + 1),
      reportedAt: new Date().toISOString(),
      trayColorHex: variant.colorHex,
      trayType: trayId < 2 ? variant.material : '',
      traySubBrands: '',
      hasValidUuid: trayId === 0,
      isActive: trayId === 0,
      matchedSpecId: trayId === 0 ? variant.id : undefined,
      matchedSpoolId: trayId === 0 ? stock.id : undefined,
      remainPct: trayId === 0 ? 58 : -1,
      weightG: 1000,
    }));
    const status = {
      printerNo: 1,
      connectionState: 'connected',
      amsUnits: [{ id: 0, humidityLevel: 3, trays }],
      gcodeState: 'RUNNING',
      progressPct: 37,
      subtaskName: '模拟打印任务',
    };
    const send = (event) =>
      app.evaluate(
        ({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send('bambu:event', event),
        event,
      );
    await send({ type: 'printer_status', status });
    await p.getByText('37%', { exact: true }).waitFor();
    await p.getByText('设备设置 ' + variant.material, { exact: true }).waitFor();
    const unmeasured = p.getByRole('button', { name: /槽位 2 未关联，设备设置/ });
    await unmeasured.waitFor();
    assert.equal(await unmeasured.locator('.spool').count(), 0);
    await p.getByText('580 g', { exact: true }).waitFor();
    await p.getByText(/设备估算 · \d{2}:\d{2}/).waitFor();
    assert.equal(await p.getByText('空槽', { exact: true }).count(), 2);
    await shot('13-live');
    await btn('关联库存里的一卷').click();
    await shot('13-link');
    await p.keyboard.press('Escape');
    await send({ type: 'printer_status', status: { ...status, connectionState: 'disconnected' } });
    await p.getByText('离线', { exact: true }).waitFor();
    assert.equal(await p.getByText('37%', { exact: true }).count(), 0);
    await shot('13-offline');
    await nav('设置');
    await shot('14-settings');
    await btn('数据与备份').click();
    await btn('从备份恢复').click();
    await shot('15-restore');
    await p.keyboard.press('Escape');
    await btn('数据来源和许可').scrollIntoViewIfNeeded();
    await shot('16-bottom');
    await nav('品牌');
    await p.keyboard.press('Meta+k');
    await p.locator('input[aria-label="色号或颜色名"]').fill('10100');
    await shot('17-quick');
    await p.keyboard.press('Escape');
    await nav('库存');
    await p.getByPlaceholder('颜色、色号、位置').fill('nohits');
    await shot('18-filter');
    await btn('清除筛选').click();
    await nav('品牌');
    const original = p.locator('[data-spec="bambu-10501"]');
    await original.click();
    await btn('只看红/粉').click();
    assert.equal(await original.count(), 0);
    const selected = p.locator('[data-spec][aria-pressed=true]');
    const newId = await selected.getAttribute('data-spec');
    assert.ok(newId && newId !== 'bambu-10501');
    const side = p.locator('main aside');
    const expected = state.specs.find((s) => s.id === newId);
    await side.getByText(expected.colorName, { exact: true }).waitFor();
    await shot('19-switch');
    await side.getByRole('button', { name: /带料盘/ }).click();
    await p.waitForFunction(
      (n) => window.bambuApi.getState().then((s) => s.spools.length === n),
      state.spools.length + 1,
    );
    await p.getByText(/只显示实际库存，已隐藏/).waitFor();
    const current = await p.evaluate(() => window.bambuApi.getState());
    assert.ok(current.spools.every((s) => s.status !== 'in_ams'));
    assert.equal(current.spools.find((sp) => !state.spools.some((old) => old.id === sp.id)).specId, newId);
    await side.getByRole('button', { name: /补充装/ }).click();
    const more = p.getByRole('button', { name: '另 1 条' });
    await more.waitFor();
    const assertClearGrid = async () => {
      const grid = await p.locator('[data-catalog-grid]').boundingBox();
      const receipt = await p.locator('.toasts > div').first().boundingBox();
      assert.ok(grid.y + grid.height <= receipt.y + 1, '叠放及展开的回执不能遮挡色卡');
    };
    await shot('20-receipt', 260);
    await assertClearGrid();
    await more.click();
    await assertClearGrid();
    await p.locator('.toasts button').filter({ hasText: '撤销' }).first().click();
    await p.waitForFunction(
      (n) => window.bambuApi.getState().then((s) => s.spools.length === n),
      state.spools.length + 1,
    );
    assert.equal((await p.evaluate(() => window.bambuApi.getState())).spools[0].format, 'refill');
    await p.locator('.toasts button').filter({ hasText: '撤销' }).click();
    await p.waitForFunction(
      (n) => window.bambuApi.getState().then((s) => s.spools.length === n),
      state.spools.length,
    );
    await p.getByText(/正在体验 .* 卷示例/).waitFor();
    await send({ type: 'scan_unbound', code: 'TEST-BARCODE', state });
    await p.getByRole('heading', { name: '绑定条码' }).waitFor();
    await shot('21-barcode');
    await btn('跳过').click();
    await verifyRuntimeIsolation(app, p, root);
    assert.deepEqual(errors, []);
    console.log('UI PASS');
  } finally {
    await closeApp(app);
    safeRmDir(root);
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
