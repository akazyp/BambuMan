export const MATERIAL_TYPES = [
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
] as const;
export type MaterialType = (typeof MATERIAL_TYPES)[number];

export const FILAMENT_FINISHES = [
  'glossy',
  'matte',
  'silk',
  'metallic',
  'sparkle',
  'translucent',
  'glow',
  'cf',
  'gf',
  'wood',
  'marble',
] as const;
export type FilamentFinish = (typeof FILAMENT_FINISHES)[number];

export type ColorFamily = '白/灰/黑' | '红/粉' | '橙/黄' | '绿/青' | '蓝/紫' | '棕/金';

export type SpoolStatus = 'unopened' | 'opened' | 'in_ams' | 'empty';
export type SpoolFormat = 'spool' | 'refill';
export type ScanMode = 'add' | 'lookup';

export interface Brand {
  id: string;
  name: string;
  shortName: string;
  defaultSpoolTareG: number;
  /** 仅在运行时标记被本机空盘重覆盖的内置值。 */
  catalogTareG?: number;
  isBuiltin: boolean;
  website?: string;
}

/** 厂商目录中的标识与用户自定义色号、手工绑定的条码分开保存。 */
export interface CatalogProduct {
  sku?: string;
  modelCode?: string;
  barcode?: string;
  amsStatus: string;
  listedFormat?: SpoolFormat;
}

export interface FilamentSpec {
  product?: CatalogProduct;
  diameterMm?: number;
  id: string;
  brandId: string;
  material: MaterialType;
  series: string;
  colorName: string;
  colorNameEn?: string;
  colorCode?: string;
  colorHex: string;
  secondaryHex?: string;
  finish?: FilamentFinish;
  barcodes: string[];
  netWeightG: number;
  spoolTareG?: number;
  tempNozzle?: string;
  tempBed?: string;
  amsCompatible: boolean;
  isBuiltin: boolean;
  extra?: Record<string, string | number | boolean>;
}

export interface SpoolMove {
  spoolId: string;
  updatedAt: string;
  location: string;
  /** 只有用户确认了当前占用的卷和去向才允许换料。 */
  replaceId?: string;
  /** 本次已核对型号、材料与盘型，不保存为后续默认选择。 */
  confirmAmsRisk?: boolean;
  returnTo?: string;
  sourceLocation?: string;
}

export interface WeightRecord {
  source: 'initial' | 'manual' | 'weighed' | 'ams' | 'slice';
  at: string;
  manual?: { grams: number; at: string };
  ams?: { grams: number; percent: number; at: string };
}

export interface SpoolItem {
  /** 最近一次余量变更及独立保留的人工、设备依据。旧数据不推测来源。 */
  weightRecord?: WeightRecord;
  /** 在机时记住这卷下机要放回的收纳位置。下机后以实际 location 为准。 */
  returnLocation?: string;
  /** in_ams 为兼容旧库存保留的在机状态。外挂与 AMS 槽位互斥，供料活动由设备实时上报。 */
  externalFeed?: { printerNo: number; bindingId: string; sourceLocation?: string };
  amsSlot?: {
    printerNo: number;
    amsId: number;
    trayId: number;
    bindingId?: string;
    /** 用户刚指定的卷。换下的标签仍在上报时，不把旧卷或旧余量写回。 */
    manual?: { previousUuid?: string; waitingForLoad?: boolean };
  };
  id: string;
  specId: string;
  status: SpoolStatus;
  format: SpoolFormat;
  remainingG: number;
  initialWeightG: number;
  location: string;
  trayUuid?: string;
  price?: number;
  purchasedAt: string;
  openedAt?: string;
  notes?: string;
  /** 新手示例，可一键清掉 */
  sample?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PrinterIdentity {
  serial: string;
  deviceName?: string;
  modelId?: string;
}

export interface PrinterConfig {
  /** 旧库存、槽位与扣料记录的本地编号，首次绑定后跟随同一序列号。 */
  printerNo?: number;
  /** 用户填写的本机别名。 */
  name?: string;
  deviceName?: string;
  modelId?: string;
  ip: string;
  serial: string;
  accessCode: string;
  /** 仅主进程和本机库存保存。导出、渲染进程和手机均不可读取。 */
  protectedAccessCode?: string;
  /** 设置表单只知道是否保留了访问码。 */
  hasAccessCode?: boolean;
  autoConnect: boolean;
  autoSyncToInventory: boolean;
  autoCreateMissing: boolean;
  autoDeductThirdPartyOnFinish?: boolean;
}

export interface BackgroundSyncConfig {
  enabled: boolean;
  launchAtLogin: boolean;
}

export interface SyncDaemonLogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error';
  msg: string;
}

