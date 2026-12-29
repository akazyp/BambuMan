import { commonColorName, normalizeName, sameColorName } from '../src/shared/colorAliases';
import type { Brand, FilamentSpec, LabelMemory, MaterialType } from '../src/shared/types';

export interface ProfileCell {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LabelSignals {
  cnColorFromWeightLine?: string;
  weightFromColorLineG?: number;
  enColorFromCodeLine?: string;
  colorCode3?: string;
  dualTemp?: {
    nozzle?: string;
    bed?: string;
    compactNozzle: boolean;
    sameLine: boolean;
  };
  colorLineIndices: Set<number>;
  certLineIndices: Set<number>;
  specLineIndices: Set<number>;
  tempLineIndices: Set<number>;
  hasSpecFilamentLine: boolean;
  hasPrinttingTypo: boolean;
  hasColorDashWeightNw: boolean;
  hasEnColorCode3: boolean;
  hasGtsCert: boolean;
  hasRoHsCert: boolean;
  hasLotField: boolean;
  roleOrder: string[];
  layoutTokens: string[];
  styleWords: string[];
}

export interface TemplateMatchResult {
  score: number;
  categories: number;
  strong: boolean;
  reasons: string[];
}

export interface LabelTemplate {
  id: string;
  /** 仅用于空库或未建品牌时的预填名称，不作为内置品牌 */
  canonicalBrandName: string;
  /** 该品牌在标签上可能出现的别名（中英文） */
  aliases: string[];
  matchEvidence: (signals: LabelSignals) => TemplateMatchResult;
}

export interface PartialBrandSpecInference {
  brandId?: string;
  brandName?: string;
  rawBrand?: string;
  inferredFromTemplate?: LabelTemplate;
  inferredFromMemory?: boolean;
  inferredMaterial?: MaterialType;
  inferredSeries?: string;
  inferredSpec?: FilamentSpec;
  brandConflict?: boolean;
  confidentBrand?: boolean;
  confidentSeries?: boolean;
}

const KEYBOARD_OR_UI_NOISE_RE =
  /^(?:control|option|command|comm|cmd|shift|caps\s*lock|caps|tab|esc|escape|fn|alt|ctrl|delete|del|backspace|return|enter|space|insert|home|end|page\s*up|page\s*down|pgup|pgdn|f[1-9]|f1[0-2])$/i;

const SYMBOL_ONLY_NOISE_RE = /^[\s·•\-_|\\/:：.,;；'"`~^°℃ジゞヽヾ()（）[\]{}<>]+$/;

/** 过滤键盘杂字（如 control / option / comm）和孤立图标误识别字符 */
export function isNoiseLine(raw: string): boolean {
  const t = raw.trim();
  if (!t) return true;
  if (SYMBOL_ONLY_NOISE_RE.test(t)) return true;
  if (KEYBOARD_OR_UI_NOISE_RE.test(t)) return true;
  // 多个键盘键名并排在一行（如 "control option comm"）
  const tokens = t.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2 && tokens.length <= 5 && tokens.every((tok) => KEYBOARD_OR_UI_NOISE_RE.test(tok))) {
    return true;
  }
  return false;
}

const MATERIAL_TOKEN_RE =
  /\b(?:petg|pps|pet|tpu|tpe|asa|abs|pva|paht|pa6|pa12|ppa|pa-cf|nylon|[ae]?pla|pc|support)\b|支撑(?:材料|耗材|料)|尼龙/i;

const GENERIC_NON_COLOR_RE =
  /filament|printer|printt?ing|3d|打印|耗材|线材|合格|检验|certificate|quality|made\s+in|china|net\s*w|gross\s*w|weight|\bmm\b|temp|温度|color|colour|颜色|refill|spool|warning|注意|http|www|\.com|rohs|\bgts\b|\bce\b|\bfcc\b|batch|lot|serial|sku|适用|适配|兼容|compatible|bambu|拓竹|℃|°c/i;

/** 最常见的基础通用色，单独出现不足以作为局部品牌判断依据 */
const COMMON_GENERIC_COLORS = new Set([
  '黑色',
  '白色',
  '灰色',
  '红色',
  '黄色',
  '蓝色',
  '绿色',
  '橙色',
  '紫色',
  '粉色',
  '棕色',
  '青色',
  '银色',
  '金色',
  '透明',
  '深灰',
  '浅灰',
  '深蓝',
  '浅蓝',
  '深绿',
  '深红',
  '冷白',
  '暖白',
]);

export function isCommonGenericColor(name: string): boolean {
  const c = commonColorName(name) ?? name.trim();
  return COMMON_GENERIC_COLORS.has(c);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, '[\\s\\-]*');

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

function matchesAliasInText(text: string, alias: string): boolean {
  const trimmed = alias.trim();
  if (!trimmed) return false;
  if (/^[a-z0-9\s-]+$/i.test(trimmed)) {
    if (new RegExp(`(?<![a-z0-9])${esc(trimmed)}(?![a-z0-9])`, 'i').test(text)) return true;
    // 5 字符以上的拉丁商标允许 1 字母 OCR 容错（如 QEZHU -> QEZHV / QEZH0）
    const target = trimmed.toLowerCase();
    if (target.length >= 5 && /^[a-z]+$/.test(target)) {
      const low = text.toLowerCase();
      for (const rawWord of low.match(/[a-z0-9]{5,12}/g) ?? []) {
        if (!/[a-z]{3,}/.test(rawWord)) continue;
        const w = rawWord.replace(/0/g, 'o').replace(/1/g, 'l').replace(/5/g, 's');
        if (Math.abs(w.length - target.length) <= 1 && editDistance(w, target) <= 1) return true;
      }
    }
    return false;
  }
  return text.toLowerCase().includes(trimmed.toLowerCase());
}

/** 通用第三方标签版式模板注册表（不增加内置品牌，只提供结构特征与别名关联） */
export const LABEL_TEMPLATES: LabelTemplate[] = [
  {
    id: 'qizhu',
    canonicalBrandName: '七竹',
    aliases: ['七竹', 'qezhu', 'qizhu'],
    matchEvidence(signals: LabelSignals): TemplateMatchResult {
      let score = 0;
      let categories = 0;
      const reasons: string[] = [];

      if (signals.hasSpecFilamentLine) {
        score += signals.hasPrinttingTypo ? 4 : 2;
        categories += 1;
        reasons.push(signals.hasPrinttingTypo ? 'spec-1.75mm-printting' : 'spec-1.75mm-filament');
      }
      if (signals.hasColorDashWeightNw) {
        score += 3;
        categories += 1;
        reasons.push('color-weight-nw');
      }
      if (signals.hasEnColorCode3) {
        score += 3;
        categories += 1;
        reasons.push('en-color-code3');
      }
      if (signals.dualTemp?.sameLine) {
        score += signals.dualTemp.compactNozzle ? 3 : 2;
        categories += 1;
        reasons.push(signals.dualTemp.compactNozzle ? 'dual-temp-compact-n' : 'dual-temp-same-line');
      }
      if (signals.hasGtsCert || (signals.hasRoHsCert && signals.hasLotField)) {
        score += signals.hasGtsCert ? 4 : 2;
        categories += 1;
        reasons.push(signals.hasGtsCert ? 'cert-gts' : 'cert-rohs-lot');
      }

      // 相对排布顺序加权（不依赖坐标）
      const expected = ['spec_filament', 'color_weight_nw', 'en_color_code3', 'dual_temp', 'cert_lot'];
      let cursor = -1;
      let orderedHits = 0;
      for (const role of signals.roleOrder) {
        const idx = expected.indexOf(role);
        if (idx > cursor) {
          cursor = idx;
          orderedHits += 1;
        }
      }
      if (orderedHits >= 3) {
        score += 2;
        reasons.push('role-order');
      }

      const strong = (score >= 8 && categories >= 3) || (score >= 10 && categories >= 2);
      return { score, categories, strong, reasons };
    },
  },
];

export function findTemplateByAlias(text: string): LabelTemplate | undefined {
  for (const tpl of LABEL_TEMPLATES) {
    if (tpl.aliases.some((alias) => matchesAliasInText(text, alias))) {
      return tpl;
    }
  }
  return undefined;
}

export function resolveBrandForTemplate(template: LabelTemplate, brands: Brand[]): Brand | undefined {
  const aliasNorms = new Set(template.aliases.map((a) => normalizeName(a)));
  return brands.find((b) => {
    if (b.id === 'bambu-lab') return false;
    return (
      aliasNorms.has(normalizeName(b.name)) ||
      aliasNorms.has(normalizeName(b.shortName)) ||
      aliasNorms.has(normalizeName(b.id))
    );
  });
}

function parseTempRangePair(text: string): { nozzle?: string; bed?: string } {
  let nozzle: string | undefined;
  let bed: string | undefined;
  for (const m of text.matchAll(
    /(?<!\d)(\d{2,3})\s*(?:°?\s*[c℃])?\s*[-–—~～至]\s*(\d{2,3})(?!\d|\s*(?:mm|%|h))/gi,
  )) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a >= b) continue;
    if (!nozzle && a >= 170 && b <= 360) {
      nozzle = `${a}-${b}℃`;
    } else if (!bed && a >= 25 && b <= 130) {
      bed = `${a}-${b}℃`;
    }
  }
  return { nozzle, bed };
}

