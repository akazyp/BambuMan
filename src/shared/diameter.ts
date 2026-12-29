/** 旧拓竹目录和既有库存缺少线径，按旧版默认 1.75 mm 读取，不重写库存编号。 */
export const DEFAULT_DIAMETER = 1.75;
export const diameterOf = (spec?: { diameterMm?: number }) => spec?.diameterMm ?? DEFAULT_DIAMETER;
export const fitsBambu = (spec?: { diameterMm?: number }) => !!spec && diameterOf(spec) === DEFAULT_DIAMETER;
export const validDiameter = (d: number) =>
  Number.isFinite(d) && d >= 0.5 && d <= 10 && Math.round(d * 1000) / 1000 === d;
export function readDiameter(text: string): number | 'conflict' | undefined {
  const found = new Set<number>();
  const source = text.normalize('NFKC').replace(/(\d),(\d)/g, '$1.$2');
  for (const row of source.split('\n')) {
    // 只接受明确的线径字段、直径符号或常用的耗材毫米标注。喷嘴、误差和包装尺寸不计。
    const label = /(?:线径|丝径|耗材直径|直径|filament\s*diameter|\bdiameter\b|[øφ⌀])/i;
    const plain = row.replace(
      /(?:喷嘴|喷头|nozzle|layer height|层高|盘径|spool diameter|外径|内径)\s*(?:直径|diameter|size)?\s*[:：]?\s*[\d.]+\s*(?:mm|毫米)?/gi,
      ' ',
    );
    const value = label.exec(plain);
    const explicit =
      value &&
      plain
        .slice(value.index + value[0].length)
        .match(/^[\s():/]*(?:diameter[\s):]*)?(\d{1,2}(?:\.\d{1,3})?)(?![\d.])/i);
    if (explicit && validDiameter(Number(explicit[1]))) found.add(Number(explicit[1]));
    for (const m of plain.matchAll(/(?<![\d.±])(?:1\.750*|2\.850*|3(?:\.0{1,3})?)\s*(?:mm\b|毫米)/gi)) {
      found.add(parseFloat(m[0]));
    }
  }
  return found.size > 1 ? 'conflict' : [...found][0];
}
