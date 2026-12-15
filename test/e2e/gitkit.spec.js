// End-to-end tests: the real UI in Chromium, against real git repositories.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openFixture, unstaged, staged, fileItem, dialog, okDialog, uniqueName, waitIdle } from './helpers.js';
import { makeRepo, tmpDir, sh, write } from '../fixtures.js';

test.describe('repository browser', () => {
  test('add an existing repository with the folder picker', async ({ page }) => {
    const name = uniqueName('picked');
    const { repo } = makeRepo(tmpDir(), name);
    await page.goto('/');
    await page.getByTestId('home-add').click();
    await page.getByTestId('picker-path').fill(repo);
    await page.getByTestId('picker-path').press('Enter');
    await page.getByTestId('picker-ok').click();
    await expect(page.getByTestId(`tab-${name}`)).toBeVisible();
    await expect(page.getByTestId('current-branch')).toHaveText(/main/);
    // the bookmark is listed on the home tab
    await page.getByTestId('tab-home').click();
    await expect(page.getByTestId(`repo-card-${name}`)).toBeVisible();
    // tabs are restored after reload
    await page.reload();
    await expect(page.getByTestId(`tab-${name}`)).toBeVisible();
  });

  test('picker refuses a folder that is not a repository', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('home-add').click();
    await page.getByTestId('picker-path').fill(tmpDir());
    await page.getByTestId('picker-path').press('Enter');
    await page.getByTestId('picker-ok').click();
    await expect(page.locator('.toast-error', { hasText: 'not a Git repository' }).first()).toBeVisible();
  });

  test('clone a repository', async ({ page }) => {
    const { remote } = makeRepo(tmpDir(), uniqueName());
    const parent = tmpDir();
    const name = uniqueName('clone');
    await page.goto('/');
    await page.getByTestId('home-clone').click();
    await page.getByTestId('clone-url').fill(remote);
    await page.getByTestId('clone-parent').fill(parent);
    await page.getByTestId('clone-name').fill(name);
    await okDialog(page);
    await expect(page.getByTestId(`tab-${name}`)).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('remote-origin')).toBeVisible();
    expect(fs.existsSync(path.join(parent, name, '.git'))).toBe(true);
  });

  test('create a new repository and make the first commit', async ({ page }) => {
    const parent = tmpDir();
    const name = uniqueName('new');
    await page.goto('/');
    await page.getByTestId('home-create').click();
    await page.getByTestId('create-parent').fill(parent);
    await page.getByTestId('create-name').fill(name);
    await okDialog(page);
    await expect(page.getByTestId(`tab-${name}`)).toBeVisible();
    const repo = path.join(parent, name);
    sh(repo, 'config', 'user.name', 'E2E');
    sh(repo, 'config', 'user.email', 'e2e@example.com');
    write(repo, 'hello.txt', 'hello\n');
    await page.keyboard.press('r');
    await expect(fileItem(unstaged(page), 'hello.txt')).toBeVisible();
    await page.getByTestId('stage-all').click();
    await expect(fileItem(staged(page), 'hello.txt')).toBeVisible();
    await page.getByTestId('commit-message').fill('First commit');
    await page.getByTestId('commit-btn').click();
    await expect(page.locator('.toast-success', { hasText: 'Committed' }).first()).toBeVisible();
    await page.getByTestId('nav-history').click();
    await expect(page.locator('.commit-row .subject', { hasText: 'First commit' })).toBeVisible();
  });
});

