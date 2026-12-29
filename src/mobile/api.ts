import type {
  LabelConfirmInput,
  MobileCatalogPayload,
  OcrResultPayload,
  ScanMode,
  SpoolFormat,
} from '@shared/types';
import type { FeedChoices } from '@shared/feeds';
import type { SpoolMove } from '@shared/types';
import type { FormatPreference } from './types';

export type ApiErrorKind = 'auth' | 'network' | 'too_large' | 'server' | 'abort';

export class MobileApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly userMessage: string;

  constructor(kind: ApiErrorKind, userMessage: string) {
    super(userMessage);
    this.kind = kind;
    this.userMessage = userMessage;
  }
}

export function createClientId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // fallback below
  }
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// 从桌面握手取得模式版本。切换或断线后到达的旧响应只能提示核对，不能更新计数。
let currentEpoch = '';
export const scanEpoch = () => currentEpoch;
export function setScanEpoch(value: string) {
  currentEpoch = value;
}
const uncertain = '未收到入库结果，请先核对库存，避免重复入库。';

async function requestJson<T>(
  path: string,
  token: string,
  init: RequestInit,
  fallbackMessage: string,
): Promise<T> {
  if (!token) {
    throw new MobileApiError('auth', '连接已失效，请重新扫一次电脑上的二维码。');
  }

  const epoch = currentEpoch;
  if (init.method === 'POST' && !epoch)
    throw new MobileApiError('network', '还在等待电脑确认扫码模式，请稍后再试');
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + token);
  if (init.method === 'POST') {
    headers.set('x-bambu-epoch', epoch);
    if (!headers.has('x-operation-id')) headers.set('x-operation-id', createClientId());
  }
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers, cache: 'no-store' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new MobileApiError('abort', '');
    }
    throw new MobileApiError(
      'network',
      init.method === 'POST'
        ? fallbackMessage
        : '连不上电脑了，请确认手机和电脑在同一个 Wi-Fi，且电脑上的 BambuMan 没有关闭。',
    );
  }

  if (res.status === 401) {
    throw new MobileApiError('auth', '电脑上的应用重启过，请重新扫一次电脑上的二维码。');
  }

  if (res.status === 413) {
    throw new MobileApiError('too_large', '这张照片太大了，请靠近一点重拍，或换一张更紧凑的照片。');
  }

  if (!res.ok) {
    if (res.status >= 400 && res.status < 500) {
      const problem = await res.json().catch(() => null);
      if (typeof problem?.error === 'string') throw new MobileApiError('server', problem.error);
    }
    throw new MobileApiError(res.status >= 500 ? 'network' : 'server', fallbackMessage);
  }

  const value = await res.json().catch(() => {
    throw new MobileApiError('network', fallbackMessage);
  });
  if (init.method === 'POST' && epoch !== currentEpoch)
    throw new MobileApiError('server', '扫码模式已切换，请先核对库存');
  return value as T;
}

export async function fetchCatalog(token: string, signal?: AbortSignal): Promise<MobileCatalogPayload> {
  return requestJson<MobileCatalogPayload>(
    '/api/catalog',
    token,
    { method: 'GET', signal },
    '暂时没拉到品牌目录，你仍然可以直接手动填写。',
  );
}

export interface OcrRequestBody {
  imageBase64: string;
  mode: ScanMode;
  spoolFormat: FormatPreference;
  live: boolean;
  skipSpecId?: string;
  skipScanId?: string;
  clientId?: string;
}

export async function postOcr(
  token: string,
  body: OcrRequestBody,
  signal?: AbortSignal,
): Promise<OcrResultPayload> {
  return requestJson<OcrResultPayload>(
    '/api/ocr',
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    },
    body.mode === 'add' ? uncertain : '本次查询未完成，请检查电脑连接。',
  );
}

// 手动入库和撤销不会自动重试。为弱网请求设上限，避免整张选款页长期被锁住。
async function postInventoryChange<T>(
  path: string,
  token: string,
  body: unknown,
  fallback: string,
  operationId = createClientId(),
): Promise<T> {
  const controller = new AbortController();
  const deadline = window.setTimeout(() => controller.abort(), 12000);
  try {
    return await requestJson<T>(
      path,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-operation-id': operationId },
        body: JSON.stringify(body),
        signal: controller.signal,
      },
      fallback,
    );
  } catch (e) {
    if (controller.signal.aborted) throw new MobileApiError('network', fallback);
    throw e;
  } finally {
    window.clearTimeout(deadline);
  }
}

export const loadPlacement = (token: string, signal?: AbortSignal) =>
  requestJson<FeedChoices>(
    '/api/placement',
    token,
    { method: 'GET', signal, cache: 'no-store' },
    '位置读取失败，请重新打开',
  );
export const savePlacement = (token: string, move: SpoolMove) =>
  postInventoryChange<FeedChoices>('/api/placement', token, move, '未收到移动结果，请重新核对位置');

export async function postManual(
  token: string,
  body: { mode: 'lookup'; specId: string } | { mode: 'add'; input: LabelConfirmInput },
): Promise<OcrResultPayload> {
  return postInventoryChange<OcrResultPayload>(
    '/api/manual',
    token,
    body,
    body.mode === 'lookup' ? '查询失败，请重新选款' : '未收到入库结果，请先核对库存',
    body.mode === 'add' ? body.input.scanId : undefined,
  );
}

export async function postConfirm(token: string, input: LabelConfirmInput): Promise<OcrResultPayload> {
  return postInventoryChange('/api/confirm', token, input, uncertain, 'confirm-' + input.scanId);
}

export async function postUndo(token: string, spoolIds: string[]): Promise<{ ok: boolean }> {
  return postInventoryChange<{ ok: boolean }>(
    '/api/undo',
    token,
    { spoolIds },
    '未收到撤销结果，请先核对库存',
  );
}

export function postRepeat(token: string, scanId: string, operationId: string): Promise<OcrResultPayload> {
  return postInventoryChange('/api/repeat', token, { scanId }, uncertain, operationId);
}

export async function compressImageToDataUrl(file: File, maxEdge = 1600): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new MobileApiError('server', '这张照片没读出来，请重新拍一张试试。'));
    reader.onload = () => {
      const rawUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawUrl) {
        reject(new MobileApiError('server', '这张照片没读出来，请重新拍一张试试。'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new MobileApiError('server', '这张照片暂时打不开，请换一张或重新拍。'));
      img.onload = () => {
        const { width, height } = img;
        const scale = Math.min(1, maxEdge / Math.max(width, height, 1));
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function playFeedbackTone(kind: 'ok' | 'warn'): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'ok' ? 'sine' : 'triangle';
    osc.frequency.value = kind === 'ok' ? 1180 : 420;
    gain.gain.value = 0.13;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (kind === 'ok' ? 0.085 : 0.16));
    window.setTimeout(() => void ctx.close(), 260);
  } catch {
    // 忽略静音或浏览器音频策略限制
  }
}

export function triggerHaptic(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // ignore
  }
}

export function formatWeightLabel(grams?: number): string {
  if (grams == null || !Number.isFinite(grams) || grams < 0) return '—';
  if (grams >= 1000) {
    return `${(grams / 1000).toFixed(grams % 1000 === 0 ? 0 : 2)} kg`;
  }
  return `${Math.round(grams)} g`;
}

export function formatSpoolType(format?: SpoolFormat): string {
  return format === 'refill' ? '补充装' : '带料盘';
}
