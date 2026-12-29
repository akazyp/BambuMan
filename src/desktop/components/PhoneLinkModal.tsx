import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, Copy, ImagePlus, PackagePlus, RefreshCw, SearchCheck } from 'lucide-react';
import type {
  AppSettings,
  CompanionStatus,
  FilamentSpec,
  ScanLogEntry,
  ScanMode,
  SpoolFormat,
} from '@shared/types';
import { FORMAT_LABEL, formatRelativeTime } from '../labels';
import { lookOf } from '../look';
import { Button, Field, IconButton, Modal, Segmented, Swatch } from './ui';

interface PhoneLinkModalProps {
  status: CompanionStatus | null;
  settings: AppSettings;
  specs: FilamentSpec[];
  scanLogs: ScanLogEntry[];
  onClose: () => void;
  onStop: () => void;
  onRefreshStatus: () => void;
  onSwitchIp: (ip: string) => void;
  onChangeMode: (mode: ScanMode) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRecognizeDesktopPhoto: () => void;
}

const ACTION: Record<ScanLogEntry['action'], { label: string; cls: string }> = {
  added: { label: '入库', cls: 'text-accent' },
  lookup: { label: '查询', cls: 'text-[#5bb8ff]' },
  unbound: { label: '待绑定', cls: 'text-warn' },
  bound: { label: '已绑定', cls: 'text-dim' },
};

