import { readDiameter } from '../src/shared/diameter';
import { codeKey } from '../src/shared/colorCodes';
import { sameColorName } from '../src/shared/colorAliases';
import type { Brand, FilamentSpec, MaterialType, OcrLine } from '../src/shared/types';
import { detectThirdPartyBrand, stripCompatibility } from './labelParser';
import { findTemplateByAlias } from './labelProfiles';

export interface BambuMatchResult {
  spec: FilamentSpec;
  reason: 'code' | 'series_color';
  netWeightG?: number;
}

export type BambuLabelAnalysis =
  | { kind: 'match'; match: BambuMatchResult }
  | { kind: 'incomplete_table'; message: string }
  | { kind: 'none' };

type TableField = 'code' | 'diameter' | 'printTemp' | 'weight' | 'drying' | 'nonCode';

interface Cell {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  hasCoords: boolean;
}

interface FieldMatch {
  field: TableField;
  value: string;
  isBilingual: boolean;
  isStrongCodeHeader?: boolean;
  weightUnit?: 'kg' | 'g';
}

const STRONG_CODE_HEADER_RE = /(?:耗[材林]编[码玛妈]|耗材代码|f[il1]{1,2}a[mnr]{1,2}ent\s*c[o0c]de)/i;
const EXPLICIT_BRAND_FIELD_RE = /^(?:品牌|厂商|厂家|brand|manufacturer)\s*[:：]\s*(.+)$/i;
const EXPLICIT_BRAND_HEADER_ONLY_RE = /^(?:品牌|厂商|厂家|brand|manufacturer)\s*[:：]?$/i;

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const GENERIC_COLORS = new Set([
  '黑',
  '黑色',
  '白',
  '白色',
  '灰',
  '灰色',
  '红',
  '红色',
  '黄',
  '黄色',
  '蓝',
  '蓝色',
  '绿',
  '绿色',
  '橙',
  '橙色',
  '紫',
  '紫色',
  '粉',
  '粉色',
  '棕',
  '棕色',
  '银',
  '银色',
  '金',
  '金色',
  '透明',
  '透明色',
  'black',
  'white',
  'gray',
  'grey',
  'red',
  'yellow',
  'blue',
  'green',
  'orange',
  'purple',
  'violet',
  'pink',
  'brown',
  'silver',
  'gold',
  'clear',
  'transparent',
  'natural',
]);

const FIELD_PATTERNS: Record<TableField, { zh?: RegExp; en?: RegExp }> = {
  code: {
    zh: /(?:耗[材林]编[码玛妈]|耗材代码|颜色编码|色号)/i,
    en: /(?:f[il1]{1,2}a[mnr]{1,2}ent\s*c[o0c]de|colou?r\s*code)/i,
  },
  diameter: {
    zh: /(?:直径|线径|丝径)/i,
    en: /(?:dia[mnr]{1,2}eter)/i,
  },
  printTemp: {
    zh: /(?:打印温度|喷嘴温度|喷头温度|推荐打印温度)/i,
    en: /(?:p[rn]i?nt(?:ing)?\s*te[mnr]{1,2}p(?:erature)?|nozzle\s*temp(?:erature)?)/i,
  },
  weight: {
    zh: /(?:净重|净含量)/i,
    en: /(?:net\s*(?:weight|wt\.?)|n\.?\s*w\.?(?![a-z]))/i,
  },
  drying: {
    zh: /(?:烘烤温度|烘干温度|烘干条件|烘烤条件|干燥温度|干燥条件)/i,
    en: /(?:dry(?:ing|mg)\s*(?:con[a-z]{3,8}s?|temp(?:erature)?)?)/i,
  },
  nonCode: {
    zh: /(?:批次号|生产批号|批次|批号|序列号|条形码|条码|订单号|生产日期|制造日期|毛重|总重|产品编号|物料编号|编号)/i,
    en: /(?:batch(?:\s*no\.?)?|lot(?:\s*no\.?)?|s\/?n(?![a-z])|serial(?:\s*no\.?)?|sku(?![a-z])|p\/?n(?![a-z])|order(?:\s*no\.?)?|barcode|ean(?![a-z])|upc(?![a-z])|gross\s*(?:weight|wt\.?)|g\.?\s*w\.?(?![a-z]))/i,
  },
};

const FIELD_ORDER: TableField[] = ['code', 'diameter', 'printTemp', 'weight', 'drying', 'nonCode'];

