import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exactIdentifier, matchesQuery, uniqueIdentifier } from '../src/shared/catalogQuery';

test('前导零与多品牌撞号不允许快捷入库，完整标识与线径可以组合筛选', () => {
  const a = {
    colorCode: '040',
    barcodes: ['001234'],
    product: { modelCode: 'BLUE-50', amsStatus: '未知', sku: 'A-1' },
  };
  assert.equal(matchesQuery('SUNLU 040 10001 1.75mm', '40'), false);
  assert.equal(matchesQuery('SUNLU 040 10001 1.75mm', '1000'), false);
  assert.equal(matchesQuery('SUNLU 040 10001 1.75mm', 'Sunlu 040 1.75'), true);
  assert.equal(exactIdentifier(a, '40'), false);
  assert.equal(exactIdentifier(a, '０４０'), true);
  assert.equal(exactIdentifier(a, '001234'), true);
  assert.equal(exactIdentifier(a, 'blue-50'), true);
  assert.equal(uniqueIdentifier([a, { colorCode: '040' }], '040'), undefined);
  assert.equal(uniqueIdentifier([a, { colorCode: '040' }], 'a-1'), a);
});
