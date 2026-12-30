import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import { once } from 'node:events';
import { fixture, printer } from './fixture';
import { ensureSelfSignedCert } from '../electron/tls';
import { PrinterFleet } from '../electron/printerFleet';
import { printerTls } from '../electron/printerTls';
import { isLocalPrinterIp } from '../electron/printerDiscovery';
import { isPrinterLanAddress } from '../src/shared/printers';
import { userGuide } from '../src/shared/guidance';
import { feedChoices, externalLabel } from '../src/shared/feeds';

import { fakeKeychain } from './keychain';
import type { PrinterVault } from '../electron/printerVault';

test('配对引导只覆盖合法局域网地址，界面与主进程一致', () => {
  for (const ip of ['10.0.0.2', '192.168.0.2', '172.16.1.1', '172.31.0.1', '169.254.1.2']) {
    assert.ok(isPrinterLanAddress(ip) && isLocalPrinterIp(ip));
  }
  for (const ip of [
    '',
    '192.168.',
    '192.168.1.999',
    '010.0.0.1',
    '127.0.0.1',
    '172.15.0.1',
    '172.32.0.1',
    '192.0.2.1',
    '::1',
  ]) {
    assert.ok(!isPrinterLanAddress(ip) && !isLocalPrinterIp(ip));
  }
});

test('连接权限错误保留本地网络提示，不将认证、证书、端口或文件错误归为网络权限', () => {
  for (const context of ['printer', 'companion']) {
    for (const code of ['EPERM', 'EACCES', 'EHOSTUNREACH', 'ENETUNREACH']) {
      assert.match(userGuide({ code }, context), /本地网络权限/);
    }
    assert.doesNotMatch(userGuide(new Error('访问码不正确，请重新填写'), context), /本地网络/);
    assert.doesNotMatch(userGuide(new Error('请检查证书或改用电脑识别照片'), context), /本地网络/);
  }
  assert.match(userGuide({ code: 'EADDRINUSE' }, 'companion'), /端口/);
  assert.match(userGuide({ code: 'EACCES' }, 'database'), /文件夹/);
});

