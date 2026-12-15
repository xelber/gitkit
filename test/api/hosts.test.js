// HTTPS against the real GitHub, GitLab and Bitbucket servers (public repositories, read only).
// Needs internet; skipped unless GITKIT_NET_TEST=1.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { startServer } from './helpers.js';
import { tmpDir } from '../fixtures.js';
import { hosting } from '../../public/js/hosting.js';

const HOSTS = [
  ['GitHub', 'https://github.com/octocat/Hello-World.git', 'github'],
  ['GitLab', 'https://gitlab.com/gitlab-org/gitlab-test.git', 'gitlab'],
  ['Bitbucket', 'https://bitbucket.org/tutorials/markdowndemo.git', 'bitbucket'],
];

describe('real hosting servers over HTTPS', { skip: process.env.GITKIT_NET_TEST !== '1' && 'set GITKIT_NET_TEST=1 to run' }, () => {
  let srv;
  const saved = process.env.GIT_CONFIG_GLOBAL;
  before(async () => {
    // Empty global config: the test never sends your own saved logins to these servers.
    const cfg = path.join(tmpDir(), 'gitconfig');
    fs.writeFileSync(cfg, '');
    process.env.GIT_CONFIG_GLOBAL = cfg;
    srv = await startServer();
  });
  after(async () => {
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved;
    await srv.close();
  });

  for (const [name, url, kind] of HOSTS) {
    test(`${name}: shallow clone, history, fetch, pull-request link`, { timeout: 120000 }, async () => {
      const dest = path.join(tmpDir(), `${kind}-clone`);
      const repo = await srv.post('/api/repos/clone', { url, path: dest, depth: 5, recurseSubmodules: false });
      const log = await srv.get(`/api/r/${repo.id}/log?limit=5`);
      assert.ok(log.commits.length >= 1);
      const refs = await srv.get(`/api/r/${repo.id}/refs`);
      assert.equal(refs.remotes[0].fetchUrl, url);
      await srv.post(`/api/r/${repo.id}/fetch`, { remote: 'origin' });
      const st = await srv.get(`/api/r/${repo.id}/status`);
      assert.equal(st.behind, 0);
      assert.equal(hosting(url).kind, kind);
      // Push without a login must fail fast with an auth error, not hang.
      const started = Date.now();
      const push = await srv.call('POST', `/api/r/${repo.id}/push`, { remote: 'origin', branches: [{ local: st.branch, remote: 'gitkit-should-not-exist' }] });
      assert.equal(push.status, 400);
      assert.ok(Date.now() - started < 30000);
    });
  }
});

describe('real hosting APIs refuse a wrong token with a clear message', { skip: process.env.GITKIT_NET_TEST !== '1' && 'set GITKIT_NET_TEST=1 to run' }, () => {
  let srv;
  before(async () => {
    srv = await startServer();
  });
  after(async () => srv.close());
  for (const [kind, extra] of [['github', {}], ['gitlab', {}], ['bitbucket', { username: 'gitkit-test-user' }]]) {
    test(`${kind}: wrong token is refused`, { timeout: 60000 }, async () => {
      const r = await srv.call('POST', '/api/accounts', { kind, token: 'gitkit-invalid-token-0000', ...extra });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /refused the login \((401|403)\)/);
      assert.deepEqual(await srv.get('/api/accounts'), []);
    });
  }
});
