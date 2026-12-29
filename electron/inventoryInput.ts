import { MATERIAL_TYPES, FILAMENT_FINISHES } from '../src/shared/types';
import { z } from 'zod';
import { validDiameter } from '../src/shared/diameter';
import { isValidHex } from '../src/shared/colorUtils';
import { codeKey, isColorCode } from '../src/shared/colorCodes';
import type { FilamentSpec } from '../src/shared/types';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => s === s.trim() && !['__proto__', 'prototype', 'constructor'].includes(s));
const text = z.string().max(65536);
const name = z.string().trim().min(1).max(256);
const grams = z.number().min(0).max(10_000_000);
const status = z.enum(['opened', 'unopened', 'in_ams', 'empty']);
const format = z.enum(['spool', 'refill']);
const price = z.number().nonnegative();
const date = z
  .string()
  .max(48)
  .refine((v) => Number.isFinite(Date.parse(v)));
const count = z.number().int().min(1).max(50);
const quick = z.strictObject({ status, format, location: name, price, notes: text, count }).partial();
const spool = quick.omit({ count: true }).extend({
  specId: id,
  remainingG: grams.optional(),
  initialWeightG: z.number().min(1).max(1_000_000).optional(),
  purchasedAt: date.optional(),
});
const patch = spool.partial().extend({ openedAt: date.optional(), returnLocation: name.optional() });
const internalPatch = patch.extend({ trayUuid: name.optional() });
const move = z.strictObject({
  spoolId: id,
  updatedAt: date,
  location: name,
  replaceId: id.optional(),
  confirmAmsRisk: z.boolean().optional(),
  returnTo: name.optional(),
  sourceLocation: name.optional(),
});
const color = text.refine(isValidHex);
const material = z.enum(MATERIAL_TYPES);
const finish = z.enum(FILAMENT_FINISHES);
const spec = z.strictObject({
  brandId: id,
  material,
  series: name,
  colorName: name,
  colorHex: color,
  colorNameEn: text.optional(),
  colorCode: text
    .trim()
    .refine((c) => !c || isColorCode(c))
    .optional(),
  diameterMm: z.number().refine(validDiameter).optional(),
  secondaryHex: z.union([color, z.literal('')]).optional(),
  finish: finish.optional(),
  barcodes: z.array(name).max(2000).optional(),
  netWeightG: z.number().min(50).max(1_000_000).optional(),
  spoolTareG: z.number().min(0).max(5000).optional(),
  tempNozzle: text.optional(),
  tempBed: text.optional(),
  amsCompatible: z.boolean().optional(),
  extra: z.record(id, z.union([text, z.number(), z.boolean()])).optional(),
});

function check<T>(schema: z.ZodType<T>, object: unknown, message: string) {
  const result = schema.safeParse(object);
  if (!result.success) {
    const key = result.error.issues[0]?.path[0];
    if (key === 'count') throw new Error('入库数量需要是 1 到 50 之间的整数');
    if (key === 'price') throw new Error('价格必须是非负数，或留空');
    if (key === 'diameterMm') throw new Error('请核对线径，单位为毫米');
    if (key === 'netWeightG' || key === 'initialWeightG' || key === 'remainingG' || key === 'spoolTareG')
      throw new Error('请核对重量数值，单位为克');
    if (key === 'colorHex' || key === 'secondaryHex') throw new Error('请核对颜色色值');
    throw new Error(message);
  }
  return result.data;
}
const editError = '料卷内容有误，请核对后重试';
const specError = '规格内容有误，请核对品牌、系列和颜色';
export const spoolInput = (value: unknown) => check(spool, value, editError);
export const quickInput = (value: unknown) => check(quick, value, editError);
export const spoolPatch = (value: unknown) => check(patch, value, editError);
export const internalSpoolPatch = (value: unknown) => check(internalPatch, value, editError);
export const moveInput = (value: unknown) => check(move, value, '供料位置已变更，请重新选择');
export const specInput = (value: unknown) => check(spec, value, specError);
export const specPatch = (value: unknown) => check(spec.partial(), value, specError);
export function checkedBarcodes(values: string[], specs: FilamentSpec[], target?: string) {
  const codes = new Map<string, string>();
  for (const value of values) {
    const clean = check(name, value, '条码内容有误，请重新扫描或输入');
    codes.set(codeKey(clean), clean);
  }
  if (codes.size && specs.some((s) => s.id !== target && s.barcodes.some((b) => codes.has(codeKey(b))))) {
    throw new Error('该条码已绑定到其他颜色，请先解绑，再绑定到这款颜色');
  }
  return [...codes.values()];
}
