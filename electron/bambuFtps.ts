import { printerTls } from './printerTls';
import { readSliceConfig } from './modelArchive';
import path from 'node:path';
import tls from 'node:tls';
import { sliceUsage, taskPlate } from './sliceWeights';

export interface FetchSliceInfoOptions {
  serial: string;
  ip: string;
  accessCode: string;
  port?: number;
  loopbackCa?: Buffer;
  gcodeFile?: string;
  subtaskName?: string;
  timeoutMs?: number;
}

export interface FetchSliceInfoResult {
  ok: boolean;
  remotePath?: string;
  weights?: Map<number, number>;
  multiplePlates?: boolean;
  selectedPlate?: number;
  error?: string;
}

interface FtpResponse {
  code: number;
  lines: string[];
  raw: string;
}

class ImplicitFtpsClient {
  private socket: tls.TLSSocket | null = null;
  private lineBuffer = '';
  private pendingLines: string[] = [];
  private responseQueue: FtpResponse[] = [];
  private waiter: ((res: FtpResponse) => void) | null = null;
  private waiterReject: ((err: Error) => void) | null = null;
  private currentMultiCode: number | null = null;
  private closedError: Error | null = null;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs: number,
    private readonly secure: tls.ConnectionOptions,
  ) {}

  async connect(): Promise<FtpResponse> {
    return new Promise<FtpResponse>((resolve, reject) => {
      const sock = tls.connect({
        host: this.host,
        port: this.port,
        ...this.secure,
      });
      this.socket = sock;
      sock.setTimeout(this.timeoutMs);

      const onError = (err: Error) => {
        this.closedError = err;
        if (this.waiterReject) {
          const rej = this.waiterReject;
          this.waiter = null;
          this.waiterReject = null;
          rej(err);
        } else {
          reject(err);
        }
      };

      sock.on('error', onError);
      sock.on('timeout', () => {
        sock.destroy(new Error(`FTPS 连接超时 (${this.host}:${this.port})`));
      });
      sock.on('close', () => {
        if (!this.closedError) {
          this.closedError = new Error('FTPS 连接已关闭');
        }
        if (this.waiterReject) {
          const rej = this.waiterReject;
          this.waiter = null;
          this.waiterReject = null;
          rej(this.closedError);
        }
      });

      sock.on('data', (chunk: Buffer) => {
        this.lineBuffer += chunk.toString('utf-8');
        let idx: number;
        while ((idx = this.lineBuffer.indexOf('\n')) !== -1) {
          const line = this.lineBuffer.slice(0, idx).replace(/\r$/, '');
          this.lineBuffer = this.lineBuffer.slice(idx + 1);
          this.handleLine(line);
        }
      });

      this.readResponse().then(resolve, reject);
    });
  }

  private handleLine(line: string): void {
    this.pendingLines.push(line);
    const match = line.match(/^(\d{3})([ -])/);
    if (match) {
      const code = parseInt(match[1], 10);
      const sep = match[2];
      if (sep === '-') {
        this.currentMultiCode = code;
        return;
      }
      if (this.currentMultiCode === null || this.currentMultiCode === code) {
        this.currentMultiCode = null;
        const res: FtpResponse = {
          code,
          lines: this.pendingLines.splice(0),
          raw: '',
        };
        res.raw = res.lines.join('\n');
        if (this.waiter) {
          const cb = this.waiter;
          this.waiter = null;
          this.waiterReject = null;
          cb(res);
        } else {
          this.responseQueue.push(res);
        }
      }
    }
  }

  private readResponse(): Promise<FtpResponse> {
    if (this.responseQueue.length > 0) {
      return Promise.resolve(this.responseQueue.shift()!);
    }
    if (this.closedError) {
      return Promise.reject(this.closedError);
    }
    return new Promise<FtpResponse>((resolve, reject) => {
      this.waiter = resolve;
      this.waiterReject = reject;
    });
  }

  async command(cmd: string): Promise<FtpResponse> {
    if (/[\r\n\0]/.test(cmd)) throw new Error('无效的设备文件参数');
    if (!this.socket || this.socket.destroyed) {
      throw new Error('FTPS 控制连接不可用');
    }
    this.pendingLines = [];
    this.responseQueue = [];
    this.currentMultiCode = null;
    const p = this.readResponse();
    this.socket.write(`${cmd}\r\n`);
    return p;
  }

  private async openPasvDataSocket(): Promise<tls.TLSSocket> {
    const res = await this.command('PASV');
    if (res.code !== 227) {
      throw new Error(`PASV 失败 (${res.code}): ${res.raw}`);
    }
    const m = res.raw.match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/);
    if (!m) {
      throw new Error(`无法解析 PASV 地址: ${res.raw}`);
    }
    const dataPort = parseInt(m[5], 10) * 256 + parseInt(m[6], 10);
    // Prefer reusing the control socket TLS session (required by Bambu vsftpd)
    const session = this.socket?.getSession();
    const connectOpts: tls.ConnectionOptions = {
      host: this.host,
      port: dataPort,
      ...this.secure,
      ...(session ? { session } : {}),
    };

    const attemptConnect = (opts: tls.ConnectionOptions) =>
      new Promise<tls.TLSSocket>((resolve, reject) => {
        const ds = tls.connect(opts);
        ds.setTimeout(this.timeoutMs);
        const onFail = (err: Error) => {
          ds.destroy();
          reject(err);
        };
        ds.once('error', onFail);
        ds.once('timeout', () => onFail(new Error('FTPS 数据连接超时')));
        ds.once('secureConnect', () => {
          ds.removeListener('error', onFail);
          resolve(ds);
        });
      });

    try {
      return await attemptConnect(connectOpts);
    } catch (err) {
      if (session) {
        // Fallback without TLS session reuse if server rejects cached session
        return await attemptConnect({
          host: this.host,
          port: dataPort,
          ...this.secure,
        });
      }
      throw err;
    }
  }

  async login(user: string, pass: string): Promise<void> {
    const uRes = await this.command(`USER ${user}`);
    if (uRes.code !== 331 && uRes.code !== 230) {
      throw new Error(`USER 失败 (${uRes.code}): ${uRes.raw}`);
    }
    if (uRes.code === 331) {
      const pRes = await this.command(`PASS ${pass}`);
      if (pRes.code !== 230) {
        throw new Error(`FTPS 认证失败 (${pRes.code})`);
      }
    }
    await this.command('PBSZ 0').catch(() => undefined);
    await this.command('PROT P').catch(() => undefined);
    await this.command('TYPE I').catch(() => undefined);
  }

  async listDir(dir: string): Promise<string[]> {
    const dataSock = await this.openPasvDataSocket();
    const chunks: Buffer[] = [];
    const dataDone = new Promise<void>((resolve) => {
      dataSock.on('data', (c: Buffer) => chunks.push(c));
      dataSock.once('end', () => resolve());
      dataSock.once('close', () => resolve());
      dataSock.once('error', () => resolve());
    });

    const cmdRes = await this.command(`NLST ${dir}`);
    if (cmdRes.code !== 150 && cmdRes.code !== 125) {
      dataSock.destroy();
      return [];
    }
    await dataDone;
    await this.readResponse().catch(() => undefined);
    return Buffer.concat(chunks)
      .toString('utf-8')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async downloadFile(remotePath: string, maxBytes = 64 * 1024 * 1024): Promise<Buffer | null> {
    const dataSock = await this.openPasvDataSocket();
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    const dataDone = new Promise<void>((resolve, reject) => {
      dataSock.on('data', (c: Buffer) => {
        total += c.length;
        if (total > maxBytes) {
          tooLarge = true;
          dataSock.destroy(new Error('文件超出大小上限'));
          return;
        }
        chunks.push(c);
      });
      dataSock.once('end', () => resolve());
      dataSock.once('close', () => resolve());
      dataSock.once('error', (err) => {
        if (tooLarge) reject(err);
        else resolve();
      });
    });

    const cmdRes = await this.command(`RETR ${remotePath}`);
    if (cmdRes.code !== 150 && cmdRes.code !== 125) {
      dataSock.destroy();
      return null;
    }
    await dataDone;
    const endRes = await this.readResponse().catch(() => undefined);
    if (endRes && endRes.code >= 400) {
      return null;
    }
    if (total === 0) return null;
    return Buffer.concat(chunks);
  }

  close(): void {
    if (this.socket && !this.socket.destroyed) {
      try {
        this.socket.write('QUIT\r\n');
      } catch {
        // ignore
      }
      this.socket.destroy();
    }
    this.socket = null;
  }
}

