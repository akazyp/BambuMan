import { makeId } from './inventoryId';
import { fixedLocation } from '../src/shared/locationNames';
import { printerProfiles } from '../src/shared/printers';
import type { DatabaseSchema, SpoolItem } from '../src/shared/types';

export function demoFeedsAllowed({ spools, settings }: DatabaseSchema) {
  return (
    !printerProfiles(settings).length && !settings.reservedPrinters?.length && spools.every((s) => s.sample)
  );
}

/** 示例只在空白环境演示上机。配对、导入、首卷入库或撤销均不能让样例占用实机槽位。 */
export function separateSampleFeeds(state: DatabaseSchema) {
  if (!state.spools.some((s) => s.sample && s.status === 'in_ams') || demoFeedsAllowed(state)) return state;
  const spools = state.spools.map((s): SpoolItem =>
    s.sample && s.status === 'in_ams'
      ? {
          ...s,
          status: 'opened',
          location: '未分配',
          amsSlot: undefined,
          externalFeed: undefined,
          returnLocation: undefined,
          trayUuid: undefined,
          updatedAt: new Date(Math.max(Date.now(), (Date.parse(s.updatedAt) || 0) + 1)).toISOString(),
        }
      : s,
  );
  return { ...state, spools };
}
export function sampleRolls(state: DatabaseSchema, now: string): SpoolItem[] {
  const samples: Array<{
    specId: string;
    status: SpoolItem['status'];
    format: SpoolItem['format'];
    remainingG: number;
    location: string;
    notes?: string;
  }> = [
    {
      specId: 'bambu-10100',
      status: 'in_ams',
      format: 'spool',
      remainingG: 720,
      location: 'AMS 槽位 1',
      notes: '常用主力白',
    },
    {
      specId: 'bambu-10100',
      status: 'unopened',
      format: 'refill',
      remainingG: 1000,
      location: '1号防潮箱',
    },
    { specId: 'bambu-11101', status: 'in_ams', format: 'spool', remainingG: 480, location: 'AMS 槽位 2' },
    { specId: 'bambu-11101', status: 'unopened', format: 'spool', remainingG: 1000, location: '1号防潮箱' },
    { specId: 'bambu-10501', status: 'in_ams', format: 'spool', remainingG: 860, location: 'AMS 槽位 3' },
    {
      specId: 'bambu-11201',
      status: 'opened',
      format: 'spool',
      remainingG: 260,
      location: '2号防潮箱',
      notes: '快见底，记得补货',
    },
    {
      specId: 'bambu-11600',
      status: 'unopened',
      format: 'refill',
      remainingG: 1000,
      location: '2号防潮箱',
    },
    { specId: 'bambu-11400', status: 'opened', format: 'spool', remainingG: 610, location: '2号防潮箱' },
    {
      specId: 'bambu-13901',
      status: 'opened',
      format: 'spool',
      remainingG: 910,
      location: '耗材货架',
      notes: '双色丝绸摆件专用',
    },
    { specId: 'bambu-30105', status: 'in_ams', format: 'spool', remainingG: 540, location: 'AMS 槽位 4' },
    { specId: 'bambu-30106', status: 'unopened', format: 'spool', remainingG: 1000, location: '1号防潮箱' },
    { specId: 'bambu-33102', status: 'opened', format: 'spool', remainingG: 680, location: '2号防潮箱' },
    { specId: 'bambu-33300', status: 'unopened', format: 'spool', remainingG: 1000, location: '耗材货架' },
    { specId: 'bambu-11802', status: 'opened', format: 'spool', remainingG: 790, location: '2号防潮箱' },
  ];

  const rolls: SpoolItem[] = [];
  for (const sample of samples) {
    const spec = state.specs.find((s) => s.id === sample.specId);
    if (!spec) continue;
    rolls.unshift({
      id: makeId('spool'),
      specId: spec.id,
      status: sample.status,
      format: sample.format,
      remainingG: sample.remainingG,
      initialWeightG: spec.netWeightG,
      location:
        state.settings.locations.includes(sample.location) || fixedLocation(sample.location)
          ? sample.location
          : '未分配',
      purchasedAt: now.slice(0, 10),
      openedAt: sample.status !== 'unopened' ? now.slice(0, 10) : undefined,
      notes: sample.notes,
      sample: true,
      createdAt: now,
      updatedAt: now,
    });
  }
  return rolls;
}
