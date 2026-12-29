import { separateSampleFeeds } from './sampleInventory';
import type {
  AppSettings,
  Brand,
  DatabaseSchema,
  PrintDeductionRecord,
  ProcessedJob,
  UserData,
} from '../src/shared/types';
import { BUILTIN_BRANDS, BUILTIN_SPECS } from '../src/shared/bambuCatalog';
import { externalLabel, isFeed } from '../src/shared/feeds';
import { parseSlot, slotLabel as slotName, spoolSlot } from '../src/shared/printers';
import { MAX_IMPORT_BYTES, validateBackup, validateReferences, validateLocalFields } from './restore';

export const DEFAULT_SETTINGS: AppSettings = {
  locations: [
    '未分配',
    '1号防潮箱',
    '2号防潮箱',
    'AMS 槽位 1',
    'AMS 槽位 2',
    'AMS 槽位 3',
    'AMS 槽位 4',
    '耗材货架',
  ],
  lowStockThresholdG: 300,
  defaultScanFormat: 'spool',
  defaultScanLocation: '未分配',
  scanMode: 'add',
  backgroundSync: {
    enabled: false,
    launchAtLogin: false,
  },
};

export function createInitialDb(): DatabaseSchema {
  return {
    schemaVersion: 1,
    brands: structuredClone(BUILTIN_BRANDS),
    specs: structuredClone(BUILTIN_SPECS),
    spools: [],
    reviews: [],
    scanReceipts: [],
    scanLogs: [],
    printDeductions: [],
    labelMemory: [],
    settings: structuredClone(DEFAULT_SETTINGS),
  };
}

export type StoredData = Partial<UserData> & Partial<Omit<DatabaseSchema, 'schemaVersion'>>;

export const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);

/** 新旧两种格式都整理成同一个样子 */
function normalizeStored(
  raw: unknown,
): Omit<UserData, 'schemaVersion' | 'settings'> & { settings?: Partial<AppSettings> } {
  if (!raw || typeof raw !== 'object') throw new Error('数据文件格式不对');
  const d = raw as StoredData;
  if (!Array.isArray(d.spools)) throw new Error('数据文件里没有库存');
  const specs = [...list(d.customSpecs), ...list(d.usedSpecs), ...list(d.specs)].filter((x) => x?.id);
  const barcodes: Record<string, string[]> = { ...(d.barcodes ?? {}) };
  for (const x of list(d.specs)) if (x?.isBuiltin && x.barcodes?.length) barcodes[x.id] = x.barcodes;
  return {
    customBrands: [...list(d.customBrands), ...list(d.brands)].filter((b) => b?.id && !b.isBuiltin),
    customSpecs: specs.filter((x) => !x.isBuiltin),
    barcodes,
    usedSpecs: specs.filter((x) => x.isBuiltin),
    spools: d.spools,
    processedJobs: list(d.processedJobs),
    reviews: list(d.reviews),
    scanReceipts: list(d.scanReceipts),
    scanLogs: list(d.scanLogs),
    printDeductions: list(d.printDeductions),
    labelMemory: list(d.labelMemory),
    settings: d.settings,
  };
}

// 避免可见流水滚动时，设备重发旧任务导致再次扣料。每台独立计数。
export function recentJobs(jobs: ProcessedJob[]) {
  const seen = new Map<number, Set<string>>();
  return jobs.filter(({ printerNo, jobKey }) => {
    let keys = seen.get(printerNo);
    if (!keys) seen.set(printerNo, (keys = new Set()));
    if (keys.size >= 2000 || keys.has(jobKey)) return false;
    keys.add(jobKey);
    return true;
  });
}

// 保留每台打印机最近 50 次扣料的完整明细。
export function recentDeductions(records: PrintDeductionRecord[]) {
  const counts = new Map<number, number>();
  return records.filter((record) => {
    const no = record.printerNo ?? 1;
    const count = (counts.get(no) ?? 0) + 1;
    counts.set(no, count);
    return count <= 50;
  });
}

