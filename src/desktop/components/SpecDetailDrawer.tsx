import { productLabels } from '@shared/productLabels';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Barcode,
  ChevronDown,
  Flame,
  Minus,
  Plus,
  Scale,
  SquareStack,
  Trash2,
  X,
} from 'lucide-react';
import type { Brand, FilamentSpec, SpoolFormat, SpoolItem, SpoolStatus } from '@shared/types';
import { FINISH_LABEL, FORMAT_LABEL, STATUS_META, STATUS_ORDER, formatDay, formatWeight } from '../labels';
import { lookOf } from '../look';
import { AddRolls } from './AddRolls';
import { DETAIL_WIDTH } from './ColorWallView';
import { isFeed, returnLocationFor, storageLocations } from '@shared/feeds';
import { PlacePicker, slotName } from './PlacePicker';
import { SpoolGlyph } from './SpoolGlyph';
import { Button, ConfirmButton, IconButton, Segmented, SeriesTag } from './ui';

interface SpecDetailDrawerProps {
  spec: FilamentSpec;
  brand?: Brand;
  /** 当前颜色的卷 */
  spools: SpoolItem[];
  allSpools: SpoolItem[];
  specs: FilamentSpec[];
  initialSpoolId?: string | null;
  /** 在色卡墙里作为侧板并排显示，3D 料卷实时响应；其他页面则浮在上层 */
  docked: boolean;
  locations: string[];
  defaultLocation: string;
  onClose: () => void;
  onAdd: (specId: string, format: SpoolFormat, count: number, location: string) => void;
  onUpdateSpool: (id: string, patch: Partial<SpoolItem>) => void;
  onMoveSpool: (spool: SpoolItem, location: string) => void;
  onRecolor: (spool: SpoolItem) => void;
  onEditSpec: (spec: FilamentSpec) => void;
  onDeleteSpool: (id: string) => void;
  onBindBarcode: (barcode: string, specId: string) => void;
  onUnbindBarcode: (barcode: string, specId: string) => void;
}

/** 本地先响应，延迟写库；卸载时补写未提交的内容 */
function useDraft<T>(value: T, commit: (v: T) => void, delay: number): [T, (v: T) => void] {
  const [draft, setDraft] = useState(value);
  const pending = useRef<{ v: T } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    if (!pending.current) setDraft(value);
  }, [value]);

  const flush = useRef(() => {
    window.clearTimeout(timer.current);
    if (pending.current) {
      const { v } = pending.current;
      pending.current = null;
      commitRef.current(v);
    }
  });
  useEffect(() => {
    const f = flush.current;
    return () => f();
  }, []);

  return [
    draft,
    (v: T) => {
      setDraft(v);
      pending.current = { v };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush.current, delay);
    },
  ];
}

const Row: React.FC<{ label: string; children: React.ReactNode; top?: boolean }> = ({
  label,
  children,
  top,
}) => (
  <div className={`flex gap-3 ${top ? 'items-start' : 'items-center'}`}>
    <span className={`w-14 shrink-0 text-[13px] text-dim ${top ? 'pt-2' : ''}`}>{label}</span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);

type Tool = 'weigh' | 'used' | null;
const stamp = (at: string) =>
  new Date(at).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
function WeightEvidence({ spool }: { spool: SpoolItem }) {
  const info = spool.weightRecord;
  if (!info)
    return <div className="mt-2 text-xs text-dim">{spool.sample ? '示例余量' : '历史余量，未记录来源'}</div>;
  const sources = {
    initial: '入库净重',
    manual: '手工校正',
    weighed: '称重复核',
    ams: 'AMS 估算',
    slice: '切片扣料',
  };
  return (
    <div className="mt-2 space-y-1 text-xs text-dim">
      <div>
        {sources[info.source]} · {stamp(info.at)}
      </div>
      {info.ams && info.source !== 'ams' && (
        <div>
          上次 AMS 估算 {formatWeight(info.ams.grams)} · {stamp(info.ams.at)}
        </div>
      )}
      {info.manual && info.source !== 'weighed' && info.source !== 'manual' && (
        <div>
          上次人工核对 {formatWeight(info.manual.grams)} · {stamp(info.manual.at)}
        </div>
      )}
    </div>
  );
}

