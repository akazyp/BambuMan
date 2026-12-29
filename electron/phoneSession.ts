import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import { timingSafeEqual } from 'node:crypto';
import { AUTH_ERROR } from './scanSession';

/** 只接受本次会话签发的 24 字节随机值。 */
export function matchesToken(value: unknown, expected: string) {
  return (
    typeof value === 'string' &&
    /^[a-f0-9]{48}$/.test(value) &&
    expected.length === 48 &&
    timingSafeEqual(Buffer.from(value, 'ascii'), Buffer.from(expected, 'ascii'))
  );
}
export function matchingOrigin(req: IncomingMessage, host: string, required = false) {
  const origin = req.headers.origin;
  return req.headers.host === host && ((!required && !origin) || origin === 'https://' + host);
}

/** 首帧仅用于认证。未认证的连接不接收任何库存事件，也不能调用业务操作。 */
export function authenticatePhone(
  ws: WebSocket,
  req: IncomingMessage,
  host: string,
  token: string,
  active: () => boolean,
  accept: () => void,
) {
  const reject = () => {
    ws.close(4001, AUTH_ERROR);
    setTimeout(() => ws.terminate(), 300).unref();
  };
  const onError = () => ws.terminate();
  ws.on('error', onError);
  if (!active() || req.url !== '/ws' || !matchingOrigin(req, host, true)) return reject();
  const timer = setTimeout(reject, 5000);
  timer.unref();
  ws.once('close', () => clearTimeout(timer));
  ws.once('message', (data, binary) => {
    clearTimeout(timer);
    if (binary || !active() || ws.readyState !== ws.OPEN || data.toString().length > 192) return reject();
    try {
      const first = JSON.parse(data.toString());
      if (first?.type !== 'authenticate' || !matchesToken(first.token, token)) return reject();
    } catch {
      return reject();
    }
    accept();
    ws.off('error', onError);
  });
}
