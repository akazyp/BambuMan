import {
  isPrinterLanAddress,
  keepManualRoll,
  printerLabel,
  printerModel,
  serialKey,
  slotLabel as formatSlot,
  spoolSlot,
  type PrinterProfile,
} from '@shared/printers';
import { amsWarning } from '@shared/feeds';
import React, { useEffect, useMemo, useState } from 'react';
import {
  CircleHelp,
  Droplet,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  Plug,
  PlugZap,
  Plus,
  Printer,
  RefreshCw,
  Thermometer,
  Unplug,
} from 'lucide-react';
import type {
  AmsTrayInfo,
  AmsUnitInfo,
  BackgroundSyncConfig,
  BackgroundSyncStatus,
  Brand,
  FilamentSpec,
  PrintDeductionRecord,
  PrinterConfig,
  PrinterIdentity,
  PrinterLiveStatus,
  SpoolItem,
} from '@shared/types';
import {
  STATUS_META,
  formatRelativeTime,
  formatWeight,
  hueRank,
  matchesQuery,
  specHaystack,
} from '../labels';
import { lookOf } from '../look';
import { LocalNetworkHelp } from './LocalNetworkHelp';
import { SpoolGlyph } from './SpoolGlyph';
import { amsHint, EXTERNAL_TRAY, externalLabel } from '@shared/feeds';
import { AMS_SLOT } from './PlacePicker';
import { Button, Field, IconButton, Modal, SearchField, Swatch, Toggle, TopBar } from './ui';

interface AmsViewProps {
  localNetworkApp?: string;
  profiles: PrinterProfile[];
  statuses: Record<number, PrinterLiveStatus>;
  onSelectPrinter: (no: number) => void;
  savedConfig?: PrinterConfig;
  status: PrinterLiveStatus;
  backgroundSyncStatus: BackgroundSyncStatus | null;
  printDeductions: PrintDeductionRecord[];
  pendingCount: number;
  onRecords: () => void;
  brands: Brand[];
  specs: FilamentSpec[];
  spools: SpoolItem[];
  /** 返回本次配对错误，成功时为 null。 */
  onConnect: (config: PrinterConfig) => Promise<string | null>;
  onDisconnect: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onSyncToInventory: () => Promise<void>;
  onMove: (spool: SpoolItem, location?: string) => void;
  onUpdateBackgroundSync: (patch: Partial<BackgroundSyncConfig>) => Promise<void>;
  onSelectSpec: (specId: string, spoolId?: string) => void;
}

const HUMIDITY: Record<number, { label: string; color: string }> = {
  1: { label: '潮湿', color: '#ff6b61' },
  2: { label: '偏潮', color: '#f5a524' },
  3: { label: '良好', color: '#5bb8ff' },
  4: { label: '干燥', color: '#14c65a' },
  5: { label: '极干', color: '#14c65a' },
};

const STATE_LABEL: Record<string, string> = {
  IDLE: '待机',
  RUNNING: '打印中',
  PAUSE: '已暂停',
  FINISH: '已完成',
  FAILED: '已中止',
  PREPARE: '准备中',
};

/** 仅供界面使用。缺报的槽位需要占位，不能把占位数据传回库存同步。 */
function displayTrays(
  printerNo: number,
  amsId: number,
  reported: readonly AmsTrayInfo[] = [],
): AmsTrayInfo[] {
  return [0, 1, 2, 3].map(
    (trayId) =>
      reported.find((t) => t.trayId === trayId) ?? {
        amsId,
        trayId,
        slotLabel: formatSlot({ printerNo, amsId, trayId }),
        trayType: '',
        traySubBrands: '',
        trayColorHex: '#888888',
        trayUuid: '',
        hasValidUuid: false,
        trayInfoIdx: '',
        remainPct: -1,
        weightG: 0,
      },
  );
}

/** 未连接时，用库存里登记在 AMS 槽位上的卷还原出料仓 */
function unitsFromInventory(
  printerNo: number,
  spools: SpoolItem[],
  specMap: Map<string, FilamentSpec>,
): AmsUnitInfo[] {
  const units = new Map<number, AmsUnitInfo>();
  const ensure = (id: number) => {
    let u = units.get(id);
    if (!u) {
      u = {
        id,
        humidityLevel: 0,
        trays: displayTrays(printerNo, id),
      };
      units.set(id, u);
    }
    return u;
  };
  for (const sp of spools) {
    const m = AMS_SLOT.exec(sp.location);
    if (sp.status === 'empty' || spoolSlot(sp)?.printerNo !== printerNo || !m) continue;
    const spec = specMap.get(sp.specId);
    const tray = ensure(m[1] ? Number(m[1]) - 1 : 0).trays[Number(m[2]) - 1];
    if (!spec || !tray) continue;
    Object.assign(tray, {
      slotLabel: sp.location,
      trayType: spec.material,
      trayColorHex: spec.colorHex,
      hasValidUuid: Boolean(sp.trayUuid),
      matchedSpecId: spec.id,
      matchedSpoolId: sp.id,
    });
  }
  return Array.from(units.values()).sort((a, b) => a.id - b.id);
}

