// End-to-end API tests: real git repositories, real HTTP server.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './helpers.js';
import { makeRepo, sh, write, tmpDir } from '../fixtures.js';
import { buildPatch } from '../../public/js/patch.js';
import { computeGraph } from '../../public/js/graph.js';
import { parseArgs } from '../../server/app.js';
import { parseDiff, parseStatus } from '../../server/git.js';

let srv;
before(async () => {
  srv = await startServer();
});
after(async () => {
  await srv.close();
});

async function addRepo(p) {
  return srv.post('/api/repos', { path: p });
}

describe('security', () => {
  test('API calls without the X-GitKit header are refused', async () => {
    const r = await srv.call('GET', '/api/repos', null, {});
    assert.equal(r.status, 403);
  });
  test('requests with a foreign Host header are refused (DNS rebinding)', async () => {
    // fetch() does not allow a custom Host header, so use http.request.
    const http = await import('node:http');
    const status = await new Promise((resolve, reject) => {
      const u = new URL(srv.base);
      http.request({ host: u.hostname, port: u.port, path: '/api/repos', headers: { 'X-GitKit': '1', Host: 'evil.example.com' } }, (res) => resolve(res.statusCode)).on('error', reject).end();
    });
    assert.equal(status, 403);
  });
  test('static UI is served', async () => {
    const r = await srv.call('GET', '/', null, {});
    assert.equal(r.status, 200);
    assert.match(r.data, /<title>GitKit<\/title>/);
  });
  test('unknown repository id gives 404', async () => {
    const r = await srv.call('GET', '/api/r/nope/status');
    assert.equal(r.status, 404);
  });
  test('options are not accepted as refs', async () => {
    const { repo } = makeRepo();
    const r = await addRepo(repo);
    const res = await srv.call('POST', `/api/r/${r.id}/checkout`, { ref: '--orphan=x' });
    assert.equal(res.status, 400);
  });
  test('file reads cannot escape the repository', async () => {
    const { repo } = makeRepo();
    const r = await addRepo(repo);
    const res = await srv.call('GET', `/api/r/${r.id}/file?path=${encodeURIComponent('../../../../etc/passwd')}`);
    assert.equal(res.status, 400);
  });
});

describe('repository bookmarks', () => {
  test('add, list, rename, remove', async () => {
    const { repo } = makeRepo();
    const r = await addRepo(path.join(repo, 'src')); // a sub-folder resolves to the top level
    assert.equal(r.path, repo);
    assert.equal(r.name, 'project');
    const again = await addRepo(repo);
    assert.equal(again.id, r.id, 'no duplicate bookmarks');
    const list = await srv.get('/api/repos');
    const item = list.find((x) => x.id === r.id);
    assert.equal(item.branch, 'main');
    assert.equal(item.exists, true);
    const res = await srv.call('PATCH', `/api/repos/${r.id}`, { name: 'Renamed' });
    assert.equal(res.data.name, 'Renamed');
    await srv.call('DELETE', `/api/repos/${r.id}`);
    assert.ok(!(await srv.get('/api/repos')).some((x) => x.id === r.id));
  });
  test('adding a folder that is not a repository fails', async () => {
    const r = await srv.call('POST', '/api/repos', { path: tmpDir() });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Not a Git repository/);
  });
  test('create a new repository', async () => {
    const dir = path.join(tmpDir(), 'fresh');
    const r = await srv.post('/api/repos/init', { path: dir, initialBranch: 'trunk' });
    assert.ok(fs.existsSync(path.join(dir, '.git')));
    const st = await srv.get(`/api/r/${r.id}/status`);
    assert.equal(st.branch, 'trunk');
    assert.equal(st.headSha, null);
    const log = await srv.get(`/api/r/${r.id}/log`);
    assert.deepEqual(log.commits, []);
    // first commit in an empty repository
    write(dir, 'a.txt', 'a\n');
    await srv.post(`/api/r/${r.id}/stage`, { paths: ['a.txt'] });
    await srv.post(`/api/r/${r.id}/unstage`, { paths: ['a.txt'] }); // works without HEAD
    await srv.post(`/api/r/${r.id}/stage-all`);
    sh(dir, 'config', 'user.name', 'T');
    sh(dir, 'config', 'user.email', 't@e.com');
    await srv.post(`/api/r/${r.id}/commit`, { message: 'first' });
    assert.equal((await srv.get(`/api/r/${r.id}/log`)).commits.length, 1);
  });
  test('clone a repository', async () => {
    const { remote } = makeRepo();
    const dest = path.join(tmpDir(), 'cloned');
    const r = await srv.post('/api/repos/clone', { url: remote, path: dest });
    assert.equal(r.name, 'cloned');
    const st = await srv.get(`/api/r/${r.id}/status`);
    assert.equal(st.branch, 'main');
    assert.equal(st.upstream, 'origin/main');
    const bad = await srv.call('POST', '/api/repos/clone', { url: remote, path: dest });
    assert.equal(bad.status, 400, 'non-empty destination is refused');
  });
  test('browse and scan folders', async () => {
    const { root, repo } = makeRepo();
    const list = await srv.get(`/api/fs/list?path=${encodeURIComponent(root)}`);
    const proj = list.entries.find((e) => e.name === 'project');
    assert.equal(proj.isRepo, true);
    const scan = await srv.post('/api/fs/scan', { path: root });
    assert.deepEqual(scan.repos.map((r) => r.path), [repo]);
  });
});

