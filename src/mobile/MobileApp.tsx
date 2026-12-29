import { classifyCameraError, computeCoverCrop } from './camera';
import { CompanionConnection } from './CompanionConnection';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ChevronRight, ImagePlus, Keyboard, Loader2, Pause, Play, X } from 'lucide-react';
import type {
  LabelConfirmInput,
  LabelDraft,
  MobileCatalogPayload,
  OcrResultPayload,
  ScanMode,
  SpoolFormat,
} from '@shared/types';
import {
  MobileApiError,
  compressImageToDataUrl,
  createClientId,
  scanEpoch,
  fetchCatalog,
  playFeedbackTone,
  postConfirm,
  postManual,
  postOcr,
  postRepeat,
  postUndo,
  triggerHaptic,
} from './api';
import type { CameraIssue, ConfirmSession, ConnectionState, FormatPreference, ScanEntry } from './types';
import { TopBar } from './components/TopBar';
import { Viewfinder } from './components/Viewfinder';
import { isFeed, type FeedChoices } from '@shared/feeds';
import { loadPlacement } from './api';
import { useSheetFocus } from './useSheetFocus';
import { FeedSheet, type FeedIntent } from './components/FeedSheet';
import { ResultCard } from './components/ResultCard';
import { ConfirmSheet } from './components/ConfirmSheet';
import type { CatalogRow } from './catalogSearch';
import { ManualCodeSheet } from './components/ManualCodeSheet';
import { HistorySheet } from './components/HistorySheet';

interface SkipGuard {
  scanId?: string;
  specId?: string;
  awayFrames: number;
}

function makeEntryId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