test.describe('file status and commit', () => {
  test('stage by checkbox, view diff, commit, see it in history', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => {
      write(repo, 'src/app.js', 'function main() {\n  return 2;\n}\n\nmodule.exports = main;\n');
      write(repo, 'notes.txt', 'notes\n');
    });
    await expect(fileItem(unstaged(page), 'app.js')).toBeVisible();
    await fileItem(unstaged(page), 'app.js').click();
    await expect(page.getByTestId('status-diff').locator('.dl.del')).toContainText('return 1;');
    await expect(page.getByTestId('status-diff').locator('.dl.add')).toContainText('return 2;');
    await fileItem(unstaged(page), 'app.js').locator('input[type=checkbox]').click();
    await expect(fileItem(staged(page), 'app.js')).toBeVisible();
    await expect(fileItem(unstaged(page), 'app.js')).toHaveCount(0);
    await page.getByTestId('commit-message').fill('Return two');
    await page.getByTestId('commit-message').press('ControlOrMeta+Enter');
    await expect(page.locator('.toast-success', { hasText: 'Committed' }).first()).toBeVisible();
    await expect(fileItem(staged(page), 'app.js')).toHaveCount(0);
    await expect(fileItem(unstaged(page), 'notes.txt')).toBeVisible();
    expect(sh(fx.repo, 'log', '-1', '--format=%s')).toBe('Return two');
    await page.getByTestId('nav-history').click();
    await expect(page.locator('.commit-row.workdir')).toContainText('Uncommitted changes (1)');
    await expect(page.locator('.commit-row.is-head')).toContainText('Return two');
  });

  test('stage selected lines, then unstage a hunk', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => {
      write(repo, 'README.md', '# Project\n\nHello world\nline A\nline B\n');
    });
    await fileItem(unstaged(page), 'README.md').click();
    const diff = page.getByTestId('status-diff');
    await diff.locator('.dl.add', { hasText: 'line A' }).click();
    await diff.getByTestId('stage-lines').click();
    await expect(fileItem(staged(page), 'README.md')).toBeVisible();
    await expect(fileItem(unstaged(page), 'README.md')).toBeVisible();
    expect(sh(fx.repo, 'diff', '--cached', '--unified=0').match(/^\+line.*$/gm)).toEqual(['+line A']);
    await fileItem(staged(page), 'README.md').click();
    await diff.getByTestId('unstage-hunk').click();
    await expect(fileItem(staged(page), 'README.md')).toHaveCount(0);
  });

  test('discard a hunk and a whole file, with confirmation', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => {
      write(repo, 'README.md', 'changed\n');
      write(repo, 'temp.txt', 'temp\n');
    });
    await fileItem(unstaged(page), 'README.md').click();
    await page.getByTestId('status-diff').getByTestId('discard-hunk').click();
    await page.getByTestId('confirm-ok').click();
    await expect(fileItem(unstaged(page), 'README.md')).toHaveCount(0);
    expect(fs.readFileSync(path.join(fx.repo, 'README.md'), 'utf8')).toContain('More docs.');
    await fileItem(unstaged(page), 'temp.txt').click({ button: 'right' });
    await page.getByTestId('menu-discard').click();
    await page.getByTestId('confirm-ok').click();
    await expect(fileItem(unstaged(page), 'temp.txt')).toHaveCount(0);
    expect(fs.existsSync(path.join(fx.repo, 'temp.txt'))).toBe(false);
  });

  test('amend the last commit', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => write(repo, 'extra.txt', 'x\n'));
    await page.getByTestId('stage-all').click();
    await page.getByTestId('opt-amend').check();
    await expect(page.getByTestId('commit-message')).toHaveValue("Merge branch 'feature/login'");
    await page.getByTestId('commit-message').fill('Merge with extra file');
    await page.getByTestId('commit-btn').click();
    // The last commit is already pushed, so GitKit warns before it rewrites it.
    await expect(dialog(page)).toContainText('Amend a pushed commit?');
    await page.getByTestId('confirm-ok').click();
    await expect(page.locator('.toast-success').first()).toBeVisible();
    expect(sh(fx.repo, 'log', '-1', '--format=%s')).toBe('Merge with extra file');
    expect(sh(fx.repo, 'show', '--name-only', '--format=', 'HEAD', '--', 'extra.txt')).toBe('extra.txt');
  });

  test('ignore a file from the context menu', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => write(repo, 'debug.log', 'x\n'));
    await fileItem(unstaged(page), 'debug.log').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Ignore…' }).click();
    await dialog(page).getByText('*.log').click();
    await okDialog(page);
    await expect(fileItem(unstaged(page), 'debug.log')).toHaveCount(0);
    await expect(fileItem(unstaged(page), '.gitignore')).toBeVisible();
    expect(fs.readFileSync(path.join(fx.repo, '.gitignore'), 'utf8')).toBe('*.log\n');
  });
});