describe('working copy', () => {
  let id;
  let repo;
  before(async () => {
    ({ repo } = makeRepo());
    id = (await addRepo(repo)).id;
  });

  test('status lists modified, untracked and deleted files', async () => {
    write(repo, 'src/app.js', 'function main() {\n  // changed\n  return 2;\n}\n\nmodule.exports = main;\n');
    write(repo, 'new.txt', 'hello\n');
    fs.rmSync(path.join(repo, 'src/util.js'));
    const st = await srv.get(`/api/r/${id}/status`);
    const by = Object.fromEntries(st.files.map((f) => [f.path, f]));
    assert.equal(by['src/app.js'].worktree, 'M');
    assert.equal(by['new.txt'].untracked, true);
    assert.equal(by['src/util.js'].worktree, 'D');
  });

  test('diff of unstaged, untracked and staged files', async () => {
    const d = await srv.get(`/api/r/${id}/diff?path=src/app.js`);
    assert.equal(d.files.length, 1);
    const lines = d.files[0].hunks[0].lines;
    assert.ok(lines.some((l) => l.type === '+' && l.text === '  // changed'));
    assert.ok(lines.some((l) => l.type === '-' && l.text === '  return 1;'));
    const u = await srv.get(`/api/r/${id}/diff?path=new.txt&untracked=1`);
    assert.equal(u.files[0].status, 'added');
    await srv.post(`/api/r/${id}/stage`, { paths: ['src/util.js'] });
    const s = await srv.get(`/api/r/${id}/diff?path=src/util.js&staged=1`);
    assert.equal(s.files[0].status, 'deleted');
    await srv.post(`/api/r/${id}/unstage`, { paths: ['src/util.js'] });
  });

  test('stage and unstage selected lines only', async () => {
    const d = await srv.get(`/api/r/${id}/diff?path=src/app.js`);
    const file = d.files[0];
    const hunk = file.hunks[0];
    const addIdx = hunk.lines.findIndex((l) => l.type === '+' && l.text === '  // changed');
    const patch = buildPatch(file, [{ hunk, selected: new Set([addIdx]) }], false);
    await srv.post(`/api/r/${id}/apply`, { patch, cached: true });
    const staged = await srv.get(`/api/r/${id}/diff?path=src/app.js&staged=1`);
    const sl = staged.files[0].hunks[0].lines.filter((l) => l.type !== ' ');
    assert.deepEqual(sl.map((l) => l.type + l.text), ['+  // changed'], 'only the selected line is staged');
    const unstaged = await srv.get(`/api/r/${id}/diff?path=src/app.js`);
    const ul = unstaged.files[0].hunks[0].lines.filter((l) => l.type !== ' ');
    assert.deepEqual(ul.map((l) => l.type + l.text), ['-  return 1;', '+  return 2;']);
    // unstage that line again
    const sf = staged.files[0];
    const rp = buildPatch(sf, [{ hunk: sf.hunks[0], selected: new Set([sf.hunks[0].lines.findIndex((l) => l.type === '+')]) }], true);
    await srv.post(`/api/r/${id}/apply`, { patch: rp, cached: true, reverse: true });
    const after2 = await srv.get(`/api/r/${id}/diff?path=src/app.js&staged=1`);
    assert.equal(after2.files.length, 0);
  });

  test('discard selected lines in the working copy', async () => {
    const d = await srv.get(`/api/r/${id}/diff?path=src/app.js`);
    const file = d.files[0];
    const hunk = file.hunks[0];
    const idx = hunk.lines.findIndex((l) => l.type === '+' && l.text === '  // changed');
    await srv.post(`/api/r/${id}/apply`, { patch: buildPatch(file, [{ hunk, selected: new Set([idx]) }], true), reverse: true });
    const text = fs.readFileSync(path.join(repo, 'src/app.js'), 'utf8');
    assert.ok(!text.includes('// changed'));
    assert.ok(text.includes('return 2;'));
  });

  test('stage part of an untracked file', async () => {
    write(repo, 'part.txt', 'one\ntwo\nthree\n');
    const d = await srv.get(`/api/r/${id}/diff?path=part.txt&untracked=1`);
    const file = d.files[0];
    const hunk = file.hunks[0];
    const patch = buildPatch(file, [{ hunk, selected: new Set([0, 2]) }], false);
    await srv.post(`/api/r/${id}/apply`, { patch, cached: true });
    const idx = sh(repo, 'show', ':part.txt');
    assert.equal(idx, 'one\nthree');
    await srv.post(`/api/r/${id}/unstage`, { paths: ['part.txt'] });
    fs.rmSync(path.join(repo, 'part.txt'));
  });

  test('discard whole files (tracked and untracked)', async () => {
    await srv.post(`/api/r/${id}/discard`, { paths: ['src/util.js', 'new.txt'] });
    assert.ok(fs.existsSync(path.join(repo, 'src/util.js')));
    assert.ok(!fs.existsSync(path.join(repo, 'new.txt')));
  });

  test('discard staged and unstaged changes (mode all), including added files', async () => {
    write(repo, 'added.txt', 'x\n');
    await srv.post(`/api/r/${id}/stage`, { paths: ['added.txt', 'src/app.js'] });
    await srv.post(`/api/r/${id}/discard`, { paths: ['added.txt', 'src/app.js'], mode: 'all' });
    const st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.files.length, 0);
  });

  test('ignore a file', async () => {
    write(repo, 'debug.log', 'x');
    await srv.post(`/api/r/${id}/ignore`, { pattern: '*.log' });
    const st = await srv.get(`/api/r/${id}/status`);
    assert.ok(st.files.some((f) => f.path === '.gitignore'));
    assert.ok(!st.files.some((f) => f.path === 'debug.log'));
    assert.equal((await srv.get(`/api/r/${id}/gitignore`)).text, '*.log\n');
    await srv.post(`/api/r/${id}/ignore`, { pattern: 'secret.txt', target: 'exclude' });
    assert.match(fs.readFileSync(path.join(repo, '.git/info/exclude'), 'utf8'), /secret\.txt/);
  });

  test('commit, amend, and commit validation', async () => {
    await srv.post(`/api/r/${id}/stage`, { paths: ['.gitignore'] });
    const bad = await srv.call('POST', `/api/r/${id}/commit`, { message: '' });
    assert.equal(bad.status, 400);
    await srv.post(`/api/r/${id}/commit`, { message: 'Add gitignore\n\nWith a body', signoff: true });
    const head = await srv.get(`/api/r/${id}/head-message`);
    assert.match(head.message, /^Add gitignore\n\nWith a body\n\nSigned-off-by: Test User/);
    write(repo, 'more.txt', 'm\n');
    await srv.post(`/api/r/${id}/stage`, { paths: ['more.txt'] });
    await srv.post(`/api/r/${id}/commit`, { message: 'Add gitignore (amended)', amend: true });
    const log = await srv.get(`/api/r/${id}/log?limit=2`);
    assert.equal(log.commits[0].subject, 'Add gitignore (amended)');
    assert.equal(log.commits[1].subject, "Merge branch 'feature/login'");
    const c = await srv.get(`/api/r/${id}/commit/${log.commits[0].sha}`);
    assert.deepEqual(c.files.map((f) => f.path).sort(), ['.gitignore', 'more.txt']);
  });

  test('clean removes untracked files', async () => {
    write(repo, 'junk/a.tmp', 'x');
    await srv.post(`/api/r/${id}/clean`, { directories: true });
    assert.ok(!fs.existsSync(path.join(repo, 'junk')));
    assert.ok(fs.existsSync(path.join(repo, 'debug.log')), 'ignored files are kept');
  });
});

