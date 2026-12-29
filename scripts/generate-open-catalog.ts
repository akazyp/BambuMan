/**
 * 将两个上游项目的本地快照转换为离线目录。版本号、来源、筛选规则见 docs/catalog.md。
 * 只读取结构化产品字段，不复制图片、商铺链接、自由文本、用户名或贡献记录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commonColorName } from '../src/shared/colorAliases';
import type { FilamentSpec, MaterialType, FilamentFinish } from '../src/shared/types';

type Row = Omit<FilamentSpec, 'isBuiltin' | 'barcodes'>;
const [ofd, spoolman] = process.argv.slice(2);
if (!ofd || !spoolman) throw new Error('请传入 Open Filament Database 和 SpoolmanDB 两个项目根目录');
const root = fileURLToPath(new URL('../', import.meta.url));
const brands: Record<string, string> = {
  sunlu: 'sunlu',
  esun_3d: 'esun',
  cai_lab: 'cailab',
  creality: 'creality',
  jayo: 'jayo',
  polymaker: 'polymaker',
  polylite: 'polymaker',
  polyflex: 'polymaker',
  polymide: 'polymaker',
  polysonic: 'polymaker',
};
const seriesAlias: Record<string, string> = {
  'polymaker/PLA/polycast': 'PolyCast',
  'sunlu/PLA/high_speed_pla+': 'PLA+ 快打',
  'esun_3d/PLA/pla_matte': 'PLA Matte',
  'esun_3d/PLA/pla_basic': 'PLA Basic',
};
const names: Record<string, string> = {
  Natural: '本色',
  Clear: '透明',
  Translucent: '半透明',
  Magenta: '品红色',
  Gold: '金色',
  Golden: '金色',
  'Polymaker Teal': '孔雀蓝绿',
  Microfiber: '超细纤维',
  'Ivory White': '象牙白',
  Midnight: '午夜蓝',
  'Matcha Green': '抹茶绿',
  'Lemon Yellow': '柠檬黄',
  'Cotton White': '棉白',
  'Jet Black': '墨黑',
  Tangerine: '橘色',
  'Deep Black': '深黑色',
  'Galaxy Black': '星空黑',
  'Galaxy Blue': '星空蓝',
  Wood: '木色',
  Oak: '橡木色',
  'Coffee Brown': '咖啡棕',
  'Lavender Purple': '薰衣草紫',
  'Sunny Orange': '日光橙',
  'Vivid Yellow': '亮黄色',
  'Cherry Red': '樱桃红',
  'Grass Green': '草绿色',
  'Lake Blue': '湖蓝色',
  'Hunter Green': '猎人绿',
  'Olive Green': '橄榄绿',
  'Rose Gold': '玫瑰金',
  'Ice Blue': '冰蓝色',
  'Banana Yellow': '香蕉黄',
  'Almond Yellow': '杏仁黄',
  'Light Khaki': '浅卡其色',
  Lilac: '丁香紫',
  'Milk White': '奶白色',
  'Strawberry Red': '草莓红',
  'Deep Blue': '深蓝色',
  'White Marble': '白大理石',
  'Blood Red': '血红色',
  'Iron Grey': '铁灰色',
};
const nameFor = (english: string) => names[english] ?? commonColorName(english) ?? english;
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const dirs = (dir: string) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
const materialFor = (name: string, series: string): MaterialType => {
  // 官方列为 PVB，部分社区快照放在 PLA 文件夹下。
  if (/^PolyCast\b/i.test(series)) return 'PVB';
  if (series === 'PC-ABS') return 'PC';
  if (/^PA(?:6|12)$/.test(name)) return 'PA';
  if (['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PA', 'PC', 'PET', 'PPS', 'PVA', 'PVB', 'CoPE'].includes(name))
    return name as MaterialType;
  return 'Other';
};
function finish(series: string, traits: Record<string, boolean> = {}): FilamentFinish {
  if (traits.silk || /silk/i.test(series)) return 'silk';
  if (traits.translucent || /translucent|transparent/i.test(series)) return 'translucent';
  if (traits.matte || /matte/i.test(series)) return 'matte';
  if (/carbon fiber|\bCF\b/i.test(series)) return 'cf';
  if (/glass fiber|\bGF\b/i.test(series)) return 'gf';
  if (/wood/i.test(series)) return 'wood';
  if (/marble/i.test(series)) return 'marble';
  if (/glow/i.test(series)) return 'glow';
  if (/galaxy|sparkle|glitter/i.test(series)) return 'sparkle';
  if (/metal/i.test(series)) return 'metallic';
  return 'glossy';
}
function temperature(min: number, max: number) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return;
  return (min === max ? String(min) : min + '-' + max) + '℃';
}
type Size = {
  diameter: number;
  filament_weight: number;
  empty_spool_weight?: number;
  article_number?: string;
  gtin?: string;
  discontinued?: boolean;
  spool_refill?: boolean;
};
function validGtin(value?: string) {
  if (!value || !/^(?:\d{8}|\d{12,14})$/.test(value)) return;
  const check = Array.from(value)
    .reverse()
    .reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3), 0);
  if (check % 10 === 0) return value;
}
const rows: Row[] = [];
const occupied = new Set<string>();
function add(row: Row, sourceKey: string) {
  if (occupied.has(row.id)) row.id = sourceKey;
  if (occupied.has(row.id) || !row.colorName || !row.series || row.id.length > 256)
    throw new Error('重复或无效的标识 ' + row.id);
  occupied.add(row.id);
  rows.push(row);
}
for (const [brand, brandId] of Object.entries(brands)) {
  const base = path.join(ofd, 'data', brand);
  for (const mat of dirs(base))
    for (const line of dirs(path.join(base, mat))) {
      const folder = path.join(base, mat, line);
      const file = read(path.join(folder, 'filament.json'));
      const series =
        seriesAlias[[brand, mat, line].join('/')] ??
        String(file.name)
          .trim()
          .replace(/\bPolylite\b/gi, 'PolyLite')
          .replace(/\bPolymax\b/gi, 'PolyMax')
          .replace(/\bPolyflex\b/gi, 'PolyFlex')
          .replace(/\bPolysonic\b/gi, 'PolySonic');
      const material = materialFor(mat, series);
      for (const variant of dirs(folder)) {
        const dir = path.join(folder, variant);
        const v = read(path.join(dir, 'variant.json'));
        const sizes = read(path.join(dir, 'sizes.json')) as Size[];
        const colors = [v.color_hex].flat().map((s) => s.toUpperCase());
        if (v.discontinued || file.discontinued || !colors.every((s) => /^#[\dA-F]{6}$/.test(s))) continue;
        // 每个颜色选择一个常用盘型。规格改变时必须重新确认净重，条码不跨盘型复用。
        const grade = (s: Size) =>
          (s.filament_weight === 1000 ? 8 : 0) +
          (s.article_number ? 2 : 0) +
          (s.gtin ? 1 : 0) +
          (s.spool_refill ? 0 : 4);
        const eligible = sizes.filter(
          (s) =>
            !s.discontinued &&
            s.diameter === 1.75 &&
            Number.isInteger(s.filament_weight) &&
            s.filament_weight >= 250,
        );
        const preferred = eligible.sort((a, b) => grade(b) - grade(a))[0];
        if (!preferred) continue;
        const colorCode =
          brand === 'cai_lab' ? v.name.match(/\s(G(?:\d+|CL))$/i)?.[1]?.toUpperCase() : undefined;
        const colorNameEn = colorCode ? v.name.slice(0, -colorCode.length).trim() : v.name.trim();
        const colorName = nameFor(colorNameEn);
        const sku = preferred.article_number?.trim() || undefined;
        const barcode = validGtin(preferred.gtin?.trim());
        const id =
          sku && brandId === 'polymaker'
            ? 'catalog-' + brandId + '-' + sku
            : [brandId, series, colorName].join('-').replace(/\s+/g, '_');
        add(
          {
            id,
            brandId,
            material,
            series,
            colorName,
            colorNameEn,
            colorCode,
            colorHex: colors[0],
            secondaryHex: colors[1],
            diameterMm: preferred.diameter,
            netWeightG: preferred.filament_weight,
            spoolTareG: preferred.empty_spool_weight,
            tempNozzle: temperature(file.min_print_temperature, file.max_print_temperature),
            tempBed: temperature(file.min_bed_temperature, file.max_bed_temperature),
            finish: finish(series, v.traits),
            amsCompatible: false,
            product: {
              sku,
              barcode,
              amsStatus: '未确认',
              listedFormat:
                preferred.spool_refill === undefined
                  ? undefined
                  : preferred.spool_refill
                    ? 'refill'
                    : 'spool',
            },
            extra: {
              colorRef: true,
              source: 'OFD',
              variantId: v.uuid,
              ...(colors.length > 1 ? { colorType: '多拼色' } : {}),
              ...(colors[2] ? { thirdHex: colors[2] } : {}),
            },
          },
          'ofd-' + v.uuid,
        );
      }
    }
}
type Spoolman = {
  name: string;
  material: string;
  diameters: number[];
  weights: { weight: number; spool_weight?: number }[];
  colors: { name: string; hex: string; translucent?: boolean }[];
  extruder_temp: number;
  bed_temp: number;
};
for (const item of read(path.join(spoolman, 'filaments', 'r3d.json')).filaments as Spoolman[]) {
  if (!item.diameters.includes(1.75)) continue;
  const choice = item.weights.find((w) => w.weight === 1000);
  if (!choice) continue;
  const series = (item.material + ' ' + item.name.replace('{color_name}', '')).trim();
  for (const color of item.colors) {
    const colorName = nameFor(color.name);
    const id = ['r3d', series, colorName].join('-').replace(/\s+/g, '_');
    add(
      {
        id,
        brandId: 'r3d',
        material: materialFor(item.material, series),
        series,
        colorName,
        colorNameEn: color.name,
        colorHex: '#' + color.hex.toUpperCase(),
        diameterMm: 1.75,
        netWeightG: choice.weight,
        spoolTareG: choice.spool_weight,
        tempNozzle: temperature(item.extruder_temp, item.extruder_temp),
        tempBed: temperature(item.bed_temp, item.bed_temp),
        finish: color.translucent ? 'translucent' : finish(series),
        amsCompatible: false,
        product: { amsStatus: '未确认' },
        extra: { colorRef: true, source: 'SpoolmanDB' },
      },
      id + '-' + color.hex,
    );
  }
}
// 一个商品编码或条码指向多款时不得被自动选中。
for (const key of ['sku', 'barcode'] as const) {
  const count = new Map<string, number>();
  for (const r of rows) {
    const value = r.product?.[key]?.toUpperCase();
    if (value) count.set(value, (count.get(value) ?? 0) + 1);
  }
  for (const r of rows) {
    const v = r.product?.[key]?.toUpperCase();
    if (v && count.get(v)! > 1) delete r.product![key];
  }
}
const output = path.join(root, 'src/shared/openFilaments.json');
const content = '[\n' + rows.map((row) => JSON.stringify(row)).join(',\n') + '\n]\n';
if (process.argv.includes('--check')) {
  if (fs.readFileSync(output, 'utf8') !== content) throw new Error('生成的目录与已提交的快照不一致');
} else fs.writeFileSync(output, content);
console.log('已核对 ' + rows.length + ' 条第三方色卡');
