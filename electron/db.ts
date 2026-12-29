import { amsEstimate, checkWeight, manualWeight, readAmsWeight } from './spoolWeight';
import { demoFeedsAllowed, sampleRolls, separateSampleFeeds } from './sampleInventory';
import { planDeduction, isValidRfidUuid, type PrintUsage } from './printAccounting';
import { checkBrandAvailable, prepareLabelStock } from './labelStock';
import { makeId } from './inventoryId';
import { FILAMENT_FINISHES } from '../src/shared/types';
import {
  checkedBarcodes,
  internalSpoolPatch,
  moveInput,
  quickInput,
  specInput,
  specPatch,
  spoolInput,
} from './inventoryInput';
import { exactIdentifier } from '../src/shared/catalogQuery';
import {
  assemble,
  createInitialDb,
  readLocalInventory,
  serialize,
  toUserData,
  validTare,
  withTare,
} from './inventoryCodec';
import { withoutCredentials } from './printerVault';
import { SpoolUndoJournal } from './spoolUndo';
import { brandDeleteProblem } from '../src/shared/brandUsage';
import {
  amsWarning,
  externalPrinter,
  isFeed,
  returnLocationFor,
  sourceOf,
  storageLocations,
} from '../src/shared/feeds';
import { fixedLocation, locationError } from '../src/shared/locationNames';
import {
  serialKey,
  printerProfiles,
  slotLabel as slotName,
  parseSlot,
  spoolSlot,
  sameSlot,
  liveTray,
  keepManualRoll,
  type PrinterProfile,
  type Slot,
} from '../src/shared/printers';
import { diameterOf, fitsBambu, validDiameter } from '../src/shared/diameter';
import { codeKey, matchBrand } from '../src/shared/colorCodes';
import crypto from 'node:crypto';
import { InventoryStore, RevisionConflict } from './inventoryStore';
import {
  readCatalog,
  validateBackup,
  validateReferences,
  restorePrinterNumbers,
  restoreCounts,
} from './restore';
import { BUILTIN_BRANDS, BUILTIN_SPECS } from '../src/shared/bambuCatalog';
import { colorDistanceLab, isValidHex, normalizeHex } from '../src/shared/colorUtils';
import type {
  AddBrandInput,
  AddSpecInput,
  AddSpoolInput,
  AmsSyncSummary,
  AmsTrayInfo,
  AppSettings,
  Brand,
  DatabaseSchema,
  InventoryReview,
  FilamentFinish,
  FilamentSpec,
  LabelConfirmInput,
  LabelMemory,
  LabelRaw,
  PrinterConfig,
  PrinterIdentity,
  PrinterLiveStatus,
  PrintDeductionRecord,
  QuickAddOptions,
  ScanLogEntry,
  ScanReceipt,
  SpoolFormat,
  SpoolItem,
  SpoolMove,
  SpoolRef,
  WeighedSpool,
} from '../src/shared/types';
export { DEFAULT_SETTINGS } from './inventoryCodec';

const VALID_FINISHES = new Set<FilamentFinish>(FILAMENT_FINISHES);

export class InventoryDB {
  private readonly store: InventoryStore;
  private state: DatabaseSchema;
  private committed: { json: string; mode: AppSettings['scanMode'] };
  private revision = 0;
  private inTransaction = false;
  private modeEpoch = crypto.randomUUID();
  private readonly undoJournal = new SpoolUndoJournal();
  private lastEditTime = 0;

  private editTime() {
    this.lastEditTime = Math.max(Date.now(), this.lastEditTime + 1);
    return new Date(this.lastEditTime).toISOString();
  }

  constructor(dataDir: string, canWrite?: () => boolean) {
    this.store = new InventoryStore(dataDir, canWrite);
    this.state = this.store.load(readLocalInventory, createInitialDb, serialize);
    this.committed = { json: serialize(this.state), mode: this.scanMode };
  }

  get notice() {
    return this.store.notice;
  }
  set notice(value: string | undefined) {
    this.store.notice = value;
  }
  get scanEpoch() {
    return this.modeEpoch;
  }
  get scanMode() {
    return this.state.settings.scanMode;
  }
  getSettings() {
    return structuredClone(this.state.settings);
  }
  getSpools() {
    return structuredClone(this.state.spools);
  }
  getPhysicalSpools() {
    return structuredClone(this.state.spools.filter((s) => !s.sample));
  }
  getSpool(id: string) {
    return structuredClone(this.state.spools.find((s) => s.id === id));
  }

  reloadFromDisk(): DatabaseSchema {
    this.state = this.store.load(readLocalInventory, createInitialDb, serialize);
    this.committed = { json: serialize(this.state), mode: this.scanMode };
    this.revision++;
    this.undoJournal.clear();
    this.modeEpoch = crypto.randomUUID();
    return this.getState();
  }

  private write(state: DatabaseSchema, snapshot?: string): string {
    const serialized = serialize(state);
    this.store.save(serialized, snapshot);
    return serialized;
  }

  private persist(nextState: DatabaseSchema = this.state, snapshot?: string): void {
    nextState = separateSampleFeeds(nextState);
    if (this.inTransaction) {
      if (snapshot) throw new Error('恢复数据不能与其他操作一起执行');
      this.state = nextState;
      return;
    }
    try {
      const oldMode = this.committed.mode;
      const serialized = this.write(nextState, snapshot);
      this.state = nextState;
      this.committed = { json: serialized, mode: this.scanMode };
      this.revision++;
      if (snapshot) this.undoJournal.clear();
      if (oldMode !== this.scanMode || snapshot) this.modeEpoch = crypto.randomUUID();
    } catch (err) {
      this.state = assemble(JSON.parse(this.committed.json));
      if (err instanceof RevisionConflict) this.reloadFromDisk();
      throw err;
    }
  }

  /** 所有子操作都必须同步执行，成功后只写盘一次，通知放到事务成功之后。 */
  transaction<T>(work: () => T extends PromiseLike<unknown> ? never : T): T {
    if (this.inTransaction) throw new Error('不支持嵌套库存事务');
    this.inTransaction = true;
    let result: T;
    try {
      result = work();
      if (result instanceof Promise) throw new Error('库存事务不能包含异步操作');
    } catch (err) {
      this.state = assemble(JSON.parse(this.committed.json));
      throw err;
    } finally {
      this.inTransaction = false;
    }
    this.persist();
    return result;
  }

  withUndo<T extends DatabaseSchema | { state: DatabaseSchema }>(commit: () => T): T {
    const before = this.getSpools();
    const result = commit();
    const state: DatabaseSchema = 'schemaVersion' in result ? result : result.state;
    state.undoId = this.undoJournal.remember(before, this.state.spools);
    return result;
  }

  undo(key: string): DatabaseSchema {
    const spools = this.undoJournal.restore(key, this.state.spools, this.state.settings, this.editTime());
    const next = { ...this.state, spools };
    validateReferences(next);
    this.persist(next);
    this.undoJournal.forget(key);
    return this.getState();
  }

  private verifyVersions(items: SpoolRef[]) {
    const byId = new Map(this.state.spools.map((s) => [s.id, s]));
    if (
      !items.length ||
      new Set(items.map((s) => s.id)).size !== items.length ||
      items.some((ref) => !ref.updatedAt || byId.get(ref.id)?.updatedAt !== ref.updatedAt)
    ) {
      throw new Error('所选耗材已变更，请重新核对后再操作');
    }
  }

  moveToStorage(items: SpoolRef[], location: string): DatabaseSchema {
    this.verifyVersions(items);
    if (!storageLocations(this.state.settings.locations).includes(location))
      throw new Error('收纳位置已变更，请重新选择');
    const ids = new Set(items.map((s) => s.id));
    const now = this.editTime();
    if (this.state.spools.some((s) => ids.has(s.id) && s.status === 'in_ams'))
      throw new Error('请先把在机耗材取下，再批量移动');
    const spools = this.state.spools.map((s) =>
      ids.has(s.id) && s.location !== location ? { ...s, location, updatedAt: now } : s,
    );
    this.persist({ ...this.state, spools });
    return this.getState();
  }

  getState(): DatabaseSchema {
    const { scanReceipts, processedJobs, ...view } = this.state;
    return structuredClone({ ...view, settings: withoutCredentials(view.settings, true) });
  }

  getBrandById(id: string): Brand | undefined {
    return this.state.brands.find((b) => b.id === id);
  }

  getSpecById(id: string): FilamentSpec | undefined {
    return this.state.specs.find((s) => s.id === id);
  }

  getSpoolTareWeight(spec: FilamentSpec): number {
    if (typeof spec.spoolTareG === 'number' && spec.spoolTareG >= 0) return spec.spoolTareG;
    const brand = this.getBrandById(spec.brandId);
    return brand?.defaultSpoolTareG ?? 200;
  }

  private checkLocation(location: string) {
    const slot = parseSlot(location);
    if (slot) {
      if (
        slotName(slot) !== location ||
        slot.amsId < 0 ||
        slot.amsId > 255 ||
        slot.trayId < 0 ||
        slot.trayId > 3 ||
        this.state.settings.reservedPrinters?.some((p) => p.printerNo === slot.printerNo) ||
        (slot.printerNo > 1 &&
          !printerProfiles(this.state.settings).some((p) => p.printerNo === slot.printerNo))
      ) {
        throw new Error('请选择有效的供料位置');
      }
    } else if (!storageLocations(this.state.settings.locations).includes(location)) {
      throw new Error('收纳位置已变更，请重新选择');
    }
  }

