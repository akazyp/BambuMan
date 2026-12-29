import React, { useMemo, useState } from 'react';
import { CheckCircle2, ChevronRight, ClipboardCheck, Scale, X } from 'lucide-react';
import type { DatabaseSchema, InventoryReview, WeighedSpool, SpoolItem } from '@shared/types';
import { printerProfiles } from '@shared/printers';
import { userGuide } from '@shared/guidance';
import { formatWeight, matchesQuery, specHaystack } from '../labels';
import { Button, IconButton, Modal, SearchField, Segmented, TopBar } from './ui';

interface RecordProps {
  db: DatabaseSchema;
  printerNo?: number;
  onPrinter: (no: number) => void;
  onSelectSpool: (specId: string, id: string) => void;
  onResolve: (id: string, weights: WeighedSpool[]) => Promise<void>;
}

type Tab = 'pending' | 'completed' | 'auto';
const date = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const displayTime = (iso: string) =>
  Number.isFinite(Date.parse(iso)) ? date.format(new Date(iso)) : '时间未知';
const title = (r: InventoryReview) =>
  r.kind === 'rfid' ? (r.slotLabel || 'AMS') + ' · 标签识别' : r.subtaskName || '未命名打印任务';
const source = (r: { sourceFile?: string; plate?: number }) =>
  [r.sourceFile, r.plate && '第 ' + r.plate + ' 盘'].filter(Boolean).join(' · ');