describe('history', () => {
  let id;
  let repo;
  before(async () => {
    ({ repo } = makeRepo());
    id = (await addRepo(repo)).id;
  });

  test('log of HEAD and of all branches, with refs', async () => {
    const head = await srv.get(`/api/r/${id}/log`);
    assert.equal(head.commits.length, 5);
    const all = await srv.get(`/api/r/${id}/log?all=1`);
    assert.equal(all.commits.length, 6);
    const merge = all.commits.find((c) => c.subject.startsWith('Merge'));
    assert.equal(merge.parents.length, 2);
    const refs = merge.refs.map((r) => `${r.type}:${r.name}`);
    assert.ok(refs.includes('branch:main'));
    assert.ok(refs.includes('remote:origin/main'));
    const tagged = all.commits.find((c) => c.refs.some((r) => r.type === 'tag'));
    assert.equal(tagged.subject, 'Add util module');
  });

  test('pagination', async () => {
    const p1 = await srv.get(`/api/r/${id}/log?all=1&limit=4`);
    assert.equal(p1.commits.length, 4);
    assert.equal(p1.hasMore, true);
    const p2 = await srv.get(`/api/r/${id}/log?all=1&limit=4&skip=4`);
    assert.equal(p2.commits.length, 2);
    assert.equal(p2.hasMore, false);
  });

  test('search by message, author, content, path and sha', async () => {
    const q = (type, text) => srv.get(`/api/r/${id}/log?all=1&searchType=${type}&q=${encodeURIComponent(text)}`).then((r) => r.commits.map((c) => c.subject));
    assert.deepEqual(await q('message', 'LOGIN'), ["Merge branch 'feature/login'", 'Add login feature']);
    assert.equal((await q('author', 'test user')).length, 6);
    assert.deepEqual(await q('content', 'exports.exp'), ['Experimental change']);
    assert.deepEqual(await q('path', 'src/util.js'), ['Add util module']);
    const sha = sh(repo, 'rev-parse', 'HEAD~1');
    const r = await srv.get(`/api/r/${id}/log?searchType=sha&q=${sha.slice(0, 7)}`);
    assert.equal(r.commits[0].sha, sha);
    assert.deepEqual(await q('sha', 'nonexistent'), []);
  });

  test('commit details, diff, file log and blame', async () => {
    const sha = sh(repo, 'rev-parse', 'feature/login');
    const c = await srv.get(`/api/r/${id}/commit/${sha}`);
    assert.equal(c.message, 'Add login feature');
    assert.deepEqual(c.files.map((f) => [f.status, f.path, f.added, f.deleted]), [['A', 'src/login.js', 1, 0]]);
    assert.ok(c.branches.includes('feature/login'));
    const d = await srv.get(`/api/r/${id}/commit-diff?sha=${sha}&path=src/login.js`);
    assert.equal(d.files[0].hunks[0].lines[0].text, 'exports.login = () => true;');
    const root = sh(repo, 'rev-list', '--max-parents=0', 'HEAD');
    const rd = await srv.get(`/api/r/${id}/commit/${root}`);
    assert.equal(rd.parents.length, 0);
    assert.equal(rd.files.length, 2, 'root commit shows its files');
    const fl = await srv.get(`/api/r/${id}/file-log?path=README.md`);
    assert.deepEqual(fl.commits.map((x) => x.subject), ['Update README', 'Initial commit']);
    const bl = await srv.get(`/api/r/${id}/blame?path=README.md`);
    assert.equal(bl.lines.length, 5);
    assert.equal(bl.commits[bl.lines[4].sha].summary, 'Update README');
    assert.equal(bl.commits[bl.lines[0].sha].summary, 'Initial commit');
  });

  test('refs: branches, remote branches, tags, remotes', async () => {
    const r = await srv.get(`/api/r/${id}/refs`);
    assert.deepEqual(r.branches.map((b) => b.name), ['experiment', 'feature/login', 'main']);
    assert.equal(r.branches.find((b) => b.current).name, 'main');
    assert.equal(r.branches.find((b) => b.name === 'main').upstream, 'origin/main');
    assert.deepEqual(r.remoteBranches.map((b) => b.name), ['origin/main']);
    assert.equal(r.tags[0].name, 'v0.1.0');
    assert.equal(r.tags[0].annotated, true);
    assert.equal(r.tags[0].sha, sh(repo, 'rev-parse', 'v0.1.0^{commit}'), 'annotated tag points at its commit');
    assert.equal(r.remotes[0].name, 'origin');
  });

  test('graph lanes for the fixture history', async () => {
    const all = await srv.get(`/api/r/${id}/log?all=1&order=topo`);
    const { rows, maxWidth } = computeGraph(all.commits);
    assert.equal(rows.length, 6);
    assert.ok(maxWidth >= 2, 'merge needs a second lane');
    const mergeRow = rows[all.commits.findIndex((c) => c.parents.length === 2)];
    assert.equal(mergeRow.parents.length, 2);
    assert.notEqual(mergeRow.parents[0].lane, mergeRow.parents[1].lane);
    assert.equal(rows[rows.length - 1].after.length, 0, 'all lanes end at the root');
  });

  test('image and text files can be read at a revision', async () => {
    const r = await srv.call('GET', `/api/r/${id}/file?path=README.md&rev=HEAD`, null, {});
    assert.equal(r.status, 200);
    assert.match(r.data, /Hello world/);
  });

  test('create and apply patches', async () => {
    const sha = sh(repo, 'rev-parse', 'experiment');
    const { patch } = await srv.post(`/api/r/${id}/patch/create`, { shas: [sha] });
    assert.match(patch, /Subject: \[PATCH\] Experimental change/);
    await srv.post(`/api/r/${id}/patch/apply`, { patch, commit: true });
    assert.equal(sh(repo, 'log', '-1', '--format=%s'), 'Experimental change');
    assert.ok(fs.existsSync(path.join(repo, 'src/exp.js')));
  });
});

