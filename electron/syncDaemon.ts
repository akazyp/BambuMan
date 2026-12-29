import { atomicWrite, withInventoryLock } from './inventoryStore';
import fs from 'node:fs';
import type { PrinterVault } from './printerVault';
import { redact } from './log';
import path from 'node:path';
import type { PrinterLiveStatus, SyncDaemonLogEntry } from '../src/shared/types';
import { PrinterFleet } from './printerFleet';
import { printerProfiles } from '../src/shared/printers';
import { InventoryDB } from './db';

interface PersistedDaemonState {
  pausedFor?: string;
  running: boolean;
  pid: number;
  pausedByDesktop: boolean;
  connectionState?: PrinterLiveStatus['connectionState'];
  lastSyncAt?: string;
  lastDeductionAt?: string;
  lastError?: string;
  updatedAt: string;
  recentLogs: SyncDaemonLogEntry[];
}

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function readPidFile(filePath: string): number | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8').trim();
    if (!raw) return null;
    try {
      const obj = JSON.parse(raw) as { pid?: number };
      return typeof obj.pid === 'number' ? obj.pid : null;
    } catch {
      const n = parseInt(raw, 10);
      return Number.isFinite(n) ? n : null;
    }
  } catch {
    return null;
  }
}

export function startSyncDaemon(dataDir: string, vault?: PrinterVault): boolean {
  fs.mkdirSync(dataDir, { recursive: true });

  const lockPath = path.join(dataDir, 'desktop-active.lock');
  const pidPath = path.join(dataDir, 'sync-daemon.pid');
  const statePath = path.join(dataDir, 'sync-daemon-state.json');

  const acquired = withInventoryLock(dataDir, () => {
    const existingPid = readPidFile(pidPath);
    if (existingPid && existingPid !== process.pid && isPidAlive(existingPid)) return false;
    atomicWrite(pidPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    return true;
  });
  if (!acquired) return false;
  let pausedFor: string | undefined;
  const readClaim = (): string | undefined => {
    try {
      return JSON.parse(fs.readFileSync(lockPath, 'utf8')).claimId;
    } catch {
      return undefined;
    }
  };

  const logs: SyncDaemonLogEntry[] = [];
  let pausedByDesktop = false;
  let connectionState: PrinterLiveStatus['connectionState'] = 'disconnected';
  let lastSyncAt: string | undefined;
  let lastDeductionAt: string | undefined;
  let lastError: string | undefined;
  let shuttingDown = false;
  const live = new Map<number, PrinterLiveStatus>();

  const writeState = (running = true) => {
    const payload: PersistedDaemonState = {
      running,
      pid: process.pid,
      pausedByDesktop,
      pausedFor,
      connectionState,
      lastSyncAt,
      lastDeductionAt,
      lastError,
      updatedAt: new Date().toISOString(),
      recentLogs: logs.slice(-30),
    };
    const tmp = `${statePath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, statePath);
    } catch {
      // ignore transient write errors
    }
  };

  const addLog = (level: 'info' | 'warn' | 'error', msg: string) => {
    msg = redact(msg);
    logs.push({ ts: new Date().toISOString(), level, msg });
    if (logs.length > 30) logs.splice(0, logs.length - 30);
    if (level === 'error') lastError = msg;
    writeState(true);
  };

  const isDesktopActive = (): boolean => {
    if (!fs.existsSync(lockPath)) return false;
    const lockPid = readPidFile(lockPath);
    if (lockPid && !isPidAlive(lockPid)) {
      // 过期的桌面锁由下次启动的桌面端在写锁内替换。
      return false;
    }
    return true;
  };

  let printer: PrinterFleet | undefined;
  const createFleet = (db: InventoryDB) =>
    new PrinterFleet({
      db,
      vault,
      autoReconnect: true,
      onLog: (level, msg) => addLog(level, msg),
      onEvent: (event) => {
        if (event.type === 'printer_status') {
          live.set(event.status.printerNo ?? 1, event.status);
          const statuses = [...live.values()];
          connectionState = statuses.some((s) => s.connectionState === 'connected')
            ? 'connected'
            : statuses.some((s) => s.connectionState === 'connecting')
              ? 'connecting'
              : statuses.some((s) => s.connectionState === 'error')
                ? 'error'
                : 'disconnected';
          if (event.status.lastSyncAt) lastSyncAt = event.status.lastSyncAt;
          lastError =
            statuses
              .filter((s) => s.error)
              .map((s) => (s.printerNo ?? 1) + '号机 · ' + redact(s.error ?? ''))
              .join('，') || undefined;
          writeState(true);
        } else if (event.type === 'ams_synced') {
          lastSyncAt = new Date().toISOString();
          writeState(true);
        } else if (event.type === 'print_deducted') {
          lastDeductionAt = event.record.deductedAt;
          lastSyncAt = event.record.deductedAt;
          writeState(true);
        }
      },
    });

  const cleanupAndExit = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(pollTimer);
    clearInterval(wakeTimer);
    printer?.stop();
    connectionState = 'disconnected';
    writeState(false);
    try {
      const curPid = readPidFile(pidPath);
      if (curPid === process.pid && fs.existsSync(pidPath)) {
        fs.unlinkSync(pidPath);
      }
    } catch {
      // ignore
    }
    process.exit(code);
  };

  const pauseForDesktop = () => {
    const claim = readClaim();
    if (pausedByDesktop && claim === pausedFor) {
      writeState();
      return;
    }
    pausedFor = claim;
    pausedByDesktop = true;
    live.clear();
    printer?.stop();
    connectionState = 'disconnected';
    addLog('info', '主程序已接管，后台同步进入待命状态');
  };

  const resumeSync = () => {
    if (isDesktopActive()) {
      pauseForDesktop();
      return;
    }
    const runningBefore = pausedByDesktop;
    // 每次接管重新加载。旧连接的异步回调即使迟到也没有写权限。
    printer?.stop();
    printer = undefined;
    pausedFor = undefined;
    pausedByDesktop = false;
    let fleet: PrinterFleet | undefined;
    const writable = () =>
      !!fleet && printer === fleet && !pausedByDesktop && !shuttingDown && !isDesktopActive();
    let db: InventoryDB;
    try {
      db = new InventoryDB(dataDir, () => (fleet ? writable() : !isDesktopActive()));
    } catch (err) {
      if (isDesktopActive()) {
        pauseForDesktop();
        return;
      }
      addLog('error', '无法接管库存，请在桌面端核对数据文件');
      cleanupAndExit(1);
      return;
    }
    const fresh = { settings: db.getSettings() };
    const bgEnabled = fresh.settings.backgroundSync?.enabled ?? false;
    if (!bgEnabled) {
      addLog('info', '后台同步开关已关闭，进程退出');
      cleanupAndExit(0);
      return;
    }

    if (runningBefore) {
      addLog('info', '主程序已退出，后台同步已接管');
    }

    const profiles = printerProfiles(fresh.settings);
    printer = fleet = createFleet(db);
    live.clear();
    connectionState = 'disconnected';
    if (profiles.length) {
      addLog('info', '正在载入 ' + profiles.length + ' 台打印机');
      void printer.startSaved(true);
    }
    writeState(true);
  };

  // Signals from Desktop app
  process.on('SIGUSR1', () => {
    pauseForDesktop();
  });

  process.on('SIGUSR2', () => {
    if (!isDesktopActive()) {
      resumeSync();
    }
  });

  process.on('SIGTERM', () => {
    addLog('info', '收到停止信号，后台同步正在退出');
    cleanupAndExit(0);
  });

  process.on('SIGINT', () => {
    cleanupAndExit(0);
  });

  // 以锁文件为准，避免错过退出或接管事件。
  const pollTimer = setInterval(() => {
    if (shuttingDown) return;
    if (isDesktopActive()) {
      if (!pausedByDesktop || readClaim() !== pausedFor) pauseForDesktop();
    } else if (pausedByDesktop) {
      resumeSync();
    }
  }, 500);

  // Sleep / wake wall-clock drift detection (every 10s)
  let lastTick = Date.now();
  const wakeTimer = setInterval(() => {
    const now = Date.now();
    const drift = now - lastTick;
    lastTick = now;
    if (drift > 25_000 && !pausedByDesktop && !shuttingDown) {
      addLog('info', '检测到系统从休眠唤醒，正在重连打印机补拉状态');
      printer?.reconnectNow();
    }
  }, 10_000);

  // Initial boot
  addLog('info', `后台同步服务启动 (PID ${process.pid})`);
  if (isDesktopActive()) {
    pauseForDesktop();
  } else {
    resumeSync();
  }
  return true;
}
