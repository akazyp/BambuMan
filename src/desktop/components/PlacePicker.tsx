import { externalPrinter, isFeed, shortFeedName } from '@shared/feeds';
import { AMS_SLOT } from '@shared/printers';
import React, { useMemo } from 'react';
import type { FilamentSpec, SpoolItem } from '@shared/types';
import { hueRank } from '../labels';
import { lookOf } from '../look';
import { SpoolGlyph } from './SpoolGlyph';
import { Swatch } from './ui';

/** AMS 槽位的位置名：单台为“AMS 槽位 1”，多台为“AMS 2 槽位 1” */
export { AMS_SLOT };

export function splitPlaces(names: string[]): { slots: string[]; shelves: string[] } {
  return {
    slots: names.filter(isFeed),
    shelves: names.filter((n) => !isFeed(n)),
  };
}

export function slotName(location: string): string {
  const ext = externalPrinter(location);
  if (ext) return ext + '号机 · 外挂';
  const m = AMS_SLOT.exec(location);
  return (m?.[3] ? m[3] + '号机 · ' : '') + shortFeedName(location);
}

interface PlacePickerProps {
  value: string;
  locations: string[];
  spools: SpoolItem[];
  specs: FilamentSpec[];
  /** 只显示 AMS 槽位（标记为在机时用） */
  slotsOnly?: boolean;
  onPick: (location: string) => void;
}

/** 选位置：直接看到每个位置现在放着什么颜色 */
export const PlacePicker: React.FC<PlacePickerProps> = ({
  value,
  locations,
  spools,
  specs,
  slotsOnly,
  onPick,
}) => {
  const contents = useMemo(() => {
    const specMap = new Map(specs.map((s) => [s.id, s]));
    const map = new Map<string, Array<{ spool: SpoolItem; spec: FilamentSpec }>>();
    for (const spool of spools) {
      const spec = specMap.get(spool.specId);
      if (!spec || spool.status === 'empty') continue;
      const list = map.get(spool.location);
      if (list) list.push({ spool, spec });
      else map.set(spool.location, [{ spool, spec }]);
    }
    return map;
  }, [spools, specs]);
  const { slots, shelves } = splitPlaces(locations.includes(value) ? locations : [...locations, value]);

  return (
    <div className="a-rise space-y-1.5 rounded-xl bg-stage p-2" role="listbox" aria-label="存放位置">
      {slots.length > 0 && (
        <div className="grid grid-cols-4 gap-1.5">
          {slots.map((loc) => {
            const held = contents.get(loc)?.[0];
            const on = loc === value;
            return (
              <button
                key={loc}
                type="button"
                role="option"
                aria-selected={on}
                title={held && !on ? `现在是${held.spec.colorName}，更换时可选择去向` : undefined}
                onClick={() => onPick(loc)}
                className={`flex flex-col items-center gap-1.5 rounded-lg pb-2 pt-2.5 text-xs transition ${externalPrinter(loc) ? 'col-span-4 flex-row! justify-center' : ''} ${
                  on
                    ? 'bg-accent/15 text-fg shadow-[inset_0_0_0_1.5px_var(--color-accent)]'
                    : 'text-dim hover:bg-white/8 hover:text-fg'
                }`}
              >
                {held ? (
                  <SpoolGlyph
                    {...lookOf(held.spec)}
                    fill={held.spool.remainingG / Math.max(1, held.spool.initialWeightG)}
                    format={held.spool.format}
                    size={38}
                  />
                ) : (
                  <span className="h-[38px] w-[38px] rounded-full border border-dashed border-line-2" />
                )}
                {slotName(loc)}
              </button>
            );
          })}
        </div>
      )}
      {!slotsOnly &&
        shelves.map((loc) => {
          const held = contents.get(loc) ?? [];
          const colors = Array.from(new Map(held.map((h) => [h.spec.id, h.spec])).values()).sort(
            (a, b) => hueRank(a.colorHex) - hueRank(b.colorHex),
          );
          const on = loc === value;
          return (
            <button
              key={loc}
              type="button"
              role="option"
              aria-selected={on}
              onClick={() => onPick(loc)}
              className={`flex h-9 w-full items-center gap-3 rounded-lg px-3 text-[13px] transition ${
                on
                  ? 'bg-accent/15 shadow-[inset_0_0_0_1.5px_var(--color-accent)]'
                  : 'text-dim hover:bg-white/8 hover:text-fg'
              }`}
            >
              <span className="min-w-0 truncate">{loc}</span>
              <span className="ml-auto flex -space-x-1.5">
                {colors.slice(0, 7).map((s) => (
                  <Swatch key={s.id} {...lookOf(s)} className="h-4 w-4 rounded-full" />
                ))}
              </span>
              <span className="num w-9 shrink-0 text-right text-xs text-faint">
                {held.length > 0 ? `${held.length} 卷` : '空'}
              </span>
            </button>
          );
        })}
      {slotsOnly && slots.length === 0 && (
        <p className="px-2 py-3 text-[13px] text-dim">请在「打印机」页添加设备。</p>
      )}
    </div>
  );
};
