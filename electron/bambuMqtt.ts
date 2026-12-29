import { printerTls } from './printerTls';
import { PrintBindings, printKey, usableTaskId } from './printBindings';
import { taskPlate } from './sliceWeights';
import { discoverSavedPrinter, identifyPrinter, isLocalPrinterIp } from './printerDiscovery';
import { EXTERNAL_TRAY, externalLabel } from '../src/shared/feeds';
import {
  printerProfiles,
  serialKey,
  spoolSlot,
  sameSlot,
  keepManualRoll,
  slotLabel as slotName,
} from '../src/shared/printers';
import tls from 'node:tls';
import { userGuide } from '../src/shared/guidance';
import type {
  AmsSyncSummary,
  AmsTrayInfo,
  AmsUnitInfo,
  DesktopEvent,
  PrinterConfig,
  PrinterIdentity,
  PrinterLiveStatus,
} from '../src/shared/types';
import { fetchSliceInfoFromPrinterFtps } from './bambuFtps';
import type { InventoryDB } from './db';
import { logError } from './log';

// --- Minimal zero-dependency MQTT 3.1.1 packet encoder/decoder ---

function encodeRemainingLength(length: number): Buffer {
  const bytes: number[] = [];
  let x = length;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 0x80;
    bytes.push(encodedByte);
  } while (x > 0);
  return Buffer.from(bytes);
}

function decodeRemainingLength(buf: Buffer, offset: number): { value: number; bytesRead: number } | null {
  let multiplier = 1;
  let value = 0;
  let bytesRead = 0;
  let encodedByte: number;
  do {
    if (offset + bytesRead >= buf.length) return null;
    encodedByte = buf[offset + bytesRead];
    value += (encodedByte & 0x7f) * multiplier;
    multiplier *= 128;
    bytesRead++;
    if (bytesRead > 4) throw new Error('Invalid MQTT remaining length');
  } while ((encodedByte & 0x80) !== 0);
  return { value, bytesRead };
}

function encodeUtf8String(str: string): Buffer {
  const strBuf = Buffer.from(str, 'utf-8');
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(strBuf.length, 0);
  return Buffer.concat([lenBuf, strBuf]);
}

function buildConnectPacket(clientId: string, username: string, password: string): Buffer {
  const protocolName = encodeUtf8String('MQTT');
  const protocolLevel = Buffer.from([0x04]); // MQTT 3.1.1
  const connectFlags = Buffer.from([0xc2]); // CleanSession + Username + Password
  const keepAlive = Buffer.alloc(2);
  keepAlive.writeUInt16BE(45, 0);

  const variableHeader = Buffer.concat([protocolName, protocolLevel, connectFlags, keepAlive]);
  const payload = Buffer.concat([
    encodeUtf8String(clientId),
    encodeUtf8String(username),
    encodeUtf8String(password),
  ]);
  const body = Buffer.concat([variableHeader, payload]);
  return Buffer.concat([Buffer.from([0x10]), encodeRemainingLength(body.length), body]);
}

function buildSubscribePacket(packetId: number, topic: string): Buffer {
  const idBuf = Buffer.alloc(2);
  idBuf.writeUInt16BE(packetId, 0);
  const payload = Buffer.concat([encodeUtf8String(topic), Buffer.from([0x00])]); // QoS 0
  const body = Buffer.concat([idBuf, payload]);
  return Buffer.concat([Buffer.from([0x82]), encodeRemainingLength(body.length), body]);
}

function buildPublishPacket(topic: string, message: string): Buffer {
  const topicBuf = encodeUtf8String(topic);
  const msgBuf = Buffer.from(message, 'utf-8');
  const body = Buffer.concat([topicBuf, msgBuf]);
  return Buffer.concat([Buffer.from([0x30]), encodeRemainingLength(body.length), body]);
}

function buildPubackPacket(packetId: number): Buffer {
  const pkt = Buffer.alloc(4);
  pkt[0] = 0x40;
  pkt[1] = 0x02;
  pkt.writeUInt16BE(packetId, 2);
  return pkt;
}

/** 把系统连接错误换成用户能照着做的提示 */
export function explainConnectError(err: NodeJS.ErrnoException, ip: string): string {
  switch (err.code) {
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'EHOSTDOWN':
    case 'ENETDOWN':
    case 'EACCES':
    case 'EPERM':
      return process.platform === 'darwin'
        ? `无法访问 ${ip}。请检查本地网络权限和打印机连接。`
        : `连不上打印机（${ip}），请检查打印机是否开机、IP 有没有变`;
    case 'ECONNREFUSED':
      return `${ip} 拒绝了连接，请核对打印机屏幕上的 IP 地址是否正确，并确认打印机已开机`;
    case 'ETIMEDOUT':
      return process.platform === 'darwin'
        ? `连接 ${ip} 超时，请检查本地网络权限和打印机所在的网络。`
        : `连接 ${ip} 超时，请检查打印机和电脑是否在同一网络。`;
    case 'ECONNRESET':
    case 'EPIPE':
      return `与打印机（${ip}）的连接意外断开了，请检查网络是否稳定后重新连接`;
    case 'ENOTFOUND':
      return 'IP 地址不对，请核对打印机屏幕上显示的地址';
    default:
      return userGuide(err, 'printer');
  }
}

function isValidUuid(raw?: string): boolean {
  if (!raw) return false;
  const cleaned = raw.trim();
  if (!cleaned) return false;
  if (/^0+$/.test(cleaned.replace(/-/g, ''))) return false;
  return cleaned.length >= 8;
}

