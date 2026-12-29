import type { DatabaseSchema, SpoolRef } from './types';
import { diameterOf } from './diameter';
import { shortFeedName, sourceOf, externalPrinter } from './feeds';
import { parseSlot } from './printers';

export function inventoryRows(db: DatabaseSchema) {
  const specs = new Map(db.specs.map((s) => [s.id, s]));
  const brands = new Map(db.brands.map((b) => [b.id, b]));
  return db.spools.map((roll) => {
    const spec = specs.get(roll.specId);
    const brand = spec && brands.get(spec.brandId);
    const no = parseSlot(roll.location)?.printerNo ?? externalPrinter(roll.location);
    const location = no ? no + '号机 · ' + shortFeedName(roll.location) : roll.location;
    return { roll, spec, brand, location, source: sourceOf(roll) };
  });
}

function quoted(input: string | number | undefined) {
  const text = String(input ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ');
  // 文本从不作为电子表格公式执行。色号中的前导零需要保留。
  const safe =
    typeof input === 'string' && (/^[\s\uFEFF]*[=+@\-＝＋＠－]/u.test(text) || /^0\d+$/.test(text))
      ? "'" + text
      : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function inventoryCsv(db: DatabaseSchema, items: SpoolRef[]) {
  const rows = new Map(inventoryRows(db).map((r) => [r.roll.id, r]));
  const seen = new Set<string>();
  const lines = [
    '卷号,品牌,系列,材质,颜色,色号,色值,线径(mm),包装,状态,位置,外挂供料来源,剩余(g),初始净重(g),购入日期,开封日期,示例',
  ];
  if (!items.length) throw new Error('请先选择要导出的料卷');
  for (const ref of items) {
    const item = rows.get(ref.id);
    if (!item || !ref.updatedAt || ref.updatedAt !== item.roll.updatedAt || seen.has(ref.id)) {
      throw new Error('所选料卷已变更，请核对后重新导出');
    }
    seen.add(ref.id);
    const { roll, spec, brand, location } = item;
    const status = { unopened: '未拆封', opened: '已拆封', in_ams: '在机', empty: '已用完' }[roll.status];
    lines.push(
      [
        roll.id,
        brand?.name,
        spec?.series,
        spec?.material,
        spec?.colorName,
        spec?.colorCode,
        spec?.colorHex,
        spec && diameterOf(spec),
        roll.format === 'refill' ? '补充装' : '带料盘',
        status,
        location,
        roll.externalFeed?.sourceLocation,
        roll.remainingG,
        roll.initialWeightG,
        roll.purchasedAt,
        roll.openedAt,
        roll.sample ? '是' : '否',
      ]
        .map(quoted)
        .join(','),
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
