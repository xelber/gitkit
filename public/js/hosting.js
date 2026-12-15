// Web links for hosted remotes (GitHub, GitLab, Bitbucket). No DOM code, so tests can import it.

/** Parse a remote URL into { host, path } (path without .git), or null. */
export function parseRemote(url) {
  if (!url) return null;
  let m = /^[\w.-]+@([^:/]+):(?:\d+\/)?(.+?)(?:\.git)?\/?$/.exec(url); // git@host:owner/repo.git
  if (m && !url.includes('://')) return { host: m[1].toLowerCase(), path: m[2] };
  m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^:/]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(url);
  if (m) return { host: m[1].toLowerCase(), path: m[2].replace(/^scm\//, '') };
  return null;
}

export function hostKind(host) {
  if (host === 'github.com' || host.includes('github')) return 'github';
  if (host === 'bitbucket.org' || host.includes('bitbucket')) return 'bitbucket';
  if (host === 'gitlab.com' || host.includes('gitlab')) return 'gitlab';
  return null;
}

/** { kind, web, pullRequest(branch, base) } or null when the host is unknown. */
export function hosting(url) {
  const r = parseRemote(url);
  if (!r) return null;
  const kind = hostKind(r.host);
  if (!kind) return null;
  const web = `https://${r.host}/${r.path}`;
  const enc = encodeURIComponent;
  const pullRequest = (branch, base) => {
    if (kind === 'github') return `${web}/compare/${base ? `${enc(base)}...` : ''}${enc(branch)}?expand=1`;
    if (kind === 'gitlab') return `${web}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${enc(branch)}${base ? `&merge_request%5Btarget_branch%5D=${enc(base)}` : ''}`;
    return `${web}/pull-requests/new?source=${enc(branch)}${base ? `&dest=${enc(base)}` : ''}`;
  };
  const branchUrl = (branch) => (kind === 'bitbucket' ? `${web}/branch/${enc(branch)}` : kind === 'gitlab' ? `${web}/-/tree/${enc(branch)}` : `${web}/tree/${enc(branch)}`);
  const commitUrl = (sha) => (kind === 'bitbucket' ? `${web}/commits/${sha}` : kind === 'gitlab' ? `${web}/-/commit/${sha}` : `${web}/commit/${sha}`);
  return { kind, web, pullRequest, branchUrl, commitUrl };
}
