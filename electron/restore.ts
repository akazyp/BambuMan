import { MATERIAL_TYPES } from '../src/shared/types';
import { z } from 'zod';
import { codeKey } from '../src/shared/colorCodes';
import { externalLabel, externalPrinter, isFeed } from '../src/shared/feeds';
import { parseSlot, printerProfiles, serialKey, slotLabel, spoolSlot } from '../src/shared/printers';
import { fitsBambu, validDiameter } from '../src/shared/diameter';
import type { AppSettings, DatabaseSchema } from '../src/shared/types';

export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
const text = z.string().max(65536);
const label = text.refine((s) => !!s.trim());
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((x) => x.trim() === x && !['prototype', 'constructor', '__proto__'].includes(x));
const number = z.number().int().positive().max(1_000_000);
const grams = z.number().nonnegative().max(10_000_000);
const format = z.enum(['spool', 'refill']);
const hex = z.string().regex(/^#[\da-f]{6}$/i);
const date = z.string().refine((s) => Number.isFinite(Date.parse(s)));
const strings = z.array(label);
const profileId = z.object({
  printerNo: number,
  serial: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+$/i),
});
const profile = profileId.extend({ printerNo: number.optional() });
// 这些字段不随公开备份恢复，只用于当前设备上的访问控制与幂等处理。
const storedProfile = profile.extend({
  name: text.optional(),
  deviceName: text.optional(),
  modelId: text.optional(),
  ip: label,
  accessCode: text,
  protectedAccessCode: text.optional(),
  autoConnect: z.boolean(),
  autoSyncToInventory: z.boolean(),
  autoCreateMissing: z.boolean(),
  autoDeductThirdPartyOnFinish: z.boolean().optional(),
});
const localOnly = z.object({
  settings: z.object({
    printer: storedProfile.optional(),
    additionalPrinters: z.array(storedProfile).optional(),
    backgroundSync: z.object({ enabled: z.boolean(), launchAtLogin: z.boolean() }).optional(),
  }),
  scanReceipts: z
    .array(
      z.object({
        operationId: id,
        requestHash: label,
        scanId: id,
        specId: id,
        spoolIds: z.array(id),
        format,
        netWeightG: number,
        matchReason: z.enum(['code', 'series_color', 'memory', 'confirmed']).optional(),
      }),
    )
    .max(2000)
    .optional(),
});
export function validateLocalFields(raw: unknown) {
  const result = localOnly.safeParse(raw);
  if (!result.success) throw new Error('本机打印机配置或扫码凭据格式有误，请核对数据文件');
  unique(
    (result.data.scanReceipts ?? []).map((r) => r.operationId),
    '扫码操作',
  );
  return result.data;
}

const brand = z.object({
  id,
  name: label,
  shortName: label,
  defaultSpoolTareG: grams,
  isBuiltin: z.boolean(),
  website: text.optional(),
});
const spec = z.object({
  id,
  brandId: id,
  material: z.enum(MATERIAL_TYPES),
  series: label,
  colorName: label,
  colorNameEn: text.optional(),
  colorCode: text.optional(),
  colorHex: hex,
  secondaryHex: hex.optional(),
  finish: text.optional(),
  barcodes: strings,
  netWeightG: number,
  spoolTareG: grams.optional(),
  tempNozzle: text.optional(),
  tempBed: text.optional(),
  amsCompatible: z.boolean(),
  isBuiltin: z.boolean(),
  diameterMm: z.number().refine(validDiameter).optional(),
  extra: z.record(id, z.union([text, z.number(), z.boolean()])).optional(),
  product: z
    .object({
      sku: text.optional(),
      modelCode: text.optional(),
      barcode: text.optional(),
      amsStatus: text,
      listedFormat: format.optional(),
    })
    .optional(),
});
const catalog = z.object({
  app: z.literal('BambuMan').optional(),
  catalogVersion: z.literal(1).optional(),
  brands: z
    .array(
      brand.extend({
        shortName: label.optional(),
        isBuiltin: z.boolean().optional(),
        defaultSpoolTareG: grams.optional(),
      }),
    )
    .optional(),
  specs: z
    .array(
      spec.extend({
        isBuiltin: z.boolean().optional(),
        netWeightG: number.optional(),
        barcodes: strings.optional(),
        amsCompatible: z.boolean().optional(),
      }),
    )
    .optional(),
  customBrands: z.array(brand).optional(),
  customSpecs: z.array(spec).optional(),
});

