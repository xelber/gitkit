// HTTP API for GitKit. Every git call goes through git() which never uses a shell.
import express from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  git, gitOut, GitError, getCommandLog,
  parseStatus, parseDiff, parseLog, LOG_FORMAT, parseNameStatus, parseBlame,
} from './git.js';
import { Store } from './store.js';
import * as accounts from './accounts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);

// ---------- progress events (Server-Sent Events) ----------
const sseClients = new Set();
function broadcast(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of sseClients) res.write(data);
}
function progressEnv(label) {
  return {
    onStderr: (chunk) => {
      const text = chunk.toString('utf8');
      const last = text.split(/[\r\n]/).map((s) => s.trim()).filter(Boolean).pop();
      if (last) broadcast({ type: 'progress', label, line: last });
    },
  };
}

// ---------- helpers ----------
function str(v, name, { required = true, max = 4096 } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`Missing "${name}"`);
    return '';
  }
  if (typeof v !== 'string') throw bad(`"${name}" must be a string`);
  if (v.length > max) throw bad(`"${name}" is too long`);
  return v;
}
function refName(v, name = 'ref') {
  const s = str(v, name, { max: 512 });
  if (s.startsWith('-')) throw bad(`Invalid ${name}: ${s}`);
  if (/[\0\n\r]/.test(s)) throw bad(`Invalid ${name}`);
  return s;
}
function paths(v) {
  if (!Array.isArray(v) || v.length === 0) throw bad('Missing "paths"');
  for (const p of v) if (typeof p !== 'string' || !p || p.includes('\0')) throw bad('Invalid path');
  return v;
}
function bool(v) {
  return v === true || v === 'true' || v === '1' || v === 1;
}
function safeJoin(root, rel) {
  const full = path.resolve(root, rel);
  const r = path.resolve(root);
  if (full !== r && !full.startsWith(r + path.sep)) throw bad('Path is outside the repository');
  return full;
}
/** Like safeJoin, but also refuses symbolic links and real paths outside the repository. */
function safeRealPath(root, rel, { write = false } = {}) {
  const full = safeJoin(root, rel);
  const realRoot = fs.realpathSync(root);
  let st = null;
  try {
    st = fs.lstatSync(full);
  } catch { /* does not exist yet */ }
  if (st && st.isSymbolicLink()) throw bad(`Refusing to ${write ? 'write' : 'read'} through a symbolic link: ${rel}`);
  let dir = path.dirname(full);
  while (!fs.existsSync(dir)) dir = path.dirname(dir);
  const realDir = fs.realpathSync(dir);
  if (realDir !== realRoot && !realDir.startsWith(realRoot + path.sep)) throw bad('Path is outside the repository');
  return full;
}

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

async function gitDir(cwd) {
  return (await gitOut(cwd, ['rev-parse', '--absolute-git-dir'], { quiet: true })).trim();
}

async function repoState(cwd) {
  const dir = await gitDir(cwd);
  const has = (f) => fs.existsSync(path.join(dir, f));
  let state = null;
  if (has('rebase-merge') || has('rebase-apply')) state = has('rebase-apply/applying') ? 'am' : 'rebase';
  else if (has('MERGE_HEAD')) state = 'merge';
  else if (has('CHERRY_PICK_HEAD')) state = 'cherry-pick';
  else if (has('REVERT_HEAD')) state = 'revert';
  else if (has('BISECT_LOG')) state = 'bisect';
  let mergeMsg = null;
  if (state === 'merge' || state === 'cherry-pick' || state === 'revert') {
    try {
      mergeMsg = fs.readFileSync(path.join(dir, 'MERGE_MSG'), 'utf8')
        .split('\n').filter((l) => !l.startsWith('#')).join('\n').trim();
    } catch { /* none */ }
  }
  return { state, mergeMsg, gitDir: dir };
}

async function hasHead(cwd) {
  const r = await git(cwd, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true, quiet: true });
  return r.code === 0;
}

async function currentBranch(cwd) {
  const r = await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true, quiet: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

async function getStatus(cwd) {
  const raw = await gitOut(cwd, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], {
    quiet: true,
    env: { GIT_OPTIONAL_LOCKS: '0' },
  });
  const st = parseStatus(raw);
  const s = await repoState(cwd);
  const stashCount = (await gitOut(cwd, ['stash', 'list', '--format=%H'], { quiet: true, allowFail: true })).split('\n').filter(Boolean).length;
  return { ...st, state: s.state, mergeMsg: s.mergeMsg, stashCount };
}

/** Run an operation that may stop on conflicts. Conflicts are a normal result, not an error. */
async function conflictAware(cwd, fn) {
  try {
    const r = await fn();
    return { ok: true, output: ((r && (r.stdout + r.stderr)) || '').trim() };
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    const st = await getStatus(cwd);
    if (st.files.some((f) => f.conflicted) || st.state) {
      return { ok: true, conflicts: st.files.some((f) => f.conflicted), state: st.state, output: e.message };
    }
    throw e;
  }
}

function parseArgs(cmd) {
  // Minimal shell-like tokenizer: supports '...' and "..." quotes and backslash escapes.
  const out = [];
  let cur = '';
  let quote = null;
  let any = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < cmd.length) cur += cmd[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      any = true;
    } else if (c === '\\' && i + 1 < cmd.length) {
      cur += cmd[++i];
      any = true;
    } else if (/\s/.test(c)) {
      if (cur || any) out.push(cur);
      cur = '';
      any = false;
    } else cur += c;
  }
  if (quote) throw bad('Unclosed quote in command');
  if (cur || any) out.push(cur);
  return out;
}

const IMAGE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
};

