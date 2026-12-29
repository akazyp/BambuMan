import { readDiameter } from '../src/shared/diameter';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InventoryDB } from '../electron/db';
import { analyzeBambuLabel } from '../electron/bambuLabel';
import { mergeLabels, parseThirdPartyLabel, removedLabelBrand } from '../electron/labelParser';
import { manualDraft, searchCatalog } from '../src/mobile/catalogSearch';
import { BUILTIN_BRANDS, BUILTIN_SPECS } from '../src/shared/bambuCatalog';
import type { LabelConfirmInput } from '../src/shared/types';

export function runMultiBrandSmoke() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-test-colors-'));
  try {
    const db = new InventoryDB(temp);
    const initial = db.getState();
    const added = initial.specs.filter((s) => s.product);
    assert.equal(initial.spools.length, 0);
    assert.equal(new Set(initial.specs.map((s) => s.id)).size, initial.specs.length);
    assert.equal(added.length, 1918);
    assert.equal(added.filter((s) => s.colorCode).length, 32);
    assert.equal(added.filter((s) => s.product?.sku).length, 380);
    assert.equal(added.filter((s) => s.product?.barcode).length, 782);
    assert.equal(added.filter((s) => s.extra?.colorRef).length, added.length);
    for (const s of added) {
      assert.ok(initial.brands.some((b) => b.id === s.brandId));
      assert.ok(s.netWeightG && s.diameterMm && s.colorHex && s.extra?.source);
      assert.equal(s.barcodes.length, 0);
      const p = s.product!;
      if (p.amsStatus === '未确认') assert.equal(s.amsCompatible, false);
      for (const key of new Set([p.barcode, p.sku, p.modelCode, s.colorCode])) {
        if (key) assert.equal(db.findSpecByBarcode(key)?.id, s.id, key);
      }
    }
    const poly = db.findSpecByBarcode('pe01009')!;
    const polyLine = { name: poly.series, material: poly.material, colors: [poly] };
    const polyBrand = { ...initial.brands.find((b) => b.id === poly.brandId)!, series: [polyLine] };
    for (const term of ['pe01009', 'Polymaker PE01009', '6938936710233']) {
      const hits = searchCatalog({ brands: [polyBrand] }, term, '', '');
      assert.equal(hits.length, 1, term);
      assert.equal(hits[0].barcode, term === '6938936710233');
      assert.equal(manualDraft(polyBrand, polyLine, poly, term).colorCode, undefined);
    }
    assert.equal(db.findSpecByBarcode('GCF6178')?.colorCode, undefined);
    assert.equal(db.findSpecByBarcode('PJ03001')?.netWeightG, 750);
    assert.equal(db.findSpecByBarcode('PA08001')?.netWeightG, 800);
    assert.equal(db.findSpecByBarcode('PJ03001')?.material, 'PVB');
    assert.equal(db.findSpecByBarcode('PC04001')?.material, 'PC');
    const read = (...lines: string[]) => {
      const s = db.getState();
      return parseThirdPartyLabel(
        lines.map((text) => ({ text, confidence: 1 })),
        s.brands,
        s.specs,
        s.labelMemory ?? [],
      );
    };
    const draft = (code?: string): LabelConfirmInput => ({
      scanId: 'manual-test',
      brandName: '样本厂牌',
      series: 'PETG',
      material: 'PETG',
      colorName: '红色',
      colorHex: '#FF0000',
      colorCode: code,
      format: 'spool',
      count: 1,
      netWeightG: 750,
    });
    for (const value of ['040', '0007', '10502', 'G6', 'GCL', 'G021', 'A-0007', 'RAL 5015']) {
      assert.equal(read('品牌: 样本厂牌', 'PETG', 'Color Code: ' + value).draft.colorCode, value, value);
    }
    for (const value of [
      'Batch: 040',
      'SKU: CA19006',
      'Lot: 0007',
      '色号: 1.75mm',
      '净重: 1000g',
      'Nozzle Temp 190-230',
      'Serial: 10502',
      'P/N: 040',
      'Spool ID: 10502',
      'HEX: #080A0D',
      '毛重: 1200 g',
    ]) {
      assert.equal(read('PETG', 'Color: Red', value).draft.colorCode, undefined, value);
    }
    const letter = read('彩多屋', 'PETG', '色号', 'g021');
    assert.equal(letter.draft.colorName, '橙色');
    assert.equal(letter.draft.brandId, 'cailab');
    assert.equal(read('PETG', 'Color Code: GCL').draft.brandId, 'cailab');
    assert.equal(read('PLA', 'Color Code: GCL').draft.specId, undefined);
    assert.equal(read('三绿', 'PETG', 'Color Code: GCL').draft.specId, undefined);
    assert.equal(read('彩多屋', 'PETG', '色号 G021', '色号 GCL').codeConflict, true);
    assert.equal(read('彩多屋', 'PETG', '色号 G021', '颜色: 黑色').draft.specId, undefined);
    assert.equal(db.findSpecByBarcode('ｇ０２１')?.colorCode, 'G021');
    assert.equal(readDiameter('线径 2,85 ±0.03 mm'), 2.85);
    assert.equal(readDiameter('喷嘴直径 0.6 mm'), undefined);
    assert.equal(readDiameter('Nozzle Diameter: 0.8 mm\nFilament Diameter 1.75mm'), 1.75);
    assert.equal(readDiameter('1.75mm 2.85mm'), 'conflict');
    assert.equal(read('eSUN', 'PLA', 'Blue', '2.85mm').draft.diameterMm, 2.85);
    const thin = db.confirmLabel({ ...draft('N-08'), brandName: '双线径', diameterMm: 1.75 });
    const thick = db.confirmLabel({ ...draft('N-08'), brandName: '双线径', diameterMm: 2.85 });
    assert.notEqual(thin.spec.id, thick.spec.id);
    assert.equal(thick.spec.amsCompatible, false);
    assert.throws(() => db.assignSpoolToAmsSlot(thick.spools[0].id, 'AMS 槽位 1'), /1.75/);
    assert.equal(read('双线径', 'PETG', '色号 N-08', '2.85 mm').draft.specId, thick.spec.id);
    assert.equal(read('双线径', 'PETG', '色号 N-08').draft.specId, undefined);
    const a = db.confirmLabel(draft('040'));
    const b = db.confirmLabel(draft('0040'));
    assert.notEqual(a.spec.id, b.spec.id);
    assert.equal(db.confirmLabel(draft('040')).spec.id, a.spec.id);
    assert.throws(() => db.confirmLabel(draft()), /多款/);
    assert.equal(db.getState().labelMemory!.length, 0);
    assert.equal(db.findSpecByBarcode('40'), undefined);
    assert.equal(db.findSpecByBarcode('０４０')?.id, a.spec.id);
    const label = (c?: string) => read('品牌: 样本厂牌', 'PETG', '颜色: 红色', c ? '色号: ' + c : '');
    db.confirmLabel(draft('040'), label('040'));
    assert.equal(label('040').remembered?.specId, a.spec.id);
    assert.equal(label('0040').remembered, undefined);
    assert.equal(label().remembered, undefined);
    db.confirmLabel(draft('0040'), label('0040'));
    assert.equal(label('0040').remembered?.specId, b.spec.id);
    assert.equal(label('040').remembered?.specId, a.spec.id);
    assert.equal(mergeLabels(label('040'), label('0040')).draft.specId, b.spec.id);
    const c = db.confirmLabel({ ...draft('040'), series: 'PETG Basic' });
    assert.notEqual(c.spec.id, a.spec.id);
    assert.equal(db.findSpecByBarcode('040'), undefined);
    assert.equal(label('040').remembered, undefined);
    db.confirmLabel({ ...draft('10502'), brandName: '新厂牌' });
    assert.equal(db.findSpecByBarcode('10502'), undefined);
    const params = 'Filament Code: 10502\nPrinting Temp: 190-230°C\nNet Weight: 1kg\nDiameter: 1.75mm';
    const catalog = db.getState().specs;
    assert.equal(analyzeBambuLabel(params, BUILTIN_BRANDS, BUILTIN_SPECS).kind, 'match');
    assert.notEqual(analyzeBambuLabel(params, BUILTIN_BRANDS, catalog).kind, 'match');
    assert.equal(analyzeBambuLabel('Bambu Lab\n' + params, BUILTIN_BRANDS, catalog).kind, 'match');
    const sample = BUILTIN_SPECS.find(
      (s) => s.brandId === 'sunlu' && s.series === 'PLA+' && s.colorName === '黑色',
    )!;
    const filled = db.confirmLabel({
      ...draft('B-002'),
      material: sample.material,
      series: sample.series,
      brandName: 'SUNLU',
      colorName: sample.colorName,
      specId: sample.id,
    });
    assert.equal(filled.spec.id, sample.id);
    db.removeSpools(filled.spools.map((s) => s.id));
    const restored = new InventoryDB(temp);
    assert.equal(restored.findSpecByBarcode('b-002')?.id, sample.id);
    assert.equal(restored.findSpecByBarcode('6938936710233')?.id, poly.id);
    assert.equal(restored.getSpecById(poly.id)?.barcodes.length, 0);
    const stored = JSON.parse(fs.readFileSync(path.join(temp, 'user-data.json'), 'utf8'));
    assert.ok(!stored.usedSpecs.some((s: { id: string }) => s.id === poly.id));
    assert.equal(stored.barcodes[poly.id], undefined);
    restored.bindBarcodeToSpec('6938936710233', sample.id);
    assert.equal(restored.findSpecByBarcode('6938936710233'), undefined);
    restored.unbindBarcode('6938936710233', sample.id);
    assert.equal(restored.findSpecByBarcode('6938936710233')?.id, poly.id);
    const backup = new InventoryDB(path.join(temp, 'restore'));
    assert.ok(backup.importJson(restored.exportJson(), 'replace').ok);
    assert.equal(backup.findSpecByBarcode('b-002')?.id, sample.id);
    assert.equal(backup.findSpecByBarcode('0040')?.id, b.spec.id);
    const brand = {
      id: 'sample',
      name: '新厂牌 Sample',
      shortName: '新厂牌',
      series: [
        {
          material: sample.material,
          name: 'PLA+',
          colors: [
            { ...sample, colorCode: '040' },
            { ...sample, id: 'test2', colorCode: '40', barcodes: ['040'] },
            { ...sample, id: 'test3', colorCode: 'A-0040' },
            { ...sample, id: 'test4', colorCode: undefined, labelCode: '0007' },
          ],
        },
      ],
    };
    const search = (q: string) => searchCatalog({ brands: [brand] }, q, '', '');
    assert.equal(search('040').filter((r) => r.rank === 0).length, 2);
    assert.equal(search('40').length, 1);
    assert.equal(search('新厂牌 040')[0].color.id, sample.id);
    assert.equal(search('a-0040')[0].color.id, 'test3');
    assert.equal(search('0007')[0].color.id, 'test4');
    assert.equal(search('black').length, 4);
    // 品牌编辑只改变资料。色卡、条码和每卷库存按稳定 ID 保持关联。
    const directory = new InventoryDB(path.join(temp, 'brand-settings'));
    const base = directory.getState();
    const empty = base.brands.find((b) => b.id === 'lanbo')!;
    assert.equal(directory.deleteBrand(empty.id).ok, true);
    assert.ok(!directory.getBrandById(empty.id));
    assert.throws(() => directory.addBrand({ ...empty, name: '兰博' }), /已删除/);
    assert.throws(() => directory.confirmLabel({ ...draft('335'), brandName: 'Lanbo' }), /已删除/);
    assert.equal(directory.importJson(JSON.stringify({ brands: [empty] }), 'merge_catalog').ok, false);
    assert.ok(directory.deleteBrand('greatsimple').ok);
    const jayo = base.specs.filter((s) => s.brandId === 'jayo');
    assert.ok(jayo.length > 0);
    assert.ok(directory.deleteBrand('jayo').ok);
    const reopened = new InventoryDB(path.join(temp, 'brand-settings')).getState();
    assert.equal(reopened.brands.length, base.brands.length - 3);
    assert.ok(!reopened.specs.some((s) => s.brandId === 'jayo'));
    const retired = reopened.removedBuiltinBrands!;
    assert.equal(removedLabelBrand('Rambery PLA', reopened.brands, retired)?.id, 'lanbo');
    assert.equal(removedLabelBrand('大简 线材', reopened.brands, retired)?.id, 'greatsimple');
    assert.equal(removedLabelBrand('JAYO PETG', reopened.brands, retired)?.id, 'jayo');
    assert.equal(removedLabelBrand('SUNLU', reopened.brands, retired), undefined);
    const restore = new InventoryDB(path.join(temp, 'deleted-recovery'));
    assert.ok(restore.importJson(directory.exportJson(), 'replace').ok);
    assert.deepEqual(restore.getState().removedBuiltinBrands, retired);
    assert.ok(restore.deleteBrand('bambu-lab').ok);
    const after = restore.getState();
    assert.equal(
      removedLabelBrand('Bambu Lab PLA', after.brands, after.removedBuiltinBrands!)?.id,
      'bambu-lab',
    );
    assert.equal(removedLabelBrand('适配拓竹 AMS', after.brands, after.removedBuiltinBrands!), undefined);
    assert.equal(removedLabelBrand('Bambu Green', after.brands, after.removedBuiltinBrands!), undefined);
    restore.restoreBuiltinBrand('bambu-lab');
    for (const db of [restore, directory]) {
      for (const id of [empty.id, 'greatsimple', 'jayo']) db.restoreBuiltinBrand(id);
      assert.deepEqual(db.getState().brands, base.brands);
      assert.deepEqual(db.getState().specs, base.specs);
      assert.throws(() => db.restoreBuiltinBrand('jayo'));
    }
    restore.bindBarcodeToSpec('TEST-JAYO-123', jayo[0].id);
    assert.equal(restore.deleteBrand('jayo').ok, false);
    restore.unbindBarcode('TEST-JAYO-123', jayo[0].id);
    const from = '1号防潮箱';
    const to = '工作台防潮箱';
    restore.updateSettings({ defaultScanLocation: from });
    const rolls = restore.quickAddBySpecId(jayo[0].id, { count: 3 }).spools;
    restore.updateSpool(rolls[0].id, { status: 'empty' });
    restore.quickAddBySpecId(sample.id, { location: '2号防潮箱' });
    assert.equal(restore.deleteBrand('jayo').ok, false);
    const before = restore.getState();
    for (const bad of [' ', ' 2号防潮箱 ', '２号防潮箱', 'AMS 槽位 5', '未分配', 'ams 1 槽位 2 · 2号机']) {
      assert.throws(() => restore.renameLocation(from, bad));
    }
    for (const bad of ['未分配', 'AMS 槽位 1', '不存在'])
      assert.throws(() => restore.renameLocation(bad, to));
    assert.throws(() =>
      restore.updateSettings({ locations: before.settings.locations.filter((l) => l !== from) }),
    );
    assert.deepEqual(restore.getState(), before);
    const done = restore.renameLocation(from, ' ' + to + ' ');
    assert.deepEqual(
      done.settings.locations,
      before.settings.locations.map((l) => (l === from ? to : l)),
    );
    assert.equal(done.settings.defaultScanLocation, to);
    assert.throws(() => restore.updateSettings({ defaultScanLocation: from }), /默认入库位置已变更/);
    assert.equal(restore.getState().settings.defaultScanLocation, to);
    assert.deepEqual(
      done.spools,
      before.spools.map((sp) => (sp.location === from ? { ...sp, location: to } : sp)),
    );
    const restart = new InventoryDB(path.join(temp, 'deleted-recovery'));
    assert.deepEqual(restart.getState().spools, JSON.parse(JSON.stringify(done.spools)));
    assert.equal(restart.quickAddBySpecId(sample.id).spools[0].location, to);
    // 另一实例刚入库。过期窗口必须先检测到冲突并重新读盘，然后再确认恢复。
    const stale = restore.importJson(restart.exportJson(), 'replace');
    assert.equal(stale.ok, false);
    assert.match(stale.error ?? '', /已更新库存/);
    assert.deepEqual(restore.getState().spools, JSON.parse(JSON.stringify(restart.getState().spools)));
    assert.ok(restore.importJson(restart.exportJson(), 'replace').ok);
    assert.equal(restore.getState().settings.defaultScanLocation, to);
    assert.equal(restore.getState().spools.filter((sp) => sp.location === to).length, 4);
    console.log('Location rename, inactive stock, duplicate guard, builtin deletion and restoration passed.');
    assert.throws(() => directory.updateBrand(empty.id, { ...empty, name: '覆盖内置品牌' }));
    assert.throws(() => directory.updateBrand(empty.id, { ...empty, defaultSpoolTareG: -1 }));
    directory.updateBrand(empty.id, { ...empty, defaultSpoolTareG: 175 });
    const custom = directory.addBrand({ name: '测试厂牌', shortName: '测试', defaultSpoolTareG: 0 }).brand;
    assert.equal(custom.defaultSpoolTareG, 0);
    const color = directory.addSpec({
      brandId: custom.id,
      material: 'PLA',
      series: 'PLA',
      colorName: '白色',
      colorHex: '#FFFFFF',
      barcodes: ['TEST-NEW'],
    }).spec;
    assert.equal(directory.deleteBrand(custom.id).ok, false);
    directory.quickAddBySpecId(color.id);
    const inventory = directory.getState().spools;
    assert.throws(() => directory.updateBrand(custom.id, { ...custom, name: '兰博' }));
    directory.updateBrand(custom.id, {
      ...custom,
      name: '新名称',
      shortName: '已更名',
      defaultSpoolTareG: 123,
    });
    assert.equal(directory.getSpoolTareWeight(color), 123);
    assert.equal(directory.getSpoolTareWeight({ ...color, spoolTareG: 99 }), 99);
    assert.equal(directory.deleteBrand(custom.id).ok, false);
    const copy = new InventoryDB(path.join(temp, 'brand-restore'));
    assert.ok(copy.importJson(directory.exportJson(), 'replace').ok);
    assert.deepEqual(directory.getState().spools, inventory);
    // 备份省略未填写的可选字段，使用 JSON 形式比较所有已保存字段。
    assert.deepEqual(copy.getState().spools, JSON.parse(JSON.stringify(inventory)));
    assert.equal(copy.findSpecByBarcode('TEST-NEW')?.brandId, custom.id);
    assert.equal(copy.getBrandById(custom.id)?.shortName, '已更名');
    assert.equal(copy.getBrandById(empty.id)?.defaultSpoolTareG, 175);
    assert.equal(copy.getBrandById(empty.id)?.catalogTareG, empty.defaultSpoolTareG);
    copy.updateBrand(empty.id, empty);
    assert.deepEqual(copy.getBrandById(empty.id), empty);
    assert.equal(copy.getState().settings.builtinBrandTares, undefined);
    console.log('Brand edits, blocked deletion, tare overrides, linked records and restore passed.');
    console.log('Multi-brand OCR, lookup, collisions, memory, restart and backup checks passed.');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
