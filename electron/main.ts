import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, powerMonitor, safeStorage, shell } from 'electron';
import { BUILTIN_SPECS } from '../src/shared/bambuCatalog';
import { sourceUrl } from '../src/shared/project';
import { userGuide } from '../src/shared/guidance';
import type {
  AddBrandInput,
  AddSpecInput,
  AddSpoolInput,
  AppInfo,
  AppSettings,
  BackgroundSyncConfig,
  DesktopEvent,
  FilamentSpec,
  LabelConfirmInput,
  PrinterConfig,
  QuickAddOptions,
  ScanMode,
  SpoolItem,
  SpoolMove,
  SpoolRef,
  WeighedSpool,
  ThreeMfColorReplacement,
} from '../src/shared/types';
import { identifyPrinter } from './printerDiscovery';
import { PrinterFleet } from './printerFleet';
import { CompanionServer } from './companionServer';
import { inventoryCsv } from '../src/shared/inventoryList';
import { InventoryDB } from './db';
import { atomicWrite as writeFileAtomic } from './inventoryStore';
import { readTextRecord } from './fileAccess';
import { MAX_IMPORT_BYTES } from './restore';
import { initLog, logError } from './log';
import { installMenu } from './menu';
import { startSyncDaemon } from './syncDaemon';
import { PrinterVault } from './printerVault';
import { spoolPatch } from './inventoryInput';
import { preferenceInput, printerInput, syncInput } from './settingsInput';
import { SyncManager } from './syncManager';
import { ModelJobs, ModelCancelled } from './modelJobs';
import { pathToFileURL } from 'node:url';

let mainWindow: BrowserWindow | null = null;
let db: InventoryDB | null = null;
let companionServer: CompanionServer | null = null;
let printerService: PrinterFleet | null = null;
let syncManager: SyncManager | null = null;
let didHandoff = false;

const isSyncProcess = app.commandLine.hasSwitch('bambuman-sync');
const customDataDir = app.commandLine.hasSwitch('user-data-dir');
const development =
  !app.isPackaged ||
  app.name === 'bambuman-development' ||
  (path.basename(process.execPath) === 'BambuManDev' && !app.getAppPath().endsWith('.asar'));
const devUrl =
  development && process.env.VITE_DEV_SERVER_URL === 'http://127.0.0.1:5173'
    ? 'http://127.0.0.1:5173'
    : undefined;
const indexPath = path.resolve(__dirname, '../dist/index.html');
const entryUrl = devUrl ? devUrl + '/' : pathToFileURL(indexPath).href;

// 数据文件夹固定下来，以后应用改名也不会找不到原来的数据
if (!customDataDir) {
  app.setPath(
    'userData',
    path.join(app.getPath('appData'), development ? 'bambuman-development' : 'bambuman'),
  );
}

if (isSyncProcess) {
  const sessionDir = path.join(app.getPath('userData'), 'background-session');
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  app.setPath('sessionData', sessionDir);
  app.dock?.hide();
}

/** 打包后可执行文件和说明文件不能放在 asar 里 */
const unpacked = (p: string) => p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

const models = new ModelJobs(unpacked(path.join(__dirname, 'model-worker.cjs')));

const LOCAL_NETWORK_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork';

