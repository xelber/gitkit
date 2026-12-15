// Persistent storage for repository bookmarks and app settings (JSON file).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export class Store {
  constructor(dir = process.env.GITKIT_HOME || path.join(os.homedir(), '.gitkit')) {
    this.dir = dir;
    this.file = path.join(dir, 'store.json');
    this.data = { repos: [], settings: {}, accounts: [] };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { repos: parsed.repos || [], settings: parsed.settings || {}, accounts: parsed.accounts || [] };
    } catch {
      /* first run */
    }
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    // Owner-only permissions: the file can hold account tokens.
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.file);
  }

  listRepos() {
    return this.data.repos;
  }

  getRepo(id) {
    return this.data.repos.find((r) => r.id === id);
  }

  findByPath(p) {
    return this.data.repos.find((r) => r.path === p);
  }

  addRepo(repoPath, name) {
    const existing = this.findByPath(repoPath);
    if (existing) return existing;
    const repo = {
      id: crypto.randomBytes(6).toString('hex'),
      path: repoPath,
      name: name || path.basename(repoPath),
      group: '',
      added: new Date().toISOString(),
    };
    this.data.repos.push(repo);
    this.save();
    return repo;
  }

  updateRepo(id, patch) {
    const repo = this.getRepo(id);
    if (!repo) return null;
    for (const k of ['name', 'group']) if (typeof patch[k] === 'string') repo[k] = patch[k];
    this.save();
    return repo;
  }

  removeRepo(id) {
    const before = this.data.repos.length;
    this.data.repos = this.data.repos.filter((r) => r.id !== id);
    this.save();
    return this.data.repos.length !== before;
  }

  moveRepo(id, toIndex) {
    const idx = this.data.repos.findIndex((r) => r.id === id);
    if (idx < 0) return;
    const [r] = this.data.repos.splice(idx, 1);
    this.data.repos.splice(Math.max(0, Math.min(toIndex, this.data.repos.length)), 0, r);
    this.save();
  }

  listAccounts() {
    return this.data.accounts;
  }

  getAccount(id) {
    return this.data.accounts.find((a) => a.id === id);
  }

  addAccount(a) {
    this.data.accounts.push(a);
    this.save();
    return a;
  }

  removeAccount(id) {
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    this.save();
  }

  /** The account for a git host (host[:port]), if any. */
  accountForHost(host) {
    return host ? this.data.accounts.find((a) => a.host === host) : undefined;
  }

  getSettings() {
    return this.data.settings;
  }

  setSettings(patch) {
    Object.assign(this.data.settings, patch);
    this.save();
    return this.data.settings;
  }
}