test.describe('history and search', () => {
  test('graph, commit details, file diff, and jump to branch', async ({ page, request }) => {
    await openFixture(page, request);
    await page.getByTestId('nav-history').click();
    await expect(page.locator('.commit-rows .commit-row')).toHaveCount(6);
    await expect(page.locator('.commit-row .c-graph svg circle')).toHaveCount(6);
    await expect(page.locator('.ref-branch.current')).toContainText('main');
    await expect(page.locator('.ref-remote')).toContainText('origin/main');
    await expect(page.locator('.ref-tag')).toContainText('v0.1.0');
    await page.locator('.commit-row', { hasText: 'Add login feature' }).click();
    await expect(page.locator('.ci-subject')).toHaveText('Add login feature');
    await expect(page.locator('.commit-left .file-item')).toContainText('login.js');
    await expect(page.locator('.history-view .diff .dl.add')).toContainText('exports.login');
    await page.getByTestId('branch-experiment').click();
    await expect(page.locator('.commit-row.selected')).toContainText('Experimental change');
    await page.getByTestId('history-scope').selectOption('current');
    await expect(page.locator('.commit-rows .commit-row')).toHaveCount(5);
  });

  test('search commits by message and by file content', async ({ page, request }) => {
    await openFixture(page, request);
    await page.getByTestId('nav-search').click();
    await page.getByTestId('search-input').fill('readme');
    await page.getByTestId('search-input').press('Enter');
    await expect(page.locator('.history-view:visible .commit-rows .commit-row')).toHaveCount(1);
    await expect(page.locator('.history-view:visible .commit-rows .commit-row')).toContainText('Update README');
    await page.getByTestId('search-type').selectOption('content');
    await page.getByTestId('search-input').fill('exports.add');
    await page.getByTestId('search-go').click();
    await expect(page.locator('.history-view:visible .commit-rows .commit-row')).toContainText('Add util module');
  });

  test('tag, branch, cherry-pick and revert from the commit menu', async ({ page, request }) => {
    const fx = await openFixture(page, request);
    await page.getByTestId('nav-history').click();
    const row = page.locator('.commit-row', { hasText: 'Update README' });
    await row.click({ button: 'right' });
    await page.getByTestId('menu-tag').click();
    await page.getByTestId('tag-name').fill('docs-1');
    await okDialog(page);
    await expect(page.getByTestId('tag-docs-1')).toBeVisible();
    expect(sh(fx.repo, 'rev-parse', 'docs-1')).toBe(sh(fx.repo, 'rev-parse', 'HEAD^1'));
    await page.locator('.commit-row', { hasText: 'Experimental change' }).click({ button: 'right' });
    await page.getByTestId('menu-cherry-pick').click();
    await page.getByTestId('confirm-ok').click();
    await expect(page.locator('.toast-success', { hasText: 'Cherry-pick complete' })).toBeVisible();
    expect(sh(fx.repo, 'log', '-1', '--format=%s')).toBe('Experimental change');
    await expect(page.locator('.commit-row.is-head')).toContainText('Experimental change');
    await page.locator('.commit-row.is-head').click({ button: 'right' });
    await page.getByTestId('menu-revert').click();
    await page.getByTestId('confirm-ok').click();
    await expect(page.locator('.commit-row.is-head')).toContainText('Revert "Experimental change"');
    await page.locator('.commit-row', { hasText: 'Initial commit' }).click({ button: 'right' });
    await page.getByTestId('menu-branch').click();
    await page.getByTestId('branch-name').fill('from-root');
    await page.getByTestId('branch-checkout').uncheck();
    await okDialog(page);
    await expect(page.getByTestId('branch-from-root')).toBeVisible();
  });

  test('reset current branch (hard) from the commit menu', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => write(repo, 'README.md', 'dirty\n'));
    await page.getByTestId('nav-history').click();
    await page.locator('.commit-row', { hasText: 'Add util module' }).click({ button: 'right' });
    await page.getByTestId('menu-reset').click();
    await dialog(page).locator('input[value=hard]').check();
    await okDialog(page);
    await page.getByTestId('confirm-ok').click();
    await expect(page.locator('.commit-row.is-head')).toContainText('Add util module');
    expect(sh(fx.repo, 'status', '--porcelain')).toBe('');
  });

  test('interactive rebase: squash two commits', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => {
      for (const n of [1, 2]) {
        write(repo, `f${n}.txt`, `${n}\n`);
        sh(repo, 'add', '.');
        sh(repo, 'commit', '-qm', `step ${n}`);
      }
    });
    await page.getByTestId('nav-history').click();
    await page.locator('.commit-row', { hasText: "Merge branch 'feature/login'" }).click({ button: 'right' });
    await page.getByTestId('menu-irebase').click();
    await page.getByTestId('irebase-action-1').selectOption('squash');
    await okDialog(page);
    await expect(page.locator('.toast-success', { hasText: 'Rebase complete' }).first()).toBeVisible();
    expect(sh(fx.repo, 'log', '-1', '--format=%s')).toBe('step 1');
    expect(sh(fx.repo, 'log', '-1', '--format=%B')).toContain('step 2');
    expect(sh(fx.repo, 'rev-parse', 'HEAD~1')).toBe(sh(fx.repo, 'rev-parse', 'origin/main'));
  });

  test('file log and blame dialogs', async ({ page, request }) => {
    await openFixture(page, request, ({ repo }) => write(repo, 'README.md', '# Project\n\nHello world\n\nMore docs.\nNew\n'));
    await fileItem(unstaged(page), 'README.md').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Log selected file…' }).click();
    await expect(dialog(page).locator('.filelog-row')).toHaveCount(2);
    await expect(dialog(page).locator('.diff .dl.add').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await fileItem(unstaged(page), 'README.md').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Blame selected file…' }).click();
    await expect(dialog(page).locator('.blame-row')).toHaveCount(6);
    await expect(dialog(page).locator('.blame-row').last()).toContainText('Not committed');
  });
});