function parseTempNumbers(temp?: string): [number, number] | undefined {
  if (!temp) return undefined;
  const m = /(\d{2,3})\s*[-–—~～至]\s*(\d{2,3})/.exec(temp);
  if (!m) return undefined;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a < b ? [a, b] : undefined;
}

export function compareTempRanges(a?: string, b?: string): 'match' | 'compatible' | 'conflict' | 'unknown' {
  const pa = parseTempNumbers(a);
  const pb = parseTempNumbers(b);
  if (!pa || !pb) return 'unknown';
  if (pa[0] === pb[0] && pa[1] === pb[1]) return 'match';
  if (Math.max(pa[0], pb[0]) <= Math.min(pa[1], pb[1])) return 'compatible';
  return 'conflict';
}

const COLOR_DASH_WEIGHT_RE =
  /^([\u4e00-\u9fa5]{2,14}|[A-Za-z][A-Za-z\s]{1,24}?)\s*(?:[-–—]\s*|\s+)(\d+(?:[.,]\d+)?)\s*(kg|g|公斤|千克|克)\s*(?:[(（]\s*(?:n\.?\s*w\.?|净重)\s*[)）]?)?$/i;

const EN_COLOR_CODE3_RE = /^([A-Za-z][A-Za-z\s-]{1,28}?)\s+(\d{3})$/;

