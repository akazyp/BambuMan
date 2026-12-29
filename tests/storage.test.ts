import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, printer } from './fixture';
import { printerProfiles } from '../src/shared/printers';
import { DatabaseSync } from 'node:sqlite';

test('不完整、异源、未来版本和交叉引用错误的备份不改变内存或磁盘', (t) => {
  const { data, file } = fixture(t);
  const db = data();
  const spec = db.addSpec({
    brandId: 'esun',
    material: 'PLA',
    series: 'PLA',
    colorName: '测试',
    colorHex: '#112233',
  }).spec;
  db.quickAddBySpecId(spec.id, { count: 2 });
  const original = fs.readFileSync(file(), 'utf8');
  const baseline = JSON.parse(db.exportJson());
  const existing = db.getState().spools;
  for (const change of [
    () => ({ app: 'Other', schemaVersion: 88, spools: [] }),
    () => ({ spools: [] }),
    () => ({ ...baseline, app: 'Other' }),
    () => ({ ...baseline, schemaVersion: 3 }),
    () => ({ ...baseline, customSpecs: undefined }),
    () => ({ ...baseline, spools: [baseline.spools[0], baseline.spools[0]] }),
    () => ({ ...baseline, customSpecs: [...baseline.customSpecs, ...baseline.customSpecs] }),
    () => ({ ...baseline, customSpecs: [{ ...spec, brandId: 'missing' }] }),
    () => ({ ...baseline, barcodes: { missing: ['x'] } }),
    () => ({
      ...baseline,
      spools: baseline.spools.map((sp: object) => ({ ...sp, status: 'in_ams', location: 'AMS 槽位 1' })),
    }),
    ...[
      { remainingG: -1 },
      { remainingG: null },
      { initialWeightG: 0 },
      { specId: 'missing' },
      { status: 'unknown' },
      { location: 'AMS 槽位 3' },
      { amsSlot: { printerNo: 2, amsId: 0, trayId: 1 } },
      { price: -3 },
    ].map((patch) => () => ({ ...baseline, spools: [{ ...baseline.spools[0], ...patch }] })),
  ]) {
    const result = db.importJson(JSON.stringify(change()), 'replace');
    assert.equal(result.ok, false);
    assert.equal(fs.readFileSync(file(), 'utf8'), original);
    assert.deepEqual(db.getState().spools, existing);
  }
  assert.ok(db.importJson(original, 'replace').ok);
  assert.ok(db.importJson(JSON.stringify(db.getState()), 'replace').ok);
});

test('空电脑逆序配对、重启和部分配对都跟随备份序列号，已有设备不会被占用', (t) => {
  const { data } = fixture(t);
  const source = data('src');
  const a = printer('TESTA', 1),
    b = printer('TESTB', 2),
    c = printer('TESTC', 3);
  source.savePrinter(a);
  source.savePrinter(b);
  const spec = source.addSpec({
    brandId: 'esun',
    material: 'PLA',
    series: 'PLA',
    colorName: '测试',
    colorHex: '#112233',
  }).spec;
  for (const [i, slot] of ['AMS 槽位 1', 'AMS 槽位 1 · 2号机'].entries()) {
    const sp = source.quickAddBySpecId(spec.id).spools[0];
    source.assignSpoolToAmsSlot(sp.id, slot);
    source.deductThirdPartyPrintUsage({
      jobKey: 'abc',
      subtaskName: '测试',
      printerNo: i + 1,
      usageBySlotLabel: new Map([[slot, 100 * (i + 1)]]),
    });
  }
  const backup = source.exportJson();
  assert.ok(!backup.includes('fixture-only'));
  assert.ok(data().importJson(backup, 'replace').ok);
  assert.equal(data().savePrinter(b).printerNo, 2);
  assert.deepEqual(
    printerProfiles(data().getState().settings).map((p) => p.printerNo),
    [2],
  );
  assert.equal(data().savePrinter(c).printerNo, 3);
  assert.equal(data().savePrinter(a).printerNo, 1);
  assert.deepEqual(
    data()
      .getState()
      .spools.map((s) => [s.amsSlot?.printerNo, s.remainingG]),
    [
      [2, 800],
      [1, 900],
    ],
  );
  const partial = data('partial');
  partial.savePrinter(b);
  assert.ok(partial.importJson(backup, 'replace').ok);
  assert.equal(partial.savePrinter(a).printerNo, 2);
  assert.deepEqual(
    partial.getState().printDeductions?.map((d) => [d.printerNo, d.items[0].afterG]),
    [
      [1, 800],
      [2, 900],
    ],
  );
  assert.deepEqual(
    partial.getState().spools.map((s) => [s.amsSlot?.printerNo, s.remainingG]),
    [
      [1, 800],
      [2, 900],
    ],
  );
});