export default function MobileApp() {
  const token = useMemo(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const value = fragment.get('token') ?? history.state?.bambuSession;
    return typeof value === 'string' && /^[a-f0-9]{48}$/.test(value) ? value : '';
  }, []);
  useEffect(() => {
    history.replaceState(token ? { bambuSession: token } : null, '', window.location.pathname);
    // 手机浏览器可能复用当前标签页，仅修改 # 后面的内容。重建页面，避免沿用上一台电脑的会话和相机。
    const pairAgain = () => {
      if (new URLSearchParams(window.location.hash.slice(1)).has('token')) window.location.reload();
    };
    window.addEventListener('hashchange', pairAgain);
    return () => window.removeEventListener('hashchange', pairAgain);
  }, [token]);
  const clientIdRef = useRef<string>(createClientId());

  // 连接与全局设置状态
  const [connectionState, setConnectionState] = useState<ConnectionState>(token ? 'connecting' : 'expired');
  const [mode, setMode] = useState<ScanMode>('add');
  const [formatPref, setFormatPref] = useState<FormatPreference>('auto');
  const [serverDefaultFormat, setServerDefaultFormat] = useState<SpoolFormat>('spool');
  const [sessionAddedCount, setSessionAddedCount] = useState(0);

  // 相机状态
  const [cameraActive, setCameraActive] = useState(false);
  const [startingCamera, setStartingCamera] = useState(false);
  const [paused, setPaused] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [cameraIssue, setCameraIssue] = useState<CameraIssue>(null);
  const [liveHint, setLiveHint] = useState('对准标签参数区');

  // 单拍/操作加载锁
  const [singleUploading, setSingleUploading] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [repeating, setRepeating] = useState(false);

  // 目录、记录与弹层
  const [catalog, setCatalog] = useState<MobileCatalogPayload | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [entries, setEntries] = useState<ScanEntry[]>([]);
  const [resultVisible, setResultVisible] = useState(false);
  const [notice, setNotice] = useState<string>('');
  const [confirmSession, setConfirmSession] = useState<ConfirmSession | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [feed, setFeed] = useState<FeedIntent>();
  const [placementUpdate, setPlacementUpdate] = useState<FeedChoices>();
  const placementVersion = useRef(0);
  const [placementNotice, setPlacementNotice] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

  // Refs（防止异步回调读到旧状态 / 迟到响应）
  const connection = useMemo(() => new CompanionConnection(token), [token]);
  const noticeTimerRef = useRef<number | undefined>(undefined);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const albumInputRef = useRef<HTMLInputElement | null>(null);

  const loopTimerRef = useRef<number | undefined>(undefined);
  const loopActiveRef = useRef(false);
  const inFlightRef = useRef(false);
  const liveAbortRef = useRef<AbortController | null>(null);
  const liveEpochRef = useRef(0);
  const singleReqIdRef = useRef(0);
  const skipGuardRef = useRef<SkipGuard>({ awayFrames: 0 });
  const lastLookupRef = useRef<{ key: string; at: number } | null>(null);

  const modeRef = useRef<ScanMode>(mode);
  const formatPrefRef = useRef<FormatPreference>(formatPref);
  const serverDefaultFormatRef = useRef<SpoolFormat>(serverDefaultFormat);
  const pausedRef = useRef(paused);
  const singleUploadingRef = useRef(singleUploading);
  const undoingRef = useRef(false);
  const repeatingRef = useRef(false);
  const startingCameraRef = useRef(false);
  const connectionStateRef = useRef<ConnectionState>(connectionState);

  const overlayOpen = Boolean(confirmSession || manualOpen || historyOpen || feed);
  useSheetFocus(
    confirmSession ? 'confirm' : feed ? 'feed' : manualOpen ? 'manual' : historyOpen ? 'history' : '',
  );
  const scannerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 抽屉显示期间，键盘与辅助功能只访问当前表单，保持取景视频挂载。
    if (scannerRef.current) scannerRef.current.inert = overlayOpen;
  }, [overlayOpen]);
  // iOS 键盘覆盖布局视口，按可见窗口定位抽屉，保持操作和输入区可达。
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!overlayOpen || !viewport) return;
    const root = document.documentElement;
    const sync = () => {
      root.style.setProperty('--sheet-height', viewport.height + 'px');
      root.style.setProperty('--sheet-offset', viewport.offsetTop + 'px');
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      root.style.removeProperty('--sheet-height');
      root.style.removeProperty('--sheet-offset');
    };
  }, [overlayOpen]);
  const overlayOpenRef = useRef(overlayOpen);

  modeRef.current = mode;
  formatPrefRef.current = formatPref;
  pausedRef.current = paused;
  singleUploadingRef.current = singleUploading;
  connectionStateRef.current = connectionState;
  overlayOpenRef.current = overlayOpen;

  const syncPlacements = useCallback((data: FeedChoices) => {
    const index = new Map(data.rolls.map((s) => [s.id, s]));
    setEntries((entries) =>
      entries.map((item) => {
        if (item.status !== 'added' || item.undone) return item;
        const rolls = item.spoolIds.flatMap((id) => index.get(id) ?? []);
        if (!rolls.length) return item;
        return {
          ...item,
          mounted: rolls.some(
            (s) => isFeed(s.location) || (item.netWeightG && item.netWeightG !== s.remainingG),
          ),
          locations: [
            ...new Set(rolls.map((s) => s.location + (s.sourceLocation ? ' · ' + s.sourceLocation : ''))),
          ],
        };
      }),
    );
  }, []);
  useEffect(() => {
    if (!placementNotice) return;
    const timer = window.setTimeout(() => setPlacementNotice(''), 2800);
    return () => window.clearTimeout(timer);
  }, [placementNotice]);
  const latestEntry = resultVisible && entries.length > 0 ? entries[0] : null;
  const isExpired = connectionState === 'expired';
  const isConnectionExpired = useCallback(() => connectionStateRef.current === 'expired', []);

  const showNotice = useCallback((msg: string, durationMs = 4500) => {
    setNotice(msg);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    if (durationMs > 0) {
      noticeTimerRef.current = window.setTimeout(() => {
        setNotice((cur) => (cur === msg ? '' : cur));
      }, durationMs);
    }
  }, []);

  const abortLiveFrame = useCallback(() => {
    liveEpochRef.current += 1;
    if (loopTimerRef.current) {
      window.clearTimeout(loopTimerRef.current);
      loopTimerRef.current = undefined;
    }
    if (liveAbortRef.current) {
      liveAbortRef.current.abort();
      liveAbortRef.current = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    loopActiveRef.current = false;
    abortLiveFrame();
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setPaused(false);
    setTorchOn(false);
    setLiveHint(modeRef.current === 'add' ? '对准标签参数区' : '对准参数区查库存');
  }, [abortLiveFrame]);

  const markAuthExpired = useCallback(() => {
    connectionStateRef.current = 'expired';
    setConnectionState('expired');
    stopCamera();
    setConfirmSession(null);
    setManualOpen(false);
    setHistoryOpen(false);
    setFeed(undefined);
    setNotice('');
    connection.close();
    history.replaceState(null, '', window.location.pathname);
  }, [stopCamera, connection]);

  const catalogRequest = useRef(0);
  const loadCatalog = useCallback(async () => {
    if (!token || isConnectionExpired()) return;
    const request = ++catalogRequest.current;
    setCatalogLoading(true);
    try {
      const data = await fetchCatalog(token);
      if (request === catalogRequest.current && data && Array.isArray(data.brands)) {
        setCatalog(data);
      }
    } catch (err) {
      if (err instanceof MobileApiError && err.kind === 'auth') markAuthExpired();
      if (request === catalogRequest.current) setCatalog(null);
    } finally {
      if (request === catalogRequest.current) setCatalogLoading(false);
    }
  }, [isConnectionExpired, markAuthExpired, token]);

  const pushEntry = useCallback((entry: Omit<ScanEntry, 'id' | 'time'>) => {
    const full: ScanEntry = {
      ...entry,
      id: makeEntryId(),
      time: nowTimeLabel(),
    };
    setEntries((prev) => [full, ...prev].slice(0, 30));
    setResultVisible(true);
    return full;
  }, []);

  const resolveInitialFormat = useCallback(
    (payloadFormat?: SpoolFormat, draftFormat?: SpoolFormat): SpoolFormat => {
      // 优先级：手机端手动指定的包装 > 标签/记忆识别出的包装 > 电脑默认包装 > 带料盘
      if (formatPrefRef.current !== 'auto') return formatPrefRef.current;
      return payloadFormat ?? draftFormat ?? serverDefaultFormatRef.current ?? 'spool';
    },
    [],
  );

  const openConfirmForDraft = useCallback(
    (payload: OcrResultPayload, fromLive: boolean) => {
      if (!payload.draft || !payload.scanId) {
        showNotice('标签信息不完整，请靠近一点重新扫一次');
        return;
      }
      abortLiveFrame();
      overlayOpenRef.current = true;
      setNotice('');
      if (!catalog) void loadCatalog();

      setConfirmSession({
        mode: 'confirm',
        scanId: payload.scanId,
        draft: payload.draft,
        secondaryHex: payload.spec?.secondaryHex,
        initialFormat: resolveInitialFormat(payload.format, payload.draft.format),
        initialCount: 1,
        fromLive,
      });
      playFeedbackTone('ok');
      triggerHaptic([35, 35, 35]);
    },
    [abortLiveFrame, catalog, loadCatalog, resolveInitialFormat, showNotice],
  );

  const scheduleNextFrame = useCallback(
    (delayMs: number) => {
      if (!loopActiveRef.current) return;
      if (
        pausedRef.current ||
        overlayOpenRef.current ||
        singleUploadingRef.current ||
        isConnectionExpired() ||
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      if (loopTimerRef.current) window.clearTimeout(loopTimerRef.current);
      loopTimerRef.current = window.setTimeout(() => {
        void runLiveFrameRef.current();
      }, delayMs);
    },
    [isConnectionExpired],
  );

  const runLiveFrame = useCallback(async () => {
    if (!loopActiveRef.current) return;
    if (
      pausedRef.current ||
      overlayOpenRef.current ||
      singleUploadingRef.current ||
      isConnectionExpired() ||
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    if (inFlightRef.current) {
      scheduleNextFrame(350);
      return;
    }
    if (connectionStateRef.current !== 'connected' || !scanEpoch()) {
      setLiveHint('等待重连…');
      scheduleNextFrame(1400);
      return;
    }

    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      scheduleNextFrame(350);
      return;
    }

    inFlightRef.current = true;
    const epoch = liveEpochRef.current;
    const reqMode = modeRef.current;
    const controller = new AbortController();
    liveAbortRef.current = controller;

    try {
      const crop = computeCoverCrop(video, frameRef.current);
      if (!crop) {
        scheduleNextFrame(250);
        return;
      }
      const { sx, sy, sw, sh } = crop;

      const scale = Math.min(1, 1280 / Math.max(sw, sh, 1));
      const dw = Math.max(1, Math.round(sw * scale));
      const dh = Math.max(1, Math.round(sh * scale));

      let canvas = canvasRef.current;
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvasRef.current = canvas;
      }
      canvas.width = dw;
      canvas.height = dh;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        scheduleNextFrame(600);
        return;
      }
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);
      const imageBase64 = canvas.toDataURL('image/jpeg', 0.82);

      const guard = skipGuardRef.current;
      const data = await postOcr(
        token,
        {
          imageBase64,
          mode: reqMode,
          spoolFormat: formatPrefRef.current,
          live: true,
          ...(reqMode === 'add' && guard.scanId ? { skipScanId: guard.scanId } : {}),
          ...(reqMode === 'add' && guard.specId ? { skipSpecId: guard.specId } : {}),
          clientId: clientIdRef.current,
        },
        controller.signal,
      );

      // 拦截迟到响应（切模式/弹层打开/暂停/单拍上传/失效）
      if (
        epoch !== liveEpochRef.current ||
        !loopActiveRef.current ||
        pausedRef.current ||
        overlayOpenRef.current ||
        singleUploadingRef.current ||
        isConnectionExpired()
      ) {
        return;
      }

      if (data.status === 'added' && data.spec) {
        const spoolIds = data.spoolIds ?? [];
        const addedCount = spoolIds.length > 0 ? spoolIds.length : 1;
        skipGuardRef.current = {
          scanId: data.scanId,
          specId: data.spec.id,
          awayFrames: 0,
        };
        setSessionAddedCount((n) => n + addedCount);
        pushEntry({
          status: 'added',
          scanId: data.scanId,
          spoolIds,
          addedCount,
          matchReason: data.matchReason,
          spec: data.spec,
          brandName: data.brandName,
          format: data.format,
          netWeightG: data.draft?.netWeightG ?? data.spec.netWeightG,
          totalCount: data.totalCount,
          locations: data.locations,
          draft: data.draft,
        });
        setLiveHint(`已入库 · ${data.spec.colorName}`);
        playFeedbackTone('ok');
        triggerHaptic(45);
        scheduleNextFrame(1200);
      } else if (data.status === 'lookup' && data.spec) {
        skipGuardRef.current.awayFrames = 0;
        const lookupKey = data.spec.id;
        const now = Date.now();
        const isRepeatBeep =
          lastLookupRef.current?.key === lookupKey && now - lastLookupRef.current.at < 2600;
        lastLookupRef.current = { key: lookupKey, at: now };

        if (!isRepeatBeep) {
          pushEntry({
            status: 'lookup',
            scanId: data.scanId,
            spoolIds: [],
            addedCount: 0,
            matchReason: data.matchReason,
            spec: data.spec,
            brandName: data.brandName,
            totalRemainingG: data.totalRemainingG,
            totalCount: data.totalCount,
            locations: data.locations,
          });
          playFeedbackTone('ok');
          triggerHaptic(30);
        }
        setLiveHint(`已查到 · ${data.spec.colorName}`);
        scheduleNextFrame(1500);
      } else if (data.status === 'third_party_draft') {
        skipGuardRef.current.awayFrames = 0;
        setLiveHint('请核对耗材信息');
        openConfirmForDraft(data, true);
      } else if (data.status === 'reading') {
        skipGuardRef.current.awayFrames = 0;
        setLiveHint('识别中，请拿稳…');
        scheduleNextFrame(450);
      } else if (data.status === 'cooldown_same') {
        skipGuardRef.current.awayFrames = 0;
        setLiveHint('同卷已扫，移开扫下一卷');
        scheduleNextFrame(600);
      } else if (data.status === 'not_found') {
        skipGuardRef.current.awayFrames = 0;
        const now = Date.now();
        const isRepeat = lastLookupRef.current?.key === 'not_found' && now - lastLookupRef.current.at < 2600;
        lastLookupRef.current = { key: 'not_found', at: now };
        if (!isRepeat) {
          pushEntry({
            status: 'not_found',
            spoolIds: [],
            addedCount: 0,
          });
          playFeedbackTone('warn');
        }
        setLiveHint('库里暂无这款耗材');
        scheduleNextFrame(1400);
      } else if (data.status === 'no_match' && data.message) {
        // 仍在拍参数表。只更新取景提示，保留上一次入库的撤销操作和防重状态。
        skipGuardRef.current.awayFrames = 0;
        setLiveHint(data.message);
        scheduleNextFrame(700);
      } else {
        // no_text / 无提示的 no_match：连续两帧移开后解除防重，允许连扫同款下一卷
        const hasGuard = Boolean(skipGuardRef.current.scanId || skipGuardRef.current.specId);
        if (hasGuard) {
          skipGuardRef.current.awayFrames += 1;
          if (skipGuardRef.current.awayFrames >= 2) {
            skipGuardRef.current = { awayFrames: 0 };
            setLiveHint(reqMode === 'add' ? '对准下一卷参数区' : '对准参数区查库存');
          } else {
            setLiveHint('移开后扫下一卷…');
          }
        } else {
          setLiveHint(reqMode === 'add' ? '对准标签参数区' : '对准参数区查库存');
        }
        scheduleNextFrame(600);
      }
    } catch (err) {
      if (err instanceof MobileApiError) {
        if (err.kind === 'abort') return;
        if (err.kind === 'auth') {
          markAuthExpired();
          return;
        }
        if (err.kind === 'network') {
          if (reqMode === 'add') {
            pausedRef.current = true;
            setPaused(true);
            setLiveHint('请核对库存后继续');
            showNotice(err.userMessage, 8500);
            return;
          }
          setLiveHint('等待重连…');
          scheduleNextFrame(1500);
          return;
        }
      }
      if (epoch === liveEpochRef.current && loopActiveRef.current) {
        setLiveHint('没看清，靠近拿稳再试');
        scheduleNextFrame(900);
      }
    } finally {
      if (liveAbortRef.current === controller) {
        liveAbortRef.current = null;
      }
      inFlightRef.current = false;
    }
  }, [
    isConnectionExpired,
    markAuthExpired,
    openConfirmForDraft,
    pushEntry,
    scheduleNextFrame,
    showNotice,
    token,
  ]);

  const runLiveFrameRef = useRef(runLiveFrame);
  runLiveFrameRef.current = runLiveFrame;

  // 弹层打开时立即停扫；关闭后如相机在运行则恢复扫描
  useEffect(() => {
    if (overlayOpen) {
      abortLiveFrame();
    } else if (
      loopActiveRef.current &&
      !pausedRef.current &&
      !singleUploadingRef.current &&
      !isConnectionExpired()
    ) {
      scheduleNextFrame(420);
    }
  }, [overlayOpen, abortLiveFrame, isConnectionExpired, scheduleNextFrame]);

  // 页面切到后台时暂停实时帧，切回前台自动恢复
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        abortLiveFrame();
      } else if (
        loopActiveRef.current &&
        !pausedRef.current &&
        !overlayOpenRef.current &&
        !singleUploadingRef.current &&
        !isConnectionExpired()
      ) {
        scheduleNextFrame(350);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [abortLiveFrame, isConnectionExpired, scheduleNextFrame]);

  // 组件卸载清理
  useEffect(() => {
    return () => {
      stopCamera();
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    };
  }, [stopCamera]);

  // WebSocket 连接与自动重连（处理 4001 凭证失效、断线重连、旧版扫码回执）
  const connectWs = useCallback(() => {
    if (!token || isConnectionExpired()) return;
    connection.connect({
      onExpired: markAuthExpired,
      onDisconnected: () => {
        connectionStateRef.current = 'disconnected';
        setConnectionState('disconnected');
        placementVersion.current++;
        abortLiveFrame();
      },
      onUpdate: (msg, reset) => {
        if (msg.type === 'error') {
          showNotice(msg.message || '未完成操作，请核对库存后再试');
          if (loopActiveRef.current) scheduleNextFrame(350);
          return;
        }
        if (msg.type === 'placement_changed' && modeRef.current === 'add') {
          const version = ++placementVersion.current;
          void loadPlacement(token)
            .then((data) => {
              if (version !== placementVersion.current || modeRef.current !== 'add') return;
              syncPlacements(data);
              setPlacementUpdate(data);
            })
            .catch(() => {});
          return;
        }
        if (msg.type === 'connected' || msg.type === 'mode_sync') {
          if (msg.type === 'connected') {
            if (connectionStateRef.current === 'disconnected' && modeRef.current === 'lookup') {
              setResultVisible(false);
              lastLookupRef.current = null;
            }
            connectionStateRef.current = 'connected';
            setConnectionState('connected');
            void loadCatalog();
          }
          if (reset) {
            singleReqIdRef.current++;
            placementVersion.current++;
            setConfirmSession(null);
            setManualOpen(false);
            setFeed(undefined);
            setResultVisible(false);
            abortLiveFrame();
            lastLookupRef.current = null;
          }
          if (msg.type === 'connected' && loopActiveRef.current && msg.mode === modeRef.current)
            scheduleNextFrame(250);
          if (msg.defaultScanFormat === 'spool' || msg.defaultScanFormat === 'refill') {
            serverDefaultFormatRef.current = msg.defaultScanFormat;
            setServerDefaultFormat(msg.defaultScanFormat);
          }
          if ((msg.mode === 'add' || msg.mode === 'lookup') && msg.mode !== modeRef.current) {
            modeRef.current = msg.mode;
            if (msg.mode === 'lookup') {
              setFeed(undefined);
              setConfirmSession(null);
              setManualOpen(false);
            }
            setMode(msg.mode);
            setLiveHint(msg.mode === 'add' ? '对准标签参数区' : '对准参数区查库存');
            setResultVisible(false);
            skipGuardRef.current = { awayFrames: 0 };
            abortLiveFrame();
            if (loopActiveRef.current && !pausedRef.current && !overlayOpenRef.current) {
              scheduleNextFrame(350);
            }
          }
        } else if (msg.type === 'catalog_changed') {
          void loadCatalog();
        } else if (msg.type === 'scan_result') {
          const spoolIds: string[] = Array.isArray(msg.spoolIds)
            ? msg.spoolIds.filter((x: unknown): x is string => typeof x === 'string')
            : [];
          const scanId = typeof msg.scanId === 'string' ? msg.scanId : undefined;
          const addedCount = msg.status === 'added' ? (spoolIds.length > 0 ? spoolIds.length : 1) : 0;

          if (msg.status === 'added') {
            setSessionAddedCount((n) => n + addedCount);
          }

          pushEntry({
            status: msg.status,
            scanId,
            spoolIds,
            addedCount,
            code: typeof msg.code === 'string' ? msg.code : undefined,
            spec: msg.spec,
            brandName: msg.brandName,
            format: msg.format,
            netWeightG: msg.spec?.netWeightG,
            totalCount: msg.totalCount,
            totalRemainingG: msg.totalRemainingG,
            locations: msg.locations,
            message: msg.status === 'unbound' ? '请核对后重新输入' : undefined,
          });
          playFeedbackTone(msg.status === 'unbound' ? 'warn' : 'ok');
          triggerHaptic(msg.status === 'unbound' ? [70, 45, 70] : 40);
        }
      },
    });
  }, [
    connection,
    showNotice,
    abortLiveFrame,
    isConnectionExpired,
    loadCatalog,
    markAuthExpired,
    pushEntry,
    scheduleNextFrame,
    syncPlacements,
    token,
  ]);

  useEffect(() => {
    if (!token) {
      setConnectionState('expired');
      return;
    }
    connectWs();
    const handleOnline = () => {
      if (connectionStateRef.current === 'disconnected') connectWs();
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
      connection.close();
    };
  }, [connectWs, token, connection]);

  // 开启实时相机
  const startCamera = useCallback(async () => {
    if (startingCameraRef.current || isConnectionExpired()) return;
    setNotice('');

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraIssue('unsupported');
      return;
    }

    startingCameraRef.current = true;
    setStartingCamera(true);
    setCameraIssue(null);

    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });

      // 如果启动过程中凭证失效，立刻释放镜头
      if (isConnectionExpired()) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }

      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
      }

      setCameraActive(true);
      setPaused(false);
      pausedRef.current = false;
      loopActiveRef.current = true;
      skipGuardRef.current = { awayFrames: 0 };
      setLiveHint(modeRef.current === 'add' ? '对准标签参数区' : '对准参数区查库存');
      scheduleNextFrame(450);
    } catch (err) {
      stopCamera();
      setCameraIssue(classifyCameraError(err));
    } finally {
      startingCameraRef.current = false;
      setStartingCamera(false);
    }
  }, [isConnectionExpired, scheduleNextFrame, stopCamera]);

  const handleTogglePause = useCallback(() => {
    if (!cameraActive) return;
    const next = !pausedRef.current;
    pausedRef.current = next;
    setPaused(next);
    if (next) {
      abortLiveFrame();
      setLiveHint('已暂停');
    } else {
      // 恢复取景不意味着换卷。只有实际移开或扫到另一款才解除上一次的防重。
      skipGuardRef.current.awayFrames = 0;
      setLiveHint(modeRef.current === 'add' ? '对准标签参数区' : '对准参数区查库存');
      scheduleNextFrame(250);
    }
  }, [abortLiveFrame, cameraActive, scheduleNextFrame]);

  const handleToggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      showNotice('当前浏览器不支持开关补光灯');
    }
  }, [showNotice, torchOn]);

  // 切换入库 / 查库存（不改动本次已入库计数，清掉旧防重和在途实时帧）
  const handleSwitchMode = useCallback(
    (nextMode: ScanMode) => {
      if (nextMode === modeRef.current || isConnectionExpired()) return;
      if (!connection.setMode(nextMode)) {
        showNotice('请等电脑重新连接后再切换模式');
        return;
      }
      abortLiveFrame();
      setLiveHint('正在切换模式…');
    },
    [abortLiveFrame, isConnectionExpired, showNotice, connection],
  );

  // 拍照 / 相册选图（不带 skipScanId/skipSpecId，再选同图视为用户主动扫下一卷）
  const handlePhotoFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || singleUploadingRef.current || isConnectionExpired()) return;

      setNotice('');
      singleUploadingRef.current = true;
      setSingleUploading(true);
      abortLiveFrame();

      const reqId = ++singleReqIdRef.current;

      try {
        const epoch = scanEpoch();
        const imageBase64 = await compressImageToDataUrl(file);
        if (epoch !== scanEpoch() || reqId !== singleReqIdRef.current) return;
        const data = await postOcr(token, {
          imageBase64,
          mode: modeRef.current,
          spoolFormat: formatPrefRef.current,
          live: false,
          clientId: clientIdRef.current,
        });

        if (reqId !== singleReqIdRef.current || isConnectionExpired()) return;

        if (data.status === 'added' && data.spec) {
          const spoolIds = data.spoolIds ?? [];
          const addedCount = spoolIds.length > 0 ? spoolIds.length : 1;
          setSessionAddedCount((n) => n + addedCount);
          // 实时相机开着时防止镜头立刻重复扫同一盒；单拍/相册本身不受 skipGuard 限制
          if (loopActiveRef.current) {
            skipGuardRef.current = {
              scanId: data.scanId,
              specId: data.spec.id,
              awayFrames: 0,
            };
          }
          pushEntry({
            status: 'added',
            scanId: data.scanId,
            spoolIds,
            addedCount,
            matchReason: data.matchReason,
            spec: data.spec,
            brandName: data.brandName,
            format: data.format,
            netWeightG: data.draft?.netWeightG ?? data.spec.netWeightG,
            totalCount: data.totalCount,
            locations: data.locations,
            draft: data.draft,
          });
          playFeedbackTone('ok');
          triggerHaptic(45);
        } else if (data.status === 'lookup' && data.spec) {
          pushEntry({
            status: 'lookup',
            scanId: data.scanId,
            spoolIds: [],
            addedCount: 0,
            matchReason: data.matchReason,
            spec: data.spec,
            brandName: data.brandName,
            totalRemainingG: data.totalRemainingG,
            totalCount: data.totalCount,
            locations: data.locations,
          });
          playFeedbackTone('ok');
          triggerHaptic(35);
        } else if (data.status === 'third_party_draft') {
          openConfirmForDraft(data, false);
        } else if (data.status === 'not_found') {
          pushEntry({
            status: 'not_found',
            spoolIds: [],
            addedCount: 0,
          });
          playFeedbackTone('warn');
          triggerHaptic([60, 40, 60]);
        } else {
          // no_match 带服务器短提示（如官方表格缺码）时只展示这句；其余按未识别处理
          const hint = data.status === 'no_match' && data.message ? data.message : null;
          pushEntry({
            status: 'no_text',
            spoolIds: [],
            addedCount: 0,
            ...(hint ? { message: hint } : {}),
          });
          playFeedbackTone('warn');
          triggerHaptic([60, 40, 60]);
        }
      } catch (err) {
        if (err instanceof MobileApiError) {
          if (err.kind === 'auth') {
            markAuthExpired();
            return;
          }
          showNotice(err.userMessage);
        } else {
          showNotice('这次没认出来，请靠近标签、避开反光并拿稳手机再试一次。');
        }
        playFeedbackTone('warn');
      } finally {
        singleUploadingRef.current = false;
        setSingleUploading(false);
        if (
          loopActiveRef.current &&
          !pausedRef.current &&
          !overlayOpenRef.current &&
          !isConnectionExpired()
        ) {
          scheduleNextFrame(500);
        }
      }
    },
    [
      abortLiveFrame,
      isConnectionExpired,
      markAuthExpired,
      openConfirmForDraft,
      pushEntry,
      scheduleNextFrame,
      showNotice,
      token,
    ],
  );

  // 快捷加一和核对后入库共用历史、撤销和实时扫描防重。
  const recordAddition = useCallback(
    (data: OcrResultPayload, input: LabelConfirmInput) => {
      const spoolIds = data.spoolIds ?? [];
      const addedCount = spoolIds.length || Math.max(1, input.count);
      setSessionAddedCount((n) => n + addedCount);
      return pushEntry({
        status: 'added',
        scanId: data.scanId ?? input.scanId,
        spoolIds,
        addedCount,
        matchReason: 'confirmed',
        spec: data.spec,
        brandName: data.brandName ?? input.brandName,
        format: data.format ?? input.format,
        netWeightG: input.netWeightG,
        totalCount: data.totalCount,
        locations: data.locations,
        draft: data.draft,
      });
    },
    [pushEntry],
  );

  const finishAddition = useCallback((data: OcrResultPayload, input: LabelConfirmInput) => {
    skipGuardRef.current = {
      scanId: data.scanId ?? input.scanId,
      specId: data.spec?.id,
      awayFrames: 0,
    };
    setLiveHint(`已入库 · ${data.spec?.colorName ?? input.colorName}`);
    playFeedbackTone('ok');
    triggerHaptic(45);
  }, []);

  const quickAdd = async ({ brand, series, color }: CatalogRow, format: SpoolFormat) => {
    if (modeRef.current !== 'add' || connectionStateRef.current !== 'connected') {
      throw new MobileApiError('server', '请检查电脑连接和入库模式');
    }
    const input: LabelConfirmInput = {
      scanId: 'manual-' + createClientId(),
      specId: color.id,
      brandId: brand.id,
      series: series.name,
      material: series.material,
      colorName: color.colorName,
      colorHex: color.colorHex,
      colorCode: color.colorCode,
      diameterMm: color.diameterMm,
      netWeightG: color.netWeightG ?? 1000,
      format,
      count: 1,
    };
    try {
      const data = await postManual(token, { mode: 'add', input });
      if (data.status !== 'added' || data.spec?.id !== color.id || data.spoolIds?.length !== 1) {
        throw new MobileApiError('server', '入库结果待核对，请先查看库存');
      }
      const entry = recordAddition(data, input);
      finishAddition(data, input);
      return entry;
    } catch (err) {
      if (err instanceof MobileApiError && err.kind === 'auth') markAuthExpired();
      throw err;
    }
  };

  // 确认页提交（首次第三方入库 & 记忆命中“改一下”）
  const handleConfirmSubmit = useCallback(
    async (input: LabelConfirmInput) => {
      const session = confirmSession;
      if (!session) return;

      let data: OcrResultPayload;
      try {
        if (modeRef.current !== 'add') throw new MobileApiError('server', '已切换到查库存');
        if (connectionStateRef.current !== 'connected')
          throw new MobileApiError('server', '已断开，重连后再确认。');
        data =
          session.mode === 'manual'
            ? await postManual(token, { mode: 'add', input })
            : await postConfirm(token, input);
      } catch (err) {
        if (err instanceof MobileApiError) {
          if (err.kind === 'auth') {
            markAuthExpired();
            return;
          }
          throw err;
        }
        throw new MobileApiError('server', '尚未确认入库结果，请先核对库存。');
      }

      const newSpoolIds = data.spoolIds ?? [];
      const addedCount = newSpoolIds.length > 0 ? newSpoolIds.length : Math.max(1, input.count);
      const nextScanId = data.scanId ?? session.scanId;

      if (session.mode === 'edit') {
        const removedCount = session.replaceSpoolIds?.length ?? 0;
        setSessionAddedCount((n) => Math.max(0, n - removedCount + addedCount));

        // 替换原记录，保持历史与结果卡一致，避免旧 spoolIds 被再次撤销
        const updatedEntry: ScanEntry = {
          id: session.sourceEntryId ?? makeEntryId(),
          time: nowTimeLabel(),
          status: 'added',
          scanId: nextScanId,
          spoolIds: newSpoolIds,
          addedCount,
          undone: false,
          matchReason: 'confirmed',
          spec: data.spec,
          brandName: data.brandName ?? input.brandName,
          format: data.format ?? input.format,
          netWeightG: input.netWeightG,
          totalCount: data.totalCount,
          locations: data.locations,
          draft: data.draft,
        };
        setEntries((prev) => {
          const rest = prev.filter((item) => item.id !== session.sourceEntryId);
          return [updatedEntry, ...rest].slice(0, 30);
        });
        setResultVisible(true);
      } else {
        recordAddition(data, input);
      }
      finishAddition(data, input);
      setConfirmSession(null);
      setManualOpen(false);

      // 若新建了品牌或颜色，后台刷新目录供下一次直接点选
      if (!input.specId || input.colorCode) {
        void loadCatalog();
      }
    },
    [confirmSession, finishAddition, loadCatalog, markAuthExpired, recordAddition, token],
  );

  const handleConfirmSkip = useCallback(() => {
    const session = confirmSession;
    if (session?.mode === 'confirm' && session.fromLive) {
      // 跳过后标记当前标签为待移开，避免下一帧立刻重新弹出同一个抽屉
      skipGuardRef.current = {
        scanId: session.scanId,
        specId: session.draft.specId,
        awayFrames: 0,
      };
      setLiveHint('已跳过，移开后扫下一卷');
    }
    setConfirmSession(null);
  }, [confirmSession]);

  // 撤销本次入库
  const handleUndo = useCallback(
    async (entry: ScanEntry, inline = false): Promise<boolean> => {
      if (modeRef.current !== 'add' || undoingRef.current || entry.undone || entry.spoolIds.length === 0)
        return false;
      undoingRef.current = true;
      setUndoing(true);
      setNotice('');

      try {
        const response = await postUndo(token, entry.spoolIds);
        if (!response.ok) throw new MobileApiError('server', '撤销结果待核对，请先查看库存');
        const removedCount = entry.spoolIds.length;
        setSessionAddedCount((n) => Math.max(0, n - removedCount));
        setEntries((prev) =>
          prev.map((item) =>
            item.id === entry.id
              ? {
                  ...item,
                  undone: true,
                  spoolIds: [],
                  totalCount:
                    typeof item.totalCount === 'number'
                      ? Math.max(0, item.totalCount - removedCount)
                      : item.totalCount,
                }
              : item,
          ),
        );
        playFeedbackTone('ok');
        triggerHaptic(30);
        return true;
      } catch (err) {
        if (err instanceof MobileApiError && err.kind === 'auth') {
          markAuthExpired();
          return false;
        }
        if (!inline)
          showNotice(
            err instanceof MobileApiError ? err.userMessage : '撤回没成功，请确认电脑上的应用开着再试。',
          );
        playFeedbackTone('warn');
        return false;
      } finally {
        undoingRef.current = false;
        setUndoing(false);
      }
    },
    [markAuthExpired, showNotice, token],
  );

  // 打开“改一下”（记忆命中后修正，保存时传 replaceSpoolIds）
  const handleOpenEdit = useCallback(
    (entry: ScanEntry) => {
      if (!entry.scanId || entry.undone) return;
      abortLiveFrame();
      overlayOpenRef.current = true;
      setNotice('');
      if (!catalog) void loadCatalog();

      const spec = entry.spec;
      const base = entry.draft;
      const draft: LabelDraft = {
        specId: base?.specId ?? spec?.id,
        brandId: base?.brandId ?? spec?.brandId,
        detectedBrandName: base?.detectedBrandName ?? entry.brandName,
        material: base?.material ?? spec?.material ?? 'PLA',
        series: base?.series ?? spec?.series ?? '',
        diameterMm: base?.diameterMm ?? spec?.diameterMm,
        colorCode: base?.colorCode ?? spec?.colorCode,
        colorName: base?.colorName ?? spec?.colorName ?? '',
        colorNameEn: base?.colorNameEn ?? spec?.colorNameEn,
        colorHex: base?.colorHex ?? spec?.colorHex ?? '#888888',
        finish: base?.finish ?? spec?.finish ?? 'glossy',
        netWeightG: base?.netWeightG ?? entry.netWeightG ?? spec?.netWeightG ?? 1000,
        tempNozzle: base?.tempNozzle ?? spec?.tempNozzle,
        tempBed: base?.tempBed ?? spec?.tempBed,
        amsCompatible: base?.amsCompatible ?? spec?.amsCompatible ?? true,
        format: entry.format ?? base?.format,
        missing: [],
        learned: true,
      };

      setConfirmSession({
        mode: 'edit',
        scanId: entry.scanId,
        draft,
        secondaryHex: spec?.secondaryHex,
        initialFormat: entry.format ?? resolveInitialFormat(undefined, base?.format),
        initialCount: Math.max(1, entry.spoolIds.length || entry.addedCount || 1),
        replaceSpoolIds: entry.spoolIds,
        sourceEntryId: entry.id,
        fromLive: false,
      });
    },
    [abortLiveFrame, catalog, loadCatalog, resolveInitialFormat],
  );

  // 按原始记录追加，重号时也不会换成其他规格。
  const handleRepeat = useCallback(
    async (entry: ScanEntry) => {
      if (
        repeatingRef.current ||
        entry.undone ||
        connectionStateRef.current !== 'connected' ||
        !entry.scanId ||
        modeRef.current !== 'add'
      )
        return;

      repeatingRef.current = true;
      setRepeating(true);
      setNotice('');

      // 将重试编号放在当前结果上，回执丢失时只重发这一笔，不把核对误作新加一卷。
      const operationId = entry.pendingRepeat ?? createClientId();
      const markPending = (pendingRepeat?: string) =>
        setEntries((prev) => prev.map((item) => (item.id === entry.id ? { ...item, pendingRepeat } : item)));
      try {
        const data = await postRepeat(token, entry.scanId, operationId);
        if (entry.pendingRepeat) markPending();
        const spoolIds = data.spoolIds ?? [];
        const addedCount = spoolIds.length > 0 ? spoolIds.length : 1;
        setSessionAddedCount((n) => n + addedCount);

        pushEntry({
          status: 'added',
          scanId: data.scanId ?? entry.scanId,
          replayed: data.replayed,
          spoolIds,
          addedCount,
          matchReason: data.matchReason,
          spec: data.spec ?? entry.spec,
          brandName: data.brandName ?? entry.brandName,
          format: data.format ?? entry.format,
          netWeightG: data.draft?.netWeightG ?? entry.netWeightG ?? data.spec?.netWeightG,
          totalCount: data.totalCount,
          locations: data.locations,
          draft: data.draft,
        });
        playFeedbackTone('ok');
        triggerHaptic(40);
      } catch (err) {
        if (err instanceof MobileApiError) {
          if (err.kind === 'auth') {
            markAuthExpired();
            return;
          }
          if (err.kind === 'network' || err.kind === 'abort') markPending(operationId);
          else showNotice(err.userMessage);
        } else {
          markPending(operationId);
        }
        playFeedbackTone('warn');
      } finally {
        repeatingRef.current = false;
        setRepeating(false);
      }
    },
    [markAuthExpired, pushEntry, showNotice, token],
  );

  const openManual = () => {
    if (singleUploadingRef.current || isConnectionExpired()) return;
    abortLiveFrame();
    overlayOpenRef.current = true;
    setNotice('');
    setManualOpen(true);
    void loadCatalog();
  };

  const pickManual = (draft: LabelDraft, secondaryHex?: string) => {
    if (modeRef.current !== 'add') return;
    setConfirmSession({
      mode: 'manual',
      draft,
      secondaryHex,
      scanId: 'manual-' + createClientId(),
      initialFormat: resolveInitialFormat(),
      initialCount: 1,
    });
  };

  const lookupManual = async (specId: string) => {
    try {
      const data = await postManual(token, { mode: 'lookup', specId });
      if (data.status !== 'lookup' || !data.spec) throw new MobileApiError('server', '请返回重新选款');
      if (modeRef.current !== 'lookup') return;
      pushEntry({
        status: 'lookup',
        spec: data.spec,
        brandName: data.brandName,
        totalCount: data.totalCount,
        totalRemainingG: data.totalRemainingG,
        locations: data.locations,
        addedCount: 0,
        spoolIds: [],
      });
      setManualOpen(false);
      triggerHaptic(35);
    } catch (err) {
      if (err instanceof MobileApiError && err.kind === 'auth') markAuthExpired();
      else throw err;
    }
  };

  const openFeed = (tab: FeedIntent['tab'], entry?: ScanEntry) => {
    abortLiveFrame();
    overlayOpenRef.current = true;
    setHistoryOpen(false);
    setPlacementUpdate(undefined);
    setFeed({ tab, ids: entry?.spoolIds });
  };
  const triggerPhotoPicker = useCallback(() => {
    if (singleUploadingRef.current || isConnectionExpired()) return;
    cameraInputRef.current?.click();
  }, [isConnectionExpired]);

  const triggerAlbumPicker = useCallback(() => {
    if (singleUploadingRef.current || isConnectionExpired()) return;
    albumInputRef.current?.click();
  }, [isConnectionExpired]);

  return (
    <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#0c0d0f] text-[#f2f3f5]">
      <div ref={scannerRef} aria-hidden={overlayOpen || undefined} className="contents">
        {/* 取景时压暗上下边缘，保证操作栏在浅色画面上可读 */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
            cameraActive ? 'opacity-100' : 'opacity-0'
          }`}
        />
        {cameraActive && (
          <>
            <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-[#0c0d0f]/85 via-[#0c0d0f]/35 to-transparent" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-[#0c0d0f]/95 via-[#0c0d0f]/60 to-transparent" />
          </>
        )}

        {/* 隐藏的拍照与相册文件输入 */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => void handlePhotoFile(e)}
        />
        <input
          ref={albumInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void handlePhotoFile(e)}
        />

        {/* 顶部悬浮栏 */}
        <TopBar
          mode={mode}
          onSwitchMode={handleSwitchMode}
          cameraActive={cameraActive}
          torchOn={torchOn}
          onToggleTorch={() => void handleToggleTorch()}
          onStopCamera={stopCamera}
          connectionState={connectionState}
          onPrinter={() => openFeed('manage')}
          onRetryConnect={connectWs}
          disabled={connectionState !== 'connected'}
        />

        {/* 中间取景与指引舞台 */}
        <Viewfinder
          mode={mode}
          cameraActive={cameraActive}
          startingCamera={startingCamera}
          paused={paused}
          overlayOpen={overlayOpen}
          singleUploading={singleUploading}
          liveHint={liveHint}
          cameraIssue={cameraIssue}
          connectionState={connectionState}
          frameRef={frameRef}
          onStartCamera={() => void startCamera()}
          onTogglePause={handleTogglePause}
          onTriggerPhoto={triggerPhotoPicker}
          onTriggerAlbum={triggerAlbumPicker}
          onOpenManual={openManual}
        />

        {/* 底部拇指操作区 */}
        <footer
          className={`relative z-20 shrink-0 space-y-2 px-3.5 pb-[max(14px,env(safe-area-inset-bottom))] pt-1 ${cameraActive && !isExpired ? 'live-controls' : ''}`}
        >
          {/* 轻量提示条 */}
          {notice && (
            <div className="a-card flex items-center justify-between gap-2 rounded-2xl bg-[#1b1416]/95 px-3.5 py-2 text-xs text-[#ffd3cf] ring-1 ring-[#ff6b61]/35 backdrop-blur-xl">
              <span className="leading-snug">{notice}</span>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => setNotice('')}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#ff9d96] active:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* 最近一次识别结果卡片 */}
          {latestEntry && !isExpired && (
            <ResultCard
              entry={latestEntry}
              undoing={undoing}
              repeating={repeating}
              disabled={connectionState !== 'connected'}
              onPlace={mode === 'add' ? (entry, tab) => openFeed(tab, entry) : undefined}
              onUndo={(entry) => void handleUndo(entry)}
              onEdit={handleOpenEdit}
              onRepeat={(entry) => void handleRepeat(entry)}
              onSwitchToAdd={() => handleSwitchMode('add')}
              onDismiss={() => setResultVisible(false)}
            />
          )}

          {/* 包装优先级切换 + 本次已入库计数 */}
          {!isExpired && (
            <div className={`flex items-center gap-2 ${mode === 'add' ? 'justify-between' : 'justify-end'}`}>
              {mode === 'add' && (
                <div
                  role="group"
                  aria-label="料盘或补充装优先"
                  className="inline-flex items-center rounded-lg bg-[#1b1d21] p-0.5"
                >
                  {(
                    [
                      ['auto', '自动'],
                      ['spool', '带料盘'],
                      ['refill', '补充装'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={formatPref === val}
                      onClick={() => setFormatPref(val)}
                      className={`h-9 rounded-md px-2.5 text-xs max-[360px]:px-1.5 font-semibold transition ${
                        formatPref === val ? 'bg-white/15 text-white' : 'text-faint'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  abortLiveFrame();
                  overlayOpenRef.current = true;
                  setHistoryOpen(true);
                }}
                className="inline-flex h-10 shrink-0 items-center gap-1 rounded-md bg-[#131417]/90 px-2 text-xs font-medium text-[#d4d7dd] active:bg-white/10 max-[360px]:px-1"
              >
                {mode === 'lookup' ? (
                  <span>扫描记录</span>
                ) : (
                  <>
                    <span>本次已入库</span>
                    <strong className="num text-xs font-bold text-[#4ade80]">{sessionAddedCount}</strong>
                    <span>卷</span>
                  </>
                )}
                <ChevronRight className="h-3.5 w-3.5 text-faint" />
              </button>
            </div>
          )}

          {/* 底部主控制键：待机态 3 键避免与主入口重复，实时取景态 4 键含暂停/继续 */}
          {!isExpired && (
            <div
              className={`grid gap-px overflow-hidden rounded-xl bg-[#1b1d21] ${cameraActive ? 'grid-cols-4' : 'grid-cols-3'}`}
            >
              <button
                type="button"
                disabled={singleUploading}
                onClick={triggerPhotoPicker}
                className="flex h-12 flex-col items-center justify-center gap-1 text-[#f2f3f5] transition-colors active:bg-white/10 disabled:opacity-50"
              >
                {singleUploading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#14c65a]" />
                ) : (
                  <Camera className="size-[18px] text-dim" />
                )}
                <span className="text-xs font-medium">拍照</span>
              </button>

              <button
                type="button"
                disabled={singleUploading}
                onClick={triggerAlbumPicker}
                className="flex h-12 flex-col items-center justify-center gap-1 text-[#f2f3f5] transition-colors active:bg-white/10 disabled:opacity-50"
              >
                <ImagePlus className="size-[18px] text-dim" />
                <span className="text-xs font-medium">相册</span>
              </button>

              <button
                type="button"
                onClick={openManual}
                disabled={singleUploading}
                className="flex h-12 flex-col items-center justify-center gap-1 text-[#f2f3f5] transition-colors active:bg-white/10"
              >
                <Keyboard className="size-[18px] text-dim" />
                <span className="text-xs font-medium">{mode === 'lookup' ? '手动查询' : '手动录入'}</span>
              </button>

              {cameraActive && (
                <button
                  type="button"
                  onClick={handleTogglePause}
                  className={`flex h-12 flex-col items-center justify-center gap-1 transition-colors active:bg-white/10 ${
                    paused ? 'bg-[#14c65a] text-[#04210f] ring-[#14c65a]' : 'text-[#f2f3f5]'
                  }`}
                >
                  {paused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4" />}
                  <span className="text-xs font-medium">{paused ? '继续' : '暂停'}</span>
                </button>
              )}
            </div>
          )}
        </footer>
      </div>

      {/* 第三方标签确认 / 记忆“改一下” 底部抽屉 */}
      {confirmSession && (
        <ConfirmSheet
          key={`${confirmSession.mode}-${confirmSession.scanId}-${confirmSession.sourceEntryId ?? ''}`}
          session={confirmSession}
          connected={connectionState === 'connected'}
          catalog={catalog}
          catalogLoading={catalogLoading}
          onSubmit={handleConfirmSubmit}
          onSkip={handleConfirmSkip}
        />
      )}

      {manualOpen && (
        <div hidden={!!confirmSession}>
          <ManualCodeSheet
            mode={mode}
            connected={connectionState === 'connected'}
            catalog={catalog}
            loading={catalogLoading}
            onReload={loadCatalog}
            format={formatPref === 'auto' ? serverDefaultFormat : formatPref}
            onFormatChange={setFormatPref}
            onQuickAdd={quickAdd}
            onUndo={(entry) => handleUndo(entry, true)}
            onClose={() => setManualOpen(false)}
            onPick={pickManual}
            onLookup={lookupManual}
          />
        </div>
      )}

      {feed && (
        <FeedSheet
          token={token}
          intent={feed}
          update={placementUpdate}
          onExpired={markAuthExpired}
          onClose={() => setFeed(undefined)}
          onSaved={(data, message) => {
            syncPlacements(data);
            setFeed(undefined);
            setPlacementNotice(message);
            triggerHaptic(30);
          }}
        />
      )}
      {placementNotice && !overlayOpen && (
        <div className="pointer-events-none fixed inset-x-0 top-[14%] z-40 flex justify-center">
          <span
            role="status"
            className="max-w-[90%] truncate rounded-full bg-lift px-4 py-2 text-sm text-[#4ade80] shadow-xl"
          >
            {placementNotice}
          </span>
        </div>
      )}
      {/* 本次扫描记录抽屉 */}
      <HistorySheet
        open={historyOpen}
        sessionAddedCount={sessionAddedCount}
        entries={entries}
        onPlace={
          mode === 'add' && connectionState === 'connected'
            ? (entry) => openFeed('machine', entry)
            : undefined
        }
        onClose={() => setHistoryOpen(false)}
      />
    </div>
  );
}
