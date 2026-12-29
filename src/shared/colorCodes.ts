/** 色号是品牌下的文字标识。保留前导零、连字符及内部空格，不把 040 和 40 当成同款。 */
export const codeKey = (code?: string): string =>
  String(code ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();

export const isColorCode = (value: string): boolean =>
  value.length <= 40 && !/[\u0000-\u001F\u007F]/.test(value) && /[\p{L}\p{N}]/u.test(value);

/** 目录显示中英文全称，也允许输入 SUNLU 或 Bambu Lab。存在同名时保留手动选择。 */
export function matchBrand<T extends { name: string; shortName: string }>(brands: T[], input: string) {
  const key = codeKey(input);
  if (!key) return;
  const direct = brands.filter((b) => [b.name, b.shortName].some((n) => codeKey(n) === key));
  const matches = direct.length
    ? direct
    : brands.filter(
        (b) =>
          codeKey(b.name.replace(/[\u4e00-\u9fff]+/g, '')) === key ||
          codeKey(b.name.replace(/[a-zA-Z0-9]+/g, '')) === key,
      );
  return matches.length === 1 ? matches[0] : undefined;
}

/** 同名但色号不同是不同规格。只在没有精确命中时，允许给唯一的无号规格补号。 */
export function resolveColor<T extends { colorCode?: string }>(items: T[], code?: string) {
  const key = codeKey(code);
  const matches = key ? items.filter((x) => codeKey(x.colorCode) === key) : items;
  const pool = matches.length ? matches : items.filter((x) => !x.colorCode);
  return { item: pool.length === 1 ? pool[0] : undefined, ambiguous: pool.length > 1 };
}
