import { printerProfiles } from '@shared/printers';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Info, AlertTriangle } from 'lucide-react';
import type {
  AppInfo,
  AddBrandInput,
  AddSpecInput,
  AppSettings,
  BackgroundSyncConfig,
  BackgroundSyncStatus,
  Brand,
  CompanionStatus,
  DatabaseSchema,
  DesktopEvent,
  FilamentSpec,
  LabelDraft,
  PrinterConfig,
  PrinterLiveStatus,
  QuickAddOptions,
  ScanMode,
  SpoolFormat,
  SpoolItem,
  SpoolMove,
} from '@shared/types';
import { userGuide } from '@shared/guidance';
import { AddBrandModal } from './components/AddBrandModal';
import { AddSpecModal, type OcrConfirmDraft } from './components/AddSpecModal';
import { AmsView } from './components/AmsView';
import { BindBarcodeModal } from './components/BindBarcodeModal';
import { CatalogView } from './components/CatalogView';
import { ColorWallView } from './components/ColorWallView';
import { CommandPalette } from './components/CommandPalette';
import { ModelPaletteView } from './components/ModelPaletteView';
import { PhoneLinkModal } from './components/PhoneLinkModal';
import { amsWarning, externalPrinter, feedGroups, isFeed, storageLocations } from '@shared/feeds';
import { MoveDialog, type MoveRequest } from './components/MoveDialog';
import { RecolorModal } from './components/RecolorModal';
import { SettingsView } from './components/SettingsView';
import { InventoryTable } from './components/InventoryTable';
import { PrintRecords } from './components/PrintRecords';
import { Sidebar, type NavTab } from './components/Sidebar';
import { SpecDetailDrawer } from './components/SpecDetailDrawer';
import { SpoolListView } from './components/SpoolListView';
import { Button } from './components/ui';
import { FORMAT_LABEL, formatColorLabel } from './labels';

interface ToastMessage {
  id: number;
  kind: 'success' | 'info' | 'warning';
  text: string;
  undo?: () => void;
}

