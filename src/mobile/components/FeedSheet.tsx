import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronRight, Printer, X } from 'lucide-react';
import {
  groupStatus,
  externalPrinter,
  isFeed,
  shortFeedName,
  type FeedChoices,
  type FeedRoll,
} from '@shared/feeds';
import { loadPlacement, MobileApiError, savePlacement, formatWeightLabel } from '../api';
import { SpoolGlyph } from '../../desktop/components/SpoolGlyph';

export interface FeedIntent {
  tab: 'machine' | 'shelf' | 'manage';
  ids?: string[];
}
const row =
  'flex min-h-14 w-full items-center gap-3 rounded-xl bg-raised px-3 py-2 text-left text-sm active:bg-lift';
const primary = 'h-12 flex-1 rounded-xl bg-accent text-sm font-semibold text-accent-ink disabled:opacity-40';
const select = 'min-h-11 max-w-[62%] rounded-lg bg-lift px-2 text-sm';
const details = (s: FeedRoll) => (
  <div className="min-w-0 flex-1">
    <div className="break-words text-sm font-medium">{s.title}</div>
    <div className="mt-1 text-xs text-dim">
      {s.location}
      {s.sourceLocation && ' · ' + s.sourceLocation + '供料'} {formatWeightLabel(s.remainingG)}
    </div>
  </div>
);