export function readCatalog(raw: unknown) {
  const result = catalog.safeParse(raw);
  if (!result.success) throw new Error('色卡包的品牌、颜色、条码或重量有误，原数据未改动');
  const { brands = [], customBrands = [], specs = [], customSpecs = [] } = result.data;
  const incomingBrands = [...brands, ...customBrands];
  const incomingSpecs = [...specs, ...customSpecs];
  if (!incomingBrands.length && !incomingSpecs.length)
    throw new Error('没有可导入的品牌或颜色，请确认选择了色卡包');
  unique(
    incomingBrands.map((b) => b.id),
    '品牌',
  );
  unique(
    incomingSpecs.map((s) => s.id),
    '颜色',
  );
  return { incomingBrands, incomingSpecs };
}

const spool = z.object({
  weightRecord: z
    .object({
      source: z.enum(['initial', 'manual', 'weighed', 'ams', 'slice']),
      at: date,
      manual: z.object({ grams, at: date }).optional(),
      ams: z.object({ grams, percent: z.number().min(0).max(100), at: date }).optional(),
    })
    .optional(),
  id,
  specId: id,
  status: z.enum(['unopened', 'opened', 'in_ams', 'empty']),
  format,
  remainingG: grams,
  initialWeightG: number,
  location: label,
  returnLocation: label.optional(),
  trayUuid: text.optional(),
  price: z.number().nonnegative().optional(),
  purchasedAt: text,
  openedAt: text.optional(),
  notes: text.optional(),
  sample: z.boolean().optional(),
  createdAt: date,
  updatedAt: date,
  externalFeed: z.object({ printerNo: number, bindingId: id, sourceLocation: label.optional() }).optional(),
  amsSlot: z
    .object({
      printerNo: number,
      amsId: z.number().int().min(0).max(255),
      trayId: z.number().int().min(0).max(3),
      bindingId: id.optional(),
      manual: z.object({ previousUuid: text.optional(), waitingForLoad: z.boolean().optional() }).optional(),
    })
    .optional(),
});
const scan = z.object({
  id,
  barcode: text,
  specId: id.optional(),
  action: z.enum(['added', 'lookup', 'unbound', 'bound']),
  timestamp: date,
  source: z.enum(['mobile', 'desktop']),
});
const memory = z.object({
  id,
  specId: id,
  words: z.array(text),
  format,
  netWeightG: number,
  uses: z.number().int().nonnegative(),
  at: date,
  raw: z.object({
    brand: text,
    series: text,
    color: text,
    diameterMm: z.number().refine(validDiameter).optional(),
    printedWeightG: grams.optional(),
    printedFormat: format.optional(),
    colorCode: text.optional(),
    layout: z.array(text).optional(),
    tempNozzle: text.optional(),
    tempBed: text.optional(),
  }),
});
const deduction = z.object({
  id,
  jobKey: label,
  subtaskName: text,
  printerNo: number.optional(),
  deductedAt: date,
  sourceFile: text.optional(),
  plate: number.optional(),
  items: z
    .array(
      z.object({ slotLabel: label, spoolId: id, specId: id, usedG: grams, beforeG: grams, afterG: grams }),
    )
    .min(1),
});
const settings = z.object({
  locations: strings.min(1),
  lowStockThresholdG: grams,
  defaultScanFormat: format,
  defaultScanLocation: label,
  scanMode: z.enum(['add', 'lookup']),
  preferredInterface: text.optional(),
  autoAddKnownLabels: z.boolean().optional(),
  builtinBrandTares: z.record(id, grams).optional(),
  removedBuiltinBrandIds: z.array(id).optional(),
  printer: profile.optional(),
  additionalPrinters: z.array(profileId).optional(),
  lastPrinterNo: z.number().int().nonnegative().optional(),
  reservedPrinters: z.array(profileId).optional(),
});
const review = z.object({
  adjustments: z
    .array(z.object({ spoolId: id, specId: id, location: label, beforeG: grams, afterG: grams }))
    .optional(),
  id,
  kind: z.enum(['print', 'rfid']),
  printerNo: number,
  reason: label,
  observedAt: date,
  resolvedAt: date.optional(),
  jobKey: text.optional(),
  subtaskName: text.optional(),
  slotLabel: text.optional(),
  sourceFile: text.optional(),
  plate: number.optional(),
  trayUuid: text.optional(),
  spoolId: id.optional(),
  beforeG: grams.optional(),
  afterG: grams.optional(),
});
const common = {
  processedJobs: z.array(z.object({ printerNo: number, jobKey: label })).optional(),
  reviews: z.array(review).optional(),
  app: z.literal('BambuMan').optional(),
  exportedAt: date.optional(),
  spools: z.array(spool),
  settings,
  scanLogs: z.array(scan),
  printDeductions: z.array(deduction).optional(),
  labelMemory: z.array(memory).optional(),
};
const backup = z.discriminatedUnion('schemaVersion', [
  z.object({ ...common, schemaVersion: z.literal(1), brands: z.array(brand), specs: z.array(spec) }),
  z.object({
    ...common,
    schemaVersion: z.literal(2),
    customBrands: z.array(brand),
    customSpecs: z.array(spec),
    usedSpecs: z.array(spec),
    barcodes: z.record(id, strings),
  }),
]);

