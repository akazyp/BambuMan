// Decide from first-parent history. The git tag and release branch describe the exact packaged tree.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export function increment(version, subjects) {
  if (!semver.test(version)) throw new Error('Expected a stable semantic version');
  const [major, minor, patch] = version.split('.').map(Number);
  if (subjects.some((s) => /^[a-z][\w-]*(?:\([^)]*\))?!:/i.test(s) || /^BREAKING CHANGE:/i.test(s)))
    return [major + 1, 0, 0].join('.');
  if (subjects.some((s) => /^feat(?:\([^)]*\))?:/i.test(s))) return [major, minor + 1, 0].join('.');
  return [major, minor, patch + 1].join('.');
}
export function needsRelease(changed) {
  return changed.some((file) =>
    /^(?:electron\/|src\/|native\/|build\/|licenses\/|(?:index|mobile)\.html$|package(?:-lock)?\.json$|LICENSE$|THIRD_PARTY_NOTICES\.md$|vite\.config\.ts$|scripts\/(?:build-[^/]+|adhoc-sign)\.[cm]js$)/.test(
      file,
    ),
  );
}
function safeSubject(s) {
  return Array.from(
    s
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .replace(/[@<>&\x60\\|*_[\]~]/g, (c) => '&#' + c.charCodeAt(0) + ';')
      .trim(),
  )
    .slice(0, 320)
    .join('');
}

export function releasePlan(cwd = process.cwd()) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd();
  const read = (name) => fs.readFileSync(path.join(cwd, name), 'utf8');
  const source = git('rev-parse', 'HEAD');
  const day = git('show', '-s', '--format=%cs', source);
  const previous = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/release').split(
    '\n',
  )[0];
  const old = (name) => git('show', previous + ':' + name) + '\n';
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  if (!semver.test(pkg.version) || lock.version !== pkg.version || lock.packages[''].version !== pkg.version)
    throw new Error('Source version mismatch');
  const info = previous ? JSON.parse(old('release-manifest.json')) : null;
  if (info) {
    if (!semver.test(info.version) || !/^[a-f0-9]{40}$/.test(info.source))
      throw new Error('Invalid release metadata');
    git('merge-base', '--is-ancestor', info.source, source);
    if (git('rev-parse', 'refs/tags/v' + info.version + '^{commit}') !== previous)
      throw new Error('The current release branch does not match its tag');
  }
  const retry = info?.source === source;
  if (
    info &&
    !retry &&
    !needsRelease(git('diff', '--name-only', '-z', info.source, source, '--').split('\0'))
  )
    return null;
  const subjects =
    info && !retry
      ? git('log', '--first-parent', '--format=%s', info.source + '..' + source).split('\n')
      : [];
  const version = !info ? pkg.version : retry ? info.version : increment(info.version, subjects);
  const tag = 'v' + version;
  if (!retry && git('tag', '--list', tag)) throw new Error('Existing tag cannot be replaced');
  let changelog = info ? old('CHANGELOG.md') : read('CHANGELOG.md');
  if (info && !retry) {
    const start = changelog.indexOf('\n## ');
    if (start < 0) throw new Error('Missing history section');
    const entries = subjects.map((s) => '- ' + safeSubject(s)).join('\n');
    const section =
      '## ' +
      version +
      ' · ' +
      day +
      '\n\n' +
      entries +
      '\n\n[比较变更](https://github.com/akazyp/BambuMan/compare/v' +
      info.version +
      '...' +
      tag +
      ')\n';
    changelog = changelog.slice(0, start) + '\n' + section + changelog.slice(start);
  }
  const notes = changelog.split('\n## ')[1];
  if (!notes?.startsWith(version + ' · ')) throw new Error('First release notes do not match package.json');
  const repo = 'https://github.com/akazyp/BambuMan';
  const download = (arch) => `${repo}/releases/download/${tag}/BambuMan-${version}-${arch}.dmg`;
  const summary = [
    '## ' + notes.trim(),
    '',
    '### 安装到 Mac（macOS 13 及以上）',
    '',
    `[Apple 芯片版（arm64）](${download('arm64')}) · [Intel 版（x64）](${download('x64')})`,
    '',
    '升级前请先备份并退出旧版。双击 DMG，把 BambuMan 拖到右侧文件夹，再从「应用程序」打开。',
    '',
    '如果提示无法验证开发者，请先确认来源可信。在「系统设置 → 隐私与安全性」里，点 BambuMan 旁的「仍要打开」。',
    '',
    `[连接帮助](${repo}/blob/${tag}/docs/guide.md#本地网络与连接排查) · [对应源码](${repo}/tree/${tag}) · [原始提交](${repo}/commit/${source})`,
    '',
  ].join('\n');
  function apply() {
    const save = (name, value) =>
      fs.writeFileSync(
        path.join(cwd, name),
        typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n',
      );
    pkg.version = lock.version = lock.packages[''].version = version;
    save('package.json', pkg);
    save('package-lock.json', lock);
    save('release-manifest.json', { source, version });
    save('CHANGELOG.md', changelog);
  }
  return { version, tag, summary, source, previous, retry, apply };
}
export function createSnapshot(plan, cwd = process.cwd()) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'github-actions[bot]',
        GIT_COMMITTER_NAME: 'github-actions[bot]',
        GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
        GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
      },
    }).trim();
  if (plan.retry) return plan.previous;
  if (git('rev-parse', 'HEAD') !== plan.source || git('status', '--porcelain', '--untracked-files=no'))
    throw new Error('Source changed before publication');
  plan.apply();
  git('add', '--', 'release-manifest.json', 'package.json', 'package-lock.json', 'CHANGELOG.md');
  const parents = plan.previous ? ['-p', plan.previous, '-p', plan.source] : ['-p', plan.source];
  const commit = git('commit-tree', git('write-tree'), ...parents, '-m', 'release: ' + plan.tag);
  git('tag', plan.tag, commit);
  // One transaction, no force. A competing publish is a conflict.
  git('push', '--atomic', 'origin', commit + ':refs/heads/release', 'refs/tags/' + plan.tag);
  return commit;
}