test('迟到的旧快照不能吃掉扣料或设置，冲突后重新读盘', (t) => {
  const { data } = fixture(t);
  const first = data();
  const [sp] = first.quickAddBySpecId(first.getState().specs[0].id).spools;
  const stale = data();
  first.updateSpool(sp.id, { remainingG: 510 });
  assert.throws(() => stale.updateSettings({ scanMode: 'lookup' }), /已变更|已更新/);
  assert.equal(data().getState().spools[0].remainingG, 510);
  assert.equal(stale.getState().spools[0].remainingG, 510);
  stale.updateSettings({ scanMode: 'lookup' });
  assert.equal(data().getState().settings.scanMode, 'lookup');
});

test('其他进程占用写锁时不覆盖，释放后可以继续', (t) => {
  const { data, file } = fixture(t);
  const db = data();
  const lock = new DatabaseSync(path.join(path.dirname(file()), 'inventory-write.sqlite'));
  lock.exec('BEGIN EXCLUSIVE');
  try {
    assert.throws(() => db.updateSettings({ scanMode: 'lookup' }), /写入|繁忙/);
  } finally {
    lock.close();
  }
  assert.equal(db.getState().settings.scanMode, 'add');
  db.updateSettings({ scanMode: 'lookup' });
  assert.equal(data().getState().settings.scanMode, 'lookup');
});

test('恢复预览是只读的，预览后库存被改动必须重新选择，成功后有可用的回滚文件', (t) => {
  const { data, file } = fixture(t);
  const db = data();
  const backup = db.exportJson();
  const p = db.prepareRestore(backup);
  const [sp] = db.quickAddBySpecId(db.getState().specs[0].id).spools;
  assert.throws(() => p.apply(), /已变更/);
  const next = db.prepareRestore(backup);
  assert.equal(next.before.spools, 1);
  assert.equal(next.after.spools, 0);
  assert.equal(data().getState().spools[0].id, sp.id);
  const result = next.apply();
  assert.equal(result.state.spools.length, 0);
  const snapshot = path.join(path.dirname(file()), 'backups', result.snapshot!);
  assert.equal(JSON.parse(fs.readFileSync(snapshot, 'utf8')).spools[0].id, sp.id);
  assert.throws(() => next.apply());
});

test('新版文件保持原样，不能作为损坏文件重建为空库存', (t) => {
  const { data, file } = fixture(t);
  const original = { ...JSON.parse(data().exportJson()), schemaVersion: 99 };
  fs.writeFileSync(file(), JSON.stringify(original));
  assert.throws(() => data(), /版本/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file(), 'utf8')), original);
});

