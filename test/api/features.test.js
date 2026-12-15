// Tests for: credentials over HTTP, commit signing, worktrees, bisect, Git LFS detection, hosting links.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, startGitHttp } from './helpers.js';
import { makeRepo, sh, write, tmpDir } from '../fixtures.js';
import { hosting, parseRemote } from '../../public/js/hosting.js';

let srv;
before(async () => {
  srv = await startServer();
});
after(async () => {
  await srv.close();
});
const addRepo = (p) => srv.post('/api/repos', { path: p });

describe('push and pull with real credentials (HTTP Basic auth)', () => {
  let gitHttp;
  let url;
  let credFile;
  const savedGlobal = process.env.GIT_CONFIG_GLOBAL;
  before(async () => {
    const { root, remote } = makeRepo(tmpDir(), 'authproj');
    sh(remote, 'config', 'http.receivepack', 'true');
    gitHttp = await startGitHttp(root);
    url = `http://127.0.0.1:${gitHttp.address().port}/remote.git`;
    // An isolated global git config, as a user would have: a credential helper that stores the login.
    const cfgDir = tmpDir();
    credFile = path.join(cfgDir, 'credentials');
    const globalCfg = path.join(cfgDir, 'gitconfig');
    fs.writeFileSync(globalCfg, `[credential]\n\thelper = store --file=${credFile}\n[user]\n\tname = Alice\n\temail = alice@example.com\n`);
    process.env.GIT_CONFIG_GLOBAL = globalCfg;
  });
  after(() => {
    gitHttp.close();
    if (savedGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = savedGlobal;
  });

  test('without credentials: a clear error, and no hang', async () => {
    const started = Date.now();
    const r = await srv.call('POST', '/api/repos/clone', { url, path: path.join(tmpDir(), 'noauth') });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Authentication failed|could not read Username|terminal prompts disabled/i);
    assert.ok(Date.now() - started < 15000, 'returns quickly instead of waiting for a password prompt');
  });

  test('wrong password: authentication error', async () => {
    fs.writeFileSync(credFile, `http://alice:wrong@127.0.0.1:${gitHttp.address().port}\n`);
    const r = await srv.call('POST', '/api/repos/clone', { url, path: path.join(tmpDir(), 'badauth') });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Authentication failed|401/i);
  });

  test('with the credential helper: clone, commit and push, fetch and pull', async () => {
    fs.writeFileSync(credFile, `http://alice:s3cret@127.0.0.1:${gitHttp.address().port}\n`);
    const dest = path.join(tmpDir(), 'authclone');
    const repo = await srv.post('/api/repos/clone', { url, path: dest });
    let st = await srv.get(`/api/r/${repo.id}/status`);
    assert.equal(st.upstream, 'origin/main');
    write(dest, 'auth.txt', 'pushed over http with a password\n');
    await srv.post(`/api/r/${repo.id}/stage-all`);
    await srv.post(`/api/r/${repo.id}/commit`, { message: 'Authenticated push', push: true });
    const remoteDir = path.join(path.dirname(new URL(url).pathname), 'remote.git');
    assert.ok(remoteDir);
    // A second clone pushes a change; the first one fetches and pulls it.
    const dest2 = path.join(tmpDir(), 'authclone2');
    const repo2 = await srv.post('/api/repos/clone', { url, path: dest2 });
    assert.ok(fs.existsSync(path.join(dest2, 'auth.txt')), 'second clone sees the authenticated push');
    write(dest2, 'second.txt', 'second\n');
    await srv.post(`/api/r/${repo2.id}/stage-all`);
    await srv.post(`/api/r/${repo2.id}/commit`, { message: 'Second machine' });
    await srv.post(`/api/r/${repo2.id}/push`, { remote: 'origin', branches: [{ local: 'main' }] });
    await srv.post(`/api/r/${repo.id}/fetch`, { prune: true });
    st = await srv.get(`/api/r/${repo.id}/status`);
    assert.equal(st.behind, 1);
    await srv.post(`/api/r/${repo.id}/pull`, { remote: 'origin', branch: 'main' });
    assert.equal(sh(dest, 'log', '-1', '--format=%s'), 'Second machine');
    // The password is never stored in the repository config.
    assert.ok(!fs.readFileSync(path.join(dest, '.git', 'config'), 'utf8').includes('s3cret'));
  });
});