export function validTare(grams: unknown): grams is number {
  return typeof grams === 'number' && Number.isInteger(grams) && grams >= 0 && grams <= 5000;
}

export function withTare(brand: Brand, grams?: number): Brand {
  if (!validTare(grams) || grams === brand.defaultSpoolTareG) return { ...brand };
  return { ...brand, catalogTareG: brand.defaultSpoolTareG, defaultSpoolTareG: grams };
}

export function assemble(raw: unknown): DatabaseSchema {
  const u = normalizeStored(raw);
  const codes = (id: string) => list(u.barcodes[id]);
  const builtinIds = new Set(BUILTIN_SPECS.map((x) => x.id));
  // 只补齐原本缺号的目录颜色，目录自带的色号始终优先。
  const previous = new Map(u.usedSpecs.map((s) => [s.id, s]));
  const savedCodes = new Map(
    u.usedSpecs.filter((s) => typeof s.colorCode === 'string').map((s) => [s.id, s.colorCode]),
  );
  const needed = new Set([...u.spools.map((sp) => sp.specId), ...Object.keys(u.barcodes)]);
  const customBrandIds = new Set(u.customBrands.map((b) => b.id));
  // 遇到旧备份或冲突数据，优先保住用户的关联记录。
  const removed = new Set(list(u.settings?.removedBuiltinBrandIds));
  for (const b of u.customBrands) removed.delete(b.id);
  for (const s of [...u.customSpecs, ...u.usedSpecs]) removed.delete(s.brandId);
  for (const m of u.labelMemory) needed.add(m.specId);
  for (const row of u.scanLogs) if (row.specId) needed.add(row.specId);
  for (const s of u.usedSpecs) if (s.colorCode && !builtinIds.has(s.id)) needed.add(s.id);
  for (const job of u.printDeductions) for (const item of job.items ?? []) needed.add(item.specId);
  for (const s of BUILTIN_SPECS) if (needed.has(s.id)) removed.delete(s.brandId);
  const withdrawn = BUILTIN_BRANDS.filter((b) => removed.has(b.id));
  const preferences = { ...u.settings };
  if (withdrawn.length) preferences.removedBuiltinBrandIds = withdrawn.map((b) => b.id);
  else delete preferences.removedBuiltinBrandIds;
  return separateSampleFeeds({
    schemaVersion: 1,
    ...(withdrawn.length ? { removedBuiltinBrands: structuredClone(withdrawn) } : {}),
    brands: [
      ...BUILTIN_BRANDS.filter((b) => !customBrandIds.has(b.id) && !removed.has(b.id)).map((b) =>
        withTare(b, u.settings?.builtinBrandTares?.[b.id]),
      ),
      ...u.customBrands,
    ],
    specs: [
      ...u.customSpecs.map((x) => ({ ...x, barcodes: list(x.barcodes) })),
      ...BUILTIN_SPECS.filter((x) => !removed.has(x.brandId)).map((x) => {
        const old = previous.get(x.id);
        // 同名条目跨目录可能改变净重、线径或材质。对旧库存沿用当时的第三方规格。
        const keep =
          old &&
          needed.has(x.id) &&
          x.brandId !== 'bambu-lab' &&
          old.brandId === x.brandId &&
          (old.extra?.source !== x.extra?.source ||
            old.extra?.variantId !== x.extra?.variantId ||
            old.netWeightG !== x.netWeightG ||
            old.material !== x.material ||
            (old.diameterMm ?? 1.75) !== (x.diameterMm ?? 1.75));
        const item = structuredClone(keep ? old : x);
        if (!item.colorCode && savedCodes.has(x.id)) item.colorCode = savedCodes.get(x.id);
        item.barcodes = codes(x.id);
        return item;
      }),
      // 目录里已经下架、但库存还在用的颜色
      ...u.usedSpecs
        .filter((x) => !builtinIds.has(x.id) && needed.has(x.id))
        .map((x) => ({ ...x, barcodes: codes(x.id) })),
    ],
    spools: u.spools.map((s) => {
      if (s.status === 'in_ams' && s.externalFeed) {
        return { ...s, amsSlot: undefined, location: externalLabel(s.externalFeed.printerNo) };
      }
      const slot = spoolSlot(s);
      return slot ? { ...s, amsSlot: slot, location: slotName(slot) } : s;
    }),
    processedJobs: recentJobs([
      ...(u.processedJobs ?? []),
      ...u.printDeductions.map((r) => ({ printerNo: r.printerNo ?? 1, jobKey: r.jobKey })),
    ]),
    reviews: u.reviews,
    scanReceipts: u.scanReceipts?.slice(0, 2000),
    scanLogs: u.scanLogs.slice(0, 100),
    printDeductions: recentDeductions(u.printDeductions),
    labelMemory: u.labelMemory,
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      ...preferences,
      ...(preferences.defaultScanLocation && isFeed(preferences.defaultScanLocation)
        ? { defaultScanLocation: '未分配' }
        : {}),
      locations: [
        ...new Set(
          (u.settings?.locations?.length ? u.settings.locations : DEFAULT_SETTINGS.locations).map((loc) => {
            const slot = parseSlot(loc);
            return slot ? slotName(slot) : loc;
          }),
        ),
      ],
      backgroundSync: {
        enabled: u.settings?.backgroundSync?.enabled ?? false,
        launchAtLogin: u.settings?.backgroundSync?.launchAtLogin ?? false,
      },
    },
  });
}

