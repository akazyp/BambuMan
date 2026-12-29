import fs from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { scopeReview, scopeSummary } from './scope.mjs';
import { gate, reviewDecision, candidateRun, commitTitle } from './policy.mjs';

const repo = process.env.GITHUB_REPOSITORY;
const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const token = process.env.GH_TOKEN;
if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo) || event.repository?.full_name !== repo)
  throw new Error('Unexpected repository');
const root = process.env.GITHUB_API_URL + '/repos/' + repo;
async function api(method, path, body, allowed = []) {
  const response = await fetch(root + path, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2026-03-10',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (allowed.includes(response.status)) return { blocked: response.status };
  if (!response.ok) throw new Error('GitHub ' + method + ' ' + path + ' returned ' + response.status);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
const get = (path) => api('GET', path);

async function list(path) {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    const batch = await get(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
  throw new Error('Too many results to verify safely');
}
async function verify(pr) {
  const result = await get(
    '/actions/workflows/verify.yml/runs?event=pull_request&per_page=100&head_sha=' + pr.head.sha,
  );
  const run = candidateRun(result.workflow_runs, pr);
  return run?.status === 'completed' && run.conclusion === 'success';
}
const reviews = (pr) => list('/pulls/' + pr.number + '/reviews');
const status = (sha, decision) =>
  api('POST', '/statuses/' + sha, {
    ...decision,
    context: gate,
    target_url: process.env.GITHUB_SERVER_URL + '/' + repo + '/actions/runs/' + process.env.GITHUB_RUN_ID,
  });
async function integrate(number) {
  const path = '/pulls/' + number;
  const pr = await get(path);
  if (pr.state !== 'open' || pr.base.ref !== 'main' || !pr.head.repo || pr.base.repo.full_name !== repo)
    return;
  const sha = pr.head.sha;
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid commit');
  const [files, responses, verified] = await Promise.all([list(path + '/files'), reviews(pr), verify(pr)]);
  const decide = (current, feedback) => {
    const result = scopeReview(current, files);
    return result.reason
      ? { state: 'pending', description: result.reason }
      : reviewDecision(current, feedback, repo);
  };
  const decision = decide(pr, responses);
  console.log('#' + number + ' ' + decision.description);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      scopeSummary(pr, files, decision, scopeReview(pr, files), verified),
    );
  await status(sha, decision);
  if (decision.state !== 'success' || !verified) return;

  // Give protected-branch checks a moment to settle. Do not bypass GitHub's branch policy.
  for (const delay of [1500, 4000, 9000]) {
    await wait(delay);
    const fresh = await get(path);
    if (fresh.state !== 'open' || fresh.head.sha !== sha || fresh.base.ref !== 'main' || !fresh.head.repo)
      return;
    const check = decide(fresh, await reviews(fresh));
    if (check.state !== 'success') return status(sha, check);
    if (!(await verify(fresh))) return;
    if (fresh.mergeable === false || fresh.mergeable_state === 'behind') {
      console.log('Branch must be updated before merge.');
      return;
    }
    const result = await api(
      'PUT',
      path + '/merge',
      {
        sha,
        merge_method: 'squash',
        commit_title: commitTitle(fresh),
        commit_message: 'Reviewed via pull request #' + number + '.',
      },
      [405, 409],
    );
    if (result.blocked === 409) return;
    if (result.merged) {
      console.log('Merged #' + number + ' at ' + result.sha);
      // A push made by GITHUB_TOKEN cannot be relied on to fire a push workflow.
      await api('POST', '/actions/workflows/release.yml/dispatches', { ref: 'main' });
      return;
    }
  }
  console.log('Merge is blocked by branch rules or unresolved conversations. Re-run after resolving.');
}

async function main() {
  const run = event.workflow_run;
  if (
    run &&
    !(
      run.event === 'pull_request' ||
      run.event === 'pull_request_review' ||
      run.event === 'pull_request_review_comment'
    )
  )
    return;
  if (event.pull_request) {
    if (event.pull_request.base.ref === 'main') await integrate(event.pull_request.number);
    return;
  }
  const pulls = await list('/pulls?base=main&state=open');
  const relevant = pulls.filter(
    (pr) => !run || run.pull_requests?.some((x) => x.number === pr.number) || pr.head.sha === run.head_sha,
  );
  for (const pr of relevant) await integrate(pr.number);
}
await main();