describe('commit signing (SSH key)', () => {
  test('sign a commit, see a good signature, turn signing off', async () => {
    const { repo } = makeRepo(tmpDir(), 'signproj');
    const id = (await addRepo(repo)).id;
    const keyDir = tmpDir();
    const key = path.join(keyDir, 'id_ed25519');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test@example.com', '-f', key]);
    const allowed = path.join(keyDir, 'allowed_signers');
    fs.writeFileSync(allowed, `test@example.com ${fs.readFileSync(`${key}.pub`, 'utf8')}`);
    sh(repo, 'config', 'gpg.ssh.allowedSignersFile', allowed);
    await srv.post(`/api/r/${id}/config`, { signing: { format: 'ssh', key: `${key}.pub`, gpgsign: false } });
    let cfg = await srv.get(`/api/r/${id}/config`);
    assert.deepEqual(cfg.signing, { gpgsign: false, key: `${key}.pub`, format: 'ssh' });
    write(repo, 's.txt', 's\n');
    await srv.post(`/api/r/${id}/stage-all`);
    await srv.post(`/api/r/${id}/commit`, { message: 'Signed commit', sign: true });
    const head = sh(repo, 'rev-parse', 'HEAD');
    const c = await srv.get(`/api/r/${id}/commit/${head}`);
    assert.equal(c.signature.status, 'G');
    assert.equal(c.signature.signer, 'test@example.com');
    await srv.post(`/api/r/${id}/config`, { signing: { gpgsign: true } });
    cfg = await srv.get(`/api/r/${id}/config`);
    assert.equal(cfg.signing.gpgsign, true);
    write(repo, 's.txt', 's2\n');
    await srv.post(`/api/r/${id}/stage-all`);
    await srv.post(`/api/r/${id}/commit`, { message: 'Explicitly unsigned', sign: false });
    const c2 = await srv.get(`/api/r/${id}/commit/${sh(repo, 'rev-parse', 'HEAD')}`);
    assert.equal(c2.signature.status, 'N');
    const bad = await srv.call('POST', `/api/r/${id}/config`, { signing: { format: 'evil' } });
    assert.equal(bad.status, 400);
  });
});

describe('worktrees', () => {
  test('add with a new branch, list, remove, prune', async () => {
    const { repo } = makeRepo(tmpDir(), 'wtproj');
    const id = (await addRepo(repo)).id;
    const wt = path.join(tmpDir(), 'wt-one');
    const r = await srv.post(`/api/r/${id}/worktree/add`, { path: wt, newBranch: 'wt-branch', ref: 'main' });
    assert.equal(r.path, wt);
    let list = await srv.get(`/api/r/${id}/worktrees`);
    assert.equal(list.length, 2);
    assert.equal(list.find((w) => w.current).branch, 'main');
    assert.equal(list.find((w) => !w.current).branch, 'wt-branch');
    // The worktree opens as its own repository tab.
    const wtRepo = await addRepo(wt);
    assert.equal((await srv.get(`/api/r/${wtRepo.id}/status`)).branch, 'wt-branch');
    write(wt, 'dirty.txt', 'x\n');
    const refused = await srv.call('POST', `/api/r/${id}/worktree/remove`, { path: wt });
    assert.equal(refused.status, 400, 'a worktree with changes needs force');
    await srv.post(`/api/r/${id}/worktree/remove`, { path: wt, force: true });
    await srv.post(`/api/r/${id}/worktree/prune`);
    list = await srv.get(`/api/r/${id}/worktrees`);
    assert.equal(list.length, 1);
    assert.ok(!fs.existsSync(wt));
  });
});

describe('bisect', () => {
  test('find the first bad commit', async () => {
    const { repo } = makeRepo(tmpDir(), 'bisectproj');
    const id = (await addRepo(repo)).id;
    const good = sh(repo, 'rev-parse', 'HEAD');
    const shas = [];
    for (let i = 1; i <= 6; i++) {
      write(repo, 'value.txt', i >= 4 ? `broken ${i}\n` : `ok ${i}\n`);
      sh(repo, 'add', '.');
      sh(repo, 'commit', '-qm', `step ${i}`);
      shas.push(sh(repo, 'rev-parse', 'HEAD'));
    }
    await srv.post(`/api/r/${id}/bisect/start`, { good, bad: 'HEAD' });
    let st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.state, 'bisect');
    let result = null;
    for (let n = 0; n < 10 && !result; n++) {
      const broken = fs.readFileSync(path.join(repo, 'value.txt'), 'utf8').startsWith('broken');
      const r = await srv.post(`/api/r/${id}/bisect/mark`, { verdict: broken ? 'bad' : 'good' });
      result = r.firstBad;
    }
    assert.equal(result, shas[3], '"step 4" is the first bad commit');
    const info = await srv.get(`/api/r/${id}/bisect`);
    assert.equal(info.active, true);
    assert.equal(info.firstBad.slice(0, 7), shas[3].slice(0, 7));
    await srv.post(`/api/r/${id}/bisect/reset`);
    st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.state, null);
    assert.equal(st.branch, 'main');
  });
});

