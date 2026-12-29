import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidateRun, commitTitle, reviewDecision } from '../../scripts/automation/policy.mjs';
import { inspect } from '../../scripts/automation/sarif.mjs';

const repo = 'owner/thing',
  main = { full_name: repo };
const owner = { login: 'owner', type: 'User' };
const pr = {
  number: 12,
  title: 'feat: 库存',
  state: 'open',
  draft: false,
  user: owner,
  base: { ref: 'main', repo: main },
  head: { sha: 'a'.repeat(40), ref: 'change', repo: main },
};
const external = {
  ...pr,
  user: { login: 'someone', type: 'User' },
  head: { ...pr.head, repo: { full_name: 'someone/thing' } },
};
const approved = { id: 1, state: 'APPROVED', user: owner, commit_id: pr.head.sha };
const ok = (request, reviews = []) => reviewDecision(request, reviews, repo).state === 'success';

test('本人同仓 PR 自动通过身份检查，外部或协作者必须经本人批准最新提交', () => {
  assert.ok(ok(pr));
  for (const candidate of [
    external,
    { ...pr, user: external.user },
    { ...external, user: owner },
    { ...pr, user: { ...owner, type: 'Bot' } },
  ]) {
    assert.equal(ok(candidate), false);
    assert.equal(ok(candidate, [{ ...approved, user: external.user }]), false);
    assert.equal(ok(candidate, [{ ...approved, commit_id: 'b'.repeat(40) }]), false);
    assert.ok(ok(candidate, [approved]));
    assert.equal(ok(candidate, [approved, { ...approved, id: 3, state: 'DISMISSED' }]), false);
    assert.equal(ok(candidate, [approved, { ...approved, id: 2, state: 'CHANGES_REQUESTED' }]), false);
  }
});
test('草稿、暂停、未解决的变更请求和非主分支不自动合并', () => {
  for (const patch of [
    { draft: true },
    { state: 'closed' },
    { merged: true },
    { labels: [{ name: 'Hold' }] },
    { base: { ...pr.base, ref: 'release' } },
    { base: { ref: 'main', repo: { full_name: 'fork/thing' } } },
  ])
    assert.equal(ok({ ...pr, ...patch }, [approved]), false);
  assert.equal(
    ok(pr, [{ id: 4, state: 'CHANGES_REQUESTED', user: external.user, author_association: 'COLLABORATOR' }]),
    false,
  );
  assert.equal(commitTitle({ ...pr, title: 'feat: \n 新增\u200b盘点 (#12)' }), 'feat: 新增盘点 (#12)');
});
test('不能借用同名分支、其他工作流或上次成功的测试', () => {
  const run = {
    path: '.github/workflows/verify.yml',
    event: 'pull_request',
    head_sha: pr.head.sha,
    head_branch: pr.head.ref,
    head_repository: main,
    pull_requests: [pr],
    run_number: 1,
    run_attempt: 1,
    conclusion: 'success',
  };
  for (const patch of [
    { path: 'bogus.yml' },
    { event: 'push' },
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'other' },
    { head_repository: external.head.repo },
    { pull_requests: [{ number: 13 }] },
  ])
    assert.equal(candidateRun([{ ...run, ...patch }], pr), undefined);
  assert.equal(
    candidateRun([run, { ...run, run_attempt: 2, conclusion: 'failure' }], pr).conclusion,
    'failure',
  );
  assert.equal(candidateRun([run, { ...run, run_number: 2, conclusion: null }], pr).conclusion, null);
  assert.equal(
    candidateRun([{ ...run, head_repository: external.head.repo, pull_requests: [] }], external).conclusion,
    'success',
  );
});
test('CodeQL 遇到高危规则、错误和缺失报告时阻止合并', () => {
  const tool = {
    driver: { rules: [{ id: 'medium', properties: { 'security-severity': '6.9' } }] },
    extensions: [{ rules: [{ id: 'high', properties: { 'security-severity': '7.0' } }] }],
  };
  assert.deepEqual(
    inspect({
      runs: [
        { tool, results: [{ ruleId: 'high' }, { ruleId: 'medium' }, { ruleId: 'other', level: 'error' }] },
      ],
    }).map((f) => f.block),
    [true, false, true],
  );
  assert.throws(() => inspect({ runs: [] }));
  assert.throws(() =>
    inspect({ runs: [{ tool, invocations: [{ executionSuccessful: false }], results: [] }] }),
  );
});