const FIELD_HEAD_SOURCES: Record<TableField, string> = {
  code: '耗[材林]编[码玛妈]|耗材代码|颜色编码|色号|f[il1]{1,2}a[mnr]{1,2}ent\\s*c[o0c]de|colou?r\\s*code',
  diameter: '直径|线径|丝径|dia[mnr]{1,2}eter',
  printTemp:
    '打印温度|喷嘴温度|喷头温度|推荐打印温度|p[rn]i?nt(?:ing)?\\s*te[mnr]{1,2}p(?:erature)?|nozzle\\s*temp(?:erature)?',
  weight: '净重|净含量|net\\s*(?:weight|wt\\.?)|n\\.?\\s*w\\.?(?![a-z])',
  drying:
    '烘烤温度|烘干温度|烘干条件|烘烤条件|干燥温度|干燥条件|dry(?:ing|mg)\\s*(?:con[a-z]{3,8}s?|temp(?:erature)?)?',
  nonCode:
    '批次号|生产批号|批次|批号|序列号|条形码|条码|订单号|生产日期|制造日期|毛重|总重|产品编号|物料编号|编号|batch(?:\\s*no\\.?)?|lot(?:\\s*no\\.?)?|s\\/?n(?![a-z])|serial(?:\\s*no\\.?)?|sku(?![a-z])|p\\/?n(?![a-z])|order(?:\\s*no\\.?)?|barcode|ean(?![a-z])|upc(?![a-z])|gross\\s*(?:weight|wt\\.?)|g\\.?\\s*w\\.?(?![a-z])',
};

const ALL_FIELD_HEADS = FIELD_ORDER.map((k) => FIELD_HEAD_SOURCES[k]).join('|');

const FIELD_START_REGEXES: Array<[TableField, RegExp]> = FIELD_ORDER.map((field) => [
  field,
  new RegExp(
    `^[\\s·•*(（]*(?:${FIELD_HEAD_SOURCES[field]})(?:[\\s/|()（）.\\-]*(?:${FIELD_HEAD_SOURCES[field]}))*(?:\\s*[(（]\\s*(?:kg|g|公斤|千克|克|℃|°c|mm)\\s*[)）])?[\\s.)）]*[:：]?\\s*(.*)$`,
    'i',
  ),
]);

const MULTI_FIELD_SPLIT_RE = new RegExp(
  `(?:\\s+|[|;；]\\s*)(?=[(（]?(?:${ALL_FIELD_HEADS})(?:[\\s/|()（）.:：]|\\d|$))`,
  'gi',
);

const GROSS_INLINE_RE =
  /(?:毛重|总重|gross\s*(?:weight|wt\.?)|g\.?\s*w\.?)\s*[:：/()（）]*\s*(?:\d+(?:[.,]\d+)?\s*(?:kg|g|公斤|千克|克))?/gi;

const NON_COLOR_CODE_INLINE_RE =
  /(?:批次号|生产批号|批次|批号|序列号|条形码|条码|订单号|产品编号|物料编号|编号|(?<![a-z])(?:batch(?:\s*no\.?)?|lot(?:\s*no\.?)?|s\/?n|serial(?:\s*no\.?)?|sku|p\/?n|order(?:\s*no\.?)?))\s*[:：#-]?\s*(?:\r?\n\s*)?[a-z0-9-]*\d{5}[a-z0-9-]*/gi;

const ORIGIN_RE = /made\s+in\s+china|中国制造/i;
const DIAMETER_VAL_RE = /(?<!\d)(?:1\.75|2\.85)\s*(?:[±+\-土士干]|(?:\+\s*\/\s*-))?\s*(?:0\.0\d)?\s*mm\b/i;
const DRYING_VAL_RE = /\b\d{2,3}\s*(?:°\s*c|℃|c)\s*[,，/\s]+\s*\d{1,2}\s*h\b/i;

function extractWeightUnit(header: string): 'kg' | 'g' | undefined {
  if (/[(（]\s*(?:kg|公斤|千克)\s*[)）]/i.test(header)) return 'kg';
  if (/[(（]\s*(?:g|克)\s*[)）]/i.test(header)) return 'g';
  return undefined;
}

function matchFieldSegment(rawText: string): FieldMatch | undefined {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;
  for (const [field, re] of FIELD_START_REGEXES) {
    const m = re.exec(trimmed);
    if (!m) continue;
    const headPart = trimmed.slice(0, trimmed.length - m[1].length);
    const pat = FIELD_PATTERNS[field];
    const isBilingual = Boolean(pat.zh?.test(headPart) && pat.en?.test(headPart));
    const isStrongCodeHeader = field === 'code' ? STRONG_CODE_HEADER_RE.test(headPart) : undefined;
    const unit = field === 'weight' ? extractWeightUnit(headPart) : undefined;
    return { field, value: m[1].trim(), isBilingual, isStrongCodeHeader, weightUnit: unit };
  }
  return undefined;
}

function splitMultiFieldLine(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const parts: string[] = [];
  let start = 0;
  MULTI_FIELD_SPLIT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MULTI_FIELD_SPLIT_RE.exec(trimmed)) !== null) {
    const cut = m.index;
    const prev = trimmed.slice(start, cut).trim();
    const prevMatch = matchFieldSegment(prev);
    const rest = trimmed.slice(cut + m[0].length).trim();
    const nextMatch = matchFieldSegment(rest);
    // 不拆双语表头（如 “耗材编码 （Filament Code）”），只有前一段已有值或字段类型不同才拆
    if (prevMatch && nextMatch && (prevMatch.value || prevMatch.field !== nextMatch.field)) {
      parts.push(prev);
      start = cut + m[0].length;
    }
  }
  const tail = trimmed.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.length > 0 ? parts : [trimmed];
}