test.describe('branches and merging', () => {
  test('create a branch, commit, switch back, merge it', async ({ page, request }) => {
    const fx = await openFixture(page, request);
    await page.getByTestId('tb-branch').click();
    await page.getByTestId('branch-name').fill('feature/ui');
    await okDialog(page);
    await expect(page.getByTestId('current-branch')).toHaveText(/feature\/ui/);
    write(fx.repo, 'ui.txt', 'ui\n');
    await page.keyboard.press('r');
    await page.getByTestId('stage-all').click();
    await page.getByTestId('commit-message').fill('UI work');
    await page.getByTestId('commit-btn').click();
    await expect(page.locator('.toast-success').first()).toBeVisible();
    await page.getByTestId('branch-main').dblclick();
    await expect(page.getByTestId('current-branch')).toHaveText(/main/);
    await page.getByTestId('tb-merge').click();
    await page.getByTestId('merge-ref').selectOption('feature/ui');
    await okDialog(page);
    await expect(page.locator('.toast-success', { hasText: 'Merged feature/ui' }).first()).toBeVisible();
    expect(sh(fx.repo, 'log', '-1', '--format=%s')).toBe('UI work');
    await page.getByTestId('branch-feature/ui').click({ button: 'right' });
    await page.getByTestId('menu-delete').click();
    await okDialog(page);
    await expect(page.getByTestId('branch-feature/ui')).toHaveCount(0);
  });

  test('merge conflict: banner, resolve using theirs, commit merge', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => {
      sh(repo, 'checkout', '-q', '-b', 'other');
      write(repo, 'README.md', 'theirs\n');
      sh(repo, 'commit', '-qam', 'theirs');
      sh(repo, 'checkout', '-q', 'main');
      write(repo, 'README.md', 'mine\n');
      sh(repo, 'commit', '-qam', 'mine');
    });
    await page.getByTestId('branch-other').click({ button: 'right' });
    await page.getByTestId('menu-merge').click();
    await okDialog(page);
    await expect(page.locator('.banner')).toContainText('merge is in progress');
    await expect(fileItem(unstaged(page), 'README.md').locator('.st')).toHaveText('C');
    await fileItem(unstaged(page), 'README.md').click();
    await page.getByTestId('resolve-theirs').click();
    await expect(page.locator('.banner')).toContainText('No conflicts are left');
    await expect(page.getByTestId('commit-message')).toHaveValue(/Merge branch 'other'/);
    await page.getByTestId('commit-btn').click();
    await expect(page.locator('.banner')).toBeHidden();
    expect(fs.readFileSync(path.join(fx.repo, 'README.md'), 'utf8')).toBe('theirs\n');
    expect(sh(fx.repo, 'log', '-1', '--format=%P').split(' ')).toHaveLength(2);
  });

  test('merge conflict: edit the result in the merge editor', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => {
      sh(repo, 'checkout', '-q', '-b', 'other');
      write(repo, 'README.md', 'theirs\n');
      sh(repo, 'commit', '-qam', 'theirs');
      sh(repo, 'checkout', '-q', 'main');
      write(repo, 'README.md', 'mine\n');
      sh(repo, 'commit', '-qam', 'mine');
      try {
        sh(repo, 'merge', 'other');
      } catch {
        /* conflict expected */
      }
    });
    await fileItem(unstaged(page), 'README.md').click();
    await page.getByTestId('edit-merge').click();
    await page.getByTestId('merge-editor').fill('both\n');
    await page.getByTestId('merge-save').click();
    await expect(page.locator('.banner')).toContainText('No conflicts are left');
    await page.getByTestId('op-continue').click();
    await expect(page.locator('.banner')).toBeHidden();
    expect(fs.readFileSync(path.join(fx.repo, 'README.md'), 'utf8')).toBe('both\n');
  });

  test('checkout a remote branch from the sidebar', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => {
      sh(repo, 'push', '-q', 'origin', 'experiment:remote-only');
      sh(repo, 'fetch', '-q');
    });
    await page.getByTestId('remote-origin').click();
    await page.getByTestId('remote-branch-origin/remote-only').dblclick();
    await expect(page.getByTestId('local-name')).toHaveValue('remote-only');
    await okDialog(page);
    await expect(page.getByTestId('current-branch')).toHaveText(/remote-only/);
    expect(sh(fx.repo, 'rev-parse', '--abbrev-ref', 'remote-only@{u}')).toBe('origin/remote-only');
  });
});

