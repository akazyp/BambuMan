import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixture } from './fixture';
import type { AddSpecInput } from '../src/shared/types';

const sample: AddSpecInput = {
  brandId: 'esun',
  series: '试验',
  material: 'PETG',
  colorName: '蓝',
  colorHex: '#2020A3',
};

test('无效字段和越权修改均不改变色卡、条码、金额与库存', (t) => {
  const { data, file } = fixture(t);
  const db = data();
  const saved = db.createSpec({ ...sample, barcodes: ['Label-004'] }, true);
  assert.equal(saved.state.spools.length, 1);
  const sp = saved.state.spools[0];
  const before = fs.readFileSync(file(), 'utf8');
  const exported = db.exportJson();
  for (const attempt of [
    () => db.addSpool({ specId: sp.specId, status: 'empty', remainingG: 100 }),
    () => db.addSpool({ specId: sp.specId, remainingG: -10 }),
    () => db.addSpool({ specId: sp.specId, price: Infinity }),
    () => db.quickAddBySpecId(sp.specId, { count: 0 }),
    () => db.quickAddBySpecId(sp.specId, { count: 0.5 }),
    () => db.quickAddBySpecId(sp.specId, { location: '失效位置' }),
    () => db.updateSpool(sp.id, { initialWeightG: NaN }),
    () => db.updateSpool(sp.id, { price: -2 }),
    () => db.updateSpool(sp.id, { sample: true }),
    () => db.updateSpool(sp.id, { id: 'replace' }),
    () => db.updateSpool(sp.id, { externalFeed: { printerNo: 1, bindingId: 'forged' } }),
    () => db.updateSpec(sp.specId, { isBuiltin: true }),
    () => db.updateSpec(sp.specId, { netWeightG: -1 }),
    () => db.addSpec({ ...sample, colorHex: '#_bad' }),
    () => db.createSpec({ ...sample, barcodes: ['label-００４'] }, true),
    () => db.updateSpec('bambu-10100', { barcodes: ['Label-004'] }),
    () => db.bindBarcodeToSpec('LABEL-004', 'bambu-10100'),
    () => db.bindBarcodeToSpec('LABEL-005', 'bambu-10100', { count: 70 }),
  ]) {
    assert.throws(attempt);
    assert.equal(fs.readFileSync(file(), 'utf8'), before);
    assert.equal(db.findSpecByBarcode('LABEL-004')!.id, sp.specId);
    assert.equal(db.getSpools().length, 1);
  }
  assert.ok(db.prepareRestore(exported));
  assert.equal(data().getSpool(sp.id)?.specId, sp.specId);
  assert.equal(db.undo(saved.state.undoId!).spools.length, 0);
  assert.ok(db.getSpecById(sp.specId));
  db.unbindBarcode('LABEL-００４', sp.specId);
  assert.equal(db.findSpecByBarcode('Label-004'), undefined);
});

test('色卡包预览、错误与并发变更均不会部分导入，明确提交后可恢复', (t) => {
  const { data, file } = fixture(t);
  const db = data();
  const entry = { ...sample, id: 'pack-1' };
  const pack = JSON.stringify({ app: 'BambuMan', catalogVersion: 1, specs: [entry] });
  const before = fs.readFileSync(file(), 'utf8');
  const plan = db.prepareCatalog(pack);
  assert.equal(plan.addedSpecs, 1);
  for (const other of [
    { ...entry, id: 'pack-2', netWeightG: -1 },
    { ...entry, id: 'pack-2', brandId: 'missing' },
    { ...entry, id: 'pack-2', colorHex: 'red' },
    entry,
  ]) {
    assert.equal(db.importJson(JSON.stringify({ specs: [entry, other] }), 'merge_catalog').ok, false);
  }
  assert.equal(fs.readFileSync(file(), 'utf8'), before);
  db.quickAddBySpecId('bambu-10100');
  assert.throws(() => plan.apply(), /已变更/);
  assert.equal(db.getSpecById('pack-1'), undefined);
  const result = db.prepareCatalog(pack).apply();
  assert.equal(result.state.spools.length, 1);
  assert.equal(data().getSpecById(entry.id)?.isBuiltin, false);
  assert.equal(db.prepareCatalog(pack).skipped, 1);
  assert.ok(data('other').prepareRestore(db.exportJson()).apply().ok);
});

test('第三方同名色卡在新目录里的净重改变时仍能保留旧库存，已下架颜色可换机', (t) => {
  const { data, file } = fixture(t);
  const db = data();
  const sp = db.quickAddBySpecId('sunlu-PLA+-黑色').spools[0];
  const raw = JSON.parse(db.exportJson());
  const old = raw.usedSpecs[0];
  old.netWeightG = 750;
  old.colorHex = '#030303';
  delete old.extra;
  raw.spools[0].initialWeightG = 750;
  raw.spools[0].remainingG = 650;
  raw.usedSpecs.push({ ...old, id: 'retired-swatch', colorName: '旧版', colorCode: 'TEST-RETIRED' });
  raw.barcodes['retired-swatch'] = ['user-barcode'];
  fs.writeFileSync(file(), JSON.stringify(raw));
  const upgrade = data();
  assert.equal(upgrade.getSpecById(old.id)?.netWeightG, 750);
  assert.equal(upgrade.getSpecById(old.id)?.colorHex, '#030303');
  assert.equal(upgrade.getSpool(sp.id)?.remainingG, 650);
  assert.equal(upgrade.findSpecByBarcode('user-barcode')?.colorName, '旧版');
  const restore = data('new');
  assert.equal(restore.importJson(upgrade.exportJson(), 'replace').ok, true);
  assert.equal(data('new').getSpecById(old.id)?.netWeightG, 750);
  assert.equal(data('new').getSpecById('retired-swatch')?.colorCode, 'TEST-RETIRED');
});

test('结构受损的本地 JSON 不能当作空库存，下次启动保留原件并使用有效快照', (t) => {
  const { data, file } = fixture(t);
  const db = data();
  const sp = db.quickAddBySpecId('bambu-10100').spools[0];
  db.updateSpool(sp.id, { price: 105 });
  const broken = JSON.parse(fs.readFileSync(file(), 'utf8'));
  broken.spools[0].specId = 'missing';
  fs.writeFileSync(file(), JSON.stringify(broken));
  const recovered = data();
  assert.ok(recovered.notice);
  assert.equal(recovered.getSpool(sp.id)?.specId, 'bambu-10100');
  assert.equal(recovered.getSpool(sp.id)?.price, undefined);
});
