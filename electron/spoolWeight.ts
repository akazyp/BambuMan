import type { SpoolItem, WeightRecord } from '../src/shared/types';

export function checkWeight(remaining: number, initial: number) {
  if (remaining > initial) throw new Error('余量不能超过初始净重，请先核对这两个数值');
}

export function manualWeight(
  roll: Pick<SpoolItem, 'weightRecord'>,
  grams: number,
  at: string,
  weighed = false,
): WeightRecord {
  return {
    ...roll.weightRecord,
    source: weighed ? 'weighed' : 'manual',
    at,
    manual: { grams, at },
  };
}

export function amsEstimate(percent: number, capacity: number, at: string) {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return undefined;
  return { grams: Math.round((percent / 100) * capacity), percent, at };
}

/** 重放旧读数不会替换手工校正。新的较低读数仍能跟踪已确认 RFID 的实际消耗。 */
export function readAmsWeight(roll: SpoolItem, percent: number, at: string) {
  const current = roll.weightRecord;
  const next = amsEstimate(percent, roll.initialWeightG, at);
  if (!next || current?.ams?.percent === percent) return;
  if (current && ['manual', 'weighed'].includes(current.source) && next.grams >= roll.remainingG) {
    return { remainingG: roll.remainingG, weightRecord: { ...current, ams: next } };
  }
  const weightRecord: WeightRecord = { ...current, source: 'ams', at, ams: next };
  return { remainingG: next.grams, weightRecord };
}
