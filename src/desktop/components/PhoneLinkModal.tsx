import React, { useMemo, useState } from 'react';
import { Check, ChevronRight, Copy, ImagePlus, PackagePlus, RefreshCw, SearchCheck } from 'lucide-react';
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
import { LocalNetworkHelp } from './LocalNetworkHelp';
import { Button, Field, IconButton, Modal, Segmented, Swatch } from './ui';

interface PhoneLinkModalProps {
  status: CompanionStatus | null;
  localNetworkApp?: string;
  pending: boolean;
  error: string | null;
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
  localNetworkApp,
  pending,
  error,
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
  const [showHelp, setShowHelp] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const specMap = useMemo(() => new Map(specs.map((s) => [s.id, s])), [specs]);
  const phones = status?.connectedClients ?? 0;
  // 服务可能还活着，但切换 Wi-Fi 后，原二维码指向的地址已经不属于这台 Mac。
  const lostAddress =
    !pending &&
    status?.running &&
    status.ip !== '127.0.0.1' &&
    !status.availableIps.some((o) => o.address === status.ip);
  const ready = !pending && !lostAddress && status?.running && !!status.qrDataUrl;
  const unavailable = !pending && !ready;
  const helpOpen = unavailable || showHelp;
  const failure =
    error ||
    status?.tlsError ||
    (lostAddress
      ? status.availableIps.length
        ? 'Mac 的网络地址已变更，请重新选择手机可访问的地址。'
        : '请先连接 Wi-Fi 或有线网络，再刷新网络状态。'
      : null);
  const networkHelp = !failure || /本地网络权限|局域网地址|同一个 Wi-Fi|网络连不上|超时/.test(failure);
  const retry = ready
    ? '检查后重新扫码，已打开手机页面时点「重连」。'
    : '网络恢复后点左侧「重试」，再用手机扫码。';

  const copy = async () => {
    if (!ready || !status?.url) return;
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
            {pending
              ? '正在准备手机连接…'
              : lostAddress
                ? '切换到新地址后，请重新扫码。'
                : status?.running
                  ? '收起后仍可扫码。结束连接会让当前二维码失效。'
                  : '手机连接未开启'}
          </span>
          {status?.running && (
            <Button kind="danger" disabled={pending} onClick={onStop}>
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
            {ready ? (
              <img src={status.qrDataUrl} alt="连接二维码" className="block w-full" />
            ) : (
              <div className="flex aspect-square flex-col items-center justify-center gap-3 px-3 text-center text-[13px] text-stage/80">
                {pending ? (
                  '生成二维码中…'
                ) : (
                  <>
                    <span>{lostAddress ? '原地址不可用' : '未生成二维码'}</span>
                    <button
                      type="button"
                      onClick={onRefreshStatus}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-stage/10 px-4 text-stage hover:bg-stage/20"
                    >
                      <RefreshCw className="h-4 w-4" />
                      {lostAddress ? '刷新网络状态' : '重试'}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          {ready && (
            <>
              <div className="mt-3 flex items-center justify-center gap-2 text-[13px]">
                <span className={`h-2 w-2 rounded-full ${phones > 0 ? 'bg-accent' : 'bg-faint'}`} />
                {phones > 0 ? `已连接 ${phones} 台手机` : '用手机相机扫一扫'}
              </div>
              <p className="mt-2 text-center text-xs leading-relaxed text-dim">
                仅在可信局域网使用，请勿转发二维码
              </p>
              <button
                type="button"
                aria-expanded={showHelp}
                aria-controls="phone-connection-panel"
                onClick={() => setShowHelp((open) => !open)}
                className="mt-2.5 flex h-9 w-full items-center justify-center gap-1 rounded-md text-[13px] text-dim hover:bg-white/5 hover:text-fg"
              >
                {showHelp ? '返回扫码设置' : '连不上？'}
                <ChevronRight aria-hidden="true" className={`size-4 ${showHelp ? 'rotate-180' : ''}`} />
              </button>
            </>
          )}
        </div>

        <div id="phone-connection-panel" className="flex min-w-0 flex-col">
          {helpOpen ? (
            <div className="space-y-3 text-[13px] leading-relaxed">
              <h3 className="text-base font-semibold">检查手机连接</h3>
              {failure && (
                <p role="alert" className="text-warn">
                  {!localNetworkApp && failure.includes('本地网络权限')
                    ? '请确认手机与 Mac 在同一局域网。'
                    : failure}
                </p>
              )}
              {networkHelp && !lostAddress && !pending && (
                <>
                  <p>让手机和 Mac 连到同一可信局域网，避开隔离设备的访客网络。</p>
                  {localNetworkApp ? (
                    <LocalNetworkHelp
                      key={ready ? 'scan' : 'retry'}
                      appName={localNetworkApp}
                      retry={retry}
                    />
                  ) : (
                    <p>{retry}</p>
                  )}
                </>
              )}
              {(ready || (lostAddress && status.availableIps.length > 0)) && (
                <div className="border-t border-line pt-3">
                  <p className="text-dim">
                    {lostAddress
                      ? '切换地址会结束原有连接，生成新二维码。'
                      : '多张网卡时，选择手机可以访问的地址，再扫新二维码。'}
                  </p>
                  <div className="mt-2 flex gap-1">
                    <select
                      aria-label="局域网地址"
                      value={lostAddress ? '' : status.ip}
                      onChange={(e) => {
                        setCopyError(null);
                        setCopied(false);
                        onSwitchIp(e.target.value);
                      }}
                      className="field min-w-0 flex-1"
                    >
                      {lostAddress ? (
                        <option value="" disabled>
                          选择新的局域网地址
                        </option>
                      ) : (
                        !status.availableIps.some((o) => o.address === status.ip) && (
                          <option value={status.ip}>{status.ip}</option>
                        )
                      )}
                      {status.availableIps.map((o) => (
                        <option key={o.name + '-' + o.address} value={o.address}>
                          {o.address} ({o.name})
                        </option>
                      ))}
                    </select>
                    {ready && (
                      <>
                        <IconButton label="复制链接" onClick={() => void copy()}>
                          {copied ? <Check className="h-4 w-4 text-accent" /> : <Copy className="h-4 w-4" />}
                        </IconButton>
                        <IconButton label="刷新网络状态" onClick={onRefreshStatus}>
                          <RefreshCw className="h-4 w-4" />
                        </IconButton>
                      </>
                    )}
                  </div>
                  {ready && copyError && (
                    <p role="alert" className="mt-2 text-xs text-danger">
                      {copyError}
                    </p>
                  )}
                  {ready && status.certificateFingerprint && (
                    <div className="mt-3 text-xs leading-relaxed text-dim">
                      <p>如遇证书提示，核对上方地址和 SHA-256 指纹。无法核对时，请用电脑识别照片。</p>
                      <p className="mt-1 select-text break-all font-mono text-[11px] text-fg">
                        {status.certificateFingerprint}
                      </p>
                    </div>
                  )}
                </div>
              )}
              <Button onClick={onRecognizeDesktopPhoto}>
                <ImagePlus className="size-4" />
                识别电脑里的照片
              </Button>
            </div>
          ) : (
            <>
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
                    <div
                      key={log.id}
                      className="flex h-10 items-center gap-3 text-[13px]"
                      title={log.barcode}
                    >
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
            </>
          )}
        </div>
      </div>
    </Modal>
  );
};
