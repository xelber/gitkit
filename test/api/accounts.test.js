// Hosting accounts: token check, repository list, clone and push with the account's token (GIT_ASKPASS).
// Uses a mock GitHub API and a real git HTTP server that needs the token.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { startServer, startGitHttp } from './helpers.js';
import { makeRepo, sh, write, tmpDir } from '../fixtures.js';

const TOKEN = 'ghp_testtoken123';

describe('hosting accounts', () => {
  let srv;
  let gitHttp;
  let apiSrv;
  let apiUrl;
  let gitHost;
  let remotePath;
  const savedGlobal = process.env.GIT_CONFIG_GLOBAL;
  before(async () => {
    // No credential helper at all: the only way to log in is the account token.
    const empty = path.join(tmpDir(), 'gitconfig');
    fs.writeFileSync(empty, '[user]\n\tname = Alice\n\temail = alice@example.com\n');
    process.env.GIT_CONFIG_GLOBAL = empty;
    srv = await startServer();
    const { root, remote } = makeRepo(tmpDir(), 'acctproj');
    remotePath = remote;
    sh(remote, 'config', 'http.receivepack', 'true');
    gitHttp = await startGitHttp(root, { user: 'x-access-token', pass: TOKEN });
    gitHost = `127.0.0.1:${gitHttp.address().port}`;
    apiSrv = http.createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end('{"message":"Bad credentials"}');
      }
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/user') return res.end(JSON.stringify({ login: 'alice' }));
      if (req.url.startsWith('/user/repos')) {
        return res.end(JSON.stringify([
          { name: 'remote', full_name: 'alice/remote', description: 'Private test repo', private: true, clone_url: `http://${gitHost}/remote.git`, ssh_url: `git@${gitHost}:alice/remote.git`, html_url: `http://${gitHost}/alice/remote`, updated_at: '2026-12-15T00:00:00Z' },
        ]));
      }
      res.writeHead(404);
      res.end('{}');
    });
    await new Promise((r) => apiSrv.listen(0, '127.0.0.1', r));
    apiUrl = `http://127.0.0.1:${apiSrv.address().port}`;
  });
  after(async () => {
    gitHttp.close();
    apiSrv.close();
    await srv.close();
    if (savedGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = savedGlobal;
  });

  test('without an account the private repository cannot be cloned', async () => {
    const r = await srv.call('POST', '/api/repos/clone', { url: `http://${gitHost}/remote.git`, path: path.join(tmpDir(), 'noacct') });
    assert.equal(r.status, 400);
  });

  test('a wrong token is refused when the account is added', async () => {
    const r = await srv.call('POST', '/api/accounts', { kind: 'github', token: 'wrong', api: apiUrl, host: gitHost });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /refused the login/);
    assert.deepEqual(await srv.get('/api/accounts'), []);
  });

  test('add account, list repositories, clone and push with the token, remove account', async () => {
    const a = await srv.post('/api/accounts', { kind: 'github', token: TOKEN, api: apiUrl, host: gitHost });
    assert.equal(a.login, 'alice');
    assert.equal(a.token, undefined, 'the token is never sent to the browser');
    const listed = await srv.get('/api/accounts');
    assert.ok(!JSON.stringify(listed).includes(TOKEN));
    const repos = await srv.get(`/api/accounts/${a.id}/repos`);
    assert.equal(repos[0].fullName, 'alice/remote');
    assert.equal(repos[0].private, true);
    const dest = path.join(tmpDir(), 'acctclone');
    const repo = await srv.post('/api/repos/clone', { url: repos[0].https, path: dest });
    assert.ok(fs.existsSync(path.join(dest, 'README.md')));
    write(dest, 'acct.txt', 'pushed with the account token\n');
    await srv.post(`/api/r/${repo.id}/stage-all`);
    await srv.post(`/api/r/${repo.id}/commit`, { message: 'Pushed with account', push: true });
    assert.equal(sh(remotePath, 'log', '-1', '--format=%s', 'main'), 'Pushed with account');
    await srv.post(`/api/r/${repo.id}/fetch`, {});
    assert.ok(!fs.readFileSync(path.join(dest, '.git', 'config'), 'utf8').includes(TOKEN), 'token not written into the repository');
    // The data file holds the token, so it is readable only by the owner.
    const storeFile = path.join(srv.home, 'store.json');
    assert.equal(fs.statSync(storeFile).mode & 0o777, 0o600);
    await srv.call('DELETE', `/api/accounts/${a.id}`);
    const after2 = await srv.call('POST', `/api/r/${repo.id}/fetch`, {});
    assert.equal(after2.status, 400, 'without the account, fetch needs a login again');
  });
});
