import { makeId } from './inventoryId';
import { MATERIAL_TYPES, FILAMENT_FINISHES } from '../src/shared/types';

import { diameterOf, fitsBambu, validDiameter } from '../src/shared/diameter';
import { codeKey, isColorCode, matchBrand, resolveColor } from '../src/shared/colorCodes';
import crypto from 'node:crypto';
import { sameColorName } from '../src/shared/colorAliases';
import { isValidHex, normalizeHex } from '../src/shared/colorUtils';
import type {
  Brand,
  DatabaseSchema,
  FilamentFinish,
  FilamentSpec,
  LabelConfirmInput,
  LabelMemory,
  LabelRaw,
  MaterialType,
  SpoolFormat,
  SpoolItem,
} from '../src/shared/types';

const VALID_MATERIALS = new Set<MaterialType>(MATERIAL_TYPES);

const VALID_FINISHES = new Set<FilamentFinish>(FILAMENT_FINISHES);

export function checkBrandAvailable(state: DatabaseSchema, id?: string, ...names: string[]) {
  const removed = state.removedBuiltinBrands ?? [];
  if (
    removed.some((b) => b.id === id || names.some((n) => matchBrand([b], n) || codeKey(b.id) === codeKey(n)))
  ) {
    throw new Error('该品牌已删除，请到「品牌 → 品牌管理 → 已删除」恢复');
  }
}

