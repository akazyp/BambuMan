import { spoolSlot } from '../src/shared/printers';
import type { AmsUnitInfo, SpoolItem } from '../src/shared/types';

function fingerprint(sp: SpoolItem) {
  return [
    sp.id,
    sp.specId,
    sp.amsSlot?.bindingId,
    sp.externalFeed?.bindingId,
    sp.trayUuid,
    sp.location,
    sp.initialWeightG,
    sp.remainingG,
  ].join('|');
}

export const usableTaskId = (v: unknown) =>
  typeof v === 'number' || typeof v === 'string'
    ? String(v)
        .trim()
        .replace(/^(?:0+|-1)$/, '')
    : '';

export function printKey(task?: string, subtask?: string) {
  const a = usableTaskId(task),
    b = usableTaskId(subtask);
  if (a && b && a !== b) return JSON.stringify([a, b]);
  return a || b;
}

/** 从第一次观测到本次任务开始固定设备和料卷，不在打印结束时反推。 */
export class PrintBindings {
  private readonly initial = new Map<string, string>();
  private readonly rfid = new Map<string, string>();
  private readonly seen = new Map<string, string>();
  private readonly conflicts = new Set<string>();
  reason?: string;

  constructor(spools: SpoolItem[], printerNo: number) {
    for (const sp of spools) {
      if (sp.status === 'in_ams' && (spoolSlot(sp)?.printerNo ?? sp.externalFeed?.printerNo) === printerNo) {
        this.initial.set(sp.location, fingerprint(sp));
        if (sp.trayUuid) this.rfid.set(sp.location, sp.trayUuid);
      }
    }
  }

  observe(units: AmsUnitInfo[]) {
    for (const unit of units)
      for (const tray of unit.trays) {
        const label = tray.slotLabel;
        if (!this.initial.has(label)) continue;
        if (tray.unidentified || !tray.trayType) {
          this.conflicts.add(label);
          continue;
        }
        const signature = [
          tray.trayType,
          tray.traySubBrands,
          tray.trayInfoIdx,
          tray.trayUuid,
          tray.trayColorHex,
        ].join('|');
        const previous = this.seen.get(label);
        if (previous && previous !== signature) this.conflicts.add(label);
        this.seen.set(label, signature);
      }
  }

  agrees(label: string, roll?: SpoolItem) {
    return !!roll && this.initial.get(label) === fingerprint(roll) && !this.conflicts.has(label);
  }

  // RFID 的实时百分比允许变化。仅同一标签可以走设备自己的计量通道。
  sameTag(label: string, uuid: string) {
    return this.rfid.get(label) === uuid && !this.conflicts.has(label);
  }

  has(label: string) {
    return this.initial.has(label);
  }
}