  addSpool(input: AddSpoolInput): DatabaseSchema {
    input = spoolInput(input);
    this.checkLocation(input.location ?? this.state.settings.defaultScanLocation);
    const spec = this.getSpecById(input.specId);
    if (!spec) {
      throw new Error('这款颜色已经被删掉了，刷新后再试');
    }
    const now = this.editTime();
    const initialWeightG = input.initialWeightG ?? spec.netWeightG ?? 1000;
    const remainingG = Math.round(input.remainingG ?? (input.status === 'empty' ? 0 : initialWeightG));
    checkWeight(remainingG, Math.round(initialWeightG));
    const status = input.status ?? (remainingG <= 0 ? 'empty' : 'unopened');
    if ((status === 'empty') !== (remainingG === 0)) throw new Error('请核对用完状态与剩余重量');
    if (status === 'in_ams' && !fitsBambu(spec)) throw new Error('当前打印机仅支持 1.75 mm 线径');

    const spool: SpoolItem = {
      id: makeId('spool'),
      specId: spec.id,
      status,
      format: input.format ?? this.state.settings.defaultScanFormat,
      remainingG: Math.max(0, Math.round(remainingG)),
      weightRecord:
        input.remainingG == null && remainingG > 0
          ? { source: 'initial', at: now }
          : manualWeight({}, remainingG, now),
      initialWeightG: Math.max(1, Math.round(initialWeightG)),
      location: input.location ?? this.state.settings.defaultScanLocation ?? '未分配',
      price: input.price,
      purchasedAt: input.purchasedAt ?? now.slice(0, 10),
      openedAt: status === 'opened' || status === 'in_ams' ? now.slice(0, 10) : undefined,
      notes: input.notes,
      createdAt: now,
      updatedAt: now,
    };

    if (status === 'in_ams') {
      spool.amsSlot = parseSlot(spool.location);
      if (!spool.amsSlot) throw new Error('请选择打印机上的供料位置');
      if (amsWarning(spec)) throw new Error('请先入库，再关联料卷并核对 AMS 适用性');
      spool.amsSlot.bindingId = makeId('mount');
      if (this.occupant(spool.location)) throw new Error('该位置已有耗材，请先确认要更换的卷');
    } else if (isFeed(spool.location)) throw new Error('请先入库，再选择打印机');
    this.state.spools.unshift(spool);
    this.persist();
    return this.getState();
  }

  quickAddBySpecId(
    specId: string,
    options: QuickAddOptions = {},
  ): { state: DatabaseSchema; spools: SpoolItem[] } {
    const spec = this.getSpecById(specId);
    if (!spec) {
      throw new Error('这款颜色已经被删掉了，刷新后再试');
    }
    options = quickInput(options);
    if (options.status === 'empty') throw new Error('快速入库请选择未拆封或已开封');
    this.checkLocation(options.location ?? this.state.settings.defaultScanLocation);
    const count = options.count ?? 1;
    const created: SpoolItem[] = [];
    const now = this.editTime();
    const initialWeightG = spec.netWeightG ?? 1000;

    if (options.status === 'in_ams' || isFeed(options.location ?? this.state.settings.defaultScanLocation)) {
      throw new Error('请先入库，再选择打印机');
    }
    for (let i = 0; i < count; i++) {
      const spool: SpoolItem = {
        id: makeId('spool'),
        specId: spec.id,
        status: options.status ?? 'unopened',
        format: options.format ?? this.state.settings.defaultScanFormat,
        remainingG: initialWeightG,
        weightRecord: { source: 'initial', at: now },
        initialWeightG,
        location: options.location ?? this.state.settings.defaultScanLocation ?? '未分配',
        price: options.price,
        purchasedAt: now.slice(0, 10),
        notes: options.notes,
        openedAt: options.status === 'opened' ? now.slice(0, 10) : undefined,
        createdAt: now,
        updatedAt: now,
      };
      this.state.spools.unshift(spool);
      created.push(spool);
    }

    this.persist();
    return { state: this.getState(), spools: structuredClone(created) };
  }

  updateSpool(id: string, patch: Partial<SpoolItem>, expected?: string): DatabaseSchema {
    patch = internalSpoolPatch(patch);
    if (expected !== undefined) this.verifyVersions([{ id, updatedAt: expected }]);
    const idx = this.state.spools.findIndex((s) => s.id === id);
    if (idx === -1) {
      throw new Error('这卷料已经被删掉了，刷新后再试');
    }
    const current = this.state.spools[idx];
    const now = this.editTime();
    if (patch.specId !== undefined && !this.getSpecById(patch.specId)) {
      throw new Error('要换成的颜色已经不存在，刷新后再试');
    }
    const nextInitialWeightG =
      patch.initialWeightG !== undefined
        ? Math.max(50, Math.round(patch.initialWeightG))
        : current.initialWeightG;
    let nextRemaining =
      patch.remainingG !== undefined ? Math.max(0, Math.round(patch.remainingG)) : current.remainingG;
    let nextStatus = patch.status ?? current.status;

    if (patch.status === 'empty' && patch.remainingG === undefined) {
      nextRemaining = 0;
    } else if (
      patch.status &&
      patch.status !== 'empty' &&
      current.status === 'empty' &&
      current.remainingG === 0 &&
      patch.remainingG === undefined
    ) {
      nextRemaining = nextInitialWeightG;
    }

    if (patch.remainingG !== undefined && nextRemaining === 0 && patch.status === undefined) {
      nextStatus = 'empty';
    }

    if (patch.remainingG !== undefined || patch.initialWeightG !== undefined)
      checkWeight(nextRemaining, nextInitialWeightG);
    if (nextStatus !== 'in_ams' && (nextStatus === 'empty') !== (nextRemaining === 0))
      throw new Error('请核对用完状态与剩余重量');
    if (patch.location !== undefined && patch.location !== current.location)
      this.checkLocation(patch.location);
    if (current.sample && nextStatus === 'in_ams' && !demoFeedsAllowed(this.state))
      throw new Error('示例不能登记到实际设备');
    if (nextStatus === 'in_ams' && !fitsBambu(this.getSpecById(patch.specId ?? current.specId)))
      throw new Error('当前打印机仅支持 1.75 mm 线径');
    const updated: SpoolItem = {
      ...current,
      ...patch,
      id: current.id,
      specId: patch.specId ?? current.specId,
      initialWeightG: nextInitialWeightG,
      remainingG: nextRemaining,
      weightRecord:
        patch.remainingG !== undefined || nextRemaining !== current.remainingG
          ? manualWeight(current, nextRemaining, now)
          : current.weightRecord,
      status: nextStatus,
      openedAt:
        !current.openedAt && (nextStatus === 'opened' || nextStatus === 'in_ams')
          ? now.slice(0, 10)
          : (patch.openedAt ?? current.openedAt),
      updatedAt: now,
    };

    if (updated.status !== 'in_ams') {
      if (patch.returnLocation !== undefined) throw new Error('料卷已下机，请重新核对收纳位置');
      updated.amsSlot = undefined;
      updated.externalFeed = undefined;
      if (isFeed(updated.location))
        updated.location = returnLocationFor(current, this.state.settings.locations);
      updated.returnLocation = undefined;
    } else {
      if (
        patch.returnLocation !== undefined &&
        !storageLocations(this.state.settings.locations).includes(patch.returnLocation)
      ) {
        throw new Error('收纳位置已变更，请重新选择');
      }
      updated.returnLocation =
        patch.returnLocation ?? returnLocationFor(current, this.state.settings.locations);
      const ext = externalPrinter(updated.location);
      const slot = parseSlot(updated.location);
      if (ext && updated.externalFeed?.printerNo === ext) {
        if (current.externalFeed?.printerNo !== ext)
          updated.externalFeed = { ...updated.externalFeed, bindingId: makeId('feed') };
        updated.amsSlot = undefined;
      } else if (slot) {
        if (
          (!sameSlot(current, slot) || updated.specId !== current.specId) &&
          amsWarning(this.getSpecById(updated.specId))
        ) {
          throw new Error('请先取下料卷，再关联并核对 AMS 适用性');
        }
        updated.amsSlot =
          sameSlot(current, slot) && current.amsSlot
            ? current.amsSlot
            : { ...slot, bindingId: makeId('mount') };
        updated.externalFeed = undefined;
      } else throw new Error('请选择有效的供料位置');
      if (this.occupant(updated.location, id)) throw new Error('该位置已有耗材，请先确认要更换的卷');
    }
    this.state.spools[idx] = updated;
    this.persist();
    return this.getState();
  }

  deleteSpool(id: string, expected?: string): DatabaseSchema {
    if (expected !== undefined) this.verifyVersions([{ id, updatedAt: expected }]);
    this.state.spools = this.state.spools.filter((s) => s.id !== id);
    this.persist();
    return this.getState();
  }

