import dgram from 'node:dgram';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isIPv4 } from 'node:net';
import { serialKey } from '../src/shared/printers';
import type { PrinterIdentity } from '../src/shared/types';

const target = 'urn:bambulab-com:device:3dprinter:1';
const search = Buffer.from(
  [
    'M-SEARCH * HTTP/1.1',
    'HOST: 239.255.255.250:2021',
    'MAN: "ssdp:discover"',
    'MX: 1',
    'ST: ' + target,
    '',
    '',
  ].join('\r\n'),
);

export function isLocalPrinterIp(ip: string) {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)
  );
}

export function parsePrinterIdentity(data: Buffer): PrinterIdentity | null {
  if (data.length > 8192) return null;
  const [status, ...lines] = data.toString('utf8').split(/\r?\n/);
  if (!/^HTTP\/1\.[01] 200\b/i.test(status)) return null;
  const h = new Map<string, string>();
  for (const line of lines) {
    if (!line) break;
    const split = line.indexOf(':');
    if (split <= 0) continue;
    const key = line.slice(0, split).trim().toLowerCase();
    if (key === 'usn' && h.has(key)) return null;
    h.set(key, line.slice(split + 1).trim());
  }
  if (h.get('st')?.toLowerCase() !== target) return null;
  const serial = serialKey(h.get('usn') ?? '');
  if (!/^[A-Z0-9]{6,32}$/.test(serial)) return null;
  const name = h
    .get('devname.bambu.com')
    ?.replace(/[\p{Cc}\p{Cf}\ufffd]/gu, '')
    .trim();
  const modelId = h.get('devmodel.bambu.com')?.toUpperCase();
  return {
    serial,
    deviceName: name && name.toUpperCase() !== serial ? Array.from(name).slice(0, 64).join('') : undefined,
    modelId: modelId && /^[A-Z0-9-]{1,24}$/.test(modelId) ? modelId : undefined,
  };
}

/** 仅向填写的局域网地址单播。使用临时端口，与 Bambu Studio 共存，不发送访问码。 */
export function identifyPrinter(ip: string): Promise<PrinterIdentity | null> {
  if (!isLocalPrinterIp(ip)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let done = false;
    function finish(value: PrinterIdentity | null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* 尚未绑定 */
      }
      resolve(value);
    }
    const timer = setTimeout(() => finish(null), 1500);
    socket.on('error', () => finish(null));
    socket.on('message', (data, from) => {
      if (from.address !== ip) return;
      const device = parsePrinterIdentity(data);
      if (device) finish(device);
    });
    socket.send(search, 2021, ip);
  });
}

/** 只找已经保存的完整序列号。广播回复只用于找候选地址，不能作为信任凭证。 */
export async function discoverSavedPrinter(serial: string) {
  const expected = serialKey(serial);
  if (!/^[A-Z0-9]{6,32}$/.test(expected)) return null;
  const ip = await new Promise<string | null>((resolve) => {
    const socket = dgram.createSocket('udp4');
    const matches = new Set<string>();
    let done = false;
    function finish(result: string | null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* 尚未绑定 */
      }
      resolve(result);
    }
    const timer = setTimeout(() => finish(matches.size === 1 ? [...matches][0] : null), 1600);
    socket.on('error', () => finish(null));
    socket.on('message', (data, from) => {
      if (isLocalPrinterIp(from.address) && parsePrinterIdentity(data)?.serial === expected) {
        matches.add(from.address);
        if (matches.size > 1) finish(null);
      }
    });
    socket.bind(0, () => {
      if (done) return;
      try {
        socket.setMulticastTTL(1);
        socket.send(search, 2021, '239.255.255.250');
      } catch {
        finish(null);
      }
    });
  });
  if (!ip) return null;
  const identity = await identifyPrinter(ip);
  return identity?.serial === expected ? { ip, identity } : null;
}

// 使用本机 Bambu Studio 自带的打印机 CA，不从网络下载或接受发现报文中的证书。
export function printerAuthority() {
  if (process.platform !== 'darwin') return undefined;
  for (const dir of ['/Applications', join(homedir(), 'Applications')]) {
    try {
      const ca = readFileSync(join(dir, 'BambuStudio.app/Contents/Resources/cert/printer.cer'));
      if (ca.includes('-----BEGIN CERTIFICATE-----')) return ca;
    } catch {
      /* 未安装或版本不带证书时，需要用户手动确认新地址 */
    }
  }
}
