import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, printer } from './fixture';
import { inventoryCsv } from '../src/shared/inventoryList';

test('盘点清单按选择顺序生成，保留前导零和引号，不含设备配置、私人备注或公式', (t) => {
  const db = fixture(t).data();
  db.savePrinter({ ...printer('DEMO1234', 1), accessCode: 'NOT-IN-LIST' });
  const p = db.addSpec({
    brandId: 'esun',
    series: 'PLA,plus',
    colorName: '=1+"测试"',
    colorCode: '040',
    colorHex: '#123456',
    material: 'PLA',
  }).spec;
  const [a, b] = db.quickAddBySpecId(p.id, { count: 2 }).spools;
  db.updateSpool(b.id, { notes: 'PRIVATE-NOTE', trayUuid: 'QAEXAMPLE0000' });
  const csv = inventoryCsv(db.getState(), [db.getSpool(b.id)!, a]);
  assert.ok(csv.indexOf(b.id) < csv.indexOf(a.id));
  assert.match(csv, /"'040"/);
  assert.match(csv, /"'=1\+""测试"""/);
  assert.match(csv, /"PLA,plus"/);
  assert.doesNotMatch(csv, /QAEXAMPLE|DEMO1234|NOT-IN-LIST|PRIVATE-NOTE/);
  assert.throws(() => inventoryCsv(db.getState(), [a, b]), /变更/);
});