  renameLocation(from: string, input: string): DatabaseSchema {
    const { settings, spools } = this.state;
    if (fixedLocation(from)) throw new Error('系统位置不能改名');
    if (!settings.locations.includes(from)) throw new Error('该位置已变更，请重新选择');
    const name = input.trim();
    if (name === from) return this.getState();
    const problem = locationError(name, [...settings.locations, ...spools.map((s) => s.location)], from);
    if (problem) throw new Error(problem);
    // 与默认位置、已用完的卷一起写入一次，避免半数料卷遗留旧名。
    this.persist({
      ...this.state,
      settings: {
        ...settings,
        locations: settings.locations.map((loc) => (loc === from ? name : loc)),
        defaultScanLocation: settings.defaultScanLocation === from ? name : settings.defaultScanLocation,
      },
      spools: spools.map((sp) => ({
        ...sp,
        ...(sp.location === from && { location: name }),
        ...(sp.returnLocation === from && { returnLocation: name }),
        ...(sp.externalFeed?.sourceLocation === from && {
          externalFeed: { ...sp.externalFeed, sourceLocation: name },
        }),
      })),
    });
    this.undoJournal.rename(from, name);
    return this.getState();
  }

  private checkRemovedBrand(id?: string, ...names: string[]) {
    checkBrandAvailable(this.state, id, ...names);
  }

  addBrand(input: AddBrandInput): { state: DatabaseSchema; brand: Brand } {
    const name = input.name.trim();
    const shortName = input.shortName.trim() || name;
    if (!name) throw new Error('请先填上品牌名称');
    if (!validTare(input.defaultSpoolTareG)) throw new Error('空盘重请填写 0 至 5000 之间的整数克数');
    if (this.state.brands.some((b) => codeKey(b.name) === codeKey(name)))
      throw new Error('该品牌已存在，请直接选择');

    const baseId =
      input.id?.trim() ||
      name
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
        .replace(/^-|-$/g, '') ||
      makeId('brand');

    this.checkRemovedBrand(baseId, name, shortName);
    let finalId = baseId;
    if (this.state.brands.some((b) => b.id === finalId)) {
      finalId = `${baseId}-${crypto.randomBytes(2).toString('hex')}`;
    }

    const brand: Brand = {
      id: finalId,
      name,
      shortName,
      defaultSpoolTareG: input.defaultSpoolTareG,
      isBuiltin: false,
      website: input.website?.trim() || undefined,
    };

    this.state.brands.push(brand);
    this.persist();
    return { state: this.getState(), brand: structuredClone(brand) };
  }

  updateBrand(id: string, input: AddBrandInput): { state: DatabaseSchema; brand: Brand } {
    const current = this.getBrandById(id);
    if (!current) throw new Error('该品牌已不存在，请重新选择');
    const tare = input.defaultSpoolTareG;
    if (!validTare(tare)) throw new Error('空盘重请填写 0 至 5000 之间的整数克数');

    let brand: Brand;
    if (current.isBuiltin) {
      // 内置标识与名称用于识别标签，只把本机称重偏好写入设置。
      const original = BUILTIN_BRANDS.find((b) => b.id === id);
      if (!original) throw new Error('未找到内置品牌，请重新选择');
      if (input.name !== original.name || input.shortName !== original.shortName) {
        throw new Error('内置品牌仅可修改默认空盘重');
      }
      brand = withTare(original, tare);
      const overrides = { ...this.state.settings.builtinBrandTares };
      if (brand.catalogTareG === undefined) delete overrides[id];
      else overrides[id] = tare;
      if (Object.keys(overrides).length) this.state.settings.builtinBrandTares = overrides;
      else delete this.state.settings.builtinBrandTares;
    } else {
      const name = input.name.trim();
      const shortName = input.shortName.trim() || name;
      if (!name) throw new Error('请先填上品牌名称');
      this.checkRemovedBrand(undefined, name, shortName);
      const other = this.state.brands.filter((b) => b.id !== id);
      if (
        (codeKey(name) !== codeKey(current.name) && matchBrand(other, name)) ||
        (codeKey(shortName) !== codeKey(current.shortName) && matchBrand(other, shortName))
      ) {
        throw new Error('品牌名称或简称已被使用，请更换');
      }
      brand = {
        ...current,
        name,
        shortName,
        defaultSpoolTareG: tare,
        website: input.website?.trim() || undefined,
      };
    }
    this.state.brands = this.state.brands.map((b) => (b.id === id ? brand : b));
    this.persist();
    return { state: this.getState(), brand: structuredClone(brand) };
  }

  deleteBrand(id: string): { ok: boolean; error?: string; state: DatabaseSchema } {
    const brand = this.getBrandById(id);
    if (!brand) {
      return { ok: false, error: '这个品牌已经被删掉了，刷新后再试', state: this.getState() };
    }
    const refuse = (error: string) => ({ ok: false, error, state: this.getState() });
    const specs = this.state.specs.filter((s) => s.brandId === id);
    const ids = new Set(specs.map((s) => s.id));
    const problem = brandDeleteProblem(specs, this.state.spools);
    if (problem) return refuse(problem);
    if (this.state.labelMemory?.some((m) => ids.has(m.specId)))
      return refuse('仍有关联的标签识别记忆，不能删除品牌');
    if (this.state.printDeductions?.some((job) => job.items.some((item) => ids.has(item.specId)))) {
      return refuse('仍有打印扣料记录引用该品牌，不能删除');
    }
    if (brand.isBuiltin) {
      const originals = new Map(BUILTIN_SPECS.filter((s) => s.brandId === id).map((s) => [s.id, s]));
      if (specs.some((s) => !originals.has(s.id) || (s.colorCode && !originals.get(s.id)?.colorCode))) {
        return refuse('仍有本机保存的色号或旧色卡，不能删除品牌');
      }
      this.setBuiltinRemoved(id, true);
    } else {
      if (specs.length) return refuse('仍有色卡关联该品牌，不能删除');
      this.persist({ ...this.state, brands: this.state.brands.filter((b) => b.id !== id) });
    }
    return { ok: true, state: this.getState() };
  }

  private setBuiltinRemoved(id: string, value: boolean) {
    const settings = { ...this.state.settings };
    const removed = new Set(settings.removedBuiltinBrandIds);
    if (value) removed.add(id);
    else removed.delete(id);
    if (removed.size) settings.removedBuiltinBrandIds = [...removed];
    else delete settings.removedBuiltinBrandIds;
    const catalog = assemble({ ...toUserData(this.state), settings });
    if (catalog.brands.some((b) => b.id === id) === value) throw new Error('品牌仍有本机记录，操作未保存');
    // 只改目录。保留当前会话的料卷、槽位和历史记录，不触发旧备份迁移。
    this.persist({
      ...this.state,
      settings,
      brands: catalog.brands,
      specs: catalog.specs,
      removedBuiltinBrands: catalog.removedBuiltinBrands,
    });
  }

  restoreBuiltinBrand(id: string): DatabaseSchema {
    if (!this.state.removedBuiltinBrands?.some((b) => b.id === id)) throw new Error('该品牌不在已删除列表中');
    this.setBuiltinRemoved(id, false);
    return this.getState();
  }

  /** 新规格及勾选的第一卷共享一次持久化，任何一步失败都会完整回滚。 */
  createSpec(input: AddSpecInput, includeSpool = false) {
    return this.withUndo(() =>
      this.transaction(() => {
        const result = this.addSpec(input);
        if (includeSpool) result.state = this.quickAddBySpecId(result.spec.id).state;
        return result;
      }),
    );
  }

  addSpec(input: AddSpecInput): { state: DatabaseSchema; spec: FilamentSpec } {
    input = specInput(input);
    if (!this.getBrandById(input.brandId)) {
      throw new Error('请先选一个品牌');
    }
    if (!validDiameter(diameterOf(input))) throw new Error('请核对线径，单位为毫米');
    const colorName = input.colorName.trim();
    const series = input.series.trim();
    if (!colorName || !series) {
      throw new Error('请把系列和颜色名称填完整');
    }

    const cleanBarcodes = checkedBarcodes(input.barcodes ?? [], this.state.specs);

    const spec: FilamentSpec = {
      id: makeId('spec'),
      brandId: input.brandId,
      diameterMm: diameterOf(input),
      material: input.material,
      series,
      colorName,
      colorNameEn: input.colorNameEn?.trim() || undefined,
      colorCode: input.colorCode?.trim() || undefined,
      colorHex: normalizeHex(input.colorHex),
      secondaryHex: input.secondaryHex ? normalizeHex(input.secondaryHex) : undefined,
      finish: input.finish ?? 'glossy',
      barcodes: cleanBarcodes,
      netWeightG: Math.max(50, Math.round(input.netWeightG ?? 1000)),
      spoolTareG: input.spoolTareG !== undefined ? Math.max(0, Math.round(input.spoolTareG)) : undefined,
      tempNozzle: input.tempNozzle?.trim() || undefined,
      tempBed: input.tempBed?.trim() || undefined,
      amsCompatible: fitsBambu(input) && (input.amsCompatible ?? true),
      isBuiltin: false,
      extra: input.extra,
    };

    this.state.specs.unshift(spec);
    this.persist();
    return { state: this.getState(), spec: structuredClone(spec) };
  }