function unique(keys: string[], name: string) {
  if (new Set(keys).size !== keys.length) throw new Error('备份中存在重复的' + name + '，未修改库存');
}

export function validateBackup(raw: unknown) {
  const result = backup.safeParse(raw);
  if (!result.success) {
    const table = result.error.issues[0]?.path[0];
    if (table === 'schemaVersion' || table === 'app')
      throw new Error('请选择本应用支持的备份版本（1 或 2），未修改库存');
    throw new Error('备份缺少必要信息或数据格式不正确，未修改库存');
  }
  const d = result.data;
  if (d.schemaVersion === 2) {
    unique(
      d.customBrands.map((b) => b.id),
      '品牌',
    );
    unique(
      [...d.customSpecs, ...d.usedSpecs].map((s) => s.id),
      '色卡',
    );
    if (
      d.customBrands.some((b) => b.isBuiltin) ||
      d.customSpecs.some((s) => s.isBuiltin) ||
      d.usedSpecs.some((s) => !s.isBuiltin)
    ) {
      throw new Error('备份中的内置与自建目录混淆，请检查来源文件');
    }
  } else {
    unique(
      d.brands.map((b) => b.id),
      '品牌',
    );
    unique(
      d.specs.map((s) => s.id),
      '色卡',
    );
  }
  unique(
    d.spools.map((s) => s.id),
    '料卷',
  );
  unique(
    (d.processedJobs ?? []).map((s) => s.printerNo + '/' + s.jobKey),
    '扣料去重记录',
  );
  unique(
    (d.reviews ?? []).map((r) => r.id),
    '核对记录',
  );
  unique(
    d.scanLogs.map((s) => s.id),
    '扫码记录',
  );
  unique(
    (d.labelMemory ?? []).map((s) => s.id),
    '识别记录',
  );
  unique(
    (d.printDeductions ?? []).map((s) => s.id),
    '扣料记录',
  );
  unique(
    (d.printDeductions ?? []).map((s) => (s.printerNo ?? 1) + '/' + s.jobKey),
    '打印任务',
  );
  unique(d.settings.locations, '位置');
  const { printer, additionalPrinters = [], reservedPrinters = [] } = d.settings;
  if ((printer && (printer.printerNo ?? 1) !== 1) || additionalPrinters.some((p) => p.printerNo === 1)) {
    throw new Error('备份中的打印机编号不正确');
  }
  const profiles = [
    ...(printer ? [{ ...printer, printerNo: 1 }] : []),
    ...additionalPrinters,
    ...reservedPrinters,
  ];
  unique(
    profiles.map((p) => serialKey(p.serial)),
    '打印机序列号',
  );
  unique(
    profiles.map((p) => String(p.printerNo)),
    '打印机编号',
  );
  for (const sp of d.spools) {
    const slot = sp.amsSlot ?? parseSlot(sp.location);
    if (
      sp.status === 'in_ams'
        ? sp.externalFeed
          ? !!sp.amsSlot || externalLabel(sp.externalFeed.printerNo) !== sp.location
          : !slot ||
            slot.printerNo < 1 ||
            slot.amsId < 0 ||
            slot.amsId > 255 ||
            slot.trayId < 0 ||
            slot.trayId > 3 ||
            slotLabel(slot) !== sp.location
        : !!sp.externalFeed || !!sp.amsSlot || isFeed(sp.location)
    ) {
      throw new Error('备份中存在与料卷状态不符的供料位置');
    }
    if (sp.returnLocation && isFeed(sp.returnLocation)) throw new Error('备份中下机去向不是收纳位置');
  }
  return d;
}