describe('branches, merge, rebase', () => {
  let id;
  let repo;
  before(async () => {
    ({ repo } = makeRepo());
    id = (await addRepo(repo)).id;
  });
  const cur = () => sh(repo, 'branch', '--show-current');

  test('create, checkout, rename, delete', async () => {
    await srv.post(`/api/r/${id}/branch/create`, { name: 'topic', checkout: true });
    assert.equal(cur(), 'topic');
    await srv.post(`/api/r/${id}/branch/create`, { name: 'from-tag', startPoint: 'v0.1.0', checkout: false });
    assert.equal(sh(repo, 'rev-parse', 'from-tag'), sh(repo, 'rev-parse', 'v0.1.0^{commit}'));
    const bad = await srv.call('POST', `/api/r/${id}/branch/create`, { name: 'bad name' });
    assert.equal(bad.status, 400);
    await srv.post(`/api/r/${id}/checkout`, { ref: 'main' });
    await srv.post(`/api/r/${id}/branch/rename`, { from: 'topic', to: 'topic2' });
    await srv.post(`/api/r/${id}/branch/delete`, { name: 'topic2' });
    const unmerged = await srv.call('POST', `/api/r/${id}/branch/delete`, { name: 'experiment' });
    assert.equal(unmerged.status, 400, 'unmerged branch needs force');
    await srv.post(`/api/r/${id}/branch/delete`, { names: ['from-tag'], force: true });
    assert.deepEqual(sh(repo, 'branch', '--format=%(refname:short)').split('\n'), ['experiment', 'feature/login', 'main']);
  });

  test('checkout a commit (detached) and back', async () => {
    const sha = sh(repo, 'rev-parse', 'HEAD~1');
    await srv.post(`/api/r/${id}/checkout`, { ref: sha, detach: true });
    const st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.detached, true);
    await srv.post(`/api/r/${id}/checkout`, { ref: 'main' });
  });

  test('checkout with local changes fails, force works', async () => {
    write(repo, 'src/exp.js', 'conflicting local\n');
    sh(repo, 'add', 'src/exp.js');
    const r = await srv.call('POST', `/api/r/${id}/checkout`, { ref: 'experiment' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /overwritten/);
    await srv.post(`/api/r/${id}/checkout`, { ref: 'experiment', force: true });
    assert.equal(cur(), 'experiment');
    await srv.post(`/api/r/${id}/checkout`, { ref: 'main' });
  });

  test('fast-forward and no-ff merges', async () => {
    await srv.post(`/api/r/${id}/branch/create`, { name: 'ff', checkout: true });
    write(repo, 'ff.txt', 'ff\n');
    await srv.post(`/api/r/${id}/stage-all`);
    await srv.post(`/api/r/${id}/commit`, { message: 'ff commit' });
    await srv.post(`/api/r/${id}/checkout`, { ref: 'main' });
    const r = await srv.post(`/api/r/${id}/merge`, { ref: 'ff' });
    assert.equal(r.ok, true);
    assert.equal(sh(repo, 'log', '-1', '--format=%s'), 'ff commit', 'fast-forward');
    await srv.post(`/api/r/${id}/merge`, { ref: 'experiment', noFF: true });
    assert.equal(sh(repo, 'log', '-1', '--format=%s'), "Merge branch 'experiment'");
    assert.equal(sh(repo, 'log', '-1', '--format=%P').split(' ').length, 2);
  });

  test('merge conflict, resolve using theirs, commit merge', async () => {
    sh(repo, 'checkout', '-q', '-b', 'c1');
    write(repo, 'README.md', 'c1 version\n');
    sh(repo, 'commit', '-qam', 'c1 change');
    sh(repo, 'checkout', '-q', 'main');
    write(repo, 'README.md', 'main version\n');
    sh(repo, 'commit', '-qam', 'main change');
    const r = await srv.post(`/api/r/${id}/merge`, { ref: 'c1' });
    assert.equal(r.conflicts, true);
    let st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.state, 'merge');
    assert.ok(st.mergeMsg.startsWith("Merge branch 'c1'"));
    assert.equal(st.files.find((f) => f.path === 'README.md').conflicted, true);
    const conflict = await srv.get(`/api/r/${id}/conflict?path=README.md`);
    assert.equal(conflict.ours, 'main version\n');
    assert.equal(conflict.theirs, 'c1 version\n');
    assert.match(conflict.working, /<<<<<<< HEAD/);
    // commit is refused while conflicts exist
    const fail = await srv.call('POST', `/api/r/${id}/operation`, { action: 'continue' });
    assert.equal(fail.data.conflicts, true);
    await srv.post(`/api/r/${id}/resolve`, { paths: ['README.md'], side: 'theirs' });
    st = await srv.get(`/api/r/${id}/status`);
    assert.ok(!st.files.some((f) => f.conflicted));
    await srv.post(`/api/r/${id}/operation`, { action: 'continue' });
    st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.state, null);
    assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'c1 version\n');
  });

  test('merge conflict resolved with the editor, and merge abort', async () => {
    sh(repo, 'checkout', '-q', '-b', 'c2');
    write(repo, 'README.md', 'c2\n');
    sh(repo, 'commit', '-qam', 'c2');
    sh(repo, 'checkout', '-q', 'main');
    write(repo, 'README.md', 'main2\n');
    sh(repo, 'commit', '-qam', 'main2');
    const head = sh(repo, 'rev-parse', 'HEAD');
    await srv.post(`/api/r/${id}/merge`, { ref: 'c2' });
    await srv.post(`/api/r/${id}/operation`, { action: 'abort' });
    assert.equal(sh(repo, 'rev-parse', 'HEAD'), head);
    assert.equal((await srv.get(`/api/r/${id}/status`)).state, null);
    await srv.post(`/api/r/${id}/merge`, { ref: 'c2' });
    await srv.post(`/api/r/${id}/write-file`, { path: 'README.md', content: 'combined\n', stage: true });
    await srv.post(`/api/r/${id}/operation`, { action: 'continue', message: 'Custom merge message' });
    assert.equal(sh(repo, 'log', '-1', '--format=%s'), 'Custom merge message');
    assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'combined\n');
  });

  test('rebase onto another branch', async () => {
    sh(repo, 'checkout', '-q', '-b', 'rb', 'v0.1.0');
    write(repo, 'rb.txt', 'rb\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-qm', 'rb work');
    await srv.post(`/api/r/${id}/rebase`, { onto: 'main' });
    assert.equal(sh(repo, 'rev-parse', 'HEAD~1'), sh(repo, 'rev-parse', 'main'));
    sh(repo, 'checkout', '-q', 'main');
  });

  test('rebase with conflict, then abort', async () => {
    sh(repo, 'checkout', '-q', '-b', 'rbc', 'HEAD~1');
    write(repo, 'README.md', 'rbc\n');
    sh(repo, 'commit', '-qam', 'rbc');
    const r = await srv.post(`/api/r/${id}/rebase`, { onto: 'main' });
    assert.equal(r.conflicts, true);
    assert.equal((await srv.get(`/api/r/${id}/status`)).state, 'rebase');
    await srv.post(`/api/r/${id}/operation`, { action: 'abort' });
    assert.equal(cur(), 'rbc');
    sh(repo, 'checkout', '-q', 'main');
  });

  test('interactive rebase: reorder, reword, squash, drop', async () => {
    sh(repo, 'checkout', '-q', '-b', 'ir');
    const base = sh(repo, 'rev-parse', 'HEAD');
    const mk = (n) => {
      write(repo, `ir${n}.txt`, `${n}\n`);
      sh(repo, 'add', '.');
      sh(repo, 'commit', '-qm', `ir ${n}`);
      return sh(repo, 'rev-parse', 'HEAD');
    };
    const [a, b, c, d] = [mk(1), mk(2), mk(3), mk(4)];
    write(repo, 'dirty.txt', 'local change kept by autostash\n');
    sh(repo, 'add', 'dirty.txt');
    await srv.post(`/api/r/${id}/rebase-interactive`, {
      base,
      autostash: true,
      todo: [
        { action: 'pick', sha: c },
        { action: 'reword', sha: a, message: 'ir one (reworded)' },
        { action: 'squash', sha: b },
        { action: 'drop', sha: d },
      ],
    });
    const subjects = sh(repo, 'log', '--format=%s', `${base}..HEAD`).split('\n');
    assert.deepEqual(subjects, ['ir one (reworded)', 'ir 3']);
    const squashed = sh(repo, 'log', '-1', '--format=%B');
    assert.match(squashed, /ir one \(reworded\)/);
    assert.match(squashed, /ir 2/);
    assert.ok(!fs.existsSync(path.join(repo, 'ir4.txt')), 'dropped commit is gone');
    assert.ok(fs.existsSync(path.join(repo, 'dirty.txt')), 'local changes restored');
    sh(repo, 'reset', '-q', '--hard');
    sh(repo, 'clean', '-fq');
    sh(repo, 'checkout', '-q', 'main');
  });

  test('cherry-pick, revert, reset', async () => {
    const before = sh(repo, 'rev-parse', 'HEAD');
    const exp = sh(repo, 'rev-parse', 'ir~1'); // the commit "ir 3" after the interactive rebase
    await srv.post(`/api/r/${id}/cherry-pick`, { shas: [exp] });
    assert.equal(sh(repo, 'log', '-1', '--format=%s'), 'ir 3');
    await srv.post(`/api/r/${id}/revert`, { sha: 'HEAD' });
    assert.match(sh(repo, 'log', '-1', '--format=%s'), /^Revert "ir 3"/);
    await srv.post(`/api/r/${id}/reset`, { ref: before, mode: 'soft' });
    assert.equal(sh(repo, 'rev-parse', 'HEAD'), before);
    let st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.files.length, 0, 'cherry-pick + revert cancel out');
    await srv.post(`/api/r/${id}/cherry-pick`, { shas: [exp] });
    await srv.post(`/api/r/${id}/reset`, { ref: before, mode: 'mixed' });
    st = await srv.get(`/api/r/${id}/status`);
    assert.ok(st.files.some((f) => f.untracked && f.path === 'ir3.txt'));
    await srv.post(`/api/r/${id}/reset`, { ref: before, mode: 'hard' });
    const bad = await srv.call('POST', `/api/r/${id}/reset`, { ref: before, mode: 'evil' });
    assert.equal(bad.status, 400);
  });

  test('revert a merge commit', async () => {
    const mergeSha = sh(repo, 'log', '--merges', '-1', '--format=%H');
    sh(repo, 'clean', '-fq');
    const r = await srv.post(`/api/r/${id}/revert`, { sha: mergeSha });
    assert.ok(r.ok);
    assert.match(sh(repo, 'log', '-1', '--format=%s'), /^Revert/);
  });

  test('checkout a file from a commit', async () => {
    const first = sh(repo, 'rev-list', '--max-parents=0', 'HEAD');
    await srv.post(`/api/r/${id}/checkout-file`, { path: 'README.md', rev: first });
    assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), '# Project\n\nHello world\n');
    sh(repo, 'reset', '-q', '--hard');
  });
});