export function PrintRecords({ db, printerNo, onPrinter, onSelectSpool, onResolve }: RecordProps) {
  const [filter, setFilter] = useState(printerNo ?? 0);
  const [current, setCurrent] = useState<InventoryReview>();
  const [query, setQuery] = useState('');
  const profiles = printerProfiles(db.settings);
  const all = db.reviews ?? [];
  const jobs = db.printDeductions ?? [];
  const machines = Array.from(new Set([...profiles, ...all, ...jobs].map((p) => p.printerNo ?? 1))).sort(
    (a, b) => a - b,
  );
  const device = (r: { printerNo?: number }) => !filter || (r.printerNo ?? 1) === filter;
  const reviews = all.filter(device);
  const count = reviews.filter((r) => !r.resolvedAt).length;
  const [tab, setTab] = useState<Tab>(() => (count || !jobs.length ? 'pending' : 'auto'));
  const specs = useMemo(() => new Map(db.specs.map((s) => [s.id, s])), [db.specs]);
  const rolls = useMemo(() => new Map(db.spools.map((s) => [s.id, s])), [db.spools]);
  const label = (id: string) => {
    const spec = specs.get(id);
    return spec ? spec.series + ' · ' + spec.colorName : '原色卡已移除';
  };
  const q = query.trim().toLowerCase();
  const rows = reviews.filter(
    (r) =>
      !!r.resolvedAt === (tab === 'completed') &&
      (!q ||
        matchesQuery(
          [title(r), r.reason, source(r), r.jobKey, ...(r.adjustments ?? []).map((a) => label(a.specId))]
            .join(' ')
            .toLowerCase(),
          q,
        )),
  );
  const deductions = jobs
    .filter(device)
    .filter(
      (j) =>
        !q ||
        matchesQuery(
          [j.subtaskName, source(j), j.jobKey, ...j.items.map((a) => label(a.specId) + ' ' + a.slotLabel)]
            .join(' ')
            .toLowerCase(),
          q,
        ),
    );
  const empty = tab === 'auto' ? !deductions.length : !rows.length;
  const item = (specId: string, id: string, place: string, from: number, to: number) => {
    const roll = rolls.get(id);
    return (
      <button
        type="button"
        key={id}
        disabled={!roll}
        onClick={() => roll && onSelectSpool(roll.specId, id)}
        className="flex w-full items-center gap-3 rounded-md bg-stage px-3 py-2 text-left text-[13px] enabled:hover:bg-white/8"
      >
        <span
          className="size-3 shrink-0 rounded-full border border-line"
          style={{ backgroundColor: specs.get(specId)?.colorHex }}
        />
        <span className="min-w-0 flex-1 truncate">{label(specId)}</span>
        <span className="max-w-48 truncate text-dim">{place}</span>
        <span className="num whitespace-nowrap">
          {from} → {to} g
        </span>
        {roll ? (
          <ChevronRight size={14} className="text-dim" />
        ) : (
          <span className="text-xs text-dim">已删除</span>
        )}
      </button>
    );
  };
  return (
    <section className="flex h-full flex-col">
      <TopBar title="打印记录" meta={count ? count + ' 条待核对' : '暂无待核对记录'}>
        {machines.length > 0 && (
          <select
            aria-label="筛选打印机"
            className="field max-w-40"
            value={filter}
            onChange={(e) => setFilter(Number(e.target.value))}
          >
            <option value={0}>全部打印机</option>
            {machines.map((no) => (
              <option key={no} value={no}>
                {no}号机
              </option>
            ))}
          </select>
        )}
        <SearchField className="w-52" value={query} onChange={setQuery} placeholder="搜任务、槽位或材料" />
      </TopBar>
      <div className="mb-4 flex items-center gap-4 px-6">
        <Segmented<Tab>
          label="记录类型"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'pending', label: '待核对' + (count ? ' ' + count : '') },
            { value: 'completed', label: '已核对' },
            { value: 'auto', label: '自动扣料' },
          ]}
        />
        <span className="truncate text-xs text-dim">
          {tab === 'auto'
            ? '每台打印机保留最近 50 笔扣料明细'
            : tab === 'pending'
              ? '设备信息不完整时保留原库存，等待你核对实物。'
              : '可回看确认时间和称重前后的余量。'}
        </span>
      </div>
      <div key={tab + filter} className="min-h-0 flex-1 overflow-y-auto px-6 pb-16">
        {empty && (
          <div className="flex min-h-[48vh] flex-col items-center justify-center gap-3 text-center">
            {tab === 'pending' && !q ? (
              <CheckCircle2 className="size-10 text-accent" strokeWidth={1.5} />
            ) : (
              <ClipboardCheck className="size-10 text-dim" strokeWidth={1.5} />
            )}
            <h2 className="font-medium">
              {q
                ? '没有匹配的记录'
                : tab === 'pending'
                  ? '目前没有待核对的记录'
                  : tab === 'completed'
                    ? '还没有手动核对的记录'
                    : '还没有自动扣料记录'}
            </h2>
            {q ? (
              <Button onClick={() => setQuery('')}>清除搜索</Button>
            ) : (
              <p className="max-w-sm text-[13px] leading-relaxed text-dim">
                {tab === 'auto'
                  ? '第三方耗材完成打印后，这里会显示能对应到具体料卷的切片用量。'
                  : '打印用量或 AMS 标签无法确认时，记录会保存在这里。重启应用后也能继续处理。'}
              </p>
            )}
          </div>
        )}
        <div className="mx-auto max-w-4xl space-y-3">
          {tab !== 'auto'
            ? rows.map((r) => (
                <article key={r.id} className="rounded-xl border border-line bg-panel p-4">
                  <div className="flex items-center justify-between gap-4 text-xs text-dim">
                    <span>
                      {r.printerNo}号机 {displayTime(r.observedAt)}
                    </span>
                    <span className={r.resolvedAt ? 'text-accent' : 'text-warn'}>
                      {r.resolvedAt
                        ? displayTime(r.resolvedAt) + ' 已核对'
                        : r.kind === 'rfid'
                          ? '未自动关联'
                          : '未自动扣料'}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <h2 className="truncate text-[15px] font-medium" title={title(r)}>
                        {title(r)}
                      </h2>
                      {source(r) && (
                        <p title={source(r)} className="mt-1 truncate text-xs text-dim">
                          {source(r)}
                        </p>
                      )}
                      <p className="mt-1.5 break-words text-[13px] leading-relaxed text-dim">{r.reason}</p>
                    </div>
                    {!r.resolvedAt && (
                      <div className="flex shrink-0 gap-2">
                        {profiles.some((p) => p.printerNo === r.printerNo) && (
                          <Button kind="ghost" onClick={() => onPrinter(r.printerNo)}>
                            查看设备
                          </Button>
                        )}
                        <Button onClick={() => setCurrent(r)}>核对实物</Button>
                      </div>
                    )}
                  </div>
                  {r.resolvedAt && (
                    <div className="mt-3 space-y-1">
                      {r.adjustments?.length ? (
                        r.adjustments.map((a) => item(a.specId, a.spoolId, a.location, a.beforeG, a.afterG))
                      ) : (
                        <p className="text-xs text-dim">核对时未调整余量</p>
                      )}
                    </div>
                  )}
                </article>
              ))
            : deductions.map((j) => (
                <article key={j.id} className="rounded-xl border border-line bg-panel p-4">
                  <div className="flex justify-between gap-4 text-xs text-dim">
                    <span>
                      {j.printerNo ?? 1}号机 {displayTime(j.deductedAt)}
                    </span>
                    <span className="num text-accent">
                      库存减少 {formatWeight(j.items.reduce((n, i) => n + i.beforeG - i.afterG, 0))}
                    </span>
                  </div>
                  <h2 className="mt-2 truncate text-[15px] font-medium" title={j.subtaskName}>
                    {j.subtaskName}
                  </h2>
                  <p className="mt-1 truncate text-xs text-dim" title={source(j)}>
                    {[
                      source(j),
                      '切片用量 ' + Number(j.items.reduce((n, i) => n + i.usedG, 0).toFixed(1)) + ' g',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <div className="mt-3 space-y-1">
                    {j.items.map((a) => item(a.specId, a.spoolId, a.slotLabel, a.beforeG, a.afterG))}
                  </div>
                </article>
              ))}
        </div>
      </div>
      {current && (
        <ReviewModal
          key={current.id}
          db={db}
          review={current}
          onClose={() => setCurrent(undefined)}
          onResolve={onResolve}
        />
      )}
    </section>
  );
}

