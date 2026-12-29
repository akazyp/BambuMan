import type { PrinterVault } from './printerVault';
import { BambuPrinterService, type BambuPrinterServiceOptions } from './bambuMqtt';
import { identifyPrinter } from './printerDiscovery';
import { printerProfiles, serialKey, type PrinterProfile } from '../src/shared/printers';
import type { PrinterConfig, PrinterIdentity, PrinterLiveStatus } from '../src/shared/types';

/** 主窗口和后台各自持有一组连接，沿用桌面与后台互斥锁。所有设备共用一个库存写入者。 */
export class PrinterFleet {
  private services = new Map<number, BambuPrinterService>();
  private paused = new Set<number>();
  private pending = new Map<number, BambuPrinterService>();
  private epoch = 0;
  private unavailable = new Map<number, PrinterLiveStatus>();
  private intents = new Map<number, number>();
  constructor(private options: BambuPrinterServiceOptions & { vault?: PrinterVault }) {}
  private invalidate(no: number) {
    this.intents.set(no, (this.intents.get(no) ?? 0) + 1);
    this.unavailable.delete(no);
  }

  private service(no: number) {
    let service = this.services.get(no);
    if (!service) {
      service = new BambuPrinterService({
        ...this.options,
        autoReconnect: true,
        onLog: (level, msg) => this.options.onLog?.(level, no + '号机 · ' + msg),
      });
      this.services.set(no, service);
    }
    return service;
  }

