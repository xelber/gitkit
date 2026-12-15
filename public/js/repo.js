// One open repository: toolbar, sidebar, File status / History / Search views, and bottom panel.
import { repoApi } from './api.js';
import { h, clear, icon, toast, showError, busy, contextMenu, copyText, splitter, relTime, STATUS_LABEL } from './ui.js';
import { renderDiff, renderImageDiff, IMAGE_EXT } from './diff.js';
import { CommitBrowser } from './history.js';
import { actions } from './actions.js';

export class RepoView {
  constructor(app, repo) {
    this.app = app;
    this.repo = repo;
    this.api = repoApi(repo.id);
    this.view = localStorage.getItem(`gk.view.${repo.id}`) || 'status';
    this.status = null;
    this.refs = null;
    this.config = null;
    this.statusSig = '';
    this.selectedFiles = { area: null, paths: new Set() };
    this.collapsed = JSON.parse(localStorage.getItem('gk.collapsed') || '{}');
    this.build();
  }

  // ---------- layout ----------
  build() {
    this.toolbar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Repository actions' });
    this.sidebar = h('nav', { class: 'sidebar', 'aria-label': 'Repository sidebar' });
    this.main = h('div', { class: 'main' });
    this.banner = h('div', { class: 'banner', hidden: true });
    this.statusView = this.buildStatusView();
    this.history = new CommitBrowser(this);
    this.searchView = new CommitBrowser(this, { search: true });
    this.main.append(this.banner, this.statusView, this.history.el, this.searchView.el);
    const sp = h('div', { class: 'splitter-h' });
    this.bottom = this.buildBottomPanel();
    this.statusbar = h('div', { class: 'statusbar' });
    this.el = h('div', { class: 'repo', dataset: { repo: this.repo.id } },
      this.toolbar,
      h('div', { class: 'repo-body' }, this.sidebar, sp, h('div', { class: 'main-col' }, this.main, this.bottom)),
      this.statusbar);
    splitter(sp, { target: this.sidebar, min: 160, max: 500, storageKey: 'gk.sidebarW' });
    this.buildToolbar();
    this.applyView();
  }

  buildToolbar() {
    const btn = (id, label, ic, onClick, title) => h('button', { class: 'tb-btn', 'data-testid': `tb-${id}`, title: title || label, onclick: onClick },
      h('span', { class: 'tb-icon' }, icon(ic, 20), h('span', { class: 'tb-badge', hidden: true })), h('span', { class: 'tb-label' }, label));
    this.tb = {
      commit: btn('commit', 'Commit', 'commit', () => this.focusCommit()),
      pull: btn('pull', 'Pull', 'pull', () => this.pullDialog()),
      push: btn('push', 'Push', 'push', () => this.pushDialog()),
      fetch: btn('fetch', 'Fetch', 'fetch', () => this.fetchDialog()),
      branch: btn('branch', 'Branch', 'branch', () => this.branchDialog()),
      merge: btn('merge', 'Merge', 'merge', () => this.mergeDialog()),
      stash: btn('stash', 'Stash', 'stash', () => this.stashDialog()),
      discard: btn('discard', 'Discard', 'discard', () => this.discardDialog()),
      tag: btn('tag', 'Tag', 'tag', () => this.tagDialog()),
      flow: btn('flow', 'Git Flow', 'flow', () => this.flowDialog()),
      terminal: btn('terminal', 'Terminal', 'terminal', () => this.toggleBottom('terminal'), 'Terminal and command log'),
      settings: btn('settings', 'Settings', 'settings', () => this.repoSettingsDialog(), 'Repository settings'),
    };
    const t = this.tb;
    this.toolbar.append(
      t.commit, t.pull, t.push, t.fetch, h('span', { class: 'tb-sep' }),
      t.branch, t.merge, h('span', { class: 'tb-sep' }),
      t.stash, t.discard, t.tag, h('span', { class: 'tb-sep' }), t.flow,
      h('span', { class: 'spacer' }),
      t.terminal, t.settings);
  }

  setBadge(name, n) {
    const b = this.tb[name].querySelector('.tb-badge');
    b.hidden = !n;
    b.textContent = n > 99 ? '99+' : String(n);
  }

  buildStatusView() {
    this.stagedList = h('div', { class: 'file-list', role: 'listbox', 'aria-label': 'Staged files', 'data-testid': 'staged-list' });
    this.unstagedList = h('div', { class: 'file-list', role: 'listbox', 'aria-label': 'Unstaged files', 'data-testid': 'unstaged-list' });
    this.stagedHead = h('div', { class: 'pane-header' });
    this.unstagedHead = h('div', { class: 'pane-header' });
    const stagedPane = h('div', { class: 'pane staged-pane' }, this.stagedHead, this.stagedList);
    const unstagedPane = h('div', { class: 'pane unstaged-pane' }, this.unstagedHead, this.unstagedList);
    const spv = h('div', { class: 'splitter-v' });
    this.filePanes = h('div', { class: 'file-panes' }, stagedPane, spv, unstagedPane);
    splitter(spv, { direction: 'vertical', target: stagedPane, min: 60, max: 1200, storageKey: 'gk.stagedH' });
    this.statusDiffHead = h('div', { class: 'diff-toolbar' });
    this.statusDiffBody = h('div', { class: 'diff-body', 'data-testid': 'status-diff' });
    const sph = h('div', { class: 'splitter-h' });
    const top = h('div', { class: 'status-top' }, this.filePanes, sph, h('div', { class: 'diff-pane' }, this.statusDiffHead, this.statusDiffBody));
    splitter(sph, { target: this.filePanes, min: 220, max: 1000, storageKey: 'gk.filePanesW' });
    this.commitBox = this.buildCommitBox();
    const spc = h('div', { class: 'splitter-v' });
    splitter(spc, { direction: 'vertical', target: this.commitBox, min: 110, max: 600, storageKey: 'gk.commitH', reverse: true });
    return h('div', { class: 'status-view' }, top, spc, this.commitBox);
  }

