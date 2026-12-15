// Repository browser: bookmarks, add existing, clone, create, scan.
import { api } from './api.js';
import { h, clear, icon, modal, formDialog, contextMenu, copyText, toast, showError, busy } from './ui.js';

/** Folder picker that browses the server's file system. Resolves with a path or null. */
export function pickFolder({ title = 'Choose folder', start, okLabel = 'Select this folder', repoOnly = false } = {}) {
  const pathInput = h('input', { type: 'text', class: 'mono', 'aria-label': 'Folder path', 'data-testid': 'picker-path' });
  const list = h('div', { class: 'picker-list', role: 'listbox' });
  const hidden = h('input', { type: 'checkbox' });
  let cur = null;
  let seq = 0;
  const load = async (p) => {
    const mine = ++seq;
    const typedBefore = pathInput.value;
    try {
      const d = await api.get('/api/fs/list', { path: p, hidden: hidden.checked });
      // A slow folder load must not replace a newer request, or text the user typed while it ran.
      if (mine !== seq || pathInput.value !== typedBefore) return;
      cur = d;
      pathInput.value = d.path;
      clear(list);
      if (d.parent) list.appendChild(h('div', { class: 'picker-item', tabindex: 0, ondblclick: () => load(d.parent), onclick: () => load(d.parent) }, icon('up', 14), '..'));
      for (const e of d.entries) {
        list.appendChild(h('div', { class: `picker-item ${e.isRepo ? 'is-repo' : ''}`, tabindex: 0, title: e.path, onclick: () => load(e.path), onkeydown: (ev) => { if (ev.key === 'Enter') load(e.path); } },
          icon(e.isRepo ? 'branch' : 'folder', 14), h('span', null, e.name), e.isRepo ? h('span', { class: 'badge' }, 'Git') : null));
      }
      if (!d.entries.length) list.appendChild(h('div', { class: 'empty small' }, 'No sub-folders'));
    } catch (e) {
      showError(e);
    }
  };
  pathInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      load(pathInput.value.trim());
    }
  });
  hidden.addEventListener('change', () => load(cur ? cur.path : start));
  load(start || localStorage.getItem('gk.lastFolder') || '');
  return modal({
    title,
    width: 620,
    body: h('div', { class: 'picker' }, h('div', { class: 'picker-bar' }, pathInput, h('button', { type: 'button', class: 'btn', onclick: () => load(pathInput.value.trim()) }, 'Go')), list,
      h('label', { class: 'check-inline' }, hidden, 'Show hidden folders')),
    buttons: [
      { label: 'Cancel' },
      {
        label: okLabel,
        primary: true,
        testid: 'picker-ok',
        onClick: () => {
          const p = pathInput.value.trim();
          if (repoOnly && cur && p === cur.path && !cur.isRepo) throw new Error('This folder is not a Git repository. Choose a folder with the "Git" badge.');
          localStorage.setItem('gk.lastFolder', cur && cur.path === p && cur.parent ? (repoOnly ? cur.parent : p) : p);
          return p;
        },
      },
    ],
  });
}

export class HomeView {
  constructor(app) {
    this.app = app;
    this.filter = '';
    this.list = h('div', { class: 'repo-list', 'data-testid': 'repo-list' });
    const search = h('input', { type: 'search', placeholder: 'Filter repositories…', 'aria-label': 'Filter repositories', oninput: (e) => { this.filter = e.target.value.toLowerCase(); this.render(); } });
    this.el = h('div', { class: 'home' },
      h('div', { class: 'home-head' },
        h('h1', null, 'Repositories'),
        h('span', { class: 'spacer' }),
        search,
        h('button', { class: 'btn', 'data-testid': 'home-add', onclick: () => this.addDialog() }, icon('folder', 14), ' Add'),
        h('button', { class: 'btn', 'data-testid': 'home-clone', onclick: () => this.cloneDialog() }, icon('clone', 14), ' Clone'),
        h('button', { class: 'btn', 'data-testid': 'home-create', onclick: () => this.createDialog() }, icon('plus', 14), ' Create'),
        h('button', { class: 'btn', 'data-testid': 'home-scan', onclick: () => this.scanDialog() }, icon('search', 14), ' Scan folder'),
        h('button', { class: 'btn', 'data-testid': 'home-remote', onclick: () => this.remoteReposDialog() }, icon('cloud', 14), ' Remote repositories'),
        h('button', { class: 'btn', 'data-testid': 'home-accounts', onclick: () => this.accountsDialog() }, icon('user', 14), ' Accounts')),
      this.list);
  }