const RollEditor: React.FC<{
  spool: SpoolItem;
  spec: FilamentSpec;
  specs: FilamentSpec[];
  allSpools: SpoolItem[];
  tare: number;
  locations: string[];
  onUpdate: (patch: Partial<SpoolItem>) => void;
  onMove: (location: string) => void;
  onRecolor: () => void;
  onDelete: () => void;
}> = ({ spool, spec, specs, allSpools, tare, locations, onUpdate, onMove, onRecolor, onDelete }) => {
  const [remaining, setRemaining] = useDraft(
    spool.remainingG,
    (g) =>
      onUpdate({
        remainingG: g,
        ...(spool.status === 'empty' && g > 0 ? { status: 'opened' as const } : {}),
      }),
    70,
  );
  const [notes, setNotes] = useDraft(spool.notes ?? '', (n) => onUpdate({ notes: n }), 400);
  const [price, setPrice] = useDraft(
    spool.price === undefined ? '' : String(spool.price),
    (p) => onUpdate({ price: p.trim() === '' || Number.isNaN(Number(p)) ? undefined : Number(p) }),
    500,
  );
  const [capacity, setCapacity] = useDraft(
    String(spool.initialWeightG),
    (c) => {
      if (Number(c) >= 50) onUpdate({ initialWeightG: Math.round(Number(c)) });
    },
    600,
  );
  // 数字输完（回车或离开）才生效，避免删空重输时被当成 0 克
  const [typing, setTyping] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>(null);
  const [amount, setAmount] = useState('');
  const [tareG, setTareG] = useState(String(tare));
  const [placing, setPlacing] = useState<'any' | 'slot' | null>(null);

  const full = Math.max(1, spool.initialWeightG);
  const pct = Math.min(100, Math.round((remaining / full) * 100));
  const clampG = (g: number) => Math.max(0, Math.min(full, Math.round(g)));

  const n = Number(amount);
  const result =
    amount.trim() === '' || Number.isNaN(n) || n < 0
      ? null
      : clampG(tool === 'weigh' ? n - (Number(tareG) || 0) : remaining - n);

  const openTool = (t: Tool) => {
    setTool((cur) => (cur === t ? null : t));
    setAmount('');
  };

  const applyTool = () => {
    if (result === null) return;
    // 能称重或扣减，说明这卷已经在用了
    onUpdate({
      remainingG: result,
      status:
        result === 0
          ? 'empty'
          : spool.status === 'in_ams' || (result === full && tool === 'weigh')
            ? spool.status
            : 'opened',
    });
    setTool(null);
    setAmount('');
  };

  const setStatus = (status: SpoolStatus) => {
    if (status === spool.status) return;
    // “在机”必须对应一个具体槽位，先让用户选
    if (status === 'in_ams' && !isFeed(spool.location)) {
      setPlacing('slot');
      return;
    }
    setPlacing(null);
    onUpdate({ status });
  };

  const shownText = typing ?? String(remaining);

  return (
    <div className="a-fade">
      {/* 余量：直接输数字、拖动、点档位，或用工具换算 */}
      <div className="flex items-end justify-between">
        <label
          className="num flex items-baseline text-[34px] font-semibold leading-none"
          title="点数字可以直接改"
        >
          <input
            inputMode="numeric"
            aria-label="剩余克重"
            value={shownText}
            onFocus={(e) => {
              setTyping(String(remaining));
              const el = e.currentTarget;
              requestAnimationFrame(() => el.select());
            }}
            onChange={(e) => setTyping(e.target.value.replace(/\D/g, '').slice(0, 5))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
                setTyping(null);
                requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
              }
            }}
            onBlur={() => {
              if (typing !== null && typing !== '' && clampG(Number(typing)) !== remaining)
                setRemaining(clampG(Number(typing)));
              setTyping(null);
            }}
            className="-ml-1 rounded-md bg-transparent px-1 outline-none transition-colors hover:bg-white/6 focus:bg-white/10"
            style={{ width: `calc(${Math.max(2, shownText.length)}ch + 10px)` }}
          />
          <span className="ml-0.5 text-base font-medium text-dim">g</span>
        </label>
        <span className="num text-[13px] text-dim">
          {pct}% / {formatWeight(full)}
        </span>
      </div>
      <WeightEvidence spool={spool} />
      <input
        type="range"
        aria-label="拖动调整余量"
        min={0}
        max={full}
        step={10}
        value={remaining}
        onChange={(e) => setRemaining(Number(e.target.value))}
        className="slider mt-3"
        style={{ '--v': pct, '--c': spec.colorHex } as React.CSSProperties}
      />
      <div className="-ml-2 mt-2 flex items-center gap-0.5">
        {[100, 75, 50, 25].map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setRemaining(clampG((full * p) / 100))}
            className={`num h-7 rounded-md px-2 text-xs transition hover:bg-white/8 hover:text-fg ${pct === p ? 'text-fg' : 'text-dim'}`}
          >
            {p === 100 ? '满卷' : `${p}%`}
          </button>
        ))}
        <span className="ml-auto flex gap-1.5">
          <Button
            className={`h-7 px-2.5 text-xs ${tool === 'used' ? 'bg-white/18' : ''}`}
            onClick={() => openTool('used')}
            title="打印完扣掉用量"
          >
            <Minus className="h-3.5 w-3.5" />
            用掉
          </Button>
          <Button
            className={`h-7 px-2.5 text-xs ${tool === 'weigh' ? 'bg-white/18' : ''}`}
            onClick={() => openTool('weigh')}
            title="称总重，自动减去空盘"
          >
            <Scale className="h-3.5 w-3.5" />
            称重
          </Button>
        </span>
      </div>
      {tool && (
        <form
          key={tool}
          className="a-rise mt-2 flex items-center gap-2 rounded-lg bg-stage p-2"
          onSubmit={(e) => {
            e.preventDefault();
            applyTool();
          }}
        >
          <input
            type="number"
            autoFocus
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={tool === 'weigh' ? '连盘总重 (g)' : '用掉多少克'}
            aria-label={tool === 'weigh' ? '连盘总重（克）' : '用掉的克数'}
            className="field num min-w-0 flex-1"
          />
          {tool === 'weigh' && (
            <label className="flex shrink-0 items-center gap-1.5 text-[13px] text-dim">
              空盘
              <input
                type="number"
                value={tareG}
                onChange={(e) => setTareG(e.target.value)}
                aria-label="空盘重量（克）"
                className="field num w-[62px]"
              />
            </label>
          )}
          <Button type="submit" kind="primary" disabled={result === null}>
            {result === null ? '确定' : `剩 ${result} g`}
          </Button>
        </form>
      )}

      <div className="mt-5 space-y-2.5">
        <Row label="状态">
          <Segmented<SpoolStatus>
            label="状态"
            value={spool.status}
            onChange={setStatus}
            options={STATUS_ORDER.map((s) => ({
              value: s,
              label: (
                <>
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: STATUS_META[s].color }}
                  />
                  {STATUS_META[s].short}
                </>
              ),
              title: STATUS_META[s].label,
            }))}
          />
        </Row>
        {spool.externalFeed?.sourceLocation && (
          <Row label="实物">{spool.externalFeed.sourceLocation} · 直接供料</Row>
        )}
        <Row label="位置" top={placing !== null}>
          <button
            type="button"
            aria-expanded={placing !== null}
            onClick={() => setPlacing((p) => (p ? null : 'any'))}
            className="field flex items-center justify-between text-left"
          >
            {placing === 'slot' ? (
              <span className="text-accent">选择供料位置</span>
            ) : (
              slotName(spool.location)
            )}
            <ChevronDown
              className={`h-3.5 w-3.5 text-dim transition-transform ${placing ? 'rotate-180' : ''}`}
            />
          </button>
          {placing && (
            <div className="mt-1.5">
              <PlacePicker
                value={spool.location}
                locations={locations}
                spools={allSpools}
                specs={specs}
                slotsOnly={placing === 'slot'}
                onPick={(loc) => {
                  setPlacing(null);
                  if (loc !== spool.location || (isFeed(loc) && spool.status !== 'in_ams')) onMove(loc);
                }}
              />
            </div>
          )}
        </Row>
        {spool.status === 'in_ams' && !spool.externalFeed?.sourceLocation && (
          <Row label="下机放回">
            <div className="flex min-w-0 items-center gap-2">
              <select
                aria-label="下机放回"
                className="field min-w-0 flex-1"
                value={returnLocationFor(spool, locations)}
                onChange={(e) => onUpdate({ returnLocation: e.target.value })}
              >
                {storageLocations(locations).map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
              <Button
                kind="soft"
                className="shrink-0"
                onClick={() => onMove(returnLocationFor(spool, locations))}
              >
                取下
              </Button>
            </div>
          </Row>
        )}
        <Row label="形式">
          <Segmented<SpoolFormat>
            label="形式"
            value={spool.format}
            onChange={(format) => onUpdate({ format })}
            options={[
              { value: 'spool', label: FORMAT_LABEL.spool },
              { value: 'refill', label: FORMAT_LABEL.refill },
            ]}
          />
        </Row>
        <Row label="备注">
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="批次、用途"
            aria-label="备注"
            className="field"
          />
        </Row>
      </div>

      <details className="group mt-3">
        <summary
          className="flex h-8 list-none items-center gap-1.5 text-[13px] text-dim hover:text-fg"
          title="修改添加日期、价格、满卷重量"
        >
          <ChevronDown className="h-3.5 w-3.5 -rotate-90 transition-transform group-open:rotate-0" />
          <span className="num">
            {formatDay(spool.purchasedAt)}
            {spool.price !== undefined && ` · ¥${spool.price}`}
            {spool.trayUuid && <span title={`RFID ${spool.trayUuid}`}> · RFID</span>}
          </span>
        </summary>
        <div className="mt-1.5 space-y-2.5">
          <Row label="添加">
            <input
              type="date"
              aria-label="添加日期"
              value={spool.purchasedAt}
              onChange={(e) => e.target.value && onUpdate({ purchasedAt: e.target.value })}
              className="field num"
            />
          </Row>
          <Row label="价格">
            <input
              type="number"
              min={0}
              step="0.01"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="¥"
              aria-label="价格（元）"
              className="field num"
            />
          </Row>
          <Row label="满卷">
            <input
              type="number"
              min={50}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              aria-label="满卷净重（克）"
              className="field num"
            />
          </Row>
        </div>
      </details>

      <div className="mt-2 flex items-center justify-between">
        <Button kind="ghost" className="-ml-2 px-2" onClick={onRecolor}>
          <ArrowLeftRight className="h-4 w-4" />
          更换颜色
        </Button>
        <ConfirmButton label="删除这一卷" icon={<Trash2 className="h-4 w-4" />} onConfirm={onDelete} />
      </div>
    </div>
  );
};

