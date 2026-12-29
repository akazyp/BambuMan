import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readTextRecord, editOptionalPart } from '../electron/fileAccess';
import { initLog, logError } from '../electron/log';
import { fixture } from './fixture';

test('读取普通文件按字节限制大小，不跟随链接或把目录当成文件', (t) => {
  const { dir } = fixture(t);
  const file = path.join(dir, 'inventory.json');
  const link = path.join(dir, 'shortcut.json');
  fs.writeFileSync(file, '测试', { mode: 0o600 });
  fs.symlinkSync(file, link);
  const first = readTextRecord(file, 6, '超过限制');
  assert.equal(first.text, '测试');
  assert.equal(first.mode & 0o077, 0);
  assert.throws(() => readTextRecord(file, 5, '超过限制'), /超过限制/);
  assert.throws(() => readTextRecord(dir, 10000, '不是文件'), /不是文件/);
  assert.throws(() => readTextRecord(link, 100, '禁止链接'), { code: 'ELOOP' });
  assert.equal(fs.readFileSync(file, 'utf8'), '测试');
});

test('可选模型配置允许缺失，拒绝链接和过大内容，只修改已打开的文件', (t) => {
  const { dir } = fixture(t);
  const file = path.join(dir, 'slice.config');
  const backup = path.join(dir, 'before.config');
  const other = path.join(dir, 'other.config');
  const unchanged = () => fs.readFileSync(file, 'utf8');
  editOptionalPart(file, 12, () => assert.fail('缺失时不应写入文件'));
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.writeFileSync(file, 'source');
  assert.throws(() => editOptionalPart(file, 12, () => 'x'.repeat(13)), /配置/);
  assert.equal(unchanged(), 'source');
  fs.linkSync(file, other);
  assert.throws(() => editOptionalPart(other, 12, () => 'bad'), /配置/);
  fs.unlinkSync(other);
  fs.symlinkSync(file, other);
  assert.throws(() => editOptionalPart(other, 12, () => 'bad'), { code: 'ELOOP' });
  assert.equal(unchanged(), 'source');
  editOptionalPart(file, 12, (xml) => {
    assert.equal(xml, 'source');
    fs.renameSync(file, backup);
    fs.writeFileSync(file, 'new');
    return 'revised';
  });
  assert.equal(unchanged(), 'new');
  assert.equal(fs.readFileSync(backup, 'utf8'), 'revised');
});

test('日志按当前用户权限写入，轮换后仍脱敏，不会沿符号链接或硬链接追加', (t) => {
  const { dir } = fixture(t);
  initLog(dir);
  const file = path.join(dir, 'logs', 'app.log');
  const old = path.join(dir, 'logs', 'app.old.log');
  const other = path.join(dir, 'other.txt');
  t.mock.method(console, 'error', () => {});
  fs.writeFileSync(other, 'keep');
  fs.symlinkSync(other, file);
  logError('test', 'ignored');
  fs.unlinkSync(file);
  fs.linkSync(other, file);
  logError('test', 'ignored');
  assert.equal(fs.readFileSync(other, 'utf8'), 'keep');
  fs.unlinkSync(file);
  const payload = 'a'.repeat(512 * 1024 + 1);
  fs.writeFileSync(file, payload, { mode: 0o644 });
  logError('test', 'accessCode=fixture-only');
  assert.equal(fs.readFileSync(old, 'utf8'), payload);
  const log = fs.readFileSync(file, 'utf8');
  for (const current of [old, file]) assert.equal(fs.statSync(current).mode & 0o077, 0);
  assert.match(log, /\[隐藏\]/);
  assert.doesNotMatch(log, /fixture-only/);
});
