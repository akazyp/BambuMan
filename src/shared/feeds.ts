import { AMS_SLOT, keepManualRoll, parseSlot, printerModel, printerProfiles, slotLabel } from './printers';
import type {
  FilamentSpec,
  AmsTrayInfo,
  AppSettings,
  DatabaseSchema,
  PrinterLiveStatus,
  SpoolItem,
} from './types';

export const EXTERNAL_TRAY = 254;
export const externalLabel = (no: number) => '外挂料架 · ' + no + '号机';
export const externalPrinter = (name: string) =>
  Number(/^外挂料架 · ([1-9]\d*)号机$/.exec(name)?.[1]) || undefined;
export const isFeed = (name: string) => AMS_SLOT.test(name) || !!externalPrinter(name);
export const sourceOf = (s: SpoolItem) => s.externalFeed?.sourceLocation || s.location;
export const storageLocations = (names: string[]) =>
  Array.from(new Set([...names.filter((n) => !isFeed(n)), '未分配']));

/** 上机前读当前收纳位置，换槽和下机时沿用该卷的记录。直接供料的箱子优先。 */
export function returnLocationFor(spool: SpoolItem, locations: readonly string[]): string {
  const name =
    spool.status === 'in_ams' ? (spool.externalFeed?.sourceLocation ?? spool.returnLocation) : spool.location;
  return name && !isFeed(name) && locations.includes(name) ? name : '未分配';
}
export const shortFeedName = (name: string) => {
  const slot = parseSlot(name);
  if (slot) return 'AMS ' + (slot.amsId + 1) + '-' + (slot.trayId + 1);
  return externalPrinter(name) ? '外挂料架' : name;
};

/** 料卷与余量来自库存，设备只提供识别状态和材质设置。 */
export function amsHint(tray: AmsTrayInfo, spool?: SpoolItem): string | undefined {
  if (spool && keepManualRoll(spool, tray)) {
    return spool.trayUuid || tray.hasValidUuid || !tray.trayType ? '手动登记 · 待识别' : '手动登记';
  }
  if (tray.unidentified) return '设备待识别';
  if (!spool && tray.trayType) return (tray.hasValidUuid ? '设备识别 ' : '设备设置 ') + tray.trayType;
  return undefined;
}

/** 线径是硬性条件。此处只提供可能随具体盘型和设备而变的 AMS 适用性提示。 */
export function amsWarning(spec?: FilamentSpec): string | undefined {
  if (!spec) return;
  const note = spec.product?.amsStatus?.trim();
  if (note && !['厂商标注可用', '商家标注可用'].includes(note)) {
    return 'AMS 适配情况为「' + note + '」，请核对料盘、耗材和 AMS 型号。';
  }
  if (!spec.amsCompatible) return '这款耗材未标为适配 AMS，建议使用外挂料架。';
}

export function groupStatus(group: FeedGroup) {
  if (group.locked) return '待重新配对';
  if (!group.paired) return '未配对 · 仅登记';
  return group.online ? '已连接' : '离线登记';
}

export interface FeedGroup {
  paired?: boolean;
  locked?: boolean;
  printerNo: number;
  name: string;
  slots: string[];
  online?: boolean;
  active?: string;
  hints?: Record<string, string>;
}

// 空位也要可见。外挂位置由设备生成，不写进用户的收纳位置列表。
export function feedGroups(
  settings: AppSettings,
  spools: SpoolItem[],
  statuses: PrinterLiveStatus[] = [],
): FeedGroup[] {
  const profiles = printerProfiles(settings);
  const names = new Set([...settings.locations, ...spools.map((s) => s.location)]);
  const ids = new Set(profiles.map((p) => p.printerNo));
  for (const name of names) {
    const no = parseSlot(name)?.printerNo ?? externalPrinter(name);
    if (no) ids.add(no);
  }
  return Array.from(ids)
    .sort((a, b) => a - b)
    .map((printerNo) => {
      const p = profiles.find((x) => x.printerNo === printerNo);
      const name = [printerNo + '号机', p && (p.name || p.deviceName || printerModel(p.modelId, p.serial))]
        .filter(Boolean)
        .join(' · ');
      const units = new Set<number>();
      const status = statuses.find(
        (s) => (s.printerNo ?? 1) === printerNo && s.connectionState === 'connected',
      );
      const hints: Record<string, string> = {};
      for (const unit of status?.amsUnits ?? []) {
        units.add(unit.id);
        for (const tray of unit.trays) {
          const roll = spools.find((s) => s.status === 'in_ams' && s.location === tray.slotLabel);
          const hint = amsHint(tray, roll);
          if (hint) hints[tray.slotLabel] = hint;
        }
      }
      const active =
        status?.gcodeState === 'RUNNING'
          ? status.activeTrayGlobalIdx === EXTERNAL_TRAY
            ? externalLabel(printerNo)
            : status.amsUnits.flatMap((u) => u.trays).find((t) => t.isActive)?.slotLabel
          : undefined;
      for (const n of names) {
        const slot = parseSlot(n);
        if (slot?.printerNo === printerNo) units.add(slot.amsId);
      }
      const slots = Array.from(units)
        .sort((a, b) => a - b)
        .flatMap((amsId) => [0, 1, 2, 3].map((trayId) => slotLabel({ printerNo, amsId, trayId })));
      if (p || spools.some((s) => s.externalFeed?.printerNo === printerNo))
        slots.push(externalLabel(printerNo));
      const locked =
        !!settings.reservedPrinters?.some((r) => r.printerNo === printerNo) || (!p && printerNo !== 1);
      return { printerNo, name, slots, paired: !!p, locked, online: !!status, active, hints };
    });
}

export interface FeedRoll {
  id: string;
  title: string;
  location: string;
  sourceLocation?: string;
  returnLocation?: string;
  updatedAt: string;
  remainingG: number;
  color: string;
  diameter: number;
  amsWarning?: string;
}
export interface FeedChoices {
  groups: FeedGroup[];
  shelves: string[];
  rolls: FeedRoll[];
}

/** 手机只需要卷、料架与位置。不要序列化设备配置、访问码、备注或价格。 */
export function feedChoices(db: DatabaseSchema, statuses: PrinterLiveStatus[] = []): FeedChoices {
  const specs = new Map(db.specs.map((s) => [s.id, s]));
  const brands = new Map(db.brands.map((b) => [b.id, b.shortName || b.name]));
  const physical = db.spools.filter((s) => !s.sample);
  const rolls = physical.flatMap((s) => {
    const p = specs.get(s.specId);
    if (!p || s.status === 'empty') return [];
    return [
      {
        id: s.id,
        title: [brands.get(p.brandId), p.series, p.colorName].filter(Boolean).join(' · '),
        location: s.location,
        sourceLocation: s.externalFeed?.sourceLocation,
        updatedAt: s.updatedAt,
        returnLocation: s.status === 'in_ams' ? returnLocationFor(s, db.settings.locations) : undefined,
        amsWarning: amsWarning(p),
        remainingG: s.remainingG,
        color: p.colorHex,
        diameter: p.diameterMm ?? 1.75,
      },
    ];
  });
  const groups = feedGroups(db.settings, physical, statuses);
  return { groups, shelves: storageLocations(db.settings.locations), rolls };
}