describe('tags, remotes, sync', () => {
  let id;
  let repo;
  let remote;
  let otherId;
  let other;
  before(async () => {
    ({ repo, remote } = makeRepo());
    id = (await addRepo(repo)).id;
    other = path.join(tmpDir(), 'other');
    sh(path.dirname(other), 'clone', '-q', remote, other);
    sh(other, 'config', 'user.name', 'Other');
    sh(other, 'config', 'user.email', 'o@e.com');
    otherId = (await addRepo(other)).id;
  });

  test('lightweight and annotated tags, push and delete on remote', async () => {
    await srv.post(`/api/r/${id}/tag/create`, { name: 'light' });
    await srv.post(`/api/r/${id}/tag/create`, { name: 'v1.0', message: 'Release 1.0', ref: 'HEAD~1', push: true, remote: 'origin' });
    assert.equal(sh(remote, 'cat-file', '-t', 'v1.0'), 'tag');
    const dup = await srv.call('POST', `/api/r/${id}/tag/create`, { name: 'light' });
    assert.equal(dup.status, 400);
    await srv.post(`/api/r/${id}/tag/create`, { name: 'light', force: true, ref: 'HEAD~2' });
    await srv.post(`/api/r/${id}/tag/push`, { name: 'light', remote: 'origin' });
    assert.ok(sh(remote, 'tag').split('\n').includes('light'));
    await srv.post(`/api/r/${id}/tag/delete`, { name: 'v1.0', remote: 'origin' });
    assert.ok(!sh(remote, 'tag').split('\n').includes('v1.0'));
    assert.ok(!sh(repo, 'tag').split('\n').includes('v1.0'));
  });

  test('add, edit, remove remote', async () => {
    const second = path.join(tmpDir(), 'second.git');
    sh(path.dirname(second), 'init', '-q', '--bare', second);
    await srv.post(`/api/r/${id}/remote/add`, { name: 'backup', url: second, fetch: true });
    let r = await srv.get(`/api/r/${id}/refs`);
    assert.ok(r.remotes.some((x) => x.name === 'backup'));
    await srv.post(`/api/r/${id}/remote/edit`, { name: 'backup', newName: 'mirror', url: second });
    r = await srv.get(`/api/r/${id}/refs`);
    assert.ok(r.remotes.some((x) => x.name === 'mirror' && x.fetchUrl === second));
    await srv.post(`/api/r/${id}/remote/remove`, { name: 'mirror' });
    r = await srv.get(`/api/r/${id}/refs`);
    assert.deepEqual(r.remotes.map((x) => x.name), ['origin']);
  });

  test('push a new branch with tracking, commit-and-push', async () => {
    await srv.post(`/api/r/${id}/branch/create`, { name: 'shared', checkout: true });
    write(repo, 'shared.txt', 's\n');
    await srv.post(`/api/r/${id}/stage-all`);
    await srv.post(`/api/r/${id}/commit`, { message: 'shared work', push: true });
    assert.equal(sh(remote, 'log', '-1', '--format=%s', 'shared'), 'shared work');
    const st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.upstream, 'origin/shared', 'push sets upstream for a new branch');
    write(repo, 'shared.txt', 's2\n');
    await srv.post(`/api/r/${id}/stage-all`);
    await srv.post(`/api/r/${id}/commit`, { message: 'shared work 2' });
    let st2 = await srv.get(`/api/r/${id}/status`);
    assert.equal(st2.ahead, 1);
    await srv.post(`/api/r/${id}/push`, { remote: 'origin', branches: [{ local: 'shared', remote: 'shared' }] });
    st2 = await srv.get(`/api/r/${id}/status`);
    assert.equal(st2.ahead, 0);
    await srv.post(`/api/r/${id}/push`, { remote: 'origin', branches: [{ local: 'experiment', remote: 'exp-remote' }], setUpstream: true });
    assert.equal(sh(repo, 'rev-parse', '--abbrev-ref', 'experiment@{u}'), 'origin/exp-remote');
  });

  test('fetch, behind count, pull (merge and rebase)', async () => {
    await srv.post(`/api/r/${otherId}/fetch`, { prune: true });
    let refs = await srv.get(`/api/r/${otherId}/refs`);
    assert.ok(refs.remoteBranches.some((b) => b.name === 'origin/shared'));
    await srv.post(`/api/r/${otherId}/checkout-remote`, { remoteBranch: 'origin/shared', localName: 'shared' });
    assert.equal(sh(other, 'rev-parse', '--abbrev-ref', 'shared@{u}'), 'origin/shared');
    // New commit upstream
    write(repo, 'shared.txt', 's3\n');
    sh(repo, 'commit', '-qam', 'shared 3');
    sh(repo, 'push', '-q');
    await srv.post(`/api/r/${otherId}/fetch`, {});
    refs = await srv.get(`/api/r/${otherId}/refs`);
    assert.equal(refs.branches.find((b) => b.name === 'shared').behind, 1);
    await srv.post(`/api/r/${otherId}/pull`, { remote: 'origin', branch: 'shared' });
    assert.equal(sh(other, 'log', '-1', '--format=%s'), 'shared 3');
    // Diverged: local commit + remote commit, pull --rebase with local changes (autostash)
    write(other, 'other.txt', 'o\n');
    sh(other, 'add', '.');
    sh(other, 'commit', '-qm', 'other local');
    write(repo, 'shared.txt', 's4\n');
    sh(repo, 'commit', '-qam', 'shared 4');
    sh(repo, 'push', '-q');
    write(other, 'README.md', 'uncommitted edit\n');
    const r = await srv.post(`/api/r/${otherId}/pull`, { remote: 'origin', branch: 'shared', rebase: true, autostash: true });
    assert.ok(r.ok);
    assert.equal(sh(other, 'log', '-2', '--format=%s'), 'other local\nshared 4');
    assert.equal(fs.readFileSync(path.join(other, 'README.md'), 'utf8'), 'uncommitted edit\n', 'autostash restores local edits');
    sh(other, 'checkout', '-q', '--', 'README.md');
  });

  test('force push with lease, delete remote branch', async () => {
    sh(other, 'commit', '-q', '--amend', '-m', 'other local (amended)');
    const normal = await srv.call('POST', `/api/r/${otherId}/push`, { remote: 'origin', branches: [{ local: 'shared' }] });
    assert.ok(normal.status === 200, JSON.stringify(normal.data));
    sh(other, 'commit', '-q', '--amend', '-m', 'other local (amended again)');
    const rejected = await srv.call('POST', `/api/r/${otherId}/push`, { remote: 'origin', branches: [{ local: 'shared' }] });
    assert.equal(rejected.status, 400);
    assert.match(rejected.data.error, /rejected/);
    await srv.post(`/api/r/${otherId}/push`, { remote: 'origin', branches: [{ local: 'shared' }], force: true });
    assert.equal(sh(remote, 'log', '-1', '--format=%s', 'shared'), 'other local (amended again)');
    await srv.post(`/api/r/${otherId}/branch/delete`, { name: 'origin/exp-remote', remote: true });
    assert.ok(!sh(remote, 'branch').includes('exp-remote'));
  });

  test('upstream tracking can be set and unset', async () => {
    await srv.post(`/api/r/${id}/branch/upstream`, { branch: 'main', upstream: null });
    assert.equal((await srv.get(`/api/r/${id}/refs`)).branches.find((b) => b.name === 'main').upstream, null);
    await srv.post(`/api/r/${id}/branch/upstream`, { branch: 'main', upstream: 'origin/main' });
    assert.equal((await srv.get(`/api/r/${id}/refs`)).branches.find((b) => b.name === 'main').upstream, 'origin/main');
  });

  test('network errors are reported, not hung', async () => {
    await srv.post(`/api/r/${id}/remote/add`, { name: 'broken', url: path.join(tmpDir(), 'missing.git') });
    const r = await srv.call('POST', `/api/r/${id}/fetch`, { remote: 'broken' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /does not appear to be a git repository|not found|Could not read/i);
  });
});

