// Dialogs and context menus for a RepoView. Mixed into RepoView.prototype.
import { h, clear, icon, modal, formDialog, confirmDialog, contextMenu, copyText, toast, showError, fmtDate, busy } from './ui.js';
import { CommitDetail } from './history.js';
import { renderDiff } from './diff.js';
import { hosting } from './hosting.js';

const short = (s) => (s || '').slice(0, 7);
const openUrl = (url) => window.open(url, '_blank', 'noopener');
const HOST_NAME = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket' };

export const actions = {
  /** Hosting links for a remote name (default: the main remote). */
  hostFor(remoteName) {
    const rm = (this.refs ? this.refs.remotes : []).find((r) => r.name === (remoteName || this.defaultRemote()));
    return rm ? hosting(rm.fetchUrl) : null;
  },

  // ---------- worktrees ----------
  async worktreeDialog(ref) {
    const sep = this.repo.path.includes('\\') ? '\\' : '/';
    const parent = this.repo.path.slice(0, this.repo.path.lastIndexOf(sep));
    const v = await formDialog({
      title: 'New worktree',
      okLabel: 'Create worktree',
      fields: [
        { type: 'info', value: 'A worktree is a second working folder for the same repository, with another branch checked out.' },
        { name: 'newBranch', label: 'New branch name (leave empty to check out an existing branch)', mono: true, testid: 'wt-branch' },
        { name: 'ref', label: 'Start from (branch, tag or commit)', value: ref || this.status.branch || 'HEAD', mono: true, testid: 'wt-ref' },
        { name: 'path', label: 'Folder', required: true, mono: true, value: `${parent}${sep}${this.repo.name}-wt`, testid: 'wt-path' },
        { name: 'open', label: 'Open the worktree in a new tab', type: 'checkbox', value: true },
      ],
    });
    if (!v) return;
    const r = await this.run('Create worktree', () => this.api.post('/worktree/add', { path: v.path.trim(), newBranch: v.newBranch.trim() || undefined, ref: v.ref.trim() || undefined }), { success: 'Worktree created' });
    if (r && v.open) await this.app.addAndOpen(r.path);
  },

  worktreeMenu(e, w) {
    contextMenu(e.clientX, e.clientY, [
      { label: 'Open in a new tab', disabled: w.current, action: () => this.app.addAndOpen(w.path) },
      { label: 'Copy path', action: () => copyText(w.path) },
      { separator: true },
      { label: 'Remove worktree…', danger: true, disabled: w.current || w.bare, testid: 'menu-remove-worktree', action: async () => {
        const v = await formDialog({ title: 'Remove worktree', okLabel: 'Remove', danger: true, fields: [
          { type: 'info', value: `Delete the folder ${w.path}? The branch is kept.` },
          { name: 'force', label: 'Remove even if it has uncommitted changes', type: 'checkbox' }] });
        if (v) this.run('Remove worktree', () => this.api.post('/worktree/remove', { path: w.path, force: v.force }), { success: 'Worktree removed' });
      } },
      { label: 'Prune stale worktrees', action: () => this.run('Prune worktrees', () => this.api.post('/worktree/prune'), { success: 'Done' }) },
    ]);
  },

  // ---------- bisect ----------
  async bisectStart(goodSha) {
    const ok = await this.confirmAsync('Start bisect?', h('div', null,
      h('p', null, `Bisect finds the commit that broke something. Commit ${short(goodSha)} is marked "good" (it worked). The current commit (HEAD) is marked "bad".`),
      h('p', null, 'GitKit then checks out commits in between. Test each one and click "good" or "bad".')), 'Start bisect');
    if (!ok) return;
    await this.run('Start bisect', () => this.api.post('/bisect/start', { good: goodSha, bad: 'HEAD' }), { success: 'Bisect started. Test the checked-out commit.' });
  },

  async bisectMark(verdict, ref) {
    const r = await this.run(`Mark ${verdict}`, () => this.api.post('/bisect/mark', { verdict, ref }));
    if (r && r.firstBad) {
      const done = await modal({
        title: 'Bisect finished',
        body: h('div', { class: 'confirm-text' }, h('p', null, 'The first bad commit is:'), h('pre', { class: 'mono', 'data-testid': 'bisect-result' }, r.output.split('\n').slice(0, 8).join('\n'))),
        buttons: [{ label: 'Keep bisect open', value: false }, { label: 'Stop bisect and go back', primary: true, value: true, testid: 'dialog-ok' }],
      });
      if (done) await this.run('Stop bisect', () => this.api.post('/bisect/reset'), { success: 'Bisect stopped' });
      this.history.jumpTo(r.firstBad);
    }
  },

  // ---------- Git LFS ----------
  async lfsDialog() {
    let info;
    try {
      info = await this.api.get('/lfs');
    } catch (e) {
      return showError(e);
    }
    if (!info.available) {
      await modal({ title: 'Git LFS', width: 520, body: h('div', { class: 'confirm-text', 'data-testid': 'lfs-missing' },
        h('p', null, 'Git LFS is not installed on the computer that runs GitKit.'),
        h('p', null, 'Git LFS keeps large files (images, videos, data) outside the normal history.'),
        h('p', null, 'Install it from https://git-lfs.com (macOS: brew install git-lfs), then open this dialog again.')), buttons: [{ label: 'Close', primary: true }] });
      return;
    }
    const pattern = h('input', { type: 'text', class: 'mono', placeholder: '*.psd', 'aria-label': 'Pattern' });
    const body = h('div', { class: 'form' },
      h('div', { class: 'form-info' }, info.version),
      h('div', { class: 'form-section' }, 'Tracked patterns'),
      info.patterns.length ? h('ul', { class: 'file-bullets' }, info.patterns.map((p) => h('li', null, p, ' ', h('button', { type: 'button', class: 'btn btn-sm', onclick: () => this.run('Untrack', () => this.api.post('/lfs/untrack', { pattern: p })).then(() => document.querySelector('.modal-overlay:last-child .modal-header .icon-btn').click()) }, 'Untrack')))) : h('p', { class: 'muted' }, 'No patterns yet.'),
      h('div', { class: 'picker-bar' }, pattern, h('button', { type: 'button', class: 'btn', onclick: async () => { if (pattern.value.trim()) { await this.run('Track', () => this.api.post('/lfs/track', { pattern: pattern.value.trim() }), { success: `Tracking ${pattern.value.trim()} with LFS` }); document.querySelector('.modal-overlay:last-child .modal-header .icon-btn').click(); } } }, 'Track pattern')),
      h('div', { class: 'form-section' }, `LFS files (${info.files.length})`),
      info.files.length ? h('ul', { class: 'file-bullets' }, info.files.slice(0, 200).map((f) => h('li', null, `${f.downloaded ? '●' : '○'} ${f.path}`))) : h('p', { class: 'muted' }, 'No LFS files.'),
      h('div', { class: 'tool-list' },
        h('button', { type: 'button', class: 'btn', onclick: () => this.run('LFS install', () => this.api.post('/lfs/install'), { success: 'LFS hooks installed' }) }, 'Install LFS hooks'),
        h('button', { type: 'button', class: 'btn', onclick: () => this.run('LFS fetch', () => this.api.post('/lfs/fetch'), { success: 'LFS fetch done' }) }, 'Fetch'),
        h('button', { type: 'button', class: 'btn', onclick: () => this.run('LFS pull', () => this.api.post('/lfs/pull'), { success: 'LFS pull done' }) }, 'Pull'),
        h('button', { type: 'button', class: 'btn', onclick: () => this.run('LFS prune', () => this.api.post('/lfs/prune'), { success: 'LFS prune done' }) }, 'Prune')));
    await modal({ title: 'Git LFS', width: 600, body, buttons: [{ label: 'Close', primary: true }] });
  },

  confirmAsync(title, message, okLabel = 'OK') {
    return confirmDialog(title, message, { okLabel, danger: /discard|delete|remove|reset|drop|force/i.test(okLabel) });
  },

  remoteNames() {
    return (this.refs ? this.refs.remotes : []).map((r) => r.name);
  },

  defaultRemote() {
    const names = this.remoteNames();
    const st = this.status;
    if (st && st.upstream) return st.upstream.split('/')[0];
    return names.includes('origin') ? 'origin' : names[0];
  },

  currentBranch() {
    return this.refs && this.refs.branches.find((b) => b.current);
  },

  requireRemote() {
    if (!this.remoteNames().length) {
      toast('This repository has no remote. Add one in Settings → Remotes.', 'warn', 6000);
      this.remoteDialog();
      return false;
    }
    return true;
  },

  // ---------- in-progress operations & conflicts ----------
  async operation(action) {
    const st = this.status && this.status.state;
    if (action === 'abort' && !(await this.confirmAsync(`Abort ${st}?`, `All changes made by the ${st} will be lost and the branch will go back to where it was.`, 'Abort'))) return;
    const message = action === 'continue' && st === 'merge' ? this.commitMsg.value.trim() || undefined : undefined;
    const r = await this.run(`${action[0].toUpperCase()}${action.slice(1)} ${st}`, () => this.api.post('/operation', { action, message }), { success: action === 'abort' ? `${st} aborted` : `${st} continued` });
    if (r && !r.conflicts && action === 'continue') this.commitMsg.value = '';
  },

  async resolve(paths, side) {
    const label = side === 'mark' ? 'Mark resolved' : `Resolve using ${side === 'ours' ? 'Mine' : 'Theirs'}`;
    await this.run(label, () => this.api.post('/resolve', { paths, side }), { success: 'Conflict resolved' });
  },

  async mergeEditorDialog(path) {
    let data;
    try {
      data = await this.api.get('/conflict', { path });
    } catch (e) {
      return showError(e);
    }
    const ta = h('textarea', { class: 'mono merge-editor', spellcheck: 'false', 'data-testid': 'merge-editor', rows: 24 });
    ta.value = data.working ?? '';
    const pre = (title, text) => h('div', { class: 'merge-side' }, h('div', { class: 'merge-side-title' }, title), h('pre', null, text == null ? '(file does not exist on this side)' : text));
    const body = h('div', { class: 'merge-dialog' },
      h('div', { class: 'merge-sides' }, pre(data.swapped ? 'Mine (your commit being rebased)' : 'Mine (current branch)', data.ours), pre(data.swapped ? 'Theirs (branch you rebase onto)' : 'Theirs (incoming)', data.theirs)),
      h('div', { class: 'merge-side-title' }, 'Result (edit the text, remove the <<<<<<< ======= >>>>>>> markers)'),
      h('div', { class: 'merge-tools' },
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { ta.value = data.ours ?? ''; } }, 'Take all of Mine'),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { ta.value = data.theirs ?? ''; } }, 'Take all of Theirs'),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { ta.value = data.working ?? ''; } }, 'Reset')),
      ta);
    await modal({
      title: `Resolve conflict: ${path}`,
      body,
      width: 'min(1100px, 95vw)',
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Save and mark resolved',
          primary: true,
          testid: 'merge-save',
          onClick: async () => {
            if (/^(<{7}|>{7}|={7})( |$)/m.test(ta.value) && !(await this.confirmAsync('Conflict markers found', 'The result still has conflict markers. Save anyway?', 'Save'))) return false;
            await this.api.post('/write-file', { path, content: ta.value, stage: true });
            await this.refreshAll();
            toast('Conflict resolved', 'success', 2000);
          },
        },
      ],
    });
  },

  // ---------- file actions ----------
  async discardFiles(files, mode = 'worktree') {
    const names = files.map((f) => f.path);
    const ok = await this.confirmAsync(`Discard changes in ${names.length} file${names.length === 1 ? '' : 's'}?`,
      h('div', null, h('p', null, mode === 'all' ? 'Staged and unstaged changes will be lost. New files will be deleted.' : 'Unstaged changes will be lost. Untracked files will be deleted.'), h('ul', { class: 'file-bullets' }, names.slice(0, 12).map((n) => h('li', null, n)), names.length > 12 ? h('li', null, `… and ${names.length - 12} more`) : null), h('p', { class: 'warn-text' }, 'You cannot undo this.')),
      'Discard');
    if (!ok) return;
    await this.run('Discard', () => this.api.post('/discard', { paths: names, mode }), { success: 'Changes discarded' });
  },

  fileMenu(e, area, files) {
    const paths = files.map((f) => f.path);
    const one = files.length === 1 ? files[0] : null;
    const conflicted = files.some((f) => f.conflicted);
    const ext = one && one.path.includes('.') ? one.path.slice(one.path.lastIndexOf('.')) : null;
    contextMenu(e.clientX, e.clientY, [
      area === 'unstaged' ? { label: conflicted ? 'Mark resolved' : 'Stage', action: () => this.run('Stage', () => this.api.post('/stage', { paths })), testid: 'menu-stage' } : { label: 'Unstage', action: () => this.run('Unstage', () => this.api.post('/unstage', { paths })), testid: 'menu-unstage' },
      area === 'unstaged' ? { label: 'Discard changes…', action: () => this.discardFiles(files), danger: true, disabled: conflicted, testid: 'menu-discard' } : { label: 'Discard staged and unstaged changes…', action: () => this.discardFiles(files, 'all'), danger: true },
      conflicted ? { separator: true } : null,
      conflicted ? { label: 'Resolve using Mine', action: () => this.resolve(paths, 'ours') } : null,
      conflicted ? { label: 'Resolve using Theirs', action: () => this.resolve(paths, 'theirs') } : null,
      conflicted && one ? { label: 'Edit merge result…', action: () => this.mergeEditorDialog(one.path) } : null,
      { separator: true },
      { label: 'Stop tracking (keep file)', disabled: files.some((f) => f.untracked), action: () => this.run('Stop tracking', () => this.api.post('/terminal', { command: `git rm --cached -r -q -- ${paths.map((p) => `'${p.replace(/'/g, "'\\''")}'`).join(' ')}` })) },
      { label: 'Delete file…', danger: true, disabled: files.some((f) => f.untracked), action: () => this.confirmThen('Delete files?', `Remove ${paths.length} file(s) from the working copy and the index?`, () => this.run('Delete', () => this.api.post('/remove', { paths })), 'Delete') },
      { separator: true },
      one ? { label: 'Ignore…', action: () => this.ignoreDialog(one.path, ext) } : null,
      one && ext ? { label: `Track *${ext} with Git LFS`, action: () => this.run('LFS track', () => this.api.post('/lfs/track', { pattern: `*${ext}` }), { success: `Tracking *${ext} with Git LFS` }) } : null,
      { label: 'Stash selected files…', disabled: files.some((f) => f.untracked) || conflicted, action: () => this.stashDialog(paths) },
      { separator: true },
      one ? { label: 'Log selected file…', disabled: one.untracked, action: () => this.fileLogDialog(one.path) } : null,
      one ? { label: 'Blame selected file…', disabled: one.untracked || one.index === 'A', action: () => this.blameDialog(one.path) } : null,
      one ? { label: 'Copy path', action: () => copyText(one.path) } : { label: 'Copy paths', action: () => copyText(paths.join('\n')) },
    ]);
  },

  async ignoreDialog(path, ext) {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : null;
    const options = [{ value: `/${path}`, label: `Ignore exact file: /${path}` }];
    if (ext) options.push({ value: `*${ext}`, label: `Ignore all files with this extension: *${ext}` });
    if (dir) options.push({ value: `/${dir}`, label: `Ignore everything in this folder: /${dir}` });
    const v = await formDialog({
      title: 'Ignore file',
      okLabel: 'Ignore',
      fields: [
        { name: 'pattern', label: 'What to ignore', type: 'radio', options, value: options[0].value },
        { name: 'target', label: 'Add the pattern to', type: 'select', value: 'gitignore', options: [{ value: 'gitignore', label: 'This repository (.gitignore)' }, { value: 'exclude', label: 'Only my copy (.git/info/exclude)' }] },
        { name: 'untrack', label: 'Also stop tracking files that match (if tracked)', type: 'checkbox' },
      ],
    });
    if (!v) return;
    await this.run('Ignore', () => this.api.post('/ignore', v), { success: `Added ${v.pattern} to ${v.target === 'exclude' ? '.git/info/exclude' : '.gitignore'}` });
  },

  async checkoutFileDialog(path, rev) {
    if (!(await this.confirmAsync('Reset file?', `Replace "${path}" in the working copy and index with the version from ${short(rev)}? Local changes to this file will be lost.`, 'Reset file'))) return;
    await this.run('Reset file', () => this.api.post('/checkout-file', { path, rev }), { success: `Reset ${path} to ${short(rev)}` });
  },

  // ---------- sync ----------
  async fetchDialog() {
    await this.refreshRefs();
    if (!this.requireRemote()) return;
    const v = await formDialog({
      title: 'Fetch',
      okLabel: 'Fetch',
      fields: [
        { name: 'remote', label: 'Fetch from', type: 'select', value: '', options: [{ value: '', label: 'All remotes' }, ...this.remoteNames().map((n) => ({ value: n }))] },
        { name: 'prune', label: 'Prune tracking branches that no longer exist on the remote', type: 'checkbox', value: true },
        { name: 'tags', label: 'Fetch all tags', type: 'checkbox', value: false },
      ],
    });
    if (!v) return;
    await this.run('Fetch', () => this.api.post('/fetch', v), { success: 'Fetch complete' });
  },

  async pullDialog() {
    await this.refreshRefs();
    if (!this.requireRemote()) return;
    const st = this.status;
    const remote = this.defaultRemote();
    const upBranch = st.upstream && st.upstream.startsWith(remote + '/') ? st.upstream.slice(remote.length + 1) : st.branch;
    const remoteBranches = (r) => this.refs.remoteBranches.filter((b) => b.remote === r).map((b) => ({ value: b.branch }));
    const fields = [
      { name: 'remote', label: 'Pull from remote', type: 'select', value: remote, options: this.remoteNames().map((n) => ({ value: n })),
        onChange: (v, inputs) => { clear(inputs.branch).append(...remoteBranches(v.remote).map((o) => h('option', { value: o.value }, o.value))); } },
      { name: 'branch', label: 'Remote branch to pull', type: 'select', value: upBranch, options: remoteBranches(remote).length ? remoteBranches(remote) : [{ value: upBranch || '' }] },
      { type: 'info', value: `Pull into local branch: ${st.branch || '(detached HEAD)'}` },
      { name: 'rebase', label: 'Rebase instead of merge', type: 'checkbox', value: this.app.settings.pullRebase === true },
      { name: 'autostash', label: 'Stash and reapply local changes', type: 'checkbox', value: true },
      { name: 'commit', label: 'Commit merged changes immediately', type: 'checkbox', value: true },
    ];
    const v = await formDialog({ title: 'Pull', okLabel: 'Pull', fields });
    if (!v) return;
    this.app.saveSettings({ pullRebase: v.rebase });
    await this.run('Pull', () => this.api.post('/pull', { remote: v.remote, branch: v.branch, rebase: v.rebase, autostash: v.autostash, noCommit: !v.commit }), { success: 'Pull complete' });
  },

  async pushDialog() {
    await this.refreshRefs();
    if (!this.requireRemote()) return;
    const remote = this.defaultRemote();
    const branches = this.refs.branches;
    const rows = branches.map((b) => {
      const upstreamBranch = b.upstream && b.upstream.includes('/') ? b.upstream.slice(b.upstream.indexOf('/') + 1) : b.name;
      const check = h('input', { type: 'checkbox', checked: b.current, 'aria-label': `Push ${b.name}`, 'data-testid': `push-check-${b.name}` });
      const remoteName = h('input', { type: 'text', class: 'mono small-input', value: upstreamBranch, 'aria-label': `Remote branch for ${b.name}` });
      const track = h('input', { type: 'checkbox', checked: !b.upstream, 'aria-label': `Track ${b.name}` });
      return { b, check, remoteName, track, row: h('tr', null, h('td', null, check), h('td', null, b.name, b.ahead ? h('span', { class: 'sb-ab' }, ` ↑${b.ahead}`) : null), h('td', null, remoteName), h('td', { class: 'center' }, track)) };
    });
    const remoteSel = h('select', { 'aria-label': 'Remote' }, this.remoteNames().map((n) => h('option', { value: n, selected: n === remote }, n)));
    const tags = h('input', { type: 'checkbox' });
    const force = h('input', { type: 'checkbox', 'data-testid': 'push-force' });
    const selectAll = h('input', { type: 'checkbox', 'aria-label': 'Select all', onchange: (e) => rows.forEach((r) => { r.check.checked = e.target.checked; }) });
    const body = h('div', { class: 'form' },
      h('div', { class: 'form-row' }, h('label', null, 'Push to remote'), remoteSel),
      h('div', { class: 'form-row' }, h('label', null, 'Branches to push'),
        h('div', { class: 'table-wrap' }, h('table', { class: 'grid-table' },
          h('thead', null, h('tr', null, h('th', null, selectAll), h('th', null, 'Local branch'), h('th', null, 'Remote branch'), h('th', null, 'Track'))),
          h('tbody', null, rows.map((r) => r.row))))),
      h('label', { class: 'form-row form-check' }, tags, h('span', null, 'Push all tags')),
      h('label', { class: 'form-row form-check' }, force, h('span', null, 'Force push (with lease)', h('small', null, 'Overwrites remote commits. Use only if you rewrote history.'))));
    await modal({
      title: 'Push',
      body,
      width: 640,
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Push',
          primary: true,
          testid: 'dialog-ok',
          onClick: async () => {
            const sel = rows.filter((r) => r.check.checked);
            if (!sel.length && !tags.checked) throw new Error('Select at least one branch, or push all tags');
            if (force.checked && !(await this.confirmAsync('Force push?', 'Force push can overwrite commits on the remote. Continue?', 'Force push'))) return false;
            const setUpstream = sel.some((r) => r.track.checked);
            const r = await this.run('Push', async () => {
              // Branches that need tracking and those that do not are pushed separately, so "-u" only applies where asked.
              const groups = [sel.filter((x) => x.track.checked), sel.filter((x) => !x.track.checked)];
              let out = null;
              for (const [i, g] of groups.entries()) {
                if (!g.length) continue;
                out = await this.api.post('/push', { remote: remoteSel.value, branches: g.map((x) => ({ local: x.b.name, remote: x.remoteName.value.trim() || x.b.name })), setUpstream: i === 0 && setUpstream, force: force.checked });
              }
              if (tags.checked) out = await this.api.post('/push', { remote: remoteSel.value, tags: true, force: force.checked });
              return out;
            }, { success: 'Push complete' });
            return r ? true : false;
          },
        },
      ],
    });
  },

  // ---------- branches ----------
  async branchDialog(startPoint) {
    await this.refreshRefs();
    const cur = this.status && this.status.branch;
    const v = await formDialog({
      title: 'New branch',
      okLabel: 'Create branch',
      fields: [
        { type: 'info', value: cur ? `Current branch: ${cur}` : 'HEAD is detached' },
        { name: 'name', label: 'New branch name', required: true, autofocus: true, testid: 'branch-name', placeholder: 'feature/my-change' },
        { name: 'from', label: 'Start from', type: 'radio', value: startPoint ? 'commit' : 'head', options: [{ value: 'head', label: 'Working copy parent (HEAD)' }, { value: 'commit', label: 'Specified commit, branch or tag' }],
          onChange: (vv, inputs, fields) => { fields.find((f) => f.name === 'startPoint')._row.hidden = vv.from !== 'commit'; } },
        { name: 'startPoint', label: 'Commit, branch or tag', value: startPoint || '', hidden: !startPoint, mono: true, list: this.refs ? [...this.refs.branches.map((b) => b.name), ...this.refs.remoteBranches.map((b) => b.name), ...this.refs.tags.map((t) => t.name)] : [] },
        { name: 'checkout', label: 'Check out the new branch', type: 'checkbox', value: true, testid: 'branch-checkout' },
      ],
      validate: (vv) => (/\s/.test(vv.name.trim()) ? 'Branch names cannot contain spaces' : null),
    });
    if (!v) return;
    await this.run('Create branch', () => this.api.post('/branch/create', { name: v.name.trim(), startPoint: v.from === 'commit' ? v.startPoint.trim() || undefined : undefined, checkout: v.checkout }), { success: `Branch ${v.name.trim()} created` });
  },

  async checkoutBranch(name) {
    const dirty = this.status && this.status.files.some((f) => !f.untracked);
    await this.run('Checkout', async () => {
      try {
        return await this.api.post('/checkout', { ref: name });
      } catch (e) {
        if (dirty && /would be overwritten|commit your changes or stash/i.test(e.message)) {
          const ok = await confirmDialog('Local changes block the checkout', h('div', null, h('p', null, e.message), h('p', null, 'Discard local changes and check out anyway? Stash them first if you want to keep them.')), { okLabel: 'Discard and checkout', danger: true });
          if (ok) return this.api.post('/checkout', { ref: name, force: true });
          return null;
        }
        throw e;
      }
    }, { success: `Switched to ${name}` });
  },

  async checkoutRemoteDialog(b) {
    const existing = this.refs.branches.find((x) => x.upstream === b.name);
    if (existing) {
      if (await this.confirmAsync('Branch already tracked', `Local branch "${existing.name}" already tracks ${b.name}. Check it out?`, 'Checkout')) this.checkoutBranch(existing.name);
      return;
    }
    const v = await formDialog({
      title: 'Checkout remote branch',
      okLabel: 'Checkout',
      fields: [
        { type: 'info', value: `Remote branch: ${b.name}` },
        { name: 'localName', label: 'New local branch name', value: b.branch, required: true, testid: 'local-name' },
        { name: 'track', label: 'Local branch tracks the remote branch', type: 'checkbox', value: true },
      ],
    });
    if (!v) return;
    await this.run('Checkout', () => this.api.post('/checkout-remote', { remoteBranch: b.name, localName: v.localName.trim(), track: v.track }), { success: `Checked out ${v.localName}` });
  },

  async checkoutCommitDialog(c) {
    const label = c.label || short(c.sha);
    const ok = await this.confirmAsync('Checkout commit?', h('div', null, h('p', null, `You will check out ${label} in "detached HEAD" state.`), h('p', null, 'Commits you make there do not belong to a branch. Create a branch first if you want to keep them.')), 'Checkout');
    if (!ok) return;
    await this.run('Checkout', () => this.api.post('/checkout', { ref: c.sha, detach: true }), { success: `HEAD is now at ${label}` });
  },

  async renameBranchDialog(b) {
    const v = await formDialog({ title: 'Rename branch', okLabel: 'Rename', fields: [{ name: 'to', label: `New name for "${b.name}"`, value: b.name, required: true }] });
    if (!v || v.to.trim() === b.name) return;
    await this.run('Rename branch', () => this.api.post('/branch/rename', { from: b.name, to: v.to.trim() }), { success: 'Branch renamed' });
  },

  async deleteBranchDialog(b) {
    const v = await formDialog({
      title: 'Delete branch',
      okLabel: 'Delete',
      danger: true,
      fields: [
        { type: 'info', value: `Delete local branch "${b.name}"?` },
        { name: 'force', label: 'Force delete, even if it is not merged', type: 'checkbox' },
        b.upstream ? { name: 'remote', label: `Also delete the remote branch ${b.upstream}`, type: 'checkbox' } : null,
      ].filter(Boolean),
    });
    if (!v) return;
    await this.run('Delete branch', async () => {
      await this.api.post('/branch/delete', { name: b.name, force: v.force });
      if (v.remote) await this.api.post('/branch/delete', { name: b.upstream, remote: true });
    }, { success: `Deleted ${b.name}` });
  },

  async trackDialog(b) {
    const v = await formDialog({
      title: 'Track remote branch',
      okLabel: 'Save',
      fields: [{ name: 'upstream', label: `Remote branch for "${b.name}"`, type: 'select', value: b.upstream || '', options: [{ value: '', label: '(none — stop tracking)' }, ...this.refs.remoteBranches.map((r) => ({ value: r.name }))] }],
    });
    if (!v) return;
    await this.run('Track', () => this.api.post('/branch/upstream', { branch: b.name, upstream: v.upstream || null }), { success: 'Tracking updated' });
  },

  async mergeRef(ref, opts = {}) {
    const cur = this.status.branch || 'HEAD';
    const v = opts.skipDialog ? opts : await formDialog({
      title: 'Merge',
      okLabel: 'Merge',
      fields: [
        { type: 'info', value: `Merge "${ref}" into "${cur}"` },
        { name: 'noFF', label: 'Create a merge commit even if fast-forward is possible', type: 'checkbox', value: !!this.app.settings.mergeNoFF },
        { name: 'squash', label: 'Squash all commits into one change (you commit it yourself)', type: 'checkbox', value: false },
        { name: 'commit', label: 'Commit merged changes immediately', type: 'checkbox', value: true },
        { name: 'log', label: 'Include messages from merged commits in the merge commit', type: 'checkbox', value: false },
      ],
    });
    if (!v) return;
    if (!opts.skipDialog) this.app.saveSettings({ mergeNoFF: v.noFF });
    await this.run('Merge', () => this.api.post('/merge', { ref, noFF: v.noFF, squash: v.squash, noCommit: !v.commit, log: v.log }), { success: `Merged ${ref} into ${cur}` });
  },

  async mergeDialog() {
    await this.refreshRefs();
    if (!this.refs) return;
    const cur = this.status.branch;
    const opts = [
      ...this.refs.branches.filter((b) => !b.current).map((b) => ({ value: b.name, label: b.name })),
      ...this.refs.remoteBranches.map((b) => ({ value: b.name, label: b.name })),
    ];
    if (!opts.length) {
      toast('There are no other branches to merge.', 'warn');
      return;
    }
    const v = await formDialog({
      title: 'Merge',
      okLabel: 'Merge',
      fields: [
        { type: 'info', value: `Merge into current branch: ${cur || '(detached HEAD)'}` },
        { name: 'ref', label: 'Branch to merge', type: 'select', options: opts, value: opts[0].value, testid: 'merge-ref' },
        { name: 'noFF', label: 'Create a merge commit even if fast-forward is possible', type: 'checkbox', value: !!this.app.settings.mergeNoFF },
        { name: 'squash', label: 'Squash all commits into one change (you commit it yourself)', type: 'checkbox', value: false },
        { name: 'commit', label: 'Commit merged changes immediately', type: 'checkbox', value: true },
        { name: 'log', label: 'Include messages from merged commits in the merge commit', type: 'checkbox', value: false },
      ],
    });
    if (!v) return;
    this.app.saveSettings({ mergeNoFF: v.noFF });
    await this.mergeRef(v.ref, { ...v, skipDialog: true });
  },

  async rebaseOnto(ref) {
    const cur = this.status.branch || 'HEAD';
    const ok = await this.confirmAsync('Rebase?', h('div', null, h('p', null, `Rebase "${cur}" onto "${ref}"?`), h('p', null, 'This rewrites the commits of the current branch. Do not rebase commits that others already use.')), 'Rebase');
    if (!ok) return;
    await this.run('Rebase', () => this.api.post('/rebase', { onto: ref, autostash: true }), { success: `Rebased ${cur} onto ${ref}` });
  },

  branchMenu(e, b) {
    const cur = this.status.branch;
    const flow = this.flowCache;
    const flowType = flow && flow.initialized ? ['feature', 'release', 'hotfix'].find((t) => b.name.startsWith(flow[t])) : null;
    contextMenu(e.clientX, e.clientY, [
      { label: `Checkout ${b.name}`, disabled: b.current, action: () => this.checkoutBranch(b.name), testid: 'menu-checkout' },
      { separator: true },
      { label: `Merge ${b.name} into ${cur || 'current'}…`, disabled: b.current || !cur, action: () => this.mergeRef(b.name), testid: 'menu-merge' },
      { label: `Rebase ${cur || 'current'} onto ${b.name}`, disabled: b.current || !cur, action: () => this.rebaseOnto(b.name) },
      { separator: true },
      b.upstream ? { label: `Pull ${b.upstream}`, disabled: !b.current, action: () => this.pullDialog() } : null,
      { label: 'Push to…', action: () => this.pushDialog() },
      (() => {
        const remote = b.upstream ? b.upstream.split('/')[0] : null;
        const hst = this.hostFor(remote);
        if (!hst) return null;
        const remoteBranch = b.upstream ? b.upstream.slice(remote.length + 1) : b.name;
        return { label: `Create pull request on ${HOST_NAME[hst.kind]}…`, disabled: !b.upstream, testid: 'menu-pr', action: () => openUrl(hst.pullRequest(remoteBranch)) };
      })(),
      { label: 'Track remote branch…', action: () => this.trackDialog(b) },
      { separator: true },
      { label: 'New branch from here…', action: () => this.branchDialog(b.name) },
      { label: 'New tag here…', action: () => this.tagDialog(b.name) },
      flowType ? { label: `Finish ${flowType} (git-flow)…`, action: () => this.flowFinishDialog(flowType, b.name.slice(flow[flowType].length)) } : null,
      { separator: true },
      { label: 'Rename…', action: () => this.renameBranchDialog(b) },
      { label: `Delete ${b.name}…`, danger: true, disabled: b.current, action: () => this.deleteBranchDialog(b), testid: 'menu-delete' },
      { separator: true },
      { label: 'Copy branch name', action: () => copyText(b.name) },
    ]);
  },

  remoteBranchMenu(e, b) {
    const cur = this.status.branch;
    contextMenu(e.clientX, e.clientY, [
      { label: `Checkout ${b.name}…`, action: () => this.checkoutRemoteDialog(b), testid: 'menu-checkout' },
      { label: `Merge ${b.name} into ${cur || 'current'}…`, disabled: !cur, action: () => this.mergeRef(b.name) },
      { label: `Rebase ${cur || 'current'} onto ${b.name}`, disabled: !cur, action: () => this.rebaseOnto(b.name) },
      { separator: true },
      { label: 'New branch from here…', action: () => this.branchDialog(b.name) },
      this.hostFor(b.remote) ? { label: `Create pull request on ${HOST_NAME[this.hostFor(b.remote).kind]}…`, action: () => openUrl(this.hostFor(b.remote).pullRequest(b.branch)) } : null,
      this.hostFor(b.remote) ? { label: `Open branch on ${HOST_NAME[this.hostFor(b.remote).kind]}`, action: () => openUrl(this.hostFor(b.remote).branchUrl(b.branch)) } : null,
      { separator: true },
      { label: `Delete ${b.name} on the remote…`, danger: true, action: () => this.confirmThen('Delete remote branch?', `Delete branch "${b.branch}" on remote "${b.remote}"? Other people will lose access to it.`, () => this.run('Delete remote branch', () => this.api.post('/branch/delete', { name: b.name, remote: true }), { success: 'Remote branch deleted' }), 'Delete') },
      { label: 'Copy branch name', action: () => copyText(b.name) },
    ]);
  },

  // ---------- tags ----------
  async tagDialog(ref) {
    await this.refreshRefs();
    const v = await formDialog({
      title: 'New tag',
      okLabel: 'Add tag',
      fields: [
        { name: 'name', label: 'Tag name', required: true, autofocus: true, testid: 'tag-name', placeholder: 'v1.0.0' },
        { name: 'from', label: 'Commit', type: 'radio', value: ref ? 'commit' : 'head', options: [{ value: 'head', label: 'Working copy parent (HEAD)' }, { value: 'commit', label: 'Specified commit' }],
          onChange: (vv, inputs, fields) => { fields.find((f) => f.name === 'ref')._row.hidden = vv.from !== 'commit'; } },
        { name: 'ref', label: 'Commit, branch or tag', value: ref || '', hidden: !ref, mono: true },
        { name: 'message', label: 'Message (makes an annotated tag; leave empty for a lightweight tag)', type: 'textarea', rows: 3 },
        { name: 'push', label: 'Push tag to remote', type: 'checkbox', value: false },
        { name: 'remote', label: 'Remote', type: 'select', value: this.defaultRemote(), options: this.remoteNames().map((n) => ({ value: n })), hidden: !this.remoteNames().length },
        { name: 'force', label: 'Move the tag if it already exists', type: 'checkbox' },
      ],
      validate: (vv) => (/\s/.test(vv.name.trim()) ? 'Tag names cannot contain spaces' : vv.push && !vv.remote ? 'Add a remote first to push tags' : null),
    });
    if (!v) return;
    await this.run('Create tag', () => this.api.post('/tag/create', { name: v.name.trim(), ref: v.from === 'commit' ? v.ref.trim() || undefined : undefined, message: v.message.trim() || undefined, push: v.push, remote: v.remote, force: v.force }), { success: `Tag ${v.name.trim()} created` });
  },

  tagMenu(e, t) {
    contextMenu(e.clientX, e.clientY, [
      { label: `Checkout ${t.name}…`, action: () => this.checkoutCommitDialog({ sha: t.sha, label: t.name }) },
      { label: 'New branch from tag…', action: () => this.branchDialog(t.name) },
      { separator: true },
      { label: 'Push tag to remote', disabled: !this.remoteNames().length, action: () => this.run('Push tag', () => this.api.post('/tag/push', { name: t.name, remote: this.defaultRemote() }), { success: `Tag ${t.name} pushed` }) },
      { label: `Delete ${t.name}…`, danger: true, action: () => this.deleteTagDialog(t), testid: 'menu-delete' },
      { separator: true },
      { label: 'Copy tag name', action: () => copyText(t.name) },
    ]);
  },

  async deleteTagDialog(t) {
    const v = await formDialog({
      title: 'Delete tag',
      okLabel: 'Delete',
      danger: true,
      fields: [
        { type: 'info', value: `Delete tag "${t.name}"?` },
        this.remoteNames().length ? { name: 'remote', label: `Also delete the tag on remote "${this.defaultRemote()}"`, type: 'checkbox' } : null,
      ].filter(Boolean),
    });
    if (!v) return;
    await this.run('Delete tag', () => this.api.post('/tag/delete', { name: t.name, remote: v.remote ? this.defaultRemote() : undefined }), { success: `Tag ${t.name} deleted` });
  },

  // ---------- remotes ----------
  async remoteDialog(rm) {
    const v = await formDialog({
      title: rm ? `Edit remote ${rm.name}` : 'Add remote',
      okLabel: rm ? 'Save' : 'Add remote',
      fields: [
        { name: 'name', label: 'Remote name', value: rm ? rm.name : this.remoteNames().length ? '' : 'origin', required: true, testid: 'remote-name' },
        { name: 'url', label: 'URL or path', value: rm ? rm.fetchUrl : '', required: true, mono: true, placeholder: 'https://github.com/user/repo.git', testid: 'remote-url' },
        rm ? null : { name: 'fetch', label: 'Fetch from the new remote now', type: 'checkbox', value: true },
      ].filter(Boolean),
    });
    if (!v) return;
    if (rm) await this.run('Edit remote', () => this.api.post('/remote/edit', { name: rm.name, newName: v.name.trim(), url: v.url.trim() }), { success: 'Remote saved' });
    else await this.run('Add remote', () => this.api.post('/remote/add', { name: v.name.trim(), url: v.url.trim(), fetch: v.fetch }), { success: `Remote ${v.name.trim()} added` });
  },

  remoteMenu(e, rm) {
    contextMenu(e.clientX, e.clientY, [
      { label: `Fetch from ${rm.name}`, action: () => this.run('Fetch', () => this.api.post('/fetch', { remote: rm.name, prune: true }), { success: 'Fetch complete' }) },
      { label: 'Edit remote…', action: () => this.remoteDialog(rm) },
      hosting(rm.fetchUrl) ? { label: `Open on ${HOST_NAME[hosting(rm.fetchUrl).kind]}`, action: () => openUrl(hosting(rm.fetchUrl).web) } : null,
      { label: 'Copy URL', action: () => copyText(rm.fetchUrl) },
      { separator: true },
      { label: `Remove ${rm.name}…`, danger: true, action: () => this.confirmThen('Remove remote?', `Remove remote "${rm.name}" and its tracking branches from this repository? Nothing is deleted on the server.`, () => this.run('Remove remote', () => this.api.post('/remote/remove', { name: rm.name }), { success: 'Remote removed' }), 'Remove') },
    ]);
  },

  // ---------- stash ----------
  async stashDialog(paths) {
    if (!this.status.files.length) {
      toast('There are no local changes to stash.', 'warn');
      return;
    }
    const v = await formDialog({
      title: paths ? `Stash ${paths.length} file(s)` : 'Stash changes',
      okLabel: 'Stash',
      fields: [
        { name: 'message', label: 'Message', placeholder: 'Optional description', testid: 'stash-message' },
        { name: 'keepIndex', label: 'Keep staged changes', type: 'checkbox' },
        paths ? null : { name: 'includeUntracked', label: 'Include untracked files', type: 'checkbox', value: true },
      ].filter(Boolean),
    });
    if (!v) return;
    await this.run('Stash', () => this.api.post('/stash/save', { ...v, paths }), { success: 'Changes stashed' });
  },

  stashMenu(e, s) {
    contextMenu(e.clientX, e.clientY, [
      { label: 'Show changes…', action: () => this.stashViewDialog(s) },
      { label: `Apply ${s.ref}`, action: () => this.applyStashDialog(s), testid: 'menu-apply' },
      { label: 'New branch from stash…', action: async () => {
        const v = await formDialog({ title: 'Branch from stash', okLabel: 'Create', fields: [{ name: 'name', label: 'New branch name', required: true }] });
        if (v) this.run('Branch from stash', () => this.api.post('/stash/branch', { name: v.name.trim(), ref: s.ref }), { success: `Branch ${v.name} created` });
      } },
      { separator: true },
      { label: `Delete ${s.ref}…`, danger: true, action: () => this.confirmThen('Delete stash?', `Delete "${s.message}"? You cannot undo this.`, () => this.run('Delete stash', () => this.api.post('/stash/drop', { ref: s.ref }), { success: 'Stash deleted' }), 'Delete'), testid: 'menu-delete' },
    ]);
  },

  async applyStashDialog(s) {
    const v = await formDialog({
      title: 'Apply stash',
      okLabel: 'Apply',
      fields: [
        { type: 'info', value: `Apply "${s.message}"` },
        { name: 'pop', label: 'Delete the stash after you apply it', type: 'checkbox', value: false, testid: 'stash-pop' },
        { name: 'index', label: 'Restore staged changes as staged', type: 'checkbox', value: false },
      ],
    });
    if (!v) return;
    await this.run('Apply stash', () => this.api.post('/stash/apply', { ref: s.ref, pop: v.pop, index: v.index }), { success: 'Stash applied' });
  },

  async stashViewDialog(s) {
    const detail = new CommitDetail(this, { stash: true });
    detail.el.classList.add('in-modal');
    detail.show(s.sha);
    await modal({
      title: `Stash: ${s.message}`,
      body: detail.el,
      width: 'min(1200px, 95vw)',
      className: 'tall',
      buttons: [
        { label: 'Close' },
        { label: 'Delete', danger: true, onClick: async () => { if (!(await this.confirmAsync('Delete stash?', 'You cannot undo this.', 'Delete'))) return false; await this.run('Delete stash', () => this.api.post('/stash/drop', { ref: s.ref })); } },
        { label: 'Apply…', primary: true, onClick: () => { setTimeout(() => this.applyStashDialog(s), 0); } },
      ],
    });
  },

  // ---------- discard (toolbar) ----------
  async discardDialog() {
    const files = this.status.files.filter((f) => !f.conflicted);
    if (!files.length) {
      toast('There are no local changes to discard.', 'warn');
      return;
    }
    const checks = files.map((f) => ({ f, input: h('input', { type: 'checkbox', checked: true, 'aria-label': f.path }) }));
    const body = h('div', { class: 'form' },
      h('p', null, 'Select the files to reset to the last commit. Staged and unstaged changes are lost. New files are deleted.'),
      h('div', { class: 'check-list' }, checks.map(({ f, input }) => h('label', { class: 'check-row' }, input, h('span', { class: `st st-${f.untracked ? 'Q' : f.index !== '.' ? f.index : f.worktree}` }, f.untracked ? '?' : f.index !== '.' ? f.index : f.worktree), h('span', { class: 'mono' }, f.path)))),
      h('p', { class: 'warn-text' }, 'You cannot undo this.'));
    await modal({
      title: 'Discard changes',
      body,
      width: 600,
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Discard changes',
          danger: true,
          primary: true,
          testid: 'dialog-ok',
          onClick: async () => {
            const sel = checks.filter((c) => c.input.checked).map((c) => c.f.path);
            if (!sel.length) throw new Error('Select at least one file');
            await this.run('Discard', () => this.api.post('/discard', { paths: sel, mode: 'all' }), { success: 'Changes discarded' });
          },
        },
      ],
    });
  },

  // ---------- commits (history context menu) ----------
  commitMenu(e, c, shas) {
    const cur = this.status.branch;
    const multi = shas.length > 1;
    const isHead = c.sha === this.status.headSha;
    contextMenu(e.clientX, e.clientY, [
      { header: multi ? `${shas.length} commits selected` : `${short(c.sha)} ${c.subject.slice(0, 50)}` },
      { label: 'Checkout…', disabled: multi, action: () => this.checkoutCommitDialog(c) },
      { label: `Merge into ${cur || 'current'}…`, disabled: multi || !cur || isHead, action: () => this.mergeRef(c.sha) },
      { label: `Rebase ${cur || 'current'} onto this…`, disabled: multi || !cur || isHead, action: () => this.rebaseOnto(c.sha) },
      { separator: true },
      { label: 'New branch here…', disabled: multi, action: () => this.branchDialog(c.sha), testid: 'menu-branch' },
      { label: 'New tag here…', disabled: multi, action: () => this.tagDialog(c.sha), testid: 'menu-tag' },
      { separator: true },
      { label: multi ? `Cherry-pick ${shas.length} commits` : 'Cherry-pick', disabled: isHead, action: () => this.cherryPick(shas), testid: 'menu-cherry-pick' },
      { label: 'Reverse commit (revert)…', disabled: multi, action: () => this.confirmThen('Reverse commit?', `Create a new commit that undoes ${short(c.sha)} "${c.subject}"?`, () => this.run('Revert', () => this.api.post('/revert', { sha: c.sha }), { success: 'Commit reversed' }), 'Revert'), testid: 'menu-revert' },
      { label: `Reset ${cur || 'HEAD'} to this commit…`, disabled: multi, action: () => this.resetDialog(c), testid: 'menu-reset' },
      { label: 'Rebase children interactively…', disabled: multi || !cur, action: () => this.interactiveRebaseDialog(c), testid: 'menu-irebase' },
      { separator: true },
      this.status.state === 'bisect'
        ? { label: 'Bisect: mark this commit bad', disabled: multi, action: () => this.bisectMark('bad', c.sha) }
        : { label: 'Bisect: this commit was good, HEAD is bad…', disabled: multi || isHead, action: () => this.bisectStart(c.sha), testid: 'menu-bisect' },
      this.status.state === 'bisect' ? { label: 'Bisect: mark this commit good', disabled: multi, action: () => this.bisectMark('good', c.sha) } : null,
      this.hostFor() ? { label: `Open commit on ${HOST_NAME[this.hostFor().kind]}`, disabled: multi, action: () => openUrl(this.hostFor().commitUrl(c.sha)) } : null,
      { separator: true },
      { label: 'Create patch…', action: () => this.createPatch(shas) },
      { label: 'Copy SHA', action: () => copyText(multi ? shas.join('\n') : c.sha) },
      { label: 'Copy commit message', disabled: multi, action: () => copyText(c.subject) },
    ]);
  },

  async cherryPick(shas) {
    const list = this.history.commits.filter((c) => shas.includes(c.sha)).reverse(); // oldest first
    const merge = list.some((c) => c.parents.length > 1);
    const ok = await this.confirmAsync('Cherry-pick?', `Apply ${list.length} commit(s) to "${this.status.branch || 'HEAD'}"${merge ? ' (merge commits use parent 1 as the base)' : ''}?`, 'Cherry-pick');
    if (!ok) return;
    await this.run('Cherry-pick', () => this.api.post('/cherry-pick', { shas: list.map((c) => c.sha), mainline: merge ? 1 : undefined }), { success: 'Cherry-pick complete' });
  },

  async resetDialog(c) {
    const v = await formDialog({
      title: 'Reset current branch',
      okLabel: 'Reset',
      danger: true,
      fields: [
        { type: 'info', value: `Move "${this.status.branch || 'HEAD'}" to ${short(c.sha)} "${c.subject}"` },
        { name: 'mode', label: 'Using mode', type: 'radio', value: 'mixed', options: [
          { value: 'soft', label: 'Soft', help: 'Keep all local changes. Changes from the removed commits become staged.' },
          { value: 'mixed', label: 'Mixed', help: 'Keep working copy changes but reset the index.' },
          { value: 'hard', label: 'Hard', help: 'Discard all working copy changes. You cannot undo this.' },
        ] },
      ],
    });
    if (!v) return;
    if (v.mode === 'hard' && this.status.files.some((f) => !f.untracked) && !(await this.confirmAsync('Hard reset?', 'All your uncommitted changes will be lost.', 'Reset'))) return;
    await this.run('Reset', () => this.api.post('/reset', { ref: c.sha, mode: v.mode }), { success: `Reset to ${short(c.sha)} (${v.mode})` });
  },

  async createPatch(shas) {
    try {
      const { patch } = await this.api.post('/patch/create', { shas: this.history.commits.filter((c) => shas.includes(c.sha)).reverse().map((c) => c.sha) });
      const blob = new Blob([patch], { type: 'text/x-patch' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `${short(shas[0])}${shas.length > 1 ? `-and-${shas.length - 1}-more` : ''}.patch` });
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast('Patch file downloaded', 'success', 2000);
    } catch (e) {
      showError(e, 'Create patch failed');
    }
  },

  async applyPatchDialog() {
    const v = await formDialog({
      title: 'Apply patch',
      okLabel: 'Apply',
      width: 700,
      fields: [
        { name: 'patch', label: 'Patch text (paste, or choose a file below)', type: 'textarea', rows: 14, mono: true, required: true },
        { name: 'mode', label: 'Mode', type: 'radio', value: 'worktree', options: [
          { value: 'worktree', label: 'Modify the working copy only' },
          { value: 'index', label: 'Modify the working copy and stage the changes' },
          { value: 'commit', label: 'Commit the patches (git am, for patches made with "Create patch")' },
        ] },
      ],
      extra: (inputs) => h('input', { type: 'file', accept: '.patch,.diff,text/*', onchange: async (e) => { const f = e.target.files[0]; if (f) inputs.patch.value = await f.text(); } }),
    });
    if (!v) return;
    await this.run('Apply patch', () => this.api.post('/patch/apply', { patch: v.patch, cached: v.mode === 'index', commit: v.mode === 'commit' }), { success: 'Patch applied' });
  },

  async interactiveRebaseDialog(base) {
    let commits;
    try {
      commits = (await this.api.get('/log', { branch: `${base.sha}..HEAD`, limit: 500, order: 'topo' })).commits.reverse();
    } catch (e) {
      return showError(e);
    }
    if (!commits.length) {
      toast('There are no commits after this one on the current branch.', 'warn');
      return;
    }
    if (commits.some((c) => c.parents.length > 1)) {
      if (!(await this.confirmAsync('Merge commits found', 'Interactive rebase flattens merge commits: they are left out and their changes are replayed as normal commits. Continue?', 'Continue'))) return;
      commits = commits.filter((c) => c.parents.length <= 1);
    }
    const items = commits.map((c) => ({ c, action: 'pick', message: c.subject }));
    const list = h('div', { class: 'irebase-list', 'data-testid': 'irebase-list' });
    const render = () => {
      clear(list);
      items.forEach((it, i) => {
        const sel = h('select', { 'aria-label': `Action for ${short(it.c.sha)}`, 'data-testid': `irebase-action-${i}`, onchange: (e) => { it.action = e.target.value; render(); } },
          [['pick', 'Pick'], ['reword', 'Reword'], ['squash', 'Squash into previous'], ['fixup', 'Fixup (discard message)'], ['drop', 'Drop']].map(([v, l]) => h('option', { value: v, selected: v === it.action, disabled: i === 0 && (v === 'squash' || v === 'fixup') }, l)));
        const msg = it.action === 'reword'
          ? h('input', { type: 'text', value: it.message, 'aria-label': 'New message', 'data-testid': `irebase-msg-${i}`, oninput: (e) => { it.message = e.target.value; } })
          : h('span', { class: `irebase-subject ${it.action === 'drop' ? 'dropped' : ''}` }, it.c.subject);
        list.appendChild(h('div', { class: `irebase-row action-${it.action}` },
          h('span', { class: 'irebase-move' },
            h('button', { type: 'button', class: 'icon-btn tiny', title: 'Move up (earlier)', disabled: i === 0, onclick: () => { [items[i - 1], items[i]] = [items[i], items[i - 1]]; render(); } }, icon('up', 12)),
            h('button', { type: 'button', class: 'icon-btn tiny', title: 'Move down (later)', disabled: i === items.length - 1, onclick: () => { [items[i + 1], items[i]] = [items[i], items[i + 1]]; render(); } }, icon('down', 12))),
          sel, h('code', null, short(it.c.sha)), msg, h('span', { class: 'muted small' }, it.c.author)));
      });
    };
    render();
    await modal({
      title: `Interactive rebase: commits after ${short(base.sha)}`,
      body: h('div', null, h('p', { class: 'muted' }, 'Oldest commit is at the top. Change the order, squash, reword or drop commits. Local changes are stashed and restored automatically.'), list),
      width: 'min(900px, 95vw)',
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Start rebase',
          primary: true,
          testid: 'dialog-ok',
          onClick: async () => {
            if (items[0].action === 'squash' || items[0].action === 'fixup') throw new Error('The first commit cannot be squashed');
            if (items.some((i) => i.action === 'reword' && !i.message.trim())) throw new Error('A reworded commit needs a message');
            const todo = items.map((it) => ({ action: it.action, sha: it.c.sha, message: it.action === 'reword' ? it.message : undefined }));
            await this.run('Interactive rebase', () => this.api.post('/rebase-interactive', { base: base.sha, todo, autostash: true }), { success: 'Rebase complete' });
          },
        },
      ],
    });
  },

  // ---------- file history & blame ----------
  async fileLogDialog(path) {
    let commits;
    try {
      commits = (await this.api.get('/file-log', { path })).commits;
    } catch (e) {
      return showError(e);
    }
    const diffBody = h('div', { class: 'diff-body' });
    const list = h('div', { class: 'filelog-list' });
    const select = async (c, row) => {
      for (const r of list.children) r.classList.remove('selected');
      row.classList.add('selected');
      try {
        // With --follow the path may differ in older commits; ask the commit for its files and find the match.
        const info = await this.api.get(`/commit/${c.sha}`);
        const f = info.files.find((x) => x.path === path) || info.files[0];
        const d = await this.api.get('/commit-diff', { sha: c.sha, path: f ? f.path : path, origPath: f && f.origPath, ...this.diffParams() });
        renderDiff(diffBody, d.files[0], { mode: 'commit' });
      } catch (e) {
        showError(e);
      }
    };
    for (const c of commits) {
      const row = h('div', { class: 'filelog-row', tabindex: 0, onclick: () => select(c, row) },
        h('code', null, short(c.sha)), h('span', { class: 'subject' }, c.subject), h('span', { class: 'muted small' }, `${c.author}, ${fmtDate(c.authorTime, false)}`));
      list.appendChild(row);
    }
    if (commits.length) setTimeout(() => list.firstChild && list.firstChild.click(), 0);
    else list.appendChild(h('div', { class: 'empty' }, 'No commits change this file'));
    await modal({ title: `History of ${path}`, body: h('div', { class: 'filelog' }, list, diffBody), width: 'min(1200px, 95vw)', className: 'tall', buttons: [{ label: 'Close' }] });
  },

  async blameDialog(path, rev) {
    let data;
    try {
      data = await busy('Loading blame…', () => this.api.get('/blame', { path, rev }));
    } catch (e) {
      return showError(e, 'Blame failed');
    }
    const table = h('div', { class: 'blame' });
    let prev = null;
    let shade = false;
    const frag = document.createDocumentFragment();
    for (const l of data.lines) {
      const c = data.commits[l.sha];
      const first = l.sha !== prev;
      if (first) shade = !shade;
      prev = l.sha;
      const uncommitted = /^0+$/.test(l.sha);
      frag.appendChild(h('div', { class: `blame-row ${shade ? 'shade' : ''} ${first ? 'first' : ''}` },
        h('span', { class: 'blame-meta', title: uncommitted ? 'Not committed yet' : `${c.sha}\n${c.author}, ${fmtDate(c.authorTime)}\n${c.summary}` },
          first ? (uncommitted ? 'Not committed' : [h('code', { class: 'link', onclick: () => { this.history.jumpTo(c.sha); document.querySelector('.modal-overlay:last-child')?.querySelector('.modal-header .icon-btn')?.click(); } }, short(c.sha)), ` ${c.author} ${fmtDate(c.authorTime, false)}`]) : ''),
        h('span', { class: 'ln' }, l.line), h('span', { class: 'code' }, l.text || ' ')));
    }
    table.appendChild(frag);
    await modal({ title: `Blame: ${path}${rev ? ` at ${short(rev)}` : ''}`, body: table, width: 'min(1200px, 95vw)', className: 'tall', buttons: [{ label: 'Close' }] });
  },

  // ---------- submodules ----------
  submoduleMenu(e, s) {
    contextMenu(e.clientX, e.clientY, [
      { label: 'Open submodule', action: () => this.openSubmodule(s) },
      { label: 'Update submodules', action: () => this.run('Update submodules', () => this.api.post('/submodule/update', {}), { success: 'Submodules updated' }) },
      { label: 'Copy path', action: () => copyText(s.path) },
    ]);
  },

  async openSubmodule(s) {
    if (s.state === 'uninitialized') {
      if (!(await this.confirmAsync('Submodule not initialized', 'Initialize and update the submodules first?', 'Update'))) return;
      await this.run('Update submodules', () => this.api.post('/submodule/update', {}));
    }
    const sep = this.repo.path.includes('\\') ? '\\' : '/';
    await this.app.addAndOpen(this.repo.path + sep + s.path);
  },

  async addSubmoduleDialog() {
    const v = await formDialog({
      title: 'Add submodule',
      okLabel: 'Add',
      fields: [
        { name: 'url', label: 'Source URL or path', required: true, mono: true },
        { name: 'path', label: 'Local relative path', required: true, mono: true },
      ],
    });
    if (!v) return;
    await this.run('Add submodule', () => this.api.post('/submodule/add', v), { success: 'Submodule added. Commit the change to save it.' });
  },

  // ---------- git-flow ----------
  async flowDialog() {
    await this.refreshRefs();
    let cfg;
    try {
      cfg = this.flowCache = await this.api.get('/gitflow');
    } catch (e) {
      return showError(e);
    }
    if (!cfg.initialized) {
      const branches = this.refs.branches.map((b) => b.name);
      const master = branches.includes('main') ? 'main' : branches.includes('master') ? 'master' : branches[0] || 'main';
      const v = await formDialog({
        title: 'Initialize git-flow',
        okLabel: 'Initialize',
        fields: [
          { type: 'info', value: 'git-flow uses fixed branches for releases and development, and prefixes for work branches.' },
          { name: 'master', label: 'Production branch', type: 'select', value: master, options: branches.map((b) => ({ value: b })) },
          { name: 'develop', label: 'Development branch (created if missing)', value: 'develop' },
          { name: 'feature', label: 'Feature prefix', value: 'feature/' },
          { name: 'release', label: 'Release prefix', value: 'release/' },
          { name: 'hotfix', label: 'Hotfix prefix', value: 'hotfix/' },
          { name: 'versiontag', label: 'Version tag prefix', value: '' },
        ],
      });
      if (!v) return;
      await this.run('git-flow init', () => this.api.post('/gitflow/init', v), { success: 'git-flow initialized' });
      this.flowCache = await this.api.get('/gitflow').catch(() => null);
      return;
    }
    const cur = this.status.branch || '';
    const curType = ['feature', 'release', 'hotfix'].find((t) => cur.startsWith(cfg[t]));
    const choice = await modal({
      title: 'Git Flow',
      width: 460,
      body: h('div', { class: 'flow-choices' },
        curType ? h('p', null, `Current branch "${cur}" is a ${curType}.`) : h('p', { class: 'muted' }, `Production: ${cfg.master} · Development: ${cfg.develop}`)),
      buttons: [
        curType ? { label: `Finish ${curType}`, primary: true, value: `finish-${curType}` } : null,
        { label: 'Start feature', value: 'start-feature', primary: !curType },
        { label: 'Start release', value: 'start-release' },
        { label: 'Start hotfix', value: 'start-hotfix' },
      ].filter(Boolean),
    });
    if (!choice) return;
    const [kind, type] = choice.split('-');
    if (kind === 'finish') return this.flowFinishDialog(type, cur.slice(cfg[type].length));
    const v = await formDialog({
      title: `Start new ${type}`,
      okLabel: `Start ${type}`,
      fields: [
        { name: 'name', label: `${type[0].toUpperCase()}${type.slice(1)} name`, required: true, testid: 'flow-name', placeholder: type === 'feature' ? 'my-feature' : '1.0.0' },
        { type: 'info', value: `The branch will be "${cfg[type]}<name>", started from ${type === 'hotfix' ? cfg.master : cfg.develop}.` },
      ],
    });
    if (!v) return;
    await this.run(`Start ${type}`, () => this.api.post('/gitflow/start', { type, name: v.name.trim() }), { success: `Started ${cfg[type]}${v.name.trim()}` });
  },

  async flowFinishDialog(type, name) {
    const cfg = this.flowCache || (await this.api.get('/gitflow'));
    const v = await formDialog({
      title: `Finish ${type}`,
      okLabel: `Finish ${type}`,
      fields: [
        { type: 'info', value: type === 'feature' ? `Merge ${cfg.feature}${name} into ${cfg.develop}.` : `Merge ${cfg[type]}${name} into ${cfg.master} and ${cfg.develop}, and tag the release.` },
        type !== 'feature' ? { name: 'tag', label: 'Tag name', value: name } : null,
        type !== 'feature' ? { name: 'tagMessage', label: 'Tag message', value: `${type === 'release' ? 'Release' : 'Hotfix'} ${name}` } : null,
        { name: 'keepBranch', label: 'Keep the branch after finish', type: 'checkbox', value: false },
      ].filter(Boolean),
    });
    if (!v) return;
    await this.run(`Finish ${type}`, () => this.api.post('/gitflow/finish', { type, name, ...v }), { success: `${type} finished` });
  },

  // ---------- repository settings ----------
  async repoSettingsDialog(tab = 'remotes') {
    const tabs = { remotes: 'Remotes', advanced: 'Advanced', ignore: '.gitignore', tools: 'Tools' };
    const bodyEl = h('div', { class: 'settings-body' });
    const tabBar = h('div', { class: 'tabs', role: 'tablist' });
    let current = tab;
    let saveFn = null;
    let showToken = 0;
    const show = async (t) => {
      const token = ++showToken;
      current = t;
      for (const b of tabBar.children) b.classList.toggle('active', b.dataset.tab === t);
      clear(bodyEl);
      saveFn = null;
      if (t === 'remotes') {
        await this.refreshRefs();
        if (token !== showToken) return;
        const rows = this.refs.remotes.map((rm) => h('tr', null, h('td', null, rm.name), h('td', { class: 'mono' }, rm.fetchUrl),
          h('td', { class: 'nowrap' },
            h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => { await this.remoteDialog(rm); show('remotes'); } }, 'Edit'), ' ',
            h('button', { type: 'button', class: 'btn btn-sm btn-danger-outline', onclick: async () => { if (await this.confirmAsync('Remove remote?', `Remove "${rm.name}"?`, 'Remove')) { await this.run('Remove remote', () => this.api.post('/remote/remove', { name: rm.name })); show('remotes'); } } }, 'Remove'))));
        bodyEl.append(
          rows.length ? h('table', { class: 'grid-table' }, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'URL'), h('th', null, ''))), h('tbody', null, rows)) : h('p', { class: 'muted' }, 'No remotes yet.'),
          h('button', { type: 'button', class: 'btn', 'data-testid': 'add-remote', onclick: async () => { await this.remoteDialog(); show('remotes'); } }, icon('plus', 14), ' Add remote'));
      } else if (t === 'advanced') {
        const c = (this.config = await this.api.get('/config'));
        if (token !== showToken) return;
        const name = h('input', { type: 'text', value: c.local.name, placeholder: c.global.name ? `Global: ${c.global.name}` : 'Your Name', 'data-testid': 'cfg-name' });
        const email = h('input', { type: 'text', value: c.local.email, placeholder: c.global.email ? `Global: ${c.global.email}` : 'you@example.com', 'data-testid': 'cfg-email' });
        const signAll = h('input', { type: 'checkbox', checked: !!c.signing.gpgsign, 'data-testid': 'cfg-sign-all' });
        const signKey = h('input', { type: 'text', class: 'mono', value: c.signing.key, placeholder: 'GPG key ID, or path to an SSH public key', 'data-testid': 'cfg-sign-key' });
        const signFormat = h('select', { 'data-testid': 'cfg-sign-format' }, [['openpgp', 'GPG (OpenPGP)'], ['ssh', 'SSH key'], ['x509', 'X.509 (S/MIME)']].map(([v, l]) => h('option', { value: v, selected: c.signing.format === v }, l)));
        bodyEl.append(
          h('p', { class: 'muted' }, 'User information for this repository only. Leave empty to use the global settings.'),
          h('div', { class: 'form-row' }, h('label', null, 'Full name'), name),
          h('div', { class: 'form-row' }, h('label', null, 'Email address'), email),
          h('div', { class: 'form-section' }, 'Commit signing'),
          h('div', { class: 'form-row' }, h('label', null, 'Signing format'), signFormat),
          h('div', { class: 'form-row' }, h('label', null, 'Signing key'), signKey),
          h('label', { class: 'form-row form-check' }, signAll, h('span', null, 'Sign all commits in this repository')),
          h('div', { class: 'form-row' }, h('label', null, 'Repository path'), h('code', null, c.path)));
        saveFn = async () => {
          await this.api.post('/config', { name: name.value.trim(), email: email.value.trim(), signing: { gpgsign: signAll.checked, key: signKey.value.trim(), format: signFormat.value } });
          this.signTouched = false;
          await this.loadConfig();
          toast('Settings saved', 'success', 1500);
        };
      } else if (t === 'ignore') {
        const { text } = await this.api.get('/gitignore');
        if (token !== showToken) return;
        const ta = h('textarea', { class: 'mono', rows: 18, spellcheck: 'false', 'data-testid': 'gitignore-text' });
        ta.value = text;
        bodyEl.append(h('p', { class: 'muted' }, 'One pattern per line. Example: node_modules/ or *.log'), ta);
        saveFn = async () => {
          await this.api.post('/gitignore', { text: ta.value });
          await this.refreshAll();
          toast('.gitignore saved', 'success', 1500);
        };
      } else if (t === 'tools') {
        // Close Settings first, then run the tool, so its dialog or new tab is not hidden behind Settings.
        const tool = (fn) => () => {
          const form = bodyEl.closest('form');
          if (form && form._close) form._close(null);
          setTimeout(fn, 0);
        };
        bodyEl.append(
          h('div', { class: 'tool-list' },
            h('button', { type: 'button', class: 'btn', onclick: tool(() => this.applyPatchDialog()) }, 'Apply patch…'),
            h('button', { type: 'button', class: 'btn', 'data-testid': 'tool-lfs', onclick: tool(() => this.lfsDialog()) }, 'Git LFS…'),
            h('button', { type: 'button', class: 'btn', 'data-testid': 'tool-worktree', onclick: tool(() => this.worktreeDialog()) }, 'New worktree…'),
            h('button', { type: 'button', class: 'btn', onclick: tool(() => this.addSubmoduleDialog()) }, 'Add submodule…'),
            h('button', { type: 'button', class: 'btn', onclick: tool(() => this.run('Update submodules', () => this.api.post('/submodule/update', {}), { success: 'Submodules updated' })) }, 'Update submodules'),
            h('button', { type: 'button', class: 'btn', onclick: tool(() => this.confirmThen('Remove untracked files?', 'Delete all untracked files and folders (ignored files are kept)? You cannot undo this.', () => this.run('Clean', () => this.api.post('/clean', { directories: true }), { success: 'Untracked files removed' }), 'Remove')) }, 'Remove untracked files…'),
            h('button', { type: 'button', class: 'btn', onclick: tool(() => this.toggleBottom('log', true)) }, 'Show command log'),
            h('button', { type: 'button', class: 'btn', onclick: () => copyText(this.repo.path) }, 'Copy repository path')));
      }
    };
    for (const [id, label] of Object.entries(tabs)) tabBar.appendChild(h('button', { type: 'button', class: 'tab', role: 'tab', dataset: { tab: id }, onclick: () => show(id) }, label));
    show(tab);
    await modal({
      title: `Repository settings: ${this.repo.name}`,
      body: h('div', null, tabBar, bodyEl),
      width: 700,
      buttons: [
        { label: 'Close' },
        { label: 'Save', primary: true, testid: 'settings-save', onClick: async () => { if (saveFn) await saveFn(); else return true; return current === 'remotes' ? true : undefined; } },
      ],
    });
  },
};