const coded = new Set(BUILTIN_SPECS.filter((x) => x.colorCode).map((x) => x.id));
export function toUserData(state: DatabaseSchema): UserData {
  const used = new Set(state.spools.map((sp) => sp.specId));
  const builtin = state.specs.filter((x) => x.isBuiltin);
  for (const entry of state.labelMemory ?? []) used.add(entry.specId);
  for (const job of state.printDeductions ?? []) for (const item of job.items) used.add(item.specId);
  for (const log of state.scanLogs) if (log.specId) used.add(log.specId);
  return {
    schemaVersion: 2,
    settings: state.settings,
    spools: state.spools,
    customBrands: state.brands.filter((b) => !b.isBuiltin),
    customSpecs: state.specs.filter((x) => !x.isBuiltin),
    barcodes: Object.fromEntries(builtin.filter((x) => x.barcodes.length > 0).map((x) => [x.id, x.barcodes])),
    usedSpecs: builtin
      .filter((x) => used.has(x.id) || x.barcodes.length > 0 || (x.colorCode && !coded.has(x.id)))
      .map((x) => ({ ...x, barcodes: [] })),
    printDeductions: state.printDeductions ?? [],
    labelMemory: state.labelMemory ?? [],
    scanLogs: state.scanLogs,
    processedJobs: state.processedJobs,
    reviews: state.reviews,
    scanReceipts: state.scanReceipts,
  };
}

export function readLocalInventory(raw: unknown) {
  const local = validateLocalFields(raw);
  const parsed = validateBackup(raw);
  // 组装前移除未定义字段，避免被旧数据中的同名字段覆盖或带入导出文件。
  const state = assemble({
    ...parsed,
    ...local,
    settings: { ...parsed.settings, ...local.settings },
  });
  validateReferences(state, parsed.schemaVersion === 2 ? parsed.barcodes : {});
  return state;
}

export function serialize(state: DatabaseSchema) {
  // 保存在磁盘前对同一份数据做恢复校验，避免本机能写、换机却无法读取。
  const data = toUserData(state);
  validateLocalFields(data);
  validateBackup(data);
  validateReferences(state, data.barcodes);
  const serialized = JSON.stringify(data, null, 2);
  if (Buffer.byteLength(serialized) > MAX_IMPORT_BYTES - 1024)
    throw new Error('库存已接近备份大小上限，本次未保存，请先导出备份');
  return serialized;
}