function buildCells(fullText: string, lines?: OcrLine[]): { cells: Cell[]; hasCoords: boolean } {
  const validLines = (lines ?? []).filter((l) => l && typeof l.text === 'string' && l.text.trim().length > 0);
  if (validLines.length > 0) {
    const hasCoords = validLines.some(
      (l) =>
        typeof l.x === 'number' && Number.isFinite(l.x) && typeof l.y === 'number' && Number.isFinite(l.y),
    );
    const cells: Cell[] = validLines.map((l, idx) => ({
      text: l.text.trim(),
      x: typeof l.x === 'number' && Number.isFinite(l.x) ? l.x : 0,
      y: typeof l.y === 'number' && Number.isFinite(l.y) ? l.y : idx * 0.06,
      w: typeof l.w === 'number' && Number.isFinite(l.w) && l.w > 0 ? l.w : 0.2,
      h: typeof l.h === 'number' && Number.isFinite(l.h) && l.h > 0 ? l.h : 0.04,
      hasCoords,
    }));
    if (hasCoords) {
      return { cells: sortCellsReadingOrder(cells), hasCoords: true };
    }
    return { cells, hasCoords: false };
  }

  const rawLines = fullText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    cells: rawLines.map((text, idx) => ({
      text,
      x: 0,
      y: idx * 0.06,
      w: 1,
      h: 0.04,
      hasCoords: false,
    })),
    hasCoords: false,
  };
}

function isSameRow(a: Cell, b: Cell): boolean {
  const midA = a.y + a.h / 2;
  const midB = b.y + b.h / 2;
  const tol = Math.max(a.h, b.h, 0.025) * 0.8;
  return Math.abs(midA - midB) <= tol;
}

function sortCellsReadingOrder(cells: Cell[]): Cell[] {
  const sortedByY = [...cells].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const rows: Cell[][] = [];
  for (const cell of sortedByY) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && lastRow.some((c) => isSameRow(c, cell))) {
      lastRow.push(cell);
    } else {
      rows.push([cell]);
    }
  }
  const ordered: Cell[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    ordered.push(...row);
  }
  return ordered;
}

function parseTempRange(text: string | undefined, lo = 170, hi = 360): [number, number] | undefined {
  if (!text) return undefined;
  for (const m of text.matchAll(/(\d{2,3})\s*(?:°?\s*[c℃])?\s*[-–—~～至]\s*(\d{2,3})(?!\s*(?:mm|%|h))/gi)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a >= lo && b <= hi && a < b) return [a, b];
  }
  return undefined;
}

function parseWeightG(text: string | undefined, allowBare: boolean, unit?: 'kg' | 'g'): number | undefined {
  if (!text) return undefined;
  const cleaned = text.replace(GROSS_INLINE_RE, ' ');
  const kg = /(?<!\d)(\d+(?:[.,]\d+)?)\s*(?:kg(?![a-z])|公斤|千克)/i.exec(cleaned);
  if (kg) {
    const v = Math.round(parseFloat(kg[1].replace(',', '.')) * 1000);
    if (v >= 50 && v <= 10000) return v;
  }
  const g = /(?<!\d|\.)(\d{2,4})\s*(?:g(?![a-z])(?!\s*\/\s*(?:cm|m|10|min))|克)/i.exec(cleaned);
  if (g) {
    const v = Number(g[1]);
    if (v >= 50 && v <= 10000) return v;
  }
  if (allowBare) {
    const bare = /^\s*(?:约|≈)?\s*(\d+(?:[.,]\d+)?)\s*$/.exec(cleaned);
    if (bare) {
      const n = parseFloat(bare[1].replace(',', '.'));
      const v =
        unit === 'kg'
          ? Math.round(n * 1000)
          : unit === 'g'
            ? Math.round(n)
            : n <= 10
              ? Math.round(n * 1000)
              : Math.round(n);
      if (v >= 50 && v <= 10000) return v;
    }
  }
  return undefined;
}

function extractStandaloneCodes(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(/(?<![a-z0-9-])(\d{5})(?![a-z0-9-])/gi), (m) => m[1]))];
}

function valueFitsField(field: TableField, text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  switch (field) {
    case 'code':
      return extractStandaloneCodes(t).length > 0 && t.length <= 24;
    case 'diameter':
      return DIAMETER_VAL_RE.test(t) || /\b1\.75\b|\b2\.85\b/.test(t);
    case 'printTemp':
      return Boolean(parseTempRange(t, 170, 360));
    case 'weight':
      return parseWeightG(t, true) !== undefined;
    case 'drying':
      return DRYING_VAL_RE.test(t) || /\d{2,3}\s*(?:°\s*c|℃)/i.test(t);
    case 'nonCode':
      return /\d{4,}/.test(t) || parseWeightG(t, false) !== undefined;
  }
}

export function stripNonColorCodes(text: string): string {
  return text.replace(NON_COLOR_CODE_INLINE_RE, ' ');
}