const ConnectionError = ({ error, appName, retry }: { error: string; appName?: string; retry: string }) => {
  const network = /本地网络权限|连接打印机超时/.test(error);
  return (
    <div className="mx-auto mb-4 max-w-3xl rounded-lg bg-warn/10 px-4 py-3 text-[13px]">
      <p role="alert" className="leading-relaxed text-warn">
        {network && !appName
          ? '无法访问打印机，请检查设备是否开机、IP 地址是否正确，并确认在同一局域网。'
          : error}
      </p>
      {network && <LocalNetworkHelp appName={appName} retry={retry} />}
    </div>
  );
};

export const AmsView: React.FC<AmsViewProps> = ({
  localNetworkApp,
  profiles,
  statuses,
  onSelectPrinter,
  savedConfig,
  status,
  backgroundSyncStatus,
  printDeductions,
  pendingCount,
  onRecords,
  brands,
  specs,
  spools,
  onConnect,
  onDisconnect,
  onRefresh,
  onSyncToInventory,
  onMove,
  onUpdateBackgroundSync,
  onSelectSpec,
}) => {
  const printerNo = savedConfig?.printerNo ?? 1;
  const [adding, setAdding] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [picking, setPicking] = useState<AmsTrayInfo | null>(null);

  const specMap = useMemo(() => new Map(specs.map((s) => [s.id, s])), [specs]);
  const spoolMap = useMemo(() => new Map(spools.map((s) => [s.id, s])), [spools]);

  const connected = status.connectionState === 'connected';
  const connecting = status.connectionState === 'connecting';
  const live = connected && status.amsUnits.length > 0;
  const units = useMemo(
    () =>
      live
        ? status.amsUnits.map((unit) => ({ ...unit, trays: displayTrays(printerNo, unit.id, unit.trays) }))
        : unitsFromInventory(printerNo, spools, specMap),
    [live, printerNo, status.amsUnits, spools, specMap],
  );
  const noRecords = !connected && !connecting && !units.length && !profiles.length;
  const running = connected && status.gcodeState === 'RUNNING';
  const progress = running || (connected && status.gcodeState === 'PAUSE') ? (status.progressPct ?? 0) : 0;

  const resolve = (tray: AmsTrayInfo) => {
    const registered = spools.find((s) => s.status === 'in_ams' && s.location === tray.slotLabel);
    const manual = !!registered && keepManualRoll(registered, tray);
    const spool =
      manual || tray.unidentified
        ? registered
        : tray.matchedSpoolId
          ? spoolMap.get(tray.matchedSpoolId)
          : undefined;
    const spec = specMap.get(spool?.specId ?? tray.matchedSpecId ?? '');
    const hasReading = !manual && tray.hasValidUuid && tray.remainPct >= 0 && tray.remainPct <= 100;
    const fill = hasReading
      ? tray.remainPct / 100
      : spool
        ? spool.remainingG / Math.max(1, spool.initialWeightG)
        : null;
    const weight = tray.weightG || spool?.initialWeightG || spec?.netWeightG;
    const grams = hasReading
      ? weight && weight > 0
        ? Math.round((tray.remainPct / 100) * weight)
        : null
      : (spool?.remainingG ?? null);
    return { spool, spec, fill, grams, hasReading, hex: spec?.colorHex ?? tray.trayColorHex };
  };

  const mounted = spools.find((s) => s.status === 'in_ams' && s.externalFeed?.printerNo === printerNo);
  const extSpec = mounted && specMap.get(mounted.specId);
  const extBrand = extSpec && brands.find((b) => b.id === extSpec.brandId);
  const extActive = running && status.activeTrayGlobalIdx === EXTERNAL_TRAY;
  const report = connected ? status.externalTray : undefined;
  const external: AmsTrayInfo = {
    trayType: extSpec?.material ?? report?.trayType ?? '',
    traySubBrands: extSpec?.series ?? '',
    trayColorHex: extSpec?.colorHex ?? report?.trayColorHex ?? '#888888',
    trayUuid: '',
    hasValidUuid: false,
    trayInfoIdx: '',
    remainPct: -1,
    weightG: 0,
    amsId: -1,
    trayId: EXTERNAL_TRAY,
    isExternal: true,
    slotLabel: externalLabel(printerNo),
    isActive: extActive,
    matchedSpoolId: mounted?.id,
  };
  const activeTray =
    units.flatMap((u) => u.trays).find((t) => t.isActive && t.trayType) ?? (extActive ? external : undefined);
  const activeHex = activeTray ? resolve(activeTray).hex : null;

  const sync = async () => {
    setSyncing(true);
    try {
      await onSyncToInventory();
    } finally {
      setSyncing(false);
    }
  };

  const renderTray = (tray: AmsTrayInfo) => {
    const { spool, spec, fill, grams, hasReading, hex } = resolve(tray);
    const hint = live ? amsHint(tray, spool) : undefined;
    const unlinked = !spool && !tray.hasValidUuid && !!hint;
    const vacant = !spool && !tray.trayType && !unlinked;
    const emptyLabel = live ? '空槽' : '未登记';
    const low = fill !== null && fill <= 0.2;
    const remaining =
      grams !== null ? formatWeight(grams) : fill !== null ? `${tray.remainPct}%` : '余量未知';
    const look = spec ? lookOf(spec) : { hex, secondaryHex: tray.secondaryHex };
    return (
      <div
        key={`${tray.amsId}-${tray.trayId}`}
        className="group relative flex min-w-0 flex-1 flex-col items-center px-1 pb-3 pt-1"
      >
        {!tray.isExternal && (
          <span className="num mb-3 text-xs text-dim">
            槽位 {tray.trayId + 1}
            {tray.isActive && running && ' · 进料中'}
          </span>
        )}
        <button
          type="button"
          disabled={vacant}
          onClick={() => {
            if (!tray.isExternal && !spool && !tray.hasValidUuid) setPicking(tray);
            else if (spec) onSelectSpec(spec.id, spool?.id);
            else if (!tray.isExternal) setPicking(tray);
          }}
          aria-label={
            vacant
              ? `${tray.slotLabel} ${emptyLabel}`
              : unlinked
                ? `${tray.slotLabel} 未关联，${hint}`
                : `${tray.slotLabel} ${spec?.colorName ?? tray.trayType}，${remaining}`
          }
          className="relative rounded-full enabled:hover:outline enabled:hover:outline-offset-4 enabled:hover:outline-line-2"
        >
          {unlinked ? (
            <span className="grid size-28 place-items-center rounded-full border border-dashed border-line-2 text-dim">
              <Plus className="size-5" />
            </span>
          ) : vacant ? (
            <span className="block h-[112px] w-[112px] rounded-full border border-dashed border-line-2" />
          ) : fill === null ? (
            <span
              className="grid size-28 place-items-center rounded-full border border-dashed border-line-2"
              aria-hidden
            >
              <Swatch {...look} className="size-14 rounded-md">
                <CircleHelp className="absolute bottom-1 right-1 size-5 rounded-full bg-panel text-fg" />
              </Swatch>
            </span>
          ) : (
            <SpoolGlyph
              {...look}
              fill={fill}
              format={spool?.format}
              size={112}
              className={tray.isActive && running ? 'a-spin' : ''}
            />
          )}
          {tray.isActive && (
            <span className="absolute -inset-2 rounded-full border-2" style={{ borderColor: hex }} />
          )}
        </button>
        <div className="mt-4 w-full text-center">
          <div className="truncate text-sm font-medium">
            {vacant ? (
              <span className="text-faint">{emptyLabel}</span>
            ) : unlinked ? (
              '未关联'
            ) : (
              spec?.colorName || tray.traySubBrands || tray.trayType
            )}
          </div>
          <div className={`num mt-0.5 h-5 text-[13px] ${low ? 'text-warn' : 'text-dim'}`}>
            {unlinked ? hint : !vacant && <span>{remaining}</span>}
          </div>
          {hasReading && !vacant && (
            <div className="mt-0.5 text-xs text-dim">
              设备估算
              {tray.reportedAt &&
                ' · ' +
                  new Date(tray.reportedAt).toLocaleTimeString('zh-CN', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })}
              {spool && spool.remainingG !== grams && <div>账面 {formatWeight(spool.remainingG)}</div>}
            </div>
          )}
          {spool && hint && <div className="mt-0.5 text-xs text-dim">{hint}</div>}
        </div>
        {!tray.isExternal && (
          <IconButton
            label={vacant ? `登记到${tray.slotLabel}` : spool ? '换一卷关联' : '关联库存里的一卷'}
            onClick={() => setPicking(tray)}
            className={`!absolute right-1 top-1 ${spool || vacant ? 'text-dim' : 'text-warn'}`}
          >
            <Link2 className="h-4 w-4" />
          </IconButton>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <TopBar
        title="打印机"
        meta={
          <span className="inline-flex items-center gap-2">
            <span
              className={`h-1.5 w-1.5 rounded-full ${connected ? 'bg-accent' : status.connectionState === 'error' ? 'bg-danger' : 'bg-faint'}`}
            />
            {connected ? (
              savedConfig ? (
                <span className="max-w-40 truncate">{printerLabel(savedConfig)}</span>
              ) : (
                '已连接'
              )
            ) : connecting ? (
              '正在连接'
            ) : (
              '未连接'
            )}
            {connected && status.lastSyncAt && (
              <span className="text-faint">{formatRelativeTime(status.lastSyncAt)}同步</span>
            )}
          </span>
        }
      >
        {connected && (
          <>
            <IconButton label="让打印机重新上报状态" onClick={() => void onRefresh()}>
              <RefreshCw className="h-4 w-4" />
            </IconButton>
            <Button disabled={syncing || !live} onClick={() => void sync()}>
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />}
              同步 AMS 到库存
            </Button>
          </>
        )}
        {!noRecords && (
          <Button kind={connected ? 'soft' : 'primary'} onClick={() => setShowConfig(true)}>
            <Plug className="h-4 w-4" />
            {connected ? '连接设置' : '连接打印机'}
          </Button>
        )}
      </TopBar>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10">
        {profiles.length > 0 && (
          <div
            className="mx-auto mb-4 flex max-w-3xl items-stretch gap-2 overflow-x-auto pb-1"
            role="tablist"
            aria-label="打印机"
          >
            {profiles.map((p) => {
              const current = p.printerNo === printerNo;
              const live = statuses[p.printerNo];
              const state = live?.connectionState;
              const running = state === 'connected' && live?.gcodeState === 'RUNNING';
              return (
                <button
                  type="button"
                  key={p.printerNo}
                  role="tab"
                  aria-selected={current}
                  onClick={() => onSelectPrinter(p.printerNo)}
                  className={
                    'flex min-w-36 shrink-0 items-center gap-3 rounded-lg border px-4 py-2.5 text-left ' +
                    (current ? 'border-accent/60 bg-accent/10' : 'border-line bg-panel hover:bg-white/10')
                  }
                >
                  <span
                    className={
                      'h-2 w-2 rounded-full ' +
                      (state === 'connected' ? 'bg-accent' : state === 'error' ? 'bg-danger' : 'bg-faint')
                    }
                  />
                  <span className="min-w-0">
                    <span className="block max-w-48 truncate text-sm font-medium">
                      {p.printerNo}号机 · {printerLabel(p)}
                    </span>
                    <span className="block text-xs text-dim">
                      {(p.name || p.deviceName) && (
                        <span className="num mr-2">{serialKey(p.serial).slice(-4)}</span>
                      )}
                      {running
                        ? '打印中' + (live.progressPct == null ? '' : ` ${live.progressPct}%`)
                        : state === 'connected'
                          ? '已连接' + (live.amsUnits.length ? ` · ${live.amsUnits.length} 个 AMS` : '')
                          : state === 'connecting'
                            ? '连接中'
                            : state === 'error'
                              ? '连接失败'
                              : '未连接'}
                    </span>
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-4 text-sm text-dim hover:bg-white/5 hover:text-fg"
              onClick={() => {
                setAdding(true);
                setShowConfig(true);
              }}
            >
              <Plus className="size-4" />
              添加打印机
            </button>
          </div>
        )}
        {status.error && !showConfig && (
          <ConnectionError
            key={printerNo}
            error={status.error}
            appName={localNetworkApp}
            retry="检查后点「连接打印机」，再点「连接」。"
          />
        )}
        {pendingCount > 0 && (
          <button
            type="button"
            onClick={onRecords}
            className="mx-auto mb-4 flex w-full max-w-3xl items-center justify-between gap-4 rounded-lg bg-warn/10 px-4 py-3 text-sm text-warn transition hover:bg-warn/15"
          >
            <span>{pendingCount} 条记录待核对</span>
            <span>查看原因与用量 →</span>
          </button>
        )}
        <div className="mx-auto flex max-w-3xl flex-col items-center">
          {noRecords ? (
            <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4">
              <Printer className="size-14 text-dim" strokeWidth={1.4} />
              <h2 className="text-xl font-semibold">连接打印机，查看槽位和余量</h2>
              <p className="text-sm text-dim">在同一局域网内，输入打印机的 IP 地址和访问码。</p>
              <Button kind="primary" onClick={() => setShowConfig(true)}>
                <Plug className="size-4" />
                连接打印机
              </Button>
            </div>
          ) : (
            !live && (
              <div className="mb-3 mt-2 flex w-full items-center gap-2 text-[13px] text-dim">
                {!connected && !connecting && <span>离线</span>}
                {units.length
                  ? '仅显示库存登记的槽位和余量'
                  : connected || connecting
                    ? '尚未收到 AMS 槽位信息'
                    : '暂无槽位记录'}
              </div>
            )
          )}
          {units.map((unit, i) => {
            const hum = HUMIDITY[unit.humidityLevel];
            return (
              <section key={unit.id} className="a-rise mb-3 w-full" style={{ animationDelay: `${i * 70}ms` }}>
                <div className="rounded-xl bg-panel p-3 pb-2">
                  <div className="flex h-8 items-center justify-between px-3 text-[13px] text-dim">
                    <span className="font-medium text-fg">AMS {unit.id + 1}</span>
                    <span className="flex items-center gap-4">
                      {hum && (
                        <span className="inline-flex items-center gap-1" title={`湿度${hum.label}`}>
                          {[1, 2, 3, 4, 5].map((n) => (
                            <Droplet
                              key={n}
                              className="h-3.5 w-3.5"
                              strokeWidth={1.8}
                              color={n <= 6 - unit.humidityLevel ? hum.color : 'rgb(255 255 255 / 0.2)'}
                              fill={n <= 6 - unit.humidityLevel ? hum.color : 'none'}
                            />
                          ))}
                          <span className="num ml-1">
                            {hum.label}
                            {unit.humidityRaw !== undefined && ` ${unit.humidityRaw}%`}
                          </span>
                        </span>
                      )}
                      {unit.tempC !== undefined && (
                        <span className="num inline-flex items-center gap-1">
                          <Thermometer className="h-3.5 w-3.5" />
                          {unit.tempC.toFixed(1)}℃
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex">{unit.trays.map(renderTray)}</div>
                </div>
                {/* 四路料管汇到打印机，正在进料的那条会流动 */}
                {live && units.length === 1 && (
                  <svg
                    viewBox="0 0 800 84"
                    className="block h-16 w-full"
                    preserveAspectRatio="none"
                    aria-hidden
                  >
                    {unit.trays.map((t, k) => {
                      const x = ((k + 0.5) / unit.trays.length) * 776 + 12;
                      const d = `M${x} 0 C ${x} 54, 400 26, 400 84`;
                      const { hex } = resolve(t);
                      return (
                        <g key={t.trayId} fill="none" vectorEffect="non-scaling-stroke">
                          <path
                            d={d}
                            stroke="rgb(255 255 255 / 0.1)"
                            strokeWidth="5"
                            vectorEffect="non-scaling-stroke"
                          />
                          {(t.matchedSpoolId || t.hasValidUuid || t.isActive) && (
                            <path
                              d={d}
                              stroke={hex}
                              strokeOpacity={t.isActive ? 1 : 0.4}
                              strokeWidth={t.isActive ? 3.5 : 2}
                              strokeLinecap="round"
                              strokeDasharray={t.isActive && running ? '18 10' : undefined}
                              className={t.isActive && running ? 'a-flow' : ''}
                              vectorEffect="non-scaling-stroke"
                            />
                          )}
                        </g>
                      );
                    })}
                  </svg>
                )}
              </section>
            );
          })}

          {/* 打印机：进度环 */}
          {connected && (
            <div
              className="a-rise relative flex h-36 w-36 items-center justify-center"
              style={{ animationDelay: '140ms' }}
            >
              <svg viewBox="0 0 100 100" className="absolute inset-0 -rotate-90" aria-hidden>
                <circle
                  cx="50"
                  cy="50"
                  r="46"
                  fill="var(--color-panel)"
                  stroke="rgb(255 255 255 / 0.1)"
                  strokeWidth="4"
                />
                <circle
                  cx="50"
                  cy="50"
                  r="46"
                  fill="none"
                  stroke={activeHex ?? 'var(--color-accent)'}
                  strokeWidth="4"
                  strokeLinecap="round"
                  pathLength={100}
                  strokeDasharray={`${progress} 100`}
                  strokeOpacity={progress > 0 ? 1 : 0}
                  className="transition-all duration-700"
                />
              </svg>
              <div className="relative px-6 text-center">
                <div className="num text-3xl font-semibold leading-none">
                  {progress > 0 ? `${progress}%` : (STATE_LABEL[status.gcodeState ?? ''] ?? '在线')}
                </div>
                {progress > 0 && (
                  <div className="mt-1.5 text-[13px] text-dim">
                    {STATE_LABEL[status.gcodeState ?? ''] ?? status.gcodeState}
                  </div>
                )}
              </div>
            </div>
          )}
          {progress > 0 && status.subtaskName && (
            <div className="mt-3 max-w-md truncate text-[13px] text-dim">{status.subtaskName}</div>
          )}

          {(savedConfig || mounted) && (
            <section
              aria-label="外挂料架"
              className="a-rise mt-4 flex w-full items-center gap-4 rounded-xl bg-panel px-5 py-4"
            >
              {mounted && extSpec ? (
                <button
                  type="button"
                  aria-label="查看外挂耗材"
                  onClick={() => onSelectSpec(mounted.specId, mounted.id)}
                  className="rounded-full hover:ring-2 hover:ring-accent"
                >
                  <SpoolGlyph
                    {...lookOf(extSpec)}
                    fill={mounted.remainingG / Math.max(1, mounted.initialWeightG)}
                    format={mounted.format}
                    size={76}
                  />
                </button>
              ) : (
                <span className="grid size-[72px] shrink-0 place-items-center rounded-full border border-dashed border-line-2 text-faint">
                  <Link2 className="size-5" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-[13px] text-dim">
                  外挂料架
                  {extActive && <span className="text-accent">正在供料</span>}
                  {!extActive && mounted && <span className="text-xs">· 已登记</span>}
                </div>
                <p className="my-1 truncate text-[15px] font-medium">
                  {extSpec
                    ? [extBrand?.shortName || extBrand?.name, extSpec.series, extSpec.colorName]
                        .filter(Boolean)
                        .join(' · ')
                    : '未关联库存'}
                </p>
                <div className="flex flex-wrap items-center gap-2 text-xs text-dim">
                  {mounted && (
                    <>
                      <span
                        className={
                          mounted.remainingG <= mounted.initialWeightG * 0.2 ? 'num text-warn' : 'num'
                        }
                      >
                        账面剩余 {formatWeight(mounted.remainingG)}
                      </span>
                      <button
                        type="button"
                        className="hover:text-accent"
                        title="调整供料位置"
                        onClick={() => onMove(mounted, external.slotLabel)}
                      >
                        {mounted.externalFeed?.sourceLocation
                          ? mounted.externalFeed.sourceLocation + '供料'
                          : '挂在料架上'}{' '}
                        ›
                      </button>
                    </>
                  )}
                  {report?.trayType ? (
                    <span>设备设置 · {report.trayType}</span>
                  ) : (
                    !mounted && <span>可手动选择一卷，离线也能登记</span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                {mounted && <Button onClick={() => onMove(mounted)}>取下</Button>}
                <Button kind={mounted ? 'soft' : 'primary'} onClick={() => setPicking(external)}>
                  <Link2 className="size-4" />
                  {mounted ? '更换' : '关联库存'}
                </Button>
              </div>
            </section>
          )}

          {status.deductionNotice && (
            <div role="status" className="mt-4 text-sm text-warn">
              {status.deductionNotice}
            </div>
          )}
          {printDeductions.length > 0 && (
            <section className="mt-10 w-full">
              <h2 className="mb-3 text-[15px] font-semibold">最近打印用掉的料</h2>
              <div className="divide-y divide-line">
                {printDeductions.slice(0, 8).map((rec) => (
                  <div key={rec.id} className="flex items-center gap-5 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm">{rec.subtaskName}</div>
                      <div className="mt-0.5 text-xs text-faint">{formatRelativeTime(rec.deductedAt)}</div>
                    </div>
                    <div className="w-64 space-y-1.5">
                      {rec.items.map((it) => {
                        const hex = specMap.get(it.specId)?.colorHex ?? '#888';
                        const cap = Math.max(1000, it.beforeG);
                        return (
                          <div
                            key={it.spoolId}
                            className="flex items-center gap-2.5"
                            title={`${it.slotLabel}：${it.beforeG} g 用到 ${it.afterG} g`}
                          >
                            <span className="flex h-2 flex-1 overflow-hidden rounded-full bg-white/8">
                              <span style={{ width: `${(it.afterG / cap) * 100}%`, backgroundColor: hex }} />
                              <span
                                style={{
                                  width: `${(it.usedG / cap) * 100}%`,
                                  background: `repeating-linear-gradient(45deg, ${hex} 0 2px, transparent 2px 5px)`,
                                }}
                              />
                            </span>
                            <span className="num w-14 text-right text-[13px] text-dim">
                              -{Math.round(it.usedG)} g
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {showConfig && (
        <ConnectModal
          localNetworkApp={localNetworkApp}
          key={adding ? 'new' : (savedConfig?.printerNo ?? 'initial')}
          profiles={profiles}
          onSelectExisting={(no) => {
            onSelectPrinter(no);
            setShowConfig(false);
            setAdding(false);
          }}
          savedConfig={adding ? undefined : savedConfig}
          status={adding ? { connectionState: 'disconnected', amsUnits: [] } : status}
          background={backgroundSyncStatus}
          onConnect={onConnect}
          onDisconnect={onDisconnect}
          onUpdateBackgroundSync={onUpdateBackgroundSync}
          onClose={() => {
            setShowConfig(false);
            setAdding(false);
          }}
        />
      )}
      {picking && (
        <SlotPicker
          tray={picking}
          spools={spools.filter(
            (sp) => (sp.externalFeed?.printerNo ?? spoolSlot(sp)?.printerNo ?? printerNo) === printerNo,
          )}
          specMap={specMap}
          brands={brands}
          onClose={() => setPicking(null)}
          onPick={(id) => {
            const spool = spoolMap.get(id);
            if (spool) onMove(spool, picking.slotLabel);
            setPicking(null);
          }}
        />
      )}
    </div>
  );
};

const ConnectModal: React.FC<{
  onSelectExisting: (no: number) => void;
  profiles: PrinterProfile[];
  savedConfig?: PrinterConfig;
  status: PrinterLiveStatus;
  background: BackgroundSyncStatus | null;
  localNetworkApp?: string;
  onConnect: AmsViewProps['onConnect'];
  onDisconnect: () => Promise<void>;
  onUpdateBackgroundSync: (patch: Partial<BackgroundSyncConfig>) => Promise<void>;
  onClose: () => void;
}> = ({
  localNetworkApp,
  profiles,
  onSelectExisting,
  savedConfig,
  status,
  background,
  onConnect,
  onDisconnect,
  onUpdateBackgroundSync,
  onClose,
}) => {
  const [form, setForm] = useState<PrinterConfig>({
    printerNo: savedConfig?.printerNo,
    name: savedConfig?.name,
    ip: savedConfig?.ip ?? '',
    serial: savedConfig?.serial?.toUpperCase() ?? '',
    accessCode: '',
    autoConnect: savedConfig?.autoConnect ?? true,
    autoSyncToInventory: savedConfig?.autoSyncToInventory ?? true,
    autoCreateMissing: savedConfig?.autoCreateMissing ?? true,
    autoDeductThirdPartyOnFinish: savedConfig?.autoDeductThirdPartyOnFinish ?? true,
  });
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [edited, setEdited] = useState(false);
  const [updatingBg, setUpdatingBg] = useState(false);
  const set = (patch: Partial<PrinterConfig>) => {
    if ('ip' in patch || 'serial' in patch || 'accessCode' in patch) {
      setConnectError(null);
      setEdited(true);
    }
    setForm((f) => ({ ...f, ...patch }));
  };
  const connected = status.connectionState === 'connected';
  const waiting = busy || status.connectionState === 'connecting';

  const [device, setDevice] = useState<PrinterIdentity | null>();
  const [retry, setRetry] = useState(0);
  const [autoSerial, setAutoSerial] = useState('');
  const ip = form.ip.trim();
  const canIdentify = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip);
  useEffect(() => {
    let stale = false;
    setDevice(undefined);
    if (!canIdentify) return;
    const timer = window.setTimeout(async () => {
      const result = (await window.bambuApi?.identifyPrinter(ip).catch(() => null)) ?? null;
      if (stale) return;
      setDevice(result);
      if (result) setAutoSerial(result.serial);
    }, 500);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [ip, canIdentify, retry]);
  const serial = serialKey(form.serial || autoSerial);
  const same = !savedConfig ? profiles.find((p) => serialKey(p.serial) === serial) : undefined;
  const occupied = profiles.find(
    (p) => p.printerNo !== form.printerNo && p.ip === ip && serialKey(p.serial) !== serial,
  );
  const mismatch = !!device && !!serial && serial !== device.serial;
  const conflict = mismatch
    ? '该地址的序列号与填写内容不符，请核对打印机'
    : occupied && serial
      ? '该地址已由' + occupied.printerNo + '号机使用，请核对地址'
      : '';
  const cached = savedConfig ?? same;
  const originalName = device?.deviceName || cached?.deviceName;
  const model = device?.modelId || cached?.modelId;
  const displayModel = printerModel(model, serial);
  const matched = same && !conflict;
  const viewOnly = matched && (!ip || ip === same.ip);
  const reuseCode = savedConfig?.hasAccessCode && serial === serialKey(savedConfig.serial);
  const disabled =
    waiting || !!conflict || (!viewOnly && (!ip || !serial || (!form.accessCode.trim() && !reuseCode)));
  const error = connectError || (!edited && status.error);
  const discoverHelp = device === null && !conflict && !viewOnly && !connected && isPrinterLanAddress(ip);
  const submit = async () => {
    if (disabled) return;
    if (viewOnly) return onSelectExisting(same.printerNo);
    setBusy(true);
    try {
      setConnectError(null);
      setEdited(true);
      const failure = await onConnect({
        ...form,
        ip,
        serial,
        accessCode: form.accessCode.trim(),
      });
      if (failure) setConnectError(failure);
      else onClose();
    } finally {
      setBusy(false);
    }
  };
  const updateBg = async (patch: Partial<BackgroundSyncConfig>) => {
    setUpdatingBg(true);
    try {
      await onUpdateBackgroundSync(patch);
    } finally {
      setUpdatingBg(false);
    }
  };

  return (
    <Modal
      title="连接打印机"
      onClose={onClose}
      onSubmit={() => void submit()}
      width={520}
      footer={
        <>
          {connected && (
            <Button kind="ghost" className="mr-auto" onClick={() => void onDisconnect()}>
              <Unplug className="h-4 w-4" />
              断开
            </Button>
          )}
          <Button type="submit" kind="primary" disabled={disabled}>
            {waiting && <Loader2 className="h-4 w-4 animate-spin" />}
            {waiting
              ? '连接中'
              : viewOnly
                ? '查看' + same.printerNo + '号机'
                : matched
                  ? '更新地址并连接'
                  : connected
                    ? '保存并重连'
                    : '连接'}
          </Button>
        </>
      }
    >
      <div className="mb-4 flex min-h-11 items-center gap-3 border-b border-line pb-3">
        <PlugZap className="h-4 w-4 shrink-0 text-accent" />
        <div className="min-w-0 flex-1 text-sm" role="status">
          <span className="block truncate font-medium" title={originalName}>
            {originalName ||
              (device || (serial && displayModel !== '拓竹')
                ? displayModel
                : !canIdentify
                  ? '局域网打印机'
                  : device === null
                    ? '未发现设备，可手动填写'
                    : '正在识别打印机…')}
          </span>
          {originalName && (
            <span className="text-xs text-dim">
              {displayModel}
              {device ? ' · 局域网设备名' : ' · 上次识别'}
            </span>
          )}
        </div>
        {canIdentify && (
          <Button
            kind="ghost"
            disabled={busy || device === undefined}
            aria-label="重新识别打印机"
            title="重新识别打印机"
            onClick={() => {
              setConnectError(null);
              setEdited(true);
              setRetry((n) => n + 1);
            }}
          >
            <RefreshCw className={'size-4 ' + (device === undefined ? 'animate-spin' : '')} />
            {discoverHelp && '重新识别'}
          </Button>
        )}
      </div>
      {!waiting && error ? (
        <ConnectionError
          error={error}
          appName={localNetworkApp}
          retry="确认与打印机在同一局域网，再用下方按钮连接。"
        />
      ) : !waiting && discoverHelp && localNetworkApp ? (
        <div className="mb-4 rounded-lg bg-white/5 px-4 py-3 text-[13px]">
          <p>请核对 IP，确认打印机已开机并与 Mac 在同一局域网。</p>
          <LocalNetworkHelp
            key={ip}
            appName={localNetworkApp}
            retry="检查后点右上方「重新识别」，或手动填写序列号。"
          />
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        {conflict && (
          <p role="alert" className="col-span-2 text-sm text-danger">
            {conflict}
          </p>
        )}
        {matched && (
          <div className="col-span-2 break-words text-sm text-accent">
            已有 {same.printerNo}号机 · {printerLabel(same)}
            {!viewOnly && '，保留原有绑定和同步设置'}
          </div>
        )}
        <Field label="IP 地址">
          <input
            readOnly={busy}
            value={form.ip}
            onChange={(e) => {
              if (e.target.value.trim() !== ip) {
                setAutoSerial('');
                setDevice(undefined);
              }
              set({ ip: e.target.value });
            }}
            placeholder="192.168.1.120"
            className="field font-mono"
          />
        </Field>
        <Field label="访问码">
          <span className="relative block">
            <input
              readOnly={busy}
              type={showCode ? 'text' : 'password'}
              value={form.accessCode}
              onChange={(e) => set({ accessCode: e.target.value })}
              placeholder={reuseCode ? '留空使用已保存的访问码' : '8 位'}
              autoComplete="off"
              maxLength={64}
              className="field pr-9 font-mono"
            />
            <button
              type="button"
              aria-label={showCode ? '隐藏访问码' : '显示访问码'}
              onClick={() => setShowCode((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-faint hover:text-fg"
            >
              {showCode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </span>
        </Field>
        <Field label="序列号" className={matched ? 'col-span-2' : ''}>
          <input
            value={form.serial || autoSerial}
            readOnly={busy || !!savedConfig?.serial}
            onChange={(e) => {
              setAutoSerial('');
              set({ serial: e.target.value.toUpperCase() });
            }}
            placeholder="01P00A..."
            spellCheck={false}
            maxLength={32}
            className="field font-mono read-only:text-dim"
          />
        </Field>
        {!matched && (
          <Field label="本机别名">
            <input
              value={form.name ?? ''}
              placeholder={originalName || '选填'}
              maxLength={32}
              className="field"
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
        )}
      </div>
      {!matched && (
        <>
          <h3 className="mb-2.5 mt-5 text-[13px] font-medium">此打印机</h3>
          <div className="flex flex-col items-start gap-2.5">
            <Toggle checked={form.autoConnect} onChange={(v) => set({ autoConnect: v })}>
              打开应用时自动连接
            </Toggle>
            <Toggle checked={form.autoSyncToInventory} onChange={(v) => set({ autoSyncToInventory: v })}>
              自动更新 AMS 余量和上下机状态
            </Toggle>
            <Toggle checked={form.autoCreateMissing} onChange={(v) => set({ autoCreateMissing: v })}>
              AMS 新官方料自动入库
            </Toggle>
            <Toggle
              checked={form.autoDeductThirdPartyOnFinish ?? true}
              onChange={(v) => set({ autoDeductThirdPartyOnFinish: v })}
            >
              打印完成自动扣减第三方料克重（含外挂）
            </Toggle>
          </div>
        </>
      )}
      <h3 className="mb-2.5 mt-5 border-t border-line pt-4 text-[13px] font-medium">
        后台同步（所有打印机）
      </h3>
      <div className="flex flex-col items-start gap-2.5">
        <Toggle
          disabled={updatingBg}
          checked={background?.enabled ?? false}
          onChange={(v) => void updateBg({ enabled: v })}
        >
          关闭窗口后继续后台同步
        </Toggle>
        <Toggle
          disabled={updatingBg}
          checked={background?.launchAtLogin ?? false}
          onChange={(v) => void updateBg({ launchAtLogin: v, ...(v ? { enabled: true } : {}) })}
        >
          开机静默启动后台同步
        </Toggle>
      </div>
    </Modal>
  );
};

const SlotPicker: React.FC<{
  tray: AmsTrayInfo;
  spools: SpoolItem[];
  specMap: Map<string, FilamentSpec>;
  brands: Brand[];
  onPick: (spoolId: string) => void;
  onClose: () => void;
}> = ({ tray, spools, specMap, brands, onPick, onClose }) => {
  const [query, setQuery] = useState('');
  const list = useMemo(() => {
    const brandMap = new Map(brands.map((b) => [b.id, b]));
    const q = query.trim().toLowerCase();
    return spools
      .flatMap((spool) => {
        const spec = specMap.get(spool.specId);
        return spec &&
          (spec.diameterMm ?? 1.75) === 1.75 &&
          spool.status !== 'empty' &&
          spool.remainingG > 0 &&
          spool.location !== tray.slotLabel
          ? [{ spool, spec }]
          : [];
      })
      .filter(({ spool, spec }) => {
        if (!q) return true;
        const b = brandMap.get(spec.brandId);
        return matchesQuery(
          `${specHaystack(spec, `${b?.name} ${b?.shortName}`)} ${spool.location} ${spool.notes ?? ''}`,
          q,
        );
      })
      .sort((a, b) => {
        if (tray.isExternal) {
          const mounted = Number(a.spool.status === 'in_ams') - Number(b.spool.status === 'in_ams');
          if (mounted) return mounted;
          return b.spool.createdAt.localeCompare(a.spool.createdAt);
        }
        const mounted = Number(a.spool.status === 'in_ams') - Number(b.spool.status === 'in_ams');
        if (mounted) return mounted;
        // 没有 RFID 的槽位多半是第三方料，优先列出
        if (!tray.hasValidUuid) {
          const custom = Number(a.spec.brandId === 'bambu-lab') - Number(b.spec.brandId === 'bambu-lab');
          if (custom) return custom;
        }
        return hueRank(a.spec.colorHex) - hueRank(b.spec.colorHex);
      });
  }, [spools, specMap, brands, query, tray]);

  return (
    <Modal
      title={tray.isExternal ? '选择外挂耗材' : `${tray.slotLabel} 里装的是哪一卷？`}
      onClose={onClose}
      width={620}
    >
      <SearchField value={query} onChange={setQuery} placeholder="颜色、色号、位置" autoFocus />
      <div className="mt-4 grid grid-cols-4 gap-1.5">
        {list.map(({ spool, spec }) => (
          <button
            key={spool.id}
            type="button"
            onClick={() => onPick(spool.id)}
            className="flex flex-col items-center rounded-xl px-2 pb-3 pt-4 transition hover:bg-white/8"
          >
            <SpoolGlyph
              {...lookOf(spec)}
              fill={spool.remainingG / Math.max(1, spool.initialWeightG)}
              format={spool.format}
              size={72}
            />
            <span className="mt-2.5 max-w-full truncate text-[13px]">{spec.colorName}</span>
            {!tray.isExternal && amsWarning(spec) && (
              <span className="text-xs text-warn" title={amsWarning(spec)}>
                需核对 AMS 适配
              </span>
            )}
            <span className="num mt-0.5 flex max-w-full items-center gap-1.5 truncate text-xs text-dim">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: STATUS_META[spool.status].color }}
              />
              {spec.series} {formatWeight(spool.remainingG)}
            </span>
            <span className="mt-1 max-w-full truncate text-xs text-dim">
              {brands.find((b) => b.id === spec.brandId)?.shortName} · {spool.location}
            </span>
          </button>
        ))}
      </div>
      {list.length === 0 && <p className="py-12 text-center text-[13px] text-dim">没有可用的料卷</p>}
    </Modal>
  );
};