export interface BackgroundSyncStatus {
  enabled: boolean;
  launchAtLogin: boolean;
  plistInstalled: boolean;
  running: boolean;
  pid?: number;
  pausedByDesktop: boolean;
  connectionState?: PrinterLiveStatus['connectionState'];
  lastSyncAt?: string;
  lastDeductionAt?: string;
  lastError?: string;
  recentLogs: SyncDaemonLogEntry[];
}

export interface PrintDeductionItem {
  slotLabel: string;
  spoolId: string;
  specId: string;
  usedG: number;
  beforeG: number;
  afterG: number;
}

export type WeighedSpool = SpoolRef & { remainingG: number };
export interface InventoryReview {
  adjustments?: Array<{ spoolId: string; specId: string; location: string; beforeG: number; afterG: number }>;
  id: string;
  kind: 'print' | 'rfid';
  printerNo: number;
  reason: string;
  observedAt: string;
  resolvedAt?: string;
  jobKey?: string;
  subtaskName?: string;
  slotLabel?: string;
  sourceFile?: string;
  plate?: number;
  trayUuid?: string;
  spoolId?: string;
  beforeG?: number;
  afterG?: number;
}

export interface PrintDeductionRecord {
  sourceFile?: string;
  plate?: number;
  printerNo?: number;
  id: string;
  jobKey: string;
  subtaskName: string;
  deductedAt: string;
  items: PrintDeductionItem[];
}

export interface AmsTrayInfo {
  amsId: number;
  trayId: number;
  slotLabel: string;
  isExternal?: boolean;
  /** 完整状态只有槽号和状态，设备暂未给出料卷信息。 */
  unidentified?: boolean;
  trayType: string;
  traySubBrands: string;
  trayColorHex: string;
  /** 颜色缺失时灰色只用于绘制，不能当作实物色值匹配。 */
  colorReported?: boolean;
  secondaryHex?: string;
  trayUuid: string;
  hasValidUuid: boolean;
  trayInfoIdx: string;
  remainPct: number;
  reportedAt?: string;
  weightG: number;
  matchedSpecId?: string;
  matchedSpoolId?: string;
  isActive?: boolean;
}

export interface AmsUnitInfo {
  id: number;
  humidityLevel: number;
  humidityRaw?: number;
  tempC?: number;
  trays: AmsTrayInfo[];
}

export interface PrinterLiveStatus {
  deductionNotice?: string;
  printerNo?: number;
  connectionState: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string;
  gcodeState?: string;
  progressPct?: number;
  subtaskName?: string;
  activeTrayGlobalIdx?: number;
  amsUnits: AmsUnitInfo[];
  externalTray?: AmsTrayInfo;
  messageCount?: number;
  lastMessageAt?: string;
  lastSyncAt?: string;
}

export interface AmsSyncSummary {
  updatedCount: number;
  createdCount: number;
  unloadedCount: number;
  skippedCount: number;
}

export interface ScanReceipt {
  operationId: string;
  requestHash: string;
  scanId: string;
  specId: string;
  spoolIds: string[];
  format: SpoolFormat;
  netWeightG: number;
  matchReason?: OcrResultPayload['matchReason'];
}

export interface ScanLogEntry {
  id: string;
  barcode: string;
  specId?: string;
  action: 'added' | 'lookup' | 'unbound' | 'bound';
  timestamp: string;
  source: 'mobile' | 'desktop';
}

