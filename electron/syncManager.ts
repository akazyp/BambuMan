import { randomUUID } from 'node:crypto';
import { atomicWrite, withInventoryLock } from './inventoryStore';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BackgroundSyncConfig, BackgroundSyncStatus, SyncDaemonLogEntry } from '../src/shared/types';

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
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

interface DaemonStateFile {
  pausedFor?: string;
  updatedAt?: string;
  running?: boolean;
  pid?: number;
  pausedByDesktop?: boolean;
  connectionState?: BackgroundSyncStatus['connectionState'];
  lastSyncAt?: string;
  lastDeductionAt?: string;
  lastError?: string;
  recentLogs?: SyncDaemonLogEntry[];
}

export class SyncManager {
  private readonly userDataDir: string;
  private readonly args: string[];
  private readonly label: string;
  private readonly allowLogin: boolean;
  private readonly desktopLockPath: string;
  private readonly pidPath: string;
  private readonly statePath: string;
  private readonly logPath: string;
  private readonly plistPath: string;

  constructor(options: {
    userDataDir: string;
    devEntry?: string;
    development?: boolean;
    allowLogin?: boolean;
  }) {
    this.userDataDir = options.userDataDir;
    this.label = options.development ? 'com.bambuman.dev.sync' : 'com.bambuman.sync';
    this.allowLogin = options.allowLogin ?? false;
    this.args = [
      ...(options.devEntry ? [options.devEntry] : []),
      '--bambuman-sync',
      '--user-data-dir=' + options.userDataDir,
    ];
    this.desktopLockPath = path.join(this.userDataDir, 'desktop-active.lock');
    this.pidPath = path.join(this.userDataDir, 'sync-daemon.pid');
    this.statePath = path.join(this.userDataDir, 'sync-daemon-state.json');
    this.logPath = path.join(this.userDataDir, 'sync-daemon.log');
    this.plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${this.label}.plist`);
  }

  private getLiveDaemonPid(): number | null {
    const pid = readPidFile(this.pidPath);
    if (pid && isPidAlive(pid)) return pid;
    return null;
  }

  private readDaemonState(): DaemonStateFile | null {
    try {
      if (!fs.existsSync(this.statePath)) return null;
      return JSON.parse(fs.readFileSync(this.statePath, 'utf-8')) as DaemonStateFile;
    } catch {
      return null;
    }
  }

  async claimDesktopLock(timeoutMs = 6000): Promise<void> {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const claimId = randomUUID();
    const startedAt = new Date().toISOString();
    withInventoryLock(this.userDataDir, () => {
      const owner = readPidFile(this.desktopLockPath);
      if (owner && owner !== process.pid && isPidAlive(owner))
        throw new Error('另一个窗口正在管理该库存，请先关闭它');
      atomicWrite(this.desktopLockPath, JSON.stringify({ pid: process.pid, startedAt, claimId }));
    });
    const daemonPid = this.getLiveDaemonPid();
    if (!daemonPid) return;
    try {
      // 当前版本由守护进程回显本次接管编号。旧版只接受同一进程在本次请求后写入的新状态。
      // 由后台轮询接管请求。PID 可能已经被系统重用，不向未确认身份的进程发送信号。
      const deadline = Date.now() + timeoutMs;
      do {
        const current = this.getLiveDaemonPid();
        if (!current) return;
        const st = this.readDaemonState();
        if (
          st?.running &&
          st.pid === current &&
          st.pausedByDesktop &&
          (st.pausedFor === claimId ||
            (st.pausedFor === undefined && st.updatedAt && st.updatedAt >= startedAt))
        )
          return;
        await new Promise((r) => setTimeout(r, 50));
      } while (Date.now() < deadline);
      throw new Error('后台同步还没有交还库存，本次未打开数据。请稍候再试');
    } catch (err) {
      this.abandonDesktopLock();
      throw err;
    }
  }

  abandonDesktopLock(): boolean {
    if (readPidFile(this.desktopLockPath) !== process.pid) return false;
    fs.unlinkSync(this.desktopLockPath);
    return true;
  }

  private spawnDaemon(): void {
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.VITE_DEV_SERVER_URL;
      const child = spawn(process.execPath, this.args, { env, detached: true, stdio: 'ignore' });
      child.on('error', () => console.error('无法启动后台同步进程'));
      child.unref();
    } catch {
      console.error('无法启动后台同步进程');
    }
  }

  releaseDesktopLockAndHandoff(config: BackgroundSyncConfig): void {
    if (!this.abandonDesktopLock()) return;
    const daemonPid = this.getLiveDaemonPid();
    if (config.enabled) {
      if (!daemonPid) this.spawnDaemon();
    }
    // 已有后台会在桌面锁释放后重新读取同步设置，禁用时自行退出。
  }

  installLaunchAgent(): boolean {
    if (!this.allowLogin || process.platform !== 'darwin') return false;
    try {
      const agentsDir = path.dirname(this.plistPath);
      fs.mkdirSync(agentsDir, { recursive: true });
      const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(this.label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(process.execPath)}</string>
${this.args.map((arg) => '    <string>' + xmlEscape(arg) + '</string>').join('\n')}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(this.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(this.logPath)}</string>
</dict>
</plist>
`;
      atomicWrite(this.plistPath, plistXml);

      const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
      try {
        execFileSync('/bin/launchctl', ['bootout', `gui/${uid}/${this.label}`], {
          stdio: 'ignore',
        });
      } catch {
        // ignore if not loaded
      }
      try {
        execFileSync('/bin/launchctl', ['bootstrap', `gui/${uid}`, this.plistPath], {
          stdio: 'ignore',
        });
      } catch {
        // LaunchAgent plist is still installed and will load on next login
      }
      return true;
    } catch (err) {
      console.error('[SyncManager] Failed to install LaunchAgent:', err);
      return false;
    }
  }

  uninstallLaunchAgent(): void {
    if (!this.allowLogin || process.platform !== 'darwin') return;
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    try {
      execFileSync('/bin/launchctl', ['bootout', `gui/${uid}/${this.label}`], {
        stdio: 'ignore',
      });
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(this.plistPath)) {
        fs.unlinkSync(this.plistPath);
      }
    } catch {
      // ignore
    }
  }

  getStatus(dbConfig: BackgroundSyncConfig): BackgroundSyncStatus {
    const pid = this.getLiveDaemonPid();
    const state = this.readDaemonState();
    const running = Boolean(pid);
    const plistInstalled = this.allowLogin && fs.existsSync(this.plistPath);

    return {
      enabled: dbConfig.enabled,
      launchAtLogin: dbConfig.launchAtLogin,
      plistInstalled,
      running,
      pid: pid ?? undefined,
      pausedByDesktop: running ? Boolean(state?.pausedByDesktop) : false,
      connectionState: state?.connectionState,
      lastSyncAt: state?.lastSyncAt,
      lastDeductionAt: state?.lastDeductionAt,
      lastError: state?.lastError,
      recentLogs: Array.isArray(state?.recentLogs) ? state.recentLogs : [],
    };
  }

  applyConfig(nextConfig: BackgroundSyncConfig, prev?: BackgroundSyncConfig): BackgroundSyncStatus {
    if (nextConfig.launchAtLogin && (!prev?.launchAtLogin || !fs.existsSync(this.plistPath))) {
      if (!this.installLaunchAgent()) throw new Error('未能开启登录时启动，请先将应用放入应用程序文件夹再试');
    } else if (!nextConfig.launchAtLogin && prev?.launchAtLogin) {
      this.uninstallLaunchAgent();
    }

    const livePid = this.getLiveDaemonPid();
    if (nextConfig.enabled) {
      if (!livePid) {
        this.spawnDaemon();
      }
    }

    return this.getStatus(nextConfig);
  }
}