  updateSpec(id: string, patch: Partial<FilamentSpec>): DatabaseSchema {
    patch = specPatch(patch);
    const idx = this.state.specs.findIndex((s) => s.id === id);
    if (idx === -1) {
      throw new Error('这款颜色已经被删掉了，刷新后再试');
    }
    const current = this.state.specs[idx];

    if (patch.brandId !== undefined && !this.getBrandById(patch.brandId)) {
      throw new Error('这个品牌已经被删除，请重新选择');
    }
    if (patch.diameterMm !== undefined && !validDiameter(patch.diameterMm))
      throw new Error('请核对线径，单位为毫米');
    if (
      patch.diameterMm !== undefined &&
      patch.diameterMm !== diameterOf(current) &&
      this.state.spools.some((s) => s.specId === id && s.status === 'in_ams')
    )
      throw new Error('请先把这款耗材从打印机取下');
    if (current.isBuiltin) {
      const allowedKeys = new Set(['barcodes']);
      const hasDisallowedMutation = Object.keys(patch).some((k) => !allowedKeys.has(k));
      if (hasDisallowedMutation) {
        throw new Error('软件自带的颜色不能修改名称或颜色，请到库存里重新挑选');
      }
    }

    const nextColorName = patch.colorName !== undefined ? patch.colorName.trim() : current.colorName;
    const nextSeries = patch.series !== undefined ? patch.series.trim() : current.series;
    if (!nextColorName || !nextSeries) {
      throw new Error('请把系列和颜色名称填完整');
    }

    const nextBarcodes =
      patch.barcodes === undefined ? current.barcodes : checkedBarcodes(patch.barcodes, this.state.specs, id);

    const updated: FilamentSpec = current.isBuiltin
      ? {
          ...current,
          barcodes: nextBarcodes,
        }
      : {
          ...current,
          ...patch,
          id: current.id,
          colorName: nextColorName,
          colorNameEn:
            patch.colorNameEn !== undefined ? patch.colorNameEn.trim() || undefined : current.colorNameEn,
          series: nextSeries,
          colorCode: patch.colorCode !== undefined ? patch.colorCode.trim() || undefined : current.colorCode,
          colorHex: patch.colorHex ? normalizeHex(patch.colorHex) : current.colorHex,
          secondaryHex:
            patch.secondaryHex === undefined
              ? current.secondaryHex
              : patch.secondaryHex
                ? normalizeHex(patch.secondaryHex)
                : undefined,
          barcodes: nextBarcodes,
        };
    if (!fitsBambu(updated)) {
      if (this.state.spools.some((s) => s.specId === id && s.status === 'in_ams'))
        throw new Error('请先将耗材从打印机取下再更换线径');
      updated.amsCompatible = false;
    }
    this.state.specs[idx] = updated;
    this.persist();
    return this.getState();
  }

  reassignSpoolsSpec(spoolIds: string[], toSpecId: string, expected?: SpoolRef[]): DatabaseSchema {
    if (expected) {
      this.verifyVersions(expected);
      if (spoolIds.length !== expected.length || !expected.every((s) => spoolIds.includes(s.id)))
        throw new Error('所选料卷不一致，请重新选择');
    }
    if (!this.getSpecById(toSpecId)) {
      throw new Error('要换成的颜色已经不存在，刷新后再试');
    }
    const idSet = new Set(spoolIds);
    if (
      amsWarning(this.getSpecById(toSpecId)) &&
      this.state.spools.some((s) => idSet.has(s.id) && s.specId !== toSpecId && !!spoolSlot(s))
    ) {
      throw new Error('请先取下料卷，再关联并核对 AMS 适用性');
    }
    if (
      !fitsBambu(this.getSpecById(toSpecId)) &&
      this.state.spools.some((s) => idSet.has(s.id) && s.status === 'in_ams')
    ) {
      throw new Error('请先将耗材从打印机取下再更换线径');
    }
    const now = this.editTime();
    let changed = false;
    this.state.spools = this.state.spools.map((sp) => {
      if (idSet.has(sp.id) && sp.specId !== toSpecId) {
        changed = true;
        return {
          ...sp,
          specId: toSpecId,
          amsSlot: sp.amsSlot && { ...sp.amsSlot, bindingId: makeId('mount') },
          externalFeed: sp.externalFeed && { ...sp.externalFeed, bindingId: makeId('feed') },
          updatedAt: now,
        };
      }
      return sp;
    });
    if (changed) {
      this.persist();
    }
    return this.getState();
  }

  deleteSpec(id: string): { ok: boolean; error?: string; state: DatabaseSchema } {
    const spec = this.getSpecById(id);
    if (!spec) {
      return { ok: false, error: '这款颜色已经被删掉了，刷新后再试', state: this.getState() };
    }
    if (spec.isBuiltin) {
      return { ok: false, error: '软件自带的颜色不能删除', state: this.getState() };
    }
    const spoolCount = this.state.spools.filter((s) => s.specId === id).length;
    if (spoolCount > 0) {
      return {
        ok: false,
        error: `这款颜色下还有 ${spoolCount} 卷库存，请先删掉或改到其他颜色后再删`,
        state: this.getState(),
      };
    }
    if (this.state.labelMemory?.some((item) => item.specId === id)) {
      return { ok: false, error: '标签识别记忆仍在使用这款颜色，请先核对识别记忆', state: this.getState() };
    }
    this.state.specs = this.state.specs.filter((s) => s.id !== id);
    this.persist();
    return { ok: true, state: this.getState() };
  }

  findSpecByBarcode(rawCode: string): FilamentSpec | undefined {
    const code = rawCode.trim();
    if (!code) return undefined;

    // 兼容旧手机入口。条码、跨品牌或跨系列撞号时不能自行挑选第一款。
    const hits = this.state.specs.filter((s) => exactIdentifier(s, code));
    return hits.length === 1 ? hits[0] : undefined;
  }