function ReviewModal({
  db,
  review,
  onClose,
  onResolve,
}: Pick<RecordProps, 'db' | 'onResolve'> & {
  review: InventoryReview;
  onClose: () => void;
}) {
  const [weigh, setWeigh] = useState(false);
  const [query, setQuery] = useState('');
  const [changes, setChanges] = useState<Array<{ roll: SpoolItem; grams: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const specs = useMemo(() => new Map(db.specs.map((s) => [s.id, s])), [db.specs]);
  const brands = useMemo(() => new Map(db.brands.map((b) => [b.id, b.shortName || b.name])), [db.brands]);
  const label = (s: SpoolItem) => {
    const p = specs.get(s.specId);
    return p
      ? [brands.get(p.brandId), p.series, p.colorName, p.colorCode].filter(Boolean).join(' · ')
      : '色卡已移除';
  };
  const priority = (s: SpoolItem) =>
    s.location === review.slotLabel
      ? 0
      : (s.amsSlot?.printerNo ?? s.externalFeed?.printerNo) === review.printerNo
        ? 1
        : s.status === 'empty'
          ? 3
          : 2;
  const candidates = weigh
    ? db.spools
        .filter((s) => {
          if (changes.some((c) => c.roll.id === s.id)) return false;
          const p = specs.get(s.specId);
          return (
            p &&
            (!query.trim() ||
              matchesQuery(
                specHaystack(p, brands.get(p.brandId) ?? '') + ' ' + s.location + ' ' + s.id.slice(-5),
                query,
              ))
          );
        })
        .sort((a, b) => priority(a) - priority(b) || b.updatedAt.localeCompare(a.updatedAt))
    : [];
  const stale = changes.some(
    (c) => !db.spools.some((s) => s.id === c.roll.id && s.updatedAt === c.roll.updatedAt),
  );
  const valid =
    !weigh ||
    (changes.length > 0 &&
      !stale &&
      changes.every(({ roll, grams }) => /^\d+$/.test(grams) && Number(grams) <= roll.initialWeightG));
  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await onResolve(
        review.id,
        weigh
          ? changes.map(({ roll, grams }) => ({
              id: roll.id,
              updatedAt: roll.updatedAt,
              remainingG: Number(grams),
            }))
          : [],
      );
      onClose();
    } catch (e) {
      setError(userGuide(e, 'database'));
      setBusy(false);
    }
  };
  const rollInfo = (roll: SpoolItem) => (
    <span className="min-w-0 flex-1 text-left text-[13px]">
      <span className="block truncate">{label(roll)}</span>
      <span className="mt-1 block truncate text-xs text-dim">
        {roll.location} {roll.remainingG} g 卷号 …{roll.id.slice(-5)}
      </span>
    </span>
  );
  return (
    <Modal
      title="核对实物"
      width={570}
      dismissible={!busy}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button kind="primary" disabled={!valid || busy} onClick={save}>
            {busy ? '保存中…' : weigh ? '保存称重并完成' : '确认无需调整'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-1 rounded-lg bg-stage p-3 text-[13px]">
          <p className="truncate">
            {review.printerNo}号机 {title(review)}
          </p>
          <p className="text-dim">{review.reason}</p>
          {source(review) && <p className="break-all text-xs text-dim">{source(review)}</p>}
          {review.trayUuid && <p className="text-xs text-dim">RFID 尾号 {review.trayUuid.slice(-6)}</p>}
        </div>
        <Segmented
          label="处理方式"
          value={weigh ? 'weigh' : 'skip'}
          options={[
            { value: 'skip', label: '只确认' },
            {
              value: 'weigh',
              label: (
                <>
                  <Scale size={15} /> 录入称重
                </>
              ),
            },
          ]}
          onChange={(v) => {
            setWeigh(v === 'weigh');
            setError('');
          }}
        />
        {!weigh ? (
          <p className="text-[13px] leading-6 text-dim">
            已核对实际用料、余量和位置后，确认这条记录。库存保持原样。
            {review.kind === 'rfid' && '如要绑定料卷，请到打印机页面操作。'}
          </p>
        ) : (
          <>
            <p className="text-[13px] leading-5 text-dim">
              选中一卷或多卷，填写去掉空盘后的剩余克数。保存后将替换这些料卷的当前余量。
            </p>
            {changes.map(({ roll, grams }) => (
              <div key={roll.id} className="flex items-center gap-3 rounded-lg border border-line p-3">
                {rollInfo(roll)}
                <label className="flex items-center gap-2 text-xs text-dim">
                  剩余
                  <input
                    className="field w-24!"
                    type="number"
                    min={0}
                    max={roll.initialWeightG}
                    step={1}
                    aria-label={label(roll) + ' 剩余克数'}
                    aria-invalid={!!grams && (!/^\d+$/.test(grams) || Number(grams) > roll.initialWeightG)}
                    placeholder={'0–' + roll.initialWeightG}
                    value={grams}
                    onChange={(e) =>
                      setChanges(
                        changes.map((c) => (c.roll.id === roll.id ? { ...c, grams: e.target.value } : c)),
                      )
                    }
                  />
                  g
                </label>
                <IconButton
                  label="取消选择这卷"
                  onClick={() => setChanges(changes.filter((c) => c.roll.id !== roll.id))}
                >
                  <X size={16} />
                </IconButton>
              </div>
            ))}
            {stale && (
              <p role="alert" className="text-sm text-warn">
                所选料卷已变更，请移除后重新选择。
              </p>
            )}
            {!stale && !valid && changes.length > 0 && (
              <p className="text-xs text-warn">每卷请填 0 到初始净重之间的整数克数。</p>
            )}
            <SearchField value={query} onChange={setQuery} placeholder="按品牌、颜色、位置或卷号尾号选料" />
            <div className="max-h-44 divide-y divide-line overflow-y-auto rounded-lg bg-stage">
              {candidates.slice(0, 100).map((s) => (
                <button
                  type="button"
                  key={s.id}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-white/8"
                  onClick={() => {
                    setChanges((prev) => [...prev, { roll: s, grams: '' }]);
                    setQuery('');
                    setError('');
                  }}
                >
                  <span
                    className="size-3 rounded-full border border-line"
                    style={{ backgroundColor: specs.get(s.specId)?.colorHex }}
                  />
                  {rollInfo(s)}
                  <span className="text-xs text-accent">选择</span>
                </button>
              ))}
              {!candidates.length && <p className="p-3 text-center text-xs text-dim">暂无可选的料卷</p>}
              {candidates.length > 100 && (
                <p className="p-2 text-center text-xs text-dim">已显示前 100 卷，请输入关键词缩小范围。</p>
              )}
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-warn">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
