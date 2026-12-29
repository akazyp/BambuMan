import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 512 * 1024;
let logFile = '';

/** 仅在写日志时使用。用户数据文件中的真实字段由相应模块单独保护。 */
export function redact(value: string): string {
  return value
    .slice(0, 8192)
    .replace(/(?:https?|wss?|ftps?|mqtts?):\/\/[^\s"'<>]+/gi, '[链接]')
    .replace(/(?:authorization\s*[:=]\s*)?bearer\s+\S+/gi, '[认证]')
    .replace(
      /((?:protectedAccessCode|access[_-]?code|password|token|serial(?:Number)?|访问码|序列号)["']?\s*[:=：]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      '$1[隐藏]',
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[地址]')
    .replace(/\/(?:Users|Volumes|private|var|home|tmp|Applications)\/[^\n\r)"']*/g, '[路径]')
    .replace(/\b[A-Z0-9]{12,24}\b/g, '[标识]')
    .replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ');
}

export function initLog(userDataDir: string): void {
  const dir = path.join(userDataDir, 'logs');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  logFile = path.join(dir, 'app.log');
  process.on('uncaughtException', (err) => logError('uncaughtException', err));
  process.on('unhandledRejection', (err) => logError('unhandledRejection', err));
}

export function logError(where: string, err: unknown): void {
  const detail = redact(err instanceof Error ? (err.stack ?? err.message) : String(err));
  console.error('[' + where + ']', detail);
  if (!logFile) return;
  try {
    const { O_CREAT, O_WRONLY, O_APPEND, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const open = () => fs.openSync(logFile, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
    for (let attempt = 0; attempt < 2; attempt++) {
      const fd = open();
      try {
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1) return;
        if (info.mode & 0o077) fs.fchmodSync(fd, 0o600);
        if (!attempt && info.size > MAX_BYTES) {
          fs.renameSync(logFile, path.join(path.dirname(logFile), 'app.old.log'));
          continue;
        }
        fs.writeFileSync(fd, new Date().toISOString() + ' [' + where + '] ' + detail + '\n', 'utf8');
        return;
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    // 日志写不进去不影响使用
  }
}