export function FeedSheet({
  intent,
  token,
  update,
  onClose,
  onSaved,
  onExpired,
}: {
  intent: FeedIntent;
  update?: FeedChoices;
  token: string;
  onClose: () => void;
  onSaved: (data: FeedChoices, message: string) => void;
  onExpired: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [initial, setData] = useState<FeedChoices>();
  const [snapshot, setSnapshot] = useState<FeedChoices>();
  // 选好目标后只显示用户刚才看到的记录。提交时服务器会重新校验，防止远程换卷后误确认。
  const data = snapshot ?? (refresh ? initial : (update ?? initial));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [id, setId] = useState(intent.ids?.length === 1 ? intent.ids[0] : '');
  const [dest, setDest] = useState('');
  const [tab, setTab] = useState(intent.tab);
  const [query, setQuery] = useState('');
  const [returnTo, setReturnTo] = useState<string>();
  const [source, setSource] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const managing = intent.tab === 'manage';
  const roll = data?.rolls.find((s) => s.id === id);
  const old = data?.rolls.find((s) => s.location === dest && s.id !== id && isFeed(dest));
  const [confirmed, setConfirmed] = useState(false);
  const warning = isFeed(dest) && !externalPrinter(dest) && roll?.amsWarning;
  const ready = !!roll && !!dest;
  const takingOff = managing && tab === 'shelf' && !!roll && isFeed(roll.location);
  const close = () => {
    if (!busy) onClose();
  };
  const reset = () => {
    setConfirmed(false);
    setSnapshot(undefined);
    setId(intent.ids?.length === 1 ? intent.ids[0] : '');
    setDest('');
    setTab(intent.tab);
    setSource('');
    setQuery('');
    setReturnTo(undefined);
    setError('');
  };
  useEffect(() => {
    const ac = new AbortController();
    loadPlacement(token, ac.signal)
      .then(setData)
      .catch((e) => {
        if (ac.signal.aborted) return;
        if (e instanceof MobileApiError && e.kind === 'auth') return onExpired();
        setError(e.userMessage || '位置读取失败，请重试');
      });
    return () => ac.abort();
  }, [refresh, token, onExpired]);
  useEffect(() => {
    body.current?.scrollTo(0, 0);
  }, [tab, id, dest]);
  const choose = (loc: string, held?: FeedRoll) => {
    setSnapshot(data);
    setConfirmed(false);
    setDest(loc);
    setSource(held?.id === id ? held.sourceLocation || '' : '');
    setReturnTo(undefined);
  };
  const submit = async () => {
    if (!roll || !dest || busy || (warning && !confirmed)) return;
    setBusy(true);
    try {
      const next = await savePlacement(token, {
        spoolId: roll.id,
        updatedAt: roll.updatedAt,
        location: dest,
        confirmAmsRisk: !!warning && confirmed,
        replaceId: old?.id,
        returnTo: old ? returnTo : undefined,
        sourceLocation: source || undefined,
      });
      onSaved(next, (isFeed(dest) ? '已关联 ' : '已移到') + dest);
    } catch (err) {
      if (err instanceof MobileApiError && err.kind === 'auth') return onExpired();
      setError(err instanceof MobileApiError ? err.userMessage : '请重新核对位置');
    } finally {
      setBusy(false);
    }
  };
  const candidates =
    data?.rolls.filter(
      (s) =>
        (intent.ids
          ? intent.ids.includes(s.id)
          : s.location !== dest && !isFeed(s.location) && s.diameter === 1.75 && s.remainingG > 0) &&
        (!query || (s.title + ' ' + s.location).toLowerCase().includes(query.trim().toLowerCase())),
    ) ?? [];
  const choosingRoll = !roll && (!!intent.ids || !!dest);
  const title = takingOff
    ? '取下耗材'
    : ready
      ? old
        ? '更换耗材'
        : isFeed(dest)
          ? '确认供料位置'
          : '确认收纳位置'
      : choosingRoll
        ? '选择料卷'
        : tab === 'shelf'
          ? '选择收纳位置'
          : managing
            ? '打印机'
            : '放入打印机';
  const showBack = !!dest || (managing && !!id) || (intent.ids && intent.ids.length > 1 && !!id);
  const showRoll = (s: FeedRoll) => (
    <>
      <SpoolGlyph hex={s.color} size={40} />
      {details(s)}
    </>
  );
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="mobile-dialog fixed inset-x-0 z-50 flex items-end justify-center bg-black/65"
      onClick={close}
    >
      <div
        className="a-sheet flex max-h-[90%] w-full max-w-[480px] flex-col rounded-t-2xl border-t border-white/10 bg-panel pb-[max(16px,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center gap-2 px-4 py-3">
          {showBack && (
            <button
              aria-label="返回"
              disabled={busy}
              onClick={reset}
              className="grid size-9 place-items-center"
            >
              <ArrowLeft size={18} />
            </button>
          )}
          <h2 className="flex-1 text-base font-semibold">{title}</h2>
          <button
            className="grid size-11 place-items-center rounded-full bg-white/8"
            aria-label="关闭"
            data-close-sheet
            onClick={close}
          >
            <X size={16} />
          </button>
        </div>
        <div ref={body} className="min-h-0 space-y-2 overflow-y-auto px-4 pb-1">
          {error ? (
            <div role="alert" className="rounded-xl bg-danger/10 p-4 text-sm text-[#ffa39b]">
              {error}
              <button
                className="ml-3 font-medium underline"
                onClick={() => {
                  reset();
                  setData(undefined);
                  setRefresh((v) => v + 1);
                }}
              >
                重新核对
              </button>
            </div>
          ) : !data ? (
            <p className="p-6 text-center text-sm text-dim">正在读取位置…</p>
          ) : (
            <>
              {roll && <div className={row + ' mb-4 bg-stage!'}>{showRoll(roll)}</div>}
              {ready ? (
                <>
                  {!takingOff && (
                    <p className="rounded-xl bg-accent/10 px-3 py-3 text-sm font-medium text-[#4ade80]">
                      {isFeed(dest) ? '关联到 ' : '移到 '}
                      {dest}
                    </p>
                  )}
                  {warning && (
                    <div className="rounded-xl bg-warn/10 px-3 py-2 text-sm">
                      <p className="leading-5 text-warn">{warning}</p>
                      <label className="flex min-h-12 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) => setConfirmed(e.target.checked)}
                          className="size-5 shrink-0"
                        />
                        我已核对实物，仍要登记到此槽位
                      </label>
                    </div>
                  )}
                  {externalPrinter(dest) && (
                    <label className="flex items-center justify-between text-sm">
                      料卷放在
                      <select className={select} value={source} onChange={(e) => setSource(e.target.value)}>
                        <option value="">打印机外挂料架</option>
                        {data.shelves
                          .filter((n) => n !== '未分配')
                          .map((n) => (
                            <option key={n} value={n}>
                              {n}（直接供料）
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  {old && (
                    <>
                      <h3 className="pt-3 text-xs text-dim">换下这卷耗材</h3>
                      <div className={row}>{showRoll(old)}</div>
                    </>
                  )}
                  {(old || takingOff) && (
                    <label className="flex items-center justify-between text-sm">
                      取下后放到
                      <select
                        className={select}
                        value={
                          takingOff
                            ? dest
                            : (returnTo ?? old?.returnLocation ?? old?.sourceLocation ?? '未分配')
                        }
                        onChange={(e) => (takingOff ? setDest(e.target.value) : setReturnTo(e.target.value))}
                      >
                        {data.shelves.map((n) => (
                          <option key={n}>{n}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {(isFeed(dest) || isFeed(roll.location)) && (
                    <p className="pt-2 text-xs text-dim">只更新库存记录，进退料请在打印机上操作。</p>
                  )}
                </>
              ) : choosingRoll ? (
                <>
                  {dest && (
                    <p className="pb-2 text-xs text-dim">{dest} · 可选择库存里未上机的 1.75 mm 耗材</p>
                  )}
                  {!intent.ids && (
                    <input
                      className="mb-2 h-11 w-full rounded-xl bg-stage px-3"
                      placeholder="搜索品牌、系列、颜色、位置"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  )}
                  {candidates.map((s, i) => (
                    <button
                      key={s.id}
                      className={row}
                      onClick={() => {
                        setConfirmed(false);
                        setId(s.id);
                      }}
                    >
                      {intent.ids && <span className="text-xs text-dim">第 {i + 1} 卷</span>}
                      {showRoll(s)}
                      <ChevronRight size={16} />
                    </button>
                  ))}
                  {!candidates.length && <p className="py-5 text-center text-sm text-dim">暂无可选耗材</p>}
                </>
              ) : tab === 'shelf' ? (
                data.shelves.map((n) => (
                  <button key={n} className={row} onClick={() => choose(n)}>
                    <span className="flex-1 break-all">{n}</span>
                    {roll?.location === n ? (
                      <Check className="text-accent" size={16} />
                    ) : (
                      <ChevronRight size={16} />
                    )}
                  </button>
                ))
              ) : (
                <>
                  {roll && roll.diameter !== 1.75 && (
                    <p className="text-sm text-warn">当前打印机仅支持 1.75 mm 耗材</p>
                  )}
                  {!data.groups.some((g) => g.slots.length) && (
                    <p className="py-5 text-sm text-dim">请先在电脑端添加打印机</p>
                  )}
                  {data.groups.map((g) => (
                    <section key={g.printerNo} className="space-y-2">
                      <h3 className="flex items-center gap-2 py-1 text-sm text-dim">
                        <Printer size={16} />
                        {g.name}
                        <span className={'ml-auto text-xs ' + (g.online ? 'text-accent' : 'text-faint')}>
                          {groupStatus(g)}
                        </span>
                      </h3>
                      {g.slots.map((loc) => {
                        const s = data.rolls.find((r) => r.location === loc);
                        const hint = g.hints?.[loc];
                        return (
                          <div key={loc} className="rounded-xl bg-raised">
                            <button
                              type="button"
                              className={row + ' disabled:opacity-45'}
                              disabled={g.locked || (!!roll && roll.diameter !== 1.75)}
                              onClick={() => choose(loc, s)}
                            >
                              <span
                                className={
                                  'w-[70px] shrink-0 font-medium ' +
                                  (externalPrinter(loc) ? 'text-[#4ade80]' : '')
                                }
                              >
                                {shortFeedName(loc)}
                                {g.active === loc && (
                                  <span className="mt-0.5 block text-xs text-accent">正在供料</span>
                                )}
                              </span>
                              {s ? (
                                <>
                                  <SpoolGlyph hex={s.color} size={32} />
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-[13px]">{s.title}</p>
                                    <p className="text-xs text-dim">
                                      {formatWeightLabel(s.remainingG)}
                                      {s.sourceLocation && ' · ' + s.sourceLocation}
                                    </p>
                                    {hint && <p className="text-xs text-dim">{hint}</p>}
                                  </div>
                                </>
                              ) : (
                                <span className="flex-1 text-xs text-dim">
                                  未关联{hint && <span className="mt-0.5 block">{hint}</span>}
                                </span>
                              )}
                              {s && s.id === id ? (
                                <Check className="text-accent" size={16} />
                              ) : (
                                <ChevronRight className="text-dim" size={16} />
                              )}
                            </button>
                            {managing && s && (
                              <div className="mx-3 flex items-center border-t border-white/8 text-xs font-medium">
                                <button
                                  className="h-10 flex-1 text-dim"
                                  onClick={() => {
                                    setSnapshot(data);
                                    setId(s.id);
                                    setTab('shelf');
                                    setDest(s.returnLocation ?? s.sourceLocation ?? '未分配');
                                  }}
                                >
                                  取下
                                </button>
                                {!g.locked && externalPrinter(loc) && (
                                  <button
                                    className="h-10 flex-1 text-dim"
                                    onClick={() => {
                                      setSnapshot(data);
                                      setId(s.id);
                                      setDest(loc);
                                      setSource(s.sourceLocation || '');
                                    }}
                                  >
                                    供料位置
                                  </button>
                                )}
                                {!g.locked && (
                                  <button
                                    className="h-10 flex-1 text-[#4ade80]"
                                    onClick={() => choose(loc, s)}
                                  >
                                    更换
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </section>
                  ))}
                </>
              )}
            </>
          )}
        </div>
        {ready && !error && (
          <div className="flex shrink-0 gap-2 px-4 pt-4">
            <button className="h-12 rounded-xl bg-lift px-5 text-sm" onClick={close}>
              取消
            </button>
            <button disabled={busy || (!!warning && !confirmed)} className={primary} onClick={submit}>
              {busy
                ? '正在保存…'
                : takingOff
                  ? '确认取下'
                  : old
                    ? '确认更换'
                    : isFeed(dest)
                      ? '确认关联'
                      : '确认移动'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
