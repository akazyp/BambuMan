import { sourceUrl } from '../../shared/project';
import React from 'react';
import { AlertCircle, Search, X } from 'lucide-react';
import type { ScanEntry } from '../types';
import { formatSpoolType } from '../api';
import { SpoolGlyph } from '../../desktop/components/SpoolGlyph';
import { lookOf } from '../../desktop/look';

interface HistorySheetProps {
  open: boolean;
  sessionAddedCount: number;
  entries: ScanEntry[];
  onPlace?: (item: ScanEntry) => void;
  onClose: () => void;
}

export const HistorySheet: React.FC<HistorySheetProps> = ({
  open,
  sessionAddedCount,
  entries,
  onPlace,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="本次扫描记录"
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/65"
      onClick={onClose}
    >
      <div
        className="a-sheet flex max-h-[72dvh] w-full max-w-[480px] flex-col rounded-t-2xl border-t border-white/12 bg-[#131417] pb-[max(16px,env(safe-area-inset-bottom))] pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between px-4 pb-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-[#f2f3f5]">本次扫描记录</h2>
            <span className="text-xs font-medium text-[#a9adb5]">
              已入库 <strong className="num text-[#4ade80]">{sessionAddedCount}</strong> 卷
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭"
            data-close-sheet
            onClick={onClose}
            className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-white/8 text-[#a9adb5] active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          role="region"
          aria-label="扫描记录明细"
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto px-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#4ade80]"
        >
          {entries.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#80858e]">暂无记录</div>
          ) : (
            <div className="divide-y divide-white/10 pb-2">
              {entries.map((item) => (
                <div key={item.id} className="flex items-center gap-3 py-3">
                  {item.spec ? (
                    <SpoolGlyph
                      {...lookOf(item.spec)}
                      format={item.format ?? 'spool'}
                      size={34}
                      className={item.undone ? 'opacity-40' : ''}
                    />
                  ) : (
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/6 text-[#a9adb5]">
                      {item.status === 'not_found' ? (
                        <Search className="h-4 w-4 text-[#fbbf24]" />
                      ) : (
                        <AlertCircle className="h-4 w-4 text-[#ff8b83]" />
                      )}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-[#f2f3f5]">
                      {item.spec
                        ? [item.brandName, item.spec.series, item.spec.colorName, item.spec.colorCode]
                            .filter(Boolean)
                            .join(' · ')
                        : item.status === 'unbound'
                          ? `${item.code} 待核对`
                          : item.status === 'not_found'
                            ? '库里暂无这款料'
                            : '未识别'}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#80858e]">
                      {item.undone ? (
                        <span className="text-[#a9adb5]">已撤销</span>
                      ) : item.status === 'added' ? (
                        <span className="text-[#4ade80]">
                          +{item.addedCount || 1} · {formatSpoolType(item.format)}
                        </span>
                      ) : item.status === 'lookup' ? (
                        <span className="text-sky-300">查库存 · 当时 {item.totalCount ?? '—'} 卷</span>
                      ) : (
                        <span>未入库</span>
                      )}
                    </div>
                  </div>

                  {onPlace && item.status === 'added' && !item.undone && item.spoolIds.length > 0 && (
                    <button
                      type="button"
                      className="h-10 rounded-lg bg-white/8 px-3 text-xs"
                      onClick={() => onPlace(item)}
                    >
                      位置
                    </button>
                  )}
                  <span className="num shrink-0 text-xs text-faint">{item.time}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <a
          href={sourceUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="mx-auto inline-flex min-h-11 shrink-0 items-center text-xs text-[#a9adb5] underline underline-offset-4"
        >
          BambuMan 源码 · AGPL-3.0
        </a>
      </div>
    </div>
  );
};
