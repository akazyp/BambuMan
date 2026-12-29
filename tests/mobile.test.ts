import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompanionConnection } from '../src/mobile/CompanionConnection';
import { scanEpoch } from '../src/mobile/api';
import { classifyCameraError, computeCoverCrop } from '../src/mobile/camera';

test('手机重连后比对上次握手，拒收旧通道事件，认证成功前禁止改模式', (t) => {
  const messages: string[] = [];
  const events: string[] = [];
  let socket: WebSocket;
  const channel = new CompanionConnection('testing', () => {
    socket = {
      OPEN: 1,
      readyState: 1,
      close: () => {},
      send: (data: string) => messages.push(data),
    } as unknown as WebSocket;
    return socket;
  });
  t.after(() => channel.close());
  const callbacks: Parameters<typeof channel.connect>[0] = {
    onExpired: () => events.push('expired'),
    onDisconnected: () => events.push('offline'),
    onUpdate: (message, reset) => events.push(message.type + (reset ? '-reset' : '')),
  };
  const send = (ws: WebSocket, epoch: string, type = 'connected') =>
    ws.onmessage!({ data: JSON.stringify({ type, epoch, mode: 'add' }) } as MessageEvent);
  channel.connect(callbacks);
  const first = socket!;
  first.onopen!(new Event('open'));
  assert.deepEqual(
    messages.map((m) => JSON.parse(m).type),
    ['authenticate'],
  );
  send(first, 'unknown', 'mode_sync');
  assert.equal(channel.setMode('lookup'), false);
  assert.equal(scanEpoch(), '');
  send(first, 'first');
  assert.equal(channel.setMode('lookup'), true);
  assert.equal(JSON.parse(messages.at(-1)!).epoch, 'first');
  first.onclose!({ code: 1006 } as CloseEvent);
  assert.equal(channel.setMode('lookup'), false);
  channel.connect(callbacks);
  send(socket!, 'second');
  send(first, 'old', 'mode_sync');
  assert.equal(scanEpoch(), 'second');
  send(socket!, 'second', 'mode_sync');
  socket!.onclose!({ code: 4001 } as CloseEvent);
  assert.equal(scanEpoch(), '');
  assert.deepEqual(events, ['connected', 'offline', 'connected-reset', 'mode_sync', 'expired']);
});

test('取景框精确映射横向、竖向与旋转中的视频，禁止退回整幅画面', () => {
  const rect = (left: number, top: number, width: number, height: number) => () => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  const scene = (videoWidth: number, videoHeight: number) =>
    ({ videoWidth, videoHeight, getBoundingClientRect: rect(0, 0, 400, 400) }) as HTMLVideoElement;
  const frame = { getBoundingClientRect: rect(100, 150, 200, 100) } as HTMLElement;
  assert.deepEqual(computeCoverCrop(scene(1600, 800), frame), { sx: 600, sy: 300, sw: 400, sh: 200 });
  assert.deepEqual(computeCoverCrop(scene(800, 1600), frame), { sx: 200, sy: 700, sw: 400, sh: 200 });
  assert.equal(computeCoverCrop(scene(0, 800), frame), null);
  assert.equal(computeCoverCrop(scene(800, 800), null), null);
  assert.equal(
    computeCoverCrop(scene(800, 800), { getBoundingClientRect: rect(500, 0, 48, 48) } as HTMLElement),
    null,
  );
  assert.equal(classifyCameraError(new DOMException('denied', 'NotAllowedError')), 'denied');
  assert.equal(classifyCameraError({ name: 'NotFoundError' }), 'not_found');
  assert.equal(classifyCameraError({ name: 'Unknown' }), 'failed');
});