export const PhoneLinkModal: React.FC<PhoneLinkModalProps> = ({
  status,
  settings,
  specs,
  scanLogs,
  onClose,
  onStop,
  onRefreshStatus,
  onSwitchIp,
  onChangeMode,
  onUpdateSettings,
  onRecognizeDesktopPhoto,
}) => {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const specMap = useMemo(() => new Map(specs.map((s) => [s.id, s])), [specs]);
  const phones = status?.connectedClients ?? 0;

  const copy = async () => {
    if (!status?.url) return;
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(status.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
      setCopyError('复制失败，请直接扫码');
    }
  };

  return (
    <Modal
      title="手机扫码"
      onClose={onClose}
      width={800}
      footer={
        <>
          <span className="mr-auto text-xs text-dim">
            {status?.running ? '收起后仍可扫码。结束连接会让当前二维码失效。' : '手机连接未开启'}
          </span>
          {status?.running && (
            <Button kind="danger" onClick={onStop}>
              结束连接
            </Button>
          )}
          <Button onClick={onClose}>{status?.running ? '收起' : '关闭'}</Button>
        </>
      }
    >
      <div className="grid grid-cols-[260px_1fr] gap-7">
        <div>
          <div
            className={`rounded-lg bg-white p-3 transition-shadow ${phones > 0 ? 'shadow-[0_0_0_4px_var(--color-accent)]' : ''}`}
          >
            {status?.qrDataUrl ? (
              <img src={status.qrDataUrl} alt="连接二维码" className="block w-full" />
            ) : (
              <div className="flex aspect-square flex-col items-center justify-center gap-2 px-3 text-center text-[13px] text-stage/70">
                {status && !status.running ? (
                  <>
                    {status.availableIps.length ? '连接未开启' : '请先连接 Wi-Fi 或有线网络'}
                    <button
                      type="button"
                      onClick={onRefreshStatus}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-stage/10 px-3 text-stage hover:bg-stage/20"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      重试
                    </button>
                  </>
                ) : (
                  '生成二维码中…'
                )}
              </div>
            )}
          </div>
          <div className="mt-3 flex items-center justify-center gap-2 text-[13px]">
            <span className={`h-2 w-2 rounded-full ${phones > 0 ? 'bg-accent' : 'bg-faint'}`} />
            {phones > 0 ? `已连接 ${phones} 台手机` : '用手机相机扫一扫'}
          </div>
          {phones === 0 && (
            <p className="mt-2 text-center text-xs leading-relaxed text-dim">
              {status?.tlsEnabled !== false
                ? '仅在可信局域网使用，请勿转发二维码'
                : '证书未就绪，可重启应用，或用「识别电脑里的照片」'}
            </p>
          )}
          {status && (
            <details className="group mt-2.5">
              <summary className="flex h-8 list-none items-center justify-center gap-1.5 text-[13px] text-dim hover:text-fg">
                连不上？
                <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
              </summary>
              {status.tlsEnabled !== false && (
                <div className="mt-1 text-xs leading-relaxed text-dim">
                  {status.certificateFingerprint && (
                    <>
                      <p>如遇证书提示，核对下方地址及证书的 SHA-256 指纹。无法核对时，请用电脑识别照片。</p>
                      <p className="mt-1 select-text break-all font-mono text-[11px] text-fg">
                        {status.certificateFingerprint}
                      </p>
                    </>
                  )}
                </div>
              )}
              <div className="mt-2 flex gap-1">
                <select
                  aria-label="局域网地址"
                  value={status.ip}
                  onChange={(e) => onSwitchIp(e.target.value)}
                  className="field min-w-0 flex-1"
                >
                  {status.availableIps.length === 0 && <option value={status.ip}>{status.ip}</option>}
                  {status.availableIps.map((o) => (
                    <option key={`${o.name}-${o.address}`} value={o.address}>
                      {o.address} ({o.name})
                    </option>
                  ))}
                </select>
                <IconButton label="复制链接" onClick={() => void copy()}>
                  {copied ? <Check className="h-4 w-4 text-accent" /> : <Copy className="h-4 w-4" />}
                </IconButton>
                <IconButton label="刷新网络状态" onClick={onRefreshStatus}>
                  <RefreshCw className="h-4 w-4" />
                </IconButton>
              </div>
              {copyError && <p className="mt-2 text-xs leading-relaxed text-danger">{copyError}</p>}
            </details>
          )}
        </div>

        <div className="flex min-w-0 flex-col">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['add', '入库', '识别后入库', PackagePlus],
                ['lookup', '查库存', '只看余量和位置', SearchCheck],
              ] as const
            ).map(([mode, label, hint, Icon]) => {
              const on = settings.scanMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChangeMode(mode)}
                  className={`flex items-center gap-3 rounded-lg p-3 text-left transition ${
                    on
                      ? mode === 'add'
                        ? 'bg-accent/15 ring-1 ring-inset ring-accent'
                        : 'bg-sky-400/15 ring-1 ring-inset ring-sky-400'
                      : 'bg-white/5 hover:bg-white/10'
                  }`}
                >
                  <Icon
                    className={`h-5 w-5 ${on ? (mode === 'add' ? 'text-accent' : 'text-sky-400') : 'text-dim'}`}
                  />
                  <span>
                    <span className="block text-sm font-medium">{label}</span>
                    <span className="mt-0.5 block text-xs text-dim">{hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {settings.scanMode === 'add' && (
            <div className="mt-3.5 grid grid-cols-2 gap-3">
              <Field label="包装未识别时">
                <Segmented<SpoolFormat>
                  label="默认形式"
                  value={settings.defaultScanFormat}
                  onChange={(v) => onUpdateSettings({ defaultScanFormat: v })}
                  options={[
                    { value: 'spool', label: FORMAT_LABEL.spool },
                    { value: 'refill', label: FORMAT_LABEL.refill },
                  ]}
                />
              </Field>
              <Field label="入库后放在">
                <select
                  value={settings.defaultScanLocation}
                  onChange={(e) => onUpdateSettings({ defaultScanLocation: e.target.value })}
                  className="field"
                >
                  {settings.locations.map((l) => (
                    <option key={l}>{l}</option>
                  ))}
                </select>
              </Field>
            </div>
          )}

          <div className="mt-4 flex items-center justify-between border-t border-line pt-3">
            <h3 className="text-[13px] font-medium">扫描记录</h3>
            <Button kind="ghost" onClick={onRecognizeDesktopPhoto}>
              <ImagePlus className="h-4 w-4" />
              识别电脑里的照片
            </Button>
          </div>
          <div className="mt-1 h-52 overflow-y-auto pr-2">
            {scanLogs.length === 0 && <p className="py-16 text-center text-[13px] text-dim">暂无记录</p>}
            {scanLogs.slice(0, 20).map((log) => {
              const spec = log.specId ? specMap.get(log.specId) : undefined;
              return (
                <div key={log.id} className="flex h-10 items-center gap-3 text-[13px]" title={log.barcode}>
                  <Swatch
                    {...(spec ? lookOf(spec) : { hex: '#33363c' })}
                    className="h-6 w-6 shrink-0 rounded-md"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {spec ? (
                      <>
                        {spec.colorName}
                        <span className="ml-2 text-dim">{spec.series}</span>
                      </>
                    ) : (
                      <span className="font-mono">{log.barcode}</span>
                    )}
                  </span>
                  <span className={ACTION[log.action].cls}>{ACTION[log.action].label}</span>
                  <span className="num w-20 text-right text-xs text-faint">
                    {formatRelativeTime(log.timestamp)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Modal>
  );
};
