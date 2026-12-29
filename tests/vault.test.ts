import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, printer } from './fixture';
import { fakeKeychain } from './keychain';
import { printerProfiles } from '../src/shared/printers';
import { redact } from '../electron/log';
import { preferenceInput, printerInput, syncInput } from '../electron/settingsInput';

test('迁移多台旧设备时整批提交。主进程可以解密，界面只得到提示，用户导出不带凭据', async (t) => {
  const { data, file } = fixture(t);
  const db = data();
  const { vault, state } = fakeKeychain();
  db.savePrinter(printer('ALPHA1', 1));
  db.savePrinter({ ...printer('BRAVO2', 2), accessCode: 'second-fixture' });
  const old = fs.readFileSync(file(), 'utf8');
  assert.ok(old.includes('fixture-only'));
  state.enabled = false;
  await assert.rejects(vault.migrate(db), /钥匙串/);
  assert.equal(old, fs.readFileSync(file(), 'utf8'));
  state.enabled = true;
  assert.equal(await vault.migrate(db), true);
  assert.equal(await vault.migrate(db), false);
  const profiles = printerProfiles(data().getSettings());
  const hint = printerProfiles(db.getState().settings);
  const userBackup = JSON.parse(db.exportJson());
  const clean = printerProfiles(userBackup.settings);
  for (const [i, p] of profiles.entries()) {
    assert.equal(p.accessCode, '');
    assert.ok(p.protectedAccessCode);
    const code = (await vault.unlock(p)).accessCode;
    assert.equal(code, i === 0 ? 'fixture-only' : 'second-fixture');
    assert.equal(hint[i].hasAccessCode, true);
    assert.equal(hint[i].accessCode, '');
    assert.equal(hint[i].protectedAccessCode, undefined);
    assert.equal(clean[i].hasAccessCode, undefined);
    assert.equal(clean[i].protectedAccessCode, undefined);
    assert.equal(clean[i].accessCode, '');
    const files = fs
      .readdirSync(path.dirname(file()), { recursive: true, encoding: 'utf8' })
      .filter((v) => v.endsWith('.json'));
    for (const f of files)
      assert.equal(fs.readFileSync(path.join(path.dirname(file()), f), 'utf8').includes(code), false);
  }
  await assert.rejects(vault.unlock({ ...profiles[1], serial: 'DIFFERENT' }), /无法读取/);
  await assert.rejects(vault.unlock({ ...profiles[1], protectedAccessCode: '***' }), /无法读取/);
  assert.ok(db.prepareRestore(JSON.stringify(userBackup)));
});

test('通用设置不能修改设备、启动项或内部字段。拒绝畸形参数，日志隐藏敏感内容', () => {
  assert.deepEqual(preferenceInput({ locations: [' 测试 '], lowStockThresholdG: 0 }), {
    locations: ['测试'],
    lowStockThresholdG: 0,
  });
  for (const invalid of [
    { printer: printer('TEST', 1) },
    { additionalPrinters: [] },
    { removedBuiltinBrandIds: [] },
    { lastPrinterNo: 5 },
    { backgroundSync: { enabled: true } },
    { preferredInterface: 'lo0' },
    { scanMode: 'read' },
    { lowStockThresholdG: NaN },
    { locations: [] },
    { locations: ['aa', ' aa'] },
    { locations: [' '] },
    null,
  ])
    assert.throws(() => preferenceInput(invalid), /设置内容/);
  assert.throws(() => printerInput({ ...printer('TEST', 1), protectedAccessCode: 'forged' }));
  assert.throws(() => syncInput({ launchAtLogin: 'false' }));
  const line =
    'accessCode=demo1 "protectedAccessCode":"demo2" Authorization: Bearer demo3 https://127.0.0.1/#demo4 serial:demo5 192.0.2.1 /home/example/demo6';
  assert.doesNotMatch(redact(line), /demo|example|192\.0|127\.0/);
});
