import { diameterOf, readDiameter } from '../src/shared/diameter';
import { codeKey, resolveColor } from '../src/shared/colorCodes';
import {
  ALL_COLOR_NAMES,
  colorNames,
  commonColorName,
  normalizeName,
  sameColorName,
} from '../src/shared/colorAliases';
import type {
  Brand,
  FilamentFinish,
  FilamentSpec,
  LabelDraft,
  LabelMemory,
  LabelRaw,
  MaterialType,
  OcrLine,
  SpoolFormat,
} from '../src/shared/types';
import {
  compareTempRanges,
  extractLabelSignals,
  findTemplateByAlias,
  inferPartialBrandAndSpec,
  isNoiseLine,
  resolveBrandForTemplate,
  type PartialBrandSpecInference,
} from './labelProfiles';

/** 识别第三方耗材标签：先按“字段名：值”读，再用品牌目录和用户确认过的记忆补齐 */

const BRAND_PATTERNS: Array<[RegExp, string, string?]> = [
  [/\be\s*sun\b|易生/i, 'esun'],
  [/sun\s*lu|三绿/i, 'sunlu'],
  [/\bjayo\b/i, 'jayo'],
  [/\br3d\b/i, 'r3d'],
  [/creality|创想三维/i, 'creality'],
  [/cailab|彩多屋|多彩屋/i, 'cailab'],
  [/great\s*simple|大简/i, 'greatsimple'],
  [/\blanbo\b|rambery|兰博/i, 'lanbo'],
  [/polymaker|polylite|polyterra|panchroma/i, 'polymaker'],
  [/tinmorry|天瑞/i, '', '天瑞 Tinmorry'],
  [/elegoo|爱乐酷|智能派/i, '', '爱乐酷 ELEGOO'],
  [/anycubic|纵维立方/i, '', '纵维立方 Anycubic'],
  [/flashforge|闪铸/i, '', '闪铸 Flashforge'],
  [/kexcelled|科赛尔/i, '', 'Kexcelled'],
  [/overture/i, '', 'Overture'],
  [/kingroon/i, '', 'Kingroon'],
  [/eryone/i, '', 'Eryone'],
  [/魔创/, '', '魔创'],
  [/爱丽兹|\baliz\b/i, '', '爱丽兹 ALIZ'],
  [/彩格/, '', '彩格'],
  [/\bprusament\b/i, '', 'Prusament'],
  [/\bcolorfabb\b/i, '', 'colorFabb'],
];
const FUZZY: Array<[string, string]> = [
  ['sunlu', 'sunlu'],
  ['creality', 'creality'],
  ['polymaker', 'polymaker'],
  ['cailab', 'cailab'],
];

const FIELDS = {
  code: [
    '厂商色号',
    '颜色编号',
    '颜色编码',
    '色号',
    '色碼',
    '色码',
    '色番',
    'color code',
    'colour code',
    'color no',
    'colour no',
    'color number',
    'colour number',
    'filament code',
    '耗材编码',
  ],
  color: ['颜色名称', '颜色', '色彩', '色名', 'colour', 'color name', 'color', 'farbe', 'couleur', 'colore'],
  product: [
    '产品名称',
    '产品型号',
    '商品名称',
    '耗材名称',
    '耗材型号',
    '品名',
    '名称',
    '型号',
    '材质',
    '材料',
    '类型',
    '规格',
    '产品',
    'product name',
    'filament name',
    'filament type',
    'material name',
    'product',
    'material',
    'model',
    'type',
    'item',
    'spec',
    'specification',
    'modell',
    'matériau',
    '素材',
    '商品名',
    '製品名',
  ],
  weight: [
    '净重',
    '净含量',
    '内容量',
    '重量',
    'net weight',
    'net wt',
    'net. wt',
    'n.w',
    'nw',
    'weight',
    'nettogewicht',
    'poids net',
    '正味重量',
  ],
  bed: [
    '热床温度',
    '底板温度',
    '平台温度',
    '热床',
    'bed temperature',
    'bed temp',
    'heated bed',
    'heatbed',
    'build plate',
    'plate temp',
    'bed',
  ],
  nozzle: [
    '打印温度',
    '喷嘴温度',
    '喷头温度',
    '挤出温度',
    '建议温度',
    '推荐温度',
    'printing temperature',
    'print temperature',
    'printing temp',
    'print temp',
    'nozzle temperature',
    'nozzle temp',
    'extruder temperature',
    'extruder temp',
    'nozzle',
  ],
  brand: ['品牌', '厂商', '厂家', 'brand', 'manufacturer', 'marke', 'marque'],
  skip: [
    '序列号',
    '商品编号',
    '货号',
    '批次号',
    '生产批号',
    '批次',
    '批号',
    '生产日期',
    '制造日期',
    '日期',
    '毛重',
    '总重',
    '线径',
    '丝径',
    '直径',
    '长度',
    '公差',
    '精度',
    '尺寸',
    '地址',
    '电话',
    '网址',
    '执行标准',
    '合格证',
    '检验',
    '产地',
    'batch no',
    'batch',
    'lot no',
    'lot',
    'mfg date',
    'prod date',
    'date',
    'g.w',
    'gw',
    'gross weight',
    'gross wt',
    'diameter',
    'tolerance',
    'length',
    'qty',
    's/n',
    'sn',
    'sku',
    'p/n',
    'pn',
    'made in',
    'barcode',
    'ean',
    'upc',
  ],
} as const;
type Field = keyof typeof FIELDS;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, '[\\s\\-]*');
const alt = (list: readonly string[]) =>
  list.map((s) => esc(s) + (/[a-z]$/i.test(s) ? '(?![a-z])' : '')).join('|');
const ALL_LABELS = alt(
  Object.values(FIELDS)
    .flat()
    .sort((a, b) => b.length - a.length),
);
const FIELD_RE = (Object.entries(FIELDS) as Array<[Field, readonly string[]]>).map(
  ([k, v]) =>
    [
      k,
      new RegExp(
        `^[\\s·•*]*(?:${alt([...v].sort((a, b) => b.length - a.length))})(?:[\\s/|()（）.\\-]*(?:${ALL_LABELS}))*(?:\\s*[(（]\\s*(?:kg|g|公斤|千克|克|℃|°c|mm)\\s*[)）])?[\\s.)）]*[:：]?\\s*(.*)$`,
        'i',
      ),
    ] as const,
);

const KEY_START_ENTRIES: Array<[Field, RegExp]> = (
  Object.entries(FIELDS) as Array<[Field, readonly string[]]>
)
  .flatMap(([k, list]) => list.map((label) => [k, label] as const))
  .sort((a, b) => b[1].length - a[1].length)
  .map(([k, label]) => [
    k,
    new RegExp(`^[\\s·•*]*(?:${esc(label)}${/[a-z]$/i.test(label) ? '(?![a-z])' : ''})`, 'i'),
  ]);

const MULTI_FIELD_BREAK = new RegExp(
  `(?:\\s+|[|;；]\\s*)(?=(?:${alt([
    ...FIELDS.code,
    '净重',
    '毛重',
    '总重',
    '颜色',
    '色彩',
    '品名',
    '产品名称',
    '产品型号',
    '材质',
    '材料',
    '型号',
    '打印温度',
    '喷嘴温度',
    '热床温度',
    '底板温度',
    '批次号',
    '批号',
    '生产日期',
    '线径',
    'net weight',
    'net wt',
    'n.w',
    'gross weight',
    'gross wt',
    'g.w',
    'batch no',
    'lot no',
  ])})(?:[\\s/|()（）.:：]|\\d)|(?:${ALL_LABELS})\\s*[:：])`,
  'gi',
);

const MATERIALS: Array<[RegExp, MaterialType]> = [
  [/支撑(材料|耗材|料)|\bsupport\s+(for|material|filament)/i, 'Support'],
  [/\bpetg/i, 'PETG'],
  [/\bpps/i, 'PPS'],
  [/\bpet(?![a-z])/i, 'PET'],
  [/\btpu|\btpe/i, 'TPU'],
  [/\basa(?![a-z])/i, 'ASA'],
  [/\babs(?![a-z])/i, 'ABS'],
  [/\bpva(?![a-z])/i, 'PVA'],
  [/\bpvb(?![a-z])/i, 'PVB'],
  [/\bcope(?![a-z])/i, 'CoPE'],
  [/\b(paht|pa6|pa12|ppa|pa-cf|nylon)|尼龙/i, 'PA'],
  [/\b[ae]?pla(?![a-z])/i, 'PLA'],
  [/\bpc(?![a-z])/i, 'PC'],
];
const findMaterial = (t: string): MaterialType | undefined => MATERIALS.find(([re]) => re.test(t))?.[1];

