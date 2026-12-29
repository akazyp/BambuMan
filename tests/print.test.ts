import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, printer } from './fixture';
import { BambuPrinterService } from '../electron/bambuMqtt';
import { parseSliceInfoWeights } from '../electron/threemf';
import type { FetchSliceInfoResult } from '../electron/bambuFtps';

const basic = {
  id: '0',
  tray_type: 'PLA',
  tray_sub_brands: 'Generic PLA',
  tray_color: '111111FF',
  remain: -1,
};
function job(
  t: TestContext,
  slice: () => Promise<FetchSliceInfoResult> = async () => ({ ok: true, weights: new Map([[1, 20]]) }),
) {
  const { data } = fixture(t);
  const db = data();
  const cfg = { ...printer('LOCAL1', 1), autoDeductThirdPartyOnFinish: true };
  db.savePrinter(cfg);
  const spec = db.addSpec({
    brandId: 'esun',
    series: 'PLA',
    material: 'PLA',
    colorName: '黑',
    colorHex: '#111111',
    netWeightG: 1000,
  }).spec;
  const [a, b] = db.quickAddBySpecId(spec.id, { count: 2, status: 'opened' }).spools;
  const service = new BambuPrinterService({ db, onEvent: () => {}, readSlice: slice });
  service['currentConfig'] = cfg;
  service['status'].connectionState = 'connected';
  const place = (id: string, replaceId?: string) =>
    db.moveSpool({ spoolId: id, location: 'AMS 槽位 1', updatedAt: db.getSpool(id)!.updatedAt, replaceId }, [
      service.getStatus(),
    ]);
  place(a.id);
  const report = (print: object) => service['handleReportMessage'](JSON.stringify({ print }));
  const start = {
    gcode_state: 'RUNNING',
    task_id: 'task1',
    subtask_name: 'demo',
    ams_mapping: [0],
    ams: { tray_now: '0', ams: [{ id: '0', tray: [basic] }] },
  };
  report(start);
  const finish = async (extra = {}) => {
    report({ gcode_state: 'FINISH', ...extra });
    await new Promise((r) => setImmediate(r));
  };
  const grams = () => [a, b].map((s) => data().getSpool(s.id)?.remainingG);
  return { db, data, report, start, finish, place, a, b, grams, service };
}

test('打印任务按设备、任务、子任务去重，同一任务下不同子任务分别记账', async (t) => {
  const { db, report, start, finish, grams } = job(t);
  report({ subtask_id: '1' });
  await finish();
  assert.deepEqual(grams(), [980, 1000]);
  report({ ...start, subtask_id: '1' });
  await finish();
  assert.deepEqual(grams(), [980, 1000]);
  report({ ...start, subtask_id: '2' });
  await finish();
  assert.deepEqual(grams(), [960, 1000]);
  assert.equal(db.getState().printDeductions?.length, 2);
});

for (const reason of [
  '中途换卷',
  '换回原卷',
  '任务变化',
  '映射变化',
  '多盘不明',
  '称重后结束',
  '打印中槽位未识别',
]) {
  test(reason + '不误扣，异常信息重启后可以核对', async (t) => {
    const { db, report, finish, place, a, b, grams, data } = job(t, async () => ({
      ok: true,
      weights: new Map([[1, 100]]),
      multiplePlates: reason === '多盘不明',
    }));
    if (reason === '中途换卷' || reason === '换回原卷') place(b.id, a.id);
    if (reason === '换回原卷') place(a.id, b.id);
    if (reason === '映射变化') {
      report({ ams_mapping: [1] });
      report({ ams_mapping: [0] });
    }
    if (reason === '称重后结束') db.updateSpool(a.id, { remainingG: 600 });
    if (reason === '打印中槽位未识别') {
      report({ msg: 0, ams: { tray_exist_bits: '1', ams: [{ id: '0', tray: [{ id: '0' }] }] } });
      report({ ams: { ams: [{ id: '0', tray: [basic] }] } });
    }
    await finish(reason === '任务变化' ? { task_id: 'task2' } : {});
    assert.deepEqual(grams(), [reason === '称重后结束' ? 600 : 1000, 1000]);
    const after = data().getState();
    assert.equal(after.printDeductions?.length, 0);
    assert.equal(after.reviews?.filter((r) => !r.resolvedAt).length, 1);
  });
}