/** 从去噪后的 OCR 行中提取版式、规格、颜色+款号、双温区、认证行等结构特征 */
export function extractLabelSignals(cells: ProfileCell[]): LabelSignals {
  const colorLineIndices = new Set<number>();
  const certLineIndices = new Set<number>();
  const specLineIndices = new Set<number>();
  const tempLineIndices = new Set<number>();
  const roleOrder: string[] = [];
  const layoutSet = new Set<string>();
  const styleWordSet = new Set<string>();

  let cnColorFromWeightLine: string | undefined;
  let weightFromColorLineG: number | undefined;
  let enColorFromCodeLine: string | undefined;
  let colorCode3: string | undefined;
  let dualTemp: LabelSignals['dualTemp'];
  let partialTempIdx: number | undefined;
  let hasSpecFilamentLine = false;
  let hasPrinttingTypo = false;
  let hasColorDashWeightNw = false;
  let hasEnColorCode3 = false;
  let hasGtsCert = false;
  let hasRoHsCert = false;
  let hasLotField = false;

  const pushRole = (role: string) => {
    if (roleOrder[roleOrder.length - 1] !== role) roleOrder.push(role);
  };

  for (let i = 0; i < cells.length; i++) {
    const text = cells[i].text.trim();
    if (!text) continue;

    // 1. 线径 + 3D Printing/Printting Filament 行
    if (/1\.75\s*mm/i.test(text) && /3d\s*printt?ing\s*filament|filament/i.test(text)) {
      hasSpecFilamentLine = true;
      specLineIndices.add(i);
      layoutSet.add('spec:1.75mm-3d-filament');
      styleWordSet.add('1.75mm');
      styleWordSet.add('filament');
      if (/printting/i.test(text)) {
        hasPrinttingTypo = true;
        layoutSet.add('typo:printting');
        styleWordSet.add('printting');
      }
      pushRole('spec_filament');
      continue;
    }

    // 2. 认证 + 批次行（如 RoHS GTS Lot:2025010203）
    const isCert = /\b(?:rohs|gts|ce|fcc|reach)\b/i.test(text);
    const isLot = /\b(?:lot|batch)\s*[:：#-]?\s*[a-z0-9-]{4,}/i.test(text);
    if (isCert || isLot) {
      certLineIndices.add(i);
      if (/\brohs\b/i.test(text)) {
        hasRoHsCert = true;
        layoutSet.add('cert:rohs');
        styleWordSet.add('rohs');
      }
      if (/\bgts\b/i.test(text)) {
        hasGtsCert = true;
        layoutSet.add('cert:gts');
        styleWordSet.add('gts');
      }
      if (isLot) {
        hasLotField = true;
        layoutSet.add('field:lot');
        styleWordSet.add('lot');
      }
      pushRole('cert_lot');
      continue;
    }

    // 3. 双温区或单行温度（如 N:225-240°C ジ：60-80°C）
    const temps = parseTempRangePair(text);
    if (temps.nozzle || temps.bed) {
      const compactNozzle = /(?:^|\s)n\s*[:：]\s*\d{2,3}/i.test(text);
      if (temps.nozzle && temps.bed) {
        dualTemp = { nozzle: temps.nozzle, bed: temps.bed, compactNozzle, sameLine: true };
        layoutSet.add(compactNozzle ? 'temp:dual-compact-n' : 'temp:dual-same-line');
        pushRole('dual_temp');
      } else if (!dualTemp) {
        dualTemp = { nozzle: temps.nozzle, bed: temps.bed, compactNozzle, sameLine: false };
        partialTempIdx = i;
      } else if (
        partialTempIdx !== undefined &&
        ((temps.nozzle && !dualTemp.nozzle) || (temps.bed && !dualTemp.bed))
      ) {
        // 双温被 Vision 拆成两格：补齐缺的一半，并按纵向位置判断是否同行
        const a = cells[partialTempIdx];
        const b = cells[i];
        const sameRow = Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) < Math.max(a.h, b.h) * 0.75;
        const merged = {
          nozzle: dualTemp.nozzle ?? temps.nozzle,
          bed: dualTemp.bed ?? temps.bed,
          compactNozzle: dualTemp.compactNozzle || compactNozzle,
          sameLine: sameRow,
        };
        dualTemp = merged;
        partialTempIdx = undefined;
        if (sameRow) {
          layoutSet.add(merged.compactNozzle ? 'temp:dual-compact-n' : 'temp:dual-same-line');
          pushRole('dual_temp');
        }
      }
      if (!MATERIAL_TOKEN_RE.test(text)) {
        tempLineIndices.add(i);
      }
      continue;
    }

    // 4. 颜色名 + 净重(N.W.) 行（如 哑光大理石- 1KG（N.W.））
    const cw = COLOR_DASH_WEIGHT_RE.exec(text);
    if (cw) {
      const prefix = cw[1].trim();
      const hasNw = /[(（]\s*(?:n\.?\s*w\.?|净重)\s*[)）]/i.test(text);
      const hasDash = /[-–—]/.test(text);
      if (
        (hasNw || hasDash) &&
        !MATERIAL_TOKEN_RE.test(prefix) &&
        !GENERIC_NON_COLOR_RE.test(prefix) &&
        !/^(?:净重|毛重|总重|重量|net|gross)$/i.test(prefix)
      ) {
        const num = parseFloat(cw[2].replace(',', '.'));
        const unit = cw[3].toLowerCase();
        const grams =
          unit === 'kg' || unit === '公斤' || unit === '千克' ? Math.round(num * 1000) : Math.round(num);
        if (grams >= 100 && grams <= 10000) {
          if (!cnColorFromWeightLine && /[\u4e00-\u9fa5]/.test(prefix)) {
            cnColorFromWeightLine = prefix;
          }
          if (weightFromColorLineG === undefined) {
            weightFromColorLineG = grams;
          }
          if (hasNw) {
            hasColorDashWeightNw = true;
            layoutSet.add('line:color-weight-nw');
            styleWordSet.add('n.w.');
          } else {
            layoutSet.add('line:color-dash-weight');
          }
          colorLineIndices.add(i);
          pushRole('color_weight_nw');
          continue;
        }
      }
    }

    // 5. 英文颜色名 + 三位款号（如 Matte Marble 040）
    const ec = EN_COLOR_CODE3_RE.exec(text);
    if (ec) {
      const candidateColor = ec[1].trim();
      const code = ec[2];
      if (
        !MATERIAL_TOKEN_RE.test(candidateColor) &&
        !GENERIC_NON_COLOR_RE.test(candidateColor) &&
        candidateColor.length >= 3 &&
        !/^(?:net|gross|color|colour|model|type|size|item|code|no)$/i.test(candidateColor)
      ) {
        if (!enColorFromCodeLine) enColorFromCodeLine = candidateColor;
        if (!colorCode3) colorCode3 = code;
        hasEnColorCode3 = true;
        colorLineIndices.add(i);
        layoutSet.add('line:en-color-code3');
        pushRole('en_color_code3');
        continue;
      }
    }

    // 6. 通用双语/键值版式特征（用于学习其他品牌版式）
    if (/[\u4e00-\u9fa5]+\s+[a-z]{3,}/i.test(text) && /[:：]/.test(text)) {
      layoutSet.add('kv:bilingual-colon');
    }
    if (/毛重|gross\s*(?:weight|wt)/i.test(text)) {
      layoutSet.add('field:gross-weight');
    }
    if (/净重|net\s*(?:weight|wt)|n\.?\s*w\.?/i.test(text)) {
      layoutSet.add('field:net-weight');
    }
  }

  if (roleOrder.length >= 3) {
    layoutSet.add(`order:${roleOrder.slice(0, 5).join('>')}`);
  }

  return {
    cnColorFromWeightLine,
    weightFromColorLineG,
    enColorFromCodeLine,
    colorCode3,
    dualTemp,
    colorLineIndices,
    certLineIndices,
    specLineIndices,
    tempLineIndices,
    hasSpecFilamentLine,
    hasPrinttingTypo,
    hasColorDashWeightNw,
    hasEnColorCode3,
    hasGtsCert,
    hasRoHsCert,
    hasLotField,
    roleOrder,
    layoutTokens: [...layoutSet].sort(),
    styleWords: [...styleWordSet].sort(),
  };
}

