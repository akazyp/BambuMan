import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture';

test('同一条 AMS 估算不覆盖手工校正，重启、备份和再次上报仍保留来源和时间', (t) => {
  const { data } = fixture(t);
  const db = data();
  const [roll] = db.quickAddBySpecId('bambu-10501').spools;
  const tag = 'SAMPLETRAY0001';
  db.updateSpool(roll.id, { trayUuid: tag });
  const report = (service: typeof db, remainPct: number) =>
    service.syncAmsTrays(
      [
        {
          amsId: 0,
          trayId: 0,
          slotLabel: 'AMS 槽位 1',
          trayUuid: tag,
          hasValidUuid: true,
          trayColorHex: '#00AE42',
          trayType: 'PLA',
          traySubBrands: 'PLA Basic',
          trayInfoIdx: 'GFA00',
          remainPct,
          weightG: 1000,
        },
      ],
      { autoCreateMissing: false },
    );
  report(db, 71);
  const first = db.getSpool(roll.id)!;
  assert.equal(first.remainingG, 710);
  db.updateSpool(roll.id, { remainingG: 681 });
  const after = data();
  report(after, 71);
  const kept = after.getSpool(roll.id)!;
  assert.equal(kept.remainingG, 681);
  assert.equal(kept.weightRecord?.source, 'manual');
  assert.equal(kept.weightRecord?.ams?.grams, 710);
  assert.ok(kept.weightRecord?.manual?.at);
  assert.ok(kept.weightRecord?.ams?.at);
  assert.equal(report(after, 71).changed, false);
  report(after, 75);
  assert.equal(after.getSpool(roll.id)?.remainingG, 681, '偏高的设备读数不能抹去校正');
  assert.equal(after.getSpool(roll.id)?.weightRecord?.ams?.grams, 750);
  const copy = data('copy');
  assert.ok(copy.importJson(after.exportJson(), 'replace').ok);
  assert.deepEqual(copy.getSpool(roll.id)?.weightRecord, after.getSpool(roll.id)?.weightRecord);
  report(copy, 62);
  const newer = copy.getSpool(roll.id)!;
  assert.equal(newer.remainingG, 620);
  assert.equal(newer.weightRecord?.source, 'ams');
  assert.equal(newer.weightRecord?.manual?.grams, 681);
  assert.equal(newer.weightRecord?.manual?.at, kept.weightRecord?.manual?.at);
  assert.equal(newer.amsSlot?.bindingId, first.amsSlot?.bindingId);
  report(copy, 0);
  copy.syncAmsTrays([], { autoCreateMissing: false });
  assert.equal(copy.getSpool(roll.id)?.status, 'empty');
});

test('余量不能高于初始净重，错误恢复和编辑均不能影响现有料卷', (t) => {
  const { data } = fixture(t);
  const db = data();
  const [roll] = db.quickAddBySpecId('bambu-10501').spools;
  assert.throws(() => db.addSpool({ specId: roll.specId, initialWeightG: 1000, remainingG: 1001 }), /余量/);
  const wrong = JSON.parse(db.exportJson());
  wrong.spools[0].remainingG = 1001;
  assert.equal(db.importJson(JSON.stringify(wrong), 'replace').ok, false);
  assert.throws(() => db.updateSpool(roll.id, { initialWeightG: 500 }), /余量/);
  assert.throws(() => db.updateSpool(roll.id, { remainingG: 1500 }), /余量/);
  assert.equal(db.getSpool(roll.id)?.remainingG, 1000);
  assert.equal(data().getSpool(roll.id)?.initialWeightG, 1000);
  assert.equal(data().getSpools().length, 1);
  const earlier = JSON.parse(db.exportJson());
  delete earlier.spools[0].weightRecord;
  const migration = data('migration');
  assert.equal(migration.importJson(JSON.stringify(earlier), 'replace').ok, true);
  assert.equal(migration.getSpool(roll.id)?.weightRecord, undefined);
  assert.equal(migration.getSpool(roll.id)?.remainingG, 1000);
});
