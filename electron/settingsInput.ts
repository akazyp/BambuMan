import { z } from 'zod';

const short = z.string().trim().min(1).max(256);
const toggle = z.boolean();

const preferences = z
  .strictObject({
    locations: z
      .array(short)
      .min(1)
      .max(4096)
      .refine((list) => new Set(list).size === list.length),
    lowStockThresholdG: z.number().nonnegative().max(10_000_000),
    defaultScanFormat: z.enum(['spool', 'refill']),
    defaultScanLocation: short,
    scanMode: z.enum(['add', 'lookup']),
    autoAddKnownLabels: toggle,
  })
  .partial();

const printer = z.strictObject({
  printerNo: z.number().int().positive().max(1_000_000).optional(),
  name: z.string().trim().max(128).optional(),
  ip: short,
  serial: z
    .string()
    .trim()
    .regex(/^[a-z0-9]{1,64}$/i),
  accessCode: z.string().trim().max(64),
  autoConnect: toggle,
  autoSyncToInventory: toggle,
  autoCreateMissing: toggle,
  autoDeductThirdPartyOnFinish: toggle.optional(),
});

const background = z.strictObject({ enabled: toggle, launchAtLogin: toggle }).partial();

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error('设置内容有误，请检查后重试');
  return parsed.data;
}

function defined<T extends object>(settings: T): T {
  return Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined)) as T;
}
// 通用设置不允许更改打印机、后台登录项、品牌删除标记和地址选择。
export const preferenceInput = (raw: unknown) => defined(parse(preferences, raw));
export const printerInput = (raw: unknown) => parse(printer, raw);
export const syncInput = (raw: unknown) => defined(parse(background, raw));