function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sb = new Set(b);
  const same = a.filter((x) => sb.has(x)).length;
  return same / (a.length + b.length - same);
}

function colorMatchesSpec(
  spec: FilamentSpec,
  colorCandidates: string[],
): { matched: boolean; bothCnEn: boolean } {
  if (colorCandidates.length === 0) return { matched: false, bothCnEn: false };
  const cnHit = colorCandidates.some((c) => sameColorName(spec.colorName, c));
  const enHit = Boolean(spec.colorNameEn && colorCandidates.some((c) => sameColorName(spec.colorNameEn!, c)));
  return { matched: cnHit || enHit, bothCnEn: cnHit && enHit };
}

/**
 * 局部标签通用推断：综合版式模板、本地历史确认特征（labelMemory）与本地目录独特规格交叉佐证。
 * - 明确品牌与明确材质永远优先，不覆盖
 * - 候选品牌冲突或仅靠常见色+通用参数时绝不盲猜
 * - 材质完全未拍到且无对应目录/记忆时绝不凭温度断定唯一材质
 */
export function inferPartialBrandAndSpec(params: {
  signals: LabelSignals;
  words: string[];
  brands: Brand[];
  specs: FilamentSpec[];
  learned: Array<{ m: LabelMemory; spec: FilamentSpec }>;
  explicitBrandId?: string;
  explicitBrandName?: string;
  explicitMaterial?: MaterialType;
  colorCandidates: string[];
  printedWeightG?: number;
  temps: { nozzle?: string; bed?: string };
}): PartialBrandSpecInference {
  const {
    signals,
    words,
    brands,
    specs,
    learned,
    explicitBrandId,
    explicitBrandName,
    explicitMaterial,
    colorCandidates,
    printedWeightG,
    temps,
  } = params;

  const nonCommonColorCandidates = colorCandidates.filter((c) => c && !isCommonGenericColor(c));
  const hasDistinctiveColor = nonCommonColorCandidates.length > 0;

  let resolvedBrandId = explicitBrandId;
  let resolvedBrandName = explicitBrandName;
  let rawBrand: string | undefined;
  let inferredFromTemplate: LabelTemplate | undefined;
  let inferredFromMemory = false;
  let brandConflict = false;
  let confidentBrand = Boolean(explicitBrandId);

  // ---------- 1. 未拍到明确品牌时，多证据交叉推断品牌 ----------
  if (!explicitBrandId && !explicitBrandName) {
    interface BrandCandidate {
      key: string;
      brandId?: string;
      brandName: string;
      rawBrand: string;
      score: number;
      sources: Set<string>;
      template?: LabelTemplate;
      fromMemory?: boolean;
    }

    const candidates = new Map<string, BrandCandidate>();
    const addEvidence = (
      key: string,
      info: {
        brandId?: string;
        brandName: string;
        rawBrand: string;
        template?: LabelTemplate;
        fromMemory?: boolean;
      },
      points: number,
      source: string,
    ) => {
      if (points <= 0) return;
      const cur = candidates.get(key) ?? {
        key,
        brandId: info.brandId,
        brandName: info.brandName,
        rawBrand: info.rawBrand,
        score: 0,
        sources: new Set<string>(),
      };
      cur.score += points;
      cur.sources.add(source);
      if (info.template) cur.template = info.template;
      if (info.fromMemory) cur.fromMemory = true;
      candidates.set(key, cur);
    };

    // 1a. 可复用模板证据（如七竹版式特征）
    for (const tpl of LABEL_TEMPLATES) {
      const res = tpl.matchEvidence(signals);
      if (!res.strong) continue;
      const existing = resolveBrandForTemplate(tpl, brands);
      const key = existing ? `brand:${existing.id}` : `tpl:${tpl.id}`;
      addEvidence(
        key,
        {
          brandId: existing?.id,
          brandName: existing?.name ?? tpl.canonicalBrandName,
          rawBrand: normalizeName(tpl.canonicalBrandName),
          template: tpl,
        },
        res.score,
        'template',
      );
    }

    // 1b. 本地历史确认特征（学习任意品牌已确认的版式与特征词）
    const byBrandMemory = new Map<string, Array<{ m: LabelMemory; spec: FilamentSpec }>>();
    for (const item of learned) {
      if (item.spec.brandId === 'bambu-lab') continue;
      const list = byBrandMemory.get(item.spec.brandId) ?? [];
      list.push(item);
      byBrandMemory.set(item.spec.brandId, list);
    }
    for (const [bId, entries] of byBrandMemory) {
      const brand = brands.find((b) => b.id === bId);
      if (!brand) continue;
      let bestMemScore = 0;
      let bestRawBrand = normalizeName(brand.name);
      for (const { m, spec } of entries) {
        let s = 0;
        if (m.raw.layout && m.raw.layout.length > 0 && signals.layoutTokens.length > 0) {
          const layoutSim = jaccard(m.raw.layout, signals.layoutTokens);
          if (layoutSim >= 0.5) s += 6;
          else if (layoutSim >= 0.35) s += 3;
        }
        const wordSim = jaccard(m.words, words);
        if (wordSim >= 0.5) s += 5;
        else if (wordSim >= 0.35) s += 2;

        if (s > 0) {
          if (explicitMaterial && spec.material !== explicitMaterial) {
            s -= 3;
          } else if (explicitMaterial && spec.material === explicitMaterial) {
            s += 2;
          }
          const nozzleCmp = compareTempRanges(m.raw.tempNozzle ?? spec.tempNozzle, temps.nozzle);
          const bedCmp = compareTempRanges(m.raw.tempBed ?? spec.tempBed, temps.bed);
          if (nozzleCmp === 'conflict' || bedCmp === 'conflict') s -= 3;
          else if (nozzleCmp === 'match' && bedCmp === 'match') s += 2;
          if (printedWeightG !== undefined && m.netWeightG === printedWeightG) s += 1;
        }

        if (s > bestMemScore) {
          bestMemScore = s;
          if (m.raw.brand) bestRawBrand = m.raw.brand;
        }
      }
      if (bestMemScore >= 5) {
        addEvidence(
          `brand:${bId}`,
          { brandId: bId, brandName: brand.name, rawBrand: bestRawBrand, fromMemory: true },
          bestMemScore,
          'memory',
        );
      }
    }

    // 1c. 本地目录独特颜色 + 多参数交叉佐证（非常见色才可参与品牌提名）
    if (hasDistinctiveColor) {
      const matchingSpecsByBrand = new Map<string, FilamentSpec[]>();
      for (const spec of specs) {
        if (spec.brandId === 'bambu-lab') continue;
        if (explicitMaterial && spec.material !== explicitMaterial) continue;
        const cm = colorMatchesSpec(spec, nonCommonColorCandidates);
        if (!cm.matched) continue;
        // 温度明显冲突的规格不作为佐证
        if (
          compareTempRanges(spec.tempNozzle, temps.nozzle) === 'conflict' ||
          compareTempRanges(spec.tempBed, temps.bed) === 'conflict'
        ) {
          continue;
        }
        const list = matchingSpecsByBrand.get(spec.brandId) ?? [];
        list.push(spec);
        matchingSpecsByBrand.set(spec.brandId, list);
      }

      const uniqueCatalogBrand = matchingSpecsByBrand.size === 1;
      for (const [bId, bSpecs] of matchingSpecsByBrand) {
        const brand = brands.find((b) => b.id === bId);
        if (!brand) continue;
        let pts = uniqueCatalogBrand ? 5 : 2;
        const bestSpec = bSpecs[0];
        if (bSpecs.some((s) => colorMatchesSpec(s, nonCommonColorCandidates).bothCnEn)) pts += 2;
        if (explicitMaterial) pts += 2;
        if (printedWeightG !== undefined && bSpecs.some((s) => s.netWeightG === printedWeightG)) pts += 1;
        if (bSpecs.some((s) => compareTempRanges(s.tempNozzle, temps.nozzle) === 'match')) pts += 1;
        if (bSpecs.some((s) => compareTempRanges(s.tempBed, temps.bed) === 'match')) pts += 1;
        if (bestSpec) {
          addEvidence(
            `brand:${bId}`,
            { brandId: bId, brandName: brand.name, rawBrand: normalizeName(brand.name) },
            pts,
            'catalog',
          );
        }
      }
    }

    const ranked = [...candidates.values()].sort((a, b) => b.score - a.score);
    const top = ranked[0];
    const second = ranked[1];

    if (top) {
      // 候选品牌冲突检查
      if (second && second.score >= 4 && second.score >= top.score * 0.72) {
        brandConflict = true;
      } else {
        const hasStrongTemplate = Boolean(top.template);
        const hasMultiSource = top.sources.size >= 2 && top.score >= 8;
        const hasStrongMemory = Boolean(top.fromMemory && top.score >= 8);
        const hasStrongUniqueCatalog = top.sources.has('catalog') && top.score >= 9;
        if (hasStrongTemplate || hasMultiSource || hasStrongMemory || hasStrongUniqueCatalog) {
          resolvedBrandId = top.brandId;
          resolvedBrandName = top.brandName;
          rawBrand = top.rawBrand;
          inferredFromTemplate = top.template;
          inferredFromMemory = Boolean(top.fromMemory);
          confidentBrand = Boolean(top.brandId);
        }
      }
    }
  }

  // ---------- 2. 材质系列完全未拍到时，仅在已有对应品牌目录/记忆且唯一无冲突时补全 ----------
  let inferredMaterial: MaterialType | undefined;
  let inferredSeries: string | undefined;
  let inferredSpec: FilamentSpec | undefined;
  let confidentSeries = false;

  if (!explicitMaterial && resolvedBrandId && !brandConflict && colorCandidates.length > 0) {
    const brandSpecs = specs.filter((s) => s.brandId === resolvedBrandId);
    const colorMatchedSpecs = brandSpecs.filter((s) => colorMatchesSpec(s, colorCandidates).matched);
    const tempCompatibleSpecs = colorMatchedSpecs.filter(
      (s) =>
        compareTempRanges(s.tempNozzle, temps.nozzle) !== 'conflict' &&
        compareTempRanges(s.tempBed, temps.bed) !== 'conflict',
    );
    const candidateSpecs = tempCompatibleSpecs.length > 0 ? tempCompatibleSpecs : [];

    if (candidateSpecs.length > 0) {
      const seriesKeys = new Set(candidateSpecs.map((s) => `${s.material}|${s.series}`));
      if (seriesKeys.size === 1) {
        // 该品牌目录下此颜色唯一对应一个材质/系列
        inferredSpec =
          candidateSpecs.find((s) => printedWeightG !== undefined && s.netWeightG === printedWeightG) ??
          candidateSpecs[0];
        inferredMaterial = inferredSpec.material;
        inferredSeries = inferredSpec.series;
        confidentSeries = true;
      } else {
        // 多材质同色：看历史确认记忆是否唯一指向某一规格（且版式/温度一致）
        const memHits = learned.filter(({ m, spec }) => {
          if (spec.brandId !== resolvedBrandId) return false;
          if (!colorMatchesSpec(spec, colorCandidates).matched) return false;
          if (
            compareTempRanges(m.raw.tempNozzle ?? spec.tempNozzle, temps.nozzle) === 'conflict' ||
            compareTempRanges(m.raw.tempBed ?? spec.tempBed, temps.bed) === 'conflict'
          ) {
            return false;
          }
          if (
            m.raw.layout &&
            signals.layoutTokens.length > 0 &&
            jaccard(m.raw.layout, signals.layoutTokens) < 0.35
          ) {
            return false;
          }
          return true;
        });
        const memSeriesKeys = new Set(memHits.map((x) => `${x.spec.material}|${x.spec.series}`));
        if (memSeriesKeys.size === 1) {
          inferredSpec = memHits[0].spec;
          inferredMaterial = inferredSpec.material;
          inferredSeries = inferredSpec.series;
          inferredFromMemory = true;
          confidentSeries = true;
        }
      }
    }
  }

  return {
    brandId: resolvedBrandId,
    brandName: resolvedBrandName,
    rawBrand,
    inferredFromTemplate,
    inferredFromMemory,
    inferredMaterial,
    inferredSeries,
    inferredSpec,
    brandConflict,
    confidentBrand,
    confidentSeries,
  };
}