describe('Git LFS', () => {
  test('reports when git-lfs is missing, or lists patterns when present', async () => {
    const { repo } = makeRepo(tmpDir(), 'lfsproj');
    const id = (await addRepo(repo)).id;
    const info = await srv.get(`/api/r/${id}/lfs`);
    const installed = (() => {
      try {
        execFileSync('git', ['lfs', 'version'], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    })();
    assert.equal(info.available, installed);
    if (!installed) {
      const r = await srv.call('POST', `/api/r/${id}/lfs/track`, { pattern: '*.psd' });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /Git LFS is not installed/);
    } else {
      await srv.post(`/api/r/${id}/lfs/install`);
      await srv.post(`/api/r/${id}/lfs/track`, { pattern: '*.psd' });
      assert.deepEqual((await srv.get(`/api/r/${id}/lfs`)).patterns, ['*.psd']);
      // Commit a "large" file, push it, clone elsewhere and pull the real content.
      const big = Buffer.alloc(200 * 1024, 7);
      fs.writeFileSync(path.join(repo, 'art.psd'), big);
      await srv.post(`/api/r/${id}/stage-all`);
      await srv.post(`/api/r/${id}/commit`, { message: 'Add artwork via LFS' });
      const info = await srv.get(`/api/r/${id}/lfs`);
      assert.deepEqual(info.files.map((f) => f.path), ['art.psd']);
      assert.match(sh(repo, 'show', 'HEAD:art.psd'), /^version https:\/\/git-lfs/, 'git stores a pointer, not the file');
      await srv.post(`/api/r/${id}/push`, { remote: 'origin', branches: [{ local: 'main' }] });
      const { remote } = { remote: sh(repo, 'remote', 'get-url', 'origin') };
      const other = path.join(tmpDir(), 'lfs-clone');
      const cl = await srv.post('/api/repos/clone', { url: remote, path: other });
      assert.ok(fs.readFileSync(path.join(other, 'art.psd')).equals(big), 'clone gets the real file content at once');
      fs.writeFileSync(path.join(other, 'art.psd'), 'pointer gone');
      sh(other, 'checkout', '--', 'art.psd');
      await srv.post(`/api/r/${cl.id}/lfs/pull`, {});
      assert.ok(fs.readFileSync(path.join(other, 'art.psd')).equals(big), 'LFS pull works in the clone');
      await srv.post(`/api/r/${id}/lfs/untrack`, { pattern: '*.psd' });
      assert.deepEqual((await srv.get(`/api/r/${id}/lfs`)).patterns, []);
    }
  });
});

describe('hosting links', () => {
  test('parse remote URLs', () => {
    assert.deepEqual(parseRemote('git@github.com:acme/shop.git'), { host: 'github.com', path: 'acme/shop' });
    assert.deepEqual(parseRemote('https://user@bitbucket.org/acme/shop.git'), { host: 'bitbucket.org', path: 'acme/shop' });
    assert.deepEqual(parseRemote('ssh://git@gitlab.example.com:2222/group/sub/shop.git'), { host: 'gitlab.example.com', path: 'group/sub/shop' });
    assert.equal(parseRemote('/local/path/repo.git'), null);
  });
  test('pull request, branch and commit links', () => {
    const gh = hosting('git@github.com:acme/shop.git');
    assert.equal(gh.pullRequest('feature/x'), 'https://github.com/acme/shop/compare/feature%2Fx?expand=1');
    assert.equal(gh.commitUrl('abc'), 'https://github.com/acme/shop/commit/abc');
    const gl = hosting('https://gitlab.com/group/shop.git');
    assert.equal(gl.pullRequest('dev', 'main'), 'https://gitlab.com/group/shop/-/merge_requests/new?merge_request%5Bsource_branch%5D=dev&merge_request%5Btarget_branch%5D=main');
    const bb = hosting('git@bitbucket.org:acme/shop.git');
    assert.equal(bb.pullRequest('dev'), 'https://bitbucket.org/acme/shop/pull-requests/new?source=dev');
    assert.equal(bb.branchUrl('dev'), 'https://bitbucket.org/acme/shop/branch/dev');
    assert.equal(hosting('https://example.com/x/y.git'), null);
  });
});
