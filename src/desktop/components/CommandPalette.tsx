import { exactIdentifier, uniqueIdentifier } from '@shared/catalogQuery';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Brand, FilamentSpec, SpoolFormat, SpoolItem } from '@shared/types';
import { FORMAT_LABEL, matchesQuery, specHaystack } from '../labels';
import { lookOf } from '../look';
import { SpoolGlyph } from './SpoolGlyph';
import { Button, Stepper, Swatch } from './ui';

interface CommandPaletteProps {
  brands: Brand[];
  specs: FilamentSpec[];
  spools: SpoolItem[];
  onClose: () => void;
  onAdd: (specId: string, format: SpoolFormat, count: number) => Promise<string[] | undefined>;
  onSelectSpec: (specId: string) => void;
}

/** ⌘K：输色号，回车入库 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({
  brands,
  specs,
  spools,
  onClose,
  onAdd,
  onSelectSpec,
}) => {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [chosen, setChosen] = useState<string>();
  const [hint, setHint] = useState('');
  const [manual, setManual] = useState(1);
  const [pending, setPending] = useState(false);
  const [receipts, setReceipts] = useState<Array<{ spec: FilamentSpec; ids: string[] }>>([]);
  const added = useMemo(() => {
    const present = new Set(spools.map((sp) => sp.id));
    return receipts
      .map(({ spec, ids }) => ({
        key: ids[0],
        spec,
        count: ids.filter((id) => present.has(id)).length,
      }))
      .filter((r) => r.count > 0);
  }, [receipts, spools]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // “10101 x3” 表示入库 3 卷
  const typed = /^(.*?)(?:\s+x|(?<=\d)x|[×*])\s*(\d{1,2})$/i.exec(query.trim());
  const term = (typed ? typed[1] : query).trim().toLowerCase();
  const count = typed ? Math.max(1, Math.min(50, Number(typed[2]))) : manual;

  const brandMap = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const owned = useMemo(() => {
    const m = new Map<string, number>();
    for (const sp of spools) if (sp.status !== 'empty') m.set(sp.specId, (m.get(sp.specId) ?? 0) + 1);
    return m;
  }, [spools]);

  const results = useMemo(() => {
    const q = term;
    // 没输入时先列出已有的颜色，补货最常用
    if (!q) return specs.filter((s) => owned.has(s.id)).slice(0, 20);
    return (
      specs
        .filter((s) => {
          const b = brandMap.get(s.brandId);
          return matchesQuery(specHaystack(s, `${b?.name} ${b?.shortName}`), q);
        })
        // 色号完全一致 > 已有的 > 拓竹 > 其他品牌
        .sort(
          (a, b) =>
            Number(exactIdentifier(b, q)) - Number(exactIdentifier(a, q)) ||
            Number(owned.has(b.id)) - Number(owned.has(a.id)) ||
            Number(b.brandId === 'bambu-lab') - Number(a.brandId === 'bambu-lab'),
        )
        .slice(0, 40)
    );
  }, [specs, term, brandMap, owned]);
  const current = results[index];
  const exact = useMemo(() => uniqueIdentifier(results, term), [results, term]);
  const selected = current && (chosen === current.id || exact === current);
  const choose = (row: number) => {
    setIndex(row);
    setChosen(results[row]?.id);
    setHint('');
  };

  useEffect(() => {
    listRef.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const add = async (format: SpoolFormat) => {
    if (!current || pending) return;
    setPending(true);
    try {
      const ids = await onAdd(current.id, format, count);
      if (!ids?.length) return;
      setReceipts((prev) => [{ spec: current, ids }, ...prev]);
      setQuery('');
      setChosen(undefined);
      setHint('');
      setManual(1);
      setIndex(0);
    } finally {
      setPending(false);
      inputRef.current?.focus();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') onClose();
    else if (e.key === 'Tab') {
      const focusable = e.currentTarget.querySelectorAll<HTMLElement>(
        'input, button:not(:disabled):not([tabindex="-1"])',
      );
      const first = focusable[0],
        last = focusable[focusable.length - 1];
      if (e.target === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      choose(Math.max(0, Math.min(results.length - 1, chosen ? index + 1 : 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      choose(Math.max(0, index - 1));
    } else if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button')) {
      e.preventDefault();
      if (!current) return;
      if (!selected) {
        setHint('请用方向键或点选确认款式，再按回车');
        return;
      }
      if (!e.repeat) void add(e.shiftKey ? 'refill' : 'spool');
    }
  };

  return (
    <div
      className="a-fade fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-6 pt-[14vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={onKeyDown}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="快速入库"
        className="a-pop w-full max-w-2xl overflow-hidden rounded-xl border border-line-2 bg-panel shadow-xl"
      >
        <div className="flex items-center gap-3 border-b border-line px-5 focus-within:border-accent/60">
          <Search className="h-5 w-5 text-faint" />
          <input
            ref={inputRef}
            readOnly={pending}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setChosen(undefined);
              setHint('');
              setIndex(0);
            }}
            autoFocus
            aria-label="色号或颜色名"
            role="combobox"
            aria-expanded="true"
            aria-controls="quick-matches"
            aria-autocomplete="list"
            aria-activedescendant={current ? 'quick-match-' + index : undefined}
            placeholder="搜色号、名称（如 10100 x2）"
            className="command-search h-14 flex-1 bg-transparent text-lg outline-none placeholder:text-faint"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭快速入库"
            className="rounded-md p-2 text-dim hover:bg-white/8"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex h-[340px]">
          <div
            ref={listRef}
            id="quick-matches"
            role="listbox"
            aria-label="匹配色卡"
            className="min-w-0 flex-1 overflow-y-auto p-2"
          >
            {results.map((s, i) => (
              <button
                key={s.id}
                type="button"
                tabIndex={-1}
                id={'quick-match-' + i}
                role="option"
                aria-selected={i === index && !!selected}
                onClick={() => {
                  choose(i);
                  inputRef.current?.focus();
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${i === index ? 'bg-white/10' : ''}`}
              >
                <Swatch {...lookOf(s)} className="h-7 w-7 shrink-0 rounded-md" />
                <span className="min-w-0 flex-1 truncate text-sm">
                  {s.colorName}
                  <span className="ml-2 text-[13px] text-dim">
                    {s.brandId !== 'bambu-lab' && `${brandMap.get(s.brandId)?.shortName ?? ''} `}
                    {s.series}
                  </span>
                </span>
                <span className="max-w-[45%] truncate font-mono text-[13px] text-dim">
                  {s.colorCode && s.colorCode + ' · '}
                  {s.diameterMm ?? 1.75} mm
                </span>
              </button>
            ))}
            {results.length === 0 && (
              <p className="py-28 text-center text-sm text-dim">
                {term ? '无匹配颜色' : '输入色号或名称查找耗材'}
              </p>
            )}
          </div>
          {current && (
            <div className="flex w-56 shrink-0 flex-col items-center border-l border-line p-4">
              <div className="flex flex-1 flex-col items-center justify-center text-center">
                <SpoolGlyph {...lookOf(current)} size={104} />
                <button
                  type="button"
                  className="mt-1 max-w-[185px] truncate text-xs text-accent hover:underline"
                  onClick={() => {
                    onSelectSpec(current.id);
                    onClose();
                  }}
                >
                  {brandMap.get(current.brandId)?.shortName} · {current.series} · 查看
                </button>
                <div className="mt-1 max-w-[180px] truncate text-[15px] font-semibold">
                  {current.colorName}
                </div>
                <div className="num mt-1 text-[13px] text-dim">
                  {owned.get(current.id) ? `已有 ${owned.get(current.id)} 卷` : '未入库'}
                </div>
              </div>
              {hint && (
                <p role="status" className="mb-1 text-xs text-warn">
                  {hint}
                </p>
              )}
              <div className="w-full space-y-1.5">
                <div className="flex items-center justify-between pb-1 text-[13px] text-dim">
                  数量
                  <Stepper
                    label="入库卷数"
                    min={1}
                    max={50}
                    value={count}
                    onChange={(v) => {
                      setQuery(term);
                      setManual(v);
                    }}
                  />
                </div>
                <Button
                  kind="primary"
                  className="w-full justify-between"
                  disabled={pending}
                  onClick={() => void add('spool')}
                >
                  入库{FORMAT_LABEL.spool} <span className="opacity-70">↩</span>
                </Button>
                <Button
                  className="w-full justify-between"
                  disabled={pending}
                  onClick={() => void add('refill')}
                >
                  入库{FORMAT_LABEL.refill} <span className="text-dim">⇧↩</span>
                </Button>
              </div>
            </div>
          )}
        </div>
        {added.length > 0 && (
          <div className="a-fade flex h-11 items-center gap-3 border-t border-line px-5 text-[13px]">
            <span className="num shrink-0 text-dim">
              本次已入库 {added.reduce((n, a) => n + a.count, 0)} 卷
            </span>
            <span className="flex min-w-0 flex-1 gap-1.5 overflow-hidden">
              {added.map((a) => (
                <span
                  key={a.key}
                  className="a-pop inline-flex shrink-0 items-center gap-1.5 py-1 pl-1 pr-2.5 text-xs"
                >
                  <Swatch {...lookOf(a.spec)} className="h-4 w-4 rounded-full" />
                  {a.spec.colorName}
                  {a.count > 1 && <span className="num text-dim">x{a.count}</span>}
                </span>
              ))}
            </span>
            <Button kind="ghost" className="-mr-2 h-8" onClick={onClose}>
              完成
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