test('桌面等待与本次接管匹配的后台确认，超时放弃接管且保留数据', async (t) => {
  const { spawn } = await import('node:child_process');
  const { SyncManager } = await import('../electron/syncManager');
  const { dir } = fixture(t);
  const child = spawn(process.execPath, [
    '-e',
    "process.on('SIGUSR1',()=>{});setInterval(()=>{},5000);console.log('ready')",
  ]);
  t.after(() => {
    child.kill();
  });
  await once(child.stdout, 'data');
  fs.writeFileSync(path.join(dir, 'sync-daemon.pid'), JSON.stringify({ pid: child.pid }));
  fs.writeFileSync(
    path.join(dir, 'sync-daemon-state.json'),
    JSON.stringify({
      pid: child.pid,
      pausedByDesktop: true,
      running: true,
      pausedFor: 'old-claim',
      updatedAt: new Date(0).toISOString(),
    }),
  );
  const manager = new SyncManager({ userDataDir: dir });
  await assert.rejects(manager.claimDesktopLock(160), /还没有交还/);
  assert.ok(!fs.existsSync(path.join(dir, 'desktop-active.lock')));
  assert.ok(!fs.existsSync(path.join(dir, 'user-data.json')));
});

test('通用位置设置拒绝删除系统位置及通过全角或空格伪装系统和现有位置', (t) => {
  const { data } = fixture(t);
  const db = data();
  const { locations } = db.getSettings();
  for (const attempt of [
    locations.filter((n) => n !== '未分配'),
    locations.filter((n) => n !== 'AMS 槽位 1'),
    [...locations, 'ＡＭＳ 槽位 5'],
    [...locations, 'AMS 2 槽位 1 · 7号机'],
    [...locations, 'Ａ　Ｂ', 'a  b'],
    [...locations, '１号防潮箱'],
    [...locations, '新建\n位置'],
  ]) {
    assert.throws(() => db.updateSettings({ locations: attempt }), /位置|同名|系统/);
    assert.deepEqual(db.getSettings().locations, locations);
  }
  const next = [...locations, '收纳盒'];
  assert.deepEqual(db.updateSettings({ locations: next }).settings.locations, next);
});

test('旧库存只载入模式中定义的字段，保留本地设备信息和业务属性', (t) => {
  const { data, file } = fixture(t);
  const db = data();
  db.savePrinter(printer('TESTDEVICE', 1));
  db.quickAddBySpecId(db.getState().specs[0].id, { count: 1 });
  const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
  raw.settings.printer.obsolete = 'private-local-only';
  raw.settings.unusedToken = 'private-local-only';
  raw.spools[0].legacyExtra = 'private-local-only';
  raw.specs = [{ id: 'fake', brandId: 'missing', isBuiltin: false }];
  fs.writeFileSync(file(), JSON.stringify(raw));
  const clean = data();
  assert.equal(clean.getSettings().printer?.accessCode, 'fixture-only');
  assert.deepEqual(clean.getState().spools, JSON.parse(JSON.stringify(db.getState().spools)));
  assert.doesNotMatch(JSON.stringify(clean.getState()), /private-local-only|fixture-only/);
  assert.doesNotMatch(clean.exportJson(), /private-local-only|fixture-only/);
});

test('模式版本只随已提交的模式切换变化，事务失败保留原模式和回执版本', (t) => {
  const { data } = fixture(t);
  const db = data();
  const first = db.scanEpoch;
  assert.equal(db.scanMode, 'add');
  db.quickAddBySpecId('bambu-10501');
  assert.equal(db.scanEpoch, first);
  assert.throws(
    () =>
      db.transaction(() => {
        db.updateSettings({ scanMode: 'lookup' });
        throw new Error('取消这次操作');
      }),
    /取消这次操作/,
  );
  assert.equal(db.scanMode, 'add');
  assert.equal(db.scanEpoch, first);
  db.transaction(() => db.updateSettings({ scanMode: 'lookup' }));
  const second = db.scanEpoch;
  assert.notEqual(second, first);
  assert.equal(data().scanMode, 'lookup');
  db.updateSettings({ scanMode: 'lookup' });
  assert.equal(db.scanEpoch, second);
  db.updateSettings({ scanMode: 'add' });
  assert.notEqual(db.scanEpoch, second);
});
