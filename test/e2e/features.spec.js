// Browser tests for bisect, worktrees, signed commits, Git LFS and hosting links.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, expect, openFixture, unstaged, dialog, okDialog } from './helpers.js';
import { sh, write, tmpDir } from '../fixtures.js';

test('bisect finds the first bad commit from the History menu', async ({ page, request }) => {
  const fx = await openFixture(page, request, ({ repo }) => {
    for (let i = 1; i <= 5; i++) {
      write(repo, 'value.txt', i >= 3 ? `broken ${i}\n` : `ok ${i}\n`);
      sh(repo, 'add', '.');
      sh(repo, 'commit', '-qm', `step ${i}`);
    }
  });
  await page.getByTestId('nav-history').click();
  await page.locator('.commit-row', { hasText: "Merge branch 'feature/login'" }).click({ button: 'right' });
  await page.getByTestId('menu-bisect').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.locator('.banner')).toContainText('Bisect is running');
  for (let n = 0; n < 6; n++) {
    if (await page.getByTestId('bisect-result').count()) break;
    const broken = fs.readFileSync(path.join(fx.repo, 'value.txt'), 'utf8').startsWith('broken');
    await page.getByTestId(broken ? 'bisect-bad' : 'bisect-good').click();
    // Wait until the action and its refresh are complete.
    await page.waitForFunction(() => !window.gitkit.activeView()._busyRun);
  }
  await expect(page.getByTestId('bisect-result')).toContainText('step 3');
  await okDialog(page);
  await expect(page.locator('.banner')).toBeHidden();
  await expect(page.locator('.repo:visible').getByTestId('current-branch')).toHaveText(/main/);
});

test('create a worktree, see it in the sidebar, open it, remove it', async ({ page, request }) => {
  const fx = await openFixture(page, request);
  const wt = path.join(tmpDir(), `${fx.name}-wt`);
  await page.getByTestId('tb-settings').click();
  await page.getByRole('tab', { name: 'Tools' }).click();
  await page.getByTestId('tool-worktree').click();
  await page.getByTestId('wt-branch').fill('hotfix-wt');
  await page.getByTestId('wt-path').fill(wt);
  await okDialog(page);
  await expect(page.getByTestId(`tab-${fx.name}-wt`)).toBeVisible();
  await expect(page.locator('.repo:visible').getByTestId('current-branch')).toHaveText(/hotfix-wt/);
  await page.getByTestId(`tab-${fx.name}`).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('r');
  await expect(page.locator('.repo:visible').getByTestId(`worktree-${fx.name}-wt`)).toBeVisible();
  await page.locator('.repo:visible').getByTestId(`worktree-${fx.name}-wt`).click({ button: 'right' });
  await page.getByTestId('menu-remove-worktree').click();
  await okDialog(page);
  await expect(page.locator('.repo:visible').getByTestId(`worktree-${fx.name}-wt`)).toHaveCount(0);
  expect(fs.existsSync(wt)).toBe(false);
});

test('signed commit shows a good signature in the commit details', async ({ page, request }) => {
  const keyDir = tmpDir();
  const key = path.join(keyDir, 'id_ed25519');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test@example.com', '-f', key]);
  fs.writeFileSync(path.join(keyDir, 'allowed'), `test@example.com ${fs.readFileSync(`${key}.pub`, 'utf8')}`);
  const fx = await openFixture(page, request, ({ repo }) => {
    sh(repo, 'config', 'gpg.ssh.allowedSignersFile', path.join(keyDir, 'allowed'));
    write(repo, 'signed.txt', 's\n');
  });
  await page.getByTestId('tb-settings').click();
  await page.getByRole('tab', { name: 'Advanced' }).click();
  await page.getByTestId('cfg-sign-format').selectOption('ssh');
  await page.getByTestId('cfg-sign-key').fill(`${key}.pub`);
  await page.getByTestId('cfg-sign-all').check();
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('opt-sign')).toBeChecked();
  await page.getByTestId('stage-all').click();
  await page.getByTestId('commit-message').fill('Signed from the UI');
  await page.getByTestId('commit-btn').click();
  await expect(page.locator('.toast-success', { hasText: 'Committed' }).first()).toBeVisible();
  await page.getByTestId('nav-history').click();
  await page.locator('.commit-row.is-head').click();
  await expect(page.getByTestId('commit-signature')).toContainText('Good signature');
  expect(sh(fx.repo, 'log', '-1', '--format=%G?')).toBe('G');
});

test('Git LFS dialog explains when git-lfs is missing', async ({ page, request }) => {
  let installed = true;
  try {
    execFileSync('git', ['lfs', 'version'], { stdio: 'ignore' });
  } catch {
    installed = false;
  }
  await openFixture(page, request);
  await page.getByTestId('tb-settings').click();
  await page.getByRole('tab', { name: 'Tools' }).click();
  await page.getByTestId('tool-lfs').click();
  if (installed) await expect(dialog(page)).toContainText('Tracked patterns');
  else await expect(page.getByTestId('lfs-missing')).toContainText('not installed');
});

test('create pull request opens the GitHub compare page', async ({ page, request, context }) => {
  await openFixture(page, request, ({ repo }) => {
    // Point "origin" at GitHub (no network is used), keep the tracking branch.
    sh(repo, 'remote', 'set-url', 'origin', 'git@github.com:acme/webshop.git');
  });
  await page.getByTestId('branch-main').click({ button: 'right' });
  const popup = context.waitForEvent('page');
  await page.getByTestId('menu-pr').click();
  const p = await popup;
  expect(p.url()).toContain('github.com/acme/webshop/compare/main');
  await p.close();
  await expect(unstaged(page).locator('.file-item')).toHaveCount(0);
});