export function prepareLabelStock(
  state: DatabaseSchema,
  input: LabelConfirmInput,
  label: { raw: LabelRaw; words: string[] } | undefined,
  now: string,
) {
  if (!input || typeof input !== 'object') {
    throw new Error('提交的信息不完整，请刷新页面后重试');
  }
  if (
    (input.specId !== undefined && typeof input.specId !== 'string') ||
    (input.brandId !== undefined && typeof input.brandId !== 'string') ||
    (input.brandName !== undefined && typeof input.brandName !== 'string') ||
    (input.amsCompatible !== undefined && typeof input.amsCompatible !== 'boolean')
  ) {
    throw new Error('品牌或规格信息格式不对，请重新选款');
  }
  if (!VALID_MATERIALS.has(input.material)) {
    throw new Error('材质类型不对，请从列表里重新选一个');
  }
  if (
    input.colorCode !== undefined &&
    (typeof input.colorCode !== 'string' || (input.colorCode.trim() && !isColorCode(input.colorCode)))
  ) {
    throw new Error('色号请填写 1 到 40 个字符，也可以留空');
  }
  const colorCode = input.colorCode?.trim() || undefined;
  const diameterMm =
    input.diameterMm ?? (input.specId ? diameterOf(state.specs.find((s) => s.id === input.specId)) : 1.75);
  if (!validDiameter(diameterMm)) throw new Error('请核对线径，单位为毫米');
  const series = typeof input.series === 'string' ? input.series.trim() : '';
  const colorName = typeof input.colorName === 'string' ? input.colorName.trim() : '';
  if (!series || !colorName) {
    throw new Error('还差系列或颜色名称，请补全后再入库');
  }
  if (series.length > 80 || colorName.length > 80) {
    throw new Error('系列或颜色名称太长了，请精简后再试');
  }
  if (input.format !== 'spool' && input.format !== 'refill') {
    throw new Error('请选择带料盘或补充装');
  }
  if (
    typeof input.count !== 'number' ||
    !Number.isInteger(input.count) ||
    input.count < 1 ||
    input.count > 50
  ) {
    throw new Error('入库数量需要是 1 到 50 之间的整数');
  }
  if (
    typeof input.netWeightG !== 'number' ||
    !Number.isFinite(input.netWeightG) ||
    input.netWeightG < 50 ||
    input.netWeightG > 10000
  ) {
    throw new Error('单卷净重需要在 50 到 10000 克之间');
  }
  if (
    input.spoolTareG !== undefined &&
    (typeof input.spoolTareG !== 'number' ||
      !Number.isFinite(input.spoolTareG) ||
      input.spoolTareG < 0 ||
      input.spoolTareG > 5000)
  ) {
    throw new Error('空盘重量需要在 0 到 5000 克之间');
  }
  if (typeof input.colorHex !== 'string' || !isValidHex(input.colorHex)) {
    throw new Error('颜色色值格式不对，请重新点选一个颜色');
  }
  if (
    input.secondaryHex !== undefined &&
    input.secondaryHex !== '' &&
    (typeof input.secondaryHex !== 'string' || !isValidHex(input.secondaryHex))
  ) {
    throw new Error('第二颜色格式不对，请重新点选颜色');
  }
  if (input.finish !== undefined && !VALID_FINISHES.has(input.finish)) {
    throw new Error('表面质感选项不对，请重新选择');
  }

  const replaceIds = input.replaceSpoolIds ?? [];
  if (!Array.isArray(replaceIds) || replaceIds.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new Error('待替换的库存编号不对，请刷新后重试');
  }
  if (replaceIds.length > 50 || new Set(replaceIds).size !== replaceIds.length)
    throw new Error('待替换的料卷数量有误');
  if (replaceIds.length > 0) {
    const existingSpoolIds = new Set(state.spools.map((s) => s.id));
    if (replaceIds.some((id) => !existingSpoolIds.has(id))) {
      throw new Error('原来的入库记录已经被撤销或删除，请重新扫描后再试');
    }
  }

  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const brandMatchesName = (b: Brand, rawName: string): boolean => {
    const n = rawName.trim().toLowerCase();
    if (!n) return true;
    return (
      b.name.toLowerCase() === n ||
      b.shortName.toLowerCase() === n ||
      b.name.toLowerCase().split(/\s+/).includes(n)
    );
  };

  const rawBrandId = typeof input.brandId === 'string' ? input.brandId.trim() : '';
  const rawBrandName = typeof input.brandName === 'string' ? input.brandName.trim() : '';
  if (rawBrandName.length > 80) {
    throw new Error('品牌名称太长了，请精简后再试');
  }

  checkBrandAvailable(state, rawBrandId, rawBrandName);
  const brandById = rawBrandId ? state.brands.find((b) => b.id === rawBrandId) : undefined;
  const brandIdMatchesTypedName =
    !rawBrandName || (brandById ? brandMatchesName(brandById, rawBrandName) : false);
  const resolvedBrandId =
    (brandById && brandIdMatchesTypedName ? brandById.id : undefined) ??
    (rawBrandName ? matchBrand(state.brands, rawBrandName)?.id : undefined);

  const specById =
    typeof input.specId === 'string' && input.specId.trim()
      ? state.specs.find((s) => s.id === input.specId!.trim())
      : undefined;
  const effectiveBrandId = resolvedBrandId ?? (!rawBrandId && !rawBrandName ? specById?.brandId : undefined);
  const specIdStillMatches = Boolean(
    specById &&
    (!colorCode || !specById.colorCode || codeKey(colorCode) === codeKey(specById.colorCode)) &&
    diameterOf(specById) === diameterMm &&
    specById.material === input.material &&
    same(specById.series, series) &&
    same(specById.colorName, colorName) &&
    (!rawBrandId && !rawBrandName ? true : resolvedBrandId === specById.brandId),
  );

  if (!label && input.specId && !specIdStillMatches) {
    throw new Error('目录有变化，请返回重新选款');
  }
  if (!specIdStillMatches && !effectiveBrandId && !rawBrandName) {
    throw new Error('还差品牌，选一个或填上名字');
  }

  // 所有校验通过后再在副本上做原子更新，任何写入失败都不会误删库存
  // 目录上千条，这次只会追加品牌或规格、补齐已选规格的色号、替换料卷和识别记忆。
  const next = { ...state, brands: [...state.brands], specs: [...state.specs] };
  let spec: FilamentSpec | undefined =
    specIdStillMatches && specById ? next.specs.find((s) => s.id === specById.id) : undefined;

  if (!spec) {
    let brandId = effectiveBrandId;
    if (!brandId) {
      const baseId =
        rawBrandName
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
          .replace(/^-|-$/g, '') || makeId('brand');
      checkBrandAvailable(state, baseId);
      let finalId = baseId;
      if (next.brands.some((b) => b.id === finalId)) {
        finalId = `${baseId}-${crypto.randomBytes(2).toString('hex')}`;
      }
      const brand: Brand = {
        id: finalId,
        name: rawBrandName,
        shortName: rawBrandName,
        defaultSpoolTareG: Math.max(0, Math.round(input.spoolTareG ?? 200)),
        isBuiltin: false,
      };
      next.brands.push(brand);
      brandId = brand.id;
    }

    const candidates = next.specs.filter(
      (s) =>
        s.brandId === brandId &&
        diameterOf(s) === diameterMm &&
        s.material === input.material &&
        same(s.series, series) &&
        sameColorName(s.colorName, colorName),
    );

    const resolved = resolveColor(candidates, colorCode);
    if (resolved.ambiguous) throw new Error('有多款同名颜色，请在目录选款或补充色号');
    spec = resolved.item;
    if (!spec) {
      const createdSpec: FilamentSpec = {
        diameterMm,
        id: makeId('spec'),
        brandId,
        material: input.material,
        series,
        colorName,
        colorNameEn:
          typeof input.colorNameEn === 'string' ? input.colorNameEn.trim() || undefined : undefined,
        colorHex: normalizeHex(input.colorHex),
        secondaryHex: input.secondaryHex ? normalizeHex(input.secondaryHex) : undefined,
        finish: input.finish ?? 'glossy',
        barcodes: [],
        netWeightG: Math.max(50, Math.min(10000, Math.round(input.netWeightG))),
        spoolTareG: input.spoolTareG !== undefined ? Math.max(0, Math.round(input.spoolTareG)) : undefined,
        tempNozzle: typeof input.tempNozzle === 'string' ? input.tempNozzle.trim() || undefined : undefined,
        tempBed: typeof input.tempBed === 'string' ? input.tempBed.trim() || undefined : undefined,
        amsCompatible: fitsBambu(input) && (input.amsCompatible ?? true),
        isBuiltin: false,
        extra: input.extra,
      };
      next.specs.unshift(createdSpec);
      spec = createdSpec;
    }
  }

  if (colorCode && !spec.colorCode) {
    const index = next.specs.indexOf(spec);
    spec = { ...spec, colorCode };
    next.specs[index] = spec;
  }
  const finalSpec = spec;

  const grams = Math.max(50, Math.min(10000, Math.round(input.netWeightG)));
  const created: SpoolItem[] = Array.from({ length: input.count }, () => ({
    id: makeId('spool'),
    specId: finalSpec.id,
    status: 'unopened',
    format: input.format,
    remainingG: grams,
    weightRecord: { source: 'initial' as const, at: now },
    initialWeightG: grams,
    location: next.settings.defaultScanLocation ?? '未分配',
    purchasedAt: now.slice(0, 10),
    createdAt: now,
    updatedAt: now,
  }));

  const drop = new Set(replaceIds);
  next.spools = [...created, ...next.spools.filter((s) => !drop.has(s.id))];
  if (label)
    next.labelMemory = buildNextLabelMemory(next.labelMemory ?? [], label, finalSpec.id, input.format, grams);
  return { next, spec: finalSpec, spools: created };
}

function buildNextLabelMemory(
  current: LabelMemory[],
  label: { raw: LabelRaw; words: string[] },
  specId: string,
  format: SpoolFormat,
  netWeightG: number,
): LabelMemory[] {
  const id = [
    label.raw.brand,
    label.raw.series,
    label.raw.color,
    ...(diameterOf(label.raw) !== 1.75 ? [String(label.raw.diameterMm)] : []),
    ...(label.raw.colorCode ? [codeKey(label.raw.colorCode)] : []),
  ].join('|');
  const old = current.find((m) => m.id === id);
  const next: LabelMemory = {
    id,
    raw: label.raw,
    words: label.words.slice(0, 60),
    specId,
    format,
    netWeightG,
    uses: (old?.uses ?? 0) + 1,
    at: new Date().toISOString(),
  };
  return [next, ...current.filter((m) => m.id !== id)].slice(0, 500);
}