function normalizeRemotePath(p: string): string {
  const cleaned = p.trim().replace(/\\/g, '/');
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

function stripExt(name: string): string {
  return name.replace(/\.(3mf|gcode\.3mf|gcode)$/i, '').toLowerCase();
}

function buildCandidates(gcodeFile?: string, subtaskName?: string): string[] {
  const seen = new Set<string>();
  const add = (candidate: string) => {
    const norm = normalizeRemotePath(candidate);
    if (!seen.has(norm)) seen.add(norm);
  };

  if (gcodeFile && gcodeFile.trim()) {
    const norm = normalizeRemotePath(gcodeFile);
    if (/\.3mf$/i.test(norm)) {
      add(norm);
      const base = path.posix.basename(norm);
      add(`/cache/${base}`);
      add(`/${base}`);
      add(`/model/${base}`);
    }
  }

  if (subtaskName && subtaskName.trim()) {
    const raw = subtaskName.trim();
    const base = path.posix.basename(raw);
    const stem = base.replace(/\.(3mf|gcode\.3mf|gcode)$/i, '');
    if (stem) {
      add(`/cache/${stem}.3mf`);
      add(`/cache/${stem}.gcode.3mf`);
      add(`/${stem}.3mf`);
      add(`/model/${stem}.3mf`);
    }
  }

  return Array.from(seen);
}

export async function fetchSliceInfoFromPrinterFtps(
  opts: FetchSliceInfoOptions,
): Promise<FetchSliceInfoResult> {
  const port = opts.port ?? 990;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  let secure: tls.ConnectionOptions;
  try {
    secure = printerTls(opts.ip, opts.serial, port !== 990 ? opts.loopbackCa : undefined);
  } catch {
    return { ok: false, error: '切片连接的设备证书无法验证' };
  }
  const client = new ImplicitFtpsClient(opts.ip, port, timeoutMs, secure);

  let timer: NodeJS.Timeout | null = null;
  try {
    const work = (async (): Promise<FetchSliceInfoResult> => {
      const greet = await client.connect();
      if (greet.code !== 220) {
        return { ok: false, error: `FTPS 欢迎响应异常 (${greet.code})` };
      }
      await client.login('bblp', opts.accessCode);

      const candidates = buildCandidates(opts.gcodeFile, opts.subtaskName);
      let fileBuf: Buffer | null = null;
      let matchedPath: string | undefined;

      for (const candidate of candidates) {
        fileBuf = await client.downloadFile(candidate);
        if (fileBuf) {
          matchedPath = candidate;
          break;
        }
      }

      if (!fileBuf && opts.subtaskName) {
        const targetStem = stripExt(path.posix.basename(opts.subtaskName.trim()));
        for (const dir of ['/cache', '/']) {
          const entries = await client.listDir(dir);
          const hit = entries.find((entry) => {
            const base = path.posix.basename(entry);
            return /\.3mf$/i.test(base) && stripExt(base) === targetStem;
          });
          if (hit) {
            const remote = hit.startsWith('/') ? hit : `${dir === '/' ? '' : dir}/${hit}`;
            fileBuf = await client.downloadFile(remote);
            if (fileBuf) {
              matchedPath = remote;
              break;
            }
          }
        }
      }

      if (!fileBuf || !matchedPath) {
        return { ok: false, error: '未在打印机存储中找到对应的 .3mf 切片文件' };
      }

      const xml = await readSliceConfig(fileBuf);
      if (!xml) {
        return { ok: false, error: `${matchedPath} 中不包含 Metadata/slice_info.config` };
      }

      const usage = sliceUsage(xml, taskPlate(opts.gcodeFile));
      return { ok: true, remotePath: matchedPath, ...usage };
    })();

    const deadline = new Promise<FetchSliceInfoResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({ ok: false, error: `FTPS 读取切片信息超时 (${timeoutMs}ms)` });
      }, timeoutMs);
    });

    return await Promise.race([work, deadline]);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer) clearTimeout(timer);
    client.close();
  }
}
