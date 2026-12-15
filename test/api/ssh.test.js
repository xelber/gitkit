// Push and pull over real SSH. Needs an SSH server; skipped unless these are set:
//   GITKIT_SSH_PORT, GITKIT_SSH_USER, GITKIT_SSH_KEY (private key), GITKIT_SSH_KNOWN (known_hosts file to use)
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startServer } from './helpers.js';
import { makeRepo, sh, write, tmpDir } from '../fixtures.js';

const { GITKIT_SSH_PORT: port, GITKIT_SSH_USER: user, GITKIT_SSH_KEY: key, GITKIT_SSH_KNOWN: known } = process.env;
const enabled = !!(port && user && key && known);

describe('push and pull over SSH with a real key', { skip: !enabled && 'set GITKIT_SSH_* to run' }, () => {
  let srv;
  let saved;
  let url;
  before(async () => {
    saved = process.env.GIT_SSH_COMMAND;
    srv = await startServer();
    const { remote } = makeRepo(tmpDir(), 'sshproj');
    url = `ssh://${user}@127.0.0.1:${port}${remote}`;
  });
  after(async () => {
    if (saved === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = saved;
    await srv.close();
  });

  test('without a usable key: a clear error, and no hang', async () => {
    process.env.GIT_SSH_COMMAND = `ssh -F /dev/null -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o UserKnownHostsFile=${known} -o StrictHostKeyChecking=accept-new`;
    const started = Date.now();
    const r = await srv.call('POST', '/api/repos/clone', { url, path: path.join(tmpDir(), 'nokey') });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Permission denied|Could not read from remote/);
    assert.ok(Date.now() - started < 15000);
  });

  test('with the key: clone, commit and push, fetch and pull', async () => {
    process.env.GIT_SSH_COMMAND = `ssh -F /dev/null -i ${key} -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile=${known} -o StrictHostKeyChecking=accept-new`;
    const a = path.join(tmpDir(), 'ssh-a');
    const ra = await srv.post('/api/repos/clone', { url, path: a });
    write(a, 'ssh.txt', 'over ssh\n');
    await srv.post(`/api/r/${ra.id}/stage-all`);
    await srv.post(`/api/r/${ra.id}/commit`, { message: 'Pushed over SSH', push: true });
    const b = path.join(tmpDir(), 'ssh-b');
    const rb = await srv.post('/api/repos/clone', { url, path: b });
    assert.equal(sh(b, 'log', '-1', '--format=%s'), 'Pushed over SSH');
    write(b, 'second.txt', 'b\n');
    await srv.post(`/api/r/${rb.id}/stage-all`);
    await srv.post(`/api/r/${rb.id}/commit`, { message: 'Second over SSH', push: true });
    await srv.post(`/api/r/${ra.id}/fetch`, {});
    assert.equal((await srv.get(`/api/r/${ra.id}/status`)).behind, 1);
    await srv.post(`/api/r/${ra.id}/pull`, { remote: 'origin', branch: 'main', rebase: true });
    assert.equal(sh(a, 'log', '-1', '--format=%s'), 'Second over SSH');
  });
});
