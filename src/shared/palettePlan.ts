import { diameterOf } from './diameter';
import type { FilamentSpec, SpoolItem, ThreeMfAnalysis, ThreeMfColorReplacement } from './types';

export type MatchScope = 'owned' | 'bambu' | 'all';
export interface PaletteSlotItem {
  id: string;
  /** 仅源模型含有固定索引。添加参考色及删除其他颜色都不改变索引。 */
  index?: number;
  label: string;
  colorHex: string;
  material?: string;
  diameterMm?: number;
  preset?: string;
  usedG?: number;
  targetSpecId?: string;
}

export function paletteInventory(spools: SpoolItem[]) {
  const map = new Map<
    string,
    { count: number; remainingG: number; locations: string[]; largestRollG: number }
  >();
  const demo = spools.every((s) => s.sample);
  for (const s of spools) {
    if (s.sample && !demo) continue;
    if (s.status === 'empty' || s.remainingG <= 0) continue;
    const item = map.get(s.specId) ?? { count: 0, remainingG: 0, locations: [], largestRollG: 0 };
    item.count++;
    item.remainingG += s.remainingG;
    item.largestRollG = Math.max(item.largestRollG, s.remainingG);
    if (s.location && !item.locations.includes(s.location)) item.locations.push(s.location);
    map.set(s.specId, item);
  }
  return map;
}

const materialKey = (s: string) => s.normalize('NFKC').trim().toUpperCase().replace(/\s+/g, ' ');
export function matchesMaterial(slot: PaletteSlotItem, spec: FilamentSpec) {
  if (!slot.material) return true;
  const material = materialKey(slot.material);
  return material === materialKey(spec.material) || material === materialKey(spec.series);
}

export function candidateFor(slot: PaletteSlotItem | undefined, spec: FilamentSpec, material: string) {
  if (slot?.diameterMm && diameterOf(spec) !== slot.diameterMm) return false;
  if (material === 'same') return !slot || matchesMaterial(slot, spec);
  return material === 'all' || spec.material === material;
}

export function aggregateDemand(slots: PaletteSlotItem[], inventory: ReturnType<typeof paletteInventory>) {
  const groups = new Map<string, { labels: string[]; knownG: number; unknown: number }>();
  for (const s of slots) {
    if (!s.targetSpecId) continue;
    const group = groups.get(s.targetSpecId) ?? { labels: [], knownG: 0, unknown: 0 };
    group.labels.push(s.label);
    if (s.usedG === undefined) group.unknown++;
    else group.knownG += s.usedG;
    groups.set(s.targetSpecId, group);
  }
  return Array.from(groups, ([id, g]) => {
    const stock = inventory.get(id);
    const availableG = stock?.remainingG ?? 0;
    const knownG = Math.round(g.knownG * 100) / 100;
    const shortG = Math.max(0, Math.round((knownG - availableG) * 100) / 100);
    return {
      id,
      ...g,
      knownG,
      availableG,
      shortG,
      stock,
      needsSwap: !!stock && !shortG && knownG > stock.largestRollG,
    };
  });
}

export function demandSummary(d: ReturnType<typeof aggregateDemand>[number]) {
  const need =
    d.unknown === d.labels.length
      ? '用量未知'
      : [
          d.unknown ? '已知用量 ' : '预计 ',
          d.knownG,
          ' g',
          d.unknown ? '，另有 ' + d.unknown + ' 项未知' : '',
        ].join('');
  const difference = d.shortG
    ? '，' + (d.unknown ? '至少' : '') + '缺 ' + d.shortG + ' g'
    : d.needsSwap
      ? '，需核对换卷'
      : !d.stock
        ? '，无现货'
        : '';
  return need + '，可用 ' + d.availableG + ' g' + difference;
}

export function colorChanges(
  source: ThreeMfAnalysis,
  slots: PaletteSlotItem[],
  specs: Map<string, FilamentSpec>,
) {
  const changes: ThreeMfColorReplacement[] = [];
  const seen = new Set<number>();
  for (const s of slots) {
    if (s.index === undefined || !s.targetSpecId) continue;
    const target = specs.get(s.targetSpecId);
    if (!target) continue;
    const original = source.slots.find((slot) => slot.id === s.id && slot.index === s.index);
    if (!original || seen.has(original.index)) throw new Error('模型槽位重复或已变化，请重新打开模型');
    if (original.diameterMm && diameterOf(target) !== original.diameterMm)
      throw new Error('线径与原模型不一致，请重新选择耗材');
    seen.add(original.index);
    changes.push({
      slotId: original.id,
      slotIndex: original.index,
      originalHex: original.colorHex,
      newHex: target.colorHex,
    });
  }
  return changes;
}