function matchesSeriesName(text: string, series: string): boolean {
  const trimmed = series.trim();
  if (!trimmed) return false;
  const parts = trimmed.split(/[\s\-_]+/).filter(Boolean);
  if (parts.length === 0) return false;
  const body = parts.map(escapeRegex).join('[\\s\\-_]*');
  const startsAscii = /^[a-z0-9]/i.test(trimmed);
  const endsAscii = /[a-z0-9]$/i.test(trimmed);
  const re = new RegExp(
    `${startsAscii ? '(?<![a-z0-9])' : ''}${body}${endsAscii ? '(?![a-z0-9])' : ''}`,
    'i',
  );
  return re.test(text);
}

function hasColorMatch(text: string, spec: FilamentSpec): number {
  if (spec.colorName && text.includes(spec.colorName)) {
    return 10 + spec.colorName.length;
  }
  if (spec.colorNameEn && new RegExp(`(?<![a-z])${escapeRegex(spec.colorNameEn)}(?![a-z])`, 'i').test(text)) {
    return 10 + spec.colorNameEn.length;
  }
  return 0;
}

function isDistinctiveColorMatch(text: string, spec: FilamentSpec, official: FilamentSpec[]): boolean {
  const zhHit = Boolean(spec.colorName && text.includes(spec.colorName));
  const enHit = Boolean(
    spec.colorNameEn && new RegExp(`(?<![a-z])${escapeRegex(spec.colorNameEn)}(?![a-z])`, 'i').test(text),
  );
  if (!zhHit && !enHit) return false;

  if (zhHit && spec.colorName) {
    const key = spec.colorName.trim().toLowerCase();
    if (!GENERIC_COLORS.has(key)) {
      const count = official.filter((s) => s.colorName.trim().toLowerCase() === key).length;
      if (count === 1) return true;
    }
  }
  if (enHit && spec.colorNameEn) {
    const key = spec.colorNameEn.trim().toLowerCase();
    if (!GENERIC_COLORS.has(key)) {
      const count = official.filter((s) => (s.colorNameEn ?? '').trim().toLowerCase() === key).length;
      if (count === 1) return true;
    }
  }
  return false;
}

const EXPLICIT_MATERIAL_PATTERNS: Array<[MaterialType, RegExp]> = [
  ['Support', /\bsupport\s+(?:for|material|filament)\b|支撑(?:材料|耗材|料)/i],
  ['PETG', /(?<![a-z0-9])petg(?![a-z0-9])/i],
  ['PPS', /(?<![a-z0-9])pps(?:-?(?:cf|gf))?(?![a-z0-9])/i],
  ['PET', /(?<![a-z0-9])pet-(?:cf|gf)(?![a-z0-9])/i],
  ['TPU', /(?<![a-z0-9])tpu(?![a-z0-9])/i],
  ['ASA', /(?<![a-z0-9])asa(?![a-z0-9])/i],
  ['ABS', /(?<![a-z0-9])abs(?![a-z0-9])/i],
  ['PVA', /(?<![a-z0-9])pva(?![a-z0-9])/i],
  ['PVB', /(?<![a-z0-9])pvb(?![a-z0-9])/i],
  ['CoPE', /(?<![a-z0-9])cope(?![a-z0-9])/i],
  ['PA', /(?<![a-z0-9])(?:paht|pa6|pa12|ppa|pa-?(?:cf|gf)|nylon)(?![a-z0-9])|尼龙/i],
  ['PC', /(?<![a-z0-9])pc(?:-?(?:fr|cf|gf))?(?![a-z0-9])/i],
  ['PLA', /(?<![a-z0-9])pla(?![a-z0-9])/i],
];

function detectExplicitMaterials(text: string): Set<MaterialType> {
  const out = new Set<MaterialType>();
  if (EXPLICIT_MATERIAL_PATTERNS[0][1].test(text)) {
    out.add('Support');
    // "Support for PLA/PETG" 里提到的 PLA/PETG 是被支撑材料，不作为本身材质冲突
    return out;
  }
  for (const [mat, re] of EXPLICIT_MATERIAL_PATTERNS.slice(1)) {
    if (re.test(text)) out.add(mat);
  }
  return out;
}

function hasTempContradiction(labelTemp: [number, number] | undefined, spec: FilamentSpec): boolean {
  if (!labelTemp || !spec.tempNozzle) return false;
  const specTemp = parseTempRange(spec.tempNozzle, 150, 380);
  if (!specTemp) return false;
  const [lLo, lHi] = labelTemp;
  const [sLo, sHi] = specTemp;
  if (lHi < sLo - 15 || lLo > sHi + 15) return true;
  const lMid = (lLo + lHi) / 2;
  const sMid = (sLo + sHi) / 2;
  return Math.abs(lMid - sMid) > 35;
}