describe('stash', () => {
  let id;
  let repo;
  before(async () => {
    ({ repo } = makeRepo());
    id = (await addRepo(repo)).id;
  });

  test('save with untracked, list, show, apply, pop, drop, branch', async () => {
    const nothing = await srv.call('POST', `/api/r/${id}/stash/save`, {});
    assert.equal(nothing.status, 400);
    write(repo, 'README.md', 'stashed edit\n');
    write(repo, 'untracked.txt', 'u\n');
    await srv.post(`/api/r/${id}/stash/save`, { message: 'my stash', includeUntracked: true });
    let st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.files.length, 0);
    assert.equal(st.stashCount, 1);
    let refs = await srv.get(`/api/r/${id}/refs`);
    assert.equal(refs.stashes[0].ref, 'stash@{0}');
    assert.match(refs.stashes[0].message, /my stash/);
    const detail = await srv.get(`/api/r/${id}/commit/${refs.stashes[0].sha}?stash=1`);
    assert.deepEqual(detail.files.map((f) => `${f.status}:${f.path}`).sort(), ['?:untracked.txt', 'M:README.md']);
    const ud = await srv.get(`/api/r/${id}/commit-diff?sha=${refs.stashes[0].sha}&path=untracked.txt&untrackedFrom=${detail.files.find((f) => f.untrackedFrom).untrackedFrom}`);
    assert.equal(ud.files[0].hunks[0].lines[0].text, 'u');
    await srv.post(`/api/r/${id}/stash/apply`, { ref: 'stash@{0}' });
    st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.files.length, 2);
    assert.equal(st.stashCount, 1, 'apply keeps the stash');
    sh(repo, 'reset', '-q', '--hard');
    sh(repo, 'clean', '-fq');
    await srv.post(`/api/r/${id}/stash/apply`, { ref: 'stash@{0}', pop: true });
    st = await srv.get(`/api/r/${id}/status`);
    assert.equal(st.stashCount, 0, 'pop removes the stash');
    // stash selected paths only, keep index
    write(repo, 'src/app.js', 'changed\n');
    await srv.post(`/api/r/${id}/stash/save`, { paths: ['src/app.js'] });
    st = await srv.get(`/api/r/${id}/status`);
    assert.ok(!st.files.some((f) => f.path === 'src/app.js'));
    assert.ok(st.files.some((f) => f.path === 'README.md'));
    await srv.post(`/api/r/${id}/stash/branch`, { name: 'from-stash', ref: 'stash@{0}' });
    assert.equal(sh(repo, 'branch', '--show-current'), 'from-stash');
    sh(repo, 'stash', '-q');
    await srv.post(`/api/r/${id}/stash/drop`, { ref: 'stash@{0}' });
    assert.equal((await srv.get(`/api/r/${id}/refs`)).stashes.length, 0);
    const badRef = await srv.call('POST', `/api/r/${id}/stash/drop`, { ref: 'main' });
    assert.equal(badRef.status, 400);
  });

  test('stash pop with conflict is reported', async () => {
    sh(repo, 'checkout', '-q', 'main');
    write(repo, 'README.md', 'A\n');
    sh(repo, 'stash', '-q');
    write(repo, 'README.md', 'B\n');
    sh(repo, 'commit', '-qam', 'B');
    const r = await srv.post(`/api/r/${id}/stash/apply`, { ref: 'stash@{0}' });
    assert.equal(r.conflicts, true);
    sh(repo, 'reset', '-q', '--hard');
  });
});

