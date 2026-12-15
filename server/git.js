// Thin, safe wrapper around the git CLI plus output parsers.
import { spawn } from 'node:child_process';

export class GitError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'GitError';
    Object.assign(this, details);
  }
}

const MAX_OUTPUT = 64 * 1024 * 1024;

// Ring buffer of executed commands, per working directory, for the "Command log" panel.
const commandLog = new Map();
export function getCommandLog(cwd) {
  return commandLog.get(cwd) || [];
}
function logCommand(cwd, entry) {
  let list = commandLog.get(cwd);
  if (!list) commandLog.set(cwd, (list = []));
  list.push(entry);
  if (list.length > 300) list.splice(0, list.length - 300);
}

/**
 * Run git. Never uses a shell, so arguments are never interpreted.
 * Rejects with GitError on non-zero exit unless allowFail is set.
 */
export function git(cwd, args, opts = {}) {
  const { input, env = {}, timeout = 10 * 60 * 1000, allowFail = false, quiet = false, onStderr } = opts;
  return new Promise((resolve, reject) => {
    const started = Date.now();
    // quotePath=false: non-ASCII file names come out as UTF-8, not octal escapes.
    // fsmonitor=false: a repository's config cannot start a monitor program on every status poll.
    const child = spawn('git', ['-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', ...args], {
      cwd,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_EDITOR: 'true',
        GIT_MERGE_AUTOEDIT: 'no',
        GIT_PAGER: 'cat',
        LC_ALL: 'C',
        LANG: 'C',
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new',
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    let outLen = 0;
    child.stdout.on('data', (d) => {
      outLen += d.length;
      if (outLen <= MAX_OUTPUT) out.push(d);
    });
    child.stderr.on('data', (d) => {
      err.push(d);
      if (onStderr) onStderr(d);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new GitError(`Could not start git: ${e.message}`, { args }));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (!quiet) {
        logCommand(cwd, {
          time: new Date().toISOString(),
          args,
          code,
          ms: Date.now() - started,
          output: (stderr + (stdout.length < 4000 ? stdout : stdout.slice(0, 4000) + '\n…')).trim(),
        });
      }
      if (code !== 0 && !allowFail) {
        const msg = (stderr.trim() || stdout.trim() || `git ${args[0]} failed with exit code ${code}`);
        reject(new GitError(msg, { code, stdout, stderr, args }));
      } else {
        resolve({ stdout, stderr, code });
      }
    });
    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}

export async function gitOut(cwd, args, opts) {
  return (await git(cwd, args, opts)).stdout;
}

// ---------- status ----------

/** Parse `git status --porcelain=v2 -z --branch` */
export function parseStatus(raw) {
  const res = {
    branch: null,
    headSha: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    detached: false,
    files: [],
  };
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [, key, ...rest] = line.split(' ');
      const val = rest.join(' ');
      if (key === 'branch.oid') res.headSha = val === '(initial)' ? null : val;
      else if (key === 'branch.head') {
        if (val === '(detached)') res.detached = true;
        else res.branch = val;
      } else if (key === 'branch.upstream') res.upstream = val;
      else if (key === 'branch.ab') {
        const m = /\+(\d+) -(\d+)/.exec(val);
        if (m) {
          res.ahead = +m[1];
          res.behind = +m[2];
        }
      }
      continue;
    }
    const type = line[0];
    if (type === '1') {
      // 1 XY sub mH mI mW hH hI path
      const f = line.split(' ');
      const path = f.slice(8).join(' ');
      res.files.push(fileEntry(f[1], path, null, f[2]));
    } else if (type === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const f = line.split(' ');
      const path = f.slice(9).join(' ');
      const orig = parts[++i];
      res.files.push(fileEntry(f[1], path, orig, f[2]));
    } else if (type === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const f = line.split(' ');
      const path = f.slice(10).join(' ');
      res.files.push({ path, origPath: null, index: f[1][0], worktree: f[1][1], conflicted: true, conflictType: f[1], staged: false, unstaged: true, untracked: false, submodule: f[2] !== 'N...' });
    } else if (type === '?') {
      res.files.push({ path: line.slice(2), origPath: null, index: '?', worktree: '?', untracked: true, staged: false, unstaged: true, conflicted: false });
    } else if (type === '!') {
      // ignored, skip
    }
  }
  return res;
}

function fileEntry(xy, path, origPath, sub) {
  const index = xy[0];
  const worktree = xy[1];
  return {
    path,
    origPath,
    index,
    worktree,
    staged: index !== '.',
    unstaged: worktree !== '.',
    untracked: false,
    conflicted: false,
    submodule: sub && sub !== 'N...',
  };
}

// ---------- diff ----------

/**
 * Parse unified diff output into files -> hunks -> lines.
 * Each line: { type: ' ' | '+' | '-' | '\\', text, oldNo, newNo }
 */
export function parseDiff(raw) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  const lines = raw.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
      file = { header: [line], oldPath: null, newPath: null, binary: false, hunks: [], status: 'modified', combined: !line.startsWith('diff --git ') };
      const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      if (m) {
        file.oldPath = m[1];
        file.newPath = m[2];
      } else {
        const m2 = /^diff --(?:cc|combined) (.*)$/.exec(line);
        if (m2) file.oldPath = file.newPath = m2[1];
      }
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (!hunk || line.startsWith('@@')) {
      if (line.startsWith('@@')) {
        const m = /^@@+ -(\d+)(?:,(\d+))? .*?\+(\d+)(?:,(\d+))? @@+(.*)$/.exec(line);
        if (m) {
          oldNo = +m[1];
          newNo = +m[3];
          hunk = {
            header: line,
            oldStart: +m[1],
            oldLines: m[2] == null ? 1 : +m[2],
            newStart: +m[3],
            newLines: m[4] == null ? 1 : +m[4],
            section: m[5].trim(),
            lines: [],
          };
        } else {
          hunk = { header: line, oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, section: '', lines: [] };
        }
        file.hunks.push(hunk);
        continue;
      }
      file.header.push(line);
      if (line.startsWith('--- ')) {
        const p = line.slice(4);
        if (p === '/dev/null') file.status = 'added';
        else if (p.startsWith('a/')) file.oldPath = unquote(p.slice(2));
      } else if (line.startsWith('+++ ')) {
        const p = line.slice(4);
        if (p === '/dev/null') file.status = 'deleted';
        else if (p.startsWith('b/')) file.newPath = unquote(p.slice(2));
      } else if (line.startsWith('new file mode')) file.status = 'added';
      else if (line.startsWith('deleted file mode')) file.status = 'deleted';
      else if (line.startsWith('rename from ')) {
        file.status = 'renamed';
        file.oldPath = line.slice(12);
      } else if (line.startsWith('rename to ')) file.newPath = line.slice(10);
      else if (line.startsWith('Binary files') || line === 'GIT binary patch') file.binary = true;
      continue;
    }
    if (file.combined) {
      hunk.lines.push({ type: line.slice(0, 2).includes('+') ? '+' : line.slice(0, 2).includes('-') ? '-' : ' ', text: line.slice(2), oldNo: null, newNo: null });
      continue;
    }
    const t = line[0];
    const text = line.slice(1);
    if (t === '+') hunk.lines.push({ type: '+', text, oldNo: null, newNo: newNo++ });
    else if (t === '-') hunk.lines.push({ type: '-', text, oldNo: oldNo++, newNo: null });
    else if (t === '\\') hunk.lines.push({ type: '\\', text: line, oldNo: null, newNo: null });
    else hunk.lines.push({ type: ' ', text, oldNo: oldNo++, newNo: newNo++ });
  }
  return files;
}