  render() {
    const repos = this.app.repos.filter((r) => !this.filter || r.name.toLowerCase().includes(this.filter) || r.path.toLowerCase().includes(this.filter));
    // Rebuild only when something changed: a rebuild under the mouse would swallow a click.
    const sig = JSON.stringify([this.filter, this.app.repos]);
    if (sig === this._sig) return;
    this._sig = sig;
    clear(this.list);
    if (!this.app.repos.length) {
      this.list.appendChild(h('div', { class: 'welcome' },
        h('h2', null, 'Welcome to GitKit'),
        h('p', null, 'Add a repository to start. GitKit runs Git on this computer and shows it in your browser.'),
        h('div', { class: 'welcome-actions' },
          h('button', { class: 'big-btn', onclick: () => this.addDialog() }, icon('folder', 28), h('strong', null, 'Add existing repository'), h('span', null, 'Open a folder that already uses Git')),
          h('button', { class: 'big-btn', onclick: () => this.cloneDialog() }, icon('clone', 28), h('strong', null, 'Clone repository'), h('span', null, 'Copy a repository from a URL')),
          h('button', { class: 'big-btn', onclick: () => this.createDialog() }, icon('plus', 28), h('strong', null, 'Create repository'), h('span', null, 'Start a new, empty repository')))));
      return;
    }
    if (!repos.length) this.list.appendChild(h('div', { class: 'empty' }, 'No repository matches the filter'));
    for (const r of repos) {
      this.list.appendChild(h('div', {
        class: `repo-card ${r.exists ? '' : 'missing'}`,
        tabindex: 0,
        role: 'button',
        'data-testid': `repo-card-${r.name}`,
        onclick: () => this.app.openRepo(r),
        onkeydown: (e) => { if (e.key === 'Enter') this.app.openRepo(r); },
        oncontextmenu: (e) => { e.preventDefault(); this.menu(e, r); },
      },
      h('div', { class: 'repo-icon' }, icon('branch', 20)),
      h('div', { class: 'repo-meta' }, h('div', { class: 'repo-name' }, r.name), h('div', { class: 'repo-path' }, r.path)),
      r.exists ? (r.branch ? h('span', { class: 'ref ref-branch' }, icon('branch', 11), r.branch) : null) : h('span', { class: 'badge warn' }, 'Folder missing'),
      h('button', { class: 'icon-btn', title: 'More actions', 'aria-label': `Actions for ${r.name}`, onclick: (e) => { e.stopPropagation(); this.menu(e, r); } }, h('span', { class: 'dots' }, '⋯'))));
    }
  }

  menu(e, r) {
    contextMenu(e.clientX, e.clientY, [
      { label: 'Open', action: () => this.app.openRepo(r), disabled: !r.exists },
      { label: 'Rename bookmark…', action: async () => {
        const v = await formDialog({ title: 'Rename bookmark', okLabel: 'Rename', fields: [{ name: 'name', label: 'Name', value: r.name, required: true }] });
        if (!v) return;
        await api.patch(`/api/repos/${r.id}`, { name: v.name.trim() });
        await this.app.reloadRepos();
      } },
      { label: 'Copy path', action: () => copyText(r.path) },
      { separator: true },
      { label: 'Remove bookmark', danger: true, testid: 'menu-remove-bookmark', action: async () => {
        this.app.closeTab(r.id);
        await api.del(`/api/repos/${r.id}`);
        await this.app.reloadRepos();
        toast(`Removed ${r.name} from the list. The folder was not deleted.`, 'info', 3000);
      } },
    ]);
  }

  async addDialog() {
    const p = await pickFolder({ title: 'Add existing repository', okLabel: 'Add repository', repoOnly: true });
    if (!p) return;
    await this.app.addAndOpen(p);
  }

