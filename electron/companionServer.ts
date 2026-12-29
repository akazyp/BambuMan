import { authenticatePhone, matchingOrigin, matchesToken } from './phoneSession';
import { mobileAssets } from './mobileAssets';
import { ScanSession, AUTH_ERROR } from './scanSession';
import { mobileCatalog } from './mobileCatalog';
import { HttpError } from './scanLedger';
import { feedChoices, isFeed } from '../src/shared/feeds';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import { userGuide, type GuideContext } from '../src/shared/guidance';
import type {
  CompanionStatus,
  DatabaseSchema,
  DesktopEvent,
  FilamentSpec,
  LabelConfirmInput,
  OcrResultPayload,
  PrinterLiveStatus,
  ScanMode,
  SpoolFormat,
} from '../src/shared/types';
import type { InventoryDB } from './db';
import { logError } from './log';
import { ensureSelfSignedCert, getLanIPv4Addresses } from './tls';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

export interface CompanionServerOptions {
  db: InventoryDB;
  certDir: string;
  staticDir: string;
  ocrBinaryPath?: string;
  underRosetta?: boolean;
  preferredPort?: number;
  printerStatuses?: () => PrinterLiveStatus[];
  onEvent: (event: DesktopEvent) => void;
}

interface IncomingPhoneMessage {
  operationId?: string;
  epoch?: string;
  type: 'scan' | 'set_mode' | 'ping';
  code?: string;
  mode?: ScanMode;
  spoolFormat?: SpoolFormat;
}

export class CompanionServer {
  private readonly db: InventoryDB;
  private readonly session: ScanSession;
  private readonly certDir: string;
  private readonly staticDir: string;
  private readonly preferredPort: number;
  private readonly printerStatuses?: () => PrinterLiveStatus[];
  private readonly onEvent: (event: DesktopEvent) => void;
  private token: string;
  private certificateFingerprint?: string;
  private staticFiles?: Set<string>;
  private lifecycle: Promise<unknown> = Promise.resolve();

  private server: http.Server | https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private ticket(req: http.IncomingMessage, route: string, body: unknown) {
    return this.session.ledger.request(
      req.headers['x-bambu-epoch'],
      req.headers['x-operation-id'],
      route,
      body,
    );
  }
  private protocol: 'https' | 'http' = 'https';
  private port = 18443;
  private ip = '127.0.0.1';
  private qrDataUrl = '';
  private tlsEnabled = false;
  private tlsError?: string;
  private running = false;

  constructor(options: CompanionServerOptions) {
    this.db = options.db;
    this.printerStatuses = options.printerStatuses;
    this.certDir = options.certDir;
    this.staticDir = options.staticDir;
    this.session = new ScanSession(
      options.db,
      options.onEvent,
      () => this.token,
      options.ocrBinaryPath ?? path.join(__dirname, 'bambu-ocr'),
      options.underRosetta ?? false,
    );
    this.preferredPort = options.preferredPort ?? 18443;
    this.onEvent = options.onEvent;
    this.token = crypto.randomBytes(24).toString('hex');
  }

  processOcrImageFile(...args: Parameters<ScanSession['processOcrImageFile']>) {
    return this.session.processOcrImageFile(...args);
  }
  confirmLabel(...args: Parameters<ScanSession['confirmLabel']>) {
    return this.session.confirmLabel(...args);
  }

  start(requestedIp?: string): Promise<CompanionStatus> {
    const next = this.lifecycle.then(() => this.open(requestedIp));
    this.lifecycle = next.catch(() => {});
    return next;
  }

