import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import https from 'node:https';
import { WebSocket } from 'ws';
import { once } from 'node:events';
import fs from 'node:fs';
import { CompanionServer } from '../electron/companionServer';
import { fixture } from './fixture';

function setup(t: TestContext) {
  const { data, dir } = fixture(t);
  const db = data();
  const events: string[] = [];
  const build = () =>
    new CompanionServer({
      db,
      certDir: path.join(dir, 'tls'),
      staticDir: dir,
      ocrBinaryPath: 'unused',
      onEvent: (e) => events.push(e.type),
    });
  const server = build();
  const spec = db.getSpecById('bambu-10502')!;
  const input = {
    specId: spec.id,
    brandId: spec.brandId,
    series: spec.series,
    material: spec.material,
    colorName: spec.colorName,
    colorHex: spec.colorHex,
    colorCode: spec.colorCode,
    diameterMm: 1.75,
    netWeightG: 1000,
    format: 'spool',
    count: 1,
    scanId: 'manual-' + randomUUID(),
  };
  const manual = { mode: 'add', input };
  async function post(
    route: string,
    body: object,
    op = String(randomUUID()),
    epoch = String(db.scanEpoch),
    service = server,
  ) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      headers: { authorization: 'Bearer ' + service['token'], 'x-bambu-epoch': epoch, 'x-operation-id': op },
      method: 'POST',
      url: '/api/' + route,
      complete: true,
    });
    let status = 0;
    let payload: Record<string, unknown> = {};
    await service['handleHttpRequest'](
      req as never,
      Object.assign(new EventEmitter(), {
        writeHead: (s: number) => {
          status = s;
        },
        end: (s: string) => {
          payload = JSON.parse(s);
        },
      }) as never,
    );
    return { status, payload };
  }
  return { data, dir, db, events, server, post, manual, build };
}

test('入库、日志、回执一次提交。重发、服务重启和有意再加一卷可区分', async (t) => {
  const { post, manual, db, data, events, build } = setup(t);
  const added = await post('manual', manual, manual.input.scanId);
  assert.equal(added.status, 200);
  assert.ok(!('state' in added.payload));
  const repeat = { scanId: manual.input.scanId };
  const op = randomUUID();
  const result = await post('repeat', repeat, op);
  assert.equal(result.status, 200);
  const retried = await post('repeat', repeat, op);
  assert.equal(retried.status, 200);
  assert.deepEqual(retried.payload.spoolIds, result.payload.spoolIds);
  db.reloadFromDisk();
  const restored = await post('repeat', repeat, op, db.scanEpoch, build());
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.payload.spoolIds, result.payload.spoolIds);
  assert.equal((await post('repeat', { scanId: 'different' }, op)).status, 409);
  assert.equal(data().getState().spools.length, 2);
  assert.equal(data().getState().scanLogs.length, 2);
  assert.equal(events.length, 2);
  assert.equal((await post('repeat', repeat)).status, 200);
  assert.equal(data().getState().spools.length, 3);
});

test('写入失败后无幽灵库存、事件或假成功。重试只写一次', async (t) => {
  const { post, manual, db, data, events } = setup(t);
  const write = db['write'].bind(db);
  let n = 0;
  db['write'] = (s) => {
    if (++n === 1) throw new Error('模拟磁盘写入失败');
    return write(s);
  };
  const id = manual.input.scanId;
  assert.notEqual((await post('manual', manual, id)).status, 200);
  assert.equal(events.length, 0);
  assert.equal(db.getState().spools.length, 0);
  assert.equal(data().getState().scanLogs.length, 0);
  assert.equal((await post('manual', manual, id)).status, 200);
  assert.equal(n, 2);
  assert.equal(data().getState().spools.length, 1);
  assert.equal(data().getState().scanLogs.length, 1);
  assert.equal(events.length, 1);
});

test('查库存和入库→查询→入库的旧请求不能改库存，WebSocket 参数不能覆盖当前模式', async (t) => {
  const { post, manual, db, data, server } = setup(t);
  const epoch = db.scanEpoch;
  const added = await post('manual', manual);
  assert.equal(added.status, 200);
  const action = { scanId: manual.input.scanId };
  db.updateSettings({ scanMode: 'lookup' });
  for (const [route, body] of Object.entries({
    repeat: action,
    confirm: manual.input,
    manual,
    undo: { spoolIds: added.payload.spoolIds },
    ocr: { mode: 'add', imageBase64: 'AA==' },
    placement: {},
  })) {
    assert.equal((await post(route, body)).status, 409, route);
  }
  db.bindBarcodeToSpec('TEST-ABC', manual.input.specId);
  assert.throws(
    () =>
      server['handlePhoneMessage'](
        { readyState: 1, send: () => {} } as never,
        {
          type: 'scan',
          code: 'TEST-ABC',
          mode: 'add',
          epoch: db.scanEpoch,
          operationId: randomUUID(),
        } as never,
      ),
    /模式|查询|库存/,
  );
  assert.equal(data().getState().spools.length, 1);
  db.updateSettings({ scanMode: 'add' });
  assert.equal((await post('repeat', action, randomUUID(), epoch)).status, 409);
  assert.equal((await post('repeat', action, randomUUID(), '')).status, 409);
  assert.equal(data().getState().spools.length, 1);
});

