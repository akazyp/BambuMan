import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/automation/integrate.mjs', import.meta.url));
const sha = 'a'.repeat(40),
  stage = 'b'.repeat(40);
const repo = 'owner/app',
  account = { login: 'owner', type: 'User' };
const base = { full_name: repo };

async function run(
  t,
  { draft, external, approval, conclusion = 'success', change, conflict, hold, reviewEvent, noCriteria } = {},
) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-merge-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const pr = {
    state: 'open',
    draft: !!draft,
    number: 7,
    title: 'fix: Inventory',
    changed_files: 1,
    body: noCriteria ? '' : '## 预期行为\n同一操作只加一卷\n## 验证\nnpm test 加上模拟断线重试',
    base: { ref: 'main', repo: base },
    labels: hold ? [{ name: 'hold' }] : [],
    user: external ? { login: 'contributor', type: 'User' } : account,
    head: { sha, ref: 'topic', repo: external ? { full_name: 'contributor/app' } : base },
  };
  const eventPath = path.join(tmp, 'event.json');
  fs.writeFileSync(
    eventPath,
    JSON.stringify({
      repository: base,
      workflow_run: {
        event: reviewEvent ? 'pull_request_review' : 'pull_request',
        pull_requests: reviewEvent ? [] : [{ number: pr.number }],
        head_sha: sha,
      },
    }),
  );
  const writes = [];
  let fetched = 0;
  const server = http.createServer(async (req, res) => {
    const route = req.url.split('?')[0].replace('/repos/' + repo, '');
    const answer = (result, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(result === undefined ? '' : JSON.stringify(result));
    };
    if (req.headers.authorization !== 'Bearer test-only') return answer({}, 401);
    if (req.method === 'GET') {
      switch (route) {
        case '/pulls':
          return answer([pr]);
        case '/pulls/7': {
          fetched++;
          if (fetched > 1 && change) return answer({ ...pr, head: { ...pr.head, sha: stage } });
          return answer(pr);
        }
        case '/pulls/7/files':
          return answer([{ filename: 'electron/db.ts', patch: '@@ -10,6 +14,7 @@' }]);
        case '/pulls/7/reviews':
          return answer(approval ? [{ id: 1, user: account, state: 'APPROVED', commit_id: approval }] : []);
        case '/actions/workflows/verify.yml/runs':
          return answer({
            workflow_runs: [
              {
                event: 'pull_request',
                path: '.github/workflows/verify.yml',
                head_branch: pr.head.ref,
                head_repository: pr.head.repo,
                head_sha: sha,
                pull_requests: [],
                conclusion,
                status: 'completed',
                run_attempt: 1,
                run_number: 12,
              },
            ],
          });
        default:
          return answer({}, 404);
      }
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    writes.push([req.method, route, JSON.parse(body)]);
    if (route === '/statuses/' + sha) return answer({}, 201);
    if (route === '/pulls/7/merge') return conflict ? answer({}, 409) : answer({ merged: true, sha: stage });
    if (route === '/actions/workflows/release.yml/dispatches') return answer(undefined, 204);
    answer({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  await promisify(execFile)(process.execPath, [script], {
    cwd: tmp,
    timeout: 12000,
    env: {
      GITHUB_REPOSITORY: repo,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_STEP_SUMMARY: path.join(tmp, 'summary.md'),
      GH_TOKEN: 'test-only',
      GITHUB_SERVER_URL: 'https://example.invalid',
      GITHUB_RUN_ID: '23',
      GITHUB_API_URL: 'http://127.0.0.1:' + server.address().port,
    },
  });
  const summary = fs.readFileSync(path.join(tmp, 'summary.md'), 'utf8');
  assert.match(summary, /electron\/db\.ts:14/);
  assert.match(summary, /tests\/inventory.test.ts/);
  assert.equal(writes[0][0], 'POST');
  assert.equal(writes[0][1], '/statuses/' + sha);
  assert.equal(writes[0][2].context, 'Maintainer review');
  return { decision: writes[0][2].state, actions: writes.slice(1) };
}

test('维护者改动和已通过本次审核的外部改动使用指定提交合并，随后触发发布检查', async (t) => {
  for (const options of [{}, { external: true, approval: sha, reviewEvent: true }]) {
    const { decision, actions } = await run(t, options);
    assert.equal(decision, 'success');
    assert.deepEqual(actions, [
      [
        'PUT',
        '/pulls/7/merge',
        {
          sha,
          merge_method: 'squash',
          commit_title: 'fix: Inventory (#7)',
          commit_message: 'Reviewed via pull request #7.',
        },
      ],
      ['POST', '/actions/workflows/release.yml/dispatches', { ref: 'main' }],
    ]);
  }
});

test('草稿、暂停、审核过期、检查失败和提交变化都不会合并或发布', async (t) => {
  for (const options of [
    { draft: true },
    { noCriteria: true },
    { hold: true },
    { external: true },
    { external: true, approval: stage },
    { conclusion: 'failure' },
    { change: true },
  ]) {
    const result = await run(t, options);
    if (!options.conclusion && !options.change) assert.equal(result.decision, 'pending');
    assert.deepEqual(result.actions, []);
  }
  const { actions } = await run(t, { conflict: true });
  assert.equal(actions.length, 1);
  assert.equal(actions[0][1], '/pulls/7/merge');
});
