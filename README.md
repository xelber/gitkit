# GitKit

GitKit is a Git client that runs in your web browser. It has the same feature set as SourceTree.
A small Node.js server runs `git` on your computer. The browser shows the result.

![GitKit history view with the commit graph](docs/screenshots/03-history.png)

## How it works

### 1. Open your repositories

Start GitKit and open http://127.0.0.1:7420. Click **Add** to open a folder that uses Git, **Clone** to copy one from a URL, or **Create** to start a new one. Each repository opens in its own tab.

![Repository list](docs/screenshots/01-repositories.png)

### 2. Stage and commit

**File status** shows your changes. Tick a file to stage it, or click single lines in the diff and click **Stage lines**. Type a message and click **Commit** (or press Ctrl/Cmd+Enter). Tick **Push changes immediately** to push in the same step.

![File status with one line selected](docs/screenshots/02-file-status.png)

### 3. Read the history

**History** shows all branches as a graph, with branch, remote and tag labels. Click a commit to see its files and diff.

Right-click a commit for more actions: checkout, merge, rebase, new branch or tag, cherry-pick, revert, reset, interactive rebase, bisect and create patch.

![Commit menu](docs/screenshots/04-commit-menu.png)

### 4. Pull and push

Use **Pull**, **Push** and **Fetch** in the toolbar. The badges show how many commits are waiting. In the Push dialog you choose the branches, the remote branch names and tracking.

![Push dialog](docs/screenshots/05-push.png)

### 5. Stash your work

Click **Stash** to put changes away. Click a stash in the sidebar to see it, then apply or delete it.

![Stash view](docs/screenshots/06-stash.png)

### 6. Search

**Search** finds commits by message, file content, author, path or SHA.

![Search](docs/screenshots/07-search.png)

### 7. Resolve conflicts

When a merge, rebase or cherry-pick stops, a banner tells you what to do. Click **Resolve using Mine** or **Resolve using Theirs**, or **Edit result…** to combine both versions. Then click **Commit merge** (or **Continue**).

![Merge conflict](docs/screenshots/08-conflict.png)

![Merge editor](docs/screenshots/09-merge-editor.png)

### Dark theme

Click the sun icon at the top right to switch between light and dark.

![Dark theme](docs/screenshots/10-dark-theme.png)

The screenshots use a demo repository. To make them again after a UI change, run `npm run screenshots`.

## Requirements

- Node.js 20 or later
- Git 2.30 or later

## Install and start

```bash
npm install
npm start            # opens on http://127.0.0.1:7420
npm start -- --open  # also opens your browser
```

Options:

| Option | Default | Meaning |
|---|---|---|
| `--port` | `7420` (or `$PORT`) | Port for the web server |
| `--host` | `127.0.0.1` | Network interface. Keep it local (see Security). |
| `--data` | `~/.gitkit` (or `$GITKIT_HOME`) | Folder for bookmarks and settings |
| `--open` | off | Open the browser after start |

## Features

| Area | What you can do |
|---|---|
| Repositories | Add an existing repository (folder browser), clone (branch, depth, submodules), create (normal or bare), scan a folder for repositories, rename and remove bookmarks, open many repositories in tabs. Tabs are kept after a reload. |
| File status | Staged and unstaged lists. Stage or unstage files (checkbox, double-click, Space, multi-select). Stage, unstage or discard a **hunk** or **selected lines**. Discard files. Delete files, stop tracking, ignore (exact file, extension, folder; `.gitignore` or `.git/info/exclude`). Image diff. Context lines and "ignore whitespace". |
| Commit | Message box, amend (with warning for pushed commits), sign-off, bypass hooks, "push changes immediately". Ctrl/Cmd+Enter commits. |
| History | Commit graph with lanes and colours, branch / remote / tag badges, all branches or current branch, date or ancestor order, infinite scroll, jump to SHA/branch/tag, "Uncommitted changes" row. Commit details with changed files, +/- counts and diff. |
| Commit actions | Checkout (detached), merge, rebase onto, new branch, new tag, cherry-pick (one or many), revert, reset (soft / mixed / hard), interactive rebase (reorder, reword, squash, fixup, drop), create patch, copy SHA. |
| Search | By commit message, file content (`-S`), author, path or SHA, in all branches or current branch. |
| Branches | Create (from HEAD or any commit), checkout (double-click), checkout remote branch with tracking, rename, delete (force, and remote), track or untrack remote branch, merge (no-ff, squash, no-commit, log), rebase. |
| Remotes | Add, edit, remove. Fetch (all, prune, tags), pull (merge or rebase, autostash), push (choose branches, remote names, tracking, tags, force-with-lease), delete remote branches. Ahead / behind badges. Background fetch (optional). |
| Tags | Lightweight or annotated, at any commit, push, delete local and remote, move (force). |
| Stashes | Stash (message, keep staged, untracked, selected files), view, apply, pop, delete, branch from stash. |
| Conflicts | Banner for merge / rebase / cherry-pick / revert with Continue, Skip, Abort. Resolve using Mine or Theirs, mark resolved, or edit the result in the merge editor. |
| Git Flow | Built in (no extra tool). Initialize, start and finish feature, release and hotfix. Uses the git-flow AVH config keys. |
| Signed commits | Sign a commit with GPG, SSH or X.509 ("Sign commit" in the commit box, or "Sign all commits" in Settings → Advanced). Commit details show the signature status. |
| Git LFS | Track and untrack patterns, list LFS files, install hooks, fetch, pull, prune. Needs the `git-lfs` program; GitKit tells you when it is missing. |
| Worktrees | Create a worktree (new or existing branch), see all worktrees in the sidebar, open one in its own tab, remove, prune. |
| Bisect | Start from the History menu ("this commit was good, HEAD is bad"), mark each checked-out commit good / bad / skip in the banner, see the first bad commit. |
| GitHub, GitLab, Bitbucket | **Accounts** (home tab): add an account with a personal access token (Bitbucket: username + app password), also for self-hosted servers. **Remote repositories**: list your repositories and clone one. Push and pull to that host then use the account's token. "Create pull request…" on a branch, "Open on …" for a remote, branch or commit. |
| Other | File log (history of one file), blame, submodules (list, update, open, add), apply patch (`git apply` or `git am`), remove untracked files, terminal for any git command, command log of every git call, repository and global user settings, light and dark theme, keyboard shortcuts (press `?`). |

