import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AddBrandInput,
  AddSpecInput,
  AddSpoolInput,
  AppSettings,
  BackgroundSyncConfig,
  BambuManAPI,
  DesktopEvent,
  FilamentSpec,
  LabelConfirmInput,
  PrinterConfig,
  QuickAddOptions,
  ScanMode,
  ThreeMfColorReplacement,
} from '../src/shared/types';

const api: BambuManAPI = {
  getState: () => ipcRenderer.invoke('db:getState'),
  addSpool: (input: AddSpoolInput) => ipcRenderer.invoke('db:addSpool', input),
  quickAddBySpecId: (specId: string, options?: QuickAddOptions) =>
    ipcRenderer.invoke('db:quickAddBySpecId', specId, options),
  updateSpool: (id, patch, expected) => ipcRenderer.invoke('db:updateSpool', id, patch, expected),
  deleteSpool: (id, expected) => ipcRenderer.invoke('db:deleteSpool', id, expected),
  undoSpoolChange: (key) => ipcRenderer.invoke('db:undoSpoolChange', key),
  resolveReview: (id, weights) => ipcRenderer.invoke('db:resolveReview', id, weights),
  moveToStorage: (items, location) => ipcRenderer.invoke('db:moveToStorage', items, location),
  addBrand: (input: AddBrandInput) => ipcRenderer.invoke('db:addBrand', input),
  renameLocation: (from, to) => ipcRenderer.invoke('db:renameLocation', from, to),
  restoreBuiltinBrand: (id) => ipcRenderer.invoke('db:restoreBuiltinBrand', id),
  updateBrand: (id: string, input: AddBrandInput) => ipcRenderer.invoke('db:updateBrand', id, input),
  deleteBrand: (id: string) => ipcRenderer.invoke('db:deleteBrand', id),
  addSpec: (input: AddSpecInput, includeSpool?: boolean) =>
    ipcRenderer.invoke('db:addSpec', input, includeSpool),
  updateSpec: (id: string, patch: Partial<FilamentSpec>) => ipcRenderer.invoke('db:updateSpec', id, patch),
  reassignSpoolsSpec: (spoolIds, toSpecId, expected) =>
    ipcRenderer.invoke('db:reassignSpoolsSpec', spoolIds, toSpecId, expected),
  deleteSpec: (id: string) => ipcRenderer.invoke('db:deleteSpec', id),
  bindBarcode: (barcode: string, specId: string, alsoAddSpool?: QuickAddOptions) =>
    ipcRenderer.invoke('db:bindBarcode', barcode, specId, alsoAddSpool),
  unbindBarcode: (barcode: string, specId: string) => ipcRenderer.invoke('db:unbindBarcode', barcode, specId),
  updateSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke('db:updateSettings', patch),
  seedSampleData: () => ipcRenderer.invoke('db:seedSampleData'),
  clearSampleData: () => ipcRenderer.invoke('db:clearSampleData'),
  confirmLabel: (input: LabelConfirmInput) => ipcRenderer.invoke('ocr:confirm', input),
  clearLabelMemory: () => ipcRenderer.invoke('db:clearLabelMemory'),
  getCompanionStatus: () => ipcRenderer.invoke('companion:getStatus'),
  switchCompanionIp: (ip: string) => ipcRenderer.invoke('companion:switchIp', ip),
  setCompanionMode: (mode: ScanMode) => ipcRenderer.invoke('companion:setMode', mode),
  recognizeLabelFile: () => ipcRenderer.invoke('ocr:recognizeFile'),
  identifyPrinter: (ip: string) => ipcRenderer.invoke('printer:identify', ip),
  getPrinterStatuses: () => ipcRenderer.invoke('printer:getStatuses'),
  getPrinterStatus: () => ipcRenderer.invoke('printer:getStatus'),
  connectPrinter: (config: PrinterConfig) => ipcRenderer.invoke('printer:connect', config),
  disconnectPrinter: (no?: number) => ipcRenderer.invoke('printer:disconnect', no),
  requestPrinterPushAll: (no?: number) => ipcRenderer.invoke('printer:pushAll', no),
  syncAmsToInventory: (no?: number) => ipcRenderer.invoke('printer:syncAms', no),
  moveSpool: (move) => ipcRenderer.invoke('printer:move', move),
  assignSpoolToAmsSlot: (spoolId: string, slotLabel: string) =>
    ipcRenderer.invoke('printer:assignSlot', spoolId, slotLabel),
  getBackgroundSyncStatus: () => ipcRenderer.invoke('sync:getStatus'),
  updateBackgroundSync: (patch: Partial<BackgroundSyncConfig>) =>
    ipcRenderer.invoke('sync:updateConfig', patch),
  getAppInfo: () => ipcRenderer.invoke('app:getInfo'),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  openNotices: () => ipcRenderer.invoke('app:openNotices'),
  openSource: () => ipcRenderer.invoke('app:openSource'),
  openLocalNetworkSettings: () => ipcRenderer.invoke('app:openLocalNetworkSettings'),
  stopCompanion: () => ipcRenderer.invoke('companion:stop'),
  startCompanion: () => ipcRenderer.invoke('companion:start'),
  exportInventoryCsv: (items) => ipcRenderer.invoke('data:inventoryCsv', items),
  exportJson: () => ipcRenderer.invoke('data:exportJson'),
  importJson: (mode: 'replace' | 'merge_catalog') => ipcRenderer.invoke('data:importJson', mode),
  openThreeMfDialog: () => ipcRenderer.invoke('threemf:openDialog'),
  parseThreeMfDrop: (file) => ipcRenderer.invoke('threemf:parsePath', webUtils.getPathForFile(file)),
  exportRemappedThreeMf: (sourcePath: string, replacements: ThreeMfColorReplacement[]) =>
    ipcRenderer.invoke('threemf:export', sourcePath, replacements),
  cancelThreeMf: () => ipcRenderer.invoke('threemf:cancel'),
  onEvent: (callback: (event: DesktopEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: DesktopEvent) => {
      callback(payload);
    };
    ipcRenderer.on('bambu:event', listener);
    return () => {
      ipcRenderer.removeListener('bambu:event', listener);
    };
  },
};

contextBridge.exposeInMainWorld('bambuApi', api);
