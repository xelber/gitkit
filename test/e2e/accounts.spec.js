// Accounts in the UI: add a GitHub-type account, list its repositories, clone a private one with the token.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { test, expect, uniqueName, okDialog } from './helpers.js';
import { startGitHttp } from '../api/helpers.js';
import { makeRepo, sh, tmpDir } from '../fixtures.js';

const TOKEN = 'ghp_e2e_token_456';

test('add an account, list remote repositories, clone a private repository', async ({ page }) => {
  const { root, remote } = makeRepo(tmpDir(), uniqueName('private'));
  sh(remote, 'config', 'http.receivepack', 'true');
  const gitHttp = await startGitHttp(root, { user: 'x-access-token', pass: TOKEN });
  const gitHost = `127.0.0.1:${gitHttp.address().port}`;
  const apiSrv = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401);
      return res.end('{}');
    }
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/user') return res.end(JSON.stringify({ login: 'e2e-user' }));
    return res.end(JSON.stringify([{ name: 'remote', full_name: 'e2e-user/remote', description: 'Private', private: true, clone_url: `http://${gitHost}/remote.git`, ssh_url: '', html_url: '', updated_at: '' }]));
  });
  await new Promise((r) => apiSrv.listen(0, '127.0.0.1', r));
  try {
    await page.goto('/');
    await page.getByTestId('home-accounts').click();
    await page.getByTestId('account-add').click();
    await page.getByTestId('acc-token').fill(TOKEN);
    await page.getByTestId('acc-host').fill(gitHost);
    await page.getByTestId('acc-api').fill(`http://127.0.0.1:${apiSrv.address().port}`);
    await okDialog(page);
    await expect(page.getByTestId('account-list')).toContainText('e2e-user');
    await page.keyboard.press('Escape');
    await page.getByTestId('home-remote').click();
    await expect(page.getByTestId('remote-repo-list')).toContainText('e2e-user/remote');
    await page.getByTestId('clone-e2e-user/remote').click();
    await expect(page.getByTestId('clone-url')).toHaveValue(`http://${gitHost}/remote.git`);
    const parent = tmpDir();
    const name = uniqueName('acctclone');
    await page.getByTestId('clone-parent').fill(parent);
    await page.getByTestId('clone-name').fill(name);
    await okDialog(page);
    await expect(page.getByTestId(`tab-${name}`)).toBeVisible({ timeout: 20000 });
    expect(fs.existsSync(path.join(parent, name, 'README.md'))).toBe(true);
    // Remove the account again, so later tests start clean.
    await page.getByTestId('tab-home').click();
    await page.getByTestId('home-accounts').click();
    await page.locator('.modal').last().getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId('account-list')).toContainText('No accounts yet');
  } finally {
    gitHttp.close();
    apiSrv.close();
  }
});