  async accountsDialog() {
    const KIND = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket' };
    const list = h('div', { class: 'check-list', 'data-testid': 'account-list' });
    const load = async () => {
      const accs = await api.get('/api/accounts').catch((e) => (showError(e), []));
      clear(list);
      if (!accs.length) list.appendChild(h('div', { class: 'empty small' }, 'No accounts yet.'));
      for (const a of accs) {
        list.appendChild(h('div', { class: 'check-row' }, icon('user', 14), h('strong', null, `${KIND[a.kind]}: ${a.login}`), h('span', { class: 'muted mono small' }, a.host), h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'btn btn-sm btn-danger-outline', onclick: async () => { await api.del(`/api/accounts/${a.id}`); load(); } }, 'Remove')));
      }
    };
    load();
    const add = async () => {
      const v = await formDialog({
        title: 'Add account',
        okLabel: 'Check and add',
        fields: [
          { name: 'kind', label: 'Service', type: 'select', value: 'github', options: [{ value: 'github', label: 'GitHub' }, { value: 'gitlab', label: 'GitLab' }, { value: 'bitbucket', label: 'Bitbucket Cloud' }],
            onChange: (vals, inputs, fields) => { fields.find((f) => f.name === 'username')._row.hidden = vals.kind !== 'bitbucket'; } },
          { name: 'username', label: 'Bitbucket username', hidden: true, testid: 'acc-username' },
          { name: 'token', label: 'Personal access token (Bitbucket: app password)', type: 'password', required: true, testid: 'acc-token',
            help: 'GitHub: Settings → Developer settings → Personal access tokens (scope "repo"). GitLab: Preferences → Access tokens (scopes "read_api", "write_repository").' },
          { type: 'section', label: 'Self-hosted server (optional)' },
          { name: 'host', label: 'Git host, for example github.mycompany.com', mono: true, testid: 'acc-host' },
          { name: 'api', label: 'API address, for example https://github.mycompany.com/api/v3', mono: true, testid: 'acc-api' },
        ],
        onSubmit: async (vals) => {
          const a = await api.post('/api/accounts', { kind: vals.kind, username: vals.username.trim(), token: vals.token.trim(), host: vals.host.trim() || undefined, api: vals.api.trim() || undefined });
          toast(`Signed in as ${a.login}`, 'success', 2500);
        },
      });
      if (v) load();
    };
    await modal({
      title: 'Accounts',
      width: 600,
      body: h('div', { class: 'form' },
        h('p', { class: 'muted' }, 'Add an account to list your remote repositories and to push and pull without typing a password. The token is stored only on this computer, in ~/.gitkit, readable only by you.'),
        list,
        h('button', { type: 'button', class: 'btn', 'data-testid': 'account-add', onclick: add }, icon('plus', 14), ' Add account')),
      buttons: [{ label: 'Close', primary: true }],
    });
  }

  async remoteReposDialog() {
    const accs = await api.get('/api/accounts').catch(() => []);
    if (!accs.length) {
      toast('Add an account first (GitHub, GitLab or Bitbucket).', 'warn');
      return this.accountsDialog();
    }
    const sel = h('select', { 'aria-label': 'Account', 'data-testid': 'remote-account' }, accs.map((a) => h('option', { value: a.id }, `${a.kind}: ${a.login}`)));
    const filter = h('input', { type: 'search', placeholder: 'Filter…', 'aria-label': 'Filter repositories' });
    const proto = h('select', { 'aria-label': 'Clone with' }, h('option', { value: 'https' }, 'HTTPS'), h('option', { value: 'ssh' }, 'SSH'));
    const list = h('div', { class: 'check-list', 'data-testid': 'remote-repo-list', style: { minHeight: '240px' } });
    let repos = [];
    const render = () => {
      clear(list);
      const q = filter.value.toLowerCase();
      const shown = repos.filter((r) => !q || r.fullName.toLowerCase().includes(q));
      if (!shown.length) list.appendChild(h('div', { class: 'empty small' }, repos.length ? 'No repository matches the filter' : 'No repositories'));
      for (const r of shown) {
        list.appendChild(h('div', { class: 'check-row', dataset: { repo: r.fullName } },
          h('div', { style: { flex: '1', minWidth: '0' } }, h('strong', null, r.fullName), r.private ? h('span', { class: 'badge' }, ' private') : null,
            r.description ? h('div', { class: 'muted small' }, r.description) : null),
          h('button', { type: 'button', class: 'btn btn-sm', 'data-testid': `clone-${r.fullName}`, onclick: () => {
            const url = proto.value === 'ssh' ? r.ssh : r.https;
            document.querySelector('.modal-overlay:last-child .modal-header .icon-btn').click();
            setTimeout(() => this.cloneDialog(url), 0);
          } }, 'Clone…')));
      }
    };
    const load = async () => {
      clear(list).appendChild(h('div', { class: 'empty small' }, 'Loading…'));
      try {
        repos = await api.get(`/api/accounts/${sel.value}/repos`);
      } catch (e) {
        repos = [];
        showError(e, 'Cannot list repositories');
      }
      render();
    };
    sel.addEventListener('change', load);
    filter.addEventListener('input', render);
    load();
    await modal({ title: 'Remote repositories', width: 680, body: h('div', { class: 'form' }, h('div', { class: 'picker-bar' }, sel, filter, proto), list), buttons: [{ label: 'Close' }] });
  }

  async cloneDialog(presetUrl) {
    const home = this.app.info ? this.app.info.home : '';
    const nameFromUrl = (u) => (u.replace(/[\\/]+$/, '').split(/[\\/:]/).pop() || '').replace(/\.git$/, '');
    let nameTouched = false;
    const v = await formDialog({
      title: 'Clone repository',
      okLabel: 'Clone',
      width: 600,
      fields: [
        { name: 'url', label: 'Source URL or path', required: true, mono: true, value: typeof presetUrl === 'string' ? presetUrl : '', placeholder: 'https://github.com/user/repo.git', testid: 'clone-url',
          onChange: (vals, inputs) => { if (!nameTouched) inputs.name.value = nameFromUrl(vals.url); } },
        { name: 'parent', label: 'Destination folder', required: true, mono: true, value: localStorage.getItem('gk.cloneParent') || home, testid: 'clone-parent' },
        { name: 'name', label: 'Folder name', required: true, mono: true, testid: 'clone-name' },
        { name: 'branch', label: 'Branch (optional)', mono: true, placeholder: 'default branch' },
        { name: 'depth', label: 'Depth (optional, for a shallow clone)', type: 'number', placeholder: 'full history' },
        { name: 'recurseSubmodules', label: 'Clone submodules recursively', type: 'checkbox', value: true },
      ],
      extra: (inputs) => {
        inputs.name.addEventListener('input', () => { nameTouched = true; });
        if (inputs.url.value) inputs.name.value = nameFromUrl(inputs.url.value);
        inputs.url.addEventListener('input', () => { if (!nameTouched) inputs.name.value = nameFromUrl(inputs.url.value); });
        return h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => { const p = await pickFolder({ title: 'Destination folder', start: inputs.parent.value }); if (p) inputs.parent.value = p; } }, icon('folder', 14), ' Browse destination…');
      },
    });
    if (!v) return;
    const sep = v.parent.includes('\\') && !v.parent.includes('/') ? '\\' : '/';
    const dest = v.parent.replace(/[\\/]+$/, '') + sep + v.name.trim();
    localStorage.setItem('gk.cloneParent', v.parent);
    try {
      const repo = await busy(`Cloning ${v.url}…`, () => api.post('/api/repos/clone', { url: v.url.trim(), path: dest, branch: v.branch.trim() || undefined, depth: v.depth || undefined, recurseSubmodules: v.recurseSubmodules }));
      await this.app.reloadRepos();
      toast(`Cloned into ${dest}`, 'success', 3000);
      this.app.openRepo(repo);
    } catch (e) {
      showError(e, 'Clone failed');
    }
  }

  async createDialog() {
    const home = this.app.info ? this.app.info.home : '';
    const v = await formDialog({
      title: 'Create new repository',
      okLabel: 'Create',
      fields: [
        { name: 'parent', label: 'Parent folder', required: true, mono: true, value: localStorage.getItem('gk.cloneParent') || home, testid: 'create-parent' },
        { name: 'name', label: 'Repository folder name', required: true, mono: true, testid: 'create-name' },
        { name: 'initialBranch', label: 'Initial branch name', value: 'main', mono: true },
        { name: 'bare', label: 'Bare repository (no working copy, for use as a remote)', type: 'checkbox' },
      ],
      extra: (inputs) => h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => { const p = await pickFolder({ title: 'Parent folder', start: inputs.parent.value }); if (p) inputs.parent.value = p; } }, icon('folder', 14), ' Browse…'),
    });
    if (!v) return;
    const sep = v.parent.includes('\\') && !v.parent.includes('/') ? '\\' : '/';
    const dest = v.parent.replace(/[\\/]+$/, '') + sep + v.name.trim();
    try {
      const repo = await api.post('/api/repos/init', { path: dest, initialBranch: v.initialBranch.trim() || undefined, bare: v.bare });
      await this.app.reloadRepos();
      toast(`Created ${dest}`, 'success', 2500);
      if (!v.bare) this.app.openRepo(repo);
    } catch (e) {
      showError(e, 'Create failed');
    }
  }

  async scanDialog() {
    const p = await pickFolder({ title: 'Scan a folder for repositories', okLabel: 'Scan this folder' });
    if (!p) return;
    let res;
    try {
      res = await busy('Scanning…', () => api.post('/api/fs/scan', { path: p, depth: 4 }));
    } catch (e) {
      return showError(e);
    }
    const found = res.repos.filter((r) => !r.bookmarked);
    if (!found.length) {
      toast(res.repos.length ? 'All repositories in that folder are already in the list.' : 'No Git repositories found.', 'info');
      return;
    }
    const checks = found.map((r) => ({ r, input: h('input', { type: 'checkbox', checked: true }) }));
    await modal({
      title: `Found ${found.length} repositor${found.length === 1 ? 'y' : 'ies'}`,
      width: 640,
      body: h('div', { class: 'check-list' }, checks.map(({ r, input }) => h('label', { class: 'check-row' }, input, h('strong', null, r.name), h('span', { class: 'muted mono small' }, r.path)))),
      buttons: [
        { label: 'Cancel' },
        { label: 'Add selected', primary: true, onClick: async () => {
          for (const { r, input } of checks) if (input.checked) await api.post('/api/repos', { path: r.path });
          await this.app.reloadRepos();
        } },
      ],
    });
  }
}