  private profiles() {
    return printerProfiles(this.options.db.getSettings());
  }
  getStatus(no = 1): PrinterLiveStatus {
    return (
      this.unavailable.get(no) ??
      this.services.get(no)?.getStatus() ?? { printerNo: no, connectionState: 'disconnected', amsUnits: [] }
    );
  }
  getStatuses() {
    return this.profiles().map((p) => this.getStatus(p.printerNo));
  }
  private start(profile: PrinterProfile, identity?: PrinterIdentity | null) {
    this.paused.delete(profile.printerNo);
    return this.service(profile.printerNo).connect(profile, undefined, { skipPersistConfig: true, identity });
  }
  async connect(input: PrinterConfig) {
    const epoch = this.epoch;
    const { db, vault } = this.options;
    const existing = this.profiles().find(
      (p) => p.printerNo === input.printerNo && serialKey(p.serial) === serialKey(input.serial),
    );
    // 不接受来自渲染进程的密文。仅已配对的同序列号设备允许沿用本机保存的访问码。
    const { protectedAccessCode, hasAccessCode, ...config } = input;
    const before = JSON.stringify(existing);
    const requestedNo = existing?.printerNo ?? input.printerNo;
    if (requestedNo) this.invalidate(requestedNo);
    const intent = requestedNo && this.intents.get(requestedNo);
    if (vault && !config.accessCode.trim() && existing)
      config.accessCode = (await vault.unlock(existing)).accessCode;
    // 先核对新地址，遇到不同设备时保留原配置和正在工作的连接。
    const identity = await identifyPrinter(config.ip.trim());
    if (this.epoch !== epoch) throw new Error('连接已取消');
    const proposed = db.preparePrinter(config, identity);
    const protectedProfile = vault ? await vault.protect(proposed) : proposed;
    if (this.epoch !== epoch || (requestedNo && intent !== this.intents.get(requestedNo)))
      throw new Error('连接已取消');
    if (existing && before !== JSON.stringify(this.profiles().find((p) => p.printerNo === requestedNo))) {
      throw new Error('打印机配置已变更，请重新连接');
    }
    const no = proposed.printerNo;
    const saved = this.profiles().find((p) => p.printerNo === no);
    if (saved && serialKey(saved.serial) !== proposed.serial) throw new Error('设备编号已变更，请重新连接');
    this.invalidate(no);
    const previous = JSON.stringify(saved);
    this.pending.get(no)?.disconnect(true);
    const candidate = new BambuPrinterService({
      ...this.options,
      autoReconnect: true,
      onEvent: (event) => {
        if (this.services.get(no) === candidate) this.options.onEvent(event);
      },
      onLog: (level, msg) => this.options.onLog?.(level, no + '号机 · ' + msg),
    });
    this.pending.set(no, candidate);
    try {
      const status = await candidate.connect(proposed, undefined, {
        skipPersistConfig: true,
        identity: !identity && saved?.ip === proposed.ip ? undefined : identity,
        authenticated: (ip, device) => {
          const current = this.profiles().find((p) => p.printerNo === no);
          if (
            this.epoch !== epoch ||
            this.pending.get(no) !== candidate ||
            previous !== JSON.stringify(current) ||
            db.preparePrinter({ ...config, ip }, device).printerNo !== no
          )
            throw new Error('连接期间配置已变化，请重新连接');
          const profile = db.savePrinter({ ...protectedProfile, printerNo: config.printerNo, ip }, device);
          this.services.get(no)?.disconnect(true);
          this.services.set(no, candidate);
          this.paused.delete(no);
          return { ...profile, accessCode: proposed.accessCode };
        },
      });
      if (status.connectionState !== 'connected') {
        return { ...status, printerNo: no, error: status.error || '未连接，原打印机配置保持不变' };
      }
      return status;
    } finally {
      if (this.pending.get(no) === candidate) this.pending.delete(no);
      if (this.services.get(no) !== candidate) candidate.disconnect(true);
    }
  }
  // 还原成功后丢弃旧任务绑定、在途请求和设备缓存，维持手动连接/暂停的意图。
  restartAfterRestore() {
    const active = new Set([...this.services.keys()].filter((no) => !this.paused.has(no)));
    this.stop();
    for (const status of this.getStatuses()) this.options.onEvent({ type: 'printer_status', status });
    return this.startSaved(false, active);
  }
  startSaved(background = false, resumeOnly?: ReadonlySet<number>) {
    const profiles = this.profiles();
    const jobs = profiles.filter(
      (p) =>
        p.ip &&
        p.serial &&
        (p.accessCode || (p.protectedAccessCode && this.options.vault)) &&
        profiles.filter((other) => serialKey(other.serial) === serialKey(p.serial)).length === 1 &&
        (background
          ? p.autoSyncToInventory || p.autoDeductThirdPartyOnFinish !== false
          : (resumeOnly?.has(p.printerNo) ?? p.autoConnect)),
    );
    const epoch = this.epoch;
    return Promise.all(
      jobs.map(async (profile) => {
        const no = profile.printerNo;
        this.invalidate(no);
        const intent = this.intents.get(no);
        const current = () =>
          epoch === this.epoch &&
          intent === this.intents.get(no) &&
          JSON.stringify(profile) === JSON.stringify(this.profiles().find((p) => p.printerNo === no));
        if (!this.options.vault) return this.start(profile);
        try {
          const vault = this.options.vault;
          const { accessCode, rotate } = await vault.unlock(profile);
          const renewed = rotate ? await vault.protect({ ...profile, accessCode }) : undefined;
          if (!current()) return this.getStatus(no);
          const stored = renewed ? this.options.db.savePrinter(renewed) : profile;
          return this.start({ ...stored, accessCode });
        } catch {
          if (current()) {
            const status: PrinterLiveStatus = {
              connectionState: 'error',
              printerNo: no,
              amsUnits: [],
              error: '无法读取访问码，请先解锁钥匙串或重新填写访问码',
            };
            this.unavailable.set(no, status);
            this.options.onEvent({ type: 'printer_status', status });
            this.options.onLog?.('warn', no + '号机 · ' + status.error);
          }
          return this.getStatus(no);
        }
      }),
    );
  }
  disconnect(no = 1) {
    this.invalidate(no);
    this.pending.get(no)?.disconnect(true);
    this.pending.delete(no);
    this.paused.add(no);
    return this.services.get(no)?.disconnect() ?? this.getStatus(no);
  }
  stop() {
    this.epoch++;
    this.unavailable.clear();
    this.intents.clear();
    for (const service of this.pending.values()) service.disconnect(true);
    this.pending.clear();
    for (const service of this.services.values()) service.disconnect(true);
    this.services.clear();
    this.paused.clear();
  }
  retryAfterFocus() {
    for (const [no, service] of this.services) if (!this.paused.has(no)) service.retryAfterFocus();
  }
  reconnectNow() {
    for (const [no, service] of this.services) if (!this.paused.has(no)) service.reconnectNow();
  }
  requestPushAll(no = 1) {
    return this.services.get(no)?.requestPushAll() ?? { ok: false, error: '请先连接这台打印机' };
  }
  syncToInventory(no = 1) {
    const service = this.services.get(no);
    if (!service || service.getStatus().connectionState !== 'connected')
      return { ok: false, error: '请先连接这台打印机' };
    return service.syncToInventory();
  }
  emitStatus() {
    for (const s of this.services.values()) s.emitStatus();
  }
}
