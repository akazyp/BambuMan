import { productLabels } from '@shared/productLabels';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Plus,
  Search,
  Undo2,
  X,
} from 'lucide-react';
import type { LabelDraft, MobileCatalogPayload, ScanMode, SpoolFormat } from '@shared/types';
import { matchBrand } from '@shared/colorCodes';
import { manualDraft, searchCatalog, type CatalogRow } from '../catalogSearch';
import { SpoolGlyph } from '../../desktop/components/SpoolGlyph';
import type { ScanEntry } from '../types';
import { formatSpoolType, formatWeightLabel, MobileApiError } from '../api';

type Props = {
  mode: ScanMode;
  catalog: MobileCatalogPayload | null;
  loading: boolean;
  connected: boolean;
  onClose: () => void;
  onReload: () => void;
  onPick: (draft: LabelDraft, secondaryHex?: string) => void;
  format: SpoolFormat;
  onFormatChange: (format: SpoolFormat) => void;
  onQuickAdd: (row: CatalogRow, format: SpoolFormat) => Promise<ScanEntry>;
  onUndo: (entry: ScanEntry) => Promise<boolean>;
  onLookup: (specId: string) => Promise<void>;
};

export function ManualCodeSheet({
  mode,
  catalog,
  loading,
  connected,
  onClose,
  onReload,
  onPick,
  onLookup,
  format,
  onFormatChange,
  onQuickAdd,
  onUndo,
}: Props) {
  const [query, setQuery] = useState('');
  const [brandId, setBrand] = useState('');
  const [line, setLine] = useState('');
  const [limit, setLimit] = useState(30);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ action: 'add' | 'undo' | 'lookup'; id: string } | null>(null);
  const busy = !!pending;
  const lock = useRef(false);
  const sheet = useRef<HTMLDivElement>(null);
  const [receipt, setReceipt] = useState<ScanEntry>();
  const [flight, setFlight] = useState<{ id: string; x: number; y: number }>();
  const [counts, setCounts] = useState(() => new Map<string, number>());
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const blocked = busy || loading || !connected || needsRefresh;
  // 库存数就地更新，保持本次选款列表的顺序和滚动位置。
  useEffect(() => {
    setCounts(new Map());
    setReceipt(undefined);
    setNeedsRefresh(false);
    setError('');
  }, [catalog]);
  useEffect(() => {
    if (!flight) return;
    const timer = window.setTimeout(() => setFlight(undefined), 740);
    return () => window.clearTimeout(timer);
  }, [flight]);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  const lookup = mode === 'lookup';
  const brand = catalog?.brands.find((b) => b.id === brandId);
  const lines = useMemo(() => {
    const map = new Map<string, NonNullable<typeof brand>['series'][number]>();
    for (const b of brand ? [brand] : (catalog?.brands ?? [])) {
      for (const s of b.series) map.set(s.material + ':' + s.name, s);
    }
    return map;
  }, [brand, catalog]);
  // 电脑端可以在手机手动选款期间移除品牌。别留下界面上看不见的筛选条件。
  useEffect(() => {
    if (!catalog) return;
    if (brandId && !brand) {
      setBrand('');
      setLine('');
    } else if (line && !lines.has(line)) {
      setLine('');
    }
  }, [catalog, brand, brandId, lines, line]);
  const list = useMemo(() => searchCatalog(catalog, query, brandId, line), [catalog, query, brandId, line]);
  const collisions = list.filter((r) => r.rank === 0).length > 1;
  useEffect(() => {
    setLimit(30);
    setReceipt(undefined);
    setFlight(undefined);
  }, [query, brandId, line]);

  async function pick({ brand, series, color }: CatalogRow) {
    if (lock.current || blocked) return;
    if (!lookup) return onPick(manualDraft(brand, series, color), color.secondaryHex);
    lock.current = true;
    setPending({ action: 'lookup', id: color.id });
    setError('');
    try {
      await onLookup(color.id);
    } catch (e) {
      setError(e instanceof MobileApiError ? e.userMessage : '查询失败，请重新选款');
    } finally {
      lock.current = false;
      setPending(null);
    }
  }

  async function addOne(row: CatalogRow, button: HTMLButtonElement) {
    const { id, stock = 0 } = row.color;
    if (lookup || blocked || lock.current || flight?.id === id) return;
    lock.current = true;
    setPending({ action: 'add', id });
    setError('');
    try {
      const entry = await onQuickAdd(row, format);
      setCounts((prev) => new Map(prev).set(id, entry.totalCount ?? (prev.get(id) ?? stock) + 1));
      setReceipt(entry);
      // 按电脑返回结果的时刻定位。动画单独绘制，避免第一行被滚动容器裁掉。
      const panel = sheet.current?.getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      if (panel && button.isConnected && bounds.bottom <= panel.bottom && bounds.top >= panel.top) {
        setFlight({
          id,
          x: bounds.left + bounds.width / 2 - panel.left,
          y: bounds.top + bounds.height / 2 - panel.top,
        });
      }
    } catch (e) {
      setReceipt(undefined);
      setError(
        e instanceof MobileApiError && e.kind === 'server' ? e.userMessage : '未收到结果，请先刷新核对库存',
      );
      setNeedsRefresh(true);
    } finally {
      setPending(null);
      lock.current = false;
    }
  }

  async function undoLast() {
    if (lookup || blocked || lock.current || !receipt?.spec || receipt.undone) return;
    const id = receipt.spec.id;
    lock.current = true;
    setPending({ action: 'undo', id });
    try {
      if (!(await onUndo(receipt))) {
        setError('撤销结果待核对，请刷新库存');
        setNeedsRefresh(true);
        return;
      }
      setFlight(undefined);
      setCounts((prev) => new Map(prev).set(id, Math.max(0, (prev.get(id) ?? receipt.totalCount ?? 1) - 1)));
      setReceipt({ ...receipt, undone: true });
    } finally {
      lock.current = false;
      setPending(null);
    }
  }

  const selectCls =
    'h-10 min-w-0 flex-1 rounded-lg bg-raised px-2 text-sm ring-1 ring-white/10 outline-none focus:ring-accent';
  return (
    <div
      className="mobile-dialog fixed inset-0 z-40 flex items-end justify-center bg-black/65"
      role="dialog"
      aria-modal="true"
      aria-label={lookup ? '手动查询' : '手动录入'}
      onClick={busy ? undefined : onClose}
    >
      <div
        ref={sheet}
        className="a-sheet relative flex manual-sheet h-[min(84dvh,720px)] max-h-full w-full max-w-[480px] flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-panel pb-[max(12px,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 pt-2">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-lg font-bold">{lookup ? '查库存' : '手动录入'}</h2>
            {!lookup && (
              <button
                type="button"
                disabled={busy}
                className="ml-auto inline-flex h-10 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-accent active:bg-white/10"
                onClick={() => {
                  const known = matchBrand(catalog?.brands ?? [], query);
                  // 商品编号和包装条码不能在新建规格时被预填为厂商色号。
                  const productNumber = searchCatalog(catalog, query, '', '').some(
                    (row) => row.rank === 0 && (row.barcode || (!!row.color.product && !row.color.colorCode)),
                  );
                  onPick(
                    manualDraft(
                      brand || known,
                      lines.get(line),
                      undefined,
                      known || productNumber ? '' : query,
                    ),
                  );
                }}
              >
                <Plus size={17} />
                新建规格
              </button>
            )}
            <button
              type="button"
              aria-label="关闭"
              data-close-sheet
              disabled={busy}
              onClick={onClose}
              className="grid size-11 place-items-center rounded-full bg-white/8 text-dim"
            >
              <X size={18} />
            </button>
          </div>
          <div className="relative flex items-center">
            <Search size={18} className="absolute left-3 text-dim" />
            <input
              aria-label="搜索耗材"
              value={query}
              placeholder="品牌、色名、色号、SKU 或条码"
              autoCorrect="off"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="search"
              maxLength={100}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
              }}
              className="h-12 w-full rounded-lg bg-stage pl-10 pr-10 text-base text-white ring-1 ring-white/15 outline-none placeholder:text-sm focus:ring-accent"
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                aria-label="清空"
                className="absolute right-0 grid size-10 place-items-center text-dim"
                onClick={() => setQuery('')}
              >
                <X size={16} />
              </button>
            )}
          </div>
          <div className="mt-3 flex gap-2.5">
            <select
              className={selectCls}
              aria-label="筛选品牌"
              value={brandId}
              onChange={(e) => {
                setBrand(e.target.value);
                setLine('');
              }}
            >
              <option value="">全部品牌</option>
              {catalog?.brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.shortName || b.name}
                </option>
              ))}
            </select>
            <select
              className={selectCls}
              aria-label="筛选系列"
              value={line}
              onChange={(e) => setLine(e.target.value)}
            >
              <option value="">全部系列</option>
              {[...lines].map(([k, s]) => (
                <option key={k} value={k}>
                  {s.name.includes(s.material) ? s.name : s.material + ' · ' + s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex min-h-11 items-center justify-between gap-2 text-[13px] max-[360px]:gap-1">
            <div role="status" aria-live="polite" aria-atomic="true" className="min-w-0 flex-1">
              {!connected ? (
                <span className="text-amber-300">等待电脑重连…</span>
              ) : loading ? (
                <span className="text-dim">正在更新目录…</span>
              ) : error ? (
                <span className="text-amber-300">{error}</span>
              ) : receipt ? (
                <div className="flex min-w-0 items-center gap-1.5 font-medium text-[#4ade80]">
                  <CheckCircle2 className="size-4 shrink-0 max-[360px]:hidden" />
                  <span className="truncate">
                    {receipt.format && receipt.format !== format
                      ? formatSpoolType(receipt.format)
                      : receipt.spec?.colorName}
                  </span>
                  <span className="shrink-0">{receipt.undone ? '已撤销' : '已入库 +1'}</span>
                </div>
              ) : collisions ? (
                <span className="text-amber-300">同号有多款，请核对规格</span>
              ) : (
                <span className="text-dim">{list.length ? list.length + ' 款' : ''}</span>
              )}
            </div>
            {needsRefresh && connected && !loading ? (
              <button
                type="button"
                className="h-11 shrink-0 px-2 font-medium text-accent"
                onClick={() => {
                  setReceipt(undefined);
                  setError('');
                  onReload();
                }}
              >
                刷新库存
              </button>
            ) : !lookup && receipt && !receipt.undone && !error && connected && !loading ? (
              <button
                type="button"
                disabled={blocked}
                onClick={() => void undoLast()}
                className="inline-flex h-11 shrink-0 items-center gap-1 rounded-lg px-3 font-semibold text-fg active:bg-white/10 max-[360px]:px-1.5"
              >
                {pending?.action === 'undo' ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Undo2 size={15} />
                )}
                撤销
              </button>
            ) : null}
            {!lookup && !error && (
              <button
                type="button"
                disabled={busy}
                aria-label={'切换包装，当前' + formatSpoolType(format)}
                onClick={() => onFormatChange(format === 'spool' ? 'refill' : 'spool')}
                className="inline-flex h-11 shrink-0 touch-manipulation items-center rounded-full disabled:opacity-50"
              >
                <span
                  className={
                    'inline-flex h-8 items-center gap-1.5 rounded-md px-3 font-semibold ring-1 ring-inset transition active:scale-95 ' +
                    (format === 'refill'
                      ? 'bg-amber-400/10 text-amber-200 ring-amber-300/25'
                      : 'bg-white/8 text-fg ring-white/15')
                  }
                >
                  {formatSpoolType(format)}
                  <ArrowLeftRight aria-hidden="true" size={14} />
                </span>
              </button>
            )}
          </div>
        </div>
        <div
          key={brandId + ':' + line + ':' + query}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4"
        >
          {!loading && !list.length && (
            <div className="py-6 text-center text-sm text-dim">
              {catalog ? (
                '没有匹配的耗材'
              ) : (
                <button className="p-3 text-accent" onClick={onReload}>
                  重新加载目录
                </button>
              )}
            </div>
          )}
          {list.slice(0, limit).map((row) => {
            const { brand, series, color } = row;
            const { id } = color;
            const count = counts.get(id) ?? color.stock ?? 0;
            const adding = pending?.action === 'add' && pending.id === id;
            const success = flight?.id === id;
            const name = brand.shortName || brand.name;
            const lineName = series.name.includes(series.material)
              ? series.name
              : series.material + ' · ' + series.name;
            const grams = color.netWeightG ?? 1000;
            const weight = grams % 10 ? grams + ' g' : formatWeightLabel(grams);
            const size = (color.diameterMm ?? 1.75) + ' mm';
            const code = color.colorCode || color.labelCode;
            const match = !row.barcode && row.rank === 0 ? productLabels(color.product, code)[0] : undefined;
            return (
              <div key={id} className="flex items-center gap-2 border-t border-white/8">
                <button
                  type="button"
                  onClick={() => void pick(row)}
                  disabled={blocked}
                  aria-label={[
                    lookup ? '查询' : '核对',
                    color.colorName,
                    code,
                    match,
                    name,
                    lineName,
                    size,
                    weight,
                    count + ' 卷',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  className="flex min-h-[74px] min-w-0 flex-1 items-center gap-2.5 py-2.5 text-left active:bg-white/5"
                >
                  <SpoolGlyph
                    hex={color.colorHex}
                    secondaryHex={color.secondaryHex}
                    finish={color.finish}
                    size={38}
                    format={lookup ? 'spool' : format}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[15px] font-semibold">
                      <span className="break-all">{color.colorName}</span>
                      {code && (
                        <span className="num max-w-full break-all text-xs text-dim">
                          {color.labelCode ? '标签 ' : ''}
                          {code}
                        </span>
                      )}
                      {match && <span className="num break-all text-xs text-dim">{match}</span>}
                      {row.barcode && <span className="text-xs text-amber-300">条码</span>}
                    </div>
                    <div className="mt-0.5 break-words text-[13px] text-[#c4c8ce]">
                      {name} · {lineName}
                    </div>
                    <div className="num mt-0.5 text-xs text-dim">
                      {size} · {weight}
                    </div>
                  </div>
                  <span className="flex shrink-0 items-center gap-0.5">
                    <span
                      className={
                        'num text-[13px] font-medium ' +
                        (count ? (lookup ? 'text-sky-300' : 'text-accent') : 'text-dim')
                      }
                    >
                      {count} 卷
                    </span>
                    <ChevronRight size={15} className="text-faint" />
                  </span>
                </button>
                {!lookup && (
                  <button
                    type="button"
                    disabled={blocked || success}
                    aria-label={[
                      '直接入库 1 卷',
                      name,
                      lineName,
                      code,
                      match,
                      color.colorName,
                      size,
                      weight,
                      formatSpoolType(format),
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    aria-busy={adding}
                    onClick={(e) => void addOne(row, e.currentTarget)}
                    className={
                      'num grid h-11 w-14 shrink-0 touch-manipulation place-items-center rounded-lg text-base font-bold transition active:scale-95 ' +
                      (success ? 'bg-accent text-accent-ink' : 'bg-accent/12 text-[#4ade80]') +
                      (!connected || loading || needsRefresh ? ' opacity-40' : '')
                    }
                  >
                    {adding ? (
                      <Loader2 size={19} className="animate-spin" />
                    ) : success ? (
                      <Check size={22} strokeWidth={3} />
                    ) : (
                      '+1'
                    )}
                  </button>
                )}
              </div>
            );
          })}
          {list.length > limit && (
            <button className="h-12 w-full text-sm text-dim" onClick={() => setLimit(limit + 40)}>
              显示更多
            </button>
          )}
        </div>
        {flight && (
          <span
            key={flight.id}
            aria-hidden="true"
            className="quick-add-flight num"
            style={{ left: flight.x, top: flight.y }}
          >
            +1
          </span>
        )}
      </div>
    </div>
  );
}