interface Cell {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FieldMatch {
  key: Field;
  value: string;
  unit?: 'kg' | 'g';
}

interface ReadFieldsResult {
  fields: Partial<Record<Field, string>>;
  weightUnit?: 'kg' | 'g';
  usedCells: Set<Cell>;
  skipCells: Set<Cell>;
}

const toCells = (lines: OcrLine[]): Cell[] =>
  lines.map((l, i) => ({
    text: l.text.trim(),
    x: l.x ?? 0,
    y: l.y ?? i * 0.05,
    w: l.w ?? 1,
    h: l.h ?? 0.04,
  }));

function extractWeightUnit(header: string): 'kg' | 'g' | undefined {
  if (/[(（]\s*(?:kg|公斤|千克)\s*[)）]/i.test(header)) return 'kg';
  if (/[(（]\s*(?:g|克)\s*[)）]/i.test(header)) return 'g';
  return undefined;
}

function matchFieldCell(rawText: string): FieldMatch | undefined {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;

  // 带冒号的多语种表头（如 “颜色 / Color / Farbe：黑色 Black”、“净重(kg)：0.5”）
  const colonIdx = trimmed.search(/[:：]/);
  if (colonIdx > 0 && colonIdx <= 42) {
    const head = trimmed.slice(0, colonIdx).trim();
    if (!/https?$/i.test(head) && !/\d/.test(head) && !findMaterial(head)) {
      const hit = KEY_START_ENTRIES.find(([, re]) => re.test(head));
      if (hit) {
        const value = trimmed.slice(colonIdx + 1).trim();
        return { key: hit[0], value, unit: hit[0] === 'weight' ? extractWeightUnit(head) : undefined };
      }
    }
  }

  // 无冒号表头或“字段 值”（如 “净重 1kg”、“毛重 1.3kg”、“颜色 Color”）
  for (const [key, re] of FIELD_RE) {
    const m = re.exec(trimmed);
    if (!m) continue;
    const headPart = trimmed.slice(0, trimmed.length - m[1].length);
    const unit = key === 'weight' ? extractWeightUnit(headPart) : undefined;
    return { key, value: m[1].trim(), unit };
  }
  return undefined;
}

/** 单行含多个字段时拆开（如 “毛重 1.3kg 净重 1kg”、“颜色：黑色  净重：1kg”），不拆双语表头 */
function splitMultiFieldText(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  MULTI_FIELD_BREAK.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MULTI_FIELD_BREAK.exec(text)) !== null) {
    const cut = m.index;
    const prev = text.slice(start, cut).trim();
    const prevMatch = matchFieldCell(prev);
    if (prevMatch && prevMatch.value) {
      parts.push(prev);
      start = cut + m[0].length;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.length > 0 ? parts : [text.trim()];
}

const isGrossHeader = (t: string) => /毛重|总重|gross\s*(?:weight|wt\.?)|g\.?\s*w\.?/i.test(t);
const looksLikeWeight = (t: string) => /\d+(?:[.,]\d+)?\s*(?:kg(?![a-z])|g(?![a-z])|公斤|千克|克)/i.test(t);
const looksLikeSkipValue = (t: string) =>
  /^\s*(?:[\d\-/.:#\s]+|\d+(?:[.,]\d+)?\s*(?:mm|cm|m|kg|g|%|克|公斤|千克)|[a-z]{0,4}\d{4,}[a-z0-9-]*)\s*$/i.test(
    t,
  );

/** 读出“颜色：黑色”这类字段；值可能在同一格、右边一格，或正下方一格 */
function readFields(cells: Cell[]): ReadFieldsResult {
  const fields: Partial<Record<Field, string>> = {};
  let weightUnit: 'kg' | 'g' | undefined;
  const usedCells = new Set<Cell>();
  const skipCells = new Set<Cell>();
  const isLabel = (t: string) => Boolean(matchFieldCell(t));

  for (const c of cells) {
    const segments = splitMultiFieldText(c.text);
    if (segments.length > 1) {
      let allSkip = true;
      for (const seg of segments) {
        const matched = matchFieldCell(seg);
        if (!matched) {
          allSkip = false;
          continue;
        }
        if (matched.key === 'skip') continue;
        allSkip = false;
        if (matched.value && !fields[matched.key]) {
          fields[matched.key] = matched.value;
          if (matched.key === 'weight' && matched.unit) weightUnit = matched.unit;
        }
      }
      if (allSkip) skipCells.add(c);
      continue;
    }

    const matched = matchFieldCell(c.text);
    if (!matched) continue;

    if (matched.value) {
      if (matched.key === 'skip') {
        skipCells.add(c);
      } else if (!fields[matched.key]) {
        fields[matched.key] = matched.value;
        if (matched.key === 'weight' && matched.unit) weightUnit = matched.unit;
      }
      continue;
    }

    // 值不在同一格：优先找同行右侧，其次找正下方
    const mid = c.y + c.h / 2;
    const rightCandidates = cells
      .filter(
        (o) =>
          o !== c &&
          o.x >= c.x + c.w * 0.5 &&
          o.x > c.x &&
          Math.abs(o.y + o.h / 2 - mid) < Math.max(c.h, o.h) * 0.75,
      )
      .sort((a, b) => a.x - b.x);
    const rightCells: Cell[] = [];
    for (const o of rightCandidates) {
      if (isLabel(o.text)) break;
      if (rightCells.length > 0) {
        const prev = rightCells[rightCells.length - 1];
        if (o.x - (prev.x + prev.w) > Math.max(prev.h, o.h) * 1.8) break;
      }
      rightCells.push(o);
    }

    const below = cells
      .filter(
        (o) =>
          o !== c &&
          o.y > mid &&
          o.y - (c.y + c.h) < Math.max(c.h, o.h) * 2.2 &&
          o.x < c.x + c.w + 0.02 &&
          o.x + o.w > c.x - 0.02,
      )
      .sort((a, b) => a.y - b.y)[0];
    const belowCell = below && !isLabel(below.text) ? below : undefined;

    if (matched.key === 'skip') {
      skipCells.add(c);
      if (rightCells.length > 0) {
        for (const o of rightCells) skipCells.add(o);
      } else if (
        belowCell &&
        (isGrossHeader(c.text) ? looksLikeWeight(belowCell.text) : looksLikeSkipValue(belowCell.text))
      ) {
        skipCells.add(belowCell);
      }
      continue;
    }

    const chosen = rightCells.length > 0 ? rightCells : belowCell ? [belowCell] : [];
    const value = chosen
      .map((o) => o.text)
      .join(' ')
      .trim();
    if (value && !fields[matched.key]) {
      fields[matched.key] = value;
      if (matched.key === 'weight' && matched.unit) weightUnit = matched.unit;
      for (const o of chosen) usedCells.add(o);
    }
  }

  return { fields, weightUnit, usedCells, skipCells };
}

/** 系列特征：写法千变万化（“高速哑光PLA”“Matte High Speed PLA”），比特征而不比字面 */
const FEATURES: Array<[string, RegExp, string]> = [
  ['plus', /(pla|petg|abs|asa|tpu)\s*(\+|plus\b|pro\b)|\+/i, '+'],
  ['v2', /2\.0/, ' 2.0'],
  ['matte', /matt?e?\b|哑光|磨砂/i, ' Matte'],
  ['silk', /silk|丝绸/i, ' Silk'],
  ['hs', /快打|高速|快速|high\s*-?\s*speed|hyper|rapid|\bhs\b|\bhf\b/i, ' 高速'],
  ['lite', /\blite\b|轻享|经济/i, ' Lite'],
  ['basic', /\bbasic\b|基础/i, ' Basic'],
  ['classic', /classic/i, ' Classic'],
  ['meta', /\bmeta\b/i, ' Meta'],
  ['marble', /marble|大理石/i, ' 大理石'],
  ['glow', /glow|luminous|夜光/i, ' 夜光'],
  ['wood', /wood|木质|木纹/i, ' 木质'],
  ['clear', /transparent|translucent|\bclear\b|透明/i, ' 透明'],
  ['metal', /metal(lic)?\b|金属/i, ' 金属'],
  ['galaxy', /galaxy|sparkle|twinkl|starry|stardust|银河|闪光|星尘|星空/i, ' 闪光'],
  ['cf', /[-\s]cf\b|carbon|碳纤/i, '-CF'],
  ['gf', /[-\s]gf\b|glass\s*fib|玻纤/i, '-GF'],
  ['light', /light\s*weight|\blw\b|轻质/i, ' 轻质'],
  ['95a', /95\s*a/i, ' 95A'],
  ['90a', /90\s*a/i, ' 90A'],
  ['85a', /85\s*a/i, ' 85A'],
  ['64d', /64\s*d/i, ' 64D'],
  ['multi', /双色|三色|dual|tri-?\s*colou?r/i, ' 多色'],
];
const featuresOf = (t: string): string[] => FEATURES.filter(([, re]) => re.test(t)).map(([k]) => k);
const FINISH_OF: Array<[string, FilamentFinish]> = [
  ['matte', 'matte'],
  ['silk', 'silk'],
  ['marble', 'marble'],
  ['glow', 'glow'],
  ['wood', 'wood'],
  ['cf', 'cf'],
  ['gf', 'gf'],
  ['metal', 'metallic'],
  ['galaxy', 'sparkle'],
  ['clear', 'translucent'],
];

const GENERIC =
  /filament|printer|printt?ing|3d|打印|耗材|线材|合格|检验|certificate|quality|made|china|net|weight|kg|lbs|\bmm\b|temp|温度|color|colour|颜色|refill|spool|warning|注意|http|www|\.com|rohs|\bgts\b|适用|适配|兼容|compatible|bambu|拓竹|℃|°c/i;

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** 去掉“适用拓竹 / Compatible with Bambu Lab”，它说的是能用在哪，不是品牌 */
export function stripCompatibility(text: string): string {
  return text
    .replace(
      /(?:适用(?:于|机型)?|适配|兼容|支持|通用|可用(?:于)?|compatible\s+with|works?\s+with|suitable\s+for|designed\s+for)\s*[:：]?\s*\n\s*(?:bambu(?:\s*lab)?|\bbbl\b|拓竹)[^\n]*/gi,
      ' ',
    )
    .replace(
      /(?:适用|适配|兼容|支持|通用|可用|专用|compatible|suitable|designed|works?\s+with|fits?\b|for\b)[^\n]{0,24}?(?:bambu(?:\s*lab)?|\bbbl\b|拓竹)[^\n]*|(?:bambu(?:\s*lab)?|\bbbl\b|拓竹)[^\n]{0,16}(?:适用|适配|兼容|通用|可用|专用|compatible|ready)[^\n]*/gi,
      ' ',
    );
}

/** 已从个人目录删除的商标仍需识别，以免被当作新品牌或其他厂商的耗材。 */
export function removedLabelBrand(text: string, active: Brand[], removed: Brand[]) {
  if (!removed.length) return;
  const clean = stripCompatibility(text);
  const thirdParty = detectThirdPartyBrand(clean, [...active, ...removed]);
  if (thirdParty) return removed.find((b) => b.id === thirdParty.id);
  if (/bambu|拓竹|\bbbl\b/i.test(clean.replace(/\bbambu\s+green\b|拓竹绿/gi, ' '))) {
    return removed.find((b) => b.id === 'bambu-lab');
  }
}

export interface DetectedThirdPartyBrand {
  id?: string;
  name: string;
  /** 仅内置/预设品牌返回稳定键；自建品牌留空，避免原始 raw.brand 在建品牌后漂移 */
  rawKey?: string;
  isPattern?: boolean;
}

/** 文字里认得出的第三方品牌；id 为空表示目录里没有 */
export function detectThirdPartyBrand(text: string, brands: Brand[]): DetectedThirdPartyBrand | undefined {
  for (const [re, id, name] of BRAND_PATTERNS) {
    if (!re.test(text)) continue;
    const rawKey = id || normalizeName(name ?? '');
    const known = brands.find((b) => (id ? b.id === id : sharesWord(b, name ?? '')));
    if (known) return { id: known.id, name: known.name, rawKey, isPattern: true };
    if (name) return { name, rawKey, isPattern: true };
  }
  const low = text.toLowerCase();
  // 商标字体常被认错一个字母或数字（如 SUNLU -> SUNLV / 5UNLU / SUN1U）
  for (const rawWord of low.match(/[a-z0-9]{5,12}/g) ?? []) {
    if (!/[a-z]{3,}/.test(rawWord)) continue;
    const w = rawWord.replace(/0/g, 'o').replace(/1/g, 'l').replace(/5/g, 's');
    const hit = FUZZY.find(([k]) => Math.abs(k.length - w.length) <= 1 && editDistance(k, w) <= 1);
    const known = hit && brands.find((b) => b.id === hit[1]);
    if (known) return { id: known.id, name: known.name, rawKey: known.id, isPattern: true };
  }
  for (const b of brands) {
    if (b.id === 'bambu-lab' || b.isBuiltin) continue;
    const matched = [b.name, b.shortName].some((rawName) => {
      const n = rawName.trim().toLowerCase();
      if (n.length < 2) return false;
      if (/^[a-z0-9\s-]+$/.test(n)) {
        return new RegExp(`(?<![a-z0-9])${esc(n)}(?![a-z0-9])`, 'i').test(text);
      }
      return low.includes(n);
    });
    if (matched) return { id: b.id, name: b.name, isPattern: false };
  }
  // 第三方品牌别名（如 QEZHU -> 已创建的“七竹”自定义品牌）；不增加内置品牌
  const aliasTpl = findTemplateByAlias(text);
  if (aliasTpl) {
    const known = resolveBrandForTemplate(aliasTpl, brands);
    if (known) {
      return {
        id: known.id,
        name: known.name,
        rawKey: normalizeName(aliasTpl.canonicalBrandName),
        isPattern: false,
      };
    }
  }
  return undefined;
}

function hasExplicitBrandConflict(text: string, brands: Brand[]): boolean {
  const hitKeys = new Set<string>();
  for (const [re, id, name] of BRAND_PATTERNS) {
    if (re.test(text)) {
      const known = brands.find((b) => (id ? b.id === id : sharesWord(b, name ?? '')));
      hitKeys.add(known?.id ?? id ?? normalizeName(name ?? ''));
    }
  }
  const low = text.toLowerCase();
  for (const b of brands) {
    if (b.id === 'bambu-lab' || b.isBuiltin) continue;
    const matched = [b.name, b.shortName].some((rawName) => {
      const n = rawName.trim().toLowerCase();
      if (n.length < 2) return false;
      if (/^[a-z0-9\s-]+$/.test(n)) {
        return new RegExp(`(?<![a-z0-9])${esc(n)}(?![a-z0-9])`, 'i').test(text);
      }
      return low.includes(n);
    });
    if (matched) hitKeys.add(b.id);
  }
  return hitKeys.size >= 2;
}

function sharesWord(b: Brand, name: string): boolean {
  const words = name
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const own = `${b.name} ${b.shortName}`.toLowerCase();
  return words.some((w) => own.includes(w));
}

function isPureColorText(t: string): boolean {
  const parts = colorCandidates(t);
  return parts.length > 0 && parts.some((p) => Boolean(commonColorName(p)));
}

/** 版面上最显眼、又不像参数的一行，多半是品牌 */
function guessBrand(cells: Cell[], excluded: Set<Cell>): string | undefined {
  if (cells.length === 0) return undefined;
  const top = Math.min(...cells.map((c) => c.y));
  return cells
    .filter(
      (c) =>
        !excluded.has(c) &&
        /[a-z\u4e00-\u9fa5]{2,}/i.test(c.text) &&
        c.text.length <= 20 &&
        stripCompatibility(c.text).trim().length > 0 &&
        !GENERIC.test(c.text) &&
        !findMaterial(c.text) &&
        !matchFieldCell(c.text) &&
        !commonColorName(c.text) &&
        !isPureColorText(c.text) &&
        !/\d{3,}/.test(c.text),
    )
    .sort((a, b) => b.h * Math.max(0.2, 1.4 - (b.y - top)) - a.h * Math.max(0.2, 1.4 - (a.y - top)))[0]?.text;
}

const wordsOf = (cells: Cell[]): string[] => [
  ...new Set(
    cells
      .flatMap((c) => c.text.toLowerCase().split(/[\s:：/,，;；|()（）]+/))
      .filter((w) => w.length >= 2 && !/\d{4,}/.test(w)),
  ),
];

export function wordSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sb = new Set(b);
  const same = a.filter((w) => sb.has(w)).length;
  return same / (a.length + b.length - same);
}

const GROSS_INLINE_RE =
  /(?:毛重|总重|gross\s*(?:weight|wt\.?)|g\.?\s*w\.?)\s*[:：/()（）]*\s*(?:\d+(?:[.,]\d+)?\s*(?:kg|g|公斤|千克|克))?/gi;

function readWeight(
  field: string | undefined,
  weightUnit: 'kg' | 'g' | undefined,
  text: string,
): number | undefined {
  const parse = (s: string | undefined, allowBare: boolean): number | undefined => {
    if (!s) return undefined;
    const cleaned = s.replace(GROSS_INLINE_RE, ' ');
    const kg = /(?<!\d)(\d+(?:[.,]\d+)?)\s*(?:kg(?![a-z])|公斤|千克)/i.exec(cleaned);
    if (kg) {
      const v = Math.round(parseFloat(kg[1].replace(',', '.')) * 1000);
      if (v >= 100 && v <= 10000) return v;
    }
    const g = /(?<!\d|\.)(\d{3,4})\s*(?:g(?![a-z])(?!\s*\/\s*(?:cm|m|10|min))|克)/i.exec(cleaned);
    if (g) {
      const v = Number(g[1]);
      if (v >= 100 && v <= 10000) return v;
    }
    if (allowBare) {
      const bare = /^\s*(?:约|≈)?\s*(\d+(?:[.,]\d+)?)\s*$/.exec(cleaned);
      if (bare) {
        const n = parseFloat(bare[1].replace(',', '.'));
        const v =
          weightUnit === 'kg'
            ? Math.round(n * 1000)
            : weightUnit === 'g'
              ? Math.round(n)
              : n <= 10
                ? Math.round(n * 1000)
                : Math.round(n);
        if (v >= 100 && v <= 10000) return v;
      }
    }
    return undefined;
  };
  return parse(field, true) ?? parse(text, false);
}

function readTemps(fields: Partial<Record<Field, string>>, text: string): { nozzle?: string; bed?: string } {
  const range = (t: string | undefined, lo: number, hi: number) => {
    for (const m of (t ?? '').matchAll(
      /(?<!\d)(\d{2,3})\s*(?:°?\s*[c℃])?\s*[-–—~～至]\s*(\d{2,3})(?!\d|\s*(?:mm|%|h))/gi,
    )) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (a >= lo && b <= hi && a < b) return `${a}-${b}℃`;
    }
    return undefined;
  };
  return {
    nozzle: range(fields.nozzle, 170, 360) ?? range(text, 170, 360),
    bed: range(fields.bed, 25, 130) ?? range(text, 25, 130),
  };
}

