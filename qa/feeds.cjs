'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dragSpool, installMainProcessMocks, queueOpenDialog } = require('./helpers.cjs');
module.exports = async ({
  phonePage: m,
  desktopPage: d,
  electronApp: app,
  takeShot,
  getDesktopState,
  waitForSpoolCount,
  assertNoOverflow,
}) => {
  m.setDefaultTimeout(5500);
  d.setDefaultTimeout(5500);
  const errors = [];
  for (const p of [m, d]) p.on('pageerror', (e) => errors.push(e.message));
  const btn = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' });
  const nav = (name) => btn(d.locator('aside nav'), name).click();
  const state = () => getDesktopState(d);
  const shot = async (p, name) => {
    await assertNoOverflow(p, name);
    await takeShot(p, name + '.png');
  };
  const wait = async (name, check) => {
    for (let i = 0; i < 40; i++) {
      if (check(await state())) return;
      await d.waitForTimeout(80);
    }
    throw Error('timeout ' + name);
  };
  const ext = '外挂料架 · 1号机';
  const extSection = d.getByRole('region', { name: '外挂料架' });
  const mobileDialog = m.getByRole('dialog');
  const mobileExt = () => btn(mobileDialog, /^外挂料架/).first();
  const dialog = d.getByRole('dialog');
  await d.evaluate(async () => {
    const api = window.bambuApi;
    const a = await api.addSpec({
      brandId: 'esun',
      material: 'PETG',
      series: 'PETG-CF',
      colorName: '碳纤黑',
      colorHex: '#181818',
      netWeightG: 1000,
    });
    await api.addSpool({ specId: a.spec.id, status: 'opened', remainingG: 880, location: '未分配' });
    await api.addSpool({ specId: 'bambu-10501', status: 'in_ams', location: 'AMS 槽位 3', remainingG: 421 });
  });
  await d.reload();
  await nav('打印机');
  await btn(extSection, '关联库存').click();
  await btn(dialog, /碳纤黑/).click();
  await btn(dialog, '确认关联').click();
  await extSection.getByText(/PETG-CF/).waitFor();
  await shot(d, '02-电脑打印机');
  // 模拟只上报 1、3、4 号槽，且返回顺序与物理槽号不同。
  const before = (await state()).spools;
  const win = await app.browserWindow(d);
  const report = (amsUnits) =>
    win.evaluate(
      (w, units) =>
        w.webContents.send('bambu:event', {
          type: 'printer_status',
          status: {
            printerNo: 1,
            connectionState: units.length ? 'connected' : 'disconnected',
            amsUnits: units,
          },
        }),
      amsUnits,
    );
  const slots = d.locator('button[aria-label^="AMS 槽位 "]');
  const slotNumbers = () => slots.evaluateAll((nodes) => nodes.map((n) => Number(n.ariaLabel.split(' ')[2])));
  assert.deepEqual(await slotNumbers(), [1, 2, 3, 4]);
  const trays = [3, 0, 2].map((trayId) => ({
    amsId: 0,
    trayId,
    slotLabel: 'AMS 槽位 ' + (trayId + 1),
    trayType: trayId === 3 ? 'PETG' : 'PLA',
    trayColorHex: trayId === 3 ? '#398cde' : '#ffab33',
    hasValidUuid: trayId !== 2,
    weightG: 1000,
    remainPct: trayId === 0 ? 58 : 75,
    matchedSpoolId: trayId === 2 ? before.find((s) => s.location === 'AMS 槽位 3').id : undefined,
  }));
  await report([{ id: 0, humidityLevel: 3, trays }]);
  await d.getByText('580 g', { exact: true }).waitFor();
  assert.deepEqual(await slotNumbers(), [1, 2, 3, 4]);
  assert.ok(await btn(d, 'AMS 槽位 2 空槽').isDisabled());
  assert.match(await slots.nth(2).getAttribute('aria-label'), /421 g$/);
  assert.match(await slots.nth(3).getAttribute('aria-label'), /PETG，750 g$/);
  await shot(d, '02a-AMS二号空槽');
  await report([
    { id: 0, humidityLevel: 3, trays: [] },
    { id: 1, humidityLevel: 2, trays: [] },
  ]);
  await btn(d, 'AMS 2 槽位 4 空槽').waitFor();
  assert.equal(await d.getByText('空槽', { exact: true }).count(), 8);
  await report([]);
  await d.getByText('离线', { exact: true }).waitFor();
  assert.deepEqual((await state()).spools, before);
  const mounted = (await state()).spools.find((s) => s.externalFeed);
  assert.equal(mounted.location, ext);
  assert.equal(mounted.remainingG, 880);
  await nav('收纳');
  await btn(d, /在机.*2/).click();
  await btn(d, '外挂').click();
  assert.equal(await d.locator('[data-feed] [draggable=true]').count(), 1);
  await btn(d, '全部').click();
  await shot(d, '03-收纳');
  await dragSpool(d, d.locator('[data-feed^=外挂] button'), d.locator('[data-location="2号防潮箱"]'));
  await wait('drag', (s) => s.spools.find((x) => x.id === mounted.id).location === '2号防潮箱');
  await btn(d, '撤销').last().click();
  await wait('undo', (s) => s.spools.some((x) => x.externalFeed));
  await nav('打印机');
  await btn(m, '手动录入').click();
  await m.getByLabel('搜索耗材').fill('G021');
  await btn(mobileDialog, /^直接入库 1 卷/)
    .first()
    .click();
  const after = await waitForSpoolCount(d, 3, 5000);
  const fresh = after.spools[0];
  await btn(mobileDialog, '关闭').click();
  await btn(m, '放入打印机').waitFor();
  await shot(m, '04-手机入库');
  await btn(m, '放入打印机').click();
  await mobileExt().waitFor();
  await shot(m, '05-选择打印机');
  await mobileExt().click();
  await mobileDialog.getByLabel('取下后放到').selectOption({ label: '1号防潮箱' });
  await mobileDialog.getByLabel('料卷放在').selectOption('2号防潮箱');
  await shot(m, '06-手机换卷');
  await btn(mobileDialog, '确认更换').click();
  await mobileDialog.waitFor({ state: 'hidden' });
  await wait(
    'mobile replace',
    (s) => s.spools.find((x) => x.id === fresh.id).externalFeed?.sourceLocation === '2号防潮箱',
  );
  await extSection.getByText(/2号防潮箱供料/).waitFor();
  assert.equal((await state()).spools.find((x) => x.id === mounted.id).location, '1号防潮箱');
  assert.equal(await btn(m, '撤销').count(), 0);
  await btn(m, '打印机').click();
  await mobileExt().waitFor();
  await shot(m, '07-手机打印机');
  await btn(mobileDialog, '取下').last().click();
  assert.equal(await mobileDialog.getByLabel('取下后放到').inputValue(), '2号防潮箱');
  await mobileDialog.getByLabel('取下后放到').selectOption('耗材货架');
  await btn(mobileDialog, '确认取下').click();
  await btn(extSection, '关联库存').waitFor();
  await btn(m, '选择收纳位置').click();
  await btn(mobileDialog, '1号防潮箱').click();
  await btn(mobileDialog, '确认移动').click();
  await wait('move shelf', (s) => s.spools.find((x) => x.id === fresh.id).location === '1号防潮箱');
  await btn(m, '放入打印机').click();
  await mobileExt().click();
  await btn(mobileDialog, '确认关联').waitFor();
  await btn(extSection, '关联库存').click();
  await btn(dialog, /碳纤黑/).click();
  await btn(dialog, '确认关联').click();
  await extSection.getByText(/PETG-CF/).waitFor();
  await btn(mobileDialog, '确认关联').click();
  await mobileDialog.getByText(/已变更/).waitFor();
  assert.equal((await state()).spools.find((x) => x.externalFeed).id, mounted.id);
  await btn(mobileDialog, '关闭').click();
  await btn(extSection, '取下').click();
  await dialog.getByLabel('取下后放到').selectOption('耗材货架');
  await btn(dialog, '确认取下').click();
  await btn(extSection, '关联库存').waitFor();
  await btn(m, '打印机').click();
  await mobileExt().click();
  await btn(mobileDialog, /碳纤黑/).click();
  await btn(mobileDialog, '确认关联').click();
  await extSection.getByText(/PETG-CF/).waitFor();
  const final = await state();
  assert.equal(final.spools.length, 3);
  assert.equal(final.spools.filter((s) => s.externalFeed).length, 1);
  assert.equal(final.spools.find((s) => s.externalFeed).remainingG, 880);
  assert.equal(final.spools.find((s) => s.location === 'AMS 槽位 3').remainingG, 421);
  await m.getByRole('tab', { name: '查库存' }).click();
  await m.getByRole('tab', { name: '查库存', selected: true }).waitFor();
  assert.equal(await btn(m, '打印机').count(), 0);
  await d.reload();
  await nav('打印机');
  await extSection.getByText(/PETG-CF/).waitFor();
  // 打印时 2 号为旧的设备设置、4 号只报状态。先手工登记两卷有历史标签的料。
  await d.evaluate(async () => {
    const api = window.bambuApi;
    for (const [code, remainingG, location] of [
      ['11101', 200, 'AMS 槽位 1'],
      ['10400', 370, 'AMS 槽位 4'],
      ['10200', 500, '未分配'],
      ['16401', 1000, '未分配'],
    ]) {
      const next = await api.addSpool({
        specId: 'bambu-' + code,
        remainingG,
        location,
        status: location === '未分配' ? 'opened' : 'in_ams',
      });
      const roll = next.spools.find((s) => s.specId === 'bambu-' + code);
      if (roll.trayUuid) throw new Error('新建卷不应有设备标记');
    }
  });
  // 渲染进程不能伪造 RFID。用隔离的旧版备份模拟历史上机记录，经过正式的导入和确认流程。
  const dir = await app.evaluate(({ app }) => app.getPath('userData'));
  assert.ok(
    fs.realpathSync(dir).startsWith(fs.realpathSync(os.tmpdir()) + path.sep + 'bambuman-qa-phone-ud-'),
  );
  const backup = JSON.parse(fs.readFileSync(path.join(dir, 'user-data.json'), 'utf8'));
  for (const roll of backup.spools.slice(0, 4)) roll.trayUuid = 'MOCK-' + roll.id;
  const imported = path.join(dir, 'historical-rolls.json');
  fs.writeFileSync(imported, JSON.stringify(backup), { mode: 0o600 });
  await installMainProcessMocks(app);
  await queueOpenDialog(app, imported);
  await app.evaluate(() => globalThis.__qaMocks.confirmQueue.push(1));
  const result = await d.evaluate(() => window.bambuApi.importJson('replace'));
  assert.ok(result.ok, result.error);
  assert.equal(result.state.spools.filter((s) => s.trayUuid?.startsWith('MOCK-')).length, 4);
  await d.reload();
  await nav('打印机');
  const pending = async () => {
    const db = await state();
    const trays = [0, 1, 2, 3].map((trayId) => {
      const slotLabel = 'AMS 槽位 ' + (trayId + 1);
      const s = db.spools.find((s) => s.location === slotLabel);
      return {
        amsId: 0,
        trayId,
        slotLabel,
        matchedSpoolId: s?.id,
        trayType: ['PLA', 'PETG-CF', 'PLA', ''][trayId],
        trayColorHex: '#141414',
        unidentified: trayId === 3,
        hasValidUuid: trayId === 0 || trayId === 2,
        remainPct: -1,
        isActive: trayId === 0,
      };
    });
    const status = {
      printerNo: 1,
      connectionState: 'connected',
      gcodeState: 'RUNNING',
      progressPct: 12,
      activeTrayGlobalIdx: 0,
      amsUnits: [{ id: 0, humidityLevel: 3, trays }],
    };
    await win.evaluate(
      (w, status) => w.webContents.send('bambu:event', { type: 'printer_status', status }),
      status,
    );
    await d.getByText('12%', { exact: true }).waitFor();
  };
  await pending();
  await btn(d, /AMS 槽位 2 未关联，设备设置 PETG-CF/).waitFor();
  await shot(d, '08-设备设置未关联');
  await nav('收纳');
  const tile = (n) => d.locator('[data-feed="AMS 槽位 ' + n + '"]');
  await tile(2).getByText('设备设置 PETG-CF', { exact: true }).waitFor();
  assert.equal(await tile(2).locator('[draggable=true]').count(), 0);
  await nav(/^打印机/);
  await btn(d, /AMS 槽位 2 未关联/).click();
  await btn(dialog, /红色.*PLA Basic/).click();
  await wait('red', (s) => s.spools.some((x) => x.specId === 'bambu-10200' && x.location === 'AMS 槽位 2'));
  await pending();
  await btn(d, /AMS 槽位 2 红色，500 g/).waitFor();
  await btn(d, '换一卷关联').last().click();
  await btn(dialog, /橙黄色.*PLA Lite/).click();
  await btn(dialog, '确认更换').click();
  await wait('orange', (s) =>
    s.spools.some((x) => x.specId === 'bambu-16401' && x.location === 'AMS 槽位 4'),
  );
  await pending();
  await btn(d, /AMS 槽位 4 橙黄色，1 kg/).waitFor();
  assert.equal(await d.getByText('手动登记 · 待识别', { exact: true }).count(), 2);
  await shot(d, '09-打印中换卷');
  await nav('收纳');
  await tile(2).getByText('红色', { exact: true }).waitFor();
  await tile(4).getByText('橙黄色', { exact: true }).waitFor();
  assert.equal(await d.getByText('手动登记 · 待识别', { exact: true }).count(), 2);
  await shot(d, '10-换卷后收纳');
  const swapped = await state();
  assert.equal(swapped.spools.find((s) => s.specId === 'bambu-10400').location, '未分配');
  assert.deepEqual(
    JSON.parse(JSON.stringify(swapped.spools.find((s) => s.externalFeed))),
    JSON.parse(JSON.stringify(final.spools.find((s) => s.externalFeed))),
  );
  assert.deepEqual(errors, []);
  console.log(
    'FEEDS PASS: four trays, filtering, drag, undo, mobile replacement, conflict, remount, reload, AMS 2/4 replacements',
  );
};
