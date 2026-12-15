// Hosting accounts (GitHub, GitLab, Bitbucket): check a token, list repositories, give git the login.
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ASKPASS = path.join(__dirname, 'askpass.sh');

const DEFAULTS = {
  github: { api: 'https://api.github.com', host: 'github.com', user: 'x-access-token' },
  gitlab: { api: 'https://gitlab.com/api/v4', host: 'gitlab.com', user: 'oauth2' },
  bitbucket: { api: 'https://api.bitbucket.org/2.0', host: 'bitbucket.org', user: null },
};

function authHeaders(a) {
  if (a.kind === 'github') return { Authorization: `Bearer ${a.token}`, Accept: 'application/vnd.github+json' };
  if (a.kind === 'gitlab') return { 'PRIVATE-TOKEN': a.token };
  return { Authorization: `Basic ${Buffer.from(`${a.username}:${a.token}`).toString('base64')}` };
}

async function call(a, p) {
  let res;
  try {
    res = await fetch(a.api + p, { headers: { ...authHeaders(a), 'User-Agent': 'GitKit' }, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new Error(`Cannot reach ${a.api}: ${e.message}`);
  }
  if (res.status === 401 || res.status === 403) throw new Error(`The server refused the login (${res.status}). Check the token and its permissions.`);
  if (!res.ok) throw new Error(`${a.api}${p} answered ${res.status}`);
  return res.json();
}

/** Check the token and return the account's display name. */
export async function verify(a) {
  if (a.kind === 'github') return (await call(a, '/user')).login;
  if (a.kind === 'gitlab') return (await call(a, '/user')).username;
  return (await call(a, '/user')).username;
}

export async function listRepos(a) {
  if (a.kind === 'github') {
    const list = await call(a, '/user/repos?per_page=100&sort=updated');
    return list.map((r) => ({ name: r.name, fullName: r.full_name, description: r.description || '', private: !!r.private, https: r.clone_url, ssh: r.ssh_url, web: r.html_url, updated: r.updated_at }));
  }
  if (a.kind === 'gitlab') {
    const list = await call(a, '/projects?membership=true&per_page=100&order_by=last_activity_at');
    return list.map((r) => ({ name: r.path, fullName: r.path_with_namespace, description: r.description || '', private: r.visibility !== 'public', https: r.http_url_to_repo, ssh: r.ssh_url_to_repo, web: r.web_url, updated: r.last_activity_at }));
  }
  const data = await call(a, '/repositories?role=member&pagelen=100&sort=-updated_on');
  return (data.values || []).map((r) => {
    const links = (r.links && r.links.clone) || [];
    return { name: r.slug || r.name, fullName: r.full_name, description: r.description || '', private: !!r.is_private, https: (links.find((l) => l.name === 'https') || {}).href, ssh: (links.find((l) => l.name === 'ssh') || {}).href, web: r.links && r.links.html && r.links.html.href, updated: r.updated_on };
  });
}

export function makeAccount({ kind, token, username, api, host }) {
  if (!DEFAULTS[kind]) throw new Error('Choose GitHub, GitLab or Bitbucket');
  if (!token) throw new Error('A token (or app password) is required');
  if (kind === 'bitbucket' && !username) throw new Error('Bitbucket needs your username together with an app password');
  const d = DEFAULTS[kind];
  return {
    id: crypto.randomBytes(6).toString('hex'),
    kind,
    api: (api || d.api).replace(/\/+$/, ''),
    host: (host || d.host).toLowerCase(),
    username: username || '',
    token,
    login: '',
  };
}

/** The user name git sends with the token for this kind of host. */
export function gitUser(a) {
  return DEFAULTS[a.kind].user || a.username;
}

/** Public view of an account: the token never leaves the server. */
export function publicAccount(a) {
  return { id: a.id, kind: a.kind, api: a.api, host: a.host, username: a.username, login: a.login, hasToken: !!a.token };
}

/** host[:port] of a git URL (https://, ssh://, or user@host:path). */
export function urlHost(url) {
  const m = /^[a-z]+:\/\/(?:[^@/]+@)?([^/]+)/i.exec(url || '') || /^[^@/]+@([^:/]+):/.exec(url || '');
  return m ? m[1].toLowerCase() : null;
}

/** Environment that lets git use the account's token through GIT_ASKPASS. */
export function askpassEnv(a) {
  try {
    fs.chmodSync(ASKPASS, 0o755);
  } catch { /* already executable */ }
  // An empty credential.helper turns off all helpers for this one command, so the token is not
  // copied into another store (for example the macOS Keychain) and removing the account really removes access.
  return {
    GIT_ASKPASS: ASKPASS, GITKIT_GIT_USER: gitUser(a), GITKIT_GIT_PASS: a.token,
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
  };
}