test.describe('remotes and sync', () => {
  test('push a new branch, then pull a change made elsewhere', async ({ page, request }) => {
    const fx = await openFixture(page, request);
    // push a new local branch with tracking
    await page.getByTestId('branch-experiment').dblclick();
    await expect(page.getByTestId('current-branch')).toHaveText(/experiment/);
    await page.getByTestId('tb-push').click();
    await expect(page.getByTestId('push-check-experiment')).toBeChecked();
    await okDialog(page);
    await expect(page.locator('.toast-success', { hasText: 'Push complete' })).toBeVisible();
    expect(sh(fx.remote, 'log', '-1', '--format=%s', 'experiment')).toBe('Experimental change');
    expect(sh(fx.repo, 'rev-parse', '--abbrev-ref', 'experiment@{u}')).toBe('origin/experiment');
    // someone else pushes to main
    const other = path.join(tmpDir(), 'other');
    sh(path.dirname(other), 'clone', '-q', fx.remote, other);
    write(other, 'remote-change.txt', 'r\n');
    sh(other, 'add', '.');
    sh(other, 'commit', '-qm', 'Remote change');
    sh(other, 'push', '-q', 'origin', 'main');
    await page.getByTestId('branch-main').dblclick();
    await expect(page.getByTestId('current-branch')).toHaveText(/main/);
    await page.getByTestId('tb-fetch').click();
    await okDialog(page);
    await expect(page.getByTestId('tb-pull').locator('.tb-badge')).toHaveText('1');
    await page.getByTestId('tb-pull').click();
    await okDialog(page);
    await expect(page.locator('.toast-success', { hasText: 'Pull complete' })).toBeVisible();
    expect(sh(fx.repo, 'log', '-1', '--format=%s')).toBe('Remote change');
    await expect(page.getByTestId('tb-pull').locator('.tb-badge')).toBeHidden();
  });

  test('commit and push immediately', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => write(repo, 'pushed.txt', 'p\n'));
    await page.getByTestId('stage-all').click();
    await page.getByTestId('opt-push').check();
    await page.getByTestId('commit-message').fill('Pushed at once');
    await page.getByTestId('commit-btn').click();
    await expect(page.locator('.toast-success', { hasText: 'Committed and pushed' }).first()).toBeVisible();
    expect(sh(fx.remote, 'log', '-1', '--format=%s', 'main')).toBe('Pushed at once');
  });

  test('add a remote in repository settings', async ({ page, request }) => {
    const fx = await openFixture(page, request);
    const bare = path.join(tmpDir(), 'mirror.git');
    sh(path.dirname(bare), 'init', '-q', '--bare', bare);
    await page.getByTestId('tb-settings').click();
    await page.getByTestId('add-remote').click();
    await page.getByTestId('remote-name').fill('mirror');
    await page.getByTestId('remote-url').fill(bare);
    await okDialog(page);
    await expect(page.locator('.modal').last().getByRole('cell', { name: 'mirror', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('remote-mirror')).toBeVisible();
    expect(sh(fx.repo, 'remote')).toContain('mirror');
  });

  test('push failure shows a clear error', async ({ page, request }) => {
    await openFixture(page, request, ({ repo, remote }) => {
      const other = path.join(tmpDir(), 'other');
      sh(path.dirname(other), 'clone', '-q', remote, other);
      write(other, 'x.txt', 'x\n');
      sh(other, 'add', '.');
      sh(other, 'commit', '-qm', 'other');
      sh(other, 'push', '-q');
      write(repo, 'y.txt', 'y\n');
      sh(repo, 'add', '.');
      sh(repo, 'commit', '-qm', 'local');
    });
    await page.getByTestId('tb-push').click();
    await okDialog(page);
    await expect(page.locator('.toast-error', { hasText: 'rejected' }).first()).toBeVisible();
  });
});