function hasMaterialOrSeriesContradiction(
  cleanText: string,
  spec: FilamentSpec,
  officialSeries: string[],
): boolean {
  const mats = detectExplicitMaterials(cleanText);
  for (const m of mats) {
    if (m !== spec.material) return true;
  }
  // 检查是否明确写出了另一个官方系列（如写 PLA Matte 但色号对应 PLA Basic）
  const matchedSeries = officialSeries.filter((s) => matchesSeriesName(cleanText, s));
  if (matchedSeries.length > 0) {
    const specSeriesLower = spec.series.toLowerCase();
    const compatible = matchedSeries.some((s) => {
      const sl = s.toLowerCase();
      return sl === specSeriesLower || specSeriesLower.startsWith(sl) || sl.startsWith(specSeriesLower);
    });
    if (!compatible) return true;
  }
  return false;
}

function stripNonColorNoiseForContradiction(text: string, officialSeries: string[]): string {
  let out = text;
  // 去掉表头、参数值、产地、品牌、包装词，只保留可能是颜色名的剩余文本
  out = out.replace(new RegExp(`(?:${ALL_FIELD_HEADS})`, 'gi'), ' ');
  out = out.replace(ORIGIN_RE, ' ');
  out = out.replace(
    /\bbambu(?:\s*lab)?\b|拓竹|\bbbl\b|filament|refill|with\s*spool|spool|补充装|带料盘|带盘/gi,
    ' ',
  );
  for (const s of officialSeries) {
    const parts = s.split(/[\s\-_]+/).filter(Boolean);
    if (parts.length > 0) {
      const body = parts.map(escapeRegex).join('[\\s\\-_]*');
      out = out.replace(new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, 'gi'), ' ');
    }
  }
  return out;
}

function hasColorContradiction(
  cleanText: string,
  spec: FilamentSpec,
  official: FilamentSpec[],
  officialSeries: string[],
): boolean {
  if (hasColorMatch(cleanText, spec) > 0) return false;
  const stripped = stripNonColorNoiseForContradiction(cleanText, officialSeries);
  if (!stripped.trim()) return false;

  for (const other of official) {
    if (other.id === spec.id) continue;
    if (sameColorName(other.colorName, spec.colorName)) continue;
    if (other.colorNameEn && spec.colorNameEn && sameColorName(other.colorNameEn, spec.colorNameEn)) continue;
    if (other.colorName.length >= 2 && stripped.includes(other.colorName)) return true;
    if (
      other.colorNameEn &&
      other.colorNameEn.length >= 3 &&
      new RegExp(`(?<![a-z])${escapeRegex(other.colorNameEn)}(?![a-z])`, 'i').test(stripped)
    ) {
      return true;
    }
  }
  return false;
}

interface ParsedTable {
  codeFieldEntries: Array<{ code: string; strong: boolean }>;
  hasStrongCodeHeader: boolean;
  hasDiameter: boolean;
  hasPrintTemp: boolean;
  printTempRange?: [number, number];
  hasNetWeight: boolean;
  netWeightG?: number;
  hasDrying: boolean;
  bilingualHeaderCount: number;
  nonCodeCells: Set<Cell>;
}

function hasExplicitNonBambuBrandField(cells: Cell[], hasCoords: boolean): boolean {
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    const inline = EXPLICIT_BRAND_FIELD_RE.exec(c.text);
    if (inline) {
      const val = inline[1].trim();
      if (val && !/bambu|拓竹|\bbbl\b/i.test(val)) return true;
      continue;
    }
    if (EXPLICIT_BRAND_HEADER_ONLY_RE.test(c.text)) {
      const right = hasCoords
        ? cells
            .filter((o) => o !== c && o.x > c.x && o.x >= c.x + c.w * 0.35 && isSameRow(c, o))
            .sort((a, b) => a.x - b.x)[0]
        : cells[i + 1];
      if (right && right.text.trim() && !/bambu|拓竹|\bbbl\b/i.test(right.text)) return true;
    }
  }
  return false;
}

