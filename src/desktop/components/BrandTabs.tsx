import React, { useEffect, useRef, useState } from 'react';
import type { Brand } from '@shared/types';

interface BrandTabsProps {
  brands: Brand[];
  value: string;
  onChange: (id: string) => void;
  onReorder: (ids: string[]) => void;
}

interface Drag {
  from: number;
  to: number;
  dx: number;
  /** 松手后滑到落点的那一小段 */
  settling: boolean;
}

const GAP = 4;
const SETTLE_MS = 180;

/** 品牌标签：点击切换，按住左右拖动排序，键盘用 Option + 左右键 */
export const BrandTabs: React.FC<BrandTabsProps> = ({ brands, value, onChange, onReorder }) => {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const press = useRef<{
    index: number;
    x: number;
    boxes: Array<{ left: number; width: number }>;
    moved: boolean;
  } | null>(null);
  // 拖完松手时浏览器仍会触发一次 click，不能当成切换品牌
  const skipClick = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const move = (from: number, to: number) => {
    const ids = brands.map((b) => b.id);
    ids.splice(to, 0, ...ids.splice(from, 1));
    onReorder(ids);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>, index: number) => {
    skipClick.current = false;
    if (e.button !== 0 || drag || !rowRef.current) return;
    const boxes = Array.from(rowRef.current.querySelectorAll<HTMLElement>('[data-brand]'), (el) => ({
      left: el.offsetLeft,
      width: el.offsetWidth,
    }));
    press.current = { index, x: e.clientX, boxes, moved: false };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p) return;
    const { boxes, index: from } = p;
    let dx = e.clientX - p.x;
    if (!p.moved) {
      if (Math.abs(dx) < 5) return;
      p.moved = true;
      skipClick.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const me = boxes[from];
    const last = boxes[boxes.length - 1];
    dx = Math.max(boxes[0].left - me.left, Math.min(last.left + last.width - me.left - me.width, dx));
    // 前沿越过邻居中线就换位，宽窄不一的标签也不会来回跳
    const [l, r] = [me.left + dx, me.left + me.width + dx];
    let to = from;
    boxes.forEach((b, i) => {
      const mid = b.left + b.width / 2;
      if (i > from && r > mid) to = Math.max(to, i);
      if (i < from && l < mid) to = Math.min(to, i);
    });
    setDrag({ from, to, dx, settling: false });
  };

  const finish = (commit: boolean) => {
    const p = press.current;
    press.current = null;
    if (!p?.moved || !drag) return;
    const { from } = drag;
    const to = commit ? drag.to : from;
    const { boxes } = p;
    const dx =
      to > from
        ? boxes[to].left + boxes[to].width - boxes[from].width - boxes[from].left
        : boxes[to].left - boxes[from].left;
    setDrag({ from, to, dx, settling: true });
    timer.current = setTimeout(() => {
      setDrag(null);
      if (to !== from) move(from, to);
    }, SETTLE_MS);
  };

  const styleOf = (i: number): React.CSSProperties | undefined => {
    if (!drag) return undefined;
    const slide = `transform ${SETTLE_MS}ms var(--ease-out-soft)`;
    if (i === drag.from) {
      return { transform: `translateX(${drag.dx}px)`, transition: drag.settling ? slide : 'none', zIndex: 2 };
    }
    const w =
      (press.current?.boxes[drag.from].width ??
        rowRef.current?.querySelectorAll<HTMLElement>('[data-brand]')[drag.from].offsetWidth ??
        0) + GAP;
    const shift = i > drag.from && i <= drag.to ? -w : i < drag.from && i >= drag.to ? w : 0;
    return { transform: `translateX(${shift}px)`, transition: slide };
  };

  const tab = (active: boolean, lifted: boolean) =>
    `relative h-8 shrink-0 touch-none rounded-md px-2.5 text-sm font-medium transition-colors ${
      lifted
        ? '!cursor-grabbing bg-lift text-fg shadow-[0_6px_18px_rgb(0_0_0/0.55)]'
        : active
          ? 'bg-white/10 text-fg'
          : 'text-dim hover:bg-white/6 hover:text-fg'
    }`;

  return (
    <div
      ref={rowRef}
      className="relative flex min-h-10 items-center overflow-x-auto"
      style={{ gap: GAP }}
      role="group"
      aria-label="品牌"
    >
      {brands.map((b, i) => (
        <button
          key={b.id}
          type="button"
          data-brand={b.id}
          title="拖动可以调整顺序"
          aria-pressed={value === b.id}
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
          style={styleOf(i)}
          className={tab(value === b.id, drag?.from === i)}
          onPointerDown={(e) => onPointerDown(e, i)}
          onPointerMove={onPointerMove}
          onPointerUp={() => finish(true)}
          onPointerCancel={() => finish(false)}
          onClick={() => {
            if (!skipClick.current) onChange(b.id);
            skipClick.current = false;
          }}
          onKeyDown={(e) => {
            const to = i + (e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0);
            if (!e.altKey || to === i || drag) return;
            e.preventDefault();
            if (to >= 0 && to < brands.length) move(i, to);
          }}
        >
          {b.shortName}
        </button>
      ))}
      <button
        type="button"
        aria-pressed={value === 'all'}
        onClick={() => onChange('all')}
        className={tab(value === 'all', false)}
      >
        全部品牌
      </button>
    </div>
  );
};