function unquote(p) {
  if (p.startsWith('"') && p.endsWith('"')) {
    try {
      return JSON.parse(p);
    } catch {
      return p.slice(1, -1);
    }
  }
  return p;
}

// ---------- log ----------

// Fields end with NUL; with -z git also ends each commit with NUL. NUL cannot occur in commit data,
// so a commit message can never break the record structure.
export const LOG_FIELDS = 10;
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%s', '%D'].map((f) => `${f}%x00`).join('');

export function parseLog(raw) {
  const out = [];
  const t = raw.split('\0');
  for (let i = 0; i + LOG_FIELDS <= t.length; i += LOG_FIELDS + 1) {
    const [sha0, parents, an, ae, at, cn, ce, ct, subject, refs] = t.slice(i, i + LOG_FIELDS);
    const sha = sha0.replace(/^\n+/, '');
    if (!/^[0-9a-f]{40,64}$/.test(sha)) break;
    out.push({
      sha,
      parents: parents ? parents.split(' ') : [],
      author: an,
      authorEmail: ae,
      authorTime: +at,
      committer: cn,
      committerEmail: ce,
      commitTime: +ct,
      subject,
      refs: parseRefNames(refs || ''),
    });
  }
  return out;
}

export function parseRefNames(d) {
  const refs = [];
  // Expects --decorate=full style names (refs/heads/..., refs/remotes/..., tag: refs/tags/...).
  for (let r of d.split(',').map((s) => s.trim()).filter(Boolean)) {
    let current = false;
    if (r.startsWith('HEAD -> ')) {
      current = true;
      r = r.slice(8);
    } else if (r === 'HEAD') {
      refs.push({ type: 'head', name: 'HEAD', detached: true });
      continue;
    }
    if (r.startsWith('tag: ')) r = r.slice(5);
    if (r.startsWith('refs/heads/')) refs.push({ type: 'branch', name: r.slice(11), current });
    else if (r.startsWith('refs/remotes/')) {
      const name = r.slice(13);
      if (!name.endsWith('/HEAD')) refs.push({ type: 'remote', name });
    } else if (r.startsWith('refs/tags/')) refs.push({ type: 'tag', name: r.slice(10) });
    else if (r === 'refs/stash') refs.push({ type: 'stash', name: 'stash' });
    else refs.push({ type: 'other', name: r });
  }
  return refs;
}

