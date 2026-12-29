import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { releasePlan, createSnapshot } from './version.mjs';

const repo = process.env.GITHUB_REPOSITORY;
if (repo !== 'akazyp/BambuMan' || process.env.GITHUB_REF !== 'refs/heads/main')
  throw new Error('Release is restricted to the upstream main branch');
const plan = releasePlan();
if (plan && plan.source !== process.env.GITHUB_SHA) throw new Error('Unexpected checkout');
const [mode] = process.argv.slice(2);
const root = process.env.GITHUB_API_URL + '/repos/' + repo;
async function api(method, route, body, optional = false) {
  const response = await fetch(root + route, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + process.env.GH_TOKEN,
      'X-GitHub-Api-Version': '2026-03-10',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub ' + method + ' ' + route + ' returned ' + response.status);
  return response.json();
}
async function release() {
  const published = await api('GET', '/releases/tags/' + plan.tag, undefined, true);
  if (published || mode === 'prepare') return published;
  // Get-by-tag lists published releases. The write-scoped publisher can also see drafts.
  for (let page = 1; page <= 10; page++) {
    const releases = await api('GET', '/releases?per_page=100&page=' + page);
    const found = releases.find((r) => r.tag_name === plan.tag);
    if (found || releases.length < 100) return found;
  }
  throw new Error('Please check for an existing draft');
}
const head = async () => (await api('GET', '/git/ref/heads/main')).object.sha;
async function prepare() {
  const output = (key, value) => fs.appendFileSync(process.env.GITHUB_OUTPUT, key + '=' + value + '\n');
  if (!plan || (await head()) !== plan.source) {
    console.log('No application changes or a newer main exists.');
    output('build', 'false');
    return;
  }
  const found = await release();
  if (found && !found.draft) {
    if (!plan.retry) throw new Error('Conflicting public release');
    console.log('Already released: ' + plan.tag);
    output('build', 'false');
    return;
  }
  plan.apply();
  output('build', 'true');
  output('tag', plan.tag);
  console.log('Preparing ' + plan.tag);
}
async function publish() {
  if (!plan || plan.tag !== process.env.EXPECTED_TAG)
    throw new Error('Release plan changed. Retry with current main.');
  const dir = path.join(process.env.RUNNER_TEMP, 'verified-images');
  const names = ['arm64', 'x64'].map((arch) => 'BambuMan-' + plan.version + '-' + arch + '.dmg');
  const hashes = new Map();
  for (const name of [...names, 'SHA256SUMS']) {
    const file = path.join(dir, name);
    if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular file');
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    hashes.set(name, hash.digest('hex'));
  }
  if (
    fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8') !==
    names.map((name) => hashes.get(name) + '  ' + name + '\n').join('')
  )
    throw new Error('Package checksum mismatch');
  if ((await head()) !== plan.source) {
    console.log('Superseded by newer main');
    return;
  }
  let found = await release();
  if (found && !found.draft) {
    if (!plan.retry) throw new Error('Conflicting public release');
    console.log('Already public');
    return;
  }
  if (found && found.author?.login !== 'github-actions[bot]') throw new Error('A maintainer owns this draft');
  const commit = createSnapshot(plan);
  if (!found)
    found = await api('POST', '/releases', {
      tag_name: plan.tag,
      target_commitish: commit,
      name: 'BambuMan ' + plan.tag,
      body: plan.summary,
      draft: true,
      prerelease: false,
    });
  if (!found.draft || found.tag_name !== plan.tag) throw new Error('No matching draft');
  if (found.assets.some((asset) => !hashes.has(asset.name))) throw new Error('Unknown file in release draft');
  const files = Array.from(hashes.keys()).map((name) => path.join(dir, name));
  execFileSync('gh', ['release', 'upload', plan.tag, '--repo', repo, '--clobber', ...files], {
    stdio: 'inherit',
    timeout: 600000,
  });
  const draft = await api('GET', '/releases/' + found.id);
  if (
    !draft.draft ||
    draft.tag_name !== plan.tag ||
    draft.assets.length !== hashes.size ||
    draft.assets.some(
      (asset) =>
        !hashes.has(asset.name) ||
        asset.state !== 'uploaded' ||
        asset.digest !== 'sha256:' + hashes.get(asset.name),
    )
  )
    throw new Error('Remote assets are incomplete. Leaving as a draft.');
  if ((await api('GET', '/git/ref/tags/' + plan.tag)).object.sha !== commit)
    throw new Error('Tag changed during upload');
  const published = await api('PATCH', '/releases/' + found.id, {
    draft: false,
    body: plan.summary,
    make_latest: 'true',
  });
  if (published.draft) throw new Error('Publication did not complete');
  console.log('Published ' + published.html_url);
}
if (mode === 'prepare') await prepare();
else if (mode === 'publish') await publish();
else throw new Error('Expected prepare or publish');
