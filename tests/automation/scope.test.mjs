import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scopeReview, scopeSummary } from '../../scripts/automation/scope.mjs';

const pr = { number: 7, changed_files: 1, head: { sha: 'a'.repeat(40) } };
const files = [{ filename: 'electron/printerFleet.ts', patch: '@@ -2 +3 @@\n+private' }];
const filled = '## 预期行为\n更换料卷后需核对\n## 验证\n仅在模拟设备重放了换卷，没有在实际设备验证';
const result = (body, changes = files) => scopeReview({ ...pr, body }, changes);

test('自动审查只允许文档省略验收条件，并检查更名前的路径', () => {
  const template = fs.readFileSync(
    new URL('../../.github/pull_request_template.md', import.meta.url),
    'utf8',
  );
  assert.match(result(template).reason, /预期行为/);
  assert.match(result('## 预期行为\n有说明\n## 验证\n<!-- TODO -->\n- [ ] 尚未验证').reason, /验证/);
  assert.equal(result(undefined, [{ filename: 'docs/guide.md' }]).reason, undefined);
  assert.ok(result('', [{ filename: 'docs/guide.md', previous_filename: 'electron/db.ts' }]).reason);
  assert.ok(result(filled, []).reason);
  assert.ok(result(filled, [...files, ...files]).reason);
  assert.equal(result(filled).reason, undefined);
  assert.ok(result('<!-- unfinished\n' + filled).reason);
  assert.ok(result('## 预期行为\n<!-- only\n a reminder -->\n## 验证\n运行测试').reason);
  assert.ok(result('## 预<!-- note -->期行为\n说明\n## 验证\n通过').reason);
  assert.equal(result('<!-- directions -->\n' + filled + '\n<!-- done -->').reason, undefined);
  assert.equal(result('## Expected behavior\nStocks stay unchanged\n## Tests\nnpm test').reason, undefined);
});

test('安装窗口归入发布检查，Vision 仍归入识别检查', () => {
  const installer = result(filled, [{ filename: 'native/dmg.swift' }]);
  assert.ok(installer.conclusions.has('许可、依赖与发布'));
  assert.ok(!installer.conclusions.has('手机会话和识别'));
  assert.ok(result(filled, [{ filename: 'native/ocr.swift' }]).conclusions.has('手机会话和识别'));
});

test('审查摘要列出相关检查和位置，不呈现外部提交中的原始 Markdown、路径注入或代码', () => {
  const review = result(filled);
  const output = scopeSummary(
    pr,
    [...files, { filename: 'img](https://example.invalid)' }],
    { description: 'OK' },
    review,
    true,
  );
  assert.match(output, /printerFleet\.ts:3/);
  assert.match(output, /tests\/printer\.test\.ts/);
  assert.doesNotMatch(output, /example\.invalid|private/);
});
