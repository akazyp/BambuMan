// Only facts returned by the base repository API participate in the merge decision.
// Do not run, source or unpack anything from a contributor in the privileged workflow.
export const gate = 'Maintainer review';
export function reviewDecision(pr, reviews, repository) {
  const owner = repository.split('/')[0].toLowerCase();
  const sameAccount = (user) => user?.login?.toLowerCase() === owner && user.type === 'User';
  const deny = (description) => ({ state: 'pending', description });
  if (
    pr.base?.repo?.full_name !== repository ||
    pr.base.ref !== 'main' ||
    pr.state !== 'open' ||
    pr.merged ||
    !pr.head?.repo
  )
    return deny('Not an open pull request to main');
  if (pr.draft) return deny('Draft pull request');
  if (pr.labels?.some(({ name }) => ['hold', 'do not merge'].includes(name.toLowerCase())))
    return deny('On hold');
  const latest = new Map();
  for (const r of [...reviews].sort((a, b) => a.id - b.id)) {
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) continue;
    latest.set(r.user?.login, r);
  }
  if (
    [...latest.values()].some(
      (r) =>
        r.state === 'CHANGES_REQUESTED' &&
        (sameAccount(r.user) || ['OWNER', 'COLLABORATOR', 'MEMBER'].includes(r.author_association)),
    )
  )
    return deny('Changes requested');
  const trusted = sameAccount(pr.user) && pr.head.repo.full_name === repository;
  const approved = [...latest.values()].some(
    (r) => sameAccount(r.user) && r.state === 'APPROVED' && r.commit_id === pr.head.sha,
  );
  if (!trusted && !approved) return deny('Owner approval of this revision is required');
  return {
    state: 'success',
    description: trusted ? 'Owner pull request from this repository' : 'Owner approved the current revision',
  };
}

export function matchesRun(run, pr) {
  return (
    run?.event === 'pull_request' &&
    run.head_sha === pr.head.sha &&
    run.head_branch === pr.head.ref &&
    run.head_repository?.full_name === pr.head.repo?.full_name &&
    run.path?.split('@')[0] === '.github/workflows/verify.yml' &&
    (!run.pull_requests?.length || run.pull_requests.some((x) => x.number === pr.number))
  );
}

export function candidateRun(runs, pr) {
  return runs
    .filter((run) => matchesRun(run, pr))
    .sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt)[0];
}

export function commitTitle(pr) {
  const title = pr.title
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+\(#\d+\)$/, '');
  if (!title) throw new Error('Missing pull request title');
  return Array.from(title).slice(0, 160).join('') + ' (#' + pr.number + ')';
}
