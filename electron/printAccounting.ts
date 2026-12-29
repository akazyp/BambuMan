import { makeId } from './inventoryId';
import { recentDeductions, recentJobs } from './inventoryCodec';

import { externalPrinter } from '../src/shared/feeds';
import { parseSlot, sameSlot } from '../src/shared/printers';
import { fitsBambu } from '../src/shared/diameter';
import type { DatabaseSchema, PrintDeductionItem, PrintDeductionRecord } from '../src/shared/types';

export function isValidRfidUuid(raw?: string): boolean {
  if (!raw) return false;
  const cleaned = raw.trim();
  if (!cleaned) return false;
  if (/^0+$/.test(cleaned.replace(/-/g, ''))) return false;
  return cleaned.length >= 8;
}

export type PrintUsage = {
  jobKey: string;
  subtaskName: string;
  usageBySlotLabel: Map<string, number>;
  printerNo?: number;
  expectedSpools?: Map<string, string>;
  sourceFile?: string;
  plate?: number;
  externalBindingId?: string;
};
/** No partial writes. Reject the whole estimate if any participating slot changed or is ambiguous. */
export function planDeduction(state: DatabaseSchema, params: PrintUsage, now: string) {
  const items: PrintDeductionItem[] = [];

  for (const [slotLabel, usedG] of params.usageBySlotLabel.entries()) {
    if (!Number.isFinite(usedG) || usedG < 0 || usedG > 1_000_000) return undefined;
    if (usedG <= 0.05) continue;
    const slot = parseSlot(slotLabel);
    const ext = externalPrinter(slotLabel);
    if ((ext ?? slot?.printerNo) !== (params.printerNo ?? 1)) return undefined;
    const spool = ext
      ? state.spools.find((sp) => sp.externalFeed?.printerNo === ext && sp.status === 'in_ams')
      : state.spools.find((sp) => sameSlot(sp, slot));
    if (ext && (!params.externalBindingId || spool?.externalFeed?.bindingId !== params.externalBindingId))
      return undefined;
    if (
      !spool ||
      spool.sample ||
      (params.expectedSpools && params.expectedSpools.get(slotLabel) !== spool.id)
    )
      return undefined;
    if (
      isValidRfidUuid(spool.trayUuid) ||
      !fitsBambu(state.specs.find((s) => s.id === spool.specId)) ||
      items.some((item) => item.spoolId === spool.id)
    )
      return undefined;

    const beforeG = spool.remainingG;
    const deduct = Math.round(usedG);
    const afterG = Math.max(0, beforeG - deduct);
    items.push({
      slotLabel,
      spoolId: spool.id,
      specId: spool.specId,
      usedG: Number(usedG.toFixed(1)),
      beforeG,
      afterG,
    });
  }

  if (items.length === 0) {
    return undefined;
  }

  const record: PrintDeductionRecord = {
    id: makeId('deduct'),
    printerNo: params.printerNo ?? 1,
    jobKey: params.jobKey,
    sourceFile: params.sourceFile,
    plate: params.plate,
    subtaskName: params.subtaskName,
    deductedAt: now,
    items,
  };
  const nextLogs = recentDeductions([record, ...(state.printDeductions ?? [])]);
  const after = new Map(items.map((item) => [item.spoolId, item.afterG]));
  const spools = state.spools.map((s): (typeof state.spools)[number] =>
    after.has(s.id)
      ? {
          ...s,
          remainingG: after.get(s.id)!,
          weightRecord: { ...s.weightRecord, source: 'slice', at: now },
          updatedAt: now,
        }
      : s,
  );
  const processedJobs = recentJobs([
    { printerNo: params.printerNo ?? 1, jobKey: params.jobKey },
    ...(state.processedJobs ?? []),
  ]);
  return { record, next: { ...state, spools, processedJobs, printDeductions: nextLogs } };
}