function parseBambuTable(cells: Cell[], hasCoords: boolean, fullCleanText: string): ParsedTable {
  const codeFieldEntries: Array<{ code: string; strong: boolean }> = [];
  let hasStrongCodeHeader = false;
  let hasDiameter = false;
  let hasPrintTemp = false;
  let printTempRange: [number, number] | undefined;
  let hasNetWeight = false;
  let netWeightG: number | undefined;
  let hasDrying = false;
  let bilingualHeaderCount = 0;
  const nonCodeCells = new Set<Cell>();

  const isHeaderCell = (cell: Cell): boolean => {
    const segs = splitMultiFieldLine(cell.text);
    return segs.length > 0 && Boolean(matchFieldSegment(segs[0]));
  };

  // 先标记哪些 cell 在同行左侧紧挨着一个表头（用于防止“下方取格”误抢下一行右侧的值）
  const hasLeftHeaderOnSameRow = (target: Cell): boolean => {
    if (!hasCoords) return false;
    return cells.some(
      (other) =>
        other !== target &&
        isHeaderCell(other) &&
        isSameRow(other, target) &&
        other.x < target.x &&
        target.x >= other.x + other.w * 0.35,
    );
  };

  const recordField = (
    field: TableField,
    value: string,
    weightUnit?: 'kg' | 'g',
    isStrongCodeHeader?: boolean,
  ): void => {
    if (field === 'code') {
      if (isStrongCodeHeader) hasStrongCodeHeader = true;
      for (const code of extractStandaloneCodes(value)) {
        const existing = codeFieldEntries.find((e) => e.code === code);
        if (existing) {
          if (isStrongCodeHeader) existing.strong = true;
        } else {
          codeFieldEntries.push({ code, strong: Boolean(isStrongCodeHeader) });
        }
      }
    } else if (field === 'diameter') {
      hasDiameter = true;
    } else if (field === 'printTemp') {
      hasPrintTemp = true;
      const range = parseTempRange(value, 170, 360);
      if (range && !printTempRange) printTempRange = range;
    } else if (field === 'weight') {
      hasNetWeight = true;
      const w = parseWeightG(value, true, weightUnit);
      if (w !== undefined && netWeightG === undefined) netWeightG = w;
    } else if (field === 'drying') {
      hasDrying = true;
    }
  };

  for (let idx = 0; idx < cells.length; idx++) {
    const cell = cells[idx];
    const segments = splitMultiFieldLine(cell.text);

    if (segments.length > 1) {
      let allNonCode = true;
      for (const seg of segments) {
        const matched = matchFieldSegment(seg);
        if (!matched) {
          allNonCode = false;
          continue;
        }
        if (matched.isBilingual && matched.field !== 'nonCode') bilingualHeaderCount++;
        if (matched.field === 'nonCode') {
          continue;
        }
        allNonCode = false;
        recordField(matched.field, matched.value, matched.weightUnit, matched.isStrongCodeHeader);
      }
      if (allNonCode) nonCodeCells.add(cell);
      continue;
    }

    const matched = matchFieldSegment(cell.text);
    if (!matched) continue;

    if (matched.isBilingual && matched.field !== 'nonCode') bilingualHeaderCount++;

    if (matched.value) {
      if (matched.field === 'nonCode') {
        nonCodeCells.add(cell);
      } else {
        recordField(matched.field, matched.value, matched.weightUnit, matched.isStrongCodeHeader);
      }
      continue;
    }

    // 仅表头无内联值：记录表头存在，再找同行右侧或正下方的值
    if (matched.field === 'code' && matched.isStrongCodeHeader) hasStrongCodeHeader = true;
    else if (matched.field === 'diameter') hasDiameter = true;
    else if (matched.field === 'printTemp') hasPrintTemp = true;
    else if (matched.field === 'weight') hasNetWeight = true;
    else if (matched.field === 'drying') hasDrying = true;
    else if (matched.field === 'nonCode') nonCodeCells.add(cell);

    let chosenCells: Cell[] = [];

    if (hasCoords) {
      // 1) 同行右侧
      const rightCandidates = cells
        .filter((o) => o !== cell && o.x > cell.x && o.x >= cell.x + cell.w * 0.35 && isSameRow(cell, o))
        .sort((a, b) => a.x - b.x);

      const rightCells: Cell[] = [];
      for (const o of rightCandidates) {
        if (isHeaderCell(o)) break;
        if (rightCells.length > 0) {
          const prev = rightCells[rightCells.length - 1];
          // 对耗材编码字段，首个右侧格已经有合法五位码时，不拼接更右侧的颜色名等独立列
          if (matched.field === 'code' && extractStandaloneCodes(prev.text).length > 0) break;
          if (o.x - (prev.x + prev.w) > Math.max(prev.h, o.h, 0.03) * 2.2) break;
        }
        rightCells.push(o);
      }

      if (rightCells.length > 0) {
        chosenCells = rightCells;
      } else {
        // 2) 正下方（允许跳过同字段的括号双语子行，且不抢占其他行已配对的值）
        const below = cells
          .filter(
            (o) =>
              o !== cell &&
              o.y > cell.y + cell.h * 0.4 &&
              o.y - (cell.y + cell.h) <= Math.max(cell.h, o.h, 0.03) * 2.2 &&
              o.x < cell.x + cell.w + 0.08 &&
              o.x + o.w > cell.x - 0.08 &&
              !isHeaderCell(o) &&
              !hasLeftHeaderOnSameRow(o),
          )
          .sort((a, b) => a.y - b.y)[0];
        if (below && valueFitsField(matched.field, below.text)) {
          chosenCells = [below];
        }
      }
    } else {
      // 无坐标纯文本：查看紧随下一行（允许跳过同一字段的双语译名行）
      for (let look = idx + 1; look <= Math.min(cells.length - 1, idx + 2); look++) {
        const nextCell = cells[look];
        const nextHeader = matchFieldSegment(nextCell.text);
        if (nextHeader) {
          if (nextHeader.field === matched.field && !nextHeader.value) continue;
          break;
        }
        if (valueFitsField(matched.field, nextCell.text)) {
          chosenCells = [nextCell];
        }
        break;
      }
    }

    if (chosenCells.length > 0) {
      const valueText = chosenCells
        .map((c) => c.text)
        .join(' ')
        .trim();
      if (matched.field === 'nonCode') {
        for (const c of chosenCells) nonCodeCells.add(c);
      } else {
        recordField(matched.field, valueText, matched.weightUnit, matched.isStrongCodeHeader);
      }
    }
  }

  // 兜底识别无表头时的典型参数值（直径、烘烤温度、打印温度、净重）
  if (!hasDiameter && DIAMETER_VAL_RE.test(fullCleanText)) hasDiameter = true;
  if (!hasDrying && DRYING_VAL_RE.test(fullCleanText)) hasDrying = true;
  if (!printTempRange) {
    const fallbackTemp = parseTempRange(fullCleanText, 170, 360);
    if (fallbackTemp) {
      printTempRange = fallbackTemp;
      hasPrintTemp = true;
    }
  }
  if (netWeightG === undefined) {
    const nonGrossText = cells
      .filter((c) => !nonCodeCells.has(c))
      .map((c) => c.text)
      .join('\n');
    const fallbackWeight = parseWeightG(nonGrossText, false);
    if (fallbackWeight !== undefined) {
      netWeightG = fallbackWeight;
      hasNetWeight = true;
    }
  }

  return {
    codeFieldEntries,
    hasStrongCodeHeader,
    hasDiameter,
    hasPrintTemp,
    printTempRange,
    hasNetWeight,
    netWeightG,
    hasDrying,
    bilingualHeaderCount,
    nonCodeCells,
  };
}

