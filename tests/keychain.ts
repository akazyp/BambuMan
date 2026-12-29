import { randomBytes } from 'node:crypto';
import { PrinterVault } from '../electron/printerVault';

// 只在测试进程内保存数据。回归测试没有读写系统钥匙串的权限需求。
export function fakeKeychain() {
  const records = new Map<string, string>();
  const state = { enabled: true, rotate: false };
  const vault = new PrinterVault({
    async isAsyncEncryptionAvailable() {
      return state.enabled;
    },
    async encryptStringAsync(plain) {
      const identifier = randomBytes(32);
      records.set(identifier.toString('base64'), plain);
      return identifier;
    },
    async decryptStringAsync(data) {
      const result = records.get(data.toString('base64'));
      if (!result || !state.enabled) throw new Error('locked');
      return { result, shouldReEncrypt: state.rotate };
    },
  });
  return { vault, state };
}