export const SpecDetailDrawer: React.FC<SpecDetailDrawerProps> = ({
  spec,
  brand,
  spools,
  allSpools,
  specs,
  initialSpoolId,
  docked,
  locations,
  defaultLocation,
  onClose,
  onAdd,
  onUpdateSpool,
  onMoveSpool,
  onRecolor,
  onEditSpec,
  onDeleteSpool,
  onBindBarcode,
  onUnbindBarcode,
}) => {
  const [rollId, setRollId] = useState<string | null>(initialSpoolId ?? null);
  const [adding, setAdding] = useState(false);
  const [barcode, setBarcode] = useState('');
  const look = lookOf(spec);
  const tare = spec.spoolTareG ?? brand?.defaultSpoolTareG ?? 250;

  const rolls = useMemo(() => {
    const rank: Record<SpoolStatus, number> = { in_ams: 0, opened: 1, unopened: 2, empty: 3 };
    return [...spools].sort(
      (a, b) => rank[a.status] - rank[b.status] || a.createdAt.localeCompare(b.createdAt),
    );
  }, [spools]);

  useEffect(() => {
    setRollId(initialSpoolId ?? null);
    setAdding(false);
  }, [initialSpoolId, spec.id]);

  // 记住正在编辑的那一卷：改状态会重新排序，不能因此跳到别的卷上
  const roll = rolls.find((r) => r.id === rollId) ?? rolls[0];
  useEffect(() => {
    if (roll && roll.id !== rollId) setRollId(roll.id);
  }, [roll, rollId]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const bind = () => {
    const code = barcode.trim();
    if (!code) return;
    onBindBarcode(code, spec.id);
    setBarcode('');
  };

  const showAdd = adding || rolls.length === 0;

  const panel = (
    <aside
      className={`a-slide flex h-full flex-col border-l border-line bg-panel ${docked ? '' : 'shadow-xl'}`}
      style={{ width: DETAIL_WIDTH }}
      aria-label={`${spec.colorName} 详情`}
    >
      <header className="flex items-start gap-3 px-5 pb-3 pt-5">
        {!docked && (
          <SpoolGlyph
            {...look}
            fill={roll ? roll.remainingG / roll.initialWeightG : 1}
            format={roll?.format}
            size={72}
            className="mr-1"
          />
        )}
        <div className="min-w-0 flex-1">
          <h2 className="break-all text-xl font-semibold leading-tight">
            {spec.isBuiltin ? (
              spec.colorName
            ) : (
              <button
                type="button"
                className="editable-value break-all text-inherit"
                title="编辑规格"
                aria-label={`编辑规格 ${spec.colorName}`}
                onClick={() => onEditSpec(spec)}
              >
                {spec.colorName}
              </button>
            )}
          </h2>
          <div className="selectable mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-dim">
            <span>{brand?.shortName ?? '自定义'}</span>
            <SeriesTag spec={spec} />
            <span className="shrink-0 text-dim">{spec.diameterMm ?? 1.75} mm</span>
            {spec.colorCode && <span className="font-mono">{spec.colorCode}</span>}
            {spec.colorNameEn && spec.colorNameEn !== spec.colorName && <span>{spec.colorNameEn}</span>}
          </div>
        </div>
        <div className="-mr-2 -mt-1 flex">
          <IconButton label="关闭" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-dim">
          {spec.tempNozzle && (
            <span className="inline-flex items-center gap-1.5" title="喷嘴温度">
              <Flame className="h-3.5 w-3.5 text-[#ff8a4c]" />
              {spec.tempNozzle}
            </span>
          )}
          {spec.tempBed && (
            <span className="inline-flex items-center gap-1.5" title="热床温度">
              <SquareStack className="h-3.5 w-3.5 text-[#ffb14c]" />
              {spec.tempBed}
            </span>
          )}
          {spec.finish && spec.finish !== 'glossy' && <span>{FINISH_LABEL[spec.finish]}</span>}
          {spec.product ? (
            <>
              <span>AMS · {spec.product.amsStatus}</span>
              {productLabels(spec.product, spec.colorCode).map((label) => (
                <span className="selectable break-all" key={label}>
                  {label}
                </span>
              ))}
              {spec.product.barcode && <span className="selectable">条码 {spec.product.barcode}</span>}
              {spec.extra?.colorRef && <span>参考色值</span>}
            </>
          ) : (
            !spec.amsCompatible && <span className="text-warn">不建议进 AMS</span>
          )}
        </div>

        {/* 每卷一个料卷，点选后在下方编辑；末尾是入库 */}
        <div className="-mx-1 mt-4 grid grid-cols-5 gap-1">
          {rolls.map((r) => {
            const on = r.id === roll?.id;
            return (
              <button
                key={r.id}
                type="button"
                title={`${r.location}，${STATUS_META[r.status].label}`}
                aria-pressed={on}
                aria-label={`${r.location}，${STATUS_META[r.status].label}，${formatWeight(r.remainingG)}`}
                onClick={() => setRollId(r.id)}
                className={`flex flex-col items-center gap-1.5 rounded-lg px-1 pb-2 pt-2.5 transition ${on ? 'bg-white/10' : 'hover:bg-white/5'}`}
              >
                <span className="relative">
                  <SpoolGlyph
                    {...look}
                    fill={r.remainingG / Math.max(1, r.initialWeightG)}
                    format={r.format}
                    size={46}
                  />
                  <span
                    className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-panel"
                    style={{ backgroundColor: STATUS_META[r.status].color }}
                  />
                </span>
                <span className={`num text-xs ${on ? 'text-fg' : 'text-dim'}`}>
                  {formatWeight(r.remainingG)}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            aria-expanded={showAdd}
            onClick={() => setAdding((v) => !v)}
            className={`flex flex-col items-center gap-1.5 rounded-lg px-1 pb-2 pt-2.5 transition hover:bg-white/5 hover:text-fg ${showAdd ? 'text-fg' : 'text-dim'}`}
          >
            <span className="flex h-[46px] w-[46px] items-center justify-center rounded-full border border-dashed border-line-2">
              <Plus className={`h-4 w-4 transition-transform duration-200 ${showAdd ? 'rotate-45' : ''}`} />
            </span>
            <span className="text-xs">入库</span>
          </button>
        </div>
        {showAdd && (
          <div className="a-rise mt-2 rounded-lg bg-stage p-2.5">
            <AddRolls
              look={look}
              locations={locations}
              defaultLocation={defaultLocation}
              onAdd={(format, count, location) => {
                onAdd(spec.id, format, count, location);
                setAdding(false);
              }}
            />
          </div>
        )}

        {roll && (
          <div className="mt-5">
            <RollEditor
              key={roll.id}
              spool={roll}
              spec={spec}
              specs={specs}
              allSpools={allSpools}
              tare={tare}
              locations={locations}
              onUpdate={(patch) => onUpdateSpool(roll.id, patch)}
              onMove={(loc) => onMoveSpool(roll, loc)}
              onRecolor={() => onRecolor(roll)}
              onDelete={() => onDeleteSpool(roll.id)}
            />
          </div>
        )}

        <details className="group mt-3 border-t border-line pt-3">
          <summary className="flex h-8 list-none items-center gap-2 text-[13px] text-dim hover:text-fg">
            <Barcode className="h-4 w-4" />
            包装条码
            <span className="num ml-auto text-faint">{spec.barcodes.length || '未绑定'}</span>
            <ChevronDown className="h-3.5 w-3.5 -rotate-90 transition-transform group-open:rotate-0" />
          </summary>
          <div className="mt-2 space-y-2">
            {spec.barcodes.map((code) => (
              <div
                key={code}
                className="flex items-center justify-between rounded-lg bg-white/5 pl-3 font-mono text-[13px]"
              >
                <span className="selectable">{code}</span>
                <IconButton label={`解绑 ${code}`} onClick={() => onUnbindBarcode(code, spec.id)}>
                  <X className="h-3.5 w-3.5" />
                </IconButton>
              </div>
            ))}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                bind();
              }}
            >
              <input
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="输入条码"
                className="field"
              />
              <Button type="submit" disabled={!barcode.trim()}>
                绑定
              </Button>
            </form>
          </div>
        </details>
      </div>
    </aside>
  );

  if (docked) return <div className="absolute inset-y-0 right-0 z-30">{panel}</div>;
  return (
    <div
      className="a-fade fixed inset-0 z-40 flex justify-end bg-black/45"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {panel}
    </div>
  );
};
