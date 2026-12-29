import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseThirdPartyLabel } from '../electron/labelParser';
import type { FilamentSpec, LabelMemory } from '../src/shared/types';
import { fixture } from './fixture';

function twoColumns(color: string, brand = '三绿 SUNLU', product = 'PLA+ 2.0') {
  const rows = [
    ['品牌 Brand', brand],
    ['产品名称', product],
    ['颜色 Color', color],
    ['净重 Net Weight', '0.5kg'],
    ['毛重 Gross Wt', '0.75kg'],
  ];
  return rows.flatMap((row, y) =>
    row.map((text, x) => ({
      text,
      confidence: 0.95,
      x: 0.05 + x * 0.5,
      y: 0.05 + y * 0.16,
      w: 0.4,
      h: 0.07,
    })),
  );
}

test('Vision 双栏标签只对本系列唯一的完整色名提出纠错，原读数不能触发其他拼写的自动入库', (t) => {
  const { brands, specs } = fixture(t).data().getState();
  const id = 'sunlu-PLA+_2.0-克莱因蓝';
  const original = parseThirdPartyLabel(twoColumns('克莱因蓝'), brands, specs, []);
  assert.equal(original.draft.specId, id);
  const memory: LabelMemory = {
    id: 'known',
    specId: id,
    raw: original.raw,
    words: original.words,
    netWeightG: 500,
    format: 'spool',
    uses: 1,
    at: '2026-01-01T00:00:00.000Z',
  };
  assert.equal(parseThirdPartyLabel(twoColumns('克莱因蓝'), brands, specs, [memory]).remembered?.id, 'known');
  const result = parseThirdPartyLabel(twoColumns('克菜因蓝'), brands, specs, [memory]);
  assert.equal(result.draft.colorName, '克莱因蓝');
  assert.equal(result.draft.specId, id);
  assert.equal(result.draft.netWeightG, 500);
  assert.equal(result.raw.color, '克菜因蓝');
  assert.equal(result.remembered, undefined);
});

test('OCR 候选不覆盖已有色名，也不跨品牌、系列或多规格猜测', (t) => {
  const { brands, specs } = fixture(t).data().getState();
  const blue = specs.find((s) => s.id === 'sunlu-PLA+_2.0-克莱因蓝')!;
  const wrong = '克菜因蓝';
  const parse = (pool: FilamentSpec[], lines = twoColumns(wrong)) =>
    parseThirdPartyLabel(lines, brands, pool, []).draft;
  const literal = { ...blue, id: 'literal', colorName: wrong, colorNameEn: undefined };
  assert.equal(parse([...specs, literal]).specId, literal.id);
  assert.equal(parse([...specs, { ...blue, id: 'second', colorCode: 'K2' }]).specId, undefined);
  assert.equal(parse(specs, twoColumns('浅克菜因蓝')).colorName, '浅克菜因蓝');
  assert.equal(parse(specs, twoColumns(wrong, '易生 eSUN')).colorName, wrong);
  const petg = twoColumns(wrong, '三绿 SUNLU', 'PETG');
  assert.equal(parse(specs, petg).specId, 'sunlu-PETG-克莱因蓝');
  assert.equal(
    parse(
      specs.filter((s) => s.id !== 'sunlu-PETG-克莱因蓝'),
      petg,
    ).colorName,
    wrong,
  );
  assert.equal(parse(specs.filter((s) => s.id !== blue.id)).colorName, wrong);
});
