// App shell: tabs, global settings, polling, progress events and keyboard shortcuts.
import { api } from './api.js';
import { h, clear, icon, modal, toast, showError, setProgressLine, busy } from './ui.js';
import { HomeView } from './home.js';
import { RepoView } from './repo.js';

class App {
  constructor(root) {
    this.root = root;
    this.repos = [];
    this.views = new Map(); // id -> RepoView
    this.openIds = JSON.parse(localStorage.getItem('gk.tabs') || '[]');
    this.active = localStorage.getItem('gk.active') || 'home';
    this.settings = {};
    this.info = null;
    this.tabBar = h('div', { class: 'tabbar', role: 'tablist', 'aria-label': 'Open repositories' });
    this.content = h('div', { class: 'content' });
    this.home = new HomeView(this);
    root.append(this.tabBar, this.content);
    this.content.appendChild(this.home.el);
  }

  async start() {
    try {
      this.info = await api.get('/api/info');
      this.settings = this.info.settings || {};
    } catch (e) {
      showError(e, 'Cannot connect to the GitKit server');
    }
    this.applyTheme();
    await this.reloadRepos();
    for (const id of this.openIds) {
      const r = this.repos.find((x) => x.id === id && x.exists);
      if (r) this.ensureView(r);
    }
    this.openIds = this.openIds.filter((id) => this.views.has(id));
    this.activate(this.views.has(this.active) ? this.active : 'home');
    this.startTimers();
    this.connectEvents();
    this.keyboard();
    window.addEventListener('focus', () => this.activeView() && this.activeView().refreshAll().catch(() => {}));
    if (this.info && !this.info.user.name) {
      setTimeout(() => toast(h('span', null, 'Git does not know your name and email yet. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); this.settingsDialog(); } }, 'Set them now')), 'warn', 12000), 500);
    }
  }

  applyTheme() {
    const t = this.settings.theme || 'system';
    const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }

  async saveSettings(patch) {
    Object.assign(this.settings, patch);
    try {
      this.settings = await api.post('/api/settings', patch);
    } catch (e) {
      showError(e, 'Cannot save settings');
    }
  }

  async reloadRepos() {
    try {
      this.repos = await api.get('/api/repos');
    } catch (e) {
      showError(e, 'Cannot load repositories');
      this.repos = [];
    }
    this.home.render();
    this.renderTabs();
  }

  ensureView(repo) {
    let v = this.views.get(repo.id);
    if (!v) {
      v = new RepoView(this, repo);
      v.el.hidden = true;
      this.views.set(repo.id, v);
      this.content.appendChild(v.el);
      v.init().catch((e) => showError(e, `Cannot open ${repo.name}`));
      if (!this.openIds.includes(repo.id)) this.openIds.push(repo.id);
      this.saveTabs();
    }
    return v;
  }

  openRepo(repo) {
    // Use the listed entry when we have it: it carries the "exists" flag from the server.
    repo = this.repos.find((r) => r.id === repo.id) || repo;
    if (repo.exists === false) {
      toast(`The folder ${repo.path} does not exist any more.`, 'error');
      return;
    }
    this.ensureView(repo);
    this.activate(repo.id);
  }

  async addAndOpen(path) {
    try {
      const repo = await api.post('/api/repos', { path });
      await this.reloadRepos();
      const r = this.repos.find((x) => x.id === repo.id);
      this.openRepo(r || { ...repo, exists: true });
    } catch (e) {
      showError(e, 'Cannot add repository');
    }
  }

  closeTab(id) {
    const v = this.views.get(id);
    if (!v) return;
    v.dispose();
    this.views.delete(id);
    this.openIds = this.openIds.filter((x) => x !== id);
    this.saveTabs();
    if (this.active === id) this.activate(this.openIds[this.openIds.length - 1] || 'home');
    else this.renderTabs();
  }

  saveTabs() {
    localStorage.setItem('gk.tabs', JSON.stringify(this.openIds));
  }

  activate(id) {
    this.active = id;
    localStorage.setItem('gk.active', id);
    this.home.el.hidden = id !== 'home';
    for (const [vid, v] of this.views) v.el.hidden = vid !== id;
    this.renderTabs();
    const v = this.views.get(id);
    document.title = v ? `${v.repo.name} — GitKit` : 'GitKit';
    if (v && v.status) v.refreshAll().catch(() => {});
    if (id === 'home') this.reloadRepos();
  }

  activeView() {
    return this.views.get(this.active);
  }

  updateTab() {
    this.renderTabs();
  }

  renderTabs() {
    clear(this.tabBar);
    this.tabBar.append(
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, icon('branch', 16)), 'GitKit'),
      h('button', { class: `tab-btn ${this.active === 'home' ? 'active' : ''}`, role: 'tab', 'aria-selected': String(this.active === 'home'), 'data-testid': 'tab-home', onclick: () => this.activate('home') }, icon('home', 14), h('span', null, 'Repositories')));
    for (const id of this.openIds) {
      const v = this.views.get(id);
      if (!v) continue;
      const branch = v.status ? (v.status.detached ? 'detached' : v.status.branch) : '';
      this.tabBar.appendChild(h('div', {
        class: `tab-btn ${this.active === id ? 'active' : ''}`,
        role: 'tab',
        tabindex: 0,
        'aria-selected': String(this.active === id),
        'data-testid': `tab-${v.repo.name}`,
        title: v.repo.path,
        onclick: () => this.activate(id),
        onkeydown: (e) => { if (e.key === 'Enter') this.activate(id); },
        onauxclick: (e) => { if (e.button === 1) this.closeTab(id); },
      }, icon('branch', 14), h('span', { class: 'tab-name' }, v.repo.name), branch ? h('span', { class: 'tab-branch' }, branch) : null,
      h('button', { class: 'tab-close', title: 'Close tab', 'aria-label': `Close ${v.repo.name}`, onclick: (e) => { e.stopPropagation(); this.closeTab(id); } }, icon('x', 12))));
    }
    this.tabBar.append(h('span', { class: 'spacer' }),
      h('button', { class: 'icon-btn', title: 'Keyboard shortcuts (?)', onclick: () => this.shortcutsDialog() }, h('span', { class: 'kbd-q' }, '?')),
      h('button', { class: 'icon-btn', title: 'Toggle light / dark theme', 'data-testid': 'theme-toggle', onclick: () => { const cur = document.documentElement.dataset.theme; this.saveSettings({ theme: cur === 'dark' ? 'light' : 'dark' }).then(() => this.applyTheme()); } }, icon('sun', 16)),
      h('button', { class: 'icon-btn', title: 'Preferences', 'data-testid': 'app-settings', onclick: () => this.settingsDialog() }, icon('settings', 16)));
  }

  startTimers() {
    clearInterval(this.pollTimer);
    clearInterval(this.fetchTimer);
    const secs = Math.max(2, +this.settings.pollSeconds || 4);
    this.pollTimer = setInterval(() => {
      if (document.hidden) return;
      const v = this.activeView();
      if (v && !document.querySelector('.modal-overlay')) v.tick();
    }, secs * 1000);
    const fm = +this.settings.autoFetchMinutes || 0;
    if (fm > 0) {
      this.fetchTimer = setInterval(async () => {
        for (const v of this.views.values()) {
          if (!v.refs || !v.refs.remotes.length) continue;
          try {
            await v.api.post('/fetch', { prune: true });
            if (v === this.activeView()) v.refreshRefs();
          } catch { /* background fetch errors are ignored */ }
        }
      }, fm * 60 * 1000);
    }
  }

  connectEvents() {
    try {
      const es = new EventSource('/api/events');
      es.onmessage = (e) => {
        const ev = JSON.parse(e.data);
        if (ev.type === 'progress') setProgressLine(`${ev.label}: ${ev.line}`);
      };
    } catch { /* progress is optional */ }
  }

  keyboard() {
    document.addEventListener('keydown', (e) => {
      if (document.querySelector('.modal-overlay')) return;
      const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
      const v = this.activeView();
      if (e.altKey && !e.metaKey && !e.ctrlKey && v) {
        const map = { Digit1: 'status', Digit2: 'history', Digit3: 'search' };
        if (map[e.code]) {
          e.preventDefault();
          v.setView(map[e.code]);
          return;
        }
      }
      if (inField) return;
      if (e.key === '?' ) {
        e.preventDefault();
        this.shortcutsDialog();
      } else if (v && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const keys = { c: () => v.focusCommit(), p: () => v.pushDialog(), l: () => v.pullDialog(), f: () => v.fetchDialog(), b: () => v.branchDialog(), m: () => v.mergeDialog(), s: () => v.stashDialog(), t: () => v.tagDialog(), r: () => busy('Refreshing…', () => v.refreshAll()), '`': () => v.toggleBottom('terminal') };
        if (keys[e.key]) {
          e.preventDefault();
          keys[e.key]();
        }
      }
    });
  }

  shortcutsDialog() {
    const rows = [
      ['Alt+1 / Alt+2 / Alt+3', 'File status / History / Search'],
      ['c', 'Write commit message'], ['Ctrl/Cmd+Enter', 'Commit (in the message box)'],
      ['l', 'Pull'], ['p', 'Push'], ['f', 'Fetch'], ['b', 'New branch'], ['m', 'Merge'], ['s', 'Stash'], ['t', 'New tag'],
      ['r', 'Refresh'], ['`', 'Terminal'], ['↑ / ↓', 'Move in file and commit lists'], ['Space', 'Stage / unstage the focused file'],
      ['Double-click branch', 'Checkout'], ['Right-click', 'More actions on files, commits, branches, tags, stashes'], ['?', 'This help'],
    ];
    modal({ title: 'Keyboard shortcuts', width: 520, body: h('table', { class: 'grid-table' }, h('tbody', null, rows.map(([k, d]) => h('tr', null, h('td', null, h('kbd', null, k)), h('td', null, d))))), buttons: [{ label: 'Close', primary: true }] });
  }

  async settingsDialog() {
    const s = this.settings;
    const u = this.info ? this.info.user : { name: '', email: '' };
    const field = (label, input) => h('div', { class: 'form-row' }, h('label', null, label), input);
    const theme = h('select', null, [['system', 'Same as system'], ['dark', 'Dark'], ['light', 'Light']].map(([v, l]) => h('option', { value: v, selected: (s.theme || 'system') === v }, l)));
    const poll = h('input', { type: 'number', min: 2, max: 300, value: s.pollSeconds || 4 });
    const autoFetch = h('input', { type: 'number', min: 0, max: 600, value: s.autoFetchMinutes || 0 });
    const name = h('input', { type: 'text', value: u.name, placeholder: 'Your Name', 'data-testid': 'global-name' });
    const email = h('input', { type: 'text', value: u.email, placeholder: 'you@example.com', 'data-testid': 'global-email' });
    await modal({
      title: 'Preferences',
      width: 520,
      body: h('div', { class: 'form' },
        h('div', { class: 'form-section' }, 'Git user (global)'),
        field('Full name', name), field('Email address', email),
        h('div', { class: 'form-section' }, 'Appearance and behaviour'),
        field('Theme', theme),
        field('Check for local changes every (seconds)', poll),
        field('Fetch from remotes in the background every (minutes, 0 = off)', autoFetch),
        h('div', { class: 'form-info' }, this.info ? `${this.info.gitVersion} · server on ${this.info.platform}` : '')),
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Save',
          primary: true,
          testid: 'dialog-ok',
          onClick: async () => {
            if (name.value.trim() !== u.name || email.value.trim() !== u.email) {
              await api.post('/api/global-config', { name: name.value.trim(), email: email.value.trim() });
              this.info = await api.get('/api/info');
            }
            await this.saveSettings({ theme: theme.value, pollSeconds: +poll.value || 4, autoFetchMinutes: +autoFetch.value || 0 });
            this.applyTheme();
            this.startTimers();
            for (const v of this.views.values()) v.loadConfig();
            toast('Preferences saved', 'success', 1500);
          },
        },
      ],
    });
  }
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => window.gitkit && window.gitkit.applyTheme());
const app = new App(document.getElementById('app'));
window.gitkit = app;
app.start();