describe('git-flow, config, terminal, submodules', () => {
  let id;
  let repo;
  before(async () => {
    ({ repo } = makeRepo());
    id = (await addRepo(repo)).id;
  });

  test('git-flow: init, feature start/finish, release start/finish', async () => {
    assert.equal((await srv.get(`/api/r/${id}/gitflow`)).initialized, false);
    const noInit = await srv.call('POST', `/api/r/${id}/gitflow/start`, { type: 'feature', name: 'x' });
    assert.equal(noInit.status, 400);
    await srv.post(`/api/r/${id}/gitflow/init`, { master: 'main', develop: 'develop' });
    const cfg = await srv.get(`/api/r/${id}/gitflow`);
    assert.equal(cfg.initialized, true);
    assert.equal(sh(repo, 'branch', '--show-current'), 'develop');
    const s = await srv.post(`/api/r/${id}/gitflow/start`, { type: 'feature', name: 'search' });
    assert.equal(s.branch, 'feature/search');
    write(repo, 'search.js', 's\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-qm', 'search feature');
    const f = await srv.post(`/api/r/${id}/gitflow/finish`, { type: 'feature', name: 'search' });
    assert.ok(f.steps.includes('delete feature/search'));
    assert.equal(sh(repo, 'branch', '--show-current'), 'develop');
    assert.ok(fs.existsSync(path.join(repo, 'search.js')));
    await srv.post(`/api/r/${id}/gitflow/start`, { type: 'release', name: '1.0.0' });
    await srv.post(`/api/r/${id}/gitflow/finish`, { type: 'release', name: '1.0.0' });
    assert.equal(sh(repo, 'cat-file', '-t', '1.0.0'), 'tag');
    assert.equal(sh(repo, 'show', 'main:search.js'), 's');
    assert.equal(sh(repo, 'branch', '--show-current'), 'develop');
    await srv.post(`/api/r/${id}/gitflow/start`, { type: 'hotfix', name: '1.0.1' });
    assert.equal(sh(repo, 'rev-parse', 'HEAD'), sh(repo, 'rev-parse', 'main'), 'hotfix starts from production');
    await srv.post(`/api/r/${id}/gitflow/finish`, { type: 'hotfix', name: '1.0.1', keepBranch: true });
    assert.ok(sh(repo, 'branch').includes('hotfix/1.0.1'));
  });

  test('repository user config', async () => {
    await srv.post(`/api/r/${id}/config`, { name: 'Repo Person', email: 'repo@example.com' });
    let c = await srv.get(`/api/r/${id}/config`);
    assert.equal(c.local.name, 'Repo Person');
    await srv.post(`/api/r/${id}/config`, { name: '', email: '' });
    c = await srv.get(`/api/r/${id}/config`);
    assert.equal(c.local.name, '');
  });

  test('terminal runs git without a shell', async () => {
    const r = await srv.post(`/api/r/${id}/terminal`, { command: 'git log -1 --format="%s and more"' });
    assert.equal(r.code, 0);
    assert.match(r.stdout, / and more\n$/);
    const inj = await srv.post(`/api/r/${id}/terminal`, { command: 'status; touch /tmp/gitkit-pwned' });
    assert.notEqual(inj.code, 0);
    assert.ok(!fs.existsSync('/tmp/gitkit-pwned'));
    const log = await srv.get(`/api/r/${id}/commands`);
    assert.ok(log.some((c) => c.args[0] === 'log'));
  });

  test('submodules are listed and updated', async () => {
    const lib = makeRepo().repo;
    sh(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'vendor/lib');
    sh(repo, 'commit', '-qm', 'add submodule');
    const r = await srv.get(`/api/r/${id}/refs`);
    assert.equal(r.submodules[0].path, 'vendor/lib');
    assert.equal(r.submodules[0].state, 'ok');
  });
});