async function broker(t: TestContext, vault?: PrinterVault) {
  const { dir, data } = fixture(t);
  const db = data();
  const { key, cert } = ensureSelfSignedCert(dir, '127.0.0.1');
  let answer = (socket: tls.TLSSocket) => socket.write(Buffer.from([32, 2, 0, 0]));
  const server = tls.createServer({ key, cert }, (socket) => {
    socket.on('error', () => {});
    socket.once('data', (b) => {
      if (b[0] === 16) answer(socket);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  const fleet = new PrinterFleet({ db, vault, onEvent: () => {}, port, loopbackCa: cert });
  t.after(() => {
    fleet.stop();
    server.close();
  });
  const config = { ...printer('TEST0123', 1), ip: '127.0.0.1' };
  return {
    db,
    fleet,
    port,
    data,
    config,
    reply: (handler: typeof answer) => {
      answer = handler;
    },
  };
}
test('连接校验失败不会覆盖配置，也不会断开原有连接', async (t) => {
  const { db, fleet, data, config, reply } = await broker(t);
  assert.equal((await fleet.connect(config)).connectionState, 'connected');
  const before = db.getSettings();
  reply((s) => s.write(Buffer.from([32, 2, 0, 5])));
  const invalid = await fleet.connect({ ...config, printerNo: 1, accessCode: 'bad-test' });
  assert.equal(invalid.connectionState, 'error');
  assert.match(invalid.error!, /访问码/);
  assert.deepEqual(db.getSettings(), before);
  assert.equal(data().getSettings().printer?.accessCode, config.accessCode);
  assert.equal(fleet.getStatus().connectionState, 'connected');
  reply((s) => s.write(Buffer.from([32, 2, 0, 0])));
  await fleet.connect({ ...config, printerNo: 1, accessCode: 'new-test' });
  assert.equal(data().getSettings().printer?.accessCode, 'new-test');
});
test('取消连接与设备响应并发，不会新增设备或占用编号', async (t) => {
  const { db, fleet, config, reply } = await broker(t);
  reply((s) => {
    fleet.disconnect(1);
    return s.write(Buffer.from([32, 2, 0, 0]));
  });
  const before = db.getSettings();
  assert.notEqual((await fleet.connect(config)).connectionState, 'connected');
  assert.deepEqual(db.getSettings(), before);
});
test('回环测试连接也必须核对证书，错误的签发证书不允许通过', async (t) => {
  const { db, config, port } = await broker(t);
  const { dir } = fixture(t);
  const unrelated = ensureSelfSignedCert(dir, '127.0.0.1');
  const untrusted = new PrinterFleet({ db, port, loopbackCa: unrelated.cert, onEvent: () => {} });
  t.after(() => untrusted.stop());
  const before = db.getSettings();
  const result = await untrusted.connect(config);
  assert.equal(result.connectionState, 'error');
  assert.deepEqual(db.getSettings(), before);
});

test('正常端口禁止发送凭据到本地测试代理及非内网地址', () => {
  assert.throws(() => printerTls('127.0.0.1', 'TEST0123'), /本地/);
  assert.throws(() => printerTls('192.0.2.1', 'TEST0123', Buffer.from('test')), /本地/);
  assert.throws(() => printerTls('test.invalid', 'TEST0123'), /本地/);
});
test('AMS 适配与线径分别校验，显式确认仅限本次，外挂供料无需确认 AMS', (t) => {
  const { data } = fixture(t);
  const db = data();
  db.savePrinter(printer('TEST0123', 1));
  const spec = db.addSpec({
    brandId: 'esun',
    series: 'TPU 测试',
    material: 'TPU',
    colorName: '蓝',
    colorHex: '#4466FF',
    amsCompatible: false,
    netWeightG: 1000,
  }).spec;
  const {
    spools: [a, b],
  } = db.quickAddBySpecId(spec.id, { count: 2, status: 'opened' });
  const place = { spoolId: a.id, location: 'AMS 槽位 1', updatedAt: a.updatedAt };
  assert.throws(() => db.moveSpool(place), /AMS/);
  assert.throws(() => db.addSpool({ specId: spec.id, location: place.location, status: 'in_ams' }), /AMS/);
  assert.match(feedChoices(db.getState()).rolls.find((r) => r.id === a.id)!.amsWarning!, /AMS/);
  db.moveSpool({ ...place, confirmAmsRisk: true });
  assert.throws(
    () => db.moveSpool({ ...place, updatedAt: db.getSpool(a.id)!.updatedAt, location: 'AMS 槽位 2' }),
    /AMS/,
  );
  db.moveSpool({ spoolId: b.id, location: externalLabel(1), updatedAt: b.updatedAt });
  db.updateSpool(a.id, { remainingG: 750 });
  assert.equal(db.getSpool(a.id)?.remainingG, 750);
  const thick = db.addSpec({
    brandId: 'esun',
    series: 'PLA',
    material: 'PLA',
    diameterMm: 2.85,
    colorName: '蓝',
    colorHex: '#4466FF',
    netWeightG: 1000,
  }).spec;
  const [c] = db.quickAddBySpecId(thick.id, { count: 1, status: 'opened' }).spools;
  assert.throws(
    () =>
      db.moveSpool({ spoolId: c.id, updatedAt: c.updatedAt, location: 'AMS 槽位 2', confirmAmsRisk: true }),
    /1.75/,
  );
});

test('设备配对后仅同一设备可复用，重启自动连接可轮换密文，锁定和鉴权失败均保留原配置', async (t) => {
  const { vault, state } = fakeKeychain();
  const { db, fleet, config, reply } = await broker(t, vault);
  assert.equal((await fleet.connect({ ...config, autoConnect: true })).connectionState, 'connected');
  const first = db.getSettings().printer!;
  assert.ok(first.protectedAccessCode);
  assert.equal(first.accessCode, '');
  const reuse = { ...config, autoConnect: true, printerNo: 1, accessCode: '' };
  assert.equal((await fleet.connect(reuse)).connectionState, 'connected');
  await assert.rejects(fleet.connect({ ...reuse, serial: 'OTHER' }));
  const saved = db.getSettings();
  reply((s) => s.write(Buffer.from([32, 2, 0, 5])));
  assert.equal((await fleet.connect({ ...reuse, accessCode: 'invalid' })).connectionState, 'error');
  assert.deepEqual(db.getSettings(), saved);
  assert.equal(fleet.getStatus().connectionState, 'connected');
  fleet.stop();
  state.enabled = false;
  await fleet.startSaved();
  assert.match(fleet.getStatus().error!, /钥匙串/);
  assert.deepEqual(db.getSettings(), saved);
  state.enabled = true;
  state.rotate = true;
  reply((s) => s.write(Buffer.from([32, 2, 0, 0])));
  await fleet.startSaved();
  assert.equal(fleet.getStatus().connectionState, 'connected');
  const rotated = db.getSettings().printer!;
  assert.notEqual(rotated.protectedAccessCode, saved.printer!.protectedAccessCode);
  assert.equal((await vault.unlock(rotated)).accessCode, config.accessCode);
});

test('恢复后重建手工连接，忽略未完成的配对和已由用户断开的设备', async (t) => {
  const { db, fleet, config } = await broker(t);
  await fleet.connect(config);
  const pending = fleet.connect({ ...config, printerNo: 1, accessCode: 'replacement' }).catch(() => null);
  await fleet.restartAfterRestore();
  assert.notEqual((await pending)?.connectionState, 'connected');
  assert.equal(fleet.getStatus().connectionState, 'connected');
  assert.equal(db.getSettings().printer?.accessCode, config.accessCode);
  await fleet.connect({ ...config, printerNo: 1, autoConnect: true });
  fleet.disconnect();
  await fleet.restartAfterRestore();
  assert.equal(fleet.getStatus().connectionState, 'disconnected');
});