test('多盘文件只计算明确选中的盘，拒绝缺少盘号、重复盘号与无法区分的用量', () => {
  const plate = (i: number, g: number) =>
    '<plate><metadata key="index" value="' + i + '"/><filament id="1" used_g="' + g + '"/></plate>';
  const xml = '<config>' + plate(1, 20) + plate(2, 80) + '</config>';
  assert.equal(parseSliceInfoWeights(xml).size, 0);
  assert.deepEqual([...parseSliceInfoWeights(xml, 2)], [[1, 80]]);
  assert.equal(parseSliceInfoWeights(xml, 3).size, 0);
  assert.equal(parseSliceInfoWeights(plate(1, 20) + plate(1, 80), 1).size, 0);
  assert.equal(parseSliceInfoWeights(plate(2, 80), 1).size, 0);
  assert.equal(parseSliceInfoWeights(plate(1, 20)).get(1), 20);
});

test('不以灰色占位、缺少系列或冲突净重认领 RFID，也不把一卷拆成两笔', (t) => {
  const { data } = fixture(t);
  const db = data();
  const service = new BambuPrinterService({ db, onEvent: () => {} });
  const spec = db.getSpecById('bambu-10200')!;
  const [small] = db.stockRolls(spec, 'spool', 500);
  const tag = { id: '0', tray_type: 'PLA', tray_uuid: 'ABC123456789', remain: 60 };
  const report = (tray: object) => {
    service['handleReportMessage'](
      JSON.stringify({ print: { msg: 0, ams: { ams: [{ id: '0', tray: [tray] }] } } }),
    );
    service.syncToInventory();
  };
  report(tag);
  report({ ...tag, tray_weight: '1000', tray_color: spec.colorHex });
  report({
    ...tag,
    tray_weight: '1000',
    tray_color: spec.colorHex,
    tray_info_idx: spec.extra!.filaId,
    remain: 95,
  });
  assert.equal(db.getSpools().length, 1);
  assert.equal(db.getSpool(small.id)?.remainingG, 500);
  assert.equal(db.getSpool(small.id)?.status, 'unopened');
  assert.ok(
    data()
      .getState()
      .reviews?.some((r) => r.kind === 'rfid'),
  );
});

test('多料任务有一处未绑定，整单等待核对，不在内存或磁盘保留半笔扣料', async (t) => {
  const { db, data, a, report, finish, start } = job(t, async () => ({
    ok: true,
    weights: new Map([
      [1, 20],
      [2, 90],
    ]),
  }));
  const result = db.deductThirdPartyPrintUsage({
    jobKey: 'bad',
    subtaskName: '复核',
    usageBySlotLabel: new Map([
      ['AMS 槽位 1', 20],
      ['AMS 槽位 2', 90],
    ]),
  });
  assert.equal(result.changed, false);
  assert.equal(db.getSpool(a.id)?.remainingG, 1000);
  report({ gcode_state: 'FAILED' });
  report({ ...start, task_id: 'job-mix', ams_mapping: [0, 1] });
  await finish();
  assert.equal(data().getSpool(a.id)?.remainingG, 1000);
  assert.equal(db.hasReview('job-mix', 1), true);
  const [review] = db.getState().reviews!;
  const previous = db.getSpool(a.id)!;
  db.updateSpool(a.id, { remainingG: 880 });
  assert.throws(() => db.resolveReview(review.id, { ...previous, remainingG: 870 }), /变更/);
  db.resolveReview(review.id, { ...db.getSpool(a.id)!, remainingG: 870 });
  assert.equal(data().getSpool(a.id)?.remainingG, 870);
  assert.throws(() => db.resolveReview(review.id), /已核对/);
  assert.ok(data().hasProcessedJob('job-mix', 1));
  const restored = db.prepareRestore(db.exportJson());
  assert.ok(restored.apply().ok);
  assert.equal(data().getState().reviews?.[0].adjustments?.[0].beforeG, 880);
});