// ---------- app ----------
export function createApp({ store = new Store(), allowedHosts = [] } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '50mb' }));

  // Security: only accept requests addressed to this machine (blocks DNS rebinding),
  // and require a custom header on API calls (blocks cross-site request forgery).
  const hosts = new Set(['localhost', '127.0.0.1', '[::1]', ...allowedHosts]);
  app.use((req, res, next) => {
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    if (!hosts.has(host)) return res.status(403).send('Forbidden host');
    // Express matches routes without case, so compare a lower-case path.
    const lower = req.path.toLowerCase();
    const headerFree = lower === '/api/events' || (req.method === 'GET' && /^\/api\/r\/[^/]+\/file$/.test(lower));
    if (lower.startsWith('/api') && !headerFree && req.get('X-GitKit') !== '1') {
      return res.status(403).json({ error: 'Missing X-GitKit header' });
    }
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    next();
  });

  app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));

  const api = express.Router();
  app.use('/api', api);

  api.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    sseClients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
  });

  api.get('/info', async (req, res) => {
    const v = await gitOut(process.cwd(), ['--version'], { quiet: true });
    const name = (await git(process.cwd(), ['config', '--global', 'user.name'], { allowFail: true, quiet: true })).stdout.trim();
    const email = (await git(process.cwd(), ['config', '--global', 'user.email'], { allowFail: true, quiet: true })).stdout.trim();
    res.json({ gitVersion: v.trim(), home: os.homedir(), platform: process.platform, user: { name, email }, settings: store.getSettings() });
  });

  api.post('/settings', (req, res) => {
    const allowed = {};
    for (const k of ['theme', 'diffContext', 'ignoreWhitespace', 'dateFormat', 'pollSeconds', 'historyOrder', 'fileView']) {
      if (k in req.body) allowed[k] = req.body[k];
    }
    res.json(store.setSettings(allowed));
  });

  api.post('/global-config', async (req, res) => {
    const cwd = os.homedir();
    if (req.body.name != null) await git(cwd, ['config', '--global', 'user.name', str(req.body.name, 'name')]);
    if (req.body.email != null) await git(cwd, ['config', '--global', 'user.email', str(req.body.email, 'email')]);
    res.json({ ok: true });
  });

  // ----- hosting accounts (GitHub, GitLab, Bitbucket) -----
  api.get('/accounts', (req, res) => {
    res.json(store.listAccounts().map(accounts.publicAccount));
  });

  api.post('/accounts', async (req, res) => {
    let a;
    try {
      a = accounts.makeAccount({
        kind: String(req.body.kind || ''), token: String(req.body.token || '').trim(), username: String(req.body.username || '').trim(),
        api: req.body.api ? String(req.body.api) : undefined, host: req.body.host ? String(req.body.host) : undefined,
      });
      a.login = await accounts.verify(a);
    } catch (e) {
      throw bad(e.message);
    }
    if (store.accountForHost(a.host)) store.removeAccount(store.accountForHost(a.host).id); // one account per host
    res.json(accounts.publicAccount(store.addAccount(a)));
  });

  api.delete('/accounts/:aid', (req, res) => {
    store.removeAccount(req.params.aid);
    res.json({ ok: true });
  });

  api.get('/accounts/:aid/repos', async (req, res) => {
    const a = store.getAccount(req.params.aid);
    if (!a) throw new HttpError(404, 'Account not found');
    try {
      res.json(await accounts.listRepos(a));
    } catch (e) {
      throw bad(e.message);
    }
  });

  // ----- bookmarks -----
  api.get('/repos', async (req, res) => {
    const list = await Promise.all(
      store.listRepos().map(async (r) => {
        const exists = fs.existsSync(r.path);
        let branch = null;
        if (exists) branch = await currentBranch(r.path).catch(() => null);
        return { ...r, exists, branch };
      }),
    );
    res.json(list);
  });

  async function toplevel(p) {
    if (!fs.existsSync(p)) throw bad(`Folder does not exist: ${p}`);
    const r = await git(p, ['rev-parse', '--show-toplevel'], { allowFail: true, quiet: true });
    if (r.code !== 0) throw bad(`Not a Git repository: ${p}`);
    return path.resolve(r.stdout.trim());
  }

  api.post('/repos', async (req, res) => {
    const p = path.resolve(expandHome(str(req.body.path, 'path')));
    const top = await toplevel(p);
    res.json(store.addRepo(top, req.body.name || undefined));
  });

  api.post('/repos/init', async (req, res) => {
    const p = path.resolve(expandHome(str(req.body.path, 'path')));
    await fsp.mkdir(p, { recursive: true });
    const args = ['init'];
    if (req.body.bare) args.push('--bare');
    if (req.body.initialBranch) args.push('-b', refName(req.body.initialBranch, 'initialBranch'));
    await git(p, args);
    res.json(store.addRepo(p, req.body.name || undefined));
  });

  api.post('/repos/clone', async (req, res) => {
    const url = str(req.body.url, 'url');
    if (url.startsWith('-')) throw bad('Invalid URL');
    const dest = path.resolve(expandHome(str(req.body.path, 'path')));
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) throw bad(`Destination folder is not empty: ${dest}`);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const args = ['clone', '--progress'];
    if (req.body.branch) args.push('--branch', refName(req.body.branch, 'branch'));
    if (req.body.depth) args.push('--depth', String(parseInt(req.body.depth, 10) || 1));
    if (req.body.recurseSubmodules) args.push('--recurse-submodules');
    args.push('--', url, dest);
    await git(path.dirname(dest), args, await netEnv(null, 'Clone', url));
    // A repository that uses Git LFS gets its large files right after the clone (when git-lfs is installed).
    const attrs = await fsp.readFile(path.join(dest, '.gitattributes'), 'utf8').catch(() => '');
    if (/filter=lfs/.test(attrs) && (await git(dest, ['lfs', 'version'], { allowFail: true, quiet: true })).code === 0) {
      const cfg = await git(dest, ['config', '--get', 'filter.lfs.smudge'], { allowFail: true, quiet: true });
      if (cfg.code !== 0) await git(dest, ['lfs', 'install', '--local']);
      await git(dest, ['lfs', 'pull'], { ...(await netEnv(null, 'LFS pull', url)), allowFail: true });
    }
    res.json(store.addRepo(dest, req.body.name || undefined));
  });

  api.patch('/repos/:id', (req, res) => {
    const r = store.updateRepo(req.params.id, req.body || {});
    if (!r) throw new HttpError(404, 'Repository not found');
    if (typeof req.body.index === 'number') store.moveRepo(req.params.id, req.body.index);
    res.json(r);
  });

  api.delete('/repos/:id', (req, res) => {
    res.json({ ok: store.removeRepo(req.params.id) });
  });

  // ----- file system browsing (used by "Add repository" / "Clone" dialogs) -----
  api.get('/fs/list', async (req, res) => {
    const p = path.resolve(expandHome(req.query.path ? String(req.query.path) : os.homedir()));
    let entries;
    try {
      entries = await fsp.readdir(p, { withFileTypes: true });
    } catch (e) {
      throw bad(`Cannot read folder: ${p}`);
    }
    const showHidden = bool(req.query.hidden);
    const dirs = entries
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .filter((e) => showHidden || !e.name.startsWith('.'))
      .map((e) => ({ name: e.name, path: path.join(p, e.name), isRepo: fs.existsSync(path.join(p, e.name, '.git')) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ path: p, parent: path.dirname(p) !== p ? path.dirname(p) : null, isRepo: fs.existsSync(path.join(p, '.git')), entries: dirs });
  });

  api.post('/fs/scan', async (req, res) => {
    const root = path.resolve(expandHome(str(req.body.path, 'path')));
    const maxDepth = Math.min(parseInt(req.body.depth, 10) || 3, 6);
    const found = [];
    async function walk(dir, depth) {
      if (found.length > 500) return;
      if (fs.existsSync(path.join(dir, '.git'))) {
        found.push(dir);
        return;
      }
      if (depth >= maxDepth) return;
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'Library') continue;
        await walk(path.join(dir, e.name), depth + 1);
      }
    }
    await walk(root, 0);
    res.json({ repos: found.map((p) => ({ path: p, name: path.basename(p), bookmarked: !!store.findByPath(p) })) });
  });

  /** Options for a network git call: live progress, plus the account login when a saved account matches the host. */
  async function netEnv(cwd, label, remoteOrUrl) {
    const opts = progressEnv(label);
    let url = remoteOrUrl;
    if (cwd && (!url || !/[:/]/.test(url))) {
      let remote = url;
      if (!remote) {
        const up = await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { allowFail: true, quiet: true });
        remote = up.code === 0 ? up.stdout.trim().split('/')[0] : 'origin';
      }
      url = (await git(cwd, ['remote', 'get-url', remote], { allowFail: true, quiet: true })).stdout.trim();
    }
    const a = store.accountForHost(accounts.urlHost(url));
    if (a) opts.env = accounts.askpassEnv(a);
    return opts;
  }

  // ----- per-repository API -----
  const r = express.Router({ mergeParams: true });
  api.use('/r/:id', (req, res, next) => {
    const repo = store.getRepo(req.params.id);
    if (!repo) return next(new HttpError(404, 'Repository not found'));
    if (!fs.existsSync(repo.path)) return next(new HttpError(404, `Repository folder is missing: ${repo.path}`));
    req.repo = repo;
    req.cwd = repo.path;
    next();
  }, r);

  r.get('/status', async (req, res) => {
    res.json(await getStatus(req.cwd));
  });

  r.get('/commands', (req, res) => {
    res.json(getCommandLog(req.cwd));
  });

  r.get('/diff', async (req, res) => {
    const file = str(req.query.path, 'path');
    const ctx = Math.max(0, Math.min(parseInt(req.query.context ?? '3', 10) || 0, 1000));
    const ws = bool(req.query.ignoreWhitespace) ? ['-w'] : [];
    let raw;
    if (bool(req.query.untracked)) {
      safeJoin(req.cwd, file);
      raw = (await git(req.cwd, ['diff', '--no-color', '--no-index', `-U${ctx}`, ...ws, '--', '/dev/null', file], { allowFail: true, quiet: true })).stdout;
    } else {
      const args = ['diff', '--no-color', '--no-ext-diff', `-U${ctx}`, ...ws];
      if (bool(req.query.staged)) args.push('--cached', '-M');
      args.push('--', file);
      if (req.query.origPath) args.push(String(req.query.origPath));
      raw = await gitOut(req.cwd, args, { quiet: true });
    }
    res.json({ files: parseDiff(raw), raw });
  });

  r.get('/file', async (req, res) => {
    const file = str(req.query.path, 'path');
    const rev = req.query.rev ? String(req.query.rev) : 'WORKTREE';
    const ext = path.extname(file).slice(1).toLowerCase();
    let buf;
    if (rev === 'WORKTREE') {
      buf = await fsp.readFile(safeRealPath(req.cwd, file)).catch(() => null);
    } else {
      if (rev.startsWith('-')) throw bad('Invalid rev');
      const spec = rev === 'INDEX' ? `:${file}` : `${rev}:${file}`;
      buf = await new Promise((resolve) => {
        execFile('git', ['cat-file', '-p', spec], { cwd: req.cwd, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
      });
    }
    if (!buf) throw new HttpError(404, 'File not found at that revision');
    if (IMAGE_TYPES[ext]) {
      res.set('Content-Type', IMAGE_TYPES[ext]);
      if (ext === 'svg') res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
      return res.send(buf);
    }
    res.type('text/plain').send(buf);
  });

  r.post('/stage', async (req, res) => {
    await git(req.cwd, ['add', '-A', '--', ...paths(req.body.paths)]);
    res.json({ ok: true });
  });

  r.post('/stage-all', async (req, res) => {
    await git(req.cwd, ['add', '-A']);
    res.json({ ok: true });
  });

  r.post('/unstage', async (req, res) => {
    const p = paths(req.body.paths);
    if (await hasHead(req.cwd)) await git(req.cwd, ['reset', '-q', 'HEAD', '--', ...p]);
    else await git(req.cwd, ['rm', '--cached', '-r', '-q', '--', ...p]);
    res.json({ ok: true });
  });

  r.post('/unstage-all', async (req, res) => {
    if (await hasHead(req.cwd)) await git(req.cwd, ['reset', '-q', 'HEAD']);
    else await git(req.cwd, ['rm', '--cached', '-r', '-q', '.'], { allowFail: true });
    res.json({ ok: true });
  });

  // Discard changes. mode "worktree": drop unstaged changes only. mode "all": reset files to HEAD.
  r.post('/discard', async (req, res) => {
    const p = paths(req.body.paths);
    const st = await getStatus(req.cwd);
    const byPath = new Map(st.files.map((f) => [f.path, f]));
    const untracked = [];
    const tracked = [];
    const added = [];
    const renamed = [];
    for (const f of p) {
      const e = byPath.get(f);
      if (!e) continue;
      if (e.untracked) untracked.push(f);
      else if (req.body.mode === 'all' && e.origPath && (e.index === 'R' || e.index === 'C')) renamed.push(e);
      else if (req.body.mode === 'all' && e.index === 'A') added.push(f);
      else tracked.push(f);
    }
    if (untracked.length) await git(req.cwd, ['clean', '-f', '-q', '--', ...untracked]);
    if (added.length) await git(req.cwd, ['rm', '-f', '-q', '--', ...added]);
    for (const e of renamed) {
      // Undo a staged rename: drop the new path, bring the old path back from HEAD.
      await git(req.cwd, ['rm', '-f', '-q', '--cached', '--', e.path]);
      await fsp.rm(safeRealPath(req.cwd, e.path, { write: true }), { force: true });
      if (e.index === 'R') await git(req.cwd, ['restore', '--source=HEAD', '--staged', '--worktree', '--', e.origPath]);
    }
    if (tracked.length) {
      if (req.body.mode === 'all' && (await hasHead(req.cwd))) {
        await git(req.cwd, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked]);
      } else {
        await git(req.cwd, ['restore', '--worktree', '--', ...tracked]);
      }
    }
    res.json({ ok: true });
  });

  r.post('/remove', async (req, res) => {
    await git(req.cwd, ['rm', '-q', '-r', '--', ...paths(req.body.paths)]);
    res.json({ ok: true });
  });

  r.post('/clean', async (req, res) => {
    const args = ['clean', '-f'];
    if (req.body.directories) args.push('-d');
    if (req.body.ignored) args.push('-x');
    await git(req.cwd, args);
    res.json({ ok: true });
  });

  r.post('/ignore', async (req, res) => {
    const pattern = str(req.body.pattern, 'pattern', { max: 1024 }).replace(/[\r\n]/g, '');
    const dir = await gitDir(req.cwd);
    const target = req.body.target === 'exclude'
      ? safeRealPath(dir, path.join('info', 'exclude'), { write: true })
      : safeRealPath(req.cwd, '.gitignore', { write: true });
    await fsp.mkdir(path.dirname(target), { recursive: true });
    let cur = '';
    try {
      cur = await fsp.readFile(target, 'utf8');
    } catch { /* new file */ }
    if (!cur.split('\n').includes(pattern)) {
      await fsp.writeFile(target, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + pattern + '\n');
    }
    if (req.body.untrack) await git(req.cwd, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', pattern.replace(/^\//, '')], { allowFail: true });
    res.json({ ok: true });
  });

  r.get('/gitignore', async (req, res) => {
    let text = '';
    try {
      text = await fsp.readFile(safeRealPath(req.cwd, '.gitignore'), 'utf8');
    } catch { /* none */ }
    res.json({ text });
  });

  r.post('/gitignore', async (req, res) => {
    await fsp.writeFile(safeRealPath(req.cwd, '.gitignore', { write: true }), str(req.body.text, 'text', { required: false, max: 1024 * 1024 }));
    res.json({ ok: true });
  });

  // Apply a patch built by the UI (hunk / line staging, unstaging and discarding).
  r.post('/apply', async (req, res) => {
    const patch = str(req.body.patch, 'patch', { max: 50 * 1024 * 1024 });
    const args = ['apply', '--whitespace=nowarn', '--recount'];
    if (req.body.cached) args.push('--cached');
    if (req.body.reverse) args.push('-R');
    if (req.body.check) args.push('--check');
    if (req.body.threeWay) args.push('--3way');
    args.push('-');
    await git(req.cwd, args, { input: patch.endsWith('\n') ? patch : patch + '\n' });
    res.json({ ok: true });
  });

  r.get('/head-message', async (req, res) => {
    if (!(await hasHead(req.cwd))) return res.json({ message: '' });
    res.json({ message: (await gitOut(req.cwd, ['log', '-1', '--format=%B'], { quiet: true })).replace(/\n+$/, '') });
  });

  r.post('/commit', async (req, res) => {
    const message = str(req.body.message, 'message', { required: !req.body.amend, max: 1024 * 1024 });
    const args = ['commit', '--cleanup=whitespace'];
    if (req.body.amend) args.push('--amend');
    if (req.body.amend && !message) args.push('--no-edit');
    else args.push('-F', '-');
    if (req.body.signoff) args.push('--signoff');
    if (req.body.sign === true) args.push('-S');
    else if (req.body.sign === false) args.push('--no-gpg-sign');
    if (req.body.noVerify) args.push('--no-verify');
    if (req.body.allowEmpty) args.push('--allow-empty');
    if (req.body.all) args.push('-a');
    if (req.body.author) args.push(`--author=${str(req.body.author, 'author', { max: 512 })}`);
    const out = await git(req.cwd, args, { input: message || undefined });
    let pushOutput = '';
    if (req.body.push) {
      const br = await currentBranch(req.cwd);
      if (!br) throw bad('Committed, but cannot push: HEAD is detached');
      const up = await git(req.cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { allowFail: true, quiet: true });
      if (up.code === 0) {
        const [remote, ...rest] = up.stdout.trim().split('/');
        const p = await git(req.cwd, ['push', '--progress', remote, `HEAD:refs/heads/${rest.join('/')}`], await netEnv(req.cwd, 'Push', remote));
        pushOutput = p.stderr;
      } else {
        const remotes = (await gitOut(req.cwd, ['remote'], { quiet: true })).split('\n').filter(Boolean);
        if (!remotes.length) throw bad('Committed, but cannot push: no remote is configured');
        const remote = remotes.includes('origin') ? 'origin' : remotes[0];
        const p = await git(req.cwd, ['push', '--progress', '-u', remote, br], await netEnv(req.cwd, 'Push', remote));
        pushOutput = p.stderr;
      }
    }
    res.json({ ok: true, output: (out.stdout + out.stderr + pushOutput).trim() });
  });

  // ----- history -----
  r.get('/log', async (req, res) => {
    const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 300, 5000));
    const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);
    const order = req.query.order === 'topo' ? '--topo-order' : '--date-order';
    const args = ['log', '-z', order, `--format=${LOG_FORMAT}`, '--decorate=full', `--max-count=${limit}`, `--skip=${skip}`];
    if (!(await hasHead(req.cwd)) && !bool(req.query.all)) return res.json({ commits: [], hasMore: false });
    const q = req.query.q ? String(req.query.q) : '';
    const type = String(req.query.searchType || 'message');
    const files = [];
    if (q) {
      if (type === 'message') args.push('-i', '--fixed-strings', `--grep=${q}`);
      else if (type === 'author') args.push('-i', '--fixed-strings', `--author=${q}`);
      else if (type === 'content') args.push(`-S${q}`);
      else if (type === 'path') files.push(q);
      else if (type === 'sha') {
        const r2 = await git(req.cwd, ['rev-parse', '--verify', '-q', `${q}^{commit}`], { allowFail: true, quiet: true });
        if (r2.code !== 0) return res.json({ commits: [], hasMore: false });
        args.push('--no-walk', r2.stdout.trim());
      }
    }
    if (type !== 'sha' || !q) {
      if (req.query.branch) args.push(refName(String(req.query.branch), 'branch'));
      else if (bool(req.query.all)) args.push('--branches', '--remotes', '--tags', ...((await hasHead(req.cwd)) ? ['HEAD'] : []));
      else args.push('HEAD');
    }
    if (req.query.path) files.push(String(req.query.path));
    if (files.length) args.push('--', ...files);
    const raw = await gitOut(req.cwd, args, { quiet: true });
    const commits = parseLog(raw);
    res.json({ commits, hasMore: commits.length === limit });
  });

  r.get('/file-log', async (req, res) => {
    const file = str(req.query.path, 'path');
    const raw = await gitOut(req.cwd, ['log', '-z', '--follow', `--format=${LOG_FORMAT}`, '--decorate=full', '--max-count=500', '--', file], { quiet: true });
    res.json({ commits: parseLog(raw) });
  });

  r.get('/blame', async (req, res) => {
    const file = str(req.query.path, 'path');
    const args = ['blame', '--porcelain'];
    if (req.query.rev) args.push(refName(String(req.query.rev), 'rev'));
    args.push('--', file);
    res.json(parseBlame(await gitOut(req.cwd, args, { quiet: true })));
  });

  r.get('/commit/:sha', async (req, res) => {
    const sha = refName(req.params.sha, 'sha');
    const fmt = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%B'].join('%x00');
    const raw = await gitOut(req.cwd, ['show', '-s', `--format=${fmt}`, sha, '--'], { quiet: true });
    const [full, parents, an, ae, at, cn, ce, ct, body] = raw.split('\0');
    const parentList = parents ? parents.split(' ') : [];
    const base = parentList[0] || EMPTY_TREE;
    const ns = await gitOut(req.cwd, ['diff', '--name-status', '-M', '-z', base, full], { quiet: true });
    const numstat = await gitOut(req.cwd, ['diff', '--numstat', '-M', '-z', base, full], { quiet: true });
    const files = parseNameStatus(ns);
    // numstat -z: "added\tdeleted\tpath\0" or for renames "added\tdeleted\t\0old\0new\0"
    const stats = {};
    const parts = numstat.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const m = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(parts[i]);
      if (!m) continue;
      let p = m[3];
      if (!p) {
        p = parts[i + 2];
        i += 2;
      }
      stats[p] = { added: m[1] === '-' ? null : +m[1], deleted: m[2] === '-' ? null : +m[2] };
    }
    for (const f of files) Object.assign(f, stats[f.path] || {});
    // Stash commits keep untracked files in a third parent.
    let untracked = [];
    if (bool(req.query.stash) && parentList[2]) {
      untracked = parseNameStatus(await gitOut(req.cwd, ['diff', '--name-status', '-z', EMPTY_TREE, parentList[2]], { quiet: true }))
        .map((f) => ({ ...f, status: '?', untrackedFrom: parentList[2] }));
    }
    const branches = (await gitOut(req.cwd, ['branch', '-a', '--contains', full, '--format=%(refname:short)'], { quiet: true, allowFail: true }))
      .split('\n').filter(Boolean).slice(0, 50);
    // Signature: %G? is G good, B bad, U good but unknown trust, X/Y expired, R revoked, E cannot check, N none.
    const sig = (await git(req.cwd, ['show', '-s', '--format=%G?%x00%GS%x00%GK', full, '--'], { quiet: true, allowFail: true })).stdout.split('\0');
    res.json({
      signature: { status: (sig[0] || 'N').trim() || 'N', signer: sig[1] || '', key: (sig[2] || '').trim() },
      sha: full, parents: parentList, author: an, authorEmail: ae, authorTime: +at,
      committer: cn, committerEmail: ce, commitTime: +ct, message: (body || '').replace(/\n+$/, ''),
      files: [...files, ...untracked], branches,
    });
  });

  r.get('/commit-diff', async (req, res) => {
    const sha = refName(String(req.query.sha), 'sha');
    const file = str(req.query.path, 'path');
    const ctx = Math.max(0, Math.min(parseInt(req.query.context ?? '3', 10) || 0, 1000));
    const ws = bool(req.query.ignoreWhitespace) ? ['-w'] : [];
    let base;
    let target = sha;
    if (req.query.untrackedFrom) {
      base = EMPTY_TREE;
      target = refName(String(req.query.untrackedFrom), 'untrackedFrom');
    } else if (req.query.base) {
      base = refName(String(req.query.base), 'base');
    } else {
      const p = (await gitOut(req.cwd, ['rev-list', '--parents', '-n', '1', sha, '--'], { quiet: true })).trim().split(' ');
      base = p[1] || EMPTY_TREE;
    }
    const args = ['diff', '--no-color', '--no-ext-diff', '-M', `-U${ctx}`, ...ws, base, target, '--', file];
    if (req.query.origPath) args.push(String(req.query.origPath));
    const raw = await gitOut(req.cwd, args, { quiet: true });
    res.json({ files: parseDiff(raw), raw, base, target });
  });

  // Compare two revisions (file list).
  r.get('/compare', async (req, res) => {
    const a = refName(String(req.query.a), 'a');
    const b = refName(String(req.query.b), 'b');
    const ns = await gitOut(req.cwd, ['diff', '--name-status', '-M', '-z', a, b], { quiet: true });
    res.json({ files: parseNameStatus(ns) });
  });

  r.post('/patch/create', async (req, res) => {
    const shas = req.body.shas;
    if (!Array.isArray(shas) || !shas.length) throw bad('Missing "shas"');
    const parts = [];
    for (const s of shas) parts.push(await gitOut(req.cwd, ['format-patch', '-1', '--stdout', refName(s, 'sha')]));
    res.json({ patch: parts.join('') });
  });

  r.post('/patch/apply', async (req, res) => {
    const patch = str(req.body.patch, 'patch', { max: 50 * 1024 * 1024 });
    const input = patch.endsWith('\n') ? patch : patch + '\n';
    if (req.body.commit) {
      res.json(await conflictAware(req.cwd, () => git(req.cwd, ['am', '--3way'], { input })));
    } else {
      const args = ['apply', '--whitespace=nowarn'];
      if (req.body.cached) args.push('--index');
      args.push('-');
      await git(req.cwd, args, { input });
      res.json({ ok: true });
    }
  });

  // ----- refs -----
  r.get('/refs', async (req, res) => {
    const fmt = ['%(refname)', '%(objectname)', '%(upstream:short)', '%(upstream:track,nobracket)', '%(HEAD)', '%(contents:subject)', '%(creatordate:unix)', '%(objecttype)', '%(*objectname)', '%(symref)'].join('%00');
    const raw = await gitOut(req.cwd, ['for-each-ref', `--format=${fmt}`, 'refs/heads', 'refs/remotes', 'refs/tags'], { quiet: true });
    const branches = [];
    const remoteBranches = [];
    const tags = [];
    for (const line of raw.split('\n')) {
      if (!line) continue;
      const [ref, sha, upstream, track, head, subject, date, type, peeled, symref] = line.split('\0');
      if (ref.startsWith('refs/heads/')) {
        let ahead = 0;
        let behind = 0;
        let gone = false;
        if (track) {
          const a = /ahead (\d+)/.exec(track);
          const b = /behind (\d+)/.exec(track);
          if (a) ahead = +a[1];
          if (b) behind = +b[1];
          gone = track.includes('gone');
        }
        branches.push({ name: ref.slice(11), sha, upstream: upstream || null, ahead, behind, gone, current: head === '*', subject, date: +date });
      } else if (ref.startsWith('refs/remotes/')) {
        if (symref) continue; // origin/HEAD
        const name = ref.slice(13);
        const slash = name.indexOf('/');
        remoteBranches.push({ name, remote: name.slice(0, slash), branch: name.slice(slash + 1), sha, subject, date: +date });
      } else if (ref.startsWith('refs/tags/')) {
        tags.push({ name: ref.slice(10), sha: peeled || sha, annotated: type === 'tag', subject, date: +date });
      }
    }
    const remotesRaw = await gitOut(req.cwd, ['remote', '-v'], { quiet: true });
    const remotes = {};
    for (const line of remotesRaw.split('\n')) {
      const m = /^(\S+)\t(\S+) \((fetch|push)\)$/.exec(line);
      if (!m) continue;
      remotes[m[1]] ||= { name: m[1], fetchUrl: '', pushUrl: '' };
      remotes[m[1]][m[3] === 'fetch' ? 'fetchUrl' : 'pushUrl'] = m[2];
    }
    const stashRaw = await gitOut(req.cwd, ['stash', 'list', '-z', '--format=%gd%x00%H%x00%ct%x00%gs'], { quiet: true, allowFail: true });
    const st = stashRaw.split('\0');
    const stashes = [];
    for (let i = 0; i + 4 <= st.length; i += 5) stashes.push(st.slice(i, i + 4));
    stashes.splice(0, stashes.length, ...stashes.filter((x) => x[0]).map((x) => {
      const [ref, sha, date, msg] = x;
      return { ref: ref.replace(/^\n+/, ''), sha, date: +date, message: msg };
    }));
    let submodules = [];
    if (fs.existsSync(path.join(req.cwd, '.gitmodules'))) {
      const sm = await gitOut(req.cwd, ['submodule', 'status'], { quiet: true, allowFail: true });
      submodules = sm.split('\n').filter(Boolean).map((l) => {
        const m = /^([ +\-U])([0-9a-f]+) (\S+)(?: \((.*)\))?/.exec(l);
        return m ? { state: { ' ': 'ok', '+': 'modified', '-': 'uninitialized', U: 'conflict' }[m[1]], sha: m[2], path: m[3], describe: m[4] || '' } : null;
      }).filter(Boolean);
    }
    const head = await currentBranch(req.cwd);
    const headSha = (await git(req.cwd, ['rev-parse', '-q', '--verify', 'HEAD'], { allowFail: true, quiet: true })).stdout.trim() || null;
    res.json({ branches, remoteBranches, tags, remotes: Object.values(remotes), stashes, submodules, head, headSha });
  });

  // ----- branches -----
  r.post('/checkout', async (req, res) => {
    const ref = refName(req.body.ref);
    const args = ['checkout'];
    if (req.body.force) args.push('-f');
    if (req.body.detach) args.push('--detach');
    args.push(ref, '--');
    await git(req.cwd, args);
    res.json({ ok: true });
  });

  r.post('/checkout-remote', async (req, res) => {
    const remote = refName(req.body.remoteBranch, 'remoteBranch');
    const local = refName(req.body.localName || remote.slice(remote.indexOf('/') + 1), 'localName');
    const args = ['checkout', '-b', local];
    if (req.body.track !== false) args.push('--track');
    args.push(remote, '--');
    await git(req.cwd, args);
    res.json({ ok: true });
  });

  r.post('/checkout-file', async (req, res) => {
    const file = str(req.body.path, 'path');
    const rev = refName(req.body.rev, 'rev');
    await git(req.cwd, ['checkout', rev, '--', file]);
    res.json({ ok: true });
  });

  r.post('/branch/create', async (req, res) => {
    const name = refName(req.body.name, 'name');
    const v = await git(req.cwd, ['check-ref-format', '--branch', name], { allowFail: true, quiet: true });
    if (v.code !== 0) throw bad(`Invalid branch name: ${name}`);
    const start = req.body.startPoint ? refName(req.body.startPoint, 'startPoint') : null;
    if (req.body.checkout !== false) await git(req.cwd, ['checkout', '-b', name, ...(start ? [start] : []), '--']);
    else await git(req.cwd, ['branch', name, ...(start ? [start] : [])]);
    res.json({ ok: true });
  });

  r.post('/branch/delete', async (req, res) => {
    const names = Array.isArray(req.body.names) ? req.body.names : [req.body.name];
    for (const n of names) {
      const name = refName(n, 'name');
      if (req.body.remote) {
        const slash = name.indexOf('/');
        await git(req.cwd, ['push', '--progress', name.slice(0, slash), '--delete', name.slice(slash + 1)], await netEnv(req.cwd, 'Delete remote branch', name.slice(0, slash)));
      } else {
        await git(req.cwd, ['branch', req.body.force ? '-D' : '-d', name]);
      }
    }
    res.json({ ok: true });
  });

  r.post('/branch/rename', async (req, res) => {
    const from = refName(req.body.from, 'from');
    const to = refName(req.body.to, 'to');
    await git(req.cwd, ['branch', '-m', from, to]);
    res.json({ ok: true });
  });

  r.post('/branch/upstream', async (req, res) => {
    const branch = refName(req.body.branch, 'branch');
    if (req.body.upstream) await git(req.cwd, ['branch', `--set-upstream-to=${refName(req.body.upstream, 'upstream')}`, branch]);
    else await git(req.cwd, ['branch', '--unset-upstream', branch]);
    res.json({ ok: true });
  });

  r.post('/merge', async (req, res) => {
    const ref = refName(req.body.ref);
    const args = ['merge'];
    if (req.body.noFF) args.push('--no-ff');
    if (req.body.ffOnly) args.push('--ff-only');
    if (req.body.squash) args.push('--squash');
    if (req.body.noCommit) args.push('--no-commit');
    if (req.body.log) args.push('--log');
    if (req.body.message) args.push('-m', str(req.body.message, 'message', { max: 100000 }));
    args.push('--no-edit', ref);
    res.json(await conflictAware(req.cwd, () => git(req.cwd, args)));
  });

  r.post('/rebase', async (req, res) => {
    const onto = refName(req.body.onto, 'onto');
    const args = ['rebase'];
    if (req.body.autostash) args.push('--autostash');
    args.push(onto);
    res.json(await conflictAware(req.cwd, () => git(req.cwd, args)));
  });

  // Interactive rebase driven by a todo list from the UI (no editor needed).
  r.post('/rebase-interactive', async (req, res) => {
    const todo = req.body.todo;
    if (!Array.isArray(todo) || !todo.length) throw bad('Missing "todo"');
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'gitkit-'));
    const lines = [];
    let n = 0;
    for (const t of todo) {
      const action = String(t.action);
      if (!['pick', 'reword', 'squash', 'fixup', 'drop'].includes(action)) throw bad(`Invalid action: ${action}`);
      const sha = refName(t.sha, 'sha');
      if (!/^[0-9a-f]{4,64}$/.test(sha)) throw bad('Invalid sha');
      if (action === 'reword') {
        const msgFile = path.join(tmp, `msg-${n++}.txt`);
        await fsp.writeFile(msgFile, str(t.message, 'message', { max: 100000 }));
        lines.push(`pick ${sha}`);
        lines.push(`exec git commit --amend --allow-empty --cleanup=whitespace -F '${msgFile.replace(/'/g, "'\\''")}'`);
      } else lines.push(`${action} ${sha}`);
    }
    const todoFile = path.join(tmp, 'todo.txt');
    await fsp.writeFile(todoFile, lines.join('\n') + '\n');
    const args = ['rebase', '-i'];
    if (req.body.autostash) args.push('--autostash');
    if (req.body.base) args.push(refName(req.body.base, 'base'));
    else args.push('--root');
    try {
      const out = await conflictAware(req.cwd, () =>
        git(req.cwd, args, { env: { GIT_SEQUENCE_EDITOR: `cp '${todoFile.replace(/'/g, "'\\''")}'`, GIT_EDITOR: 'true' } }));
      res.json(out);
    } finally {
      // Keep message files until rebase finishes; they are tiny. Remove only if no rebase is running.
      const st = await repoState(req.cwd);
      if (!st.state) await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  // continue / abort / skip whatever operation is in progress.
  r.post('/operation', async (req, res) => {
    const action = String(req.body.action);
    if (!['continue', 'abort', 'skip', 'quit'].includes(action)) throw bad('Invalid action');
    const { state } = await repoState(req.cwd);
    if (!state) throw bad('No merge, rebase, cherry-pick or revert is in progress');
    let args;
    if (state === 'merge') {
      if (action === 'abort') args = ['merge', '--abort'];
      else if (action === 'continue') {
        const msg = req.body.message ? str(req.body.message, 'message', { max: 100000 }) : null;
        return res.json(await conflictAware(req.cwd, () =>
          msg ? git(req.cwd, ['commit', '--cleanup=whitespace', '-F', '-'], { input: msg }) : git(req.cwd, ['commit', '--no-edit'])));
      } else throw bad(`Cannot ${action} a merge`);
    } else if (state === 'rebase') args = ['rebase', `--${action}`];
    else if (state === 'am') args = ['am', `--${action}`];
    else if (state === 'cherry-pick') args = ['cherry-pick', `--${action}`];
    else if (state === 'revert') args = ['revert', `--${action}`];
    else if (state === 'bisect') args = ['bisect', 'reset'];
    res.json(await conflictAware(req.cwd, () => git(req.cwd, args, { env: { GIT_EDITOR: 'true' } })));
  });

  r.post('/cherry-pick', async (req, res) => {
    const shas = (Array.isArray(req.body.shas) ? req.body.shas : [req.body.sha]).map((s) => refName(s, 'sha'));
    const args = ['cherry-pick'];
    if (req.body.noCommit) args.push('--no-commit');
    if (req.body.mainline) args.push('-m', String(parseInt(req.body.mainline, 10) || 1));
    args.push(...shas);
    res.json(await conflictAware(req.cwd, () => git(req.cwd, args)));
  });

  r.post('/revert', async (req, res) => {
    const sha = refName(req.body.sha, 'sha');
    const args = ['revert', '--no-edit'];
    if (req.body.noCommit) args.push('--no-commit');
    const parents = (await gitOut(req.cwd, ['rev-list', '--parents', '-n', '1', sha, '--'], { quiet: true })).trim().split(' ');
    if (parents.length > 2) args.push('-m', String(parseInt(req.body.mainline, 10) || 1));
    args.push(sha);
    res.json(await conflictAware(req.cwd, () => git(req.cwd, args)));
  });

  r.post('/reset', async (req, res) => {
    const ref = refName(req.body.ref);
    const mode = String(req.body.mode || 'mixed');
    if (!['soft', 'mixed', 'hard', 'keep', 'merge'].includes(mode)) throw bad('Invalid mode');
    await git(req.cwd, ['reset', `--${mode}`, ref, '--']);
    res.json({ ok: true });
  });

  // ----- conflicts -----
  r.post('/resolve', async (req, res) => {
    const p = paths(req.body.paths);
    const side = String(req.body.side);
    if (side === 'mark') {
      await git(req.cwd, ['add', '--', ...p]);
      return res.json({ ok: true });
    }
    if (!['ours', 'theirs'].includes(side)) throw bad('Invalid side');
    // "Mine" is the user's own work. During a rebase git calls that side "theirs".
    const { state } = await repoState(req.cwd);
    const gitSide = state === 'rebase' ? (side === 'ours' ? 'theirs' : 'ours') : side;
    for (const f of p) {
      const r2 = await git(req.cwd, ['checkout', `--${gitSide}`, '--', f], { allowFail: true });
      if (r2.code !== 0) {
        // The chosen side deleted the file.
        await git(req.cwd, ['rm', '-q', '--', f]);
      } else {
        await git(req.cwd, ['add', '--', f]);
      }
    }
    res.json({ ok: true });
  });

  r.get('/conflict', async (req, res) => {
    const file = str(req.query.path, 'path');
    const show = async (stage) => {
      const x = await git(req.cwd, ['show', `:${stage}:${file}`], { allowFail: true, quiet: true });
      return x.code === 0 ? x.stdout : null;
    };
    const [base, ours, theirs] = await Promise.all([show(1), show(2), show(3)]);
    const working = await fsp.readFile(safeRealPath(req.cwd, file), 'utf8').catch(() => null);
    const { state } = await repoState(req.cwd);
    // During a rebase git's "ours" is the branch being rebased onto. Show the user's own work as "Mine".
    if (state === 'rebase') return res.json({ base, ours: theirs, theirs: ours, working, swapped: true });
    res.json({ base, ours, theirs, working });
  });

  r.post('/write-file', async (req, res) => {
    const file = safeRealPath(req.cwd, str(req.body.path, 'path'), { write: true });
    await fsp.writeFile(file, str(req.body.content, 'content', { required: false, max: 50 * 1024 * 1024 }));
    if (req.body.stage) await git(req.cwd, ['add', '--', str(req.body.path, 'path')]);
    res.json({ ok: true });
  });

  // ----- tags -----
  r.post('/tag/create', async (req, res) => {
    const name = refName(req.body.name, 'name');
    const v = await git(req.cwd, ['check-ref-format', `refs/tags/${name}`], { allowFail: true, quiet: true });
    if (v.code !== 0) throw bad(`Invalid tag name: ${name}`);
    const args = ['tag'];
    if (req.body.force) args.push('-f');
    if (req.body.message) args.push('-a', '-m', str(req.body.message, 'message', { max: 100000 }));
    args.push(name);
    if (req.body.ref) args.push(refName(req.body.ref));
    await git(req.cwd, args);
    if (req.body.push) {
      const rm = refName(req.body.remote || 'origin', 'remote');
      await git(req.cwd, ['push', '--progress', rm, `refs/tags/${name}`], await netEnv(req.cwd, 'Push tag', rm));
    }
    res.json({ ok: true });
  });

  r.post('/tag/push', async (req, res) => {
    const name = refName(req.body.name, 'name');
    const rm = refName(req.body.remote || 'origin', 'remote');
    await git(req.cwd, ['push', '--progress', rm, `refs/tags/${name}`], await netEnv(req.cwd, 'Push tag', rm));
    res.json({ ok: true });
  });

  r.post('/tag/delete', async (req, res) => {
    const name = refName(req.body.name, 'name');
    if (req.body.remote) {
      const rm = refName(req.body.remote, 'remote');
      await git(req.cwd, ['push', '--progress', rm, `:refs/tags/${name}`], await netEnv(req.cwd, 'Delete remote tag', rm));
    }
    if (req.body.local !== false) await git(req.cwd, ['tag', '-d', name]);
    res.json({ ok: true });
  });

  // ----- remotes & sync -----
  r.post('/remote/add', async (req, res) => {
    const name = refName(req.body.name, 'name');
    const url = str(req.body.url, 'url');
    if (url.startsWith('-')) throw bad('Invalid URL');
    await git(req.cwd, ['remote', 'add', name, url]);
    if (req.body.fetch) await git(req.cwd, ['fetch', '--progress', name], await netEnv(req.cwd, 'Fetch', name));
    res.json({ ok: true });
  });

  r.post('/remote/edit', async (req, res) => {
    const name = refName(req.body.name, 'name');
    if (req.body.newName && req.body.newName !== name) await git(req.cwd, ['remote', 'rename', name, refName(req.body.newName, 'newName')]);
    const cur = req.body.newName || name;
    if (req.body.url) {
      const url = str(req.body.url, 'url');
      if (url.startsWith('-')) throw bad('Invalid URL');
      await git(req.cwd, ['remote', 'set-url', cur, url]);
    }
    res.json({ ok: true });
  });

  r.post('/remote/remove', async (req, res) => {
    await git(req.cwd, ['remote', 'remove', refName(req.body.name, 'name')]);
    res.json({ ok: true });
  });

  r.post('/fetch', async (req, res) => {
    const args = ['fetch', '--progress'];
    if (req.body.prune) args.push('--prune');
    if (req.body.tags) args.push('--tags');
    if (req.body.remote) args.push(refName(req.body.remote, 'remote'));
    else args.push('--all');
    const out = await git(req.cwd, args, await netEnv(req.cwd, 'Fetch', req.body.remote || 'origin'));
    res.json({ ok: true, output: out.stderr.trim() });
  });

  r.post('/pull', async (req, res) => {
    const args = ['pull', '--progress'];
    args.push(req.body.rebase ? '--rebase' : '--no-rebase');
    if (req.body.autostash) args.push('--autostash');
    if (req.body.noCommit) args.push('--no-commit');
    if (req.body.ffOnly) args.push('--ff-only');
    if (req.body.remote) {
      args.push(refName(req.body.remote, 'remote'));
      if (req.body.branch) args.push(refName(req.body.branch, 'branch'));
    }
    const pullOpts = await netEnv(req.cwd, 'Pull', req.body.remote || undefined);
    res.json(await conflictAware(req.cwd, () => git(req.cwd, args, pullOpts)));
  });

  r.post('/push', async (req, res) => {
    const remote = refName(req.body.remote || 'origin', 'remote');
    const args = ['push', '--progress'];
    if (req.body.force) args.push('--force-with-lease');
    if (req.body.setUpstream) args.push('-u');
    if (req.body.tags) args.push('--tags');
    args.push(remote);
    const specs = Array.isArray(req.body.branches) ? req.body.branches : [];
    for (const b of specs) {
      const local = refName(b.local, 'local');
      const remoteName = refName(b.remote || b.local, 'remote branch');
      args.push(`refs/heads/${local}:refs/heads/${remoteName}`);
    }
    if (!specs.length && !req.body.tags) {
      const br = await currentBranch(req.cwd);
      if (!br) throw bad('HEAD is detached. Select a branch to push.');
      args.push(`refs/heads/${br}`);
    }
    const out = await git(req.cwd, args, await netEnv(req.cwd, 'Push', remote));
    res.json({ ok: true, output: out.stderr.trim() });
  });

  // ----- stash -----
  r.post('/stash/save', async (req, res) => {
    const args = ['stash', 'push'];
    if (req.body.message) args.push('-m', str(req.body.message, 'message', { max: 10000 }));
    if (req.body.keepIndex) args.push('--keep-index');
    if (req.body.includeUntracked) args.push('--include-untracked');
    if (req.body.staged) args.push('--staged');
    if (Array.isArray(req.body.paths) && req.body.paths.length) args.push('--', ...paths(req.body.paths));
    const out = await git(req.cwd, args);
    if (/No local changes to save/.test(out.stdout)) throw bad('No local changes to save');
    res.json({ ok: true });
  });

  function stashRef(v) {
    const s = refName(v, 'ref');
    if (!/^stash@\{\d+\}$/.test(s)) throw bad('Invalid stash reference');
    return s;
  }

  r.post('/stash/apply', async (req, res) => {
    const ref = stashRef(req.body.ref);
    const args = ['stash', req.body.pop ? 'pop' : 'apply'];
    if (req.body.index) args.push('--index');
    args.push(ref);
    res.json(await conflictAware(req.cwd, () => git(req.cwd, args)));
  });

  r.post('/stash/drop', async (req, res) => {
    await git(req.cwd, ['stash', 'drop', stashRef(req.body.ref)]);
    res.json({ ok: true });
  });

  r.post('/stash/branch', async (req, res) => {
    await git(req.cwd, ['stash', 'branch', refName(req.body.name, 'name'), stashRef(req.body.ref)]);
    res.json({ ok: true });
  });

  // ----- submodules -----
  r.post('/submodule/update', async (req, res) => {
    const args = ['submodule', 'update', '--init'];
    if (req.body.recursive !== false) args.push('--recursive');
    if (req.body.remote) args.push('--remote');
    await git(req.cwd, args, progressEnv('Submodules'));
    res.json({ ok: true });
  });

  r.post('/submodule/add', async (req, res) => {
    const url = str(req.body.url, 'url');
    if (url.startsWith('-')) throw bad('Invalid URL');
    const p = str(req.body.path, 'path');
    safeJoin(req.cwd, p);
    await git(req.cwd, ['submodule', 'add', '--', url, p], progressEnv('Add submodule'));
    res.json({ ok: true });
  });

  // ----- repository settings -----
  r.get('/config', async (req, res) => {
    const get = async (key, scope) => (await git(req.cwd, ['config', scope, '--get', key], { allowFail: true, quiet: true })).stdout.trim();
    res.json({
      local: { name: await get('user.name', '--local'), email: await get('user.email', '--local') },
      global: { name: await get('user.name', '--global'), email: await get('user.email', '--global') },
      gitflow: {
        master: await get('gitflow.branch.master', '--local'),
        develop: await get('gitflow.branch.develop', '--local'),
        feature: await get('gitflow.prefix.feature', '--local'),
        release: await get('gitflow.prefix.release', '--local'),
        hotfix: await get('gitflow.prefix.hotfix', '--local'),
        versiontag: await get('gitflow.prefix.versiontag', '--local'),
      },
      signing: {
        gpgsign: (await git(req.cwd, ['config', '--type=bool', '--get', 'commit.gpgsign'], { allowFail: true, quiet: true })).stdout.trim() === 'true',
        key: (await git(req.cwd, ['config', '--get', 'user.signingkey'], { allowFail: true, quiet: true })).stdout.trim(),
        format: (await git(req.cwd, ['config', '--get', 'gpg.format'], { allowFail: true, quiet: true })).stdout.trim() || 'openpgp',
      },
      path: req.cwd,
    });
  });

  r.post('/config', async (req, res) => {
    if (req.body.signing) {
      const sg = req.body.signing;
      if (sg.gpgsign != null) await git(req.cwd, ['config', '--local', 'commit.gpgsign', sg.gpgsign ? 'true' : 'false']);
      if (sg.key != null) {
        if (sg.key) await git(req.cwd, ['config', '--local', 'user.signingkey', String(sg.key)]);
        else await git(req.cwd, ['config', '--local', '--unset', 'user.signingkey'], { allowFail: true });
      }
      if (sg.format) {
        if (!['openpgp', 'ssh', 'x509'].includes(sg.format)) throw bad('Invalid signing format');
        await git(req.cwd, ['config', '--local', 'gpg.format', sg.format]);
      }
    }
    for (const [field, key] of [['name', 'user.name'], ['email', 'user.email']]) {
      if (req.body[field] == null) continue;
      const v = String(req.body[field]);
      if (v) await git(req.cwd, ['config', '--local', key, v]);
      else await git(req.cwd, ['config', '--local', '--unset', key], { allowFail: true });
    }
    res.json({ ok: true });
  });

  // ----- git-flow (built in; compatible with git-flow AVH config keys) -----
  async function flowConfig(cwd) {
    const get = async (key, def) => (await git(cwd, ['config', '--local', '--get', key], { allowFail: true, quiet: true })).stdout.trim() || def;
    const initialized = !!(await git(cwd, ['config', '--local', '--get', 'gitflow.branch.develop'], { allowFail: true, quiet: true })).stdout.trim();
    return {
      initialized,
      master: await get('gitflow.branch.master', 'main'),
      develop: await get('gitflow.branch.develop', 'develop'),
      feature: await get('gitflow.prefix.feature', 'feature/'),
      release: await get('gitflow.prefix.release', 'release/'),
      hotfix: await get('gitflow.prefix.hotfix', 'hotfix/'),
      versiontag: await get('gitflow.prefix.versiontag', ''),
    };
  }

  r.get('/gitflow', async (req, res) => {
    res.json(await flowConfig(req.cwd));
  });

  r.post('/gitflow/init', async (req, res) => {
    const c = {
      master: refName(req.body.master || 'main', 'master'),
      develop: refName(req.body.develop || 'develop', 'develop'),
      feature: String(req.body.feature ?? 'feature/'),
      release: String(req.body.release ?? 'release/'),
      hotfix: String(req.body.hotfix ?? 'hotfix/'),
      versiontag: String(req.body.versiontag ?? ''),
    };
    if (!(await hasHead(req.cwd))) throw bad('Create a first commit before you initialize git-flow');
    const exists = async (b) => (await git(req.cwd, ['rev-parse', '--verify', '-q', `refs/heads/${b}`], { allowFail: true, quiet: true })).code === 0;
    if (!(await exists(c.master))) throw bad(`Production branch "${c.master}" does not exist`);
    if (!(await exists(c.develop))) await git(req.cwd, ['branch', c.develop, c.master]);
    const set = (k, v) => git(req.cwd, ['config', '--local', k, v]);
    await set('gitflow.branch.master', c.master);
    await set('gitflow.branch.develop', c.develop);
    await set('gitflow.prefix.feature', c.feature);
    await set('gitflow.prefix.release', c.release);
    await set('gitflow.prefix.hotfix', c.hotfix);
    await set('gitflow.prefix.versiontag', c.versiontag);
    await set('gitflow.prefix.support', 'support/');
    await git(req.cwd, ['checkout', c.develop]);
    res.json({ ok: true });
  });

  r.post('/gitflow/start', async (req, res) => {
    const c = await flowConfig(req.cwd);
    if (!c.initialized) throw bad('git-flow is not initialized in this repository');
    const type = String(req.body.type);
    if (!['feature', 'release', 'hotfix'].includes(type)) throw bad('Invalid type');
    const name = refName(req.body.name, 'name');
    const base = req.body.base ? refName(req.body.base, 'base') : type === 'hotfix' ? c.master : c.develop;
    const branch = c[type] + name;
    const v = await git(req.cwd, ['check-ref-format', '--branch', branch], { allowFail: true, quiet: true });
    if (v.code !== 0) throw bad(`Invalid name: ${branch}`);
    await git(req.cwd, ['checkout', '-b', branch, base]);
    res.json({ ok: true, branch });
  });

  r.post('/gitflow/finish', async (req, res) => {
    const c = await flowConfig(req.cwd);
    if (!c.initialized) throw bad('git-flow is not initialized in this repository');
    const type = String(req.body.type);
    if (!['feature', 'release', 'hotfix'].includes(type)) throw bad('Invalid type');
    const name = refName(req.body.name, 'name');
    const branch = c[type] + name;
    const keep = !!req.body.keepBranch;
    const steps = [];
    const merge = async (target) => {
      await git(req.cwd, ['checkout', target]);
      steps.push(`checkout ${target}`);
      const r2 = await conflictAware(req.cwd, () => git(req.cwd, ['merge', '--no-ff', '--no-edit', branch]));
      if (r2.conflicts || r2.state) {
        const err = new HttpError(409, `Merge of ${branch} into ${target} has conflicts. Resolve them, commit, then finish again.`);
        throw err;
      }
      steps.push(`merge ${branch} into ${target}`);
    };
    if (type === 'feature') {
      await merge(c.develop);
    } else {
      await merge(c.master);
      const tagName = c.versiontag + (req.body.tag || name);
      const exists = (await git(req.cwd, ['rev-parse', '-q', '--verify', `refs/tags/${tagName}`], { allowFail: true, quiet: true })).code === 0;
      if (!exists) {
        await git(req.cwd, ['tag', '-a', '-m', req.body.tagMessage || `${type === 'release' ? 'Release' : 'Hotfix'} ${tagName}`, tagName]);
        steps.push(`tag ${tagName}`);
      }
      await merge(c.develop);
    }
    if (!keep) {
      await git(req.cwd, ['branch', '-d', branch]);
      steps.push(`delete ${branch}`);
    }
    res.json({ ok: true, steps });
  });

  // ----- worktrees -----
  r.get('/worktrees', async (req, res) => {
    const raw = await gitOut(req.cwd, ['worktree', 'list', '--porcelain'], { quiet: true });
    const list = [];
    let cur = null;
    for (const line of raw.split('\n')) {
      if (line.startsWith('worktree ')) list.push((cur = { path: line.slice(9), head: null, branch: null, bare: false, detached: false, locked: false, prunable: false }));
      else if (!cur) continue;
      else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
      else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
      else if (line === 'bare') cur.bare = true;
      else if (line === 'detached') cur.detached = true;
      else if (line.startsWith('locked')) cur.locked = true;
      else if (line.startsWith('prunable')) cur.prunable = true;
    }
    const top = fs.realpathSync(req.cwd);
    for (const w of list) w.current = fs.existsSync(w.path) && fs.realpathSync(w.path) === top;
    res.json(list);
  });

  r.post('/worktree/add', async (req, res) => {
    const dest = path.resolve(expandHome(str(req.body.path, 'path')));
    if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw bad(`Folder is not empty: ${dest}`);
    const args = ['worktree', 'add'];
    if (req.body.newBranch) args.push('-b', refName(req.body.newBranch, 'newBranch'));
    args.push('--', dest);
    if (req.body.ref) args.push(refName(req.body.ref, 'ref'));
    await git(req.cwd, args);
    res.json({ ok: true, path: dest });
  });

  r.post('/worktree/remove', async (req, res) => {
    const p = str(req.body.path, 'path');
    await git(req.cwd, ['worktree', 'remove', ...(req.body.force ? ['--force'] : []), '--', p]);
    res.json({ ok: true });
  });

  r.post('/worktree/prune', async (req, res) => {
    await git(req.cwd, ['worktree', 'prune']);
    res.json({ ok: true });
  });

  // ----- bisect -----
  r.get('/bisect', async (req, res) => {
    const { state } = await repoState(req.cwd);
    const log = state === 'bisect' ? (await git(req.cwd, ['bisect', 'log'], { allowFail: true, quiet: true })).stdout : '';
    const bad = (await git(req.cwd, ['rev-parse', '-q', '--verify', 'refs/bisect/bad'], { allowFail: true, quiet: true })).stdout.trim() || null;
    const good = (await gitOut(req.cwd, ['for-each-ref', '--format=%(objectname)', 'refs/bisect/good-*'], { quiet: true, allowFail: true })).split('\n').filter(Boolean);
    let first = null;
    const m = /^# first bad commit: \[([0-9a-f]+)\]/m.exec(log);
    if (m) first = m[1];
    res.json({ active: state === 'bisect', bad, good, firstBad: first, log });
  });

  r.post('/bisect/start', async (req, res) => {
    const bad = refName(req.body.bad || 'HEAD', 'bad');
    const good = refName(req.body.good, 'good');
    const out = await git(req.cwd, ['bisect', 'start', bad, good, '--']);
    res.json({ ok: true, output: (out.stdout + out.stderr).trim() });
  });

  r.post('/bisect/mark', async (req, res) => {
    const verdict = String(req.body.verdict);
    if (!['good', 'bad', 'skip'].includes(verdict)) throw bad('Invalid verdict');
    const args = ['bisect', verdict];
    if (req.body.ref) args.push(refName(req.body.ref, 'ref'));
    const out = await git(req.cwd, args);
    const text = (out.stdout + out.stderr).trim();
    const m = /^([0-9a-f]{40}) is the first bad commit/m.exec(text);
    res.json({ ok: true, output: text, firstBad: m ? m[1] : null });
  });

  r.post('/bisect/reset', async (req, res) => {
    await git(req.cwd, ['bisect', 'reset']);
    res.json({ ok: true });
  });

  // ----- Git LFS (needs the git-lfs program) -----
  async function ensureLfsInstalled(cwd) {
    const r2 = await git(cwd, ['config', '--get', 'filter.lfs.smudge'], { allowFail: true, quiet: true });
    if (r2.code !== 0) await git(cwd, ['lfs', 'install', '--local']);
  }
  async function lfsAvailable(cwd) {
    const r2 = await git(cwd, ['lfs', 'version'], { allowFail: true, quiet: true });
    return r2.code === 0 ? r2.stdout.trim() : null;
  }
  function requireLfs(version) {
    if (!version) throw bad('Git LFS is not installed. Install it from https://git-lfs.com (for example: brew install git-lfs), then try again.');
  }

  r.get('/lfs', async (req, res) => {
    const version = await lfsAvailable(req.cwd);
    if (!version) return res.json({ available: false, version: null, patterns: [], files: [] });
    const tr = (await git(req.cwd, ['lfs', 'track'], { allowFail: true, quiet: true })).stdout;
    const patterns = tr.split('\n').map((l) => /^\s+(\S.*?)\s+\(/.exec(l)).filter(Boolean).map((m) => m[1]);
    const ls = (await git(req.cwd, ['lfs', 'ls-files'], { allowFail: true, quiet: true })).stdout;
    const files = ls.split('\n').map((l) => /^([0-9a-f]+) ([*-]) (.*)$/.exec(l)).filter(Boolean).map((m) => ({ oid: m[1], downloaded: m[2] === '*', path: m[3] }));
    res.json({ available: true, version, patterns, files });
  });

  r.post('/lfs/:action', async (req, res) => {
    requireLfs(await lfsAvailable(req.cwd));
    const action = req.params.action;
    // LFS only works in a repository where its filter is set up. Do that for the user when needed.
    if (action !== 'install') await ensureLfsInstalled(req.cwd);
    if (action === 'install') await git(req.cwd, ['lfs', 'install', '--local']);
    else if (action === 'track' || action === 'untrack') {
      const pattern = str(req.body.pattern, 'pattern', { max: 1024 });
      if (pattern.startsWith('-')) throw bad('Invalid pattern');
      await git(req.cwd, ['lfs', action, '--', pattern]);
      await git(req.cwd, ['add', '--', '.gitattributes'], { allowFail: true });
    } else if (action === 'pull' || action === 'fetch') {
      await git(req.cwd, ['lfs', action, ...(req.body.remote ? [refName(req.body.remote, 'remote')] : [])], await netEnv(req.cwd, `LFS ${action}`, req.body.remote || undefined));
    } else if (action === 'prune') await git(req.cwd, ['lfs', 'prune']);
    else throw bad('Unknown LFS action');
    res.json({ ok: true });
  });

  // ----- terminal: run any git command (no shell) -----
  r.post('/terminal', async (req, res) => {
    let args = parseArgs(str(req.body.command, 'command', { max: 10000 }));
    if (args[0] === 'git') args = args.slice(1);
    if (!args.length) throw bad('Type a git command, for example: git status');
    const out = await git(req.cwd, args, { allowFail: true, timeout: 5 * 60 * 1000 });
    res.json({ code: out.code, stdout: out.stdout, stderr: out.stderr });
  });

  // ----- errors -----
  api.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err instanceof GitError) return res.status(400).json({ error: err.message, command: err.args ? `git ${err.args.join(' ')}` : undefined });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error(err);
    res.status(500).json({ error: err.message || 'Internal error' });
  });

  return app;
}

export { parseArgs };
