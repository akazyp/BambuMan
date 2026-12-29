import type { ConnectionOptions } from 'node:tls';
import { isLocalPrinterIp, printerAuthority } from './printerDiscovery';
import { serialKey } from '../src/shared/printers';

/** 只允许隔离测试代理在回环地址使用临时证书。生产网络必须同时匹配厂商根证书和完整机身序列号。 */
export function printerTls(host: string, serial: string, loopbackCa?: Buffer): ConnectionOptions {
  if (loopbackCa && (host === '127.0.0.1' || host === 'localhost')) {
    return { ca: loopbackCa, minVersion: 'TLSv1.2', rejectUnauthorized: true };
  }
  if (!isLocalPrinterIp(host)) throw new Error('请填写打印机在本地网络中的 IPv4 地址');
  const ca = printerAuthority();
  if (!ca) throw new Error('未找到打印机信任证书，请先安装或更新 Bambu Studio，再连接打印机');
  return {
    ca,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
    checkServerIdentity: (_host, certificate) => {
      const cn = certificate.subject?.CN;
      if (typeof cn !== 'string' || !serial || serialKey(cn) !== serialKey(serial)) {
        return new Error('打印机证书与序列号不符');
      }
    },
  };
}