export function validateReferences(state: DatabaseSchema, barcodes: Record<string, string[]> = {}) {
  const brands = new Set(state.brands.map((b) => b.id));
  const specs = new Map(state.specs.map((s) => [s.id, s]));
  unique(
    state.brands.map((b) => b.id),
    '品牌',
  );
  unique(
    state.specs.map((s) => s.id),
    '色卡',
  );
  unique(
    state.specs.flatMap((s) => s.barcodes.map(codeKey)),
    '包装条码',
  );
  unique(
    state.spools.filter((s) => s.status === 'in_ams').map((s) => s.location),
    '供料位置',
  );
  unique(
    state.spools.flatMap((s) =>
      s.trayUuid && !/^0+$/.test(s.trayUuid.replace(/-/g, '')) ? [s.trayUuid.toUpperCase()] : [],
    ),
    '料卷标签',
  );
  unique(
    state.spools.flatMap((s) => (s.externalFeed ? [s.externalFeed.bindingId] : [])),
    '外挂绑定',
  );
  if (state.specs.some((s) => !brands.has(s.brandId))) throw new Error('色卡引用了不存在的品牌');
  if (
    Object.keys(barcodes).some((k) => !specs.get(k)?.isBuiltin) ||
    state.spools.some((s) => !specs.has(s.specId)) ||
    state.labelMemory?.some((m) => !specs.has(m.specId))
  ) {
    throw new Error('备份中的料卷、条码或识别记录找不到对应色卡');
  }
  if (state.spools.some((s) => s.status === 'in_ams' && !fitsBambu(specs.get(s.specId)))) {
    throw new Error('备份中有不适用于打印机线径的在机耗材');
  }
  // 历史记录保留当时的耗材编号，即使用户后来已删除该卷也可以回看。
  for (const job of state.printDeductions ?? []) {
    unique(
      job.items.map((i) => i.spoolId),
      '任务用料',
    );
    for (const item of job.items) {
      if (
        (parseSlot(item.slotLabel)?.printerNo ?? externalPrinter(item.slotLabel)) !== (job.printerNo ?? 1) ||
        Math.abs(item.afterG - Math.max(0, item.beforeG - item.usedG)) > 0.551
      )
        throw new Error('扣料记录中的设备或余量不一致');
    }
  }
  if (!state.settings.locations.includes(state.settings.defaultScanLocation))
    throw new Error('默认收纳位置不存在');
}

export function restoreCounts(state: DatabaseSchema) {
  return {
    spools: state.spools.length,
    active: state.spools.filter((s) => s.status !== 'empty').length,
    specs: state.specs.filter((s) => !s.isBuiltin).length,
    brands: state.brands.filter((b) => !b.isBuiltin).length,
    deductions: state.printDeductions?.length ?? 0,
    unpaired: state.settings.reservedPrinters?.length ?? 0,
  };
}

// 先处理已配对的完整序列号，再为尚未配对的设备留号。编号不随配对顺序变化。
export function restorePrinterNumbers(next: DatabaseSchema, local: AppSettings) {
  const known = printerProfiles(local);
  const pending = [...(local.reservedPrinters ?? [])];
  const sources = [...printerProfiles(next.settings), ...(next.settings.reservedPrinters ?? [])];
  const mapping = new Map<number, number>();
  const occupied = new Set([...known, ...pending].map((p) => p.printerNo));
  let last = Math.max(0, local.lastPrinterNo ?? 0, ...occupied, ...sources.map((p) => p.printerNo));
  const spare = sources
    .filter(
      (p) =>
        [...known, ...pending].some((other) => serialKey(other.serial) === serialKey(p.serial)) &&
        !occupied.has(p.printerNo),
    )
    .map((p) => p.printerNo);
  for (const p of sources) {
    const serial = serialKey(p.serial);
    const matched = [...known, ...pending].find((other) => serialKey(other.serial) === serial);
    const printerNo =
      matched?.printerNo ?? (occupied.has(p.printerNo) ? (spare.shift() ?? ++last) : p.printerNo);
    if (!matched) pending.push({ printerNo, serial });
    occupied.add(printerNo);
    mapping.set(p.printerNo, printerNo);
  }
  const resolve = (no: number) => mapping.get(no) ?? no;
  const translate = (name: string) => {
    const slot = parseSlot(name);
    if (slot) return slotLabel({ ...slot, printerNo: resolve(slot.printerNo) });
    const no = externalPrinter(name);
    return no ? externalLabel(resolve(no)) : name;
  };
  for (const sp of next.spools) {
    const slot = spoolSlot(sp);
    if (slot) sp.amsSlot = { ...slot, printerNo: resolve(slot.printerNo) };
    if (sp.externalFeed) sp.externalFeed.printerNo = resolve(sp.externalFeed.printerNo);
    sp.location = translate(sp.location);
  }
  for (const job of next.processedJobs ?? []) job.printerNo = resolve(job.printerNo);
  for (const r of next.reviews ?? []) {
    r.printerNo = resolve(r.printerNo);
    if (r.slotLabel) r.slotLabel = translate(r.slotLabel);
    for (const change of r.adjustments ?? []) change.location = translate(change.location);
  }
  for (const job of next.printDeductions ?? []) {
    job.printerNo = resolve(job.printerNo ?? 1);
    for (const item of job.items) item.slotLabel = translate(item.slotLabel);
  }
  next.settings = {
    ...next.settings,
    locations: [...new Set(next.settings.locations.map(translate))],
    printer: local.printer,
    additionalPrinters: local.additionalPrinters,
    lastPrinterNo: last || undefined,
    reservedPrinters: pending.length ? pending : undefined,
    backgroundSync: local.backgroundSync,
    preferredInterface: local.preferredInterface,
  };
}