  private async open(requestedIp?: string): Promise<CompanionStatus> {
    if (this.running && (!requestedIp || requestedIp === this.ip)) return this.getStatus();
    await this.close();

    const availableIps = getLanIPv4Addresses();
    if (requestedIp && requestedIp !== '127.0.0.1' && !availableIps.some((i) => i.address === requestedIp)) {
      throw new Error('所选局域网地址已不可用，请刷新后重试');
    }
    const savedIp = this.db.getSettings().preferredInterface;
    const chosenIp =
      requestedIp ||
      (savedIp && availableIps.some((i) => i.address === savedIp) ? savedIp : undefined) ||
      availableIps[0]?.address;
    if (!chosenIp) throw new Error('没有可用的局域网地址，请先连接 Wi-Fi 或有线网络');

    this.ip = chosenIp;
    this.tlsError = undefined;

    let server: https.Server;
    const session = this.token;
    try {
      const { key, cert } = ensureSelfSignedCert(this.certDir, this.ip);
      this.certificateFingerprint = new crypto.X509Certificate(cert).fingerprint256;
      server = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, (req, res) => {
        if (!matchingOrigin(req, this.ip + ':' + this.port)) {
          res.writeHead(403);
          res.end();
          return;
        }
        if (session !== this.token || !this.running) {
          res.writeHead(401);
          res.end();
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
        res.setHeader(
          'Content-Security-Policy',
          [
            "default-src 'self'",
            "base-uri 'none'",
            "object-src 'none'",
            "frame-ancestors 'none'",
            "form-action 'none'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' blob: data:",
            "media-src 'self' blob:",
            "connect-src 'self' wss://" + this.ip + ':' + this.port,
          ].join('; '),
        );
        void this.handleHttpRequest(req, res);
      });
      server.requestTimeout = 30000;
      this.tlsEnabled = true;
    } catch (err) {
      logError('companion:tls', err);
      this.tlsEnabled = false;
      this.tlsError = '安全连接未就绪，手机扫码未开启。请检查证书或改用电脑识别照片';
      throw new Error(this.tlsError, { cause: err });
    }
    const boundPort = await this.listenWithRetry(server, this.preferredPort, 15);
    server.on('error', (err) => {
      logError('companion:server', err);
    });
    this.port = boundPort;
    this.server = server;

    const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16384 });
    wss.on('connection', (ws, req) => {
      authenticatePhone(
        ws,
        req,
        this.ip + ':' + this.port,
        session,
        () => this.running && this.token === session && wss.clients.size <= 32,
        () => this.handleWsConnection(ws, session),
      );
    });
    wss.on('error', (err) => {
      logError('companion:wss', err);
    });
    this.wss = wss;

    this.running = true;
    try {
      await this.refreshQr();
    } catch (err) {
      await this.close();
      throw err;
    }
    return this.getStatus();
  }

  stop(): Promise<void> {
    this.token = crypto.randomBytes(24).toString('hex');
    const next = this.lifecycle.then(() => this.close());
    this.lifecycle = next.catch(() => {});
    return next;
  }

  private async close(): Promise<void> {
    this.running = false;
    this.qrDataUrl = '';
    this.token = crypto.randomBytes(24).toString('hex');
    this.tlsEnabled = false;
    this.certificateFingerprint = undefined;
    this.staticFiles = undefined;
    this.session.resetMobile();

    for (const ws of this.wss?.clients ?? this.clients) {
      try {
        ws.close(4001, AUTH_ERROR);
        setTimeout(() => ws.terminate(), 300).unref();
      } catch {
        // ignore
      }
    }
    this.clients.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }

    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
        this.server!.closeAllConnections();
      });
      this.server = null;
    }
  }

  async switchIp(newIp: string): Promise<CompanionStatus> {
    const status = await this.start(newIp);
    this.db.updateSettings({ preferredInterface: newIp });
    return status;
  }

  setMode(mode: ScanMode): CompanionStatus {
    if (mode !== 'add' && mode !== 'lookup') throw new HttpError(400, '请选择有效模式');
    this.session.clearFrames();
    const state = this.db.updateSettings({ scanMode: mode });
    this.notifyScanDefaults(state.settings);
    this.onEvent({ type: 'mode_changed', mode, state });
    return this.getStatus();
  }

  notifyPlacement(): void {
    this.broadcast({ type: 'placement_changed' });
  }

  notifyCatalogChanged(): void {
    this.session.clearFrames();
    this.broadcast({ type: 'catalog_changed' });
  }

  notifyScanDefaults(settings: { scanMode: ScanMode; defaultScanFormat: SpoolFormat }): void {
    this.broadcast({
      type: 'mode_sync',
      epoch: this.db.scanEpoch,
      mode: settings.scanMode,
      defaultScanFormat: settings.defaultScanFormat,
    });
  }

  notifyBarcodeBound(code: string, spec: FilamentSpec, totalCount: number): void {
    const brand = this.db.getBrandById(spec.brandId);
    const summary = this.db.getSpecInventorySummary(spec.id);
    this.broadcast({
      type: 'scan_result',
      status: 'bound',
      code,
      spec,
      brandName: brand?.shortName ?? brand?.name ?? '自定义',
      totalCount: summary.activeCount || totalCount,
      unopenedCount: summary.unopenedCount,
      openedCount: summary.openedCount + summary.inAmsCount,
      totalRemainingG: summary.totalRemainingG,
      locations: summary.locations,
    });
  }

  private sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
    if (res.headersSent || res.destroyed || res.writableEnded || res.socket?.destroyed) return;
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  }

  private verifyToken(res: http.ServerResponse, req: http.IncomingMessage) {
    const match = /^Bearer ([a-f0-9]{48})$/.exec(req.headers.authorization ?? '');
    if (!matchesToken(match?.[1], this.token)) {
      this.sendJson(res, 401, { error: AUTH_ERROR });
      return false;
    }
    return true;
  }

  private async readJsonBody(
    req: http.IncomingMessage,
    maxBytes: number,
    oversizeMessage: string,
  ): Promise<Record<string, unknown>> {
    const session = this.token;
    const contentLengthHeader = req.headers['content-length'];
    const declaredLength = typeof contentLengthHeader === 'string' ? Number(contentLengthHeader) : Number.NaN;
    let oversized = Number.isFinite(declaredLength) && declaredLength > maxBytes;

    const chunks: Buffer[] = [];
    let total = 0;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };

      const onData = (chunk: Buffer) => {
        total += chunk.length;
        if (oversized || total > maxBytes) {
          if (!oversized) {
            oversized = true;
            chunks.length = 0;
          }
          // 丢弃超出上限的后续请求体，不调用 req.destroy()，确保客户端能稳定收到 413 响应
          return;
        }
        chunks.push(chunk);
      };

      const onEnd = () => {
        if (oversized) {
          done(new HttpError(413, oversizeMessage));
          return;
        }
        done();
      };

      const onAborted = () => {
        chunks.length = 0;
        done(new HttpError(499, '连接已中断，请重试'));
      };

      const onClose = () => {
        if (!req.complete) {
          chunks.length = 0;
          done(new HttpError(499, '连接已中断，请重试'));
        }
      };

      const onError = (err: Error) => {
        chunks.length = 0;
        done(err);
      };

      const cleanup = () => {
        req.off('data', onData);
        req.off('end', onEnd);
        req.off('aborted', onAborted);
        req.off('close', onClose);
        req.off('error', onError);
      };

      req.on('data', onData);
      req.once('end', onEnd);
      req.once('aborted', onAborted);
      req.once('close', onClose);
      req.once('error', onError);
    });

    const raw = Buffer.concat(chunks).toString('utf-8').trim();
    if (!raw) {
      throw new HttpError(400, '没有收到完整的数据，请重试一次');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HttpError(400, '提交的数据不完整，请刷新页面后重试');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, '提交的数据格式不对，请刷新页面后重试');
    }

    if (session !== this.token) throw new HttpError(401, AUTH_ERROR);
    const body = parsed as Record<string, unknown>;
    const route = req.url?.split('?')[0];
    const lookup = (route === '/api/ocr' || route === '/api/manual') && body.mode === 'lookup';
    this.session.ledger.check(req.headers['x-bambu-epoch'], lookup ? 'lookup' : 'add');
    return body;
  }

  private handleApiError(res: http.ServerResponse, err: unknown, where: string, context: GuideContext): void {
    if (err instanceof HttpError) {
      if (err.statusCode === 499) return;
      if (err.statusCode >= 500) {
        logError(where, err);
      }
      this.sendJson(res, err.statusCode, { error: err.message });
      return;
    }
    logError(where, err);
    this.sendJson(res, 500, { error: userGuide(err, context) });
  }

  private async listenWithRetry(
    server: http.Server | https.Server,
    startPort: number,
    maxTries: number,
  ): Promise<number> {
    let lastError: unknown;
    for (let offset = 0; offset < maxTries; offset++) {
      const port = startPort + offset;
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (err: Error) => {
            server.off('listening', onListening);
            reject(err);
          };
          const onListening = () => {
            server.off('error', onError);
            resolve();
          };
          server.once('error', onError);
          server.once('listening', onListening);
          server.listen(port, this.ip);
        });
        return port;
      } catch (err) {
        lastError = err;
      }
    }
    if (lastError) {
      logError('companion:listen', lastError);
      throw new Error(userGuide(lastError, 'companion'));
    }
    throw new Error('手机扫码所需的本地端口被其他程序占用了，请关闭冲突程序后重启应用');
  }

  private async refreshQr(): Promise<void> {
    const url = this.buildUrl();
    try {
      this.qrDataUrl = await QRCode.toDataURL(url, {
        width: 280,
        margin: 1,
        color: { dark: '#111827', light: '#FFFFFF' },
      });
    } catch (err) {
      logError('companion:qr', err);
      throw new Error(userGuide(err, 'companion'), { cause: err });
    }
  }

  private buildUrl(): string {
    return `${this.protocol}://${this.ip}:${this.port}/mobile.html#token=${encodeURIComponent(this.token)}`;
  }

  getStatus(): CompanionStatus {
    return {
      running: this.running,
      protocol: this.protocol,
      port: this.port,
      ip: this.ip,
      availableIps: getLanIPv4Addresses(),
      token: this.running ? this.token : '',
      url: this.running ? this.buildUrl() : '',
      qrDataUrl: this.qrDataUrl,
      connectedClients: this.clients.size,
      scanMode: this.db.scanMode,
      tlsEnabled: this.tlsEnabled,
      tlsError: this.tlsError,
      certificateFingerprint: this.running ? this.certificateFingerprint : undefined,
    };
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url ?? '/';
    let pathname = '/';
    try {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl, `${this.protocol}://${this.ip}:${this.port}`);
      } catch {
        this.sendJson(res, 400, { error: '请求地址格式不对，请重新扫电脑上的二维码打开' });
        return;
      }
      pathname = parsedUrl.pathname;
      const method = (req.method ?? 'GET').toUpperCase();

      if (pathname === '/health') {
        this.sendJson(res, 200, { ok: true, protocol: this.protocol, tlsEnabled: this.tlsEnabled });
        return;
      }

      if (pathname === '/api/info') {
        if (method !== 'GET') {
          this.sendJson(res, 405, { error: '请求方式不对，请刷新手机页面后重试' });
          return;
        }
        if (!this.verifyToken(res, req)) return;
        const state = this.db.getState();
        const activeSpools = state.spools.filter((s) => !s.sample && s.status !== 'empty').length;
        this.sendJson(res, 200, {
          epoch: this.db.scanEpoch,
          mode: state.settings.scanMode,
          defaultScanFormat: state.settings.defaultScanFormat,
          defaultScanLocation: state.settings.defaultScanLocation,
          activeSpools,
          specCount: state.specs.length,
        });
        return;
      }

      if (pathname === '/api/catalog') {
        if (method !== 'GET') {
          this.sendJson(res, 405, { error: '请求方式不对，请刷新手机页面后重试' });
          return;
        }
        if (!this.verifyToken(res, req)) return;
        this.sendJson(res, 200, mobileCatalog(this.db.getState()));
        return;
      }

      if (pathname === '/api/ocr') {
        if (method !== 'POST') {
          this.sendJson(res, 405, { error: '请求方式不对，请刷新手机页面后重试' });
          return;
        }
        if (!this.verifyToken(res, req)) return;
        await this.handleOcrRequest(req, res);
        return;
      }

      if (pathname === '/api/placement') {
        if (!this.verifyToken(res, req)) return;
        try {
          if (method !== 'POST' && method !== 'GET') throw new HttpError(405, '请刷新手机页面后重试');
          const body = method === 'POST' ? await this.readJsonBody(req, 8192, '请重新选择耗材') : undefined;
          if (res.destroyed || res.writableEnded || res.socket?.destroyed) return;
          const state = this.db.getState();
          if (state.settings.scanMode !== 'add') throw new HttpError(409, '查库存模式下不能移动耗材');
          const statuses = this.printerStatuses?.() ?? [];
          const choices = feedChoices(state, statuses);
          if (!body) return this.sendJson(res, 200, choices);
          const { spoolId, updatedAt, location, replaceId, returnTo, sourceLocation } = body;
          if (
            typeof spoolId !== 'string' ||
            typeof updatedAt !== 'string' ||
            typeof location !== 'string' ||
            [replaceId, returnTo, sourceLocation].some((x) => x !== undefined && typeof x !== 'string')
          ) {
            throw new HttpError(400, '请重新选择位置');
          }
          const roll = choices.rolls.find((s) => s.id === spoolId);
          const machine = choices.groups.some((g) => g.slots.includes(location));
          if (!roll || (!machine && !choices.shelves.includes(location)))
            throw new HttpError(409, '位置或耗材已变更，请重新选择');
          // 旧库存只开放上机和取下，不允许通过这个接口改动其他资料。
          if (!machine && !isFeed(roll.location) && !this.session.hasRoll(spoolId))
            throw new HttpError(403, '只可移动本次入库或在机的耗材');
          try {
            const next = this.db.moveSpool(
              {
                spoolId,
                updatedAt,
                location,
                confirmAmsRisk: body.confirmAmsRisk === true,
                replaceId: replaceId as string | undefined,
                returnTo: returnTo as string | undefined,
                sourceLocation: sourceLocation as string | undefined,
              },
              statuses,
            );
            this.onEvent({ type: 'state_changed', state: next });
            this.notifyPlacement();
            this.sendJson(res, 200, feedChoices(next, this.printerStatuses?.()));
          } catch (err) {
            throw new HttpError(409, userGuide(err, 'database'));
          }
        } catch (err) {
          this.handleApiError(res, err, 'companion:placement', 'database');
        }
        return;
      }

      if (pathname === '/api/manual') {
        if (!this.verifyToken(res, req)) return;
        if (method !== 'POST') {
          this.sendJson(res, 405, { error: '请刷新手机页面后重试' });
          return;
        }
        try {
          const body = await this.readJsonBody(req, 32 * 1024, '录入内容过长，请精简后重试');
          if (res.destroyed || res.writableEnded || res.socket?.destroyed) return;
          const ticket = body.mode === 'lookup' ? undefined : this.ticket(req, 'manual', body);
          this.sendJson(
            res,
            200,
            (ticket && this.session.ledger.replay(ticket)) ?? this.session.manualEntry(body, ticket),
          );
        } catch (err) {
          this.handleApiError(res, err, 'companion:manual', 'database');
        }
        return;
      }

      if (pathname === '/api/confirm') {
        if (method !== 'POST') {
          this.sendJson(res, 405, { error: '请求方式不对，请刷新手机页面后重试' });
          return;
        }
        if (!this.verifyToken(res, req)) return;
        await this.handleConfirmRequest(req, res);
        return;
      }

      if (pathname === '/api/undo') {
        if (method !== 'POST') {
          this.sendJson(res, 405, { error: '请求方式不对，请刷新手机页面后重试' });
          return;
        }
        if (!this.verifyToken(res, req)) return;
        await this.handleUndoRequest(req, res);
        return;
      }

      if (pathname === '/api/repeat') {
        if (method !== 'POST') {
          this.sendJson(res, 405, { error: '请求方式不对，请刷新手机页面后重试' });
          return;
        }
        if (!this.verifyToken(res, req)) return;
        await this.handleRepeatRequest(req, res);
        return;
      }

      if (pathname.startsWith('/api/')) {
        this.sendJson(res, 404, { error: '找不到这个接口，请重新扫电脑上的二维码打开最新版手机页' });
        return;
      }

      if (pathname === '/') {
        res.writeHead(302, { Location: '/mobile.html' });
        res.end();
        return;
      }
      this.staticFiles ??= mobileAssets(this.staticDir);
      if (!['GET', 'HEAD'].includes(method) || !this.staticFiles.has(pathname)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const filePath = path.join(this.staticDir, pathname);
      fs.readFile(filePath, (err, content) => {
        if (res.headersSent || res.destroyed || res.writableEnded || res.socket?.destroyed) return;
        if (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            logError('companion:static', err);
          }
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('找不到这个页面，请重新扫电脑上的二维码打开');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
        res.end(content);
      });
    } catch (err) {
      logError('companion:http', err);
      if (pathname.startsWith('/api/')) {
        this.sendJson(res, 500, { error: userGuide(err, 'companion') });
      } else if (!res.headersSent && !res.destroyed && !res.writableEnded && !res.socket?.destroyed) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(userGuide(err, 'companion'));
      }
    }
  }

  private async handleConfirmRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const body = await this.readJsonBody(req, 256 * 1024, '提交的数据太大了，请刷新页面后重试');
      if (res.destroyed || res.writableEnded || res.socket?.destroyed) return;
      const ticket = this.ticket(req, 'confirm', body);
      const existing = this.session.ledger.replay(ticket);
      if (existing) return this.sendJson(res, 200, existing);
      const { state: _state, ...payload } = this.confirmLabel(
        body as unknown as LabelConfirmInput,
        'mobile',
        ticket,
      );
      this.sendJson(res, 200, payload);
    } catch (err) {
      this.handleApiError(res, err, 'companion:confirm', 'database');
    }
  }

  private async handleUndoRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const body = await this.readJsonBody(req, 64 * 1024, '撤销请求数据太大了，请重试');
      if (res.destroyed || res.writableEnded || res.socket?.destroyed) return;
      const rawIds = body.spoolIds;
      if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 50) {
        throw new HttpError(400, '没有找到可撤销的入库记录，请刷新后重试');
      }
      const cleaned = rawIds.map((id) => (typeof id === 'string' ? id.trim() : ''));
      if (cleaned.some((id) => !id)) {
        throw new HttpError(400, '撤销的记录编号不对，请刷新后重试');
      }
      const uniqueIds = Array.from(new Set(cleaned));
      if (uniqueIds.some((id) => !this.session.hasRoll(id))) {
        throw new HttpError(403, '只能撤销本次手机扫描刚入库的耗材，其他库存请在电脑上删除');
      }

      this.session.guardScannedRolls(uniqueIds);
      const nextState = this.db.removeSpools(uniqueIds);
      for (const id of uniqueIds) {
        this.session.forgetRoll(id);
      }
      this.onEvent({ type: 'state_changed', state: nextState });
      this.sendJson(res, 200, { ok: true });
    } catch (err) {
      this.handleApiError(res, err, 'companion:undo', 'database');
    }
  }

  private async handleRepeatRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const body = await this.readJsonBody(req, 64 * 1024, '请求数据太大了，请重试');
      if (res.destroyed || res.writableEnded || res.socket?.destroyed) return;
      const ticket = this.ticket(req, 'repeat', body);
      const existing = this.session.ledger.replay(ticket);
      if (existing) return this.sendJson(res, 200, existing);
      const scanId = typeof body.scanId === 'string' ? body.scanId.trim() : '';
      if (!scanId) {
        throw new HttpError(400, '缺少识别编号，请先扫一卷再点“同款 +1”');
      }

      const record = this.session.getScan(scanId);
      if (!record) {
        throw new HttpError(404, '这次识别记录已过期，请重新扫描耗材标签');
      }
      if (record.source !== 'mobile') {
        throw new HttpError(403, '只能对本次手机扫描已入库的耗材使用“同款 +1”');
      }
      if (!record.stocked) {
        throw new HttpError(400, '这次识别还没有入库，请先确认入库后再点“同款 +1”');
      }

      const spec = this.db.getSpecById(record.stocked.specId);
      if (!spec) {
        throw new HttpError(404, '这款耗材规格已经被删掉了，请重新扫描标签');
      }

      const stocked = record.stocked;
      const { spools } = this.session.ledger.commit(ticket, scanId, 'mobile', stocked.matchReason, () => ({
        spec,
        spools: this.db.stockRolls(spec, stocked.format, stocked.netWeightG, 1),
      }));
      const spoolIds = spools.map((s) => s.id);
      for (const id of spoolIds) {
        this.session.rememberRoll(id);
      }
      const responseSpec: FilamentSpec =
        record.stocked.netWeightG !== spec.netWeightG
          ? { ...spec, netWeightG: record.stocked.netWeightG }
          : spec;

      const brand = this.db.getBrandById(spec.brandId);
      const brandName = brand?.shortName ?? brand?.name ?? '自定义';
      const summary = this.db.getSpecInventorySummary(spec.id);
      const nextState = this.db.getState();

      this.onEvent({
        type: 'ocr_added',
        spec: responseSpec,
        spool: structuredClone(spools[0]),
        format: record.stocked.format,
        rawText: record.rawText,
        count: 1,
        state: nextState,
      });

      const payload: OcrResultPayload = {
        status: 'added',
        scanId,
        spoolIds,
        spec: responseSpec,
        brandName,
        format: record.stocked.format,
        matchReason: record.stocked.matchReason,
        totalCount: summary.activeCount,
        unopenedCount: summary.unopenedCount,
        openedCount: summary.openedCount + summary.inAmsCount,
        totalRemainingG: summary.totalRemainingG,
        locations: summary.locations,
        ...(record.parsed ? { draft: record.parsed.draft } : {}),
      };
      this.sendJson(res, 200, payload);
    } catch (err) {
      this.handleApiError(res, err, 'companion:repeat', 'database');
    }
  }

  private async handleOcrRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const MAX_BYTES = 14 * 1024 * 1024;
    let clientDisconnected = false;
    const onAborted = () => {
      clientDisconnected = true;
    };
    const onResClose = () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
      }
    };
    req.once('aborted', onAborted);
    res.once('close', onResClose);

    const isClientGone = (): boolean =>
      clientDisconnected || res.destroyed || res.writableEnded || Boolean(res.socket?.destroyed);

    try {
      const body = await this.readJsonBody(
        req,
        MAX_BYTES,
        '照片太大了，请靠近一点重拍或换一张 10MB 以内的照片',
      );
      if (isClientGone()) return;

      if (typeof body.imageBase64 !== 'string' || !body.imageBase64.trim()) {
        throw new HttpError(400, '没有收到照片内容，请重新拍照或选一张清晰的标签照片');
      }
      if (body.mode !== undefined && body.mode !== 'add' && body.mode !== 'lookup') {
        throw new HttpError(400, '识别模式不对，请切换回“入库”或“查库存”后重试');
      }
      if (
        body.spoolFormat !== undefined &&
        body.spoolFormat !== 'auto' &&
        body.spoolFormat !== 'spool' &&
        body.spoolFormat !== 'refill'
      ) {
        throw new HttpError(400, '料盘类型不对，请选择自动、带料盘或补充装');
      }
      if (body.live !== undefined && typeof body.live !== 'boolean') {
        throw new HttpError(400, '识别参数不对，请刷新手机页面后重试');
      }
      if (
        body.skipSpecId !== undefined &&
        (typeof body.skipSpecId !== 'string' || body.skipSpecId.length > 128)
      ) {
        throw new HttpError(400, '跳过参数不对，请刷新手机页面后重试');
      }
      if (
        body.skipScanId !== undefined &&
        (typeof body.skipScanId !== 'string' || body.skipScanId.length > 128)
      ) {
        throw new HttpError(400, '跳过参数不对，请刷新手机页面后重试');
      }
      if (body.clientId !== undefined && (typeof body.clientId !== 'string' || body.clientId.length > 128)) {
        throw new HttpError(400, '设备标识不对，请刷新手机页面后重试');
      }

      const ticket = body.mode === 'lookup' ? undefined : this.ticket(req, 'ocr', body);
      const replay = ticket && this.session.ledger.replay(ticket);
      if (replay) return this.sendJson(res, 200, replay);
      const match = body.imageBase64.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/s);
      const ext = match ? (match[1].includes('png') ? 'png' : 'jpg') : 'jpg';
      const base64Data = match ? match[2] : body.imageBase64;
      const imageBuffer = Buffer.from(base64Data, 'base64');
      if (imageBuffer.length === 0) {
        throw new HttpError(400, '照片内容为空，请重新拍摄标签');
      }
      if (isClientGone()) return;

      const tmpPath = path.join(
        os.tmpdir(),
        `bambuman-ocr-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`,
      );

      fs.writeFileSync(tmpPath, imageBuffer, { mode: 0o600, flag: 'wx' });
      try {
        if (isClientGone()) return;
        const result = await this.processOcrImageFile(tmpPath, {
          mode: body.mode as ScanMode | undefined,
          spoolFormat: body.spoolFormat as 'auto' | SpoolFormat | undefined,
          source: 'mobile',
          live: Boolean(body.live),
          skipSpecId:
            typeof body.skipSpecId === 'string' && body.skipSpecId.trim()
              ? body.skipSpecId.trim()
              : undefined,
          skipScanId:
            typeof body.skipScanId === 'string' && body.skipScanId.trim()
              ? body.skipScanId.trim()
              : undefined,
          clientId:
            typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim() : undefined,
          shouldAbort: isClientGone,
          ticket,
        });
        if (isClientGone()) return;
        this.sendJson(res, 200, result);
      } finally {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
    } catch (err) {
      if (isClientGone()) {
        if (!(err instanceof HttpError && err.statusCode === 499)) {
          logError('companion:ocr', err);
        }
        return;
      }
      this.handleApiError(res, err, 'companion:ocr', 'ocr');
    } finally {
      req.off('aborted', onAborted);
      res.off('close', onResClose);
    }
  }

  private safeWsSend(ws: WebSocket, payload: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch (err) {
      logError('companion:wsSend', err);
    }
  }

  private handleWsConnection(ws: WebSocket, providedToken: string): void {
    let state: DatabaseSchema;
    try {
      state = this.db.getState();
    } catch (err) {
      logError('companion:wsConnect', err);
      ws.close(1011, '服务暂时不可用，请稍后重试');
      return;
    }

    this.clients.add(ws);
    this.onEvent({ type: 'clients_changed', count: this.clients.size });

    this.safeWsSend(ws, {
      type: 'connected',
      epoch: this.db.scanEpoch,
      mode: state.settings.scanMode,
      defaultScanFormat: state.settings.defaultScanFormat,
      defaultScanLocation: state.settings.defaultScanLocation,
    });

    ws.on('message', (data) => {
      if (providedToken !== this.token || !this.running || !this.clients.has(ws)) return;
      let msg: IncomingPhoneMessage;
      try {
        const parsed = JSON.parse(data.toString()) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return;
        }
        msg = parsed as IncomingPhoneMessage;
      } catch {
        // Ignore malformed messages
        return;
      }

      try {
        this.handlePhoneMessage(ws, msg);
      } catch (err) {
        logError('companion:wsMessage', err);
        this.safeWsSend(ws, {
          type: 'error',
          message: userGuide(err, 'companion'),
        });
      }
    });

    ws.on('close', () => {
      this.clients.delete(ws);
      this.onEvent({ type: 'clients_changed', count: this.clients.size });
    });

    ws.on('error', (err) => {
      logError('companion:wsClient', err);
      this.clients.delete(ws);
      this.onEvent({ type: 'clients_changed', count: this.clients.size });
    });
  }

  private handlePhoneMessage(ws: WebSocket, msg: IncomingPhoneMessage): void {
    if (msg.type === 'ping') {
      this.safeWsSend(ws, { type: 'pong' });
      return;
    }

    if (msg.type === 'set_mode' && (msg.mode === 'add' || msg.mode === 'lookup')) {
      if (msg.epoch !== this.db.scanEpoch) {
        this.notifyScanDefaults(this.db.getSettings());
        throw new HttpError(409, '模式已切换，请核对后重试');
      }
      this.setMode(msg.mode);
      return;
    }

    if (msg.type === 'scan' && typeof msg.code === 'string') {
      const code = msg.code.trim();
      if (!code) return;

      const currentSettings = this.db.getSettings();
      const effectiveMode: ScanMode =
        msg.mode === 'add' || msg.mode === 'lookup' ? msg.mode : currentSettings.scanMode;
      this.session.ledger.check(msg.epoch, effectiveMode);
      const ticket =
        effectiveMode === 'add'
          ? this.session.ledger.request(msg.epoch, msg.operationId, 'barcode', {
              code,
              format: msg.spoolFormat,
            })
          : undefined;
      const existing = ticket && this.session.ledger.replay(ticket);
      if (existing) return this.safeWsSend(ws, { type: 'scan_result', code, ...existing });
      const spec = this.db.findSpecByBarcode(code);

      if (!spec) {
        this.db.addScanLog({
          barcode: code,
          action: 'unbound',
          source: 'mobile',
        });
        const nextState = this.db.getState();
        this.safeWsSend(ws, {
          type: 'scan_result',
          status: 'unbound',
          code,
        });
        this.onEvent({
          type: 'scan_unbound',
          code,
          state: nextState,
        });
        return;
      }

      const brand = this.db.getBrandById(spec.brandId);
      const brandName = brand?.shortName ?? brand?.name ?? '自定义';

      if (effectiveMode === 'add') {
        const format: SpoolFormat =
          msg.spoolFormat === 'spool' || msg.spoolFormat === 'refill'
            ? msg.spoolFormat
            : currentSettings.defaultScanFormat;
        const scanId = this.session.makeScanId();
        const { spools } = this.session.ledger.commit(
          ticket,
          scanId,
          'mobile',
          spec.colorCode === code ? 'code' : undefined,
          () => ({ spec, spools: this.db.stockRolls(spec, format, spec.netWeightG) }),
          () => code,
        );
        const spoolIds = spools.map((s) => s.id);
        for (const id of spoolIds) {
          this.session.rememberRoll(id);
        }

        this.session.rememberScan(scanId, {
          kind: 'manual_scan',
          source: 'mobile',
          rawText: code,
          specId: spec.id,
          confirmed: true,
          stocked: {
            specId: spec.id,
            format,
            netWeightG: spec.netWeightG,
            matchReason: spec.colorCode === code ? 'code' : undefined,
            spoolIds,
          },
        });

        const summary = this.db.getSpecInventorySummary(spec.id);
        const nextState = this.db.getState();

        this.safeWsSend(ws, {
          type: 'scan_result',
          status: 'added',
          scanId,
          spoolIds,
          code,
          spec,
          brandName,
          format,
          totalCount: summary.activeCount,
          unopenedCount: summary.unopenedCount,
          openedCount: summary.openedCount + summary.inAmsCount,
          totalRemainingG: summary.totalRemainingG,
          locations: summary.locations,
        });

        this.onEvent({
          type: 'scan_added',
          code,
          spec,
          spool: spools[0],
          state: nextState,
        });
      } else {
        this.db.addScanLog({
          barcode: code,
          specId: spec.id,
          action: 'lookup',
          source: 'mobile',
        });
        const summary = this.db.getSpecInventorySummary(spec.id);
        const nextState = this.db.getState();

        this.safeWsSend(ws, {
          type: 'scan_result',
          status: 'lookup',
          code,
          spec,
          brandName,
          totalCount: summary.activeCount,
          unopenedCount: summary.unopenedCount,
          openedCount: summary.openedCount + summary.inAmsCount,
          totalRemainingG: summary.totalRemainingG,
          locations: summary.locations,
        });

        this.onEvent({
          type: 'scan_lookup',
          code,
          spec,
          state: nextState,
        });
      }
    }
  }

  private broadcast(payload: unknown): void {
    const raw = JSON.stringify(payload);
    for (const ws of this.clients) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(raw);
        } catch (err) {
          logError('companion:wsSend', err);
        }
      }
    }
  }
}