  bindBarcodeToSpec(
    rawBarcode: string,
    specId: string,
    alsoAddSpool?: QuickAddOptions,
  ): { state: DatabaseSchema; spec: FilamentSpec } {
    const barcode = rawBarcode.trim();
    if (!barcode) throw new Error('条码内容是空的，请重新扫描或输入');

    const target = this.getSpecById(specId);
    if (!target) throw new Error('要绑定的颜色已经不存在，刷新后再试');

    if (alsoAddSpool) {
      alsoAddSpool = quickInput(alsoAddSpool);
      if (
        alsoAddSpool.status === 'in_ams' ||
        isFeed(alsoAddSpool.location ?? this.state.settings.defaultScanLocation)
      ) {
        throw new Error('请先入库，再选择打印机');
      }
      if (alsoAddSpool.status === 'empty') throw new Error('快速入库请选择未拆封或已开封');
      this.checkLocation(alsoAddSpool.location ?? this.state.settings.defaultScanLocation);
    }
    target.barcodes = checkedBarcodes([...target.barcodes, barcode], this.state.specs, specId);
    this.pushScanLog({
      barcode,
      specId: target.id,
      action: 'bound',
      source: 'desktop',
    });

    if (alsoAddSpool) {
      const count = Math.max(1, Math.min(50, alsoAddSpool.count ?? 1));
      const now = this.editTime();
      const initialWeightG = target.netWeightG ?? 1000;
      for (let i = 0; i < count; i++) {
        this.state.spools.unshift({
          id: makeId('spool'),
          specId: target.id,
          status: alsoAddSpool.status ?? 'unopened',
          format: alsoAddSpool.format ?? this.state.settings.defaultScanFormat,
          remainingG: initialWeightG,
          weightRecord: { source: 'initial', at: now },
          initialWeightG,
          location: alsoAddSpool.location ?? this.state.settings.defaultScanLocation ?? '未分配',
          price: alsoAddSpool.price,
          purchasedAt: now.slice(0, 10),
          notes: alsoAddSpool.notes,
          openedAt: alsoAddSpool.status === 'opened' ? now.slice(0, 10) : undefined,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    this.persist();
    return { state: this.getState(), spec: structuredClone(target) };
  }

  unbindBarcode(rawBarcode: string, specId: string): DatabaseSchema {
    const barcode = rawBarcode.trim();
    const target = this.getSpecById(specId);
    if (target) {
      target.barcodes = target.barcodes.filter((b) => codeKey(b) !== codeKey(barcode));
      this.persist();
    }
    return this.getState();
  }

  // 序列号识别实体设备。printerNo 是旧槽位和扣料记录的固定外键，不能随名称、地址变化。
  preparePrinter(config: PrinterConfig, identity?: PrinterIdentity | null): PrinterProfile {
    const settings = this.state.settings;
    const profiles = printerProfiles(settings);
    const serial = serialKey(config.serial);
    const ip = config.ip.trim();
    if (!serial || !ip || (!config.accessCode?.trim() && !config.protectedAccessCode))
      throw new Error('请填写打印机地址、序列号和访问码');
    if (!/^[A-Z0-9]+$/.test(serial)) throw new Error('请核对打印机序列号，仅包含字母和数字');
    if (identity && serialKey(identity.serial) !== serial)
      throw new Error('该地址对应的打印机序列号不符，请核对地址和序列号');
    const matches = profiles.filter((p) => serialKey(p.serial) === serial);
    if (matches.length > 1) throw new Error('多份配置使用同一序列号，请先核对打印机');
    const existing = matches[0];
    if (config.printerNo !== undefined && config.printerNo !== existing?.printerNo) {
      throw new Error('不能将原有槽位改绑到其他序列号，请单独添加打印机');
    }
    const occupied = profiles.find((p) => p !== existing && p.ip.trim() === ip);
    if (occupied) throw new Error('该地址已由' + occupied.printerNo + '号机使用，请先核对地址');
    const reserved = settings.reservedPrinters ?? [];
    const reservation = reserved.find((p) => serialKey(p.serial) === serial);
    const printerNo =
      existing?.printerNo ??
      reservation?.printerNo ??
      Math.max(
        settings.lastPrinterNo ?? 0,
        ...profiles.map((p) => p.printerNo),
        ...reserved.map((p) => p.printerNo),
      ) + 1;
    // 在添加页再次输入已知序列号时，不用新表单默认值覆盖已有别名和同步设置。
    const source = existing && config.printerNo === undefined ? existing : config;
    const profile = {
      ...source,
      name: source.name?.trim() || undefined,
      printerNo,
      ip,
      serial,
      accessCode: config.accessCode.trim(),
      protectedAccessCode: config.protectedAccessCode,
      deviceName: identity?.deviceName || existing?.deviceName,
      modelId: identity?.modelId || existing?.modelId,
    };
    return profile;
  }

  savePrinter(config: PrinterConfig, identity?: PrinterIdentity | null): PrinterProfile {
    const profile = this.preparePrinter(config, identity);
    const { printerNo } = profile;
    const settings = this.state.settings;
    const profiles = printerProfiles(settings);
    const reserved = settings.reservedPrinters ?? [];
    const list = [...profiles.filter((p) => p.printerNo !== printerNo), profile].sort(
      (a, b) => a.printerNo - b.printerNo,
    );
    this.updateSettings({
      printer: list.find((p) => p.printerNo === 1),
      additionalPrinters: list.filter((p) => p.printerNo > 1),
      reservedPrinters: reserved.filter((p) => p.printerNo !== printerNo),
      lastPrinterNo: Math.max(settings.lastPrinterNo ?? 0, printerNo),
    });
    return profile;
  }

  // 仅在新地址通过证书及 MQTT 鉴权后调用。连接期间的手工修改优先。
  rememberPrinterAddress(config: PrinterConfig, ip: string, identity: PrinterIdentity) {
    const p = printerProfiles(this.state.settings).find((p) => p.printerNo === (config.printerNo ?? 1));
    if (
      !p ||
      p.ip.trim() !== config.ip ||
      serialKey(p.serial) !== config.serial ||
      (p.protectedAccessCode
        ? p.protectedAccessCode !== config.protectedAccessCode
        : p.accessCode.trim() !== config.accessCode) ||
      identity.serial !== config.serial
    )
      return undefined;
    return this.savePrinter({ ...p, ip }, identity);
  }

  // 自动重连只刷新匹配设备的元数据，过期响应不能覆盖刚保存的新地址或别名。
  rememberPrinterIdentity(config: PrinterConfig, identity: PrinterIdentity): boolean {
    const p = printerProfiles(this.state.settings).find((p) => p.printerNo === (config.printerNo ?? 1));
    if (!p || p.ip.trim() !== config.ip || serialKey(p.serial) !== identity.serial) return false;
    if (
      (!identity.deviceName || p.deviceName === identity.deviceName) &&
      (!identity.modelId || p.modelId === identity.modelId)
    )
      return false;
    this.savePrinter(p, identity);
    return true;
  }

  updateSettings(patch: Partial<AppSettings>): DatabaseSchema {
    // 目录增删必须经过引用检查。旧的设置表单也不能移除仍有耗材的位置。
    if (patch.defaultScanLocation && isFeed(patch.defaultScanLocation))
      throw new Error('默认入库请选择收纳位置');
    if (
      patch.defaultScanLocation !== undefined &&
      !(patch.locations ?? this.state.settings.locations).includes(patch.defaultScanLocation)
    ) {
      throw new Error('默认入库位置已变更，请重新选择');
    }
    if ('removedBuiltinBrandIds' in patch) throw new Error('请在品牌管理中删除或恢复品牌');
    if (patch.locations) {
      if (
        patch.locations.some(
          (loc) => externalPrinter(loc.trim()) && !this.state.settings.locations.includes(loc),
        )
      ) {
        throw new Error('外挂料架由打印机管理，请选择其他位置名称');
      }
      const names = new Set(this.state.settings.locations);
      for (const value of patch.locations) {
        const location = value.trim();
        if (this.state.settings.locations.includes(location)) continue;
        const error = locationError(location, names);
        if (error) throw new Error(error);
        names.add(location);
      }
      for (const loc of this.state.settings.locations) {
        if (patch.locations.includes(loc)) continue;
        if (fixedLocation(loc)) throw new Error('系统位置由应用管理，不能删除');
        if (
          loc === this.state.settings.defaultScanLocation ||
          this.state.spools.some((sp) => sp.location === loc || sourceOf(sp) === loc)
        ) {
          throw new Error('位置仍在使用，请先移走耗材或更换默认位置');
        }
      }
    }
    this.state.settings = {
      ...this.state.settings,
      ...patch,
      locations:
        patch.locations && patch.locations.length > 0
          ? Array.from(new Set(patch.locations.map((l) => l.trim()).filter(Boolean)))
          : this.state.settings.locations,
    };
    if (patch.locations) {
      // 用户移除空置的收纳位置后，即使又新建同名位置，也不能沿用旧记录。
      for (const spool of this.state.spools) {
        if (spool.returnLocation && !this.state.settings.locations.includes(spool.returnLocation)) {
          delete spool.returnLocation;
        }
      }
    }
    this.persist();
    return this.getState();
  }

  private pushScanLog(entry: Omit<ScanLogEntry, 'id' | 'timestamp'>): ScanLogEntry {
    const log: ScanLogEntry = {
      id: makeId('log'),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.state.scanLogs.unshift(log);
    if (this.state.scanLogs.length > 100) {
      this.state.scanLogs = this.state.scanLogs.slice(0, 100);
    }
    return log;
  }

  addScanLog(entry: Omit<ScanLogEntry, 'id' | 'timestamp'>): ScanLogEntry {
    const log = this.pushScanLog(entry);
    this.persist();
    return log;
  }

  getReceipt(id: string) {
    return structuredClone(this.state.scanReceipts?.find((r) => r.operationId === id));
  }

  recordReceipt(receipt: ScanReceipt) {
    if (!this.inTransaction) throw new Error('回执与入库必须同时保存');
    this.state.scanReceipts = [receipt, ...(this.state.scanReceipts ?? [])].slice(0, 2000);
  }

  getSpecInventorySummary(specId: string): {
    totalCount: number;
    activeCount: number;
    unopenedCount: number;
    openedCount: number;
    inAmsCount: number;
    totalRemainingG: number;
    locations: string[];
  } {
    const spools = this.state.spools.filter((s) => !s.sample && s.specId === specId);
    let unopenedCount = 0;
    let openedCount = 0;
    let inAmsCount = 0;
    let totalRemainingG = 0;
    const locSet = new Set<string>();

    for (const sp of spools) {
      if (sp.status === 'unopened') unopenedCount++;
      else if (sp.status === 'opened') openedCount++;
      else if (sp.status === 'in_ams') inAmsCount++;

      if (sp.status !== 'empty') {
        totalRemainingG += sp.remainingG;
        if (sp.location)
          locSet.add(
            sp.externalFeed?.sourceLocation ? sp.location + '（' + sourceOf(sp) + '供料）' : sp.location,
          );
      }
    }

    return {
      totalCount: spools.length,
      activeCount: unopenedCount + openedCount + inAmsCount,
      unopenedCount,
      openedCount,
      inAmsCount,
      totalRemainingG,
      locations: Array.from(locSet),
    };
  }

  isGenericOrNonBambuTray(
    tray: Pick<AmsTrayInfo, 'hasValidUuid' | 'trayInfoIdx' | 'traySubBrands'>,
  ): boolean {
    if (tray.hasValidUuid) return false;
    return !tray.trayInfoIdx || tray.trayInfoIdx.endsWith('99') || /generic/i.test(tray.traySubBrands || '');
  }

  matchAmsTrayToSpec(
    tray: Pick<AmsTrayInfo, 'trayInfoIdx' | 'traySubBrands' | 'trayType' | 'trayColorHex'> & {
      hasValidUuid?: boolean;
      colorReported?: boolean;
    },
  ): FilamentSpec | undefined {
    if (tray.colorReported === false || !isValidHex(tray.trayColorHex)) return;
    const cleanHex = normalizeHex(tray.trayColorHex);
    const isGeneric = this.isGenericOrNonBambuTray({
      hasValidUuid: Boolean(tray.hasValidUuid),
      trayInfoIdx: tray.trayInfoIdx,
      traySubBrands: tray.traySubBrands,
    });

    // Guard: non-RFID Generic/third-party slots must NEVER falsely match official Bambu Lab specs
    if (isGeneric) {
      const targetMat = (tray.trayType || '').toUpperCase();
      // 内置的第三方目录很大，只有库存里真有这款料时才拿来对应，不然会随便认成某个牌子
      const stocked = new Set(
        this.state.spools.filter((sp) => !sp.sample && sp.status !== 'empty').map((sp) => sp.specId),
      );
      const customCandidates = this.state.specs.filter(
        (s) =>
          fitsBambu(s) &&
          s.brandId !== 'bambu-lab' &&
          stocked.has(s.id) &&
          (!targetMat || s.material.toUpperCase() === targetMat),
      );
      // 无 RFID 时，仅在附近只有一种有货规格时给出匹配，避免多品牌相似色串卷。
      const close = customCandidates.filter((spec) => colorDistanceLab(spec.colorHex, cleanHex) <= 20);
      return close.length === 1 ? close[0] : undefined;
    }

    const normalizeSeries = (s: string) =>
      s
        .toLowerCase()
        .replace(/^bambu\s+/i, '')
        .replace(/[\s\-_]+/g, '');

    if (!this.getBrandById('bambu-lab')) return;
    const series = normalizeSeries(tray.traySubBrands);
    if (!tray.trayInfoIdx && !series) return;
    const pool = this.state.specs.filter((spec) => fitsBambu(spec) && spec.brandId === 'bambu-lab');
    const codeMatches = tray.trayInfoIdx ? pool.filter((s) => s.extra?.filaId === tray.trayInfoIdx) : [];
    const named = series ? pool.filter((s) => normalizeSeries(s.series) === series) : [];
    if (tray.trayInfoIdx && codeMatches.length === 0) return;
    const candidates = codeMatches.length
      ? codeMatches.filter((s) => !named.length || named.includes(s))
      : named;
    // 接近占位灰、同色不同系列和几乎同距的候选都需要用户确认。
    const ranked = candidates
      .filter((s) => !tray.trayType || tray.trayType.toUpperCase().startsWith(s.material.toUpperCase()))
      .map((spec) => ({ spec, d: colorDistanceLab(spec.colorHex, cleanHex) }))
      .sort((a, b) => a.d - b.d);
    if (!ranked.length || ranked[0].d > 8 || (ranked[1] && ranked[1].d - ranked[0].d < 3)) return;
    return ranked[0].spec;
  }

  private occupant(location: string, except?: string) {
    return this.state.spools.find((s) => s.id !== except && s.status === 'in_ams' && s.location === location);
  }

  /** 换卷与旧卷去向一次写盘。桌面、拖动和手机用相同的并发检查。 */
  moveSpool(move: SpoolMove, statuses: PrinterLiveStatus[] = []): DatabaseSchema {
    move = moveInput(move);
    const { spoolId, location, sourceLocation, returnTo } = move;
    const { spools, settings } = this.state;
    const target = spools.find((s) => s.id === spoolId);
    if (!target || target.updatedAt !== move.updatedAt) throw new Error('这卷料已变更，请重新选择');
    const shelves = storageLocations(settings.locations);
    const slot = parseSlot(location);
    const ext = externalPrinter(location);
    const no = ext ?? slot?.printerNo;
    const machine = !!ext || !!slot;
    if (machine) {
      if (target.sample && !demoFeedsAllowed(this.state)) throw new Error('示例不能登记到实际设备');
      if (
        !no ||
        settings.reservedPrinters?.some((p) => p.printerNo === no) ||
        ((ext || no > 1) && !printerProfiles(settings).some((p) => p.printerNo === no)) ||
        (slot && (slot.amsId < 0 || slot.trayId < 0 || slot.trayId > 3 || slotName(slot) !== location))
      ) {
        throw new Error('请选择有效的供料位置');
      }
      if (!fitsBambu(this.getSpecById(target.specId))) throw new Error('当前打印机仅支持 1.75 mm 线径');
      const warning = slot && amsWarning(this.getSpecById(target.specId));
      if (warning && move.confirmAmsRisk !== true) throw new Error(warning);
      if (target.status === 'empty' || target.remainingG <= 0) throw new Error('这卷料已用完，请先核对余量');
    } else if (!shelves.includes(location)) throw new Error('收纳位置已变更，请重新选择');
    if (
      sourceLocation !== undefined &&
      (!ext || sourceLocation === '未分配' || !shelves.includes(sourceLocation))
    ) {
      throw new Error('请选择有效的外部供料位置');
    }
    const old = machine ? this.occupant(location, spoolId) : undefined;
    if (old?.id !== move.replaceId) throw new Error('料架上的耗材已变更，请重新核对');
    if (old && returnTo !== undefined && !shelves.includes(returnTo))
      throw new Error('请选择换下的耗材放在哪里');
    if (target.location === location && target.externalFeed?.sourceLocation === sourceLocation)
      return this.getState();

    if (slot) {
      slot.bindingId = makeId('mount');
      const live = liveTray(statuses, slot);
      const previousUuid = live?.hasValidUuid
        ? live.trayUuid
        : (old?.amsSlot?.manual?.previousUuid ?? old?.trayUuid);
      slot.manual = {
        previousUuid: previousUuid !== target.trayUuid ? previousUuid : undefined,
        waitingForLoad: !!live && !live.trayType && !live.unidentified,
      };
    }
    const now = this.editTime();
    const next = spools.map((s): SpoolItem => {
      if (s === old)
        return {
          ...s,
          status: s.remainingG ? 'opened' : 'empty',
          location: returnTo ?? returnLocationFor(s, shelves),
          returnLocation: undefined,
          amsSlot: undefined,
          externalFeed: undefined,
          updatedAt: now,
        };
      if (s !== target) return s;
      return {
        ...s,
        location,
        updatedAt: now,
        returnLocation: machine ? (sourceLocation ?? returnLocationFor(s, shelves)) : undefined,
        status: machine ? 'in_ams' : s.status === 'in_ams' ? (s.remainingG ? 'opened' : 'empty') : s.status,
        openedAt: machine ? (s.openedAt ?? now.slice(0, 10)) : s.openedAt,
        amsSlot: slot,
        externalFeed: ext ? { printerNo: ext, bindingId: makeId('feed'), sourceLocation } : undefined,
      };
    });
    const locations =
      slot && !settings.locations.includes(location) ? [...settings.locations, location] : settings.locations;
    this.persist({ ...this.state, spools: next, settings: { ...settings, locations } });
    return this.getState();
  }

  undoMove(changes: Array<{ before: SpoolItem; updatedAt: string }>): DatabaseSchema {
    const now = this.editTime();
    const next = [...this.state.spools];
    for (const { before, updatedAt } of changes) {
      const i = next.findIndex((s) => s.id === before.id);
      if (i < 0 || next[i].updatedAt !== updatedAt) throw new Error('耗材已变更，无法撤销上次移动');
      next[i] = {
        ...next[i],
        location: before.location,
        status: before.status,
        openedAt: before.openedAt,
        returnLocation:
          before.status === 'in_ams' ? returnLocationFor(before, this.state.settings.locations) : undefined,
        amsSlot: before.amsSlot,
        updatedAt: now,
        externalFeed: before.externalFeed ? { ...before.externalFeed, bindingId: makeId('feed') } : undefined,
      };
    }
    const mounted = next.filter((s) => s.status === 'in_ams').map((s) => s.location);
    if (new Set(mounted).size !== mounted.length) throw new Error('原位置已被占用，请重新选择');
    this.persist({ ...this.state, spools: next });
    return this.getState();
  }

  // 兼容原有 AMS 接口，新的交互均调用 moveSpool。
  assignSpoolToAmsSlot(
    spoolId: string,
    slotLabel: string,
    statuses: PrinterLiveStatus[] = [],
  ): DatabaseSchema {
    const slot = parseSlot(slotLabel);
    if (!slot) throw new Error('请选择有效的 AMS 槽位');
    const location = slotName(slot);
    const target = this.state.spools.find((s) => s.id === spoolId);
    if (!target) throw new Error('这卷料已经被删掉了，刷新后再试');
    return this.moveSpool(
      { spoolId, updatedAt: target.updatedAt, location, replaceId: this.occupant(location, spoolId)?.id },
      statuses,
    );
  }

  findSpoolByTrayUuid(trayUuid: string): SpoolItem | undefined {
    if (!trayUuid) return undefined;
    return this.state.spools.find((sp) => !sp.sample && sp.trayUuid === trayUuid);
  }

  syncAmsTrays(
    trays: AmsTrayInfo[],
    options: { autoCreateMissing: boolean; printerNo?: number; reportedSlots?: Slot[] },
  ): { summary: AmsSyncSummary; state: DatabaseSchema; changed: boolean } {
    const now = this.editTime();
    const printerNo = options.printerNo ?? 1;
    const activeAmsSpoolIds = new Set<string>();
    const locationSet = new Set(this.state.settings.locations);

    let updatedCount = 0;
    let createdCount = 0;
    let unloadedCount = 0;
    let skippedCount = 0;
    let changed = false;

    const tags = new Map<string, number>();
    for (const t of trays) if (t.hasValidUuid) tags.set(t.trayUuid, (tags.get(t.trayUuid) ?? 0) + 1);
    for (const raw of trays) {
      if (!raw.trayType || raw.isExternal) continue;
      const slot = { printerNo, amsId: raw.amsId, trayId: raw.trayId };
      const tray = { ...raw, slotLabel: slotName(slot) };
      if (!locationSet.has(tray.slotLabel)) {
        this.state.settings.locations.push(tray.slotLabel);
        locationSet.add(tray.slotLabel);
        changed = true;
      }

      const registered = this.state.spools.find((sp) => sameSlot(sp, slot));
      const review = (reason: string) => {
        skippedCount++;
        if (registered) activeAmsSpoolIds.add(registered.id);
        if (
          this.addReview({
            kind: 'rfid',
            printerNo,
            slotLabel: tray.slotLabel,
            trayUuid: tray.trayUuid,
            reason,
          })
        )
          changed = true;
      };
      if (registered?.sample) {
        review('当前槽位是示例，请先清掉示例，再同步实际料卷');
        continue;
      }
      if (tray.hasValidUuid && (!isValidRfidUuid(tray.trayUuid) || tags.get(tray.trayUuid) !== 1)) {
        review('标签编号异常或同时出现在多个槽位，未改变原绑定');
        continue;
      }
      if (registered?.amsSlot?.manual?.waitingForLoad) {
        delete registered.amsSlot.manual.waitingForLoad;
        changed = true;
      }
      if (registered && keepManualRoll(registered, tray)) {
        // 不把旧标签、旧卷余量或以前的自动匹配套到用户刚选的卷上。
        activeAmsSpoolIds.add(registered.id);
        continue;
      }
      // 1st priority: match existing spool by RFID tray_uuid
      let spool = tray.hasValidUuid ? this.findSpoolByTrayUuid(tray.trayUuid) : undefined;
      if (
        spool &&
        (spool.externalFeed ||
          (spoolSlot(spool)?.printerNo ?? printerNo) !== printerNo ||
          activeAmsSpoolIds.has(spool.id) ||
          !fitsBambu(this.getSpecById(spool.specId)))
      ) {
        review('同一标签已绑定其他位置，或线径与打印机不符');
        continue;
      }
      if (spool && tray.weightG > 0 && tray.weightG !== spool.initialWeightG) {
        review('标签净重与已登记的初始净重不同，请核对实物');
        continue;
      }
      const isGeneric = this.isGenericOrNonBambuTray(tray);
      // 仅手填的设备材质和颜色无法证明是哪一卷，不自动拿货架上的料填槽。
      const matchedSpec = tray.hasValidUuid ? this.matchAmsTrayToSpec(tray) : undefined;

      const warning = amsWarning(spool ? this.getSpecById(spool.specId) : matchedSpec);
      if (warning && (!spool || !sameSlot(spool, slot))) {
        review(warning + ' 未自动关联，请核对后手动登记。');
        continue;
      }
      if (!spool && tray.hasValidUuid) {
        if (!matchedSpec) {
          review('新标签的系列或颜色不完整，或有多个相近款式，请核对实物');
          continue;
        }
        if (!Number.isSafeInteger(tray.weightG) || tray.weightG < 50 || tray.weightG > 10000) {
          review('设备没有报出可靠的净重，请核对料卷包装');
          continue;
        }
      }

      // 2nd priority (preserve manual slot association for non-RFID spools while slot stays occupied)
      if (!spool && !tray.hasValidUuid) {
        spool = this.state.spools.find(
          (sp) =>
            !sp.sample &&
            sameSlot(sp, slot) &&
            fitsBambu(this.getSpecById(sp.specId)) &&
            !activeAmsSpoolIds.has(sp.id) &&
            !sp.trayUuid,
        );
      }

      // 3rd priority: match an available spool of the same spec without a conflicting UUID
      if (!spool && matchedSpec) {
        // 余量明显不满的 RFID 料是早就拆封的旧卷，不能拿货架上未拆封的同色卷去顶
        const isUsedRoll = tray.hasValidUuid && tray.remainPct >= 0 && tray.remainPct < 90;
        const candidates = this.state.spools.filter(
          (sp) =>
            !sp.sample &&
            sp.specId === matchedSpec.id &&
            (sp.status !== 'in_ams' || sameSlot(sp, slot)) &&
            sp.status !== 'empty' &&
            !(isUsedRoll && sp.status === 'unopened') &&
            !activeAmsSpoolIds.has(sp.id) &&
            (!sp.trayUuid || (tray.hasValidUuid && sp.trayUuid === tray.trayUuid)),
        );
        const sameWeight = candidates.filter((s) => s.initialWeightG === tray.weightG);
        const slotRoll = sameWeight.find((s) => sameSlot(s, slot));
        if (!slotRoll && (sameWeight.length > 1 || (candidates.length > 0 && !sameWeight.length))) {
          review(
            sameWeight.length > 1
              ? '库存有多卷同款，请指定实际料卷'
              : '同款库存的净重与标签不同，未绑定或新建',
          );
          continue;
        }
        spool = slotRoll ?? sameWeight[0];
      }

      if (spool) {
        activeAmsSpoolIds.add(spool.id);
        // 更新设备估算不能冒充一次换卷，也不能用重复上报覆盖人工校正。
        const reading = tray.hasValidUuid ? readAmsWeight(spool, tray.remainPct, now) : undefined;
        const nextUuid = tray.hasValidUuid ? tray.trayUuid : spool.trayUuid;
        const bindingChanged =
          spool.status !== 'in_ams' ||
          spool.location !== tray.slotLabel ||
          !!spool.amsSlot?.manual ||
          spool.trayUuid !== nextUuid;

        if (bindingChanged || reading) {
          if (spool.status !== 'in_ams')
            spool.returnLocation = returnLocationFor(spool, this.state.settings.locations);
          spool.status = 'in_ams';
          spool.location = tray.slotLabel;
          if (bindingChanged) spool.amsSlot = { ...slot, bindingId: makeId('mount') };
          spool.trayUuid = nextUuid;
          if (reading) Object.assign(spool, reading);
          spool.openedAt = spool.openedAt ?? now.slice(0, 10);
          spool.updatedAt = now;
          updatedCount++;
          changed = true;
        }
      } else if (matchedSpec && options.autoCreateMissing && !isGeneric && tray.hasValidUuid) {
        const initialWeightG = tray.weightG > 0 ? tray.weightG : matchedSpec.netWeightG;
        const ams = amsEstimate(tray.remainPct, initialWeightG, now);
        const remainingG = ams?.grams ?? initialWeightG;
        const created: SpoolItem = {
          id: makeId('spool'),
          specId: matchedSpec.id,
          status: 'in_ams',
          format: 'spool',
          remainingG,
          weightRecord: ams ? { source: 'ams', at: now, ams } : { source: 'initial', at: now },
          initialWeightG,
          location: tray.slotLabel,
          amsSlot: { ...slot, bindingId: makeId('mount') },
          trayUuid: tray.hasValidUuid ? tray.trayUuid : undefined,
          purchasedAt: now.slice(0, 10),
          openedAt: now.slice(0, 10),
          notes: '由 AMS 自动同步建档',
          createdAt: now,
          updatedAt: now,
        };
        this.state.spools.unshift(created);
        activeAmsSpoolIds.add(created.id);
        createdCount++;
        changed = true;
      } else {
        skippedCount++;
      }
    }

    // Unload detection: spools previously in AMS slots that are no longer present
    for (const sp of this.state.spools) {
      if (
        !sp.sample &&
        sp.status === 'in_ams' &&
        spoolSlot(sp)?.printerNo === printerNo &&
        (!options.reportedSlots || options.reportedSlots.some((slot) => sameSlot(sp, slot))) &&
        !sp.amsSlot?.manual?.waitingForLoad &&
        !activeAmsSpoolIds.has(sp.id)
      ) {
        sp.location = returnLocationFor(sp, this.state.settings.locations);
        sp.returnLocation = undefined;
        sp.status = sp.remainingG ? 'opened' : 'empty';
        sp.updatedAt = now;
        sp.amsSlot = undefined;
        // Intentionally preserve sp.remainingG and sp.trayUuid!
        unloadedCount++;
        changed = true;
      }
    }

    if (changed) {
      this.persist();
    }

    return {
      summary: { updatedCount, createdCount, unloadedCount, skippedCount },
      state: this.getState(),
      changed,
    };
  }

  private addReview(input: Omit<InventoryReview, 'id' | 'observedAt' | 'resolvedAt'>) {
    const previous = this.state.reviews ?? [];
    if (
      previous.some(
        (r) =>
          r.printerNo === input.printerNo &&
          r.kind === input.kind &&
          (r.kind === 'print'
            ? r.jobKey === input.jobKey
            : r.slotLabel === input.slotLabel && r.trayUuid === input.trayUuid && r.reason === input.reason),
      )
    )
      return false;
    this.state.reviews = [
      { ...input, id: makeId('review'), observedAt: new Date().toISOString() },
      ...previous,
    ];
    return true;
  }

  recordPrintReview(
    input: Pick<InventoryReview, 'printerNo' | 'jobKey' | 'subtaskName' | 'reason' | 'sourceFile' | 'plate'>,
  ) {
    if (!this.addReview({ ...input, kind: 'print' })) return false;
    this.persist();
    return true;
  }

  resolveReview(id: string, input: WeighedSpool | WeighedSpool[] = []) {
    const review = this.state.reviews?.find((r) => r.id === id);
    if (!review || review.resolvedAt) throw new Error('此记录已核对或已失效，请刷新');
    const weights = Array.isArray(input) ? input : [input];
    if (weights.length) {
      this.verifyVersions(weights);
      const rolls = new Map(this.state.spools.map((s) => [s.id, s]));
      // 先验证所有称重，再一次性更新。对话框等待期间可能发生新一轮同步。
      const adjustments = weights.map(({ id, remainingG }) => {
        const roll = rolls.get(id)!;
        if (roll.sample) throw new Error('示例不能用于核对设备余量');
        if (!Number.isSafeInteger(remainingG) || remainingG < 0 || remainingG > roll.initialWeightG) {
          throw new Error('请填写从 0 到初始净重之间的整数克数');
        }
        return {
          spoolId: id,
          specId: roll.specId,
          location: roll.location,
          beforeG: roll.remainingG,
          afterG: remainingG,
        };
      });
      const now = this.editTime();
      for (const change of adjustments) {
        const roll = rolls.get(change.spoolId)!;
        roll.weightRecord = manualWeight(roll, change.afterG, now, true);
        roll.remainingG = change.afterG;
        roll.updatedAt = now;
        if (roll.status !== 'in_ams') {
          roll.status = roll.remainingG === 0 ? 'empty' : 'opened';
          roll.openedAt ??= now.slice(0, 10);
        }
      }
      review.adjustments = adjustments;
    }
    review.resolvedAt = new Date().toISOString();
    this.persist();
    return this.getState();
  }

  hasReview(jobKey: string, printerNo: number) {
    return (
      this.state.reviews?.some(
        (r) => r.kind === 'print' && r.printerNo === printerNo && r.jobKey === jobKey,
      ) ?? false
    );
  }

  hasProcessedJob(jobKey: string, printerNo = 1) {
    return (
      this.hasReview(jobKey, printerNo) ||
      this.hasPrintDeduction(jobKey, printerNo) ||
      !!this.state.processedJobs?.some((j) => j.printerNo === printerNo && j.jobKey === jobKey)
    );
  }

  hasPrintDeduction(jobKey: string, printerNo = 1): boolean {
    return (this.state.printDeductions ?? []).some(
      (r) => (r.printerNo ?? 1) === printerNo && r.jobKey === jobKey,
    );
  }

  deductThirdPartyPrintUsage(params: PrintUsage): {
    changed: boolean;
    record?: PrintDeductionRecord;
    state: DatabaseSchema;
  } {
    const plan =
      params.jobKey.trim() && !this.hasProcessedJob(params.jobKey, params.printerNo)
        ? planDeduction(this.state, params, this.editTime())
        : undefined;
    if (!plan) return { changed: false, state: this.getState() };
    this.persist(plan.next);
    return { changed: true, record: plan.record, state: this.getState() };
  }

  seedSampleData(): DatabaseSchema {
    if (this.state.spools.some((s) => s.sample)) return this.getState();
    const spools = sampleRolls(this.state, this.editTime());
    if (!spools.length) throw new Error('当前目录没有可用的示例色卡');
    this.persist({ ...this.state, spools: [...spools, ...this.state.spools] });
    return this.getState();
  }

  /**
   * 用户在确认页点了“入库”：找到或新建对应的颜色，入库，并记住这种标签。
   * 目录里有的颜色直接用目录的，不重复建。
   */
  confirmLabel(input: LabelConfirmInput, label?: { raw: LabelRaw; words: string[] }) {
    const { next, spec, spools } = prepareLabelStock(this.state, input, label, this.editTime());
    this.persist(next);
    return { spec: structuredClone(spec), spools: structuredClone(spools) };
  }

  /** 按标签上的净重入库；0.5 kg 的小卷不会被当成 1 kg */
  stockRolls(spec: FilamentSpec, format: SpoolFormat, weightG: number, count = 1): SpoolItem[] {
    const now = this.editTime();
    const grams = Math.max(50, Math.min(10000, Math.round(weightG) || spec.netWeightG));
    const created = Array.from({ length: Math.max(1, Math.min(50, count)) }, (): SpoolItem => ({
      id: makeId('spool'),
      specId: spec.id,
      status: 'unopened',
      format,
      remainingG: grams,
      weightRecord: { source: 'initial', at: now },
      initialWeightG: grams,
      location: this.state.settings.defaultScanLocation ?? '未分配',
      purchasedAt: now.slice(0, 10),
      createdAt: now,
      updatedAt: now,
    }));
    this.state.spools.unshift(...created);
    this.persist();
    return created;
  }

  touchLabelMemory(id: string): void {
    const list = this.state.labelMemory ?? [];
    const old = list.find((m) => m.id === id);
    if (!old) return;
    const updated: LabelMemory = {
      ...old,
      uses: (old.uses ?? 0) + 1,
      at: new Date().toISOString(),
    };
    this.state.labelMemory = [updated, ...list.filter((m) => m.id !== id)];
    this.persist();
  }

  clearLabelMemory(): DatabaseSchema {
    this.state.labelMemory = [];
    this.persist();
    return this.getState();
  }

  removeSpools(ids: string[]): DatabaseSchema {
    const drop = new Set(ids);
    this.state.spools = this.state.spools.filter((s) => !drop.has(s.id));
    this.persist();
    return this.getState();
  }

  clearSampleData(): DatabaseSchema {
    this.state.spools = this.state.spools.filter((sp) => !sp.sample);
    this.persist();
    return this.getState();
  }

  /** 备份只含用户数据；访问码能控制打印机，不写进可能被转发的文件 */
  exportJson(): string {
    const { scanReceipts: _localReceipts, ...data } = toUserData(this.state);
    return JSON.stringify(
      {
        app: 'BambuMan',
        exportedAt: new Date().toISOString(),
        ...data,
        settings: withoutCredentials(data.settings),
      },
      null,
      2,
    );
  }

  /** 待确认的副本只存在于主进程，与读取时的库存版本绑定。 */
  prepareRestore(jsonString: string) {
    const raw = validateBackup(JSON.parse(jsonString));
    for (const roll of raw.spools) {
      checkWeight(roll.remainingG, roll.initialWeightG);
      if (roll.status === 'empty' && roll.remainingG > 0) throw new Error('已用完的料卷仍有余量，请核对备份');
    }
    const next = assemble(raw);
    validateReferences(next, raw.schemaVersion === 2 ? raw.barcodes : {});
    restorePrinterNumbers(next, this.state.settings);
    validateReferences(next);
    const revision = this.revision;
    const snapshot = 'before-restore-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex') + '.json';
    return {
      before: restoreCounts(this.state),
      after: restoreCounts(next),
      exportedAt: raw.exportedAt,
      version: raw.schemaVersion,
      snapshot,
      apply: () => {
        if (revision !== this.revision) throw new Error('预览后库存已变更，请重新选择备份并核对');
        this.persist(next, snapshot);
        return { ok: true, state: this.getState(), snapshot };
      },
    };
  }

  prepareCatalog(jsonString: string) {
    const { incomingBrands, incomingSpecs } = readCatalog(JSON.parse(jsonString));
    const revision = this.revision;
    const { brands, specs } = this.state;
    const knownBrands = new Set(brands.map((b) => b.id));
    const knownSpecs = new Set(specs.map((s) => s.id));
    const newBrands: Brand[] = [];
    const newSpecs: FilamentSpec[] = [];
    for (const b of incomingBrands) {
      this.checkRemovedBrand(b.id, b.name, b.shortName ?? '');
      if (knownBrands.has(b.id)) continue;
      if (
        brands.some((x) => codeKey(x.name) === codeKey(b.name)) ||
        newBrands.some((x) => codeKey(x.name) === codeKey(b.name))
      ) {
        throw new Error('有同名品牌使用不同编号，请核对后导入');
      }
      newBrands.push({
        ...b,
        name: b.name.trim(),
        shortName: b.shortName?.trim() || b.name.trim(),
        defaultSpoolTareG: b.defaultSpoolTareG ?? 200,
        isBuiltin: false,
      });
      knownBrands.add(b.id);
    }
    for (const item of incomingSpecs) {
      this.checkRemovedBrand(item.brandId);
      if (knownSpecs.has(item.id)) continue;
      if (!knownBrands.has(item.brandId)) throw new Error('色卡缺少对应品牌，请先添加品牌或补全色卡包');
      const spec: FilamentSpec = {
        ...item,
        material: item.material,
        finish: item.finish as FilamentFinish | undefined,
        netWeightG: item.netWeightG ?? 1000,
        barcodes: item.barcodes?.map((b) => b.trim()) ?? [],
        amsCompatible: fitsBambu(item) && item.amsCompatible === true,
        isBuiltin: false,
      };
      if (spec.finish && !VALID_FINISHES.has(spec.finish)) throw new Error('请检查色卡的表面效果');
      newSpecs.push(spec);
      knownSpecs.add(item.id);
    }
    const next = { ...this.state, brands: [...brands, ...newBrands], specs: [...specs, ...newSpecs] };
    validateReferences(next);
    const addedBrands = newBrands.length;
    const addedSpecs = newSpecs.length;
    const skipped = incomingBrands.length + incomingSpecs.length - addedBrands - addedSpecs;
    return {
      addedBrands,
      addedSpecs,
      skipped,
      apply: () => {
        if (revision !== this.revision) throw new Error('预览后目录或库存已变更，请重新选择色卡包');
        if (addedBrands || addedSpecs) this.persist(next);
        return { ok: true, addedBrands, addedSpecs, state: this.getState() };
      },
    };
  }

  importJson(
    jsonString: string,
    mode: 'replace' | 'merge_catalog',
  ): { ok: boolean; addedSpecs?: number; addedBrands?: number; error?: string; state: DatabaseSchema } {
    try {
      if (mode === 'replace') return this.prepareRestore(jsonString).apply();
      if (mode === 'merge_catalog') return this.prepareCatalog(jsonString).apply();
      throw new Error('未知的导入方式');
    } catch (err) {
      const message =
        err instanceof Error && !(err instanceof SyntaxError)
          ? err.message
          : '文件无法读取，请核对后重新选择';
      return { ok: false, error: message, state: this.getState() };
    }
  }
}
