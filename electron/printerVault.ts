import { serialKey } from '../src/shared/printers';
import type { AppSettings, PrinterConfig } from '../src/shared/types';
import type { InventoryDB } from './db';

interface Keychain {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(value: string): Promise<Buffer>;
  decryptStringAsync(data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

const unavailable = '系统钥匙串不可用，访问码未保存。请解锁钥匙串或稍后重新连接。';
const locked = '无法读取这台打印机的访问码，请解锁钥匙串或重新输入访问码。';

/** 加密内容与完整机身序列号绑定，磁盘上的密文不能被移到另一台机器的配置。 */
export class PrinterVault {
  constructor(private storage: Keychain) {}

  async protect(profile: PrinterConfig): Promise<PrinterConfig> {
    const { accessCode, protectedAccessCode, hasAccessCode, ...config } = profile;
    if (!accessCode.trim()) throw new Error('请填写打印机访问码');
    try {
      if (!(await this.storage.isAsyncEncryptionAvailable())) throw new Error(unavailable);
      const encrypted = await this.storage.encryptStringAsync(
        JSON.stringify({
          version: 1,
          serial: serialKey(config.serial),
          code: accessCode.trim(),
        }),
      );
      if (!encrypted.length) throw new Error(unavailable);
      return { ...config, accessCode: '', protectedAccessCode: encrypted.toString('base64') };
    } catch {
      throw new Error(unavailable);
    }
  }

  async unlock(profile: PrinterConfig) {
    if (!profile.protectedAccessCode) return { accessCode: profile.accessCode, rotate: !!profile.accessCode };
    try {
      const { result, shouldReEncrypt } = await this.storage.decryptStringAsync(
        Buffer.from(profile.protectedAccessCode, 'base64'),
      );
      const parsed = JSON.parse(result);
      if (
        parsed?.version !== 1 ||
        parsed.serial !== serialKey(profile.serial) ||
        typeof parsed.code !== 'string' ||
        !parsed.code.trim()
      )
        throw new Error(locked);
      return { accessCode: parsed.code, rotate: shouldReEncrypt };
    } catch {
      throw new Error(locked);
    }
  }

  async migrate(db: InventoryDB) {
    const settings = db.getSettings();
    let changed = false;
    const convert = async (p: PrinterConfig) => {
      if (!p.accessCode?.trim()) return p;
      changed = true;
      return this.protect(p);
    };
    const printer = settings.printer && (await convert(settings.printer));
    const additionalPrinters =
      settings.additionalPrinters && (await Promise.all(settings.additionalPrinters.map(convert)));
    if (changed) {
      const current = db.getSettings();
      if (
        JSON.stringify(current.printer) !== JSON.stringify(settings.printer) ||
        JSON.stringify(current.additionalPrinters) !== JSON.stringify(settings.additionalPrinters)
      )
        throw new Error('设备配置刚刚改变，请稍后重试');
      db.updateSettings({ printer, additionalPrinters });
    }
    return changed;
  }
}

export function withoutCredentials(settings: AppSettings, includeHint = false): AppSettings {
  const clean = (p: PrinterConfig): PrinterConfig => {
    const { protectedAccessCode, accessCode, hasAccessCode, ...rest } = p;
    return {
      ...rest,
      accessCode: '',
      ...(includeHint ? { hasAccessCode: !!(accessCode || protectedAccessCode) } : {}),
    };
  };
  return {
    ...settings,
    printer: settings.printer && clean(settings.printer),
    additionalPrinters: settings.additionalPrinters?.map(clean),
  };
}