describe('unit', () => {
  test('parseArgs tokenizes quotes', () => {
    assert.deepEqual(parseArgs(`git commit -m "hello world" --author='A B <a@b>' x\\ y ""`), ['git', 'commit', '-m', 'hello world', '--author=A B <a@b>', 'x y', '']);
    assert.throws(() => parseArgs('git "open'));
  });
  test('parseStatus handles renames and conflicts', () => {
    const raw = ['# branch.oid abc', '# branch.head main', '# branch.ab +2 -1', '2 R. N... 100644 100644 100644 a b R100 new name.txt', 'old.txt', 'u UU N... 100644 100644 100644 100644 a b c conflict.txt', '? un tracked.txt', ''].join('\0');
    const s = parseStatus(raw);
    assert.equal(s.ahead, 2);
    assert.equal(s.behind, 1);
    assert.deepEqual(s.files.map((f) => [f.path, f.origPath, f.conflicted]), [['new name.txt', 'old.txt', false], ['conflict.txt', null, true], ['un tracked.txt', null, false]]);
  });
  test('parseDiff handles no-newline markers and new files', () => {
    const d = parseDiff('diff --git a/x b/x\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/x\n@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file\n');
    assert.equal(d[0].status, 'added');
    assert.equal(d[0].hunks[0].lines.length, 3);
    assert.equal(d[0].hunks[0].lines[1].newNo, 2);
  });
  test('buildPatch: unselected lines become context or are dropped', () => {
    const [file] = parseDiff('diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n');
    const fwd = buildPatch(file, [{ hunk: file.hunks[0], selected: new Set([2]) }], false);
    assert.match(fwd, /@@ -1,3 \+1,4 @@\n a\n b\n\+B\n c\n$/);
    const rev = buildPatch(file, [{ hunk: file.hunks[0], selected: new Set([1]) }], true);
    assert.match(rev, /@@ -1,4 \+1,3 @@\n a\n-b\n B\n c\n$/);
    assert.equal(buildPatch(file, [{ hunk: file.hunks[0], selected: new Set() }], false), null);
  });
});

describe('regressions from the code review', () => {
  let id;
  let repo;
  before(async () => {
    ({ repo } = makeRepo());
    id = (await addRepo(repo)).id;
  });

  test('upper-case /API/ path still needs the X-GitKit header', async () => {
    const r = await srv.call('POST', `/API/r/${id}/stage-all`, null, {});
    assert.equal(r.status, 403);
    const g = await srv.call('GET', `/Api/r/${id}/status`, null, {});
    assert.equal(g.status, 403);
  });

  test('commit messages keep lines that start with #', async () => {
    write(repo, 'hash.txt', 'h\n');
    await srv.post(`/api/r/${id}/stage-all`);
    await srv.post(`/api/r/${id}/commit`, { message: '#42 fix login\n\n#body line' });
    assert.equal(sh(repo, 'log', '-1', '--format=%B'), '#42 fix login\n\n#body line');
  });

  test('control characters in a commit message cannot add fake history rows', async () => {
    write(repo, 'ctl.txt', 'c\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-qm', 'evil\x1esubject\x1fX\x1fHEAD -> fake');
    const log = await srv.get(`/api/r/${id}/log?limit=3`);
    assert.equal(log.commits[0].subject, 'evil\x1esubject\x1fX\x1fHEAD -> fake');
    assert.ok(log.commits.every((c) => /^[0-9a-f]{40}$/.test(c.sha)));
    assert.equal(log.commits[1].subject, '#42 fix login');
    const c = await srv.get(`/api/r/${id}/commit/${log.commits[0].sha}`);
    assert.equal(c.message, 'evil\x1esubject\x1fX\x1fHEAD -> fake');
    const refs = await srv.get(`/api/r/${id}/refs`);
    assert.equal(refs.branches.find((b) => b.current).subject, 'evil\x1esubject\x1fX\x1fHEAD -> fake');
  });

  test('writes through a symbolic link are refused', async () => {
    const outside = path.join(tmpDir(), 'outside.txt');
    fs.writeFileSync(outside, 'keep\n');
    fs.symlinkSync(outside, path.join(repo, '.gitignore'));
    const r = await srv.call('POST', `/api/r/${id}/ignore`, { pattern: 'x' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /symbolic link/);
    fs.symlinkSync(outside, path.join(repo, 'link.txt'));
    const w = await srv.call('POST', `/api/r/${id}/write-file`, { path: 'link.txt', content: 'pwned' });
    assert.equal(w.status, 400);
    const rd = await srv.call('GET', `/api/r/${id}/file?path=link.txt`);
    assert.notEqual(rd.status, 200);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'keep\n');
    fs.rmSync(path.join(repo, '.gitignore'));
    fs.rmSync(path.join(repo, 'link.txt'));
  });

  test('discard all on a staged rename restores the original file', async () => {
    sh(repo, 'mv', 'README.md', 'DOCS.md');
    let st = await srv.get(`/api/r/${id}/status`);
    const ren = st.files.find((f) => f.path === 'DOCS.md');
    assert.equal(ren.origPath, 'README.md');
    await srv.post(`/api/r/${id}/discard`, { paths: ['DOCS.md'], mode: 'all' });
    st = await srv.get(`/api/r/${id}/status`);
    assert.deepEqual(st.files, []);
    assert.ok(fs.existsSync(path.join(repo, 'README.md')));
    assert.ok(!fs.existsSync(path.join(repo, 'DOCS.md')));
  });

  test('non-ASCII file names keep their paths in diffs', async () => {
    write(repo, 'café.txt', 'x\n');
    const d = await srv.get(`/api/r/${id}/diff?path=${encodeURIComponent('café.txt')}&untracked=1`);
    assert.equal(d.files[0].newPath, 'café.txt');
    const st = await srv.get(`/api/r/${id}/status`);
    assert.ok(st.files.some((f) => f.path === 'café.txt'));
    fs.rmSync(path.join(repo, 'café.txt'));
  });

  test('partial lines next to "No newline at end of file" are refused, not corrupted', () => {
    const [file] = parseDiff('diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n-foo\n\\ No newline at end of file\n+foo\n+bar\n');
    const hunk = file.hunks[0];
    const bar = hunk.lines.findIndex((l) => l.text === 'bar');
    assert.throws(() => buildPatch(file, [{ hunk, selected: new Set([bar]) }], false), /no newline/);
    assert.ok(buildPatch(file, [{ hunk, selected: null }], false), 'whole hunk still works');
  });

  test('during a rebase "Mine" keeps the user\'s own commit', async () => {
    sh(repo, 'checkout', '-q', '-b', 'mywork', 'HEAD~1');
    write(repo, 'README.md', 'my version\n');
    sh(repo, 'commit', '-qam', 'mine');
    sh(repo, 'checkout', '-q', 'main');
    write(repo, 'README.md', 'upstream version\n');
    sh(repo, 'commit', '-qam', 'upstream');
    sh(repo, 'checkout', '-q', 'mywork');
    const r = await srv.post(`/api/r/${id}/rebase`, { onto: 'main' });
    assert.equal(r.conflicts, true);
    const c = await srv.get(`/api/r/${id}/conflict?path=README.md`);
    assert.equal(c.ours, 'my version\n');
    assert.equal(c.theirs, 'upstream version\n');
    await srv.post(`/api/r/${id}/resolve`, { paths: ['README.md'], side: 'ours' });
    await srv.post(`/api/r/${id}/operation`, { action: 'continue' });
    assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'my version\n');
    assert.equal((await srv.get(`/api/r/${id}/status`)).state, null);
  });
});
