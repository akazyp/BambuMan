import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Printer,
  Warehouse,
  X,
} from 'lucide-react';
import type { ScanEntry } from '../types';
import { formatSpoolType, formatWeightLabel } from '../api';
import { SpoolGlyph } from '../../desktop/components/SpoolGlyph';
import { lookOf } from '../../desktop/look';

interface ResultCardProps {
  entry: ScanEntry;
  undoing: boolean;
  repeating: boolean;
  disabled?: boolean;
  onPlace?: (entry: ScanEntry, tab: 'machine' | 'shelf') => void;
  onUndo: (entry: ScanEntry) => void;
  onEdit: (entry: ScanEntry) => void;
  onRepeat: (entry: ScanEntry) => void;
  onSwitchToAdd: () => void;
  onDismiss: () => void;
}

export const ResultCard: React.FC<ResultCardProps> = ({
  entry,
  undoing,
  repeating,
  disabled = false,
  onUndo,
  onPlace,
  onEdit,
  onRepeat,
  onSwitchToAdd,
  onDismiss,
}) => {
  const isAdded = entry.status === 'added' || entry.status === 'bound';
  const isLookup = entry.status === 'lookup';
  const isNotFound = entry.status === 'not_found';

  const canUndo = entry.status === 'added' && !entry.undone && entry.spoolIds.length > 0 && !entry.mounted;
  const canEdit =
    entry.status === 'added' &&
    !entry.undone &&
    !entry.mounted &&
    entry.matchReason === 'memory' &&
    Boolean(entry.scanId);
  const canRepeat = entry.status === 'added' && !entry.undone && Boolean(entry.scanId);

  const ringCls = entry.pendingRepeat
    ? 'ring-[#f5a524]/45'
    : entry.undone
      ? 'ring-white/10'
      : isAdded
        ? 'ring-[#14c65a]/40'
        : isLookup
          ? 'ring-sky-400/40'
          : isNotFound
            ? 'ring-[#f5a524]/35'
            : 'ring-[#ff6b61]/35';

  const spec = entry.spec;
  const displayTitle = spec
    ? [entry.brandName, spec.series, spec.colorName].filter(Boolean).join(' · ')
    : (entry.message ?? '未识别到耗材');

  const locations = entry.locations?.filter((loc) => isLookup || loc !== '未分配') ?? [];
  const weightText = isLookup
    ? `合计剩余 ${formatWeightLabel(entry.totalRemainingG)}`
    : `净重 ${formatWeightLabel(entry.netWeightG ?? spec?.netWeightG)}`;
  const busy = undoing || repeating || disabled;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`a-card relative rounded-xl bg-[#17191c] p-3 ring-1 ${ringCls}`}
    >
      <button
        type="button"
        aria-label="收起结果"
        onClick={onDismiss}
        className="absolute right-0.5 top-0.5 inline-flex h-9 w-9 items-center justify-center rounded-full text-[#80858e] active:bg-white/10"
      >
        <X className="h-3.5 w-3.5" />
      </button>

      {disabled && (
        <div className="mb-1 pr-7 text-xs font-medium text-[#fbbf24]">
          上次结果 {entry.time} · 重连后请重新核对
        </div>
      )}
      <div className="flex items-center gap-3 pr-6">
        {spec ? (
          <SpoolGlyph
            {...lookOf(spec)}
            format={entry.format ?? 'spool'}
            size={42}
            className={entry.undone ? 'opacity-45' : ''}
          />
        ) : (
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
              isNotFound ? 'bg-[#f5a524]/15 text-[#fbbf24]' : 'bg-[#ff6b61]/15 text-[#ff8b83]'
            }`}
          >
            {isNotFound ? <Search className="h-5 w-5" /> : <AlertCircle className="h-5 w-5" />}
          </div>
        )}

        <div className="min-w-0 flex-1">
          {/* 状态标签行 */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
            {entry.pendingRepeat ? (
              <span className="inline-flex items-center gap-1 text-[#fbbf24]">
                <AlertCircle className="h-3.5 w-3.5" />
                追加结果待确认
              </span>
            ) : entry.undone ? (
              <span className="inline-flex items-center gap-1 text-[#a9adb5]">已撤销</span>
            ) : entry.status === 'added' ? (
              <>
                <span className="inline-flex items-center gap-1 text-[#4ade80]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  已入库 +{entry.addedCount || 1}
                </span>
                <span className="text-xs font-normal text-dim">{formatSpoolType(entry.format)}</span>
                {entry.matchReason === 'memory' && (
                  <span className="text-xs font-normal text-dim">· 按上次记录</span>
                )}
              </>
            ) : entry.status === 'bound' ? (
              <span className="inline-flex items-center gap-1 text-[#4ade80]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                已更新绑定
              </span>
            ) : isLookup ? (
              <span className="inline-flex items-center gap-1 text-sky-300">
                <Search className="h-3.5 w-3.5" />
                {entry.totalCount == null ? '库存待核对' : entry.totalCount ? '查到库存' : '暂无库存'}
              </span>
            ) : isNotFound ? (
              <span className="text-[#fbbf24]">库里暂无这款料</span>
            ) : entry.status === 'unbound' ? (
              <span className="text-[#ff8b83]">请手动选款，核对 {entry.code}</span>
            ) : (
              <span className="text-sm font-semibold text-[#f2f3f5]">
                {entry.message ?? '请靠近标签参数区重试'}
              </span>
            )}
          </div>

          {/* 主标题 */}
          {spec && <div className="mt-0.5 truncate text-sm font-bold text-[#f2f3f5]">{displayTitle}</div>}
          {entry.status === 'unbound' && entry.message && (
            <div className="mt-0.5 text-xs text-[#d4d7dd]">{entry.message}</div>
          )}

          {/* 副信息：库存数量、色号、重量、位置 */}
          {spec && (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#a9adb5]">
              <span>
                {disabled || entry.pendingRepeat ? '当时' : '现有'}{' '}
                <strong className="num font-semibold text-[#f2f3f5]">{entry.totalCount ?? '—'}</strong> 卷
              </span>
              <span>{spec.diameterMm ?? 1.75} mm</span>
              <span>{weightText}</span>
              {spec.colorCode && (
                <span className="num max-w-full break-all text-xs text-dim">色号 {spec.colorCode}</span>
              )}
              {locations.length > 0 && <span className="break-all">{locations.join(' / ')}</span>}
            </div>
          )}
        </div>
      </div>

      {entry.replayed && !entry.undone && (
        <div className="mt-1 text-xs text-[#4ade80]">已取回上次回执，没有重复入库</div>
      )}
      {entry.pendingRepeat && (
        <div className="mt-2 text-xs text-[#fbbf24]">还没收到回执，请重试同一笔，先别重新扫码。</div>
      )}
      <div className="result-actions">
        {onPlace &&
          !entry.pendingRepeat &&
          entry.status === 'added' &&
          !entry.undone &&
          entry.spoolIds.length > 0 && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-label="放入打印机"
                disabled={busy}
                onClick={() => onPlace(entry, 'machine')}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-accent/15 text-xs font-semibold text-[#4ade80] active:bg-accent/25"
              >
                <Printer size={15} />
                <span className="result-full">放入打印机</span>
                <span className="result-short">上机</span>
              </button>
              <button
                type="button"
                aria-label="选择收纳位置"
                disabled={busy}
                onClick={() => onPlace(entry, 'shelf')}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-white/8 text-xs font-semibold active:bg-white/15"
              >
                <Warehouse size={15} />
                <span className="result-full">选择收纳位置</span>
                <span className="result-short">收纳</span>
              </button>
            </div>
          )}
        {/* 单手操作行 */}
        {(canRepeat || canEdit || canUndo || isNotFound) && (
          <div className="mt-2 flex items-center gap-2 border-t border-white/8 pt-2">
            {canRepeat && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onRepeat(entry)}
                className="inline-flex h-10 flex-1 items-center justify-center gap-1 rounded-lg bg-[#14c65a]/16 px-3 text-xs font-bold text-[#4ade80] transition active:scale-[0.98] disabled:opacity-50"
              >
                {repeating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : entry.pendingRepeat ? (
                  <RotateCcw className="h-3.5 w-3.5" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                {entry.pendingRepeat ? '重试同一笔' : '同款 +1'}
              </button>
            )}

            {canEdit && !entry.pendingRepeat && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onEdit(entry)}
                className="inline-flex h-10 items-center justify-center gap-1 rounded-lg bg-white/8 px-3 text-xs font-semibold text-[#f2f3f5] ring-1 ring-white/12 transition active:scale-[0.98] disabled:opacity-50"
              >
                <Pencil className="h-3.5 w-3.5 text-[#a9adb5]" />
                改一下
              </button>
            )}

            {canUndo && !entry.pendingRepeat && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onUndo(entry)}
                className="inline-flex h-10 items-center justify-center gap-1 rounded-lg bg-white/8 px-3 text-xs font-semibold text-fg transition active:scale-[0.98] disabled:opacity-50"
              >
                {undoing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                撤销
              </button>
            )}

            {isNotFound && (
              <button
                type="button"
                disabled={disabled}
                onClick={onSwitchToAdd}
                className="inline-flex h-10 flex-1 items-center justify-center rounded-xl bg-[#14c65a] px-3 text-xs font-bold text-[#04210f] transition active:scale-[0.98] disabled:opacity-50"
              >
                切到入库
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