  buildCommitBox() {
    this.commitUser = h('div', { class: 'commit-user' });
    this.commitMsg = h('textarea', { class: 'commit-msg', placeholder: 'Commit message (Ctrl/Cmd+Enter to commit)', 'aria-label': 'Commit message', 'data-testid': 'commit-message', rows: 3 });
    this.commitMsg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        this.doCommit();
      }
    });
    this.commitMsg.addEventListener('input', () => this.updateCommitButton());
    const opt = (label, testid, onchange) => {
      const input = h('input', { type: 'checkbox', 'data-testid': testid, onchange });
      return [h('label', { class: 'check-inline' }, input, h('span', null, label)), input];
    };
    let pushLabel;
    [pushLabel, this.optPush] = opt('Push changes immediately', 'opt-push', () => localStorage.setItem('gk.pushAfterCommit', this.optPush.checked ? '1' : '0'));
    this.optPush.checked = localStorage.getItem('gk.pushAfterCommit') === '1';
    this.pushLabel = pushLabel;
    let amendLabel;
    [amendLabel, this.optAmend] = opt('Amend last commit', 'opt-amend', () => this.onAmendToggle());
    let signLabel;
    [signLabel, this.optSignoff] = opt('Sign off', 'opt-signoff');
    let hookLabel;
    [hookLabel, this.optNoVerify] = opt('Bypass commit hooks', 'opt-noverify');
    let signLabel2;
    [signLabel2, this.optSign] = opt('Sign commit (GPG/SSH)', 'opt-sign', () => { this.signTouched = true; });
    this.signLabel = signLabel2;
    this.commitBtn = h('button', { class: 'btn btn-primary', 'data-testid': 'commit-btn', onclick: () => this.doCommit() }, 'Commit');
    this.commitHint = h('span', { class: 'commit-hint' });
    return h('div', { class: 'commit-box' },
      this.commitUser,
      this.commitMsg,
      h('div', { class: 'commit-opts' }, pushLabel, amendLabel, signLabel, this.signLabel, hookLabel, h('span', { class: 'spacer' }), this.commitHint,
        h('button', { class: 'btn', onclick: () => { this.commitMsg.value = ''; this.optAmend.checked = false; this.updateCommitButton(); } }, 'Cancel'),
        this.commitBtn));
  }

  buildBottomPanel() {
    this.termOut = h('pre', { class: 'term-out', 'data-testid': 'terminal-output', 'aria-live': 'polite' });
    this.termInput = h('input', { class: 'term-input mono', placeholder: 'git status', 'aria-label': 'Git command', 'data-testid': 'terminal-input', spellcheck: 'false', autocomplete: 'off' });
    const history = [];
    let hi = 0;
    this.termInput.addEventListener('keydown', async (e) => {
      if (e.key === 'ArrowUp') {
        if (hi > 0) this.termInput.value = history[--hi];
        e.preventDefault();
      } else if (e.key === 'ArrowDown') {
        this.termInput.value = hi < history.length - 1 ? history[++hi] : ((hi = history.length), '');
        e.preventDefault();
      }
      if (e.key !== 'Enter') return;
      const cmd = this.termInput.value.trim();
      if (!cmd) return;
      history.push(cmd);
      hi = history.length;
      this.termInput.value = '';
      this.termOut.append(h('div', { class: 'term-cmd' }, `$ ${cmd.startsWith('git') ? cmd : 'git ' + cmd}`));
      try {
        const r = await this.api.post('/terminal', { command: cmd });
        if (r.stdout) this.termOut.append(h('div', null, r.stdout));
        if (r.stderr) this.termOut.append(h('div', { class: r.code ? 'term-err' : 'term-info' }, r.stderr));
        if (r.code) this.termOut.append(h('div', { class: 'term-err' }, `exit code ${r.code}`));
      } catch (err) {
        this.termOut.append(h('div', { class: 'term-err' }, err.message));
      }
      this.termOut.scrollTop = this.termOut.scrollHeight;
      this.refreshAll();
    });
    this.logList = h('div', { class: 'cmd-log', 'data-testid': 'command-log' });
    this.bottomTabs = {};
    const tab = (id, label) => (this.bottomTabs[id] = h('button', { class: 'ptab', role: 'tab', onclick: () => this.toggleBottom(id, true) }, label));
    this.bottomBodies = {
      terminal: h('div', { class: 'term' }, this.termOut, h('div', { class: 'term-line' }, h('span', { class: 'mono prompt' }, 'git'), this.termInput)),
      log: this.logList,
    };
    const panel = h('div', { class: 'bottom-panel', hidden: true },
      h('div', { class: 'panel-tabs', role: 'tablist' }, tab('terminal', 'Terminal'), tab('log', 'Command log'), h('span', { class: 'spacer' }),
        h('button', { class: 'icon-btn', title: 'Close panel', onclick: () => this.toggleBottom(null) }, icon('x'))),
      this.bottomBodies.terminal, this.bottomBodies.log);
    return panel;
  }

  async toggleBottom(which, force) {
    const open = !this.bottom.hidden && this.bottomWhich === which;
    if (!which || (open && !force)) {
      this.bottom.hidden = true;
      this.bottomWhich = null;
      return;
    }
    this.bottom.hidden = false;
    this.bottomWhich = which;
    for (const [id, el] of Object.entries(this.bottomBodies)) el.hidden = id !== which;
    for (const [id, el] of Object.entries(this.bottomTabs)) el.classList.toggle('active', id === which);
    if (which === 'terminal') this.termInput.focus();
    if (which === 'log') this.renderCommandLog();
  }

  async renderCommandLog() {
    const list = await this.api.get('/commands').catch(() => []);
    clear(this.logList);
    if (!list.length) this.logList.appendChild(h('div', { class: 'empty' }, 'No git commands have changed this repository yet in this session.'));
    for (const c of list.slice().reverse()) {
      this.logList.appendChild(h('details', { class: `cmd ${c.code ? 'failed' : ''}` },
        h('summary', null, h('span', { class: 'cmd-time' }, new Date(c.time).toLocaleTimeString()), h('code', null, `git ${c.args.join(' ')}`), h('span', { class: 'cmd-ms' }, `${c.ms} ms`), c.code ? h('span', { class: 'cmd-code' }, `exit ${c.code}`) : null),
        c.output ? h('pre', null, c.output) : null));
    }
  }

  // ---------- view switching ----------
  setView(v) {
    this.view = v;
    localStorage.setItem(`gk.view.${this.repo.id}`, v);
    this.applyView();
    if (v === 'history') this.history.load(true);
    if (v === 'search') setTimeout(() => this.searchView.searchInput && this.searchView.searchInput.focus(), 0);
    if (v === 'status') this.loadStatusDiff();
  }

  applyView() {
    this.statusView.hidden = this.view !== 'status';
    this.history.el.hidden = this.view !== 'history';
    this.searchView.el.hidden = this.view !== 'search';
    for (const el of this.sidebar.querySelectorAll('.ws-item')) el.classList.toggle('active', el.dataset.view === this.view);
  }

  // ---------- data ----------
  async init() {
    await this.refreshAll();
    if (this.view === 'history') this.history.load(true);
  }

  async refreshAll() {
    await Promise.all([this.refreshStatus(true), this.refreshRefs(), this.loadConfig()]);
    if (this.view === 'history') await this.history.load(true);
    if (!this.bottom.hidden && this.bottomWhich === 'log') this.renderCommandLog();
  }

  async loadConfig() {
    try {
      this.config = await this.api.get('/config');
    } catch {
      this.config = null;
    }
    const c = this.config;
    if (c && c.signing && !this.signTouched) this.optSign.checked = !!c.signing.gpgsign;
    const name = (c && (c.local.name || c.global.name)) || '';
    const email = (c && (c.local.email || c.global.email)) || '';
    clear(this.commitUser).append(
      h('span', { class: 'avatar' }, (name || '?').split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase()),
      name ? h('span', null, `${name} <${email}>`) : h('span', { class: 'warn-text' }, 'No author identity. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); this.repoSettingsDialog('advanced'); } }, 'Set your name and email')));
  }

  async refreshStatus(force = false) {
    // Ignore a response if a newer request started after it (an old poll must not undo new data).
    const seq = (this._statusSeq = (this._statusSeq || 0) + 1);
    let st;
    try {
      st = await this.api.get('/status');
      if (seq !== this._statusSeq) return;
    } catch (e) {
      if (e.status === 404) {
        this.showMissing(e.message);
        return;
      }
      throw e;
    }
    const sig = JSON.stringify(st);
    const prev = this.status;
    this.status = st;
    if (sig === this.statusSig && !force) return;
    this.statusSig = sig;
    this.renderStatus();
    this.renderBanner();
    this.renderStatusbar();
    this.setBadge('commit', st.files.length);
    if (prev && (prev.headSha !== st.headSha || prev.branch !== st.branch || prev.stashCount !== st.stashCount)) {
      await this.refreshRefs();
      if (this.view === 'history') this.history.load(true);
    } else if (this.view === 'history' && prev && (prev.files.length > 0) !== (st.files.length > 0)) {
      this.history.render();
    }
  }

  showMissing(msg) {
    clear(this.main).appendChild(h('div', { class: 'empty big' }, icon('alert', 32), h('p', null, msg), h('p', null, 'The folder was moved or deleted. Remove this bookmark or restore the folder.')));
  }

  async refreshRefs() {
    try {
      this.refs = await this.api.get('/refs');
    } catch (e) {
      if (e.status !== 404) showError(e, 'Cannot load branches');
      return;
    }
    this.worktrees = await this.api.get('/worktrees').catch(() => []);
    this.renderSidebar();
    const cur = this.refs.branches.find((b) => b.current);
    this.setBadge('pull', cur ? cur.behind : 0);
    this.setBadge('push', cur ? cur.ahead : 0);
    this.renderStatusbar();
    this.app.updateTab(this);
  }

  /** Called by the app timer: cheap status poll. */
  async tick() {
    try {
      await this.refreshStatus(false);
    } catch { /* ignore poll errors */ }
  }

  // ---------- sidebar ----------
  renderSidebar() {
    const r = this.refs;
    const st = this.status;
    clear(this.sidebar);
    const section = (id, title, count, children, extraBtn) => {
      const collapsed = !!this.collapsed[id];
      const sec = h('div', { class: `sb-section ${collapsed ? 'collapsed' : ''}`, dataset: { section: id } },
        h('div', { class: 'sb-head' },
          h('button', { class: 'sb-toggle', 'aria-expanded': String(!collapsed), onclick: () => {
            this.collapsed[id] = !this.collapsed[id];
            localStorage.setItem('gk.collapsed', JSON.stringify(this.collapsed));
            sec.classList.toggle('collapsed');
          } }, icon('chevron', 12), h('span', null, title), count != null ? h('span', { class: 'sb-count' }, count) : null),
          extraBtn || null),
        h('div', { class: 'sb-items' }, children));
      this.sidebar.appendChild(sec);
    };
    // A single click jumps to the commit in History. Wait a moment, so a double-click (checkout) cancels it.
    const later = (fn) => (e) => {
      clearTimeout(this._clickTimer);
      if (e.detail > 1) return;
      this._clickTimer = setTimeout(fn, 250);
    };
    const now = (fn) => (e) => {
      clearTimeout(this._clickTimer);
      fn(e);
    };
    const item = (props, ...children) => h('div', { class: 'sb-item', tabindex: 0, ...props, onkeydown: (e) => { if (e.key === 'Enter') e.currentTarget.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { const b = e.currentTarget.getBoundingClientRect(); e.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.left + 20, clientY: b.bottom })); } } }, ...children);
    const ws = (id, label, ic, badge) => h('div', { class: `sb-item ws-item ${this.view === id ? 'active' : ''}`, tabindex: 0, role: 'button', 'data-testid': `nav-${id}`, dataset: { view: id }, onclick: () => this.setView(id), onkeydown: (e) => { if (e.key === 'Enter') this.setView(id); } },
      icon(ic, 14), h('span', { class: 'sb-name' }, label), badge ? h('span', { class: 'sb-badge' }, badge) : null);
    section('workspace', 'WORKSPACE', null, [
      ws('status', 'File status', 'file', st && st.files.length ? st.files.length : null),
      ws('history', 'History', 'history'),
      ws('search', 'Search', 'search'),
    ]);
    if (!r) return;
    section('branches', 'BRANCHES', r.branches.length, r.branches.map((b) => item({
      class: `sb-item ${b.current ? 'current' : ''}`,
      'data-testid': `branch-${b.name}`,
      title: `${b.name}${b.upstream ? ` → ${b.upstream}` : ''}${b.gone ? ' (upstream gone)' : ''}\n${b.subject}`,
      onclick: later(() => this.history.jumpTo(b.name)),
      ondblclick: now(() => !b.current && this.checkoutBranch(b.name)),
      oncontextmenu: (e) => { e.preventDefault(); this.branchMenu(e, b); },
    }, b.current ? icon('check', 14) : icon('branch', 14), h('span', { class: 'sb-name' }, b.name),
    b.ahead ? h('span', { class: 'sb-ab', title: `${b.ahead} commit(s) to push` }, `↑${b.ahead}`) : null,
    b.behind ? h('span', { class: 'sb-ab', title: `${b.behind} commit(s) to pull` }, `↓${b.behind}`) : null,
    b.gone ? h('span', { class: 'sb-ab gone', title: 'Upstream branch was deleted' }, 'gone') : null)),
    h('button', { class: 'icon-btn tiny', title: 'New branch', onclick: () => this.branchDialog() }, icon('plus', 12)));
    section('tags', 'TAGS', r.tags.length, r.tags.slice().sort((a, b) => b.date - a.date).map((t) => item({
      'data-testid': `tag-${t.name}`,
      title: `${t.name}${t.annotated ? ` — ${t.subject}` : ''}`,
      onclick: later(() => this.history.jumpTo(`refs/tags/${t.name}`)),
      ondblclick: now(() => this.checkoutCommitDialog({ sha: t.sha, label: t.name })),
      oncontextmenu: (e) => { e.preventDefault(); this.tagMenu(e, t); },
    }, icon('tag', 14), h('span', { class: 'sb-name' }, t.name))),
    h('button', { class: 'icon-btn tiny', title: 'New tag', onclick: () => this.tagDialog() }, icon('plus', 12)));
    const remoteItems = [];
    for (const rm of r.remotes) {
      const key = `remote:${rm.name}`;
      const collapsed = this.collapsed[key] !== false;
      const branches = r.remoteBranches.filter((b) => b.remote === rm.name);
      const sub = h('div', { class: `sb-sub ${collapsed ? 'collapsed' : ''}` }, branches.map((b) => item({
        class: 'sb-item sb-nested',
        'data-testid': `remote-branch-${b.name}`,
        title: `${b.name}\n${b.subject}`,
        onclick: later(() => this.history.jumpTo(`refs/remotes/${b.name}`)),
        ondblclick: now(() => this.checkoutRemoteDialog(b)),
        oncontextmenu: (e) => { e.preventDefault(); this.remoteBranchMenu(e, b); },
      }, icon('branch', 14), h('span', { class: 'sb-name' }, b.branch))));
      remoteItems.push(item({
        'data-testid': `remote-${rm.name}`,
        title: rm.fetchUrl,
        onclick: () => {
          this.collapsed[key] = !sub.classList.contains('collapsed');
          localStorage.setItem('gk.collapsed', JSON.stringify(this.collapsed));
          sub.classList.toggle('collapsed');
        },
        oncontextmenu: (e) => { e.preventDefault(); this.remoteMenu(e, rm); },
      }, icon('cloud', 14), h('span', { class: 'sb-name' }, rm.name), h('span', { class: 'sb-count' }, branches.length)), sub);
    }
    section('remotes', 'REMOTES', r.remotes.length, remoteItems, h('button', { class: 'icon-btn tiny', title: 'Add remote', onclick: () => this.remoteDialog() }, icon('plus', 12)));
    section('stashes', 'STASHES', r.stashes.length, r.stashes.map((s) => item({
      'data-testid': `stash-${s.ref}`,
      title: `${s.ref}: ${s.message}\n${relTime(s.date)}`,
      onclick: () => this.stashViewDialog(s),
      oncontextmenu: (e) => { e.preventDefault(); this.stashMenu(e, s); },
    }, icon('stash', 14), h('span', { class: 'sb-name' }, s.message.replace(/^On [^:]+: /, '').replace(/^WIP on [^:]+: /, 'WIP: ')))));
    const wts = this.worktrees || [];
    if (wts.length > 1) {
      section('worktrees', 'WORKTREES', wts.length, wts.map((w) => item({
        class: `sb-item ${w.current ? 'current' : ''}`,
        'data-testid': `worktree-${w.path.split(/[\\/]/).pop()}`,
        title: `${w.path}\n${w.branch || (w.detached ? 'detached' : '')}`,
        ondblclick: () => !w.current && this.app.addAndOpen(w.path),
        oncontextmenu: (e) => { e.preventDefault(); this.worktreeMenu(e, w); },
      }, icon('folder', 14), h('span', { class: 'sb-name' }, w.path.split(/[\\/]/).pop()), h('span', { class: 'sb-ab' }, w.branch || 'detached'))),
      h('button', { class: 'icon-btn tiny', title: 'New worktree', onclick: () => this.worktreeDialog() }, icon('plus', 12)));
    }
    if (r.submodules.length) {
      section('submodules', 'SUBMODULES', r.submodules.length, r.submodules.map((s) => item({
        title: `${s.path} (${s.state}) ${s.sha.slice(0, 7)}`,
        ondblclick: () => this.openSubmodule(s),
        oncontextmenu: (e) => { e.preventDefault(); this.submoduleMenu(e, s); },
      }, icon('box', 14), h('span', { class: 'sb-name' }, s.path), s.state !== 'ok' ? h('span', { class: 'sb-ab' }, s.state) : null)));
    }
  }

  // ---------- status bar & banner ----------
  renderStatusbar() {
    const st = this.status;
    if (!st) return;
    const cur = this.refs && this.refs.branches.find((b) => b.current);
    clear(this.statusbar).append(
      h('span', { class: 'sbar-item', 'data-testid': 'current-branch' }, icon('branch', 12), st.detached ? `HEAD detached at ${(st.headSha || '').slice(0, 7)}` : st.branch || '(no branch)'),
      st.upstream ? h('span', { class: 'sbar-item' }, icon('cloud', 12), st.upstream, ` ↑${st.ahead} ↓${st.behind}`) : (cur ? h('span', { class: 'sbar-item muted' }, 'no upstream') : null),
      h('span', { class: 'sbar-item' }, `${st.files.length} changed file${st.files.length === 1 ? '' : 's'}`),
      st.stashCount ? h('span', { class: 'sbar-item' }, icon('stash', 12), `${st.stashCount} stash${st.stashCount === 1 ? '' : 'es'}`) : null,
      st.state ? h('span', { class: 'sbar-item warn-text' }, icon('alert', 12), `${st.state} in progress`) : null,
      h('span', { class: 'spacer' }),
      h('span', { class: 'sbar-item muted', title: this.repo.path }, this.repo.path));
  }

  renderBanner() {
    const st = this.status;
    if (!st || !st.state) {
      this.banner.hidden = true;
      return;
    }
    const conflicts = st.files.filter((f) => f.conflicted).length;
    const names = { merge: 'A merge', rebase: 'A rebase', 'cherry-pick': 'A cherry-pick', revert: 'A revert', am: 'Applying patches', bisect: 'A bisect' };
    const btn = (label, action, cls = '') => h('button', { class: `btn btn-sm ${cls}`, 'data-testid': `op-${action}`, onclick: () => this.operation(action) }, label);
    clear(this.banner).append(
      icon('alert', 16),
      st.state === 'bisect' ? h('span', null, 'Bisect is running. Test the checked-out commit, then mark it good or bad.') : h('span', null, `${names[st.state] || st.state} is in progress. `, conflicts ? `${conflicts} file(s) have conflicts. Resolve them, then continue.` : 'No conflicts are left. You can continue.'),
      h('span', { class: 'spacer' }),
      st.state === 'bisect' ? [
        h('button', { class: 'btn btn-sm', 'data-testid': 'bisect-good', onclick: () => this.bisectMark('good') }, 'Current is good'),
        h('button', { class: 'btn btn-sm', 'data-testid': 'bisect-bad', onclick: () => this.bisectMark('bad') }, 'Current is bad'),
        h('button', { class: 'btn btn-sm', onclick: () => this.bisectMark('skip') }, 'Skip')] : null,
      st.state !== 'bisect' ? btn(st.state === 'merge' ? 'Commit merge' : 'Continue', 'continue', 'btn-primary') : null,
      st.state === 'rebase' || st.state === 'cherry-pick' || st.state === 'revert' ? btn('Skip', 'skip') : null,
      btn(st.state === 'bisect' ? 'Stop bisect' : 'Abort', 'abort', 'btn-danger-outline'));
    this.banner.hidden = false;
    if (st.state === 'merge' && st.mergeMsg && !this.commitMsg.value) this.commitMsg.value = st.mergeMsg;
  }

  // ---------- File status ----------
  renderStatus() {
    const st = this.status;
    const staged = st.files.filter((f) => f.staged && !f.conflicted);
    const unstaged = st.files.filter((f) => f.unstaged || f.conflicted);
    const hdr = (el, title, count, buttons) => clear(el).append(h('span', { class: 'pane-title' }, `${title} (${count})`), h('span', { class: 'spacer' }), buttons);
    hdr(this.stagedHead, 'Staged files', staged.length,
      h('button', { class: 'btn btn-sm', disabled: !staged.length, 'data-testid': 'unstage-all', onclick: () => this.run('Unstage all', () => this.api.post('/unstage-all')) }, 'Unstage all'));
    hdr(this.unstagedHead, 'Unstaged files', unstaged.length, [
      h('button', { class: 'btn btn-sm', disabled: !unstaged.length, 'data-testid': 'stage-all', onclick: () => this.run('Stage all', () => this.api.post('/stage-all')) }, 'Stage all'),
    ]);
    this.renderFileList(this.stagedList, staged, 'staged');
    this.renderFileList(this.unstagedList, unstaged, 'unstaged');
    // Keep selection when possible.
    const sel = this.selectedFiles;
    const pool = sel.area === 'staged' ? staged : unstaged;
    const still = [...sel.paths].filter((p) => pool.some((f) => f.path === p));
    if (!still.length) {
      const first = unstaged[0] ? ['unstaged', unstaged[0]] : staged[0] ? ['staged', staged[0]] : null;
      this.selectedFiles = first ? { area: first[0], paths: new Set([first[1].path]) } : { area: null, paths: new Set() };
    } else this.selectedFiles.paths = new Set(still);
    this.markFileSelection();
    this.loadStatusDiff();
    this.updateCommitButton();
    if (this.refs) {
      const ws = this.sidebar.querySelector('.ws-item[data-view="status"] .sb-badge');
      if (ws) ws.textContent = st.files.length || '';
      else if (st.files.length) this.renderSidebar();
    }
  }

  fileCode(f, area) {
    if (f.conflicted) return 'C';
    if (f.untracked) return '?';
    return area === 'staged' ? f.index : f.worktree;
  }

  renderFileList(list, files, area) {
    clear(list);
    if (!files.length) {
      list.appendChild(h('div', { class: 'empty small' }, area === 'staged' ? 'No staged files' : 'No changes in the working copy'));
      return;
    }
    for (const f of files) {
      const code = this.fileCode(f, area);
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '';
      const name = f.path.slice(dir.length);
      const label = { C: 'Conflict', '?': 'Untracked' }[code] || STATUS_LABEL[code] || code;
      const check = h('input', {
        type: 'checkbox',
        checked: area === 'staged',
        title: area === 'staged' ? 'Unstage' : f.conflicted ? 'Mark as resolved' : 'Stage',
        'aria-label': `${area === 'staged' ? 'Unstage' : 'Stage'} ${f.path}`,
        onclick: (e) => {
          e.stopPropagation();
          const targets = this.selectedFiles.area === area && this.selectedFiles.paths.has(f.path) ? [...this.selectedFiles.paths] : [f.path];
          if (area === 'staged') this.run('Unstage', () => this.api.post('/unstage', { paths: targets }));
          else this.run('Stage', () => this.api.post('/stage', { paths: targets }));
        },
      });
      const item = h('div', {
        class: 'file-item',
        role: 'option',
        tabindex: 0,
        title: f.origPath ? `${f.origPath} → ${f.path}` : f.path,
        dataset: { path: f.path, area },
        onclick: (e) => this.onFileClick(e, area, f, files),
        ondblclick: () => {
          if (area === 'staged') this.run('Unstage', () => this.api.post('/unstage', { paths: [f.path] }));
          else this.run('Stage', () => this.api.post('/stage', { paths: [f.path] }));
        },
        onkeydown: (e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const sib = e.key === 'ArrowDown' ? item.nextElementSibling : item.previousElementSibling;
            if (sib && sib.classList.contains('file-item')) {
              sib.focus();
              sib.click();
            }
          } else if (e.key === ' ') {
            e.preventDefault();
            check.click();
          }
        },
        oncontextmenu: (e) => {
          e.preventDefault();
          if (!(this.selectedFiles.area === area && this.selectedFiles.paths.has(f.path))) this.onFileClick({}, area, f, files);
          this.fileMenu(e, area, files.filter((x) => this.selectedFiles.paths.has(x.path)));
        },
      }, check, h('span', { class: `st st-${code === '?' ? 'Q' : code}`, title: label }, code), h('span', { class: 'fname' }, h('span', { class: 'fbase' }, name), dir ? h('span', { class: 'fdir' }, dir) : null));
      list.appendChild(item);
    }
  }

  onFileClick(e, area, f, files) {
    const sel = this.selectedFiles;
    if ((e.metaKey || e.ctrlKey) && sel.area === area) {
      if (sel.paths.has(f.path) && sel.paths.size > 1) sel.paths.delete(f.path);
      else sel.paths.add(f.path);
    } else if (e.shiftKey && sel.area === area && sel.paths.size) {
      const order = files.map((x) => x.path);
      const last = [...sel.paths].pop();
      const a = order.indexOf(last);
      const b = order.indexOf(f.path);
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) sel.paths.add(order[i]);
    } else {
      this.selectedFiles = { area, paths: new Set([f.path]) };
    }
    this.markFileSelection();
    this.loadStatusDiff();
  }

  markFileSelection() {
    const sel = this.selectedFiles;
    for (const el of this.statusView.querySelectorAll('.file-item')) {
      el.classList.toggle('selected', el.dataset.area === sel.area && sel.paths.has(el.dataset.path));
    }
  }

  diffParams() {
    const s = this.app.settings;
    return { context: s.diffContext ?? 3, ignoreWhitespace: !!s.ignoreWhitespace };
  }

  diffOptionsControls(onChange) {
    const s = this.app.settings;
    return h('span', { class: 'diff-opts' },
      h('select', { 'aria-label': 'Context lines', title: 'Lines of context', onchange: async (e) => { await this.app.saveSettings({ diffContext: +e.target.value }); onChange(); } },
        [0, 1, 3, 6, 12, 25, 100].map((n) => h('option', { value: n, selected: (s.diffContext ?? 3) === n }, `${n} lines of context`))),
      h('label', { class: 'check-inline' }, h('input', { type: 'checkbox', checked: !!s.ignoreWhitespace, onchange: async (e) => { await this.app.saveSettings({ ignoreWhitespace: e.target.checked }); onChange(); } }), 'Ignore whitespace'));
  }

  async loadStatusDiff() {
    if (this.view !== 'status' || !this.status) return;
    const sel = this.selectedFiles;
    const head = this.statusDiffHead;
    const body = this.statusDiffBody;
    if (!sel.area || !sel.paths.size) {
      clear(head);
      clear(body).appendChild(h('div', { class: 'diff-empty' }, this.status.files.length ? 'Select a file to see its changes' : 'Nothing to commit. The working copy is clean.'));
      return;
    }
    if (sel.paths.size > 1) {
      clear(head).append(h('span', { class: 'diff-path' }, `${sel.paths.size} files selected`));
      clear(body).appendChild(h('div', { class: 'diff-empty' }, `${sel.paths.size} files selected. Use the right-click menu for actions on all of them.`));
      return;
    }
    const path = [...sel.paths][0];
    const f = this.status.files.find((x) => x.path === path);
    if (!f) return;
    const area = sel.area;
    const token = (this._diffToken = Symbol());
    const fileBtns = [];
    if (f.conflicted) {
      fileBtns.push(h('button', { class: 'btn btn-sm', 'data-testid': 'resolve-mine', onclick: () => this.resolve([f.path], 'ours') }, 'Resolve using Mine'));
      fileBtns.push(h('button', { class: 'btn btn-sm', 'data-testid': 'resolve-theirs', onclick: () => this.resolve([f.path], 'theirs') }, 'Resolve using Theirs'));
      fileBtns.push(h('button', { class: 'btn btn-sm', 'data-testid': 'edit-merge', onclick: () => this.mergeEditorDialog(f.path) }, 'Edit result…'));
      fileBtns.push(h('button', { class: 'btn btn-sm btn-primary', 'data-testid': 'mark-resolved', onclick: () => this.resolve([f.path], 'mark') }, 'Mark resolved'));
    } else if (area === 'unstaged') {
      fileBtns.push(h('button', { class: 'btn btn-sm', 'data-testid': 'stage-file', onclick: () => this.run('Stage', () => this.api.post('/stage', { paths: [f.path] })) }, 'Stage file'));
      fileBtns.push(h('button', { class: 'btn btn-sm btn-danger-outline', 'data-testid': 'discard-file', onclick: () => this.discardFiles([f]) }, 'Discard file'));
    } else {
      fileBtns.push(h('button', { class: 'btn btn-sm', 'data-testid': 'unstage-file', onclick: () => this.run('Unstage', () => this.api.post('/unstage', { paths: [f.path] })) }, 'Unstage file'));
    }
    clear(head).append(
      h('span', { class: 'diff-path', title: f.path }, f.origPath && area === 'staged' ? `${f.origPath} → ${f.path}` : f.path),
      h('span', { class: 'spacer' }), fileBtns, this.diffOptionsControls(() => this.loadStatusDiff()));
    if (IMAGE_EXT.test(f.path)) {
      const hasHead = !!this.status.headSha;
      if (area === 'staged') renderImageDiff(body, hasHead && f.index !== 'A' ? this.api.fileUrl(f.origPath || f.path, 'HEAD') : null, f.index === 'D' ? null : this.api.fileUrl(f.path, 'INDEX') + `&t=${Date.now()}`);
      else renderImageDiff(body, f.untracked ? null : this.api.fileUrl(f.path, 'INDEX'), f.worktree === 'D' ? null : this.api.fileUrl(f.path, 'WORKTREE') + `&t=${Date.now()}`);
      return;
    }
    try {
      const d = await this.api.get('/diff', { path: f.path, staged: area === 'staged', untracked: f.untracked, origPath: area === 'staged' ? f.origPath : undefined, ...this.diffParams() });
      if (token !== this._diffToken) return;
      const mode = f.conflicted ? 'readonly' : f.untracked ? 'untracked' : area;
      renderDiff(body, d.files[0], {
        mode,
        onError: (e) => showError(e, 'Cannot apply the selected lines'),
        emptyText: f.conflicted ? 'Conflicted file. Choose a resolution above.' : 'No changes',
        onApply: ({ patch, reverse, cached, label }) => {
          const go = () => this.run(label, () => this.api.post('/apply', { patch, reverse, cached }));
          if (!cached) this.confirmThen(`${label}?`, 'The selected changes will be lost. You cannot undo this.', go, 'Discard');
          else go();
        },
      });
    } catch (e) {
      showError(e, 'Cannot load diff');
    }
  }

  // ---------- commit ----------
  updateCommitButton() {
    if (!this.status) return;
    const staged = this.status.files.filter((f) => f.staged && !f.conflicted).length;
    const conflicts = this.status.files.some((f) => f.conflicted);
    const can = (staged > 0 || this.optAmend.checked || this.status.state === 'merge') && !conflicts;
    this.commitBtn.disabled = !can;
    this.commitBtn.textContent = this.status.state === 'merge' ? 'Commit merge' : this.optAmend.checked ? 'Amend commit' : 'Commit';
    this.commitHint.textContent = conflicts ? 'Resolve conflicts first' : staged ? `${staged} file${staged === 1 ? '' : 's'} staged` : 'Stage files to commit';
    const up = this.status.upstream || (this.refs && this.refs.remotes[0] ? `${this.refs.remotes.find((r) => r.name === 'origin') ? 'origin' : this.refs.remotes[0].name}/${this.status.branch}` : null);
    this.pushLabel.querySelector('span').textContent = up ? `Push changes immediately to ${up}` : 'Push changes immediately (no remote)';
    this.optPush.disabled = !up;
  }

  focusCommit() {
    this.setView('status');
    this.commitMsg.focus();
  }

  async onAmendToggle() {
    if (!this.optAmend.checked && this._msgBeforeAmend != null) {
      this.commitMsg.value = this._msgBeforeAmend;
      this._msgBeforeAmend = null;
    }
    if (this.optAmend.checked) {
      try {
        const { message } = await this.api.get('/head-message');
        if (!message) {
          this.optAmend.checked = false;
          toast('There is no commit to amend yet.', 'warn');
        } else {
          this._msgBeforeAmend = this.commitMsg.value;
          this.commitMsg.value = message;
        }
      } catch (e) {
        showError(e);
      }
    }
    this.updateCommitButton();
  }

  async doCommit() {
    if (this.commitBtn.disabled) return;
    const message = this.commitMsg.value.trim();
    if (!message && !this.optAmend.checked) {
      toast('Type a commit message first.', 'warn');
      this.commitMsg.focus();
      return;
    }
    const body = {
      message,
      amend: this.optAmend.checked,
      signoff: this.optSignoff.checked,
      noVerify: this.optNoVerify.checked,
      sign: this.optSign.checked,
      push: this.optPush.checked && !this.optPush.disabled,
    };
    if (body.amend && this.refs && this.status.upstream && this.status.ahead === 0) {
      const ok = await this.confirmAsync('Amend a pushed commit?', 'The last commit is already on the remote. If you amend it, you must force push. Continue?', 'Amend');
      if (!ok) return;
    }
    const r = await this.run(body.push ? 'Commit and push' : 'Commit', async () => {
      if (this.status.state === 'merge' && !body.amend) return this.api.post('/operation', { action: 'continue', message: message || undefined });
      return this.api.post('/commit', body);
    }, { success: body.push ? 'Committed and pushed' : 'Committed' });
    if (r) {
      this.commitMsg.value = '';
      this.optAmend.checked = false;
      this.updateCommitButton();
    }
  }

  // ---------- generic action runner ----------
  async run(label, fn, { success, refresh = true } = {}) {
    // Actions on one repository run one after another, in click order. Two git commands that
    // change the repository never run at the same time (no "index.lock" errors).
    this._busyRun = (this._busyRun || 0) + 1;
    const prev = this._queue || Promise.resolve();
    const next = prev.then(() => this.runNow(label, fn, { success, refresh }));
    this._queue = next.catch(() => {});
    try {
      return await next;
    } finally {
      this._busyRun--;
    }
  }

  async runNow(label, fn, { success, refresh = true } = {}) {
    let result = null;
    let error = null;
    try {
      result = await busy(`${label}…`, fn);
      if (result === undefined || result === null) result = { ok: true };
    } catch (e) {
      error = e;
    }
    // Refresh first, so the screen is up to date when the message shows.
    if (refresh) await this.refreshAll().catch(() => {});
    if (error) {
      showError(error, `${label} failed`);
      return null;
    }
    if (result.conflicts) {
      toast(`${label}: there are conflicts. Resolve them in File status, then continue.`, 'warn', 10000);
      this.setView('status');
    } else if (result.state) {
      toast(`${label} stopped: ${(result.output || '').split('\n')[0]}`, 'warn', 8000);
    } else if (success) toast(success, 'success', 2500);
    return result;
  }

  async confirmThen(title, message, fn, okLabel = 'OK') {
    if (await this.confirmAsync(title, message, okLabel)) return fn();
  }

  dispose() {
    this.el.remove();
  }
}

Object.assign(RepoView.prototype, actions);
export { copyText, contextMenu };