test.describe('stash, tags, git-flow, terminal, settings', () => {
  test('stash changes, then apply and delete the stash', async ({ page, request }) => {
    const fx = await openFixture(page, request, ({ repo }) => {
      write(repo, 'README.md', 'work in progress\n');
      write(repo, 'wip.txt', 'wip\n');
    });
    await page.getByTestId('tb-stash').click();
    await page.getByTestId('stash-message').fill('half done');
    await okDialog(page);
    await expect(page.getByTestId('stash-stash@{0}')).toContainText('half done');
    await expect(unstaged(page).locator('.file-item')).toHaveCount(0);
    await page.getByTestId('stash-stash@{0}').click();
    await expect(dialog(page).locator('.file-item')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await page.getByTestId('stash-stash@{0}').click({ button: 'right' });
    await page.getByTestId('menu-apply').click();
    await page.getByTestId('stash-pop').check();
    await okDialog(page);
    await expect(fileItem(unstaged(page), 'wip.txt')).toBeVisible();
    await expect(page.getByTestId('stash-stash@{0}')).toHaveCount(0);
    expect(fs.readFileSync(path.join(fx.repo, 'README.md'), 'utf8')).toBe('work in progress\n');
  });

  test('create and delete a tag from the toolbar and sidebar', async ({ page, request }) => {
    const fx = await openFixture(page, request);
    await page.getByTestId('tb-tag').click();
    await page.getByTestId('tag-name').fill('v2.0');
    await dialog(page).locator('textarea[name=message]').fill('Version 2');
    await okDialog(page);
    await expect(page.getByTestId('tag-v2.0')).toBeVisible();
    expect(sh(fx.repo, 'cat-file', '-t', 'v2.0')).toBe('tag');
    await page.getByTestId('tag-v2.0').click({ button: 'right' });
    await page.getByTestId('menu-delete').click();
    await okDialog(page);
    await expect(page.getByTestId('tag-v2.0')).toHaveCount(0);
  });

  test('git-flow: initialize and start a feature', async ({ page, request }) => {
    const fx = await openFixture(page, request);
    await page.getByTestId('tb-flow').click();
    await okDialog(page);
    await expect(page.getByTestId('current-branch')).toHaveText(/develop/);
    await page.getByTestId('tb-flow').click();
    await dialog(page).getByRole('button', { name: 'Start feature' }).click();
    await page.getByTestId('flow-name').fill('cart');
    await okDialog(page);
    await expect(page.getByTestId('current-branch')).toHaveText(/feature\/cart/);
    write(fx.repo, 'cart.txt', 'c\n');
    sh(fx.repo, 'add', '.');
    sh(fx.repo, 'commit', '-qm', 'cart');
    await page.getByTestId('tb-flow').click();
    await dialog(page).getByRole('button', { name: 'Finish feature' }).click();
    await okDialog(page);
    await expect(page.getByTestId('current-branch')).toHaveText(/develop/);
    expect(sh(fx.repo, 'log', '-1', '--format=%s')).toBe("Merge branch 'feature/cart' into develop");
  });

  test('terminal runs git commands and the command log records actions', async ({ page, request }) => {
    await openFixture(page, request);
    await page.getByTestId('tb-terminal').click();
    await page.getByTestId('terminal-input').fill('log --oneline -2');
    await page.getByTestId('terminal-input').press('Enter');
    await expect(page.getByTestId('terminal-output')).toContainText("Merge branch 'feature/login'");
    await page.getByRole('tab', { name: 'Command log' }).click();
    await expect(page.getByTestId('command-log')).toContainText('git log --oneline -2');
  });

  test('repository settings: user name and .gitignore', async ({ page, request }) => {
    const fx = await openFixture(page, request);
    await page.getByTestId('tb-settings').click();
    await page.getByRole('tab', { name: 'Advanced' }).click();
    await page.getByTestId('cfg-name').fill('Repo Author');
    await page.getByTestId('settings-save').click();
    await expect(page.locator('.commit-user')).toContainText('Repo Author');
    expect(sh(fx.repo, 'config', '--local', 'user.name')).toBe('Repo Author');
    await page.getByTestId('tb-settings').click();
    await page.getByRole('tab', { name: '.gitignore' }).click();
    await page.getByTestId('gitignore-text').fill('dist/\n');
    await page.getByTestId('settings-save').click();
    await expect(fileItem(unstaged(page), '.gitignore')).toBeVisible();
  });

  test('theme toggle and keyboard shortcuts', async ({ page, request }) => {
    await openFixture(page, request);
    const before = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', before);
    await page.keyboard.press('Alt+2');
    await expect(page.locator('.history-view').first()).toBeVisible();
    await page.keyboard.press('Alt+1');
    await expect(page.locator('.status-view')).toBeVisible();
    await page.keyboard.press('b');
    await expect(page.getByTestId('branch-name')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal')).toHaveCount(0);
  });

  test('external changes are picked up automatically', async ({ page, request }) => {
    const fx = await openFixture(page, request);
    await expect(unstaged(page).locator('.file-item')).toHaveCount(0);
    write(fx.repo, 'outside.txt', 'made outside GitKit\n');
    await expect(fileItem(unstaged(page), 'outside.txt')).toBeVisible({ timeout: 10000 });
    await waitIdle(page);
  });
});