test('手机撤销不能删掉桌面后来填写的价格、备注和开封状态', async (t) => {
  const { post, manual, db, data } = setup(t);
  const added = await post('manual', manual);
  const [sp] = db.getState().spools;
  db.updateSpool(sp.id, { price: 88, status: 'opened', notes: '保留' });
  assert.equal((await post('undo', { spoolIds: added.payload.spoolIds })).status, 409);
  assert.equal(data().getState().spools[0].price, 88);
});

test('手机端只在选中的接口提供 HTTPS，停止后旧链接失效，证书不可用时拒绝降级', async (t) => {
  const { server, dir, build } = setup(t);
  try {
    const initial = await server.start('127.0.0.1');
    const address = server['server']?.address();
    assert.equal(typeof address === 'object' && address?.address, '127.0.0.1');
    assert.equal(initial.protocol, 'https');
    await server.stop();
    assert.equal(server.getStatus().url, '');
    const next = await server.start('127.0.0.1');
    assert.notEqual(initial.token, next.token);
    await server.stop();
    const tls = path.join(dir, 'tls');
    fs.renameSync(tls, tls + '.saved');
    fs.writeFileSync(tls, 'unavailable');
    const bad = build();
    try {
      await assert.rejects(bad.start('127.0.0.1'));
      assert.equal(bad.getStatus().running, false);
    } finally {
      await bad.stop();
    }
  } finally {
    await server.stop();
  }
});

test('手机服务只发布移动入口及其依赖，拒绝旧会话、网址凭据和其他来源', async (t) => {
  const { server, dir } = setup(t);
  t.after(() => server.stop());
  fs.writeFileSync(
    path.join(dir, 'entries.json'),
    JSON.stringify({
      'mobile.html': { file: 'assets/phone.js', imports: ['_shared'], css: ['assets/phone.css'] },
      _shared: { file: 'assets/shared-123.js' },
      'index.html': { file: 'assets/app.js' },
    }),
  );
  fs.mkdirSync(path.join(dir, 'assets'));
  for (const file of [
    'mobile.html',
    'index.html',
    'assets/phone.js',
    'assets/app.js',
    'assets/shared-123.js',
    'assets/phone.css',
  ])
    fs.writeFileSync(path.join(dir, file), file);
  const first = await server.start('127.0.0.1');
  assert.match(first.certificateFingerprint!, /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.equal(new URL(first.url).search, '');
  assert.ok(new URL(first.url).hash);
  const ca = fs.readFileSync(path.join(dir, 'tls', 'cert.pem'));
  const waiting = new WebSocket('wss://127.0.0.1:' + first.port + '/ws', {
    ca,
    origin: 'https://127.0.0.1:' + first.port,
  });
  await once(waiting, 'open');
  assert.equal(server.getStatus().connectedClients, 0);
  const closed = once(waiting, 'close');
  await server.stop();
  assert.equal((await closed)[0], 4001);
  assert.equal(server.getStatus().certificateFingerprint, undefined);
  const status = await server.start('127.0.0.1');
  // This trust store belongs only to this temporary server. A client without it must fail.
  const localAgent = new https.Agent({ ca, keepAlive: false });
  t.after(() => localAgent.destroy());
  const request = (
    target: string,
    headers: Record<string, string> = {},
    agent: https.Agent | false = localAgent,
  ) =>
    new Promise<number>((resolve, reject) => {
      const req = https.get(
        {
          hostname: '127.0.0.1',
          // Keep TLS identity independent from the intentionally invalid HTTP Host below.
          servername: 'localhost',
          port: status.port,
          path: target,
          headers,
          agent,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        },
      );
      req.on('error', reject);
    });
  await assert.rejects(request('/mobile.html', {}, false), {
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });
  for (const target of ['/mobile.html', '/assets/phone.js', '/assets/phone.css', '/assets/shared-123.js'])
    assert.equal(await request(target), 200);
  for (const target of ['/index.html', '/assets/app.js', '/entries.json', '/tls/', '/src/desktop/App.tsx'])
    assert.equal(await request(target), 404);
  const bearer = { Authorization: 'Bearer ' + status.token };
  assert.equal(await request('/api/info'), 401);
  assert.equal(await request('/api/info?token=' + status.token), 401);
  assert.equal(await request('/api/info', { Authorization: 'Bearer ' + first.token }), 401);
  assert.equal(await request('/api/info', { ...bearer, Origin: 'https://example.invalid' }), 403);
  assert.equal(await request('/api/info', { ...bearer, Host: 'example.invalid' }), 403);
  assert.equal(await request('/api/info', bearer), 200);
});
