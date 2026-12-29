import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const USER_FILE = 'user-data.json';
const DAILY_FILE = /^\d{4}-\d{2}-\d{2}\.json$/;
const KEEP_DAYS = 14;

// SQLite 只提供跨进程排他锁。内核会在进程退出时释放锁，不靠超时删除另一个进程的锁。
export function withInventoryLock<T>(dir: string, fn: () => T): T {
  const lock = new DatabaseSync(path.join(dir, 'inventory-write.sqlite'));
  try {
    try {
      lock.exec('PRAGMA busy_timeout = 750; BEGIN EXCLUSIVE');
    } catch (cause) {
      throw new Error('库存正在写入或磁盘繁忙，请稍后重试', { cause });
    }
    return fn();
  } finally {
    lock.close();
  }
}

export function atomicWrite(target: string, content: string | Buffer) {
  const tmp = target + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* preserve the original error */
    }
    throw e;
  }
}

export class RevisionConflict extends Error {
  constructor() {
    super('其他窗口或后台服务已更新库存，本次操作未保存。请刷新后重新核对');
  }
}

class IncompatibleVersion extends Error {}

// 不将权限错误、新版、其他应用的数据当成空库存，避免自动降级覆盖。
function parseLocal<T>(text: string, decode: (raw: unknown) => T): T {
  const raw = JSON.parse(text);
  if (raw?.app !== undefined && raw.app !== 'BambuMan') {
    throw new IncompatibleVersion('数据文件来自其他应用，已保留原文件');
  }
  if (raw?.schemaVersion !== undefined && ![1, 2].includes(raw.schemaVersion)) {
    throw new IncompatibleVersion('此库存来自其他版本，请用创建该文件的版本或更新版本打开');
  }
  return decode(raw);
}

// 老版本的明文访问码不复制到新的自动备份。独立导出还会剔除密文。
export function backupContent(text: string) {
  const raw = JSON.parse(text);
  const settings = raw?.settings;
  let changed = false;
  for (const p of [
    settings?.printer,
    ...(Array.isArray(settings?.additionalPrinters) ? settings.additionalPrinters : []),
  ]) {
    if (p?.accessCode) {
      p.accessCode = '';
      changed = true;
    }
  }
  return changed ? JSON.stringify(raw, null, 2) : text;
}

export class InventoryStore {
  readonly file: string;
  readonly snapshots: string;
  private readonly backup: string;
  private baseline?: string;
  notice?: string;

  constructor(
    readonly dir: string,
    private readonly canWrite: () => boolean = () => true,
  ) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, USER_FILE);
    this.backup = path.join(dir, 'user-data.bak.json');
    this.snapshots = path.join(dir, 'backups');
  }

  private daily() {
    if (!fs.existsSync(this.snapshots)) return [];
    return fs
      .readdirSync(this.snapshots)
      .filter((f) => DAILY_FILE.test(f))
      .sort()
      .map((f) => path.join(this.snapshots, f));
  }

  private checkWriter() {
    if (!this.canWrite()) throw new Error('桌面端已接管，后台同步暂停写入');
  }

  load<T>(decode: (raw: unknown) => T, empty: () => T, encode: (state: T) => string): T {
    return withInventoryLock(this.dir, () => {
      if (fs.existsSync(this.file)) {
        const text = fs.readFileSync(this.file, 'utf8');
        try {
          const state = parseLocal(text, decode);
          this.baseline = text;
          return state;
        } catch (err) {
          if (err instanceof IncompatibleVersion) throw err;
          this.checkWriter();
          // 留存损坏文件，即使后面的恢复写盘失败也可以再试。
          atomicWrite(path.join(this.dir, 'user-data.damaged-' + Date.now() + '.json'), text);
          this.notice = '原文件已损坏，已在数据文件夹里保留原件';
        }
      }
      this.checkWriter();
      const legacy = ['bambuman-db.json', 'bambuman-db.bak.json'].map((f) => path.join(this.dir, f));
      let state: T | undefined;
      const candidates = [this.backup, ...this.daily().reverse(), ...legacy].filter((f) => fs.existsSync(f));
      for (const candidate of candidates) {
        const text = fs.readFileSync(candidate, 'utf8');
        try {
          state = parseLocal(text, decode);
        } catch (err) {
          if (err instanceof IncompatibleVersion) throw err;
          continue;
        }
        if (!legacy.includes(candidate) || this.notice) {
          const when = fs.statSync(candidate).mtime.toLocaleString('zh-CN');
          this.notice =
            '已从' +
            (legacy.includes(candidate) ? '旧版本' : '自动备份') +
            '恢复数据（' +
            when +
            '），请核对最近的改动';
        }
        break;
      }
      if (!state && (this.notice || candidates.length)) {
        throw new Error('库存文件读不出来，没有可用的自动备份。已保留原文件，请检查数据文件夹');
      }
      const result = state ?? empty();
      const text = encode(result);
      atomicWrite(this.file, text);
      this.baseline = text;
      return result;
    });
  }

  save(content: string, snapshot?: string) {
    withInventoryLock(this.dir, () => {
      this.checkWriter();
      if (!fs.existsSync(this.file)) throw new RevisionConflict();
      const current = fs.readFileSync(this.file, 'utf8');
      if (this.baseline !== current) throw new RevisionConflict();
      fs.mkdirSync(this.snapshots, { recursive: true, mode: 0o700 });
      const snapshotData = backupContent(current);
      const today = new Date();
      const day = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
        .map((x) => String(x).padStart(2, '0'))
        .join('-');
      const target = path.join(this.snapshots, day + '.json');
      if (!fs.existsSync(target)) {
        atomicWrite(target, snapshotData);
        for (const expired of this.daily().slice(0, -KEEP_DAYS)) fs.unlinkSync(expired);
      }
      if (snapshot) atomicWrite(path.join(this.snapshots, snapshot), snapshotData);
      atomicWrite(this.backup, snapshotData);
      atomicWrite(this.file, content);
      this.baseline = content;
    });
  }
}