const NON_COLOR_VALUE =
  /^\s*(?:\d+(?:[.,]\d+)?\s*(?:mm|cm|m|kg|g|lb|lbs|℃|°c|°f|%|克|公斤|千克)?|\d{2,3}\s*[-–—~～至]\s*\d{2,3}.*|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|[-–—_/\\|.#\s]+)\s*$/i;
const FINISH_WORDS_RE = /^(?:matte|matt|silk|glossy|sparkle|哑光|磨砂|丝绸|亮光|高光)[\s-]+/i;
const BASIC_EN_COLORS = new Set([
  'black',
  'white',
  'grey',
  'gray',
  'red',
  'yellow',
  'blue',
  'green',
  'orange',
  'purple',
  'violet',
  'pink',
  'brown',
  'cyan',
  'silver',
  'gold',
]);
const ALLOWED_BEFORE_BASIC_COLOR =
  /^(?:pla|petg|abs|asa|tpu|pa|pc|pet|pva|matte|matt|silk|glossy|sparkle|solid|pure|basic|lite|classic|meta|hyper|rapid|high|speed|fast|color|colour|filament|refill|spool)$/i;

function colorCandidates(raw: string): string[] {
  const cleaned = raw
    .replace(/#[0-9a-f]{6}\b/gi, '')
    .replace(/^[:：/|()（）,，.\s]+|[:：/|()（）,，.\s]+$/g, '')
    .trim();
  if (!cleaned) return [];
  const out = new Set<string>();
  const add = (s: string) => {
    const t = s.trim();
    if (t) out.add(t);
  };
  add(cleaned);
  for (const seg of cleaned.split(/[/|()（）,，;；]+/)) {
    const s = seg.trim();
    if (!s) continue;
    add(s);
    for (const m of s.matchAll(/[\u4e00-\u9fa5]{1,12}/g)) add(m[0]);
    for (const m of s.matchAll(/[a-z]+(?:[\s-]+[a-z]+)*/gi)) add(m[0]);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

function stripLeadingFinish(s: string): string {
  return s.replace(FINISH_WORDS_RE, '').trim();
}

function pickExact(list: FilamentSpec[], parts: string[]): FilamentSpec | undefined {
  for (const p of parts) {
    const hit = list.find(
      (s) => sameColorName(s.colorName, p) || (s.colorNameEn && sameColorName(s.colorNameEn, p)),
    );
    if (hit) return hit;
  }
  for (const p of parts) {
    if (commonColorName(p)) continue;
    const stripped = stripLeadingFinish(p);
    if (!stripped || stripped === p) continue;
    const hit = list.find(
      (s) =>
        sameColorName(s.colorName, stripped) || (s.colorNameEn && sameColorName(s.colorNameEn, stripped)),
    );
    if (hit) return hit;
  }
  return undefined;
}

function commonFromParts(parts: string[]): string | undefined {
  for (const p of parts) {
    const c = commonColorName(p);
    if (c) return c;
  }
  for (const p of parts) {
    const stripped = stripLeadingFinish(p);
    if (stripped && stripped !== p) {
      const c = commonColorName(stripped);
      if (c) return c;
    }
  }
  return undefined;
}

const hasName = (text: string, name: string, loose: boolean, brands: Brand[] = []): boolean => {
  if (/^[\x20-\x7e]+$/.test(name)) {
    const re = new RegExp(`(?<![a-z])${esc(name)}(?![a-z])`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (!loose && BASIC_EN_COLORS.has(name.toLowerCase())) {
        // 避免把未知英文色名（如 “Mystery Red”）截断成普通 “Red”
        const before = text.slice(Math.max(0, m.index - 24), m.index);
        const prevWord = /([a-z]+)[\s-]+$/i.exec(before)?.[1];
        if (
          prevWord &&
          !ALLOWED_BEFORE_BASIC_COLOR.test(prevWord) &&
          !detectThirdPartyBrand(prevWord, brands)
        ) {
          continue;
        }
      }
      return true;
    }
    return false;
  }
  // 单个汉字（黑、白）只在颜色字段里才算数
  return (name.length > 1 || loose) && text.replace(/\s+/g, '').includes(name);
};

const nearName = (a: string, b: string) =>
  Boolean(a && b) && (a === b || (a.length >= 4 && editDistance(a, b) <= 1));

/**
 * 在已确认记忆里找可直接复用的候选（解析与实时多帧合并共用，保证冲突校验一致）。
 * - 有材质行：原样要求 raw.series 相同。
 * - 无材质行（局部图，rawSeries 为空）：旧的空串记忆沿用旧规则；
 *   完整图记忆（series 非空）须同品牌、同色、同三位色号、版式充分一致、温度不冲突，
 *   且全部候选只指向同一规格并等于目录唯一推断出的规格，否则一律不复用。
 */
export function matchRememberedLabel(params: {
  raw: LabelRaw;
  words: string[];
  learned: Array<{ m: LabelMemory; spec: FilamentSpec }>;
  inferredSpecId?: string;
}): Array<{ m: LabelMemory; spec: FilamentSpec }> {
  const { raw, words, learned, inferredSpecId } = params;
  const partialMode = !raw.series;
  const layoutTokens = raw.layout ?? [];
  const strict: Array<{ m: LabelMemory; spec: FilamentSpec }> = [];
  const legacy: Array<{ m: LabelMemory; spec: FilamentSpec }> = [];
  for (const item of learned) {
    const { m, spec } = item;
    if (!nearName(m.raw.brand, raw.brand) || m.raw.color !== raw.color) continue;
    if (raw.diameterMm !== undefined && diameterOf(spec) !== raw.diameterMm) continue;
    if (raw.diameterMm === undefined && diameterOf(spec) !== 1.75) continue;
    const isStrict = partialMode && m.raw.series !== '';
    if (!partialMode && m.raw.series !== raw.series) continue;
    // 丢码、换码或曾手工纠正过错误编号时，都需要再核对。
    if (codeKey(m.raw.colorCode) !== codeKey(raw.colorCode)) continue;
    if (spec.colorCode && raw.colorCode && codeKey(spec.colorCode) !== codeKey(raw.colorCode)) continue;
    const nozzleCmp = compareTempRanges(m.raw.tempNozzle ?? spec.tempNozzle, raw.tempNozzle);
    const bedCmp = compareTempRanges(m.raw.tempBed ?? spec.tempBed, raw.tempBed);
    if (nozzleCmp === 'conflict' || bedCmp === 'conflict') continue;
    if (partialMode) {
      const layoutOk =
        Boolean(m.raw.layout?.length && layoutTokens.length) &&
        m.raw.layout!.filter((t) => layoutTokens.includes(t)).length >= Math.min(2, m.raw.layout!.length);
      if (isStrict) {
        if (!m.raw.colorCode || !raw.colorCode) continue;
        if (!layoutOk) continue;
        if (nozzleCmp === 'unknown' && bedCmp === 'unknown') continue;
        strict.push(item);
        continue;
      }
      if (!layoutOk && wordSimilarity(m.words, words) < 0.45) continue;
      legacy.push(item);
      continue;
    }
    legacy.push(item);
  }
  if (strict.length > 0) {
    const ids = new Set(strict.map((x) => x.m.specId));
    if (
      ids.size !== 1 ||
      !inferredSpecId ||
      !ids.has(inferredSpecId) ||
      legacy.some((x) => x.m.specId !== inferredSpecId)
    ) {
      return [];
    }
  }
  return [...strict, ...legacy];
}

// 只读取明确标为色号的字段。SKU、批号、条码、颜色值和普通数字不作为色号。
function readColorNumber(value?: string): string | undefined {
  const code = codeKey(value).replace(/^#\s*/, '');
  if (!/^(?:RAL \d{4}|[A-Z0-9]+(?:[._/-][A-Z0-9]+)*)$/.test(code) || code.length > 40) return;
  if (/^(?:\d+(?:\.\d+)?(?:KG|G|MM)|\d{3}-\d{3}|\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{12,14})$/.test(code)) return;
  if (findMaterial(code) || commonColorName(code) || looksLikeWeight(code)) return;
  return code;
}

export interface ParsedLabel {
  codeConflict?: boolean;
  diameterConflict?: boolean;
  /** 版式和多组参数共同命中。允许实时扫描给出草稿，不能据此直接入库。 */
  matchedLayout?: boolean;
  /** 局部图由目录唯一推断出的规格 id（用于实时合并时复核记忆） */
  inferredSpecId?: string;
  raw: LabelRaw;
  words: string[];
  draft: LabelDraft;
  /** 与用户确认过的标签完全一致 */
  remembered?: LabelMemory;
}

export function parseThirdPartyLabel(
  lines: OcrLine[],
  brands: Brand[],
  specs: FilamentSpec[],
  memory: LabelMemory[],
  format?: SpoolFormat,
): ParsedLabel {
  const cells = toCells(lines).filter((c) => c.text && !isNoiseLine(c.text));
  const measured = readDiameter(cells.map((c) => c.text).join('\n'));
  const diameterMm = measured === 'conflict' ? undefined : measured;
  if (diameterMm !== undefined) specs = specs.filter((s) => diameterOf(s) === diameterMm);
  const signals = extractLabelSignals(cells);
  const { fields, weightUnit, usedCells, skipCells } = readFields(cells);
  for (const idx of signals.certLineIndices) {
    if (cells[idx]) skipCells.add(cells[idx]);
  }
  const codeValues = new Set(
    [
      fields.code,
      ...cells
        .flatMap((c) => splitMultiFieldText(c.text))
        .map(matchFieldCell)
        .filter((m) => m?.key === 'code')
        .map((m) => m?.value),
    ]
      .map(readColorNumber)
      .filter((c): c is string => !!c),
  );
  if (
    signals.colorCode3 &&
    signals.enColorFromCodeLine &&
    (signals.weightFromColorLineG ||
      commonColorName(signals.enColorFromCodeLine) ||
      /marble|matte|silk/i.test(signals.enColorFromCodeLine))
  )
    codeValues.add(signals.colorCode3);
  const codeConflict = codeValues.size > 1;
  const printedCode = codeConflict ? undefined : [...codeValues][0];
  const activeCells = cells.filter((c) => !skipCells.has(c) && matchFieldCell(c.text)?.key !== 'code');
  const structuralNonBrandCells = new Set<Cell>();
  for (const set of [
    signals.colorLineIndices,
    signals.certLineIndices,
    signals.specLineIndices,
    signals.tempLineIndices,
  ]) {
    for (const idx of set) {
      if (cells[idx]) structuralNonBrandCells.add(cells[idx]);
    }
  }
  const text = stripCompatibility(cells.map((c) => c.text).join('\n'));
  const nonSkipText = stripCompatibility(activeCells.map((c) => c.text).join('\n'));
  const words = wordsOf(cells);
  const specById = new Map(specs.map((s) => [s.id, s]));
  const learned = memory.flatMap((m) => {
    const spec = specById.get(m.specId);
    return spec ? [{ m, spec }] : [];
  });

  // ---------- 预先提取温度、净重与初步颜色候选，供多证据局部推断使用 ----------
  const rawTemps = readTemps(fields, nonSkipText);
  const temps = {
    nozzle: fields.nozzle ? rawTemps.nozzle : (signals.dualTemp?.nozzle ?? rawTemps.nozzle),
    bed: fields.bed ? rawTemps.bed : (signals.dualTemp?.bed ?? rawTemps.bed),
  };
  const printedWeightG = readWeight(fields.weight, weightUnit, nonSkipText) ?? signals.weightFromColorLineG;

  const rawColorField = fields.color?.replace(/#[0-9a-f]{6}\b/gi, '').trim();
  const colorField =
    rawColorField &&
    rawColorField.length <= 40 &&
    !NON_COLOR_VALUE.test(rawColorField) &&
    !findMaterial(rawColorField)
      ? rawColorField
      : undefined;

  const preColorCandidates: string[] = [];
  const pushPreColor = (s?: string) => {
    const t = s?.trim();
    if (t && !preColorCandidates.includes(t)) preColorCandidates.push(t);
  };
  if (colorField) {
    for (const p of colorCandidates(colorField)) pushPreColor(p);
  }
  pushPreColor(signals.cnColorFromWeightLine);
  pushPreColor(signals.enColorFromCodeLine);
  if (preColorCandidates.length === 0) {
    for (const c of activeCells) {
      if (matchFieldCell(c.text) || findMaterial(stripCompatibility(c.text)) || looksLikeWeight(c.text))
        continue;
      if (structuralNonBrandCells.has(c)) continue;
      const cleaned = stripCompatibility(c.text).trim();
      if (!cleaned || cleaned.length > 40 || NON_COLOR_VALUE.test(cleaned)) continue;
      const parts = colorCandidates(cleaned);
      if (
        commonFromParts(parts) ||
        pickExact(
          specs.filter((s) => s.brandId !== 'bambu-lab'),
          parts,
        )
      ) {
        for (const p of parts) pushPreColor(p);
        break;
      }
    }
  }

  // ---------- 品牌与材质预先识别 ----------
  const brandSearchText = fields.brand ? `${fields.brand}\n${nonSkipText}` : nonSkipText;
  const explicitConflict = hasExplicitBrandConflict(brandSearchText, brands);
  const found = explicitConflict ? undefined : detectThirdPartyBrand(brandSearchText, brands);
  const aliasTpl = explicitConflict || found ? undefined : findTemplateByAlias(brandSearchText);
  const guessExcluded = new Set<Cell>([...usedCells, ...skipCells, ...structuralNonBrandCells]);
  const guessedBrandText = fields.brand ?? guessBrand(cells, guessExcluded);

  const product =
    (fields.product && findMaterial(fields.product) ? fields.product : undefined) ??
    activeCells.filter((c) => findMaterial(stripCompatibility(c.text))).sort((a, b) => b.h - a.h)[0]?.text ??
    '';
  const explicitMaterial = findMaterial(product) ?? findMaterial(nonSkipText);

  const near = (a: string, b: string) =>
    Boolean(a && b) && (a === b || (a.length >= 4 && editDistance(a, b) <= 1));
  const explicitRawBrand = normalizeName(
    found?.rawKey ?? aliasTpl?.canonicalBrandName ?? fields.brand ?? found?.name ?? '',
  );
  const preTaughtBrand = explicitConflict
    ? undefined
    : (learned.find(({ m }) => explicitRawBrand && near(m.raw.brand, explicitRawBrand)) ??
      (guessedBrandText && !found && !aliasTpl
        ? learned.find(({ m }) => near(m.raw.brand, normalizeName(guessedBrandText)))
        : undefined));

  const partial: PartialBrandSpecInference = explicitConflict
    ? { brandConflict: true, confidentBrand: false, confidentSeries: false }
    : inferPartialBrandAndSpec({
        signals,
        words,
        brands,
        specs,
        learned,
        explicitBrandId: preTaughtBrand?.spec.brandId ?? found?.id,
        explicitBrandName: found?.name ?? aliasTpl?.canonicalBrandName ?? fields.brand,
        explicitMaterial,
        colorCandidates: preColorCandidates,
        printedWeightG,
        temps,
      });

  const brandConflict = Boolean(explicitConflict || partial.brandConflict);
  const inferredBrandName = !found && !aliasTpl ? partial.brandName : undefined;
  const rawTextBrand = fields.brand ?? aliasTpl?.canonicalBrandName ?? inferredBrandName ?? guessedBrandText;
  // 内置/预设品牌与模板别名用稳定键；未知品牌在变成自建品牌后仍保留标签原始 brand，避免记忆键漂移
  const rawBrand = brandConflict
    ? ''
    : normalizeName(
        found?.rawKey ??
          (aliasTpl ? aliasTpl.canonicalBrandName : undefined) ??
          (partial.rawBrand && !fields.brand && !found ? partial.rawBrand : undefined) ??
          rawTextBrand ??
          found?.name ??
          '',
      );
  const wordBrandCandidates =
    brandConflict || found || aliasTpl || partial.brandId || partial.brandName
      ? []
      : learned
          .map((x) => ({ ...x, s: wordSimilarity(x.m.words, words) }))
          .filter((x) => x.s >= 0.6)
          .sort((a, b) => b.s - a.s);
  const uniqueWordBrand =
    wordBrandCandidates.length > 0 && new Set(wordBrandCandidates.map((x) => x.spec.brandId)).size === 1
      ? wordBrandCandidates[0]
      : undefined;
  const taughtBrand =
    brandConflict || (fields.brand && !found && !aliasTpl && !preTaughtBrand)
      ? undefined
      : (preTaughtBrand ??
        learned.find(({ m }) => rawBrand && near(m.raw.brand, rawBrand)) ??
        uniqueWordBrand);
  const brandId = brandConflict ? undefined : (found?.id ?? taughtBrand?.spec.brandId ?? partial.brandId);
  const brandName = brandConflict
    ? undefined
    : (brands.find((b) => b.id === brandId)?.name ?? found?.name ?? partial.brandName ?? rawTextBrand);
  const own = brandId
    ? learned.filter(
        (x) =>
          x.spec.brandId === brandId &&
          (!printedCode || !x.m.raw.colorCode || codeKey(x.m.raw.colorCode) === printedCode),
      )
    : [];

  // ---------- 材质与系列 ----------
  const featureSet = new Set(featuresOf(product));
  // 产品名里没写质感时，再看非颜色/非跳过文字；“高速”常出现在宣传语里，颜色名中的 matte/marble 不带入产品系列
  if (explicitMaterial && [...featureSet].filter((f) => f !== 'plus').length === 0) {
    const nonColorCells = activeCells.filter(
      (_, idx) => !signals.colorLineIndices.has(cells.indexOf(activeCells[idx])),
    );
    let finishText = stripCompatibility(nonColorCells.map((c) => c.text).join('\n'));
    if (fields.color) finishText = finishText.replace(fields.color, ' ');
    if (signals.cnColorFromWeightLine) finishText = finishText.replace(signals.cnColorFromWeightLine, ' ');
    if (signals.enColorFromCodeLine) finishText = finishText.replace(signals.enColorFromCodeLine, ' ');
    for (const f of featuresOf(finishText)) {
      if (['matte', 'silk', 'marble', 'glow', 'wood', 'cf', 'gf'].includes(f)) featureSet.add(f);
    }
  }
  const features = FEATURES.map(([k]) => k).filter((k) => featureSet.has(k));
  const rawSeries = explicitMaterial ? [explicitMaterial, ...features].join('|').toLowerCase() : '';
  const taughtSeries = rawSeries ? own.find((x) => x.m.raw.series === rawSeries) : undefined;
  const effectiveMaterial = taughtSeries?.spec.material ?? explicitMaterial ?? partial.inferredMaterial;
  const mine = specs.filter(
    (s) => s.brandId === brandId && (!effectiveMaterial || s.material === effectiveMaterial),
  );
  const seriesOptions = [...new Set(mine.map((s) => s.series))];
  const ranked = seriesOptions
    .map((name) => {
      const f = featuresOf(name);
      return {
        name,
        diff: f.filter((x) => !features.includes(x)).length + features.filter((x) => !f.includes(x)).length,
      };
    })
    .sort((a, b) => a.diff - b.diff);
  const generic = `${effectiveMaterial ?? 'PLA'}${FEATURES.filter(([k]) => features.includes(k))
    .map(([, , label]) => label)
    .join('')}`;
  // 完全没有材质证据（无材质行、目录/记忆也推不出）时保持空，不凭温度或默认值猜 PLA
  const series = !effectiveMaterial
    ? ''
    : (taughtSeries?.spec.series ??
      (!explicitMaterial && partial.inferredSeries ? partial.inferredSeries : undefined) ??
      (ranked[0]?.diff === 0
        ? ranked[0].name
        : ranked[0]?.diff === 1 && features.length === 0
          ? ranked[0].name
          : generic));

  // ---------- 颜色 ----------
  const pool = mine.filter((s) => s.series === series);

  let hit: FilamentSpec | undefined;
  let knownCommon: string | undefined;
  let matchedColorText: string | undefined;
  let rawColor = '';

  if (colorField) {
    const parts = colorCandidates(colorField);
    rawColor = normalizeName(colorField);
    const taughtColor = rawColor ? own.find((x) => x.m.raw.color === rawColor) : undefined;
    hit =
      (taughtColor &&
        (pool.find((s) => sameColorName(s.colorName, taughtColor.spec.colorName)) ?? taughtColor.spec)) ||
      pickExact(pool, parts) ||
      pickExact(mine, parts);
    knownCommon = commonFromParts(parts);
    // 部分 Vision 版本把“莱”读成“菜”。只在完整颜色字段与明确的品牌、材质和
    // 当前系列相符时给出唯一候选。保留原始读数，不能借用正确拼写的入库记忆。
    if (
      !hit &&
      !knownCommon &&
      found &&
      explicitMaterial &&
      !brandConflict &&
      !codeConflict &&
      colorField.replace(/\s/g, '') === '克菜因蓝'
    ) {
      const suggestions = pool.filter((s) => s.colorName === '克莱因蓝');
      if (suggestions.length === 1 && (!printedCode || codeKey(suggestions[0].colorCode) === printedCode)) {
        hit = suggestions[0];
      }
    }
    matchedColorText = colorField;
  } else if (signals.cnColorFromWeightLine || signals.enColorFromCodeLine) {
    // 结构化颜色行（如 “哑光大理石- 1KG（N.W.）” + “Matte Marble 040”，其中 040 是款号非色名）
    const parts = [
      ...new Set([
        ...(signals.cnColorFromWeightLine
          ? [signals.cnColorFromWeightLine, ...colorCandidates(signals.cnColorFromWeightLine)]
          : []),
        ...(signals.enColorFromCodeLine
          ? [signals.enColorFromCodeLine, ...colorCandidates(signals.enColorFromCodeLine)]
          : []),
      ]),
    ].sort((a, b) => b.length - a.length);
    rawColor = normalizeName(signals.cnColorFromWeightLine ?? signals.enColorFromCodeLine ?? '');
    const taughtColor = rawColor ? own.find((x) => x.m.raw.color === rawColor) : undefined;
    hit =
      (taughtColor &&
        (pool.find((s) => sameColorName(s.colorName, taughtColor.spec.colorName)) ?? taughtColor.spec)) ||
      pickExact(pool, parts) ||
      pickExact(mine, parts) ||
      (partial.inferredSpec &&
      parts.some(
        (p) =>
          sameColorName(partial.inferredSpec!.colorName, p) ||
          (partial.inferredSpec!.colorNameEn && sameColorName(partial.inferredSpec!.colorNameEn, p)),
      )
        ? partial.inferredSpec
        : undefined);
    knownCommon = commonFromParts(parts);
    matchedColorText = signals.enColorFromCodeLine ?? signals.cnColorFromWeightLine;
  } else {
    // 无“颜色：”表头时，先检查独立成行的完整色名（避免 “Fire Engine Red” 退化成普通红，或 “PLA Wood” 抢走 “Oak”）
    for (const c of activeCells) {
      if (matchFieldCell(c.text) || findMaterial(stripCompatibility(c.text)) || looksLikeWeight(c.text))
        continue;
      if (structuralNonBrandCells.has(c)) continue;
      const cleaned = stripCompatibility(c.text).trim();
      if (!cleaned || cleaned.length > 40 || NON_COLOR_VALUE.test(cleaned)) continue;
      const parts = colorCandidates(cleaned);
      const cellExact = pickExact(pool, parts) ?? pickExact(mine, parts);
      const cellCommon = commonFromParts(parts);
      if (cellExact || cellCommon) {
        hit = cellExact;
        knownCommon = cellCommon;
        matchedColorText = cleaned;
        rawColor = normalizeName(cellCommon ?? cellExact?.colorName ?? cleaned);
        break;
      }
    }

    // 独立行未命中时，再从合并行（如 “PLA+ Black”）里按最长词匹配，且禁止短词覆盖更具体的长色名
    if (!hit && !knownCommon) {
      const plainText = nonSkipText.replace(new RegExp(`(?:${alt(FIELDS.skip)})[^\\n]*`, 'gi'), ' ');
      const spoken = ALL_COLOR_NAMES.find((n) => hasName(plainText, n, false, brands));
      const spokenCommon = spoken ? commonColorName(spoken) : undefined;
      const pickLoose = (list: FilamentSpec[]) => {
        let best: { spec: FilamentSpec; len: number; alias: string } | undefined;
        for (const s of list) {
          const alias = colorNames(s.colorName, s.colorNameEn).find((n) =>
            hasName(plainText, n, false, brands),
          );
          if (alias && (!best || alias.length > best.len)) best = { spec: s, len: alias.length, alias };
        }
        if (best && spoken && best.len < spoken.length && !sameColorName(best.spec.colorName, spoken)) {
          return undefined;
        }
        return best?.spec;
      };
      rawColor = normalizeName(spokenCommon ?? spoken ?? '');
      const taughtColor = rawColor ? own.find((x) => x.m.raw.color === rawColor) : undefined;
      hit =
        (taughtColor &&
          (pool.find((s) => sameColorName(s.colorName, taughtColor.spec.colorName)) ?? taughtColor.spec)) ||
        pickLoose(pool) ||
        pickLoose(mine);
      knownCommon = spokenCommon;
      matchedColorText = spoken;
      if (!rawColor && hit) rawColor = normalizeName(hit.colorName);
    } else if (rawColor) {
      const taughtColor = own.find((x) => x.m.raw.color === rawColor);
      if (taughtColor) {
        hit = pool.find((s) => sameColorName(s.colorName, taughtColor.spec.colorName)) ?? taughtColor.spec;
      }
    }
  }

  const printedHex = /#([0-9a-f]{6})\b/i.exec(text)?.[0].toUpperCase();
  const zhPart = colorField?.match(/[\u4e00-\u9fa5]{1,12}/)?.[0] ?? signals.cnColorFromWeightLine;
  const enPart =
    signals.enColorFromCodeLine ??
    (colorField ?? matchedColorText)?.match(/[a-z][a-z\s-]{2,24}/i)?.[0].trim();
  const colorName = hit?.colorName ?? knownCommon ?? zhPart ?? enPart ?? '';
  const anyHex =
    hit ??
    specs.find((s) => colorName && sameColorName(s.colorName, colorName) && s.finish === 'glossy') ??
    specs.find((s) => colorName && sameColorName(s.colorName, colorName));

  // ---------- 汇总 ----------
  const latest = own[0];
  const byCode =
    printedCode && !brandConflict
      ? specs.filter(
          (s) =>
            s.brandId !== 'bambu-lab' &&
            codeKey(s.colorCode) === printedCode &&
            (brandId ? s.brandId === brandId : !rawBrand && !brandName && !!explicitMaterial) &&
            (!explicitMaterial || explicitMaterial === s.material),
        )
      : [];
  // 目录中的编码只有在品牌、材质、色名与印刷内容相符时才用于补全。
  const coded = byCode.length === 1 ? byCode[0] : undefined;
  const agrees =
    coded &&
    (!colorName ||
      sameColorName(coded.colorName, colorName) ||
      Boolean(coded.colorNameEn && sameColorName(coded.colorNameEn, colorName)));
  const codeHit = agrees && features.every((f) => featuresOf(coded.series).includes(f)) ? coded : undefined;
  const candidates = specs.filter(
    (s) =>
      s.brandId === brandId &&
      s.material === (effectiveMaterial ?? s.material) &&
      s.series === series &&
      Boolean(colorName) &&
      (sameColorName(s.colorName, colorName) ||
        Boolean(enPart && s.colorNameEn && sameColorName(s.colorNameEn, enPart))),
  );
  const resolved = resolveColor(candidates, printedCode);
  const codeMismatch = byCode.length > 0 && !codeHit;
  const exact = codeConflict || codeMismatch ? undefined : (codeHit ?? resolved.item);
  const colorFeatures = featuresOf(`${colorName} ${enPart ?? ''}`);
  const finishKey =
    FINISH_OF.find(([k]) => features.includes(k))?.[1] ??
    (colorFeatures.includes('marble') ? 'marble' : FINISH_OF.find(([k]) => colorFeatures.includes(k))?.[1]);
  const missing: LabelDraft['missing'] = [];
  if (brandConflict || (!brandId && !found)) missing.push('brand');
  if (
    !effectiveMaterial ||
    (!taughtSeries && !partial.confidentSeries && seriesOptions.length > 0 && !seriesOptions.includes(series))
  ) {
    missing.push('series');
  }
  if (!colorName || codeMismatch || resolved.ambiguous) missing.push('color');

  const printedFormat = format;
  const raw: LabelRaw = {
    diameterMm,
    brand: rawBrand,
    series: rawSeries,
    color: rawColor,
    ...(printedWeightG !== undefined ? { printedWeightG } : {}),
    ...(printedFormat !== undefined ? { printedFormat } : {}),
    ...(printedCode ? { colorCode: printedCode } : {}),
    ...(signals.layoutTokens.length > 0 ? { layout: signals.layoutTokens } : {}),
    ...(temps.nozzle ? { tempNozzle: temps.nozzle } : {}),
    ...(temps.bed ? { tempBed: temps.bed } : {}),
  };

  const canRemember =
    !codeConflict &&
    !resolved.ambiguous &&
    !codeMismatch &&
    !brandConflict &&
    Boolean(brandId) &&
    Boolean(raw.brand && raw.color && colorName && effectiveMaterial) &&
    (Boolean(explicitMaterial) || Boolean(partial.confidentSeries));

  const rememberedCandidates = canRemember
    ? matchRememberedLabel({ raw, words, learned: own, inferredSpecId: partial.inferredSpec?.id })
    : [];
  const rememberedSpecIds = new Set(rememberedCandidates.map((x) => x.m.specId));
  const remembered = rememberedSpecIds.size === 1 ? rememberedCandidates[0]?.m : undefined;

  const knownSpec = remembered ? specById.get(remembered.specId) : exact;
  const netWeightG =
    remembered && printedWeightG !== undefined && remembered.raw.printedWeightG === printedWeightG
      ? remembered.netWeightG
      : (printedWeightG ?? remembered?.netWeightG ?? latest?.m.netWeightG ?? 1000);
  const resolvedFormat =
    remembered && printedFormat !== undefined && remembered.raw.printedFormat === printedFormat
      ? remembered.format
      : (printedFormat ?? remembered?.format ?? latest?.m.format);

  return {
    raw,
    words,
    remembered,
    codeConflict,
    diameterConflict: measured === 'conflict',
    matchedLayout: !brandConflict && Boolean(partial.inferredFromTemplate),
    inferredSpecId: partial.inferredSpec?.id,
    draft: {
      diameterMm: diameterMm ?? knownSpec?.diameterMm,
      colorCode: printedCode || knownSpec?.colorCode,
      brandId: knownSpec?.brandId ?? brandId,
      detectedBrandName: brandName || brands.find((b) => b.id === knownSpec?.brandId)?.shortName,
      material: knownSpec?.material ?? effectiveMaterial ?? 'PLA',
      series: knownSpec?.series ?? series,
      colorName: knownSpec?.colorName ?? colorName,
      colorNameEn: knownSpec?.colorNameEn ?? (enPart && enPart !== colorName ? enPart : undefined),
      colorHex: knownSpec?.colorHex ?? printedHex ?? anyHex?.colorHex ?? '#8E9299',
      finish: knownSpec?.finish ?? hit?.finish ?? finishKey ?? 'glossy',
      netWeightG,
      tempNozzle: temps.nozzle ?? knownSpec?.tempNozzle ?? hit?.tempNozzle ?? latest?.spec.tempNozzle,
      tempBed: temps.bed ?? knownSpec?.tempBed ?? hit?.tempBed ?? latest?.spec.tempBed,
      amsCompatible: knownSpec?.amsCompatible ?? effectiveMaterial !== 'TPU',
      format: resolvedFormat,
      specId: knownSpec?.id,
      missing: remembered || codeHit ? [] : missing,
      learned: Boolean(
        taughtBrand ||
        taughtSeries ||
        partial.inferredFromMemory ||
        (colorName && rawColor && own.some((x) => x.m.raw.color === rawColor)),
      ),
    },
  };
}

function explicitMaterialOf(parsed: ParsedLabel): string | undefined {
  const fromRaw = parsed.raw.series.split('|')[0]?.trim().toLowerCase();
  if (fromRaw) return fromRaw;
  if (!parsed.draft.missing.includes('series') && parsed.draft.material) {
    return parsed.draft.material.toLowerCase();
  }
  return undefined;
}

function sameDraftColor(a: LabelDraft, b: LabelDraft): boolean {
  if (a.colorName && b.colorName && sameColorName(a.colorName, b.colorName)) return true;
  if (a.colorNameEn && b.colorNameEn && sameColorName(a.colorNameEn, b.colorNameEn)) return true;
  if (a.colorName && b.colorNameEn && sameColorName(a.colorName, b.colorNameEn)) return true;
  if (a.colorNameEn && b.colorName && sameColorName(a.colorNameEn, b.colorName)) return true;
  return false;
}

export function hasLabelConflict(prev: ParsedLabel, next: ParsedLabel): boolean {
  if (prev.codeConflict || next.codeConflict || prev.diameterConflict || next.diameterConflict) return true;
  if (prev.raw.diameterMm && next.raw.diameterMm && prev.raw.diameterMm !== next.raw.diameterMm) return true;
  if (prev.draft.specId && next.draft.specId && prev.draft.specId !== next.draft.specId) {
    return true;
  }

  if (!prev.draft.missing.includes('brand') && !next.draft.missing.includes('brand')) {
    if (prev.draft.brandId && next.draft.brandId) {
      if (prev.draft.brandId !== next.draft.brandId) return true;
    } else {
      const pb = prev.raw.brand || normalizeName(prev.draft.detectedBrandName ?? '');
      const nb = next.raw.brand || normalizeName(next.draft.detectedBrandName ?? '');
      if (prev.draft.brandId || next.draft.brandId) {
        if (!(pb && nb && pb === nb)) return true;
      } else if (pb && nb && pb !== nb) {
        return true;
      }
    }
  }

  const prevMat = explicitMaterialOf(prev);
  const nextMat = explicitMaterialOf(next);
  if (prevMat && nextMat && prevMat !== nextMat) {
    return true;
  }

  if (
    !prev.draft.missing.includes('series') &&
    !next.draft.missing.includes('series') &&
    normalizeName(prev.draft.series) !== normalizeName(next.draft.series)
  ) {
    const prevFeatures = prev.raw.series.split('|').slice(1).filter(Boolean);
    const nextFeatures = next.raw.series.split('|').slice(1).filter(Boolean);
    const sameMatRefine =
      prevMat === nextMat &&
      ((prevFeatures.length === 0 && nextFeatures.length > 0) ||
        (nextFeatures.length === 0 && prevFeatures.length > 0));
    if (!sameMatRefine) return true;
  }

  if (
    !prev.draft.missing.includes('color') &&
    !next.draft.missing.includes('color') &&
    Boolean(prev.draft.colorName || prev.draft.colorNameEn) &&
    Boolean(next.draft.colorName || next.draft.colorNameEn) &&
    !sameDraftColor(prev.draft, next.draft)
  ) {
    return true;
  }

  if (
    prev.raw.printedWeightG !== undefined &&
    next.raw.printedWeightG !== undefined &&
    prev.raw.printedWeightG !== next.raw.printedWeightG
  ) {
    return true;
  }

  if (
    prev.raw.printedFormat !== undefined &&
    next.raw.printedFormat !== undefined &&
    prev.raw.printedFormat !== next.raw.printedFormat
  ) {
    return true;
  }

  if (
    prev.raw.colorCode !== undefined &&
    next.raw.colorCode !== undefined &&
    codeKey(prev.raw.colorCode) !== codeKey(next.raw.colorCode)
  ) {
    return true;
  }

  return false;
}

/** 同一张标签连拍几帧时互相补全：先前认出、这一帧没认出的字段沿用 */
export function mergeLabels(prev: ParsedLabel, next: ParsedLabel): ParsedLabel {
  if (hasLabelConflict(prev, next)) {
    return next;
  }

  const take = (k: 'brand' | 'series' | 'color') =>
    next.draft.missing.includes(k) && !prev.draft.missing.includes(k);
  const draft = { ...next.draft, missing: next.draft.missing.filter((k) => prev.draft.missing.includes(k)) };
  const raw = { ...next.raw };
  if (take('brand')) {
    Object.assign(draft, { brandId: prev.draft.brandId, detectedBrandName: prev.draft.detectedBrandName });
    raw.brand = prev.raw.brand;
  }
  if (take('series')) {
    Object.assign(draft, {
      material: prev.draft.material,
      series: prev.draft.series,
      finish: prev.draft.finish,
    });
    raw.series = prev.raw.series;
  }
  if (take('color')) {
    Object.assign(draft, {
      colorName: prev.draft.colorName,
      colorNameEn: prev.draft.colorNameEn,
      colorHex: prev.draft.colorHex,
    });
    raw.color = prev.raw.color;
  }
  if (raw.printedWeightG === undefined && prev.raw.printedWeightG !== undefined) {
    raw.printedWeightG = prev.raw.printedWeightG;
    draft.netWeightG =
      next.remembered && next.remembered.raw.printedWeightG === prev.raw.printedWeightG
        ? next.remembered.netWeightG
        : prev.raw.printedWeightG;
  }
  if (raw.printedFormat === undefined && prev.raw.printedFormat !== undefined) {
    raw.printedFormat = prev.raw.printedFormat;
    draft.format =
      next.remembered && next.remembered.raw.printedFormat === prev.raw.printedFormat
        ? next.remembered.format
        : prev.raw.printedFormat;
  } else if (draft.format === undefined && prev.draft.format !== undefined) {
    draft.format = prev.draft.format;
  }
  if (prev.raw.diameterMm && !raw.diameterMm) {
    if (draft.specId && diameterOf(draft) !== prev.raw.diameterMm) draft.specId = undefined;
    draft.diameterMm = raw.diameterMm = prev.raw.diameterMm;
  }
  if (!raw.colorCode && prev.raw.colorCode) {
    raw.colorCode = prev.raw.colorCode;
    draft.colorCode = raw.colorCode;
    draft.specId = undefined;
  }
  if (!raw.tempNozzle && prev.raw.tempNozzle) raw.tempNozzle = prev.raw.tempNozzle;
  if (!raw.tempBed && prev.raw.tempBed) raw.tempBed = prev.raw.tempBed;
  if (!draft.tempNozzle && prev.draft.tempNozzle) draft.tempNozzle = prev.draft.tempNozzle;
  if (!draft.tempBed && prev.draft.tempBed) draft.tempBed = prev.draft.tempBed;
  if (prev.raw.layout?.length || raw.layout?.length) {
    raw.layout = [...new Set([...(prev.raw.layout ?? []), ...(raw.layout ?? [])])].sort();
  }
  return {
    ...next,
    remembered:
      raw.colorCode === next.raw.colorCode && raw.diameterMm === next.raw.diameterMm
        ? next.remembered
        : undefined,
    raw,
    draft,
    inferredSpecId: next.inferredSpecId ?? prev.inferredSpecId,
    words: [...new Set([...prev.words, ...next.words])],
  };
}