function parseHexColor(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '#888888';
  const cleaned = raw.trim().replace(/^#/, '');
  if (cleaned.length >= 6 && /^[0-9a-fA-F]{6}/.test(cleaned)) {
    return `#${cleaned.slice(0, 6).toUpperCase()}`;
  }
  return '#888888';
}

interface RawTrayPayload {
  id?: string | number;
  state?: string | number;
  tray_type?: string;
  tray_sub_brands?: string;
  tray_color?: string;
  cols?: string[];
  tray_uuid?: string;
  tag_uid?: string;
  tray_info_idx?: string;
  remain?: number;
  tray_weight?: string | number;
}

interface RawAmsUnitPayload {
  id?: string | number;
  humidity?: string | number;
  humidity_raw?: string | number;
  temp?: string | number;
  tray?: RawTrayPayload[];
}

interface RawBambuReport {
  print?: {
    msg?: string | number;
    upgrade_state?: { sn?: string };
    gcode_state?: string;
    gcode_file?: string;
    task_id?: string | number;
    subtask_id?: string | number;
    mc_percent?: number;
    subtask_name?: string;
    ams_mapping?: number[];
    vt_tray?: RawTrayPayload;
    ams?: {
      ams?: RawAmsUnitPayload[];
      ams_exist_bits?: string;
      tray_exist_bits?: string;
      tray_now?: string | number;
    };
  };
}

// 四槽 AMS 使用低 16 位，按机组和槽号编号。无效报文不能当作传感器报空。
function amsBit(bits: string | undefined, index: number): boolean | undefined {
  if (typeof bits !== 'string' || !/^[0-9a-f]{1,16}$/i.test(bits) || index < 0 || index >= 16) return;
  return !!(Number.parseInt(bits.slice(-4), 16) & (1 << index));
}

export interface BambuPrinterServiceOptions {
  readSlice?: typeof fetchSliceInfoFromPrinterFtps;
  db: InventoryDB;
  port?: number;
  ftpsPort?: number;
  /** 供回环集成测试注入临时证书，不从设备配置、IPC 或环境变量读取。 */
  loopbackCa?: Buffer;
  autoReconnect?: boolean;
  onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  onEvent: (event: DesktopEvent) => void;
}

const RECONNECT_BACKOFF_MS = [5_000, 10_000, 20_000, 30_000];

export class BambuPrinterService {
  private readonly db: InventoryDB;
  private readonly defaultPort: number;
  private readonly ftpsPort: number;
  private readonly loopbackCa?: Buffer;
  private readonly autoReconnect: boolean;
  private readonly onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  private readonly onEvent: (event: DesktopEvent) => void;

  private socket: tls.TLSSocket | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pushAllFallbackTimer: NodeJS.Timeout | null = null;
  private autoSyncTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private manualDisconnect = false;
  private lastPortOverride?: number;
  private pushAllSentForConn = false;
  private recvBuffer: Buffer = Buffer.alloc(0);
  private packetSeq = 1;
  private currentConfig: PrinterConfig | null = null;
  private lastEmittedFingerprint = '';

  // Active print job tracking for third-party FTPS deduction
  private prevGcodeState?: string;
  private currentGcodeFile?: string;
  private currentTaskId?: string;
  private currentSubtaskId?: string;
  private currentAmsMapping?: number[];
  private jobExternal?: { id: string; bindingId: string; seen: boolean; conflict: boolean };
  private jobStartedAt?: string;
  private readonly readSlice: typeof fetchSliceInfoFromPrinterFtps;
  private readonly deductionsInFlight = new Set<string>();
  private jobBindings?: PrintBindings;
  private connectionGeneration = 0;
  private get printerNo() {
    return this.currentConfig?.printerNo ?? 1;
  }
  private get slotScope() {
    return {
      printerNo: this.printerNo,
      reportedSlots: this.status.amsUnits.flatMap((unit) =>
        unit.trays
          .filter((t) => !t.unidentified)
          .map((t) => ({ printerNo: this.printerNo, amsId: t.amsId, trayId: t.trayId })),
      ),
    };
  }

  private status: PrinterLiveStatus = {
    connectionState: 'disconnected',
    amsUnits: [],
  };

  constructor(options: BambuPrinterServiceOptions) {
    this.db = options.db;
    this.readSlice = options.readSlice ?? fetchSliceInfoFromPrinterFtps;
    this.defaultPort = options.port ?? 8883;
    this.ftpsPort = options.ftpsPort ?? 990;
    this.loopbackCa = options.loopbackCa;
    this.autoReconnect = options.autoReconnect ?? false;
    this.onLog = options.onLog;
    this.onEvent = options.onEvent;
  }

  getStatus(): PrinterLiveStatus {
    return structuredClone(this.annotateMatches(this.status));
  }

  private rejectIdentity(error = '地址对应的打印机序列号不符，已暂停同步。请核对打印机地址') {
    this.disconnect(true);
    this.status = {
      connectionState: 'error',
      amsUnits: [],
      error,
    };
    this.emitStatus();
    return this.getStatus();
  }

  async connect(
    config: PrinterConfig,
    portOverride?: number,
    options?: {
      skipPersistConfig?: boolean;
      identity?: PrinterIdentity | null;
      authenticated?: (ip: string, identity?: PrinterIdentity | null) => PrinterConfig;
    },
  ): Promise<PrinterLiveStatus> {
    this.disconnect(true);
    this.manualDisconnect = false;
    this.lastPortOverride = portOverride;

    const trimmedConfig: PrinterConfig = {
      ...config,
      ip: config.ip.trim(),
      serial: serialKey(config.serial),
      accessCode: config.accessCode.trim(),
      autoDeductThirdPartyOnFinish: config.autoDeductThirdPartyOnFinish ?? true,
    };

    if (!trimmedConfig.ip || !trimmedConfig.serial || !trimmedConfig.accessCode) {
      this.status = {
        connectionState: 'error',
        error: '请完整填写打印机 IP、序列号和访问码',
        amsUnits: [],
      };
      this.emitStatus();
      return this.getStatus();
    }

    if (this.currentConfig?.serial === trimmedConfig.serial) {
      trimmedConfig.printerNo ??= this.currentConfig.printerNo;
    } else {
      this.status = { connectionState: 'disconnected', amsUnits: [] };
      this.prevGcodeState =
        this.currentGcodeFile =
        this.currentTaskId =
        this.currentSubtaskId =
        this.jobStartedAt =
          undefined;
      this.currentAmsMapping = undefined;
      this.jobExternal = undefined;
      this.jobBindings = undefined;
    }
    this.currentConfig = trimmedConfig;
    this.status = {
      connectionState: 'connecting',
      amsUnits: [],
      messageCount: 0,
    };
    this.pushAllSentForConn = false;
    this.emitStatus();

    // 自动连接、网络恢复和后台任务均核对已保存的序列号。设备不支持发现时仍可手动连接。
    const generation = this.connectionGeneration;
    let identity =
      options?.identity === undefined ? await identifyPrinter(trimmedConfig.ip) : options.identity;
    if (generation !== this.connectionGeneration) return this.getStatus();
    const targetPort = portOverride ?? this.defaultPort;
    let targetIp = trimmedConfig.ip;
    if (
      options?.skipPersistConfig &&
      options.identity === undefined &&
      !portOverride &&
      targetPort === 8883 &&
      isLocalPrinterIp(targetIp) &&
      identity?.serial !== trimmedConfig.serial
    ) {
      const found = await discoverSavedPrinter(trimmedConfig.serial);
      if (generation !== this.connectionGeneration) return this.getStatus();
      if (found) {
        if (found.ip !== targetIp) {
          const profiles = printerProfiles(this.db.getSettings());
          if (profiles.some((p) => p.ip.trim() === found.ip)) {
            return this.rejectIdentity('发现的地址已分配给其他打印机，请在连接设置中核对。');
          }
          targetIp = found.ip;
        }
        identity = found.identity;
      }
    }
    if (identity && identity.serial !== trimmedConfig.serial) return this.rejectIdentity();
    const moved = targetIp !== trimmedConfig.ip;
    let secure: tls.ConnectionOptions;
    try {
      secure = printerTls(targetIp, trimmedConfig.serial, targetPort !== 8883 ? this.loopbackCa : undefined);
      if (!options?.skipPersistConfig) this.currentConfig = this.db.preparePrinter(trimmedConfig, identity);
    } catch (e) {
      return this.rejectIdentity(userGuide(e, 'printer'));
    }

    return new Promise<PrinterLiveStatus>((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve(this.getStatus());
        }
      };

      const socket = tls.connect({
        host: targetIp,
        port: targetPort,
        ...secure,
      });

      this.socket = socket;
      this.recvBuffer = Buffer.alloc(0);

      const connectTimeout = setTimeout(() => {
        if (socket === this.socket && this.status.connectionState === 'connecting') {
          this.status = {
            ...this.status,
            connectionState: 'error',
            error: explainConnectError({ code: 'ETIMEDOUT', name: 'Timeout', message: '' }, targetIp),
          };
          socket.destroy();
          this.emitStatus();
          finish();
        }
      }, 10000);

      socket.on('secureConnect', () => {
        if (socket !== this.socket) return;
        if (!portOverride && targetPort === 8883 && isLocalPrinterIp(targetIp)) {
          const cn = socket.getPeerCertificate().subject?.CN;
          if (
            (moved && !socket.authorized) ||
            (typeof cn === 'string' && /^[A-Z0-9]{6,32}$/i.test(cn) && serialKey(cn) !== trimmedConfig.serial)
          ) {
            this.rejectIdentity();
            finish();
            return;
          }
        }
        const clientId = `bambuman-${Date.now().toString(36)}`;
        socket.write(buildConnectPacket(clientId, 'bblp', trimmedConfig.accessCode));
      });

      socket.on('data', (chunk: Buffer) => {
        if (socket !== this.socket) return;
        this.recvBuffer = Buffer.concat([this.recvBuffer, chunk]);
        this.processRecvBuffer(
          () => {
            clearTimeout(connectTimeout);
            finish();
          },
          () => {
            try {
              if (options?.authenticated) {
                this.currentConfig = options.authenticated(targetIp, identity);
              } else if (!options?.skipPersistConfig) {
                this.currentConfig = this.db.savePrinter(trimmedConfig, identity);
              } else if (moved) {
                const updated = identity && this.db.rememberPrinterAddress(trimmedConfig, targetIp, identity);
                if (!updated) throw new Error('打印机地址已变更');
                this.currentConfig = { ...updated, accessCode: trimmedConfig.accessCode };
                this.onEvent({ type: 'state_changed', state: this.db.getState() });
              } else if (identity && this.db.rememberPrinterIdentity(trimmedConfig, identity)) {
                this.onEvent({ type: 'state_changed', state: this.db.getState() });
              }
              return true;
            } catch (err) {
              logError('printer:authenticate', err);
            }
            this.rejectIdentity('连接期间打印机配置发生变化，请核对地址后重新连接。');
            return false;
          },
        );
      });

      socket.on('error', (err) => {
        clearTimeout(connectTimeout);
        if (socket !== this.socket) {
          finish();
          return;
        }
        this.stopTimers();
        this.status = {
          ...this.status,
          connectionState: 'error',
          error:
            err.message.includes('证书') ||
            /CERT|ISSUER|VERIFY|SELF_SIGNED/.test((err as NodeJS.ErrnoException).code ?? '')
              ? '打印机证书验证失败，请核对设备并更新 Bambu Studio。原配置已保留。'
              : explainConnectError(err, targetIp),
        };
        logError('printer:mqtt', err);
        this.onLog?.('warn', '打印机连接中断，稍后会自动重试');
        this.emitStatus();
        this.scheduleReconnect();
        finish();
      });

      socket.on('close', () => {
        clearTimeout(connectTimeout);
        if (socket !== this.socket) {
          finish();
          return;
        }
        this.stopTimers();
        if (this.status.connectionState === 'connected' || this.status.connectionState === 'connecting') {
          this.status = {
            ...this.status,
            connectionState: 'disconnected',
          };
          this.emitStatus();
        }
        this.scheduleReconnect();
        finish();
      });
    });
  }

  retryAfterFocus() {
    if (
      !this.manualDisconnect &&
      this.reconnectTimer &&
      this.status.connectionState === 'error' &&
      this.status.error?.includes('本地网络')
    )
      this.reconnectNow();
  }

  reconnectNow(): void {
    if (!this.currentConfig) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    this.onLog?.('info', '正在立即重连打印机...');
    void this.connect(this.currentConfig, this.lastPortOverride, { skipPersistConfig: true });
  }

  private scheduleReconnect(): void {
    if (!this.autoReconnect || this.manualDisconnect || !this.currentConfig) return;
    if (this.reconnectTimer) return;
    const delay = RECONNECT_BACKOFF_MS[Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)];
    this.reconnectAttempt += 1;
    this.onLog?.('info', `将于 ${delay / 1000}s 后尝试第 ${this.reconnectAttempt} 次重连`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualDisconnect || !this.currentConfig) return;
      void this.connect(this.currentConfig, this.lastPortOverride, { skipPersistConfig: true });
    }, delay);
  }

  disconnect(silent = false): PrinterLiveStatus {
    this.manualDisconnect = true;
    this.connectionGeneration++;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopTimers();
    if (this.socket) {
      try {
        this.socket.end(Buffer.from([0xe0, 0x00])); // DISCONNECT
        this.socket.destroy();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.recvBuffer = Buffer.alloc(0);
    this.status = {
      ...this.status,
      connectionState: 'disconnected',
      error: undefined,
    };
    if (!silent) {
      this.emitStatus();
    }
    return this.getStatus();
  }

  requestPushAll(): { ok: boolean; error?: string } {
    if (!this.socket || !this.currentConfig || this.status.connectionState !== 'connected') {
      return { ok: false, error: '尚未连接到打印机' };
    }
    const topic = `device/${this.currentConfig.serial}/request`;
    const payload = JSON.stringify({
      pushing: {
        sequence_id: String(this.packetSeq++),
        command: 'pushall',
      },
    });
    this.socket.write(buildPublishPacket(topic, payload));
    return { ok: true };
  }

  syncToInventory(): { ok: boolean; summary?: AmsSyncSummary; error?: string } {
    const trays = this.getAllActiveTrays();
    if (this.status.amsUnits.length === 0 && !this.status.externalTray) {
      return { ok: false, error: '尚未收到打印机的 AMS 槽位数据，请先连接并点击刷新' };
    }

    const autoCreateMissing = this.currentConfig?.autoCreateMissing ?? true;
    const { summary, state } = this.db.syncAmsTrays(trays, { autoCreateMissing, ...this.slotScope });
    this.status = {
      ...this.status,
      lastSyncAt: new Date().toISOString(),
    };
    this.emitStatus();
    this.onEvent({
      type: 'ams_synced',
      printerNo: this.printerNo,
      summary,
      state,
    });
    return { ok: true, summary };
  }

  private getAllActiveTrays(): AmsTrayInfo[] {
    const trays: AmsTrayInfo[] = [];
    for (const unit of this.status.amsUnits) {
      for (const tray of unit.trays) {
        if (tray.trayType) trays.push(tray);
      }
    }
    return trays;
  }

  private stopTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pushAllFallbackTimer) {
      clearTimeout(this.pushAllFallbackTimer);
      this.pushAllFallbackTimer = null;
    }
    if (this.autoSyncTimer) {
      clearTimeout(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
  }

  private processRecvBuffer(onConnAck: () => void, onAccepted: () => boolean): void {
    while (this.recvBuffer.length >= 2) {
      const header = this.recvBuffer[0];
      const packetType = header >> 4;
      const flags = header & 0x0f;
      const rem = decodeRemainingLength(this.recvBuffer, 1);
      if (!rem) return;

      const totalLen = 1 + rem.bytesRead + rem.value;
      if (this.recvBuffer.length < totalLen) return;

      const payloadStart = 1 + rem.bytesRead;
      const packetBody = this.recvBuffer.subarray(payloadStart, totalLen);
      this.recvBuffer = this.recvBuffer.subarray(totalLen);

      if (packetType === 2 && packetBody.length >= 2) {
        // CONNACK
        const returnCode = packetBody[1];
        if (returnCode === 0) {
          if (!onAccepted()) {
            onConnAck();
            return;
          }
          this.reconnectAttempt = 0;
          this.status = {
            ...this.status,
            connectionState: 'connected',
            error: undefined,
          };
          this.onLog?.('info', '打印机已连接');
          this.emitStatus();

          if (this.socket && this.currentConfig) {
            this.socket.write(
              buildSubscribePacket(this.packetSeq++, `device/${this.currentConfig.serial}/report`),
            );
            // Fallback pushall if SUBACK is delayed
            this.pushAllFallbackTimer = setTimeout(() => {
              if (!this.pushAllSentForConn) {
                this.pushAllSentForConn = true;
                this.requestPushAll();
              }
            }, 500);
            this.pingTimer = setInterval(() => {
              if (this.socket && !this.socket.destroyed) {
                this.socket.write(Buffer.from([0xc0, 0x00])); // PINGREQ
              }
            }, 25000);
          }
          onConnAck();
        } else {
          logError('printer:connack', new Error(`MQTT CONNACK refused (code ${returnCode})`));
          const reason =
            returnCode === 4 || returnCode === 5
              ? '访问码不正确，请在打印机屏幕上打开「设置 > 网络（或无线网络）」查看 8 位访问码并重新填写'
              : '打印机拒绝了连接，请核对打印机屏幕上的 8 位访问码和序列号后重试';
          this.status = {
            ...this.status,
            connectionState: 'error',
            error: reason,
          };
          this.emitStatus();
          this.socket?.destroy();
          onConnAck();
        }
      } else if (packetType === 3) {
        // PUBLISH
        if (packetBody.length < 2) continue;
        const topicLen = packetBody.readUInt16BE(0);
        let cursor = 2 + topicLen;
        const qos = (flags >> 1) & 0x03;
        if (qos > 0) {
          if (cursor + 2 > packetBody.length) continue;
          const packetId = packetBody.readUInt16BE(cursor);
          cursor += 2;
          if (qos === 1 && this.socket && !this.socket.destroyed) {
            this.socket.write(buildPubackPacket(packetId));
          }
        }
        if (
          packetBody.subarray(2, 2 + topicLen).toString('utf-8') !==
          'device/' + this.currentConfig?.serial + '/report'
        )
          continue;
        const messageText = packetBody.subarray(cursor).toString('utf-8');
        this.handleReportMessage(messageText);
      } else if (packetType === 9) {
        // SUBACK: request full state immediately after subscription is confirmed
        if (this.pushAllFallbackTimer) {
          clearTimeout(this.pushAllFallbackTimer);
          this.pushAllFallbackTimer = null;
        }
        if (!this.pushAllSentForConn) {
          this.pushAllSentForConn = true;
          this.requestPushAll();
        }
      }
      // PINGRESP (13) requires no action
    }
  }

  private handleReportMessage(rawJson: string): void {
    let report: RawBambuReport;
    try {
      report = JSON.parse(rawJson) as RawBambuReport;
    } catch {
      return;
    }

    const p = report.print;
    if (!p) return;
    // 只检查整机的序列号，喷嘴和 AMS 等部件也有自己的 sn。
    const reported = p.upgrade_state?.sn;
    if (
      typeof reported === 'string' &&
      /^[A-Z0-9]{6,32}$/i.test(reported.trim()) &&
      !/^0+$/.test(reported.trim()) &&
      serialKey(reported) !== this.currentConfig?.serial
    ) {
      this.rejectIdentity();
      return;
    }

    let hasAmsUpdate = false;
    let nextGcodeState = this.status.gcodeState;
    let nextProgressPct = this.status.progressPct;
    let nextSubtaskName = this.status.subtaskName;
    let nextActiveTrayIdx = this.status.activeTrayGlobalIdx;
    let nextAmsUnits = this.status.amsUnits;
    let nextExternalTray = this.status.externalTray;

    if (typeof p.gcode_state === 'string') nextGcodeState = p.gcode_state;
    if (
      (p.gcode_state === 'PREPARE' || p.gcode_state === 'RUNNING') &&
      !['RUNNING', 'PREPARE', 'PAUSE'].includes(this.prevGcodeState ?? '')
    ) {
      this.status.deductionNotice = undefined;
      // 仅采信本任务的进料上报。不能沿用上次打印或待机时残留的 tray_now。
      nextActiveTrayIdx = undefined;
      const spools = this.db.getPhysicalSpools();
      this.jobBindings = new PrintBindings(spools, this.printerNo);
      const mounted = spools.find(
        (s) => s.status === 'in_ams' && s.externalFeed?.printerNo === this.printerNo,
      );
      this.jobExternal =
        mounted?.externalFeed && !isValidUuid(mounted.trayUuid ?? '')
          ? { id: mounted.id, bindingId: mounted.externalFeed.bindingId, seen: false, conflict: false }
          : undefined;
      this.currentAmsMapping = undefined;
      this.currentTaskId = this.currentSubtaskId = this.currentGcodeFile = undefined;
      nextSubtaskName = undefined;
    }
    const task = usableTaskId(p.task_id),
      subtask = usableTaskId(p.subtask_id);
    const file = typeof p.gcode_file === 'string' ? p.gcode_file.trim() : '';
    if (
      this.jobBindings &&
      ((task && this.currentTaskId && task !== this.currentTaskId) ||
        (subtask && this.currentSubtaskId && subtask !== this.currentSubtaskId) ||
        (file && this.currentGcodeFile && file !== this.currentGcodeFile))
    ) {
      this.jobBindings.reason = '打印任务或切片文件已变化，未扣料';
    }
    if (file) this.currentGcodeFile ??= file;
    if (task) this.currentTaskId ??= task;
    if (subtask) this.currentSubtaskId ??= subtask;
    if (Array.isArray(p.ams_mapping)) {
      const mapping = p.ams_mapping.map((n) => {
        const text = String(n).trim();
        return /^\d+$/.test(text) ? Number(text) : -1;
      });
      if (
        this.jobBindings &&
        this.currentAmsMapping?.length &&
        this.currentAmsMapping.join() !== mapping.join()
      ) {
        this.jobBindings.reason = '任务中的材料槽位映射发生变化，未扣料';
      } else this.currentAmsMapping = mapping;
    }
    if (typeof p.mc_percent === 'number') nextProgressPct = p.mc_percent;
    if (typeof p.subtask_name === 'string') nextSubtaskName = p.subtask_name;

    const prevState = this.prevGcodeState;
    if (nextGcodeState) {
      if (
        (nextGcodeState === 'RUNNING' || nextGcodeState === 'PREPARE') &&
        prevState !== 'RUNNING' &&
        prevState !== 'PREPARE' &&
        prevState !== 'PAUSE'
      ) {
        this.jobStartedAt = new Date().toISOString();
      }
      this.prevGcodeState = nextGcodeState;
    }

    if (p.ams && p.ams.tray_now !== undefined) {
      const index = String(p.ams.tray_now).trim();
      nextActiveTrayIdx = /^\d+$/.test(index) ? Number(index) : undefined;
    }

    if (p.ams && Array.isArray(p.ams.ams)) {
      hasAmsUpdate = true;
      const units = p.ams.ams;
      const { ams_exist_bits, tray_exist_bits } = p.ams;
      const mergedUnits = new Map<number, AmsUnitInfo>();
      for (const existing of nextAmsUnits) {
        mergedUnits.set(existing.id, existing);
      }

      units.forEach((rawUnit, unitArrayIdx) => {
        const amsId = Number(rawUnit.id ?? unitArrayIdx);
        if (!Number.isSafeInteger(amsId) || amsId < 0) return;
        const existingUnit = mergedUnits.get(amsId);
        const trayMap = new Map<number, AmsTrayInfo>();
        if (existingUnit) {
          for (const t of existingUnit.trays) trayMap.set(t.trayId, t);
        }

        if (Array.isArray(rawUnit.tray)) {
          for (const rawTray of rawUnit.tray) {
            const trayId = Number(rawTray.id ?? 0);
            if (!Number.isSafeInteger(trayId) || trayId < 0 || trayId > 3) continue;
            const slotLabel = slotName({ printerNo: this.printerNo, amsId, trayId });
            const prior = trayMap.get(trayId);
            const globalIdx = amsId * 4 + trayId;
            // P2S 在待识别和取下后都可能只报 id、state。只在本次完整快照确认空槽时归位。
            const stateOnly =
              (p.msg === 0 || p.msg === '0') &&
              Object.keys(rawTray).every((k) => k === 'id' || k === 'state');
            // 旧固件只在四槽完整清单中用裸编号表示空槽。带占用位的报告优先听从占用位。
            const legacyEmpty =
              p.msg === undefined &&
              tray_exist_bits === undefined &&
              rawUnit.tray.length === 4 &&
              new Set(rawUnit.tray.map((t) => String(t.id))).size === 4 &&
              Object.keys(rawTray).length === 1 &&
              rawTray.id !== undefined;
            const confirmedEmpty =
              stateOnly &&
              rawUnit.id != null &&
              rawTray.id != null &&
              trayId < 4 &&
              nextActiveTrayIdx !== globalIdx &&
              (ams_exist_bits === undefined || amsBit(ams_exist_bits, amsId) === true) &&
              amsBit(tray_exist_bits, globalIdx) === false;
            // 增量推送可能只有余量。不能将缺失的材质字段视为整卷已取出。
            if (!stateOnly && !('tray_type' in rawTray) && Object.keys(rawTray).some((k) => k !== 'id')) {
              if (prior && typeof rawTray.remain === 'number')
                trayMap.set(trayId, {
                  ...prior,
                  remainPct: rawTray.remain,
                  reportedAt: new Date().toISOString(),
                });
              continue;
            }
            const trayUuid = String(rawTray.tray_uuid || rawTray.tag_uid || '').trim();
            const cols = Array.isArray(rawTray.cols) ? rawTray.cols : [];

            trayMap.set(trayId, {
              amsId,
              trayId,
              slotLabel,
              unidentified: (!('tray_type' in rawTray) && !confirmedEmpty && !legacyEmpty) || undefined,
              colorReported: /^#?[\da-f]{6}(?:[\da-f]{2})?$/i.test(
                String(rawTray.tray_color ?? cols[0] ?? '').trim(),
              ),
              trayType: String(rawTray.tray_type ?? '').trim(),
              traySubBrands: String(rawTray.tray_sub_brands ?? '').trim(),
              trayColorHex: parseHexColor(rawTray.tray_color ?? cols[0]),
              secondaryHex: cols.length > 1 ? parseHexColor(cols[1]) : undefined,
              trayUuid,
              hasValidUuid: isValidUuid(trayUuid),
              trayInfoIdx: String(rawTray.tray_info_idx ?? '').trim(),
              reportedAt: typeof rawTray.remain === 'number' ? new Date().toISOString() : undefined,
              remainPct: typeof rawTray.remain === 'number' ? rawTray.remain : -1,
              weightG: Number(rawTray.tray_weight) || 0,
              isActive: nextActiveTrayIdx === globalIdx,
            });
          }
        }

        mergedUnits.set(amsId, {
          id: amsId,
          humidityLevel: Number(rawUnit.humidity ?? existingUnit?.humidityLevel ?? 0),
          humidityRaw:
            rawUnit.humidity_raw !== undefined ? Number(rawUnit.humidity_raw) : existingUnit?.humidityRaw,
          tempC: rawUnit.temp !== undefined ? Number(rawUnit.temp) : existingUnit?.tempC,
          trays: Array.from(trayMap.values()).sort((a, b) => a.trayId - b.trayId),
        });
      });

      nextAmsUnits = Array.from(mergedUnits.values()).sort((a, b) => a.id - b.id);
    }

    // Recompute active highlight whenever tray_now changes
    nextAmsUnits = nextAmsUnits.map((u) => ({
      ...u,
      trays: u.trays.map((t) => ({
        ...t,
        isActive: nextActiveTrayIdx === u.id * 4 + t.trayId,
      })),
    }));

    if (p.vt_tray && p.vt_tray.tray_type) {
      const vt = p.vt_tray;
      const vtUuid = String(vt.tray_uuid || vt.tag_uid || '').trim();
      const cols = Array.isArray(vt.cols) ? vt.cols : [];
      nextExternalTray = {
        amsId: -1,
        trayId: EXTERNAL_TRAY,
        slotLabel: externalLabel(this.printerNo),
        isExternal: true,
        trayType: String(vt.tray_type ?? '').trim(),
        traySubBrands: String(vt.tray_sub_brands ?? '').trim(),
        trayColorHex: parseHexColor(vt.tray_color ?? cols[0]),
        secondaryHex: cols.length > 1 ? parseHexColor(cols[1]) : undefined,
        trayUuid: vtUuid,
        hasValidUuid: isValidUuid(vtUuid),
        trayInfoIdx: String(vt.tray_info_idx ?? '').trim(),
        remainPct: typeof vt.remain === 'number' ? vt.remain : -1,
        weightG: Number(vt.tray_weight) || 0,
        isActive: nextActiveTrayIdx === EXTERNAL_TRAY,
      };
    } else if (p.vt_tray && 'tray_type' in p.vt_tray) {
      nextExternalTray = undefined;
    }
    if (nextExternalTray)
      nextExternalTray = { ...nextExternalTray, isActive: nextActiveTrayIdx === EXTERNAL_TRAY };
    if (this.jobBindings && hasAmsUpdate) this.jobBindings.observe(nextAmsUnits);
    if (this.jobExternal && nextGcodeState === 'RUNNING' && nextActiveTrayIdx === EXTERNAL_TRAY) {
      this.jobExternal.seen = true;
      if (nextExternalTray?.hasValidUuid) this.jobExternal.conflict = true;
    }

    this.status = {
      ...this.status,
      gcodeState: nextGcodeState,
      progressPct: nextProgressPct,
      subtaskName: nextSubtaskName,
      activeTrayGlobalIdx: nextActiveTrayIdx,
      amsUnits: nextAmsUnits,
      externalTray: nextExternalTray,
      messageCount: (this.status.messageCount ?? 0) + 1,
      lastMessageAt: new Date().toISOString(),
    };
    this.emitStatusIfChanged();

    // 节流而不是防抖：P2S 约每秒推一次完整 AMS 数据，每条都重新计时的话永远等不到写库
    if (hasAmsUpdate && this.currentConfig?.autoSyncToInventory && !this.autoSyncTimer) {
      this.autoSyncTimer = setTimeout(() => {
        this.autoSyncTimer = null;
        let res: ReturnType<InventoryDB['syncAmsTrays']>;
        try {
          res = this.db.syncAmsTrays(this.getAllActiveTrays(), {
            ...this.slotScope,
            autoCreateMissing: this.currentConfig?.autoCreateMissing ?? true,
          });
        } catch (err) {
          logError('printer:sync', err);
          this.status.error = '库存已变更或暂时无法写入，请核对后重新同步';
          this.emitStatus();
          return;
        }
        const firstSync = !this.status.lastSyncAt;
        if (firstSync || res.changed) this.status = { ...this.status, lastSyncAt: new Date().toISOString() };
        if (firstSync && !res.changed) this.emitStatus();
        if (res.changed) {
          this.onLog?.(
            'info',
            `AMS 同步：更新 ${res.summary.updatedCount} / 新增 ${res.summary.createdCount} / 下机 ${res.summary.unloadedCount}`,
          );
          this.emitStatus();
          this.onEvent({
            type: 'ams_synced',
            printerNo: this.printerNo,
            summary: res.summary,
            state: res.state,
          });
        }
      }, 1500);
    }

    // Trigger third-party (non-RFID) weight deduction once a print finishes
    if (
      nextGcodeState === 'FINISH' &&
      (prevState === 'RUNNING' || prevState === 'PREPARE' || prevState === 'PAUSE') &&
      this.currentConfig?.autoDeductThirdPartyOnFinish !== false
    ) {
      void this.handlePrintFinished();
    }
  }

  private async handlePrintFinished(): Promise<void> {
    if (!this.currentConfig) return;
    const identity = printKey(this.currentTaskId, this.currentSubtaskId);
    const jobKey = identity || 'unknown@' + (this.jobStartedAt || new Date().toISOString());
    const printerNo = this.printerNo;
    if (this.deductionsInFlight.has(jobKey) || this.db.hasProcessedJob(jobKey, printerNo)) return;
    const generation = this.connectionGeneration;
    const bindings = this.jobBindings;
    const mapping = this.currentAmsMapping?.slice();
    const taskName = this.status.subtaskName;
    const gcodeFile = this.currentGcodeFile;
    const plate = taskPlate(gcodeFile);
    let sourceFile = gcodeFile?.split('/').pop();
    const notifySkip = (message: string) => {
      this.status.deductionNotice = message;
      this.onLog?.('warn', message);
      this.emitStatus();
      try {
        const changed = this.db.recordPrintReview({
          jobKey,
          printerNo,
          subtaskName: taskName,
          sourceFile,
          plate,
          reason: message,
        });
        if (changed) this.onEvent({ type: 'state_changed', state: this.db.getState() });
      } catch (err) {
        logError('printer:review', err);
      }
    };
    if (!bindings || !identity || bindings.reason) {
      notifySkip(bindings?.reason ?? '缺少可核对的打印任务编号或开始记录，未扣料');
      return;
    }
    const expectedSpools = new Map<string, string>();

    const activeTrays = this.getAllActiveTrays();
    const dbSpools = this.db.getPhysicalSpools();
    const nonRfidBoundTrays = activeTrays.filter((tray) => {
      if (tray.hasValidUuid) return false;
      const bound = dbSpools.find((sp) =>
        sameSlot(sp, { printerNo, amsId: tray.amsId, trayId: tray.trayId }),
      );
      if (bound && isValidUuid(bound.trayUuid)) return false;
      if (bound) expectedSpools.set(tray.slotLabel, bound.id);
      return Boolean(bound);
    });

    const external = this.jobExternal;
    const extLabel = externalLabel(printerNo);
    const extSpool = dbSpools.find((s) => s.externalFeed?.printerNo === printerNo && s.status === 'in_ams');
    const mapsExternal = mapping?.includes(EXTERNAL_TRAY);
    const safeExternal =
      mapsExternal &&
      external?.seen &&
      !external.conflict &&
      extSpool?.id === external.id &&
      extSpool.externalFeed?.bindingId === external.bindingId &&
      !isValidUuid(extSpool.trayUuid ?? '');
    if (safeExternal) expectedSpools.set(extLabel, external.id);

    const hasChangedMount = (rolls: ReturnType<InventoryDB['getSpools']>) => {
      for (const idx of mapping ?? []) {
        if (idx < 0 || idx >= EXTERNAL_TRAY) continue;
        const label = slotName({ printerNo, amsId: Math.floor(idx / 4), trayId: idx % 4 });
        const roll = rolls.find((sp) => sp.status === 'in_ams' && sp.location === label);
        if (roll?.trayUuid && isValidUuid(roll.trayUuid) && bindings.sameTag(label, roll.trayUuid)) continue;
        if ((bindings.has(label) || roll) && !bindings.agrees(label, roll)) return true;
      }
      return !!(
        safeExternal &&
        !bindings.agrees(
          extLabel,
          rolls.find((sp) => sp.id === external?.id),
        )
      );
    };
    if (hasChangedMount(dbSpools)) {
      notifySkip('打印期间换卷、称重或槽位识别中断，未扣料');
      return;
    }
    if (mapsExternal && !safeExternal && (extSpool || external)) {
      notifySkip('外挂未扣料，请核对本次进料记录和关联的料卷');
      return;
    }
    if (!nonRfidBoundTrays.length && !safeExternal && !external?.seen) return;
    if (!mapping?.length || !mapping.some((n) => n >= 0)) {
      notifySkip('本次未扣料，打印机未上报材料对应的槽位');
      return;
    }
    if (external?.seen && !mapsExternal) {
      notifySkip('本次未扣料，外挂进料记录与材料映射不一致');
      return;
    }
    if (!nonRfidBoundTrays.length && !safeExternal) return;
    this.deductionsInFlight.add(jobKey);
    try {
      this.onLog?.('info', '打印完成，正在读取切片耗量');
      const res = await this.readSlice({
        ip: this.currentConfig.ip,
        accessCode: this.currentConfig.accessCode,
        serial: this.currentConfig.serial,
        port: this.ftpsPort,
        loopbackCa: this.loopbackCa,
        gcodeFile,
        subtaskName: taskName,
      });

      if (generation !== this.connectionGeneration) return;
      if (res.remotePath) sourceFile = res.remotePath.split('/').pop();
      if (res.multiplePlates && (!res.selectedPlate || res.selectedPlate !== plate)) {
        notifySkip('多盘切片无法确认实际打印盘号，未扣料');
        return;
      }
      if (bindings.reason || hasChangedMount(this.db.getPhysicalSpools())) {
        notifySkip('读取切片期间任务或料卷已变化，未扣料');
        return;
      }
      if (!res.ok || !res.weights || res.weights.size === 0) {
        notifySkip('本次未扣料，未能读取切片用量');
        return;
      }

      const usageBySlotLabel = new Map<string, number>();
      for (const [filamentId, usedG] of res.weights.entries()) {
        if (usedG === 0) continue;
        const filIdx = filamentId - 1;
        // 切片中的材料顺序不代表物理槽位。多 AMS、换槽和外挂时尤其不能按序号扣料。
        const mappedGlobal = mapping?.[filIdx];
        if (mappedGlobal === EXTERNAL_TRAY && safeExternal) {
          if (mapping.filter((x) => x === EXTERNAL_TRAY).length !== 1) {
            notifySkip('外挂未扣料，多材料用量需手动核对');
            return;
          } else usageBySlotLabel.set(extLabel, usedG);
          continue;
        }
        if (mappedGlobal === undefined || mappedGlobal < 0 || mappedGlobal > EXTERNAL_TRAY) {
          notifySkip('本次未扣料，切片材料与设备槽位对应不完整');
          return;
        }
        const tray = nonRfidBoundTrays.find((t) => t.amsId * 4 + t.trayId === mappedGlobal);
        if (!tray) {
          // 有效 RFID 由设备独立计量。无已登记外挂的 254 是切片中可能出现的占位。
          const reported = activeTrays.find((t) => t.amsId * 4 + t.trayId === mappedGlobal);
          if (reported?.hasValidUuid || (mappedGlobal === EXTERNAL_TRAY && !extSpool && !external)) continue;
          notifySkip('切片包含未关联或未能识别的槽位，本次用量需一起核对');
          return;
        }
        usageBySlotLabel.set(tray.slotLabel, (usageBySlotLabel.get(tray.slotLabel) ?? 0) + usedG);
      }

      if (safeExternal && !usageBySlotLabel.has(extLabel) && !this.status.deductionNotice) {
        notifySkip('外挂未扣料，未找到与本次外挂材料对应的切片用量');
        return;
      }
      if (usageBySlotLabel.size === 0) {
        this.onLog?.('info', '切片耗量未命中已绑定的第三方耗材槽位');
        return;
      }

      const ded = this.db.deductThirdPartyPrintUsage({
        jobKey,
        printerNo,
        expectedSpools,
        sourceFile,
        plate: res.selectedPlate ?? plate,
        externalBindingId: safeExternal ? external.bindingId : undefined,
        subtaskName: taskName || '未命名打印任务',
        usageBySlotLabel,
      });
      if (ded.changed && ded.record) {
        this.status = {
          ...this.status,
          lastSyncAt: new Date().toISOString(),
        };
        const summaryText = ded.record.items
          .map((it) => `${it.slotLabel} -${Math.round(it.usedG)}g`)
          .join('，');
        this.onLog?.('info', `已完成第三方耗材自动扣重：${summaryText}`);
        this.emitStatus();
        this.onEvent({
          type: 'print_deducted',
          record: ded.record,
          state: ded.state,
        });
      } else if (!this.db.hasPrintDeduction(jobKey, printerNo)) {
        notifySkip('本次未扣料，请核对槽位关联的耗材');
      }
    } catch (error) {
      if (generation === this.connectionGeneration) {
        logError('printer:deduct', error);
        notifySkip('未能保存扣料记录，请核对库存');
      }
    } finally {
      this.deductionsInFlight.delete(jobKey);
    }
  }

  private annotateMatches(status: PrinterLiveStatus): PrinterLiveStatus {
    const dbSpools = this.db.getPhysicalSpools();
    const annotateTray = (tray: AmsTrayInfo): AmsTrayInfo => {
      if (tray.isExternal) {
        const linked = dbSpools.find(
          (sp) => sp.status === 'in_ams' && sp.externalFeed?.printerNo === this.printerNo,
        );
        return { ...tray, matchedSpecId: linked?.specId, matchedSpoolId: linked?.id };
      }
      const slot = { printerNo: this.printerNo, amsId: tray.amsId, trayId: tray.trayId };
      const registered = dbSpools.find((sp) => sameSlot(sp, slot));
      if (registered && (tray.unidentified || keepManualRoll(registered, tray))) {
        return { ...tray, matchedSpecId: registered.specId, matchedSpoolId: registered.id };
      }
      if (!tray.trayType) return tray;
      let spool = tray.hasValidUuid ? this.db.findSpoolByTrayUuid(tray.trayUuid) : undefined;
      if (
        spool?.externalFeed ||
        (spool && (spoolSlot(spool)?.printerNo ?? this.printerNo) !== this.printerNo)
      )
        spool = undefined;
      const trayUuid = tray.hasValidUuid ? tray.trayUuid : undefined;
      const traySpec = tray.hasValidUuid ? this.db.matchAmsTrayToSpec(tray) : undefined;
      if (!spool && !tray.isExternal) {
        // 槽里已经换成另一卷时，不能再拿该槽位登记的旧卷来显示
        if (
          registered &&
          !registered.trayUuid &&
          (!trayUuid || !traySpec || registered.specId === traySpec.id)
        ) {
          spool = registered;
        }
      }
      const spec = spool ? this.db.getSpecById(spool.specId) : traySpec;
      return {
        ...tray,
        matchedSpecId: spec?.id,
        matchedSpoolId: spool?.id,
      };
    };

    return {
      ...status,
      printerNo: this.printerNo,
      amsUnits: status.amsUnits.map((u) => ({
        ...u,
        trays: u.trays.map(annotateTray),
      })),
      externalTray: status.externalTray ? annotateTray(status.externalTray) : undefined,
    };
  }

  private computeFingerprint(annotated: PrinterLiveStatus): string {
    return JSON.stringify({
      connectionState: annotated.connectionState,
      error: annotated.error,
      deductionNotice: annotated.deductionNotice,
      gcodeState: annotated.gcodeState,
      progressPct: annotated.progressPct,
      subtaskName: annotated.subtaskName,
      activeTrayGlobalIdx: annotated.activeTrayGlobalIdx,
      amsUnits: annotated.amsUnits,
      externalTray: annotated.externalTray,
      lastSyncAt: annotated.lastSyncAt,
    });
  }

  emitStatus(): void {
    const annotated = this.annotateMatches(this.status);
    this.lastEmittedFingerprint = this.computeFingerprint(annotated);
    this.onEvent({
      type: 'printer_status',
      status: structuredClone(annotated),
    });
  }

  private emitStatusIfChanged(): void {
    const annotated = this.annotateMatches(this.status);
    const fp = this.computeFingerprint(annotated);
    if (fp === this.lastEmittedFingerprint) return;
    this.lastEmittedFingerprint = fp;
    this.onEvent({
      type: 'printer_status',
      status: structuredClone(annotated),
    });
  }
}
