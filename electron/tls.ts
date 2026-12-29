import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NetworkInterfaceOption } from '../src/shared/types';

function scoreInterface(name: string, address: string): number {
  let score = 0;
  if (name === 'en0') score += 50;
  else if (name === 'en1') score += 40;
  else if (name.startsWith('en')) score += 25;

  if (address.startsWith('192.168.')) score += 30;
  else if (address.startsWith('10.')) score += 20;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score += 15;

  return score;
}

export function getLanIPv4Addresses(): NetworkInterfaceOption[] {
  const interfaces = os.networkInterfaces();
  const candidates: Array<NetworkInterfaceOption & { score: number }> = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && info.address) {
        // Skip link-local 169.254.x.x addresses
        if (!/^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(info.address)) continue;
        candidates.push({
          name,
          address: info.address,
          score: scoreInterface(name, info.address),
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.map(({ name, address }) => ({ name, address }));
}

interface CertMeta {
  ip: string;
  createdAt: number;
  expiresAt: number;
}

export function ensureSelfSignedCert(
  certDir: string,
  ip: string,
): { key: Buffer; cert: Buffer; certPath: string; keyPath: string } {
  fs.mkdirSync(certDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(certDir, 0o700);
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  const metaPath = path.join(certDir, 'meta.json');
  const cnfPath = path.join(certDir, 'openssl.cnf');

  const now = Date.now();
  if (fs.existsSync(keyPath) && fs.existsSync(certPath) && fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as CertMeta;
      // Reuse cert if IP matches and at least 7 days remain
      if (meta.ip === ip && meta.expiresAt - now > 7 * 24 * 60 * 60 * 1000) {
        fs.chmodSync(keyPath, 0o600);
        return {
          key: fs.readFileSync(keyPath),
          cert: fs.readFileSync(certPath),
          certPath,
          keyPath,
        };
      }
    } catch {
      // Regenerate below
    }
  }

  const isIpAddress = /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
  const sanEntries = isIpAddress
    ? `IP.1 = ${ip}\nIP.2 = 127.0.0.1\nDNS.1 = localhost`
    : `DNS.1 = ${ip}\nDNS.2 = localhost\nIP.1 = 127.0.0.1`;

  const cnf = `[req]
default_bits = 2048
prompt = no
default_md = sha256
distinguished_name = dn
x509_extensions = v3_req

[dn]
CN = BambuMan LAN Companion
O = BambuMan Local

[v3_req]
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
${sanEntries}
`;

  fs.writeFileSync(cnfPath, cnf, 'utf-8');

  const opensslBin = fs.existsSync('/usr/bin/openssl') ? '/usr/bin/openssl' : 'openssl';
  execFileSync(
    opensslBin,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '365',
      '-config',
      cnfPath,
    ],
    { stdio: 'pipe' },
  );

  fs.chmodSync(keyPath, 0o600);
  const meta: CertMeta = {
    ip,
    createdAt: now,
    expiresAt: now + 365 * 24 * 60 * 60 * 1000,
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');

  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
    certPath,
    keyPath,
  };
}
