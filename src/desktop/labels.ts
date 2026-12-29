import type {
  Brand,
  FilamentFinish,
  FilamentSpec,
  MaterialType,
  SpoolFormat,
  SpoolStatus,
} from '@shared/types';
import { hexToRgb, rgbToHsl, rgbToLab } from '@shared/colorUtils';

export const STATUS_META: Record<SpoolStatus, { label: string; short: string; color: string }> = {
  unopened: { label: '未拆封', short: '未拆', color: '#F2F3F5' },
  opened: { label: '已拆封', short: '已拆', color: '#F5A524' },
  in_ams: { label: '在机', short: '在机', color: '#14C65A' },
  empty: { label: '已用完', short: '用完', color: '#5C6068' },
};

export const STATUS_ORDER: SpoolStatus[] = ['unopened', 'opened', 'in_ams', 'empty'];

export const FORMAT_LABEL: Record<SpoolFormat, string> = {
  spool: '带料盘',
  refill: '补充装',
};

export const FINISH_LABEL: Record<FilamentFinish, string> = {
  glossy: '亮面',
  matte: '哑光',
  silk: '丝绸',
  metallic: '金属',
  sparkle: '闪光',
  translucent: '半透明',
  glow: '夜光',
  cf: '碳纤维',
  gf: '玻纤',
  wood: '木质',
  marble: '大理石',
};

export const MATERIAL_OPTIONS: MaterialType[] = [
  'PLA',
  'PETG',
  'ABS',
  'ASA',
  'TPU',
  'PA',
  'PC',
  'PET',
  'PPS',
  'PVA',
  'PVB',
  'CoPE',
  'Support',
  'Other',
];

export const FINISH_OPTIONS = Object.keys(FINISH_LABEL) as FilamentFinish[];

export function formatColorLabel(spec: { colorName: string; colorNameEn?: string }): string {
  if (spec.colorNameEn && spec.colorNameEn !== spec.colorName) {
    return `${spec.colorName} (${spec.colorNameEn})`;
  }
  return spec.colorName;
}

export function formatWeight(grams: number): string {
  if (grams >= 1000) {
    return `${(grams / 1000).toFixed(grams % 1000 === 0 ? 0 : 2)} kg`;
  }
  return `${Math.round(grams)} g`;
}

/** 2026-12-25 -> 2026年12月25日 */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return y && m && d ? `${y}年${m}月${d}日` : iso;
}

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 10) return '刚刚';
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  return iso.slice(5, 16).replace('T', ' ');
}

/** 规格的可搜索文本（色号、中英文名、系列、材质、品牌、条码） */
export function specHaystack(spec: FilamentSpec, brandName = ''): string {
  return [
    spec.colorCode,
    spec.product?.sku,
    spec.product?.modelCode,
    spec.product?.barcode,
    (spec.diameterMm ?? 1.75) + 'mm',
    spec.colorName,
    spec.colorNameEn,
    spec.series,
    spec.material,
    // 系列名多是英文，补上质感的中文，搜 “哑光” “丝绸” 也能找到
    spec.finish && spec.finish !== 'glossy' ? FINISH_LABEL[spec.finish] : undefined,
    brandName,
    ...spec.barcodes,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export { matchesQuery } from '@shared/catalogQuery';

/** 国内线上销量的大致顺序 */
const BRAND_ORDER = ['bambu-lab', 'r3d', 'creality', 'sunlu', 'jayo', 'esun', 'cailab'];

const ORDER_KEY = 'brand.order';

/** 用户拖出来的品牌顺序；没拖过时为空 */
export function loadBrandOrder(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveBrandOrder(ids: string[]): void {
  localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
}

/** 有颜色的品牌。拖过就按拖的顺序，新品牌接在后面；没拖过则拓竹在前，其次手上有货的，再按销量 */
export function brandsWithSpecs(
  brands: Brand[],
  specs: FilamentSpec[],
  owned?: Map<string, number>,
  saved = loadBrandOrder(),
): Brand[] {
  const placed = new Map(saved.map((id, i) => [id, i]));
  const stock = new Map<string, number>();
  for (const s of specs) stock.set(s.brandId, (stock.get(s.brandId) ?? 0) + (owned?.get(s.id) ?? 0));
  const order = (b: Brand) => (BRAND_ORDER.indexOf(b.id) + 100) % 100;
  return brands
    .filter((b) => stock.has(b.id))
    .sort(
      (a, b) =>
        (placed.get(a.id) ?? 999) - (placed.get(b.id) ?? 999) ||
        Number(b.id === 'bambu-lab') - Number(a.id === 'bambu-lab') ||
        stock.get(b.id)! - stock.get(a.id)! ||
        order(a) - order(b),
    );
}

const BAMBU_SERIES = [
  'PLA Basic',
  'PLA Matte',
  'PLA Lite',
  'PLA Silk+',
  'PLA Silk',
  'PLA Pure',
  'PLA Tough+',
  'PLA Tough',
  'PLA Translucent',
  'PLA Metal',
  'PLA Galaxy',
  'PLA Sparkle',
  'PLA Marble',
  'PLA Wood',
  'PLA Glow',
  'PLA-CF',
  'PETG HF',
  'PETG Basic',
  'PETG Matte',
  'PETG Translucent',
  'PETG-CF',
];

/** 常用系列排前面；第三方目录本身已按常用程度排列，保持原顺序 */
export function seriesRank(spec: FilamentSpec): number {
  if (spec.brandId !== 'bambu-lab') return 100;
  const i = BAMBU_SERIES.indexOf(spec.series);
  return i < 0 ? BAMBU_SERIES.length : i;
}

/** 在深色界面上容易融进背景的颜色，需要额外描边 */
export function isDarkHex(hex: string): boolean {
  const { r, g, b } = hexToRgb(hex);
  return rgbToLab(r, g, b).l < 34;
}

/** 色卡排序键：彩色按色相走一圈，中性色按明度排在最后 */
export function hueRank(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const { h, s, l } = rgbToHsl(r, g, b);
  if (s < 12 || l < 8 || (l > 92 && s < 60)) return 1000 + (100 - l);
  return ((h + 20) % 360) + l / 1000;
}