/** Parse --name-status -z output. */
export function parseNameStatus(raw) {
  const parts = raw.split('\0').filter((p, i, a) => !(p === '' && i === a.length - 1));
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!code) continue;
    const st = code[0];
    if (st === 'R' || st === 'C') {
      files.push({ status: st, score: code.slice(1), origPath: parts[i + 1], path: parts[i + 2] });
      i += 2;
    } else {
      files.push({ status: st, path: parts[i + 1] });
      i += 1;
    }
  }
  return files;
}

/** Parse `git blame --porcelain`. */
export function parseBlame(raw) {
  const commits = {};
  const lines = [];
  const rows = raw.split('\n');
  let cur = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const head = /^([0-9a-f]{40}) (\d+) (\d+)(?: (\d+))?$/.exec(row);
    if (head) {
      const sha = head[1];
      cur = { sha, line: +head[3] };
      if (!commits[sha]) commits[sha] = { sha };
      continue;
    }
    if (!cur) continue;
    if (row.startsWith('\t')) {
      lines.push({ sha: cur.sha, line: cur.line, text: row.slice(1) });
      cur = null;
      continue;
    }
    const sp = row.indexOf(' ');
    const key = sp === -1 ? row : row.slice(0, sp);
    const val = sp === -1 ? '' : row.slice(sp + 1);
    const c = commits[cur.sha];
    if (key === 'author') c.author = val;
    else if (key === 'author-time') c.authorTime = +val;
    else if (key === 'summary') c.summary = val;
  }
  return { commits, lines };
}