export interface AppSettings {
  /** 恢复后尚未重新配对的设备。只保留序列号与库内编号。 */
  reservedPrinters?: Array<{ serial: string; printerNo: number }>;
  builtinBrandTares?: Record<string, number>;
  /** 从个人目录删除的内置品牌。随用户备份保存。 */
  removedBuiltinBrandIds?: string[];
  locations: string[];
  lowStockThresholdG: number;
  defaultScanFormat: SpoolFormat;
  defaultScanLocation: string;
  scanMode: ScanMode;
  /** 确认过的第三方标签再次扫到时直接入库，默认开 */
  autoAddKnownLabels?: boolean;
  preferredInterface?: string;
  printer?: PrinterConfig;
  additionalPrinters?: PrinterConfig[];
  lastPrinterNo?: number;
  backgroundSync?: BackgroundSyncConfig;
}

/**
 * 磁盘上的用户数据（user-data.json）。软件自带的品牌目录不在里面，随应用更新；
 * 这里只有用户自己的东西，更新或重装应用都不会动它。
 */
export interface ProcessedJob {
  printerNo: number;
  jobKey: string;
}

export interface UserData {
  processedJobs?: ProcessedJob[];
  reviews?: InventoryReview[];
  scanReceipts?: ScanReceipt[];
  schemaVersion: 2;
  customBrands: Brand[];
  customSpecs: FilamentSpec[];
  /** 用户给目录里的颜色绑定的包装条码：specId -> 条码 */
  barcodes: Record<string, string[]>;
  /** 库存用到的目录颜色留一份副本；以后目录里下架了，已有的料也不会变成“未知” */
  usedSpecs: FilamentSpec[];
  spools: SpoolItem[];
  scanLogs: ScanLogEntry[];
  printDeductions: PrintDeductionRecord[];
  labelMemory: LabelMemory[];
  settings: AppSettings;
}

export interface AppInfo {
  version: string;
  /** 仅在系统提供“本地网络”设置时返回本次运行的应用名称，不能据此判断授权状态。 */
  localNetworkApp?: string;
  dataDir: string;
  catalogBrands: number;
  catalogColors: number;
  /** 启动时的数据提示，如从备份恢复 */
  notice?: string;
}

/** 运行时的完整视图 = 软件自带目录 + 用户数据 */
export interface SpoolRef {
  id: string;
  updatedAt: string;
}

export interface DatabaseSchema {
  processedJobs?: ProcessedJob[];
  reviews?: InventoryReview[];
  /** 一次操作的撤销凭条，只通过本次 IPC 结果返回。 */
  undoId?: string;
  scanReceipts?: ScanReceipt[];
  schemaVersion: 1;
  /** 供品牌管理页按需恢复。 */
  removedBuiltinBrands?: Brand[];
  brands: Brand[];
  specs: FilamentSpec[];
  spools: SpoolItem[];
  scanLogs: ScanLogEntry[];
  printDeductions?: PrintDeductionRecord[];
  labelMemory?: LabelMemory[];
  settings: AppSettings;
}

export interface NetworkInterfaceOption {
  name: string;
  address: string;
}

export interface CompanionStatus {
  running: boolean;
  protocol: 'https' | 'http';
  port: number;
  ip: string;
  availableIps: NetworkInterfaceOption[];
  token: string;
  url: string;
  qrDataUrl: string;
  connectedClients: number;
  scanMode: ScanMode;
  tlsEnabled: boolean;
  tlsError?: string;
  certificateFingerprint?: string;
}