Changes made outside GitKit appear automatically (the app checks every 4 seconds by default).

## Keyboard shortcuts

`Alt+1/2/3` File status / History / Search · `c` commit message · `l` pull · `p` push · `f` fetch · `b` branch · `m` merge · `s` stash · `t` tag · `r` refresh · `` ` `` terminal · `?` help.

## Security

GitKit can run any `git` command on your computer. For that reason:

- The server listens on `127.0.0.1` only by default.
- It refuses requests with a foreign `Host` header. This stops DNS rebinding attacks.
- Every API call needs the `X-GitKit: 1` header. Other web sites cannot send it, so they cannot make changes (CSRF).
- Git runs without a shell. Arguments are never interpreted by a shell.
- File reads cannot leave the repository folder.

**Warning:** do not use `--host 0.0.0.0` on a network you do not trust. Anyone who can reach the port can use your Git and your credentials.

Credentials: GitKit uses your normal Git setup (credential helper, SSH agent). It never asks for a password. Git runs with `GIT_TERMINAL_PROMPT=0` and SSH with `BatchMode=yes`, so a missing credential gives an error and does not hang.

## Tests

```bash
npm test               # 78 API tests on real repositories (also push/pull through a password-protected HTTP git server)
npx playwright install chromium   # once
npm run test:e2e       # 36 browser tests (Playwright, Chromium)
npx playwright install firefox && npx playwright test --project=firefox   # the same 36 tests in Firefox

# Optional tests:
GITKIT_NET_TEST=1 node --test test/api/hosts.test.js   # real GitHub, GitLab, Bitbucket over HTTPS (needs internet)
GITKIT_SSH_PORT=22422 GITKIT_SSH_USER=$USER GITKIT_SSH_KEY=~/key GITKIT_SSH_KNOWN=/tmp/known \
  node --test test/api/ssh.test.js                      # push/pull over SSH (needs an SSH server)
```

## Project layout

```
bin/gitkit.js        launcher (CLI options)
server/accounts.js   GitHub / GitLab / Bitbucket accounts
server/askpass.sh    gives git an account token (GIT_ASKPASS)
server/app.js        HTTP API (Express)
server/git.js        git runner and output parsers
server/store.js      bookmarks and settings (JSON file)
public/              browser UI (plain JavaScript modules, no build step)
test/api/            API tests (node:test)
test/e2e/            browser tests (Playwright)
```

## Credentials

GitKit uses the credentials that git already has:

- **HTTPS:** a credential helper. On macOS: `git config --global credential.helper osxkeychain`. Sign in once with `git` in a terminal (for example `git fetch`), and GitKit can then use the saved login.
- **SSH:** your SSH agent. Load your key with `ssh-add`. A key with a passphrase must be in the agent, because GitKit cannot type a passphrase.

- **Accounts:** when a remote is on the host of a saved account, GitKit gives git the account's token for that one command (through `GIT_ASKPASS`). It turns off other credential helpers for that command, so the token is not copied into the Keychain or another store. Tokens are kept in `~/.gitkit/store.json` with owner-only permissions (`600`) and are never sent to the browser.

If git has no credential, the action stops with an error such as "Authentication failed". It does not wait for a password.
