import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, printer } from './fixture';
import { mobileCatalog } from '../electron/mobileCatalog';
import { planDeduction } from '../electron/printAccounting';
import { feedChoices } from '../src/shared/feeds';
import { paletteInventory } from '../src/shared/palettePlan';
import type { AmsTrayInfo } from '../src/shared/types';

const slot = 'AMS 槽位 1';

test('示例可重复打开，手机和打印任务始终只统计实际料卷', (t) => {
  const db = fixture(t).data();
  const demo = db.seedSampleData();
  assert.ok(demo.spools.length > 10);
  assert.deepEqual(db.seedSampleData().spools, demo.spools);
  assert.equal(db.getPhysicalSpools().length, 0);
  assert.equal(db.getSpecInventorySummary('bambu-10100').activeCount, 0);
  assert.equal(feedChoices(demo).rolls.length, 0);
  assert.ok(
    mobileCatalog(demo)
      .brands.flatMap((b) => b.series)
      .flatMap((s) => s.colors)
      .every((c) => c.stock === 0),
  );
  assert.ok(paletteInventory(demo.spools).size > 0);
  assert.ok(demo.spools.some((s) => s.location === slot));
  assert.equal(
    planDeduction(
      demo,
      { jobKey: 'sample', subtaskName: 'test', usageBySlotLabel: new Map([[slot, 120]]) },
      new Date().toISOString(),
    ),
    undefined,
  );
  const current = db.syncAmsTrays([], { autoCreateMissing: true });
  assert.equal(current.changed, false);
  assert.deepEqual(db.getSpools(), demo.spools);
});

test('录入实物后示例自动离开槽位，清示例和撤销都保留实物，重启仍有效', (t) => {
  const { data } = fixture(t);
  const db = data();
  const demo = db.seedSampleData();
  const {
    spools: [roll],
  } = db.quickAddBySpecId('bambu-10100', { count: 1 });
  const state = db.getState();
  assert.ok(state.spools.every((s) => s.status !== 'in_ams'));
  assert.equal(feedChoices(state).rolls.length, 1);
  assert.equal(db.getSpecInventorySummary(roll.specId).activeCount, 1);
  assert.equal(paletteInventory(state.spools).get(roll.specId)?.remainingG, roll.remainingG);
  assert.equal(paletteInventory(state.spools).size, 1);
  const result = db.withUndo(() => db.clearSampleData());
  assert.deepEqual(result.spools, [roll]);
  assert.ok(result.undoId);
  db.moveSpool({ spoolId: roll.id, updatedAt: roll.updatedAt, location: slot });
  db.undo(result.undoId);
  const reopened = data().getState();
  assert.equal(reopened.spools.length, demo.spools.length + 1);
  assert.deepEqual(
    reopened.spools.filter((s) => s.location === slot).map((s) => s.id),
    [roll.id],
  );
});

test('配对、RFID 同步、恢复示例都不能把示例写到机器上', (t) => {
  const { data } = fixture(t);
  const db = data();
  db.seedSampleData();
  db.savePrinter(printer('TESTAA', 1));
  const samples = db.getSpools();
  assert.ok(samples.every((s) => s.status !== 'in_ams'));
  const first = samples.find((s) => s.specId === 'bambu-10100')!;
  const spec = db.getSpecById(first.specId)!;
  assert.throws(
    () => db.moveSpool({ spoolId: first.id, updatedAt: first.updatedAt, location: slot }),
    /示例/,
  );
  assert.throws(() => db.updateSpool(first.id, { status: 'in_ams', location: slot }), /示例/);
  const tray: AmsTrayInfo = {
    amsId: 0,
    trayId: 0,
    slotLabel: slot,
    trayType: spec.material,
    traySubBrands: spec.series,
    trayColorHex: spec.colorHex,
    trayUuid: 'RFID-TEST-A',
    hasValidUuid: true,
    trayInfoIdx: '',
    remainPct: 99,
    weightG: 1000,
    isActive: false,
  };
  assert.equal(db.matchAmsTrayToSpec(tray)?.id, spec.id);
  db.syncAmsTrays([tray], { autoCreateMissing: true });
  const bound = data().findSpoolByTrayUuid(tray.trayUuid);
  assert.ok(bound && !bound.sample);
  assert.equal(bound.location, slot);
  assert.deepEqual(
    db.getSpools().filter((s) => s.sample),
    samples,
  );
  const data2 = data('other');
  data2.savePrinter(printer('TESTBB', 2));
  assert.equal(data2.seedSampleData().spools.filter((s) => s.status === 'in_ams').length, 0);
});