function sendEventToRenderer(event: DesktopEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bambu:event', event);
  }
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1020,
    minHeight: 680,
    title: 'BambuMan 拓竹耗材管家',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 15, y: 18 } : undefined,
    backgroundColor: '#0c0d0f',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 界面只加载本地页面，不跳转、不开新窗口
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    logError('render-process-gone', details.reason);
    if (details.reason !== 'clean-exit' && mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
  });

  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(indexPath);
  }

  mainWindow.on('closed', () => {
    models.dispose();
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  if (!db || !companionServer || !printerService) return;
  const database = db;
  const server = companionServer;
  const printer = printerService;

  const handleIpc = <T extends unknown[], R>(
    channel: string,
    context: string,
    fn: (event: Electron.IpcMainInvokeEvent, ...args: T) => R | Promise<R>,
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        if (
          !mainWindow ||
          mainWindow.isDestroyed() ||
          event.sender !== mainWindow.webContents ||
          event.senderFrame !== mainWindow.webContents.mainFrame ||
          event.senderFrame.url.split('#')[0] !== entryUrl
        ) {
          throw new Error('请从应用主窗口重新操作');
        }
        return await fn(event, ...(args as T));
      } catch (err) {
        logError(channel, err);
        throw new Error(userGuide(err, context), { cause: err });
      }
    });
  };

  handleIpc('db:getState', 'database', () => database.getState());
  handleIpc('db:addSpool', 'database', (_e, input: AddSpoolInput) =>
    inventoryChanged(database.withUndo(() => database.addSpool(input))),
  );
  handleIpc('db:quickAddBySpecId', 'database', (_e, specId: string, options?: QuickAddOptions) => {
    const result = database.withUndo(() => database.quickAddBySpecId(specId, options));
    inventoryChanged(result.state);
    return result;
  });
  const inventoryChanged = (state: ReturnType<InventoryDB['getState']>) => {
    server.notifyPlacement();
    printer.emitStatus();
    return state;
  };
  handleIpc('db:updateSpool', 'database', (_e, id: string, patch: Partial<SpoolItem>, expected?: string) =>
    inventoryChanged(database.withUndo(() => database.updateSpool(id, spoolPatch(patch), expected))),
  );
  handleIpc('db:deleteSpool', 'database', (_e, id: string, expected?: string) =>
    inventoryChanged(database.withUndo(() => database.deleteSpool(id, expected))),
  );
  handleIpc('db:undoSpoolChange', 'database', (_e, key: string) => inventoryChanged(database.undo(key)));
  handleIpc('db:resolveReview', 'database', (_e, id: string, weights: WeighedSpool[]) =>
    inventoryChanged(database.resolveReview(id, weights)),
  );
  handleIpc('db:moveToStorage', 'database', (_e, items: SpoolRef[], location: string) =>
    inventoryChanged(database.withUndo(() => database.moveToStorage(items, location))),
  );
  const catalogChange = <T extends object>(result: T) => {
    if (!('ok' in result) || result.ok) server.notifyCatalogChanged();
    return result;
  };
  handleIpc('db:addBrand', 'database', (_e, input: AddBrandInput) => catalogChange(database.addBrand(input)));
  handleIpc('db:updateBrand', 'database', (_e, id: string, input: AddBrandInput) =>
    catalogChange(database.updateBrand(id, input)),
  );
  handleIpc('db:renameLocation', 'database', (_e, from: string, to: string) =>
    inventoryChanged(database.renameLocation(from, to)),
  );
  handleIpc('db:deleteBrand', 'database', (_e, id: string) => catalogChange(database.deleteBrand(id)));
  handleIpc('db:restoreBuiltinBrand', 'database', (_e, id: string) =>
    catalogChange(database.restoreBuiltinBrand(id)),
  );
  handleIpc('db:addSpec', 'database', (_e, input: AddSpecInput, includeSpool = false) => {
    const result = database.createSpec(input, includeSpool === true);
    for (const code of result.spec.barcodes) {
      server.notifyBarcodeBound(
        code,
        result.spec,
        database.getSpecInventorySummary(result.spec.id).activeCount,
      );
    }
    return catalogChange(result);
  });
  handleIpc('db:updateSpec', 'database', (_e, id: string, patch: Partial<FilamentSpec>) =>
    catalogChange(database.updateSpec(id, patch)),
  );
  handleIpc(
    'db:reassignSpoolsSpec',
    'database',
    (_e, spoolIds: string[], toSpecId: string, expected?: SpoolRef[]) =>
      inventoryChanged(database.withUndo(() => database.reassignSpoolsSpec(spoolIds, toSpecId, expected))),
  );
  handleIpc('db:deleteSpec', 'database', (_e, id: string) => catalogChange(database.deleteSpec(id)));
  handleIpc(
    'db:bindBarcode',
    'database',
    (_e, barcode: string, specId: string, alsoAddSpool?: QuickAddOptions) => {
      const result = database.bindBarcodeToSpec(barcode, specId, alsoAddSpool);
      const summary = database.getSpecInventorySummary(specId);
      server.notifyBarcodeBound(barcode, result.spec, summary.activeCount);
      return result;
    },
  );
  handleIpc('db:unbindBarcode', 'database', (_e, barcode: string, specId: string) =>
    database.unbindBarcode(barcode, specId),
  );
  handleIpc('db:updateSettings', 'database', (_e, patch: Partial<AppSettings>) => {
    patch = preferenceInput(patch);
    const state = database.updateSettings(patch);
    if (patch.defaultScanFormat || patch.scanMode) server.notifyScanDefaults(state.settings);
    return state;
  });
  handleIpc('db:seedSampleData', 'database', () => inventoryChanged(database.seedSampleData()));

  handleIpc('db:clearSampleData', 'database', () =>
    inventoryChanged(database.withUndo(() => database.clearSampleData())),
  );
  handleIpc('db:clearLabelMemory', 'database', () => database.clearLabelMemory());
  handleIpc('ocr:confirm', 'ocr', (_e, input: LabelConfirmInput) => server.confirmLabel(input, 'desktop'));

  handleIpc('app:getInfo', 'startup', (): AppInfo => {
    const { notice } = database;
    database.notice = undefined;
    return {
      version: app.getVersion(),
      localNetworkApp:
        process.platform === 'darwin' && parseInt(process.getSystemVersion(), 10) >= 15
          ? development
            ? 'BambuMan 开发版'
            : 'BambuMan'
          : undefined,
      dataDir: app.getPath('userData'),
      catalogBrands: new Set(BUILTIN_SPECS.map((s) => s.brandId)).size,
      catalogColors: BUILTIN_SPECS.length,
      notice,
    };
  });
  handleIpc('app:openDataDir', 'startup', async () => {
    const openErr = await shell.openPath(app.getPath('userData'));
    if (openErr) {
      throw new Error(openErr);
    }
  });
  handleIpc('app:openSource', 'startup', () => shell.openExternal(sourceUrl));
  handleIpc('app:openNotices', 'startup', async () => {
    const openErr = await shell.openPath(unpacked(path.resolve(__dirname, '../THIRD_PARTY_NOTICES.md')));
    if (openErr) {
      throw new Error(openErr);
    }
  });
  handleIpc('app:openLocalNetworkSettings', 'printer', async () => {
    await shell.openExternal(LOCAL_NETWORK_SETTINGS_URL);
  });

  // 用到手机时才开局域网服务，平时不占端口
  handleIpc('companion:start', 'companion', async () => {
    if (!server.getStatus().running)
      await server.start(process.env.BAMBUMAN_QA_LOOPBACK === '1' ? '127.0.0.1' : undefined);
    return server.getStatus();
  });
  handleIpc('companion:stop', 'companion', async () => {
    await server.stop();
    return server.getStatus();
  });
  handleIpc('companion:getStatus', 'companion', () => server.getStatus());
  handleIpc('companion:switchIp', 'companion', (_e, ip: string) => server.switchIp(ip));
  handleIpc('companion:setMode', 'companion', (_e, mode: ScanMode) => server.setMode(mode));

  handleIpc('printer:identify', 'printer', (_e, ip: string) => identifyPrinter(ip.trim()));
  handleIpc('printer:getStatuses', 'printer', () => printer.getStatuses());
  handleIpc('printer:getStatus', 'printer', () => printer.getStatus());
  handleIpc('printer:connect', 'printer', (_e, config: PrinterConfig) =>
    printer.connect(printerInput(config)),
  );
  handleIpc('printer:disconnect', 'printer', (_e, no?: number) => printer.disconnect(no));
  handleIpc('printer:pushAll', 'printer', (_e, no?: number) => printer.requestPushAll(no));
  handleIpc('printer:syncAms', 'printer', (_e, no?: number) => {
    const res = printer.syncToInventory(no);
    return { ...res, state: res.ok ? database.getState() : undefined };
  });
  handleIpc('printer:move', 'database', (_e, move: SpoolMove) => {
    return inventoryChanged(database.withUndo(() => database.moveSpool(move, printer.getStatuses())));
  });
  handleIpc('printer:assignSlot', 'printer', (_e, spoolId: string, slotLabel: string) => {
    return inventoryChanged(database.assignSpoolToAmsSlot(spoolId, slotLabel, printer.getStatuses()));
  });

  handleIpc('sync:getStatus', 'printer', () => {
    const cfg = database.getSettings().backgroundSync ?? {
      enabled: false,
      launchAtLogin: false,
    };
    return syncManager!.getStatus(cfg);
  });

  handleIpc('sync:updateConfig', 'printer', (_e, patch: Partial<BackgroundSyncConfig>) => {
    patch = syncInput(patch);
    const prev = database.getSettings().backgroundSync ?? {
      enabled: false,
      launchAtLogin: false,
    };
    const next: BackgroundSyncConfig = {
      enabled: patch.launchAtLogin ? true : (patch.enabled ?? prev.enabled),
      launchAtLogin: patch.launchAtLogin ?? prev.launchAtLogin,
    };
    if (!next.enabled) {
      next.launchAtLogin = false;
    }
    database.updateSettings({ backgroundSync: next });
    try {
      return syncManager!.applyConfig(next, prev);
    } catch (error) {
      database.updateSettings({ backgroundSync: prev });
      throw error;
    }
  });

  handleIpc('ocr:recognizeFile', 'ocr', async () => {
    try {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: '选择耗材标签照片进行识别',
        properties: ['openFile'],
        filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'heic'] }],
      });
      if (res.canceled || res.filePaths.length === 0) {
        return { ok: false, cancelled: true };
      }
      const result = await server.processOcrImageFile(res.filePaths[0], {
        source: 'desktop',
        spoolFormat: 'auto',
      });
      return { ok: true, result };
    } catch (err) {
      logError('ocr:recognizeFile', err);
      return { ok: false, error: userGuide(err, 'ocr') };
    }
  });

  function checkOutput(file: string, extension: string) {
    const target = path
      .join(fs.realpathSync(path.dirname(file)), path.basename(file))
      .normalize('NFC')
      .toLowerCase();
    const data = fs.realpathSync(app.getPath('userData')).normalize('NFC').toLowerCase();
    if (path.extname(target) !== extension) throw new Error('文件扩展名不正确，请重新选择');
    if (target === data || target.startsWith(data + path.sep))
      throw new Error('请另存到其他位置，保留应用数据和自动备份');
  }

  handleIpc('data:inventoryCsv', 'export', async (_e, items: SpoolRef[]) => {
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: '导出盘点清单',
      defaultPath: 'BambuMan-盘点清单-' + new Date().toISOString().slice(0, 10) + '.csv',
      filters: [{ name: 'CSV 表格', extensions: ['csv'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    checkOutput(res.filePath, '.csv');
    writeFileAtomic(res.filePath, inventoryCsv(database.getState(), items));
    return { ok: true };
  });
  handleIpc('data:exportJson', 'export', async () => {
    try {
      const res = await dialog.showSaveDialog(mainWindow!, {
        title: '导出耗材库存备份',
        defaultPath: `bambuman-backup-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: '备份文件', extensions: ['json'] }],
      });
      if (res.canceled || !res.filePath) {
        return { ok: false, cancelled: true };
      }
      checkOutput(res.filePath, '.json');
      writeFileAtomic(res.filePath, database.exportJson());
      return { ok: true, filePath: res.filePath };
    } catch (err) {
      logError('data:exportJson', err);
      return { ok: false, error: userGuide(err, 'export') };
    }
  });

  handleIpc('data:importJson', 'import', async (_e, mode: 'replace' | 'merge_catalog') => {
    try {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: mode === 'replace' ? '选择要恢复的备份文件' : '选择要导入的品牌色卡包',
        properties: ['openFile'],
        filters: [{ name: mode === 'replace' ? '备份文件' : '色卡包文件', extensions: ['json'] }],
      });
      if (res.canceled || res.filePaths.length === 0) {
        return { ok: false, cancelled: true };
      }
      const file = res.filePaths[0];
      const { text: content } = readTextRecord(
        file,
        MAX_IMPORT_BYTES,
        '请选择不超过 64 MB 的备份或色卡包文件',
      );
      if (mode === 'merge_catalog') {
        const preview = database.prepareCatalog(content);
        if (!preview.addedBrands && !preview.addedSpecs) return preview.apply();
        const { response } = await dialog.showMessageBox(mainWindow!, {
          type: 'question',
          buttons: ['取消', '导入色卡'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          title: '导入前核对',
          message: '新增 ' + preview.addedBrands + ' 个品牌、' + preview.addedSpecs + ' 款色卡？',
          detail:
            path.basename(file) + '\n跳过 ' + preview.skipped + ' 条已有记录。保留当前库存、打印机和设置。',
        });
        if (response !== 1) return { ok: false, cancelled: true };
        return catalogChange(preview.apply());
      }
      if (mode !== 'replace') throw new Error('未知的导入方式');
      const preview = database.prepareRestore(content);
      const { before, after } = preview;
      const date = preview.exportedAt ? new Date(preview.exportedAt).toLocaleString('zh-CN') : '本地快照';
      const response = await dialog.showMessageBox(mainWindow!, {
        type: 'warning',
        buttons: ['取消', '确认恢复'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: '恢复前核对',
        message: after.spools === 0 ? '备份中没有料卷，恢复后库存将清空' : '用所选备份替换本机数据？',
        detail: [
          path.basename(file) + '  ·  ' + date + '  ·  格式 ' + preview.version,
          '耗材记录  ' + before.spools + ' → ' + after.spools + ' 卷（在库 ' + after.active + ' 卷）',
          '自建品牌  ' + before.brands + ' → ' + after.brands + ' 个',
          '自建色卡  ' + before.specs + ' → ' + after.specs + ' 款',
          '扣料记录  ' + before.deductions + ' → ' + after.deductions + ' 条',
          '保留设备配置和后台同步设置。已连接的设备会重连，手机需重新扫码。' +
            (after.unpaired ? '另有 ' + after.unpaired + ' 台需要重新配对。' : ''),
          '恢复前的库存将自动保存到数据文件夹的 backups/' + preview.snapshot,
        ].join('\n'),
      });
      if (response.response !== 1) return { ok: false, cancelled: true };
      const restored = preview.apply();
      // 提交和失效旧会话之间不能让出事件循环。用户取消或落盘失败则保留现状。
      const stopped = server.stop();
      void printer.restartAfterRestore().catch((err) => logError('printer:restore', err));
      await stopped.catch((err) => logError('companion:restore', err));
      return { ...restored, state: database.getState() };
    } catch (err) {
      logError('data:importJson', err);
      return { ok: false, error: userGuide(err, 'import') };
    }
  });

  const openModel = async (file: string) => {
    try {
      return { ok: true, analysis: await models.open(file) };
    } catch (err) {
      if (err instanceof ModelCancelled) return { ok: false, cancelled: true };
      logError('threemf:open', err);
      return { ok: false, error: userGuide(err, '3mf') };
    }
  };
  handleIpc('threemf:openDialog', '3mf', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: '选择多色 .3mf 模型文件',
      properties: ['openFile'],
      filters: [{ name: '3MF 3D 模型', extensions: ['3mf'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false, cancelled: true };
    return openModel(res.filePaths[0]);
  });
  handleIpc('threemf:parsePath', '3mf', (_e, file: string) => openModel(file));
  handleIpc('threemf:cancel', '3mf', () => models.cancel());
  handleIpc(
    'threemf:export',
    'export3mf',
    async (_e, sourceId: string, replacements: ThreeMfColorReplacement[]) => {
      try {
        const res = await dialog.showSaveDialog(mainWindow!, {
          title: '另存配色副本',
          defaultPath: models.defaultPath(sourceId),
          filters: [{ name: '3MF 3D 模型', extensions: ['3mf'] }],
        });
        if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
        checkOutput(res.filePath, '.3mf');
        await models.save(sourceId, res.filePath, replacements);
        return { ok: true };
      } catch (err) {
        if (err instanceof ModelCancelled) return { ok: false, cancelled: true };
        logError('threemf:export', err);
        return { ok: false, error: userGuide(err, 'export3mf') };
      }
    },
  );
}

// 同时开两个会互相覆盖数据，第二次打开时只把已有窗口带到前面
const isPrimary = isSyncProcess || app.requestSingleInstanceLock();
if (!isPrimary) app.quit();
app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app
  .whenReady()
  .then(async () => {
    if (!isPrimary) return;
    const userDataDir = app.getPath('userData');
    const vault = new PrinterVault(safeStorage);
    if (isSyncProcess) {
      if (!startSyncDaemon(userDataDir, vault)) app.quit();
      return;
    }
    initLog(userDataDir);
    installMenu({ dataDir: userDataDir, openSettings: () => sendEventToRenderer({ type: 'open_settings' }) });
    app.setAboutPanelOptions({
      applicationName: app.name,
      applicationVersion: app.getVersion(),
      copyright: '非官方工具，与拓竹及其他耗材品牌无隶属关系',
    });
    if (!app.isPackaged && process.platform === 'darwin') {
      const icon = path.resolve(__dirname, '../build/icon.png');
      if (fs.existsSync(icon)) app.dock?.setIcon(icon);
    }
    syncManager = new SyncManager({
      userDataDir,
      devEntry: process.defaultApp ? app.getAppPath() : undefined,
      development,
      allowLogin: !customDataDir,
    });
    await syncManager.claimDesktopLock();

    db = new InventoryDB(userDataDir);
    try {
      await vault.migrate(db);
    } catch {
      db.notice = [db.notice, '旧访问码还未加密，已保留原配置。请解锁系统钥匙串后重启应用，或重新配对。']
        .filter(Boolean)
        .join('。');
    }

    companionServer = new CompanionServer({
      db,
      certDir: path.join(userDataDir, 'tls'),
      printerStatuses: () => printerService?.getStatuses() ?? [],
      staticDir: path.resolve(__dirname, '../dist'),
      ocrBinaryPath: unpacked(path.resolve(__dirname, 'bambu-ocr')),
      underRosetta: app.runningUnderARM64Translation,
      onEvent: (event) => {
        sendEventToRenderer(event);
        if (event.type === 'state_changed') printerService?.emitStatus();
      },
    });

    const lastFeeds = new Map<number, string>();
    printerService = new PrinterFleet({
      db,
      vault,
      onEvent: (event) => {
        sendEventToRenderer(event);
        if (event.type === 'printer_status') {
          const s = event.status;
          const no = s.printerNo ?? 1;
          const current = JSON.stringify([
            s.connectionState,
            s.gcodeState,
            s.activeTrayGlobalIdx,
            s.amsUnits.map((u) => [
              u.id,
              u.trays.map((t) => [t.trayId, t.trayType, t.hasValidUuid, t.unidentified]),
            ]),
          ]);
          if (lastFeeds.get(no) === current) return;
          lastFeeds.set(no, current);
          companionServer?.notifyPlacement();
        } else if (event.type === 'ams_synced' || event.type === 'print_deducted')
          companionServer?.notifyPlacement();
      },
    });

    registerIpcHandlers();
    await createWindow();

    void printerService.startSaved();
    app.on('browser-window-focus', () => printerService?.retryAfterFocus());
    powerMonitor.on('resume', () => printerService?.reconnectNow());

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createWindow();
      }
    });
  })
  .catch((err) => {
    if (isSyncProcess) {
      logError('background', err);
      app.exit(1);
      return;
    }
    if (!db) syncManager?.abandonDesktopLock();
    logError('startup', err);
    dialog.showErrorBox('应用没能启动', userGuide(err, 'startup'));
    app.quit();
  });

app.on('before-quit', () => {
  if (printerService) {
    printerService.stop();
  }
  if (companionServer) {
    void companionServer.stop();
  }
  if (!didHandoff && syncManager && db) {
    didHandoff = true;
    const bgConfig = db.getSettings().backgroundSync ?? {
      enabled: false,
      launchAtLogin: false,
    };
    syncManager.releaseDesktopLockAndHandoff(bgConfig);
  }
});

app.on('window-all-closed', () => {
  if (!isSyncProcess) app.quit();
});