export function analyzeBambuLabel(
  fullText: string,
  brands: Brand[],
  specs: FilamentSpec[],
  lines?: OcrLine[],
): BambuLabelAnalysis {
  const { cells, hasCoords } = buildCells(fullText, lines);
  const rawCombined = cells.length > 0 ? cells.map((c) => c.text).join('\n') : fullText;
  const cleanText = stripCompatibility(rawCombined);
  const hasCompatibility = cleanText !== rawCombined;

  // 避免仅因颜色名 “Bambu Green / 拓竹绿” 误判成拓竹官方商标
  const brandCheckText = cleanText.replace(/\bbambu\s+green\b|拓竹绿/gi, ' ');
  const isBambu = /bambu|拓竹|\bbbl\b/i.test(brandCheckText);
  const thirdParty = detectThirdPartyBrand(cleanText, brands);
  const templateAlias = findTemplateByAlias(cleanText);
  // 明确出现已知第三方品牌、自建品牌、模板别名或显式非拓竹品牌字段，绝不当作拓竹官方料
  if (thirdParty || templateAlias || hasExplicitNonBambuBrandField(cells, hasCoords)) {
    return { kind: 'none' };
  }
  // 写了“适用拓竹 / Compatible with Bambu Lab”且没有其他拓竹官方标识，绝不当作拓竹官方料
  if (hasCompatibility && !isBambu) return { kind: 'none' };

  const printedDiameter = readDiameter(cleanText);
  if (printedDiameter !== undefined && printedDiameter !== 1.75) {
    if (isBambu) return { kind: 'incomplete_table', message: '线径与目录不符，请手动核对' };
    return { kind: 'none' };
  }
  const official = specs.filter((s) => s.isBuiltin && s.brandId === 'bambu-lab');
  if (official.length === 0) return { kind: 'none' };

  const officialSeries = [...new Set(official.map((s) => s.series))].sort((a, b) => b.length - a.length);
  const byCode = new Map<string, FilamentSpec[]>();
  for (const s of official) {
    if (!s.colorCode) continue;
    const list = byCode.get(s.colorCode);
    if (list) list.push(s);
    else byCode.set(s.colorCode, [s]);
  }

  const table = parseBambuTable(cells, hasCoords, cleanText);
  const paramCount =
    (table.hasDiameter ? 1 : 0) +
    (table.hasPrintTemp ? 1 : 0) +
    (table.hasNetWeight ? 1 : 0) +
    (table.hasDrying ? 1 : 0);

  const isConsistent = (spec: FilamentSpec): boolean => {
    if (hasMaterialOrSeriesContradiction(cleanText, spec, officialSeries)) return false;
    if (hasTempContradiction(table.printTempRange, spec)) return false;
    if (hasColorContradiction(cleanText, spec, official, officialSeries)) return false;
    return true;
  };

  const makeMatch = (spec: FilamentSpec, reason: 'code' | 'series_color'): BambuLabelAnalysis =>
    !isBambu &&
    spec.colorCode &&
    specs.some((s) => s.brandId !== 'bambu-lab' && codeKey(s.colorCode) === spec.colorCode)
      ? { kind: 'incomplete_table', message: '多个品牌同号，请带上品牌或手动选款' }
      : {
          kind: 'match',
          match: {
            spec,
            reason,
            ...(table.netWeightG !== undefined ? { netWeightG: table.netWeightG } : {}),
          },
        };

  // 先算非耗材编码字段的五位色号（排除批次/序列号等非色号字段及对应格），也用于检测多候选冲突
  const freeText = stripNonColorCodes(
    cells
      .filter((c) => !table.nonCodeCells.has(c))
      .map((c) => c.text)
      .join('\n'),
  );
  const freeValidCodes = extractStandaloneCodes(freeText).filter((c) => byCode.has(c));

  let hasCodeConflict = false;

  // 1. 核心路径：耗材编码 / Filament Code（强特征）或普通色号字段关联到唯一有效官方色号
  const validCodeEntries = table.codeFieldEntries.filter((e) => byCode.has(e.code));
  if (validCodeEntries.length === 1) {
    const { code, strong } = validCodeEntries[0];
    const hasOtherValidCode = freeValidCodes.some((c) => c !== code);
    const specsForCode = byCode.get(code) ?? [];
    const consistent = specsForCode.filter(isConsistent);
    if (hasOtherValidCode || consistent.length === 0) {
      hasCodeConflict = true;
    } else if (consistent.length === 1) {
      const spec = consistent[0];
      const seriesHit = matchesSeriesName(cleanText, spec.series);
      const colorHit = hasColorMatch(cleanText, spec) > 0;
      const distinctiveColor = isDistinctiveColorMatch(cleanText, spec, official);
      // 强官方字段（耗材编码 / Filament Code）需独立参数(>=2)或商标/系列/色名佐证；
      // 泛用字段（色号 / Color Code）要求更严，不能凭单一项净重或 Made in China 放行
      const hasCorroboration = strong
        ? isBambu || paramCount >= 2 || seriesHit || colorHit
        : isBambu ||
          (seriesHit && colorHit) ||
          (distinctiveColor && paramCount >= 2) ||
          (table.hasDrying && paramCount >= 3);
      if (hasCorroboration) {
        return makeMatch(spec, 'code');
      }
    }
  } else if (validCodeEntries.length > 1) {
    // 耗材编码字段出现多个不同的官方色号 -> 多候选冲突，不自动入库
    hasCodeConflict = true;
    if (table.hasStrongCodeHeader) {
      return { kind: 'incomplete_table', message: '请拍清耗材编码' };
    }
  }

  // 2. 非耗材编码字段的五位色号（完整拓竹带标识 / 系列+色名 / 独特色名+参数）
  if (freeValidCodes.length > 0 && validCodeEntries.length === 0) {
    if (freeValidCodes.length > 1) {
      hasCodeConflict = true;
    }
    const allSpecsForFree = freeValidCodes.flatMap((code) => byCode.get(code) ?? []);
    const consistentSpecs = allSpecsForFree.filter(isConsistent);
    if (allSpecsForFree.length > 0 && consistentSpecs.length === 0) {
      // 色号与标签上的颜色/材质/温度明确冲突，禁止再落入 series_color 路径
      hasCodeConflict = true;
    }

    const scored = consistentSpecs
      .map((spec) => {
        const seriesHit = matchesSeriesName(cleanText, spec.series);
        const colorScore = hasColorMatch(cleanText, spec);
        const colorHit = colorScore > 0;
        const distinctiveColor = isDistinctiveColorMatch(cleanText, spec, official);
        const confident = isBambu || (seriesHit && colorHit) || (distinctiveColor && paramCount >= 2);
        const score = confident
          ? (isBambu ? 1 : 0) +
            (seriesHit ? 5 : 0) +
            (colorHit ? 4 : 0) +
            (distinctiveColor ? 3 : 0) +
            (paramCount >= 2 ? 2 : 0)
          : 0;
        return { spec, score, seriesHit, colorHit };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);

    const uniqueSpecIds = new Set(scored.map((x) => x.spec.id));
    if (scored.length > 0) {
      const top = scored[0];
      const second = scored.find((x) => x.spec.id !== top.spec.id);
      const ambiguous =
        Boolean(second && second.score === top.score) ||
        (!isBambu && uniqueSpecIds.size > 1) ||
        (freeValidCodes.length > 1 && !(top.seriesHit && top.colorHit));
      if (!ambiguous) {
        return makeMatch(top.spec, 'code');
      }
      hasCodeConflict = true;
    }
  }

  // 3. 无色号但有拓竹官方标识：系列和颜色名同时对上（存在色号冲突时禁止回退）
  if (isBambu && !hasCodeConflict) {
    const series = officialSeries.find((x) => matchesSeriesName(cleanText, x));
    if (series) {
      const candidates = official
        .filter((s) => s.series === series)
        .map((spec) => ({ spec, score: hasColorMatch(cleanText, spec) }))
        .filter((x) => x.score > 0 && isConsistent(x.spec))
        .sort((a, b) => b.score - a.score);
      if (candidates.length > 0 && (!candidates[1] || candidates[0].score > candidates[1].score)) {
        return makeMatch(candidates[0].spec, 'series_color');
      }
    }
  }

  // 4. 明显是拓竹官方参数表，但无可靠耗材编码/色名（或存在冲突）：不乱弹第三方草稿
  const isOfficialBambuTable =
    table.hasStrongCodeHeader ||
    (table.hasDrying && paramCount >= 3) ||
    (isBambu && paramCount >= 2) ||
    (table.bilingualHeaderCount >= 2 && paramCount >= 3);

  if (isOfficialBambuTable) {
    return { kind: 'incomplete_table', message: '请拍清耗材编码' };
  }

  return { kind: 'none' };
}