export interface OcrLine {
  text: string;
  confidence: number;
  /** 在图中的位置，0-1，左上角为原点 */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

/** 从标签上读到的原始写法（未经纠正），用来认出“还是那种标签” */
export interface LabelRaw {
  diameterMm?: number;
  brand: string;
  series: string;
  color: string;
  /** 标签上识别到的原始净重（克），未印净重时留空 */
  printedWeightG?: number;
  /** 标签上识别到的原始包装类型，未印包装类型时留空 */
  printedFormat?: SpoolFormat;
  /** 标签上识别到的颜色编号（如 040），非颜色名或批次号 */
  colorCode?: string;
  /** 标签版式与结构特征（不含坐标、颜色名、批次或序列号），用于局部标签复用 */
  layout?: string[];
  /** 标签上识别到的原始打印温度范围 */
  tempNozzle?: string;
  /** 标签上识别到的原始热床温度范围 */
  tempBed?: string;
}

/** 用户确认过的标签：下次读到同样的写法就知道是哪款料 */
export interface LabelMemory {
  id: string;
  raw: LabelRaw;
  words: string[];
  specId: string;
  format: SpoolFormat;
  netWeightG: number;
  uses: number;
  at: string;
}

export interface OcrThirdPartyDraft {
  diameterMm?: number;
  brandId?: string;
  detectedBrandName?: string;
  material: MaterialType;
  series: string;
  colorName: string;
  colorNameEn?: string;
  colorHex: string;
  finish: FilamentFinish;
  netWeightG: number;
  tempNozzle?: string;
  tempBed?: string;
  amsCompatible: boolean;
}

export interface LabelDraft extends OcrThirdPartyDraft {
  colorCode?: string;
  /** 已经对应到目录或自定义里的某款颜色 */
  specId?: string;
  format?: SpoolFormat;
  /** 没认出来、需要用户补的部分 */
  missing: Array<'brand' | 'series' | 'color'>;
  /** 用上了之前确认过的内容 */
  learned?: boolean;
}

export interface LabelConfirmInput {
  diameterMm?: number;
  colorCode?: string;
  scanId: string;
  specId?: string;
  brandId?: string;
  brandName?: string;
  material: MaterialType;
  series: string;
  colorName: string;
  colorNameEn?: string;
  colorHex: string;
  secondaryHex?: string;
  finish?: FilamentFinish;
  netWeightG: number;
  spoolTareG?: number;
  tempNozzle?: string;
  tempBed?: string;
  amsCompatible?: boolean;
  extra?: FilamentSpec['extra'];
  format: SpoolFormat;
  count: number;
  /** “改一下”时，先撤掉刚才自动入库的那几卷 */
  replaceSpoolIds?: string[];
}

export interface MobileCatalogColor {
  colorRef?: boolean;
  amsCompatible?: boolean;
  product?: CatalogProduct;
  tempNozzle?: string;
  tempBed?: string;
  diameterMm?: number;
  colorCode?: string;
  /** 旧版只有确认记录、没有保存在规格里的色号，选中后仍可核对。 */
  labelCode?: string;
  barcodes?: string[];
  stock?: number;
  id: string;
  colorName: string;
  colorHex: string;
  colorNameEn?: string;
  secondaryHex?: string;
  finish?: FilamentFinish;
  netWeightG?: number;
}

export interface MobileCatalogSeries {
  name: string;
  material: MaterialType;
  colors: MobileCatalogColor[];
}

export interface MobileCatalogBrand {
  id: string;
  name: string;
  shortName: string;
  series: MobileCatalogSeries[];
}

export interface MobileCatalogPayload {
  brands: MobileCatalogBrand[];
}

export interface OcrResultPayload {
  replayed?: boolean;
  status:
    | 'added'
    | 'lookup'
    | 'third_party_draft'
    | 'reading'
    | 'not_found'
    | 'no_text'
    | 'cooldown_same'
    | 'no_match';
  scanId?: string;
  spoolIds?: string[];
  spec?: FilamentSpec;
  brandName?: string;
  format?: SpoolFormat;
  matchReason?: 'code' | 'series_color' | 'memory' | 'confirmed';
  totalCount?: number;
  unopenedCount?: number;
  openedCount?: number;
  totalRemainingG?: number;
  locations?: string[];
  draft?: LabelDraft;
  rawText?: string;
  lines?: string[];
  message?: string;
}

export type DesktopEvent =
  | { type: 'clients_changed'; count: number }
  | { type: 'scan_added'; code: string; spec: FilamentSpec; spool: SpoolItem; state: DatabaseSchema }
  | { type: 'scan_lookup'; code: string; spec: FilamentSpec; state: DatabaseSchema }
  | { type: 'scan_unbound'; code: string; state: DatabaseSchema }
  | {
      type: 'ocr_added';
      spec: FilamentSpec;
      spool: SpoolItem;
      format: SpoolFormat;
      rawText: string;
      count?: number;
      state: DatabaseSchema;
    }
  | { type: 'ocr_lookup'; spec: FilamentSpec; rawText: string; state: DatabaseSchema }
  | {
      type: 'ocr_third_party';
      scanId: string;
      draft: LabelDraft;
      rawText: string;
      lines: string[];
      state: DatabaseSchema;
    }
  | { type: 'printer_status'; status: PrinterLiveStatus }
  | { type: 'ams_synced'; printerNo?: number; summary: AmsSyncSummary; state: DatabaseSchema }
  | { type: 'print_deducted'; record: PrintDeductionRecord; state: DatabaseSchema }
  | { type: 'mode_changed'; mode: ScanMode; state: DatabaseSchema }
  | { type: 'state_changed'; state: DatabaseSchema }
  | { type: 'open_settings' };

export interface AddSpoolInput {
  specId: string;
  status?: SpoolStatus;
  format?: SpoolFormat;
  remainingG?: number;
  initialWeightG?: number;
  location?: string;
  price?: number;
  purchasedAt?: string;
  notes?: string;
}

export interface QuickAddOptions {
  format?: SpoolFormat;
  location?: string;
  count?: number;
  status?: SpoolStatus;
  price?: number;
  notes?: string;
}

export interface AddBrandInput {
  id?: string;
  name: string;
  shortName: string;
  defaultSpoolTareG: number;
  website?: string;
}

export interface AddSpecInput {
  diameterMm?: number;
  brandId: string;
  material: MaterialType;
  series: string;
  colorName: string;
  colorNameEn?: string;
  colorCode?: string;
  colorHex: string;
  secondaryHex?: string;
  finish?: FilamentFinish;
  barcodes?: string[];
  netWeightG?: number;
  spoolTareG?: number;
  tempNozzle?: string;
  tempBed?: string;
  amsCompatible?: boolean;
  extra?: Record<string, string | number | boolean>;
}

export interface ImportResult {
  snapshot?: string;
  ok: boolean;
  cancelled?: boolean;
  addedSpecs?: number;
  addedBrands?: number;
  error?: string;
  state?: DatabaseSchema;
}

export interface ExportResult {
  ok: boolean;
  cancelled?: boolean;
  filePath?: string;
  error?: string;
}

export interface ThreeMfColorSlot {
  diameterMm?: number;
  preset?: string;
  id: string;
  index: number;
  label: string;
  colorHex: string;
  material?: string;
  usedG?: number;
  source: 'project_settings' | 'basematerials' | 'colorgroup';
  rawColors?: string[];
}

export interface ThreeMfMeshBucket {
  slotIndex: number;
  /** Flat XYZ triangle vertex coordinates (length = triangleCount * 9) */
  positions: Float32Array;
}

export interface ThreeMfPreviewData {
  buckets: ThreeMfMeshBucket[];
  triangleCount: number;
  wasDecimated?: boolean;
  boundingBox: {
    min: [number, number, number];
    max: [number, number, number];
  };
}

export interface ThreeMfAnalysis {
  /** 当前窗口打开的项目凭条。实际文件路径仅在主进程保存。 */
  sourceId: string;
  fileName: string;
  formatKind: 'bambu_project' | 'standard_3mf';
  slots: ThreeMfColorSlot[];
  totalColorsFound: number;
  wasQuantized?: boolean;
  preview?: ThreeMfPreviewData;
}

export interface ThreeMfColorReplacement {
  slotId: string;
  slotIndex?: number;
  originalHex: string;
  rawColors?: string[];
  newHex: string;
}

export interface BambuManAPI {
  getState: () => Promise<DatabaseSchema>;
  addSpool: (input: AddSpoolInput) => Promise<DatabaseSchema>;
  quickAddBySpecId: (
    specId: string,
    options?: QuickAddOptions,
  ) => Promise<{ state: DatabaseSchema; spools: SpoolItem[] }>;
  undoSpoolChange: (undoId: string) => Promise<DatabaseSchema>;
  resolveReview: (id: string, weights: WeighedSpool[]) => Promise<DatabaseSchema>;
  moveToStorage: (items: SpoolRef[], location: string) => Promise<DatabaseSchema>;
  updateSpool: (id: string, patch: Partial<SpoolItem>, expected?: string) => Promise<DatabaseSchema>;
  deleteSpool: (id: string, expected?: string) => Promise<DatabaseSchema>;
  addBrand: (input: AddBrandInput) => Promise<{ state: DatabaseSchema; brand: Brand }>;
  renameLocation: (from: string, to: string) => Promise<DatabaseSchema>;
  restoreBuiltinBrand: (id: string) => Promise<DatabaseSchema>;
  updateBrand: (id: string, input: AddBrandInput) => Promise<{ state: DatabaseSchema; brand: Brand }>;
  deleteBrand: (id: string) => Promise<{ ok: boolean; error?: string; state: DatabaseSchema }>;
  addSpec: (
    input: AddSpecInput,
    includeSpool?: boolean,
  ) => Promise<{ state: DatabaseSchema; spec: FilamentSpec }>;
  updateSpec: (id: string, patch: Partial<FilamentSpec>) => Promise<DatabaseSchema>;
  reassignSpoolsSpec: (
    spoolIds: string[],
    toSpecId: string,
    expected?: SpoolRef[],
  ) => Promise<DatabaseSchema>;
  deleteSpec: (id: string) => Promise<{ ok: boolean; error?: string; state: DatabaseSchema }>;
  bindBarcode: (
    barcode: string,
    specId: string,
    alsoAddSpool?: QuickAddOptions,
  ) => Promise<{ state: DatabaseSchema; spec: FilamentSpec }>;
  unbindBarcode: (barcode: string, specId: string) => Promise<DatabaseSchema>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<DatabaseSchema>;
  seedSampleData: () => Promise<DatabaseSchema>;
  clearSampleData: () => Promise<DatabaseSchema>;
  confirmLabel: (input: LabelConfirmInput) => Promise<OcrResultPayload & { state: DatabaseSchema }>;
  clearLabelMemory: () => Promise<DatabaseSchema>;
  getAppInfo: () => Promise<AppInfo>;
  openDataDir: () => Promise<void>;
  openNotices: () => Promise<void>;
  openSource: () => Promise<void>;
  openLocalNetworkSettings: () => Promise<void>;
  stopCompanion: () => Promise<CompanionStatus>;
  startCompanion: () => Promise<CompanionStatus>;
  getCompanionStatus: () => Promise<CompanionStatus>;
  switchCompanionIp: (ip: string) => Promise<CompanionStatus>;
  setCompanionMode: (mode: ScanMode) => Promise<CompanionStatus>;
  recognizeLabelFile: () => Promise<{
    ok: boolean;
    cancelled?: boolean;
    result?: OcrResultPayload;
    error?: string;
  }>;
  identifyPrinter: (ip: string) => Promise<PrinterIdentity | null>;
  getPrinterStatuses: () => Promise<PrinterLiveStatus[]>;
  getPrinterStatus: () => Promise<PrinterLiveStatus>;
  connectPrinter: (config: PrinterConfig) => Promise<PrinterLiveStatus>;
  disconnectPrinter: (printerNo?: number) => Promise<PrinterLiveStatus>;
  requestPrinterPushAll: (printerNo?: number) => Promise<{ ok: boolean; error?: string }>;
  syncAmsToInventory: (
    printerNo?: number,
  ) => Promise<{ ok: boolean; summary?: AmsSyncSummary; state?: DatabaseSchema; error?: string }>;
  moveSpool: (move: SpoolMove) => Promise<DatabaseSchema>;
  assignSpoolToAmsSlot: (spoolId: string, slotLabel: string) => Promise<DatabaseSchema>;
  getBackgroundSyncStatus: () => Promise<BackgroundSyncStatus>;
  updateBackgroundSync: (patch: Partial<BackgroundSyncConfig>) => Promise<BackgroundSyncStatus>;
  exportInventoryCsv: (items: SpoolRef[]) => Promise<ExportResult>;
  exportJson: () => Promise<ExportResult>;
  importJson: (mode: 'replace' | 'merge_catalog') => Promise<ImportResult>;
  openThreeMfDialog: () => Promise<{
    ok: boolean;
    cancelled?: boolean;
    analysis?: ThreeMfAnalysis;
    error?: string;
  }>;
  parseThreeMfDrop: (
    file: File,
  ) => Promise<{ ok: boolean; cancelled?: boolean; analysis?: ThreeMfAnalysis; error?: string }>;
  exportRemappedThreeMf: (sourceId: string, replacements: ThreeMfColorReplacement[]) => Promise<ExportResult>;
  cancelThreeMf: () => Promise<void>;
  onEvent: (callback: (event: DesktopEvent) => void) => () => void;
}

declare global {
  interface Window {
    bambuApi?: BambuManAPI;
  }
}