export default function App() {
  const [snapshot, setDb] = useState<DatabaseSchema | null>(null);
  const { db, sampleCount, samplesHidden } = useMemo(() => {
    const physical = snapshot?.spools.filter((s) => !s.sample) ?? [];
    const sampleCount = (snapshot?.spools.length ?? 0) - physical.length;
    const samplesHidden = physical.length > 0 && sampleCount > 0;
    return {
      db: snapshot && samplesHidden ? { ...snapshot, spools: physical } : snapshot,
      sampleCount,
      samplesHidden,
    };
  }, [snapshot]);
  const [moveRequest, setMoveRequest] = useState<MoveRequest>();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryingLoad, setRetryingLoad] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [companionStatus, setCompanionStatus] = useState<CompanionStatus | null>(null);
  const [activeNo, setActiveNo] = useState(1);
  const [statuses, setStatuses] = useState<Record<number, PrinterLiveStatus>>({});
  const profiles = db ? printerProfiles(db.settings) : [];
  const printerStatus = statuses[activeNo] ?? {
    connectionState: 'disconnected',
    amsUnits: [],
    printerNo: activeNo,
  };
  const setPrinterStatus = useCallback((status: PrinterLiveStatus) => {
    setStatuses((prev) => ({ ...prev, [status.printerNo ?? 1]: status }));
  }, []);
  const [backgroundSyncStatus, setBackgroundSyncStatus] = useState<BackgroundSyncStatus | null>(null);
  const [listing, setListing] = useState(() => localStorage.getItem('bambuman.inventoryList') === '1');
  const showInventory = (mode: 'wall' | 'flow' | 'list') => {
    setSelectedSpecId(null);
    setSelectedSpoolId(null);
    if (mode !== 'list') localStorage.setItem('bambuman.wallMode', mode);
    localStorage.setItem('bambuman.inventoryList', mode === 'list' ? '1' : '0');
    setListing(mode === 'list');
  };
  const [recordPrinter, setRecordPrinter] = useState<number>();
  const [activeTab, setActiveTab] = useState<NavTab>('wall');
  const [selectedSpecId, setSelectedSpecId] = useState<string | null>(null);
  const [selectedSpoolId, setSelectedSpoolId] = useState<string | null>(null);
  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [phonePending, setPhonePending] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [showAddSpecModal, setShowAddSpecModal] = useState(false);
  const [editingSpec, setEditingSpec] = useState<FilamentSpec | null>(null);
  const [ocrScanId, setOcrScanId] = useState<string | undefined>(undefined);
  const [ocrDraft, setOcrDraft] = useState<LabelDraft | undefined>(undefined);
  const [ocrRawText, setOcrRawText] = useState<string | undefined>(undefined);
  const [recolor, setRecolor] = useState<SpoolItem | null>(null);
  const [addSpecInitialBarcode, setAddSpecInitialBarcode] = useState<string | undefined>(undefined);
  const [brandDialog, setBrandDialog] = useState<Brand | 'new' | null>(null);
  const [presetBrandId, setPresetBrandId] = useState<string>();
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [pendingUnboundBarcode, setPendingUnboundBarcode] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const earlier = toasts.slice(0, -1).filter((t) => t.kind !== 'warning');
  const receipts = showHistory
    ? toasts
    : toasts.filter((t, i) => t.kind === 'warning' || i === toasts.length - 1);
  useEffect(() => {
    if (toasts.length < 2) setShowHistory(false);
  }, [toasts.length]);

  const pushToast = useCallback((text: string, kind: ToastMessage['kind'] = 'success', undo?: () => void) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-2), { id, kind, text, undo }]);
    // 能撤销的提示多留一会儿
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), undo ? 7000 : 3200);
  }, []);

  const undoAction = useCallback(
    async (key?: string) => {
      if (!window.bambuApi || !key) return false;
      try {
        setDb(await window.bambuApi.undoSpoolChange(key));
        return true;
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
        return false;
      }
    },
    [pushToast],
  );

  const refreshCompanion = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const status = await window.bambuApi.getCompanionStatus();
      setCompanionStatus(status);
    } catch (err) {
      pushToast(userGuide(err, 'companion'), 'warning');
    }
  }, [pushToast]);

  const loadInitialData = useCallback(async () => {
    if (!window.bambuApi) return;
    setLoadError(null);
    setRetryingLoad(true);
    try {
      const state = await window.bambuApi.getState();
      setDb(state);
    } catch (err) {
      setLoadError(userGuide(err, 'startup'));
      return;
    } finally {
      setRetryingLoad(false);
    }

    void window.bambuApi
      .getPrinterStatuses()
      .then((list) => list.forEach(setPrinterStatus))
      .catch((err) => pushToast(userGuide(err, 'printer'), 'warning'));
    void window.bambuApi
      .getBackgroundSyncStatus()
      .then(setBackgroundSyncStatus)
      .catch((err) => pushToast(userGuide(err, 'printer'), 'warning'));
    void refreshCompanion();
    void window.bambuApi
      .getAppInfo()
      .then((info) => {
        // 严格模式下会取两次，提示只在第一次返回
        setAppInfo(info);
        if (info.notice) window.alert(info.notice);
      })
      .catch((err) => pushToast(userGuide(err, 'startup'), 'warning'));
  }, [pushToast, refreshCompanion, setPrinterStatus]);

  // Load initial state and subscribe to live LAN events
  useEffect(() => {
    if (!window.bambuApi) return;

    void loadInitialData();

    const unsub = window.bambuApi.onEvent((event: DesktopEvent) => {
      if (event.type === 'clients_changed') {
        setCompanionStatus((prev) => (prev ? { ...prev, connectedClients: event.count } : prev));
        if (event.count > 0) {
          pushToast(`手机已连接（当前 ${event.count} 台）`, 'info');
        }
      } else if (event.type === 'scan_added') {
        setDb(event.state);
        pushToast(`扫码入库 +1：${event.spec.series} · ${formatColorLabel(event.spec)}`, 'success');
      } else if (event.type === 'scan_lookup') {
        setDb(event.state);
        setSelectedSpecId(event.spec.id);
        pushToast(`手机查库存：${event.spec.series} · ${formatColorLabel(event.spec)}`, 'info');
      } else if (event.type === 'scan_unbound') {
        setDb(event.state);
        setPendingUnboundBarcode(event.code);
        pushToast(`收到新条码 ${event.code}，请绑定对应色卡`, 'warning');
      } else if (event.type === 'ocr_added') {
        setDb(event.state);
        const codeTag = event.spec.colorCode ? ` [${event.spec.colorCode}]` : '';
        const count = event.count ?? 1;
        pushToast(
          `拍标签入库 +${count}（${event.format === 'refill' ? '补充装' : '带料盘'}）：${event.spec.series} · ${formatColorLabel(event.spec)}${codeTag}`,
          'success',
        );
      } else if (event.type === 'ocr_lookup') {
        setDb(event.state);
        setSelectedSpecId(event.spec.id);
        pushToast(`标签查库存：${event.spec.series} · ${formatColorLabel(event.spec)}`, 'info');
      } else if (event.type === 'ocr_third_party') {
        setDb(event.state);
        setEditingSpec(null);
        setAddSpecInitialBarcode(undefined);
        setPresetBrandId(undefined);
        setOcrScanId(event.scanId);
        setOcrDraft(event.draft);
        setOcrRawText(event.rawText);
        setShowAddSpecModal(true);
        pushToast('识别到第三方标签，请核对颜色后保存入库', 'info');
      } else if (event.type === 'printer_status') {
        setPrinterStatus(event.status);
      } else if (event.type === 'ams_synced') {
        setDb(event.state);
        const { updatedCount, createdCount, unloadedCount } = event.summary;
        const parts: string[] = [];
        if (updatedCount > 0) parts.push(`更新 ${updatedCount} 卷`);
        if (createdCount > 0) parts.push(`新增 ${createdCount} 卷`);
        if (unloadedCount > 0) parts.push(`下机保留余量 ${unloadedCount} 卷`);
        if (parts.length > 0) {
          pushToast(`${event.printerNo ?? 1}号机 AMS 已同步，${parts.join('，')}`, 'success');
        }
      } else if (event.type === 'print_deducted') {
        setDb(event.state);
        const detail = event.record.items.map((it) => `${it.slotLabel} -${Math.round(it.usedG)}g`).join('，');
        pushToast(`${event.record.printerNo ?? 1}号机已扣料，${detail}`, 'success');
      } else if (event.type === 'mode_changed') {
        setDb(event.state);
        setCompanionStatus((prev) => (prev ? { ...prev, scanMode: event.mode } : prev));
      } else if (event.type === 'state_changed') {
        setDb(event.state);
      } else if (event.type === 'open_settings') {
        setActiveTab('settings');
      }
    });

    return () => unsub();
  }, [loadInitialData, pushToast, setPrinterStatus]);

  // Global ⌘K / Ctrl+K shortcut for instant color code entry
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!document.querySelector('[role="dialog"]') || showCommandPalette)
          setShowCommandPalette(!showCommandPalette);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showCommandPalette]);

  const handleQuickAdd = useCallback(
    async (specId: string, format: SpoolFormat = 'spool', count = 1, location?: string) => {
      if (!window.bambuApi || !db) return;
      try {
        const spec = db.specs.find((s) => s.id === specId);
        const res = await window.bambuApi.quickAddBySpecId(specId, {
          format,
          location: location ?? db.settings.defaultScanLocation,
          count,
        });
        setDb(res.state);
        if (!spec) return;
        pushToast(`${spec.colorName}入库 ${count} 卷，${FORMAT_LABEL[format]}`, 'success', () => {
          void undoAction(res.state.undoId);
        });
        return res.spools.map((sp) => sp.id);
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
      }
    },
    [db, pushToast, undoAction],
  );

  const handleUpdateSpool = useCallback(
    async (id: string, patch: Partial<SpoolItem>): Promise<boolean> => {
      if (!window.bambuApi) return false;
      try {
        const current = db?.spools.find((s) => s.id === id);
        if (!current) throw new Error('所选耗材已变更，请刷新后再试');
        const next = await window.bambuApi.updateSpool(id, patch, current.updatedAt);
        setDb(next);
        return true;
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
        return false;
      }
    },
    [db, pushToast],
  );

  const handleRecolor = useCallback(
    async (ids: string[], spec: FilamentSpec) => {
      if (!window.bambuApi || !db) return;
      try {
        const before = db.spools.filter((s) => ids.includes(s.id));
        const prevSpecId = selectedSpecId;
        const next = await window.bambuApi.reassignSpoolsSpec(
          ids,
          spec.id,
          before.map(({ id, updatedAt }) => ({ id, updatedAt })),
        );
        setDb(next);
        setRecolor(null);
        if (prevSpecId !== null) {
          setSelectedSpecId(spec.id);
          setSelectedSpoolId(ids[0]);
        }
        pushToast(`${ids.length > 1 ? `${ids.length} 卷` : ''}已换成${spec.colorName}`, 'success', () => {
          void undoAction(next.undoId).then((ok) => {
            if (ok && prevSpecId !== null) setSelectedSpecId(prevSpecId);
          });
        });
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
      }
    },
    [db, pushToast, undoAction, selectedSpecId],
  );

  const handleDeleteSpool = useCallback(
    async (id: string) => {
      if (!window.bambuApi || !db) return;
      try {
        const gone = db.spools.find((s) => s.id === id);
        if (!gone) return;
        const next = await window.bambuApi.deleteSpool(id, gone.updatedAt);
        setDb(next);
        pushToast('已删除一卷', 'info', () => void undoAction(next.undoId));
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
      }
    },
    [db, pushToast, undoAction],
  );

  const handleBindBarcode = useCallback(
    async (barcode: string, specId: string, alsoAddSpool?: QuickAddOptions) => {
      if (!window.bambuApi) return;
      try {
        const res = await window.bambuApi.bindBarcode(barcode, specId, alsoAddSpool);
        setDb(res.state);
        setPendingUnboundBarcode(null);
        pushToast(
          alsoAddSpool
            ? `已绑定条码并入库 1 卷：${formatColorLabel(res.spec)}`
            : `已绑定条码到 ${formatColorLabel(res.spec)}`,
          'success',
        );
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
      }
    },
    [pushToast],
  );

  const handleUnbindBarcode = useCallback(
    async (barcode: string, specId: string) => {
      if (!window.bambuApi) return;
      try {
        const next = await window.bambuApi.unbindBarcode(barcode, specId);
        setDb(next);
        pushToast(`已解绑条码 ${barcode}`, 'info');
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
      }
    },
    [pushToast],
  );

  const renameLocation = async (from: string, to: string) => {
    const next = await window.bambuApi!.renameLocation(from, to);
    setDb(next);
    const count = next.spools.filter((s) => s.location === to).length;
    pushToast(count ? `已更新 ${count} 卷耗材的存放位置` : `已改名为「${to}」`);
  };

  const saveBrand = async (input: AddBrandInput) => {
    if (!window.bambuApi || !brandDialog) throw new Error('请重新打开应用后再试');
    const adding = brandDialog === 'new';
    const result = adding
      ? await window.bambuApi.addBrand(input)
      : await window.bambuApi.updateBrand(brandDialog.id, {
          ...input,
          defaultSpoolTareG:
            db?.brands.find((b) => b.id === brandDialog.id)?.defaultSpoolTareG ?? input.defaultSpoolTareG,
        });
    setDb(result.state);
    setBrandDialog(null);
    pushToast(`已${adding ? '添加' : '更新'}品牌「${result.brand.shortName}」`);
  };

  const deleteBrand = async (id: string) => {
    if (!window.bambuApi) throw new Error('请重新打开应用后再试');
    const res = await window.bambuApi.deleteBrand(id);
    setDb(res.state);
    if (!res.ok) throw new Error(res.error || '无法删除品牌');
    setBrandDialog(null);
    pushToast('已删除品牌', 'info');
  };

  const handleConfirmOcr = useCallback(
    async (draft: OcrConfirmDraft) => {
      if (!window.bambuApi || !ocrScanId) return;
      const keepSpecId =
        ocrDraft?.specId &&
        !draft.brandName &&
        draft.brandId === ocrDraft.brandId &&
        draft.material === ocrDraft.material &&
        draft.series.trim().toLowerCase() === ocrDraft.series.trim().toLowerCase() &&
        draft.colorName.trim().toLowerCase() === ocrDraft.colorName.trim().toLowerCase()
          ? ocrDraft.specId
          : undefined;
      const confirmed = await window.bambuApi.confirmLabel({
        scanId: ocrScanId,
        specId: keepSpecId,
        colorCode: draft.colorCode,
        diameterMm: draft.diameterMm,
        brandId: draft.brandId,
        brandName: draft.brandName,
        material: draft.material,
        series: draft.series,
        colorName: draft.colorName,
        colorNameEn: draft.colorNameEn,
        colorHex: draft.colorHex,
        secondaryHex: draft.secondaryHex,
        finish: draft.finish,
        netWeightG: draft.netWeightG,
        spoolTareG: draft.spoolTareG,
        tempNozzle: draft.tempNozzle,
        tempBed: draft.tempBed,
        amsCompatible: draft.amsCompatible,
        extra: draft.extra,
        format: draft.format,
        count: 1,
      });
      let nextState = confirmed.state;
      let barcodeWarn: string | null = null;
      if (draft.barcodes.length > 0 && confirmed.spec) {
        try {
          const bindRes = await window.bambuApi.bindBarcode(draft.barcodes[0], confirmed.spec.id);
          nextState = bindRes.state;
          if (pendingUnboundBarcode === draft.barcodes[0]) {
            setPendingUnboundBarcode(null);
          }
        } catch (err) {
          barcodeWarn = userGuide(err, 'database');
        }
      }
      setDb(nextState);
      setShowAddSpecModal(false);
      setOcrScanId(undefined);
      setOcrDraft(undefined);
      setOcrRawText(undefined);
      setAddSpecInitialBarcode(undefined);
      setPresetBrandId(undefined);
      if (confirmed.spec) {
        pushToast(`已确认入库并记住标签：${formatColorLabel(confirmed.spec)}`, 'success');
      }
      if (barcodeWarn) {
        pushToast(barcodeWarn, 'warning');
      }
    },
    [ocrDraft, ocrScanId, pendingUnboundBarcode, pushToast],
  );

  const handleAddSpec = useCallback(
    async (input: AddSpecInput, alsoAddSpool: boolean) => {
      if (!window.bambuApi) return;
      const res = await window.bambuApi.addSpec(input, alsoAddSpool);
      if (pendingUnboundBarcode && input.barcodes?.includes(pendingUnboundBarcode))
        setPendingUnboundBarcode(null);
      setDb(res.state);
      setShowAddSpecModal(false);
      setOcrScanId(undefined);
      setOcrDraft(undefined);
      setOcrRawText(undefined);
      setAddSpecInitialBarcode(undefined);
      setPresetBrandId(undefined);
      pushToast(
        (alsoAddSpool ? '已创建规格并入库 1 卷 · ' : '已创建规格 · ') + formatColorLabel(res.spec),
        'success',
        res.state.undoId ? () => void undoAction(res.state.undoId) : undefined,
      );
    },
    [pendingUnboundBarcode, pushToast, undoAction],
  );

  const handleUpdateSpec = useCallback(
    async (specId: string, patch: Partial<FilamentSpec>) => {
      if (!window.bambuApi) return;
      const next = await window.bambuApi.updateSpec(specId, patch);
      setDb(next);
      setEditingSpec(null);
      setShowAddSpecModal(false);
      pushToast(`已更新自定义规格：${patch.colorName ?? ''}`, 'success');
    },
    [pushToast],
  );

  const handleDeleteSpec = useCallback(
    async (id: string) => {
      if (!window.bambuApi) return;
      try {
        const res = await window.bambuApi.deleteSpec(id);
        setDb(res.state);
        if (res.ok) pushToast('已删除自定义规格', 'info');
        else pushToast(res.error ? userGuide(res.error, 'database') : '无法删除规格', 'warning');
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
      }
    },
    [pushToast],
  );

  const handleUpdateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      if (!window.bambuApi) return;
      try {
        const next = await window.bambuApi.updateSettings(patch);
        setDb(next);
        return true;
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
        return false;
      }
    },
    [pushToast],
  );

  const handleClearLabelMemory = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const next = await window.bambuApi.clearLabelMemory();
      setDb(next);
      pushToast('已清空标签识别记忆', 'info');
    } catch (err) {
      pushToast(userGuide(err, 'database'), 'warning');
    }
  }, [pushToast]);

  const handleSeedSample = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const next = await window.bambuApi.seedSampleData();
      setDb(next);
      pushToast('已载入示例耗材', 'success');
    } catch (err) {
      pushToast(userGuide(err, 'database'), 'warning');
    }
  }, [pushToast]);

  const handleClearSample = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const next = await window.bambuApi.clearSampleData();
      setSelectedSpecId(null);
      setSelectedSpoolId(null);
      setMoveRequest(undefined);
      setDb(next);
      pushToast('示例已清掉', 'success', next.undoId ? () => void undoAction(next.undoId) : undefined);
    } catch (err) {
      pushToast(userGuide(err, 'database'), 'warning');
    }
  }, [pushToast, undoAction]);

  const connectPhone = async (ip?: string) => {
    if (phonePending) return;
    setPhonePending(true);
    setPhoneError(null);
    const api = window.bambuApi;
    try {
      if (!api) throw new Error('手机连接暂不可用，请重新打开应用');
      const next = await (ip ? api.switchCompanionIp(ip) : api.startCompanion());
      setCompanionStatus(next);
    } catch (err) {
      // 切换网卡可能已经终止旧会话。刷新失败也不能继续展示旧二维码。
      setCompanionStatus((await api?.getCompanionStatus().catch(() => null)) ?? null);
      setPhoneError(userGuide(err, 'companion'));
    } finally {
      setPhonePending(false);
    }
  };

  const handleChangeMode = useCallback(
    async (mode: ScanMode) => {
      if (!window.bambuApi) return;
      try {
        const next = await window.bambuApi.setCompanionMode(mode);
        setCompanionStatus(next);
      } catch (err) {
        pushToast(userGuide(err, 'companion'), 'warning');
      }
    },
    [pushToast],
  );

  const handleRecognizeDesktopPhoto = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const res = await window.bambuApi.recognizeLabelFile();
      if (res.cancelled) return;
      if (!res.ok) {
        pushToast(userGuide(res.error, 'ocr'), 'warning');
        return;
      }
      const status = res.result?.status;
      if (status === 'no_text' || status === 'not_found' || status === 'no_match') {
        const fallback =
          status === 'no_text'
            ? '照片里没看清标签文字，请换一张更清晰、无反光的标签照片再试'
            : '没找到这款耗材，请换一张清晰的标签照片，或在耗材库里手动添加';
        pushToast(res.result?.message ? userGuide(res.result.message, 'ocr') : fallback, 'warning');
      }
    } catch (err) {
      pushToast(userGuide(err, 'ocr'), 'warning');
    }
  }, [pushToast]);

  const handleAutoCreateBrand = useCallback(
    async (name: string) => {
      if (!window.bambuApi) return null;
      const shortName = name.split(/\s+/)[0] || name;
      const res = await window.bambuApi.addBrand({
        name,
        shortName,
        defaultSpoolTareG: 200,
      });
      setDb(res.state);
      pushToast(`已自动创建品牌：${res.brand.name}`, 'success');
      return res.brand;
    },
    [pushToast],
  );

  const handleConnectPrinter = useCallback(
    async (config: PrinterConfig) => {
      if (!window.bambuApi) return '打印机连接暂不可用，请重启应用后重试';
      try {
        const res = await window.bambuApi.connectPrinter(config);
        // 配对失败的候选设备还没有写入设备列表，原因只属于这次提交。
        if (res.connectionState !== 'connected') {
          return userGuide(res.error || '未能连接，请核对打印机地址、序列号和访问码', 'printer');
        }
        setPrinterStatus(res);
        setActiveNo(res.printerNo ?? 1);
        pushToast('已连接拓竹打印机，正在读取 AMS 槽位', 'success');
      } catch (err) {
        return userGuide(err, 'printer');
      }
      try {
        setDb(await window.bambuApi.getState());
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
      }
      return null;
    },
    [pushToast, setPrinterStatus],
  );

  const handleDisconnectPrinter = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const res = await window.bambuApi.disconnectPrinter(activeNo);
      setPrinterStatus(res);
      pushToast('已断开打印机连接', 'info');
    } catch (err) {
      pushToast(userGuide(err, 'printer'), 'warning');
    }
  }, [activeNo, setPrinterStatus, pushToast]);

  const handleRefreshPrinter = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const res = await window.bambuApi.requestPrinterPushAll(activeNo);
      if (!res.ok) pushToast(userGuide(res.error, 'printer'), 'warning');
      else pushToast('已请求刷新 AMS 状态', 'info');
    } catch (err) {
      pushToast(userGuide(err, 'printer'), 'warning');
    }
  }, [pushToast, activeNo]);

  const handleSyncAms = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const res = await window.bambuApi.syncAmsToInventory(activeNo);
      if (!res.ok) {
        pushToast(userGuide(res.error, 'printer'), 'warning');
        return;
      }
      if (res.state) setDb(res.state);
      if (res.summary) {
        const { updatedCount, createdCount, unloadedCount, skippedCount } = res.summary;
        const totalChanges = updatedCount + createdCount + unloadedCount;
        if (totalChanges === 0) {
          pushToast(
            skippedCount > 0 ? `已是最新（${skippedCount} 个槽位未匹配官方色号）` : '库存已是最新',
            'info',
          );
        }
      }
    } catch (err) {
      pushToast(userGuide(err, 'printer'), 'warning');
    }
  }, [pushToast, activeNo]);

  const commitMove = useCallback(
    async (move: SpoolMove) => {
      if (!window.bambuApi || !db) return;
      try {
        const next = await window.bambuApi.moveSpool(move);
        setDb(next);
        setMoveRequest(undefined);
        pushToast(
          (isFeed(move.location) ? '已关联 ' : '已移到') + move.location,
          'success',
          () => void undoAction(next.undoId),
        );
      } catch (err) {
        setMoveRequest(undefined);
        pushToast(userGuide(err, 'database'), 'warning');
      }
    },
    [db, pushToast, undoAction],
  );

  const handleMoveSpool = useCallback(
    (spool: SpoolItem, location?: string) => {
      if (!db) return;
      const previous =
        location && isFeed(location)
          ? db.spools.find((s) => s.id !== spool.id && s.status === 'in_ams' && s.location === location)
          : undefined;
      const warn = location && isFeed(location) && amsWarning(db.specs.find((p) => p.id === spool.specId));
      if (!location || previous || externalPrinter(location) || warn)
        setMoveRequest({ spool, location, previous });
      else void commitMove({ spoolId: spool.id, updatedAt: spool.updatedAt, location });
    },
    [db, commitMove],
  );

  const handleMarkEmpty = useCallback(
    async (spool: SpoolItem) => {
      if (!window.bambuApi) return;
      try {
        const next = await window.bambuApi.updateSpool(spool.id, { status: 'empty' }, spool.updatedAt);
        setDb(next);
        pushToast('已标记为用完', 'info', () => void undoAction(next.undoId));
      } catch (err) {
        pushToast(userGuide(err, 'database'), 'warning');
      }
    },
    [pushToast, undoAction],
  );

  const openSpec = useCallback((specId: string, spoolId: string | null = null) => {
    setSelectedSpecId(specId);
    setSelectedSpoolId(spoolId);
  }, []);
  const openSpecOnly = useCallback((specId: string) => openSpec(specId), [openSpec]);

  const handleUpdateBackgroundSync = useCallback(
    async (patch: Partial<BackgroundSyncConfig>) => {
      if (!window.bambuApi) return;
      try {
        const status = await window.bambuApi.updateBackgroundSync(patch);
        setBackgroundSyncStatus(status);
        const nextDb = await window.bambuApi.getState();
        setDb(nextDb);
        if (patch.enabled === false) {
          pushToast('已关闭后台同步', 'info');
        } else if (patch.launchAtLogin === true) {
          pushToast('已开启开机自启', 'success');
        } else if (patch.launchAtLogin === false) {
          pushToast('已关闭开机自启', 'info');
        } else if (patch.enabled === true) {
          pushToast('已开启后台同步', 'success');
        }
      } catch (err) {
        pushToast(userGuide(err, 'printer'), 'warning');
      }
    },
    [pushToast],
  );

  const handleExportJson = useCallback(async () => {
    if (!window.bambuApi) return;
    try {
      const res = await window.bambuApi.exportJson();
      if (res.cancelled) return;
      if (res.ok) pushToast('备份已导出', 'success');
      else pushToast(userGuide(res.error, 'export'), 'warning');
    } catch (err) {
      pushToast(userGuide(err, 'export'), 'warning');
    }
  }, [pushToast]);

  const handleImportJson = useCallback(
    async (mode: 'replace' | 'merge_catalog') => {
      if (!window.bambuApi) return;
      try {
        const res = await window.bambuApi.importJson(mode);
        if (res.cancelled) return;
        if (res.ok && res.state) {
          setDb(res.state);
          if (mode === 'replace') {
            setSelectedSpecId(null);
            setSelectedSpoolId(null);
            setActiveNo(printerProfiles(res.state.settings)[0]?.printerNo ?? 1);
            setMoveRequest(undefined);
            setShowPhoneModal(false);
            setToasts([]);
            void refreshCompanion();
            pushToast('已恢复备份数据', 'success');
          } else {
            pushToast(
              `已合并外部色卡包：新增 ${res.addedBrands ?? 0} 品牌，${res.addedSpecs ?? 0} 规格`,
              'success',
            );
          }
        } else {
          pushToast(userGuide(res.error, 'import'), 'warning');
        }
      } catch (err) {
        pushToast(userGuide(err, 'import'), 'warning');
      }
    },
    [pushToast, refreshCompanion],
  );

  const owned = useMemo(() => {
    const m = new Map<string, number>();
    for (const sp of db?.spools ?? [])
      if (sp.status !== 'empty') m.set(sp.specId, (m.get(sp.specId) ?? 0) + 1);
    return m;
  }, [db?.spools]);

  if (!window.bambuApi) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 text-center">
        <h1 className="text-lg font-semibold">请从桌面应用里打开</h1>
        <p className="text-sm text-dim">
          浏览器里读不到本地数据。在项目目录运行 <code className="font-mono text-fg">npm start</code>。
        </p>
      </div>
    );
  }

  if (!db) {
    if (loadError) {
      return (
        <div className="flex h-screen flex-col items-center justify-center gap-3 px-6 text-center">
          <div className="app-drag fixed inset-x-0 top-0 h-10" />
          <AlertTriangle className="h-7 w-7 text-warn" />
          <h1 className="text-lg font-semibold">暂时打不开耗材数据</h1>
          <p className="max-w-md text-sm leading-relaxed text-dim">{loadError}</p>
          <Button
            kind="primary"
            disabled={retryingLoad}
            onClick={() => void loadInitialData()}
            className="mt-1"
          >
            {retryingLoad ? '正在重试…' : '重新加载'}
          </Button>
        </div>
      );
    }
    return <div className="app-drag h-screen" />;
  }

  const groups = feedGroups(db.settings, db.spools, Object.values(statuses));
  const shelves = storageLocations(db.settings.locations);
  const selectedSpec = selectedSpecId ? (db.specs.find((s) => s.id === selectedSpecId) ?? null) : null;
  const selectedSpecBrand = selectedSpec ? db.brands.find((b) => b.id === selectedSpec.brandId) : undefined;
  const selectedSpecSpools = selectedSpec ? db.spools.filter((sp) => sp.specId === selectedSpec.id) : [];

  const openPhoneModal = () => {
    setShowPhoneModal(true);
    void connectPhone();
  };

  const notifications = (
    <div
      className={
        activeTab === 'catalog'
          ? 'toasts pointer-events-none shrink-0 flex flex-col items-start gap-1 px-5 py-3 empty:p-0'
          : 'toasts pointer-events-none fixed bottom-5 left-[104px] z-[60] flex flex-col items-start gap-1'
      }
      aria-live="polite"
    >
      {receipts.map((t) => (
        <div
          key={t.id}
          className="a-fade flex max-w-lg items-center gap-2.5 rounded-lg border border-line-2 bg-lift px-3 py-2 text-[13px] shadow-md"
        >
          {t.kind === 'success' && <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" />}
          {t.kind === 'warning' && <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />}
          {t.kind === 'info' && <Info className="h-4 w-4 shrink-0 text-[#5bb8ff]" />}
          <span className="break-words">{t.text}</span>
          {earlier.length > 0 && t === toasts[toasts.length - 1] && (
            <button
              type="button"
              aria-expanded={showHistory}
              onClick={() => setShowHistory((v) => !v)}
              className="pointer-events-auto shrink-0 rounded px-1.5 py-1 text-xs text-dim hover:bg-white/10"
            >
              {showHistory ? '收起' : `另 ${earlier.length} 条`}
            </button>
          )}
          {t.undo && (
            <button
              type="button"
              onClick={() => {
                t.undo?.();
                setToasts((prev) => prev.filter((x) => x.id !== t.id));
              }}
              className="pointer-events-auto -my-1 -mr-1 shrink-0 rounded-md px-2.5 py-1 font-medium text-accent hover:bg-white/8"
            >
              撤销
            </button>
          )}
        </div>
      ))}
    </div>
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setRecordPrinter(undefined);
          setActiveTab(tab);
          setSelectedSpecId(null);
        }}
        pendingCount={db.reviews?.filter((r) => !r.resolvedAt).length ?? 0}
        connectedPhones={companionStatus?.connectedClients ?? 0}
        printerConnected={Object.values(statuses).some((s) => s.connectionState === 'connected')}
        printing={Object.values(statuses).some(
          (s) => s.connectionState === 'connected' && s.gcodeState === 'RUNNING',
        )}
        onOpenPhoneModal={openPhoneModal}
        onOpenCommandPalette={() => setShowCommandPalette(true)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {sampleCount > 0 && (
          <div className="app-drag flex min-h-9 shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#19231e] px-6 text-xs text-[#c7d9cc]">
            <span>
              {samplesHidden
                ? '只显示实际库存，已隐藏 ' + sampleCount + ' 卷示例。清掉示例不影响实物记录。'
                : '正在体验 ' + sampleCount + ' 卷示例。示例不参与手机盘点和设备扣料，录入实物后自动隐藏。'}
            </span>
            <button
              className="min-h-9 shrink-0 font-medium text-[#69e69b] hover:underline"
              type="button"
              onClick={() => void handleClearSample()}
            >
              清掉示例
            </button>
          </div>
        )}
        <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          {activeTab === 'wall' && listing && db.spools.length > 0 && (
            <InventoryTable
              db={db}
              onGoToCatalog={() => setActiveTab('catalog')}
              onVisual={showInventory}
              onOpen={openSpec}
              onToast={pushToast}
              onMove={async (refs, location) => {
                const next = await window.bambuApi!.moveToStorage(refs, location);
                setDb(next);
                pushToast(
                  next.undoId ? '已移到' + location : '所选料卷已在此位置',
                  'success',
                  next.undoId ? () => void undoAction(next.undoId) : undefined,
                );
              }}
            />
          )}
          {activeTab === 'wall' && (!listing || !db.spools.length) && (
            <ColorWallView
              onList={() => showInventory('list')}
              onRestore={() => void handleImportJson('replace')}
              brands={db.brands}
              specs={db.specs}
              spools={db.spools}
              lowStockThresholdG={db.settings.lowStockThresholdG}
              selectedSpecId={selectedSpec?.id ?? null}
              onSelectSpec={openSpecOnly}
              onQuickAdd={(specId) => void handleQuickAdd(specId, 'spool')}
              onOpenPhoneModal={openPhoneModal}
              onGoToCatalog={() => setActiveTab('catalog')}
              onSeedSample={() => void handleSeedSample()}
              onConnectPrinter={() => setActiveTab('ams')}
            />
          )}

          {activeTab === 'palette' && (
            <ModelPaletteView
              brands={db.brands}
              specs={db.specs}
              spools={db.spools}
              onSelectSpec={openSpecOnly}
              onToast={pushToast}
            />
          )}

          {activeTab === 'spools' && (
            <SpoolListView
              brands={db.brands}
              specs={db.specs}
              spools={db.spools}
              locations={db.settings.locations}
              groups={groups}
              defaultLocation={db.settings.defaultScanLocation}
              onUpdateSettings={handleUpdateSettings}
              onRenameLocation={renameLocation}
              onSelectSpool={openSpec}
              onMoveSpool={(spool, location) => void handleMoveSpool(spool, location)}
              onMarkEmpty={(spool) => void handleMarkEmpty(spool)}
            />
          )}

          {activeTab === 'catalog' && (
            <CatalogView
              notifications={notifications}
              brands={db.brands}
              specs={db.specs}
              spools={db.spools}
              locations={db.settings.locations}
              defaultLocation={db.settings.defaultScanLocation}
              onAdd={(specId, format, count, location) =>
                void handleQuickAdd(specId, format, count, location)
              }
              onSelectSpec={openSpecOnly}
              onEditSpec={(spec) => {
                setEditingSpec(spec);
                setOcrScanId(undefined);
                setOcrDraft(undefined);
                setOcrRawText(undefined);
                setAddSpecInitialBarcode(undefined);
                setPresetBrandId(undefined);
                setShowAddSpecModal(true);
              }}
              onOpenAddSpec={() => {
                setEditingSpec(null);
                setOcrScanId(undefined);
                setOcrDraft(undefined);
                setOcrRawText(undefined);
                setAddSpecInitialBarcode(undefined);
                setPresetBrandId(undefined);
                setShowAddSpecModal(true);
              }}
              removedBuiltinBrands={db.removedBuiltinBrands}
              onDeleteBrand={deleteBrand}
              onRestoreBrand={async (id) => {
                setDb(await window.bambuApi!.restoreBuiltinBrand(id));
                pushToast('已恢复品牌');
              }}
              onUpdateTare={async (brand, grams) => {
                const result = await window.bambuApi!.updateBrand(brand.id, {
                  ...brand,
                  defaultSpoolTareG: grams,
                });
                setDb(result.state);
              }}
              onManageBrand={(brand) => setBrandDialog(brand ?? 'new')}
              onAddColor={(brandId) => {
                setEditingSpec(null);
                setOcrScanId(undefined);
                setOcrDraft(undefined);
                setOcrRawText(undefined);
                setAddSpecInitialBarcode(undefined);
                setPresetBrandId(brandId);
                setShowAddSpecModal(true);
              }}
              onDeleteSpec={handleDeleteSpec}
            />
          )}

          {activeTab === 'records' && (
            <PrintRecords
              db={db}
              printerNo={recordPrinter}
              onPrinter={(no) => {
                setActiveNo(no);
                setActiveTab('ams');
              }}
              onSelectSpool={openSpec}
              onResolve={async (id, weights) => {
                const next = await window.bambuApi!.resolveReview(id, weights);
                setDb(next);
                pushToast(weights.length ? '已保存称重并完成核对' : '已完成核对，余量未改动');
              }}
            />
          )}
          {activeTab === 'ams' && (
            <AmsView
              key={activeNo}
              localNetworkApp={appInfo?.localNetworkApp}
              profiles={profiles}
              statuses={statuses}
              onSelectPrinter={setActiveNo}
              savedConfig={profiles.find((p) => p.printerNo === activeNo)}
              status={printerStatus}
              backgroundSyncStatus={backgroundSyncStatus}
              pendingCount={db.reviews?.filter((r) => r.printerNo === activeNo && !r.resolvedAt).length ?? 0}
              onRecords={() => {
                setRecordPrinter(activeNo);
                setActiveTab('records');
              }}
              printDeductions={(db.printDeductions ?? []).filter(
                (record) => (record.printerNo ?? 1) === activeNo,
              )}
              brands={db.brands}
              specs={db.specs}
              spools={db.spools}
              onConnect={handleConnectPrinter}
              onDisconnect={handleDisconnectPrinter}
              onRefresh={handleRefreshPrinter}
              onSyncToInventory={handleSyncAms}
              onMove={handleMoveSpool}
              onUpdateBackgroundSync={handleUpdateBackgroundSync}
              onSelectSpec={openSpec}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              settings={db.settings}
              brands={db.brands}
              specs={db.specs}
              spools={db.spools}
              labelMemoryCount={db.labelMemory?.length ?? 0}
              onUpdateSettings={handleUpdateSettings}
              onClearLabelMemory={() => void handleClearLabelMemory()}
              appInfo={appInfo}
              onExportJson={handleExportJson}
              onImportJson={handleImportJson}
              onUnbindBarcode={handleUnbindBarcode}
            />
          )}

          {/* 色卡墙里并排停靠，其余页面浮在上层 */}
          {selectedSpec && (
            <SpecDetailDrawer
              spec={selectedSpec}
              brand={selectedSpecBrand}
              spools={selectedSpecSpools}
              allSpools={db.spools}
              specs={db.specs}
              initialSpoolId={selectedSpoolId}
              docked={activeTab === 'wall' && !listing}
              locations={[...groups.flatMap((g) => g.slots), ...shelves]}
              defaultLocation={db.settings.defaultScanLocation}
              onClose={() => setSelectedSpecId(null)}
              onAdd={(specId, format, count, location) =>
                void handleQuickAdd(specId, format, count, location)
              }
              onUpdateSpool={handleUpdateSpool}
              onMoveSpool={(spool, location) => void handleMoveSpool(spool, location)}
              onRecolor={setRecolor}
              onEditSpec={(spec) => {
                setEditingSpec(spec);
                setOcrScanId(undefined);
                setOcrDraft(undefined);
                setOcrRawText(undefined);
                setAddSpecInitialBarcode(undefined);
                setPresetBrandId(undefined);
                setShowAddSpecModal(true);
              }}
              onDeleteSpool={handleDeleteSpool}
              onBindBarcode={(code, specId) => handleBindBarcode(code, specId)}
              onUnbindBarcode={handleUnbindBarcode}
            />
          )}
        </main>
      </div>

      {/* Phone Companion Modal */}
      {showPhoneModal && (
        <PhoneLinkModal
          status={companionStatus}
          localNetworkApp={appInfo?.localNetworkApp}
          pending={phonePending}
          error={phoneError}
          settings={db.settings}
          specs={db.specs}
          scanLogs={db.scanLogs}
          onClose={() => setShowPhoneModal(false)}
          onStop={() => {
            void window
              .bambuApi!.stopCompanion()
              .then((status) => {
                setCompanionStatus(status);
                setShowPhoneModal(false);
                pushToast('手机连接已结束，原二维码已失效', 'info');
              })
              .catch((err) => pushToast(userGuide(err, 'companion'), 'warning'));
          }}
          onRefreshStatus={openPhoneModal}
          onSwitchIp={(ip) => void connectPhone(ip)}
          onChangeMode={(mode) => void handleChangeMode(mode)}
          onUpdateSettings={(patch) => void handleUpdateSettings(patch)}
          onRecognizeDesktopPhoto={() => void handleRecognizeDesktopPhoto()}
        />
      )}

      {/* Bind Unknown Barcode Modal */}
      {pendingUnboundBarcode && (
        <BindBarcodeModal
          barcode={pendingUnboundBarcode}
          brands={db.brands}
          specs={db.specs}
          locations={shelves}
          defaultFormat={db.settings.defaultScanFormat}
          defaultLocation={db.settings.defaultScanLocation}
          onClose={() => setPendingUnboundBarcode(null)}
          onBind={(barcode, specId, addOpt) => void handleBindBarcode(barcode, specId, addOpt)}
          onCreateCustomSpecWithBarcode={(barcode) => {
            setEditingSpec(null);
            setOcrScanId(undefined);
            setOcrDraft(undefined);
            setOcrRawText(undefined);
            setAddSpecInitialBarcode(barcode);
            setShowAddSpecModal(true);
          }}
        />
      )}

      {/* Edit Stocked Spool Modal (1-to-1 Official Catalog Re-picker) */}
      {recolor && (
        <RecolorModal
          spool={recolor}
          siblingIds={db.spools.filter((s) => s.specId === recolor.specId).map((s) => s.id)}
          brands={db.brands}
          specs={db.specs}
          owned={owned}
          onClose={() => setRecolor(null)}
          onSave={(ids, spec) => void handleRecolor(ids, spec)}
        />
      )}

      {/* Add / Edit Custom Spec Modal */}
      {showAddSpecModal && (
        <AddSpecModal
          key={editingSpec?.id ?? ocrScanId ?? 'new'}
          brands={db.brands}
          initialBarcode={addSpecInitialBarcode}
          initialBrandId={presetBrandId}
          editingSpec={editingSpec ?? undefined}
          ocrDraft={ocrDraft}
          ocrRawText={ocrRawText}
          isOcrConfirm={Boolean(ocrScanId)}
          defaultFormat={db.settings.defaultScanFormat}
          onAutoCreateBrand={handleAutoCreateBrand}
          onClose={() => {
            setShowAddSpecModal(false);
            setEditingSpec(null);
            setOcrScanId(undefined);
            setOcrDraft(undefined);
            setOcrRawText(undefined);
            setAddSpecInitialBarcode(undefined);
            setPresetBrandId(undefined);
          }}
          onSubmit={(input, alsoAdd) => handleAddSpec(input, alsoAdd)}
          onConfirmOcr={handleConfirmOcr}
          onUpdate={handleUpdateSpec}
        />
      )}

      {brandDialog && (
        <AddBrandModal
          brands={db.brands}
          brand={brandDialog === 'new' ? undefined : brandDialog}
          onClose={() => setBrandDialog(null)}
          onSubmit={saveBrand}
        />
      )}

      {/* Command Palette (⌘K) */}
      {showCommandPalette && (
        <CommandPalette
          brands={db.brands}
          specs={db.specs}
          spools={db.spools}
          onClose={() => setShowCommandPalette(false)}
          onAdd={handleQuickAdd}
          onSelectSpec={openSpecOnly}
        />
      )}

      {moveRequest && (
        <MoveDialog
          request={moveRequest}
          db={db}
          onClose={() => setMoveRequest(undefined)}
          onSave={commitMove}
        />
      )}

      {activeTab !== 'catalog' && notifications}
    </div>
  );
}
