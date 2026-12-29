// Bambu Studio 的 slice_info.config 使用从 1 开始的 metadata key="index"。
// 盘号来自当前任务的 plate_N.gcode，不根据 plate 元素在 XML 中的先后顺序猜测。
export const taskPlate = (file?: string) => {
  const match = file?.trim().match(/(?:^|[\\/])plate_(\d+)\.gcode$/i);
  if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 1) return;
  return Number(match[1]);
};

function attr(tag: string, name: string) {
  const pairs = tag.matchAll(/(?:^|\s)([a-z_]+)\s*=\s*(["'])(.*?)\2/gi);
  for (const pair of pairs) if (pair[1].toLowerCase() === name) return pair[3];
}

export function sliceUsage(xml: string, target?: number | 'all') {
  const empty = new Map<number, number>();
  const plates = Array.from(xml.matchAll(/<plate\b[^>]*>([\s\S]*?)<\/plate\s*>/gi), (m) => m[1]);
  const count = xml.match(/<plate\b/gi)?.length ?? 0;
  const multiplePlates = count > 1;
  const reject = { weights: empty, multiplePlates, selectedPlate: undefined };
  if (count !== plates.length || (multiplePlates && target === undefined)) return reject;
  const groups = plates.map((body) => {
    const indices = Array.from(body.matchAll(/<metadata\b[^>]*>/gi), (m) => m[0])
      .filter((tag) => attr(tag, 'key') === 'index')
      .map((tag) => attr(tag, 'value'));
    const index =
      indices.length === 1 && /^[1-9]\d*$/.test(indices[0] ?? '') ? Number(indices[0]) : undefined;
    return { body, index, invalid: indices.length > 0 && !index };
  });
  if (groups.some((p) => p.invalid)) return reject;
  if (
    multiplePlates &&
    target !== 'all' &&
    (groups.some((p) => !p.index) || new Set(groups.map((p) => p.index)).size !== count)
  )
    return reject;
  const selected = typeof target === 'number' ? groups.find((p) => p.index === target) : groups[0];
  if (typeof target === 'number' && !selected && (multiplePlates || groups[0]?.index || target !== 1))
    return reject;
  const content = target === 'all' ? xml : (selected?.body ?? groups[0]?.body ?? xml);
  const weights = new Map<number, number>();
  for (const [tag] of content.matchAll(/<filament\b[^>]*>/gi)) {
    const raw = attr(tag, 'used_g');
    if (raw === undefined) continue;
    const key = attr(tag, 'id') ?? '';
    if (!/^[1-9]\d*$/.test(key) || !/^\d+(?:\.\d+)?$/.test(raw)) return reject;
    const id = Number(key);
    const total = (weights.get(id) ?? 0) + Number(raw);
    if (!Number.isSafeInteger(id) || !Number.isFinite(total) || total > 1_000_000) return reject;
    weights.set(id, total);
  }
  return { weights, multiplePlates, selectedPlate: target === 'all' ? undefined : selected?.index };
}

export const parseSliceInfoWeights = (xml: string, target?: number | 'all') =>
  sliceUsage(xml, target).weights;
