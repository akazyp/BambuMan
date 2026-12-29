import React, { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Brand, FilamentSpec, SpoolItem } from '@shared/types';
import { formatWeight } from '../labels';
import { colorDistanceHint, colorDistanceLabel } from '@shared/colorUtils';
import { lookOf } from '../look';
import { SpoolGlyph } from './SpoolGlyph';
import { IconButton } from './ui';

export interface WallItem {
  spec: FilamentSpec;
  brand?: Brand;
  rolls: SpoolItem[];
  remainingG: number;
  low: boolean;
}

interface Props {
  mode: 'wall' | 'flow';
  right: number;
  items: WallItem[];
  shown: WallItem;
  target?: string | null;
  distanceTo: (hex: string, spec: FilamentSpec) => number;
  focus: (id: string) => void;
  open: (id: string) => void;
  retry: () => void;
}

function Reel({ item, size }: { item: WallItem; size: number }) {
  const roll = item.rolls[0];
  return (
    <SpoolGlyph
      {...lookOf(item.spec)}
      fill={roll.status === 'empty' ? 0 : roll.remainingG / Math.max(1, roll.initialWeightG)}
      format={roll.format}
      size={size}
    />
  );
}

/** 无图形加速时，与三维视图共用筛选结果、选中项和库存操作。 */
export function InventoryFallback({
  mode,
  right,
  items,
  shown,
  target,
  distanceTo,
  focus,
  open,
  retry,
}: Props) {
  const index = items.indexOf(shown);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (mode === 'wall') current.current?.scrollIntoView({ block: 'nearest' });
  }, [shown.spec.id, mode]);

  return (
    <section
      aria-label="耗材料卷展示区"
      className="absolute inset-x-0 top-28 flex flex-col px-6"
      style={{ right, bottom: mode === 'flow' ? 154 : 12 }}
      data-inventory-preview="flat"
    >
      <div className="flex shrink-0 items-center justify-between pb-1 text-xs text-dim">
        <span>
          二维预览 · {mode === 'flow' ? index + 1 + ' / ' : ''}
          {items.length} 款{target && ' · 色差越小越接近'}
        </span>
        <button type="button" className="min-h-7 rounded px-2 text-accent hover:bg-white/6" onClick={retry}>
          重试三维显示
        </button>
      </div>
      {mode === 'wall' ? (
        <div className="grid min-h-0 grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3 overflow-y-auto p-1">
          {items.map((item) => (
            <button
              key={item.spec.id}
              type="button"
              ref={item === shown ? current : undefined}
              className="min-w-0 rounded-lg p-2 text-center hover:bg-white/6 aria-current:bg-white/8"
              aria-current={item === shown ? 'true' : undefined}
              onClick={() => open(item.spec.id)}
            >
              <Reel item={item} size={100} />
              <div className="mt-2 truncate text-[13px] font-medium">{item.spec.colorName}</div>
              <div className="break-words text-xs text-dim">
                {item.brand?.shortName} {item.spec.series}
              </div>
              {item.spec.colorCode && (
                <div className="break-all font-mono text-xs text-dim">{item.spec.colorCode}</div>
              )}
              <div className={item.low ? 'text-warn' : 'text-dim'}>
                {item.rolls.length} 卷 · {formatWeight(item.remainingG)}
              </div>
              {target && (
                <div className="num text-xs text-accent" title={colorDistanceHint}>
                  {colorDistanceLabel(distanceTo(target, item.spec))}
                </div>
              )}
            </button>
          ))}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-6">
          <IconButton
            label="上一款耗材"
            disabled={index <= 0}
            onClick={() => focus(items[index - 1].spec.id)}
          >
            <ChevronLeft size={22} />
          </IconButton>
          <button
            type="button"
            className="rounded-full"
            aria-label={'查看' + shown.spec.colorName + '的料卷详情'}
            onClick={() => open(shown.spec.id)}
          >
            <Reel item={shown} size={216} />
          </button>
          <IconButton
            label="下一款耗材"
            disabled={index >= items.length - 1}
            onClick={() => focus(items[index + 1].spec.id)}
          >
            <ChevronRight size={22} />
          </IconButton>
        </div>
      )}
    </section>
  );
}
