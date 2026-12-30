import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { increment, needsRelease, releasePlan, createSnapshot } from '../../scripts/automation/version.mjs';

test('版本按合并范围取最高级别，文档及检查脚本不单独发版', () => {
  assert.equal(increment('1.2.9', ['fix: 颜色']), '1.2.10');
  assert.equal(increment('1.2.9', ['fix: x', 'feat(ams): 料架']), '1.3.0');
  assert.equal(increment('1.2.9', ['feat: 新界面', 'fix(data)!: 新格式']), '2.0.0');
  assert.throws(() => increment('broken', ['test']));
  assert.equal(
    needsRelease(['README.md', 'qa/table.cjs', 'tests/a.ts', '.github/workflows/verify.yml']),
    false,
  );
  for (const f of [
    'src/a.ts',
    'package-lock.json',
    'scripts/build-ocr.mjs',
    'native/ocr.swift',
    'electron/db.ts',
  ])
    assert.ok(needsRelease([f]));
});

function repository(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-release-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, 'checkout');
  fs.mkdirSync(dir);
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (name, content) =>
    fs.writeFileSync(
      path.join(dir, name),
      typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n',
    );
  git('init', '-b', 'main');
  git('config', 'user.name', 'Release Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  git('init', '--bare', '-b', 'main', '../origin.git');
  git('remote', 'add', 'origin', path.join(parent, 'origin.git'));
  fs.mkdirSync(path.join(dir, 'src'));
  put('package.json', { name: 'bambuman', version: '1.2.0' });
  put('package-lock.json', { version: '1.2.0', packages: { '': { version: '1.2.0' } } });
  put('CHANGELOG.md', '# History\n\n## 1.2.0 · 2026-12-29\n\n- First.\n');
  put('src/test.ts', 'export const a=1;');
  const commit = (title) => {
    git('add', '.');
    git('commit', '-m', title);
    git('push', 'origin', 'main');
    return git('rev-parse', 'HEAD');
  };
  const first = commit('feat: 初始');
  const publish = () => {
    const plan = releasePlan(dir);
    const snapshot = createSnapshot(plan, dir);
    assert.equal(git('rev-parse', 'origin/release'), snapshot);
    assert.equal(git('rev-parse', plan.tag), snapshot);
    const body = (file) => JSON.parse(git('show', plan.tag + ':' + file));
    assert.equal(body('package.json').version, plan.version);
    assert.equal(body('package-lock.json').version, plan.version);
    assert.equal(body('package-lock.json').packages[''].version, plan.version);
    assert.equal(body('release-manifest.json').source, plan.source);
    // Restore this disposable fixture to simulate a clean checkout for the next CI run.
    git('restore', '--staged', '--worktree', '--source=HEAD', '.');
    return plan;
  };
  return { git, dir, first, put, commit, publish };
}
test('本地裸仓端到端演练，主线不回写，发布可重试，版本和变更记录持续累积', (t) => {
  const { git, dir, first, put, commit, publish } = repository(t);
  assert.equal(publish().tag, 'v1.2.0');
  const old = git('rev-parse', 'v1.2.0');
  assert.equal(git('rev-parse', 'main'), first);
  assert.equal(publish().retry, true);
  put('README.md', 'Docs');
  commit('docs: 使用说明');
  assert.equal(releasePlan(dir), null);
  put('src/test.ts', 'export const a=2;');
  commit('fix: 同时修改后禁止旧值写回');
  assert.equal(publish().tag, 'v1.2.1');
  put('src/test.ts', 'export const a=3;');
  commit('feat: 统计 <img> @mention');
  const next = publish();
  assert.equal(next.tag, 'v1.3.0');
  assert.doesNotMatch(next.summary, /<img>|@mention/);
  for (const [label, arch] of [
    ['Apple 芯片版', 'arm64'],
    ['Intel 版', 'x64'],
  ]) {
    const url = `https://github.com/akazyp/BambuMan/releases/download/v1.3.0/BambuMan-1.3.0-${arch}.dmg`;
    assert.ok(next.summary.includes(`[${label}（${arch}）](${url})`));
  }
  assert.match(next.summary, /备份.*退出旧版.*双击 DMG.*拖到右侧文件夹.*从「应用程序」打开/);
  assert.match(next.summary, /无法验证开发者.*来源可信.*系统设置 → 隐私与安全性.*BambuMan 旁的「仍要打开」/);
  assert.match(next.summary, /\/blob\/v1\.3\.0\/docs\/guide\.md#本地网络与连接排查/);
  assert.doesNotMatch(next.summary, /SHA256SUMS|shasum|终端|校验|任何来源|spctl|xattr|1\.2\.0-.*dmg/);
  const history = git('show', 'v1.3.0:CHANGELOG.md');
  assert.match(history, /1\.3\.0[\s\S]*1\.2\.1[\s\S]*1\.2\.0/);
  assert.equal(old, git('rev-parse', 'v1.2.0'));
  git('merge-base', '--is-ancestor', old, 'origin/release');
  assert.deepEqual(git('tag', '--list').split('\n'), ['v1.2.0', 'v1.2.1', 'v1.3.0']);
});
test('禁止替换旧标签，源码变更后禁止继续发布旧构建', (t) => {
  const { git, dir, put } = repository(t);
  const plan = releasePlan(dir);
  put('src/test.ts', 'uncommitted');
  assert.throws(() => createSnapshot(plan, dir), /Source changed/);
  git('tag', 'v1.2.0');
  assert.throws(() => releasePlan(dir), /Existing tag/);
});
