import type { AmsTrayInfo, AppSettings, PrinterConfig, PrinterLiveStatus, SpoolItem } from './types';

/** 仅为支持的局域网地址提供发现与权限建议。主进程仍通过 isIPv4 独立校验输入。 */
export function isPrinterLanAddress(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((v) => !/^(?:0|[1-9]\d{0,2})$/.test(v) || Number(v) > 255))
    return false;
  const [a, b] = parts.map(Number);
  return (
    a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)
  );
}

export const serialKey = (serial: string) => serial.trim().toUpperCase();

// 本机 Bambu Studio 的 Resources/printers/*.json。前缀只用于型号提示，匹配始终使用完整序列号。
const models: Array<[string, string, string]> = [
  ['BL-P001', '00M', 'X1 Carbon'],
  ['BL-P002', '00W', 'X1'],
  ['C13', '03W', 'X1E'],
  ['C11', '01S', 'P1P'],
  ['C12', '01P', 'P1S'],
  ['N7', '22E', 'P2S'],
  ['N11', '331', 'P3C'],
  ['N1', '030', 'A1 mini'],
  ['N2S', '039', 'A1'],
  ['N9', '26A', 'A2L'],
  ['N6', '20P', 'X2D'],
  ['O1D', '094', 'H2D'],
  ['O1E', '239', 'H2D Pro'],
  ['O1S', '093', 'H2S'],
  ['O1C', '31B', 'H2C'],
  ['O1C2', '31B', 'H2C'],
  ['N10', '32X', 'H3C'],
];

export function printerModel(modelId?: string, serial = '') {
  return (
    models.find(([id]) => id === modelId)?.[2] ??
    models.find(([, prefix]) => serialKey(serial).startsWith(prefix))?.[2] ??
    (modelId || '拓竹')
  );
}

export function printerLabel(p: Pick<PrinterConfig, 'name' | 'deviceName' | 'modelId' | 'serial'>) {
  return (
    p.name?.trim() ||
    p.deviceName?.trim() ||
    printerModel(p.modelId, p.serial) + ' · ' + serialKey(p.serial).slice(-4)
  );
}

export type PrinterProfile = PrinterConfig & { printerNo: number };
export const AMS_SLOT = /^AMS(?: (\d+))? 槽位 (\d+)(?: · (\d+)号机)?$/;
export type Slot = NonNullable<SpoolItem['amsSlot']>;

export function printerProfiles(settings: AppSettings): PrinterProfile[] {
  const primary = settings.printer ? [{ ...settings.printer, printerNo: 1 }] : [];
  return [
    ...primary,
    ...(settings.additionalPrinters ?? []).filter(
      (p): p is PrinterProfile => Number.isSafeInteger(p?.printerNo) && (p.printerNo ?? 0) > 1,
    ),
  ];
}

export function slotLabel({ printerNo, amsId, trayId }: Slot): string {
  return (
    'AMS' +
    (amsId ? ' ' + (amsId + 1) : '') +
    ' 槽位 ' +
    (trayId + 1) +
    (printerNo > 1 ? ' · ' + printerNo + '号机' : '')
  );
}

export function parseSlot(name: string): Slot | undefined {
  const m = AMS_SLOT.exec(name);
  if (!m) return;
  return { printerNo: Number(m[3] || 1), amsId: Number(m[1] || 1) - 1, trayId: Number(m[2]) - 1 };
}

export const spoolSlot = (sp: SpoolItem) =>
  sp.status === 'in_ams' && !sp.externalFeed ? (sp.amsSlot ?? parseSlot(sp.location)) : undefined;

export function sameSlot(sp: SpoolItem, target?: Slot): boolean {
  const slot = spoolSlot(sp);
  return (
    !!target &&
    !!slot &&
    slot.printerNo === target.printerNo &&
    slot.amsId === target.amsId &&
    slot.trayId === target.trayId
  );
}

export function liveTray(statuses: PrinterLiveStatus[], slot: Slot) {
  const status = statuses.find(
    (s) => (s.printerNo ?? 1) === slot.printerNo && s.connectionState === 'connected',
  );
  return status?.amsUnits.find((u) => u.id === slot.amsId)?.trays.find((t) => t.trayId === slot.trayId);
}

/** 仅忽略换卷时的旧标签。读到新标签后，仍然按原有规则自动识别。 */
export function keepManualRoll(spool: SpoolItem, tray: AmsTrayInfo): boolean {
  const manual = spool.amsSlot?.manual;
  if (!manual) return false;
  if (tray.hasValidUuid) return !!tray.trayUuid && manual.previousUuid === tray.trayUuid;
  return !!(tray.trayType || tray.unidentified || manual.waitingForLoad);
}
