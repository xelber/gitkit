// History and Search views: commit table with graph, and commit detail panel.
import { h, clear, icon, contextMenu, copyText, fmtDate, relTime, splitter, showError, STATUS_LABEL } from './ui.js';
import { computeGraph, rowSvg, LANE_W, ROW_H } from './graph.js';
import { renderDiff, renderImageDiff, IMAGE_EXT } from './diff.js';

const PAGE = 300;

export function refBadges(refs, { headBranch } = {}) {
  const out = [];
  for (const r of refs || []) {
    if (r.type === 'head' && r.detached) out.push(h('span', { class: 'ref ref-head', title: 'Detached HEAD' }, 'HEAD'));
    else if (r.type === 'branch') out.push(h('span', { class: `ref ref-branch ${r.current || r.name === headBranch ? 'current' : ''}`, title: `Local branch ${r.name}` }, r.current ? icon('check', 11) : icon('branch', 11), r.name));
    else if (r.type === 'remote') out.push(h('span', { class: 'ref ref-remote', title: `Remote branch ${r.name}` }, icon('cloud', 11), r.name));
    else if (r.type === 'tag') out.push(h('span', { class: 'ref ref-tag', title: `Tag ${r.name}` }, icon('tag', 11), r.name));
    else if (r.type === 'stash') out.push(h('span', { class: 'ref ref-stash' }, 'stash'));
  }
  return out;
}

/** Panel that shows one commit (or stash): metadata, changed files and the diff of the selected file. */
export class CommitDetail {
  constructor(view, { stash = false } = {}) {
    this.view = view;
    this.stash = stash;
    this.info = h('div', { class: 'commit-info' });
    this.fileList = h('div', { class: 'file-list', role: 'listbox', 'aria-label': 'Changed files' });
    this.diffHead = h('div', { class: 'diff-toolbar' });
    this.diffBody = h('div', { class: 'diff-body' });
    this.left = h('div', { class: 'commit-left' }, this.info, this.fileList);
    const sp = h('div', { class: 'splitter-h' });
    this.el = h('div', { class: 'commit-detail' }, this.left, sp, h('div', { class: 'diff-pane' }, this.diffHead, this.diffBody));
    splitter(sp, { target: this.left, min: 200, max: 900, storageKey: 'gk.commitLeftW' });
    this.commit = null;
    this.selectedFile = null;
  }

  clear(text = 'Select a commit to see its details') {
    this.commit = null;
    clear(this.info).appendChild(h('div', { class: 'empty' }, text));
    clear(this.fileList);
    clear(this.diffHead);
    clear(this.diffBody);
  }

  async show(sha) {
    const token = (this._token = Symbol());
    let c;
    try {
      c = await this.view.api.get(`/commit/${encodeURIComponent(sha)}`, { stash: this.stash });
    } catch (e) {
      showError(e, 'Cannot load commit');
      return;
    }
    if (token !== this._token) return;
    this.commit = c;
    const [subject, ...rest] = c.message.split('\n');
    const body = rest.join('\n').trim();
    const v = this.view;
    clear(this.info).append(
      h('div', { class: 'ci-subject' }, subject),
      body ? h('pre', { class: 'ci-body' }, body) : null,
      h('div', { class: 'ci-grid' },
        h('span', null, 'Commit'), h('span', null, h('code', { class: 'link', title: 'Copy SHA', onclick: () => copyText(c.sha) }, c.sha.slice(0, 10)), ' ', h('button', { class: 'icon-btn tiny', title: 'Copy full SHA', onclick: () => copyText(c.sha) }, icon('copy', 12))),
        h('span', null, 'Parents'), h('span', null, c.parents.length ? c.parents.map((p, i) => [i ? ', ' : '', h('code', { class: 'link', title: 'Go to parent', onclick: () => v.history && v.history.jumpTo(p) }, p.slice(0, 10))]) : 'none (root commit)'),
        h('span', null, 'Author'), h('span', null, `${c.author} <${c.authorEmail}>`),
        h('span', null, 'Date'), h('span', { title: fmtDate(c.authorTime) }, `${fmtDate(c.authorTime)} (${relTime(c.authorTime)})`),
        c.signature && c.signature.status !== 'N' ? [h('span', null, 'Signature'), h('span', { class: c.signature.status === 'G' ? 'sig-good' : c.signature.status === 'B' ? 'sig-bad' : 'sig-unknown', 'data-testid': 'commit-signature' },
          { G: 'Good signature', B: 'BAD signature', U: 'Good signature (key not trusted)', X: 'Good signature, expired', Y: 'Good signature, key expired', R: 'Signed with a revoked key', E: 'Signed (cannot check: key or allowed-signers file missing)' }[c.signature.status] || 'Signed',
          c.signature.signer ? ` — ${c.signature.signer}` : '')] : null,
        c.committer !== c.author ? [h('span', null, 'Committer'), h('span', null, `${c.committer} <${c.committerEmail}>`)] : null,
        !this.stash && c.branches.length ? [h('span', null, 'Branches'), h('span', { class: 'ci-branches' }, c.branches.slice(0, 8).join(', ') + (c.branches.length > 8 ? ` +${c.branches.length - 8}` : ''))] : null));
    this.renderFiles();
    if (c.files.length) this.showFile(c.files[0]);
    else {
      clear(this.diffHead);
      clear(this.diffBody).appendChild(h('div', { class: 'diff-empty' }, 'This commit has no file changes'));
    }
  }

  renderFiles() {
    const c = this.commit;
    clear(this.fileList);
    this.fileList.appendChild(h('div', { class: 'list-header' }, `${c.files.length} changed file${c.files.length === 1 ? '' : 's'}`));
    for (const f of c.files) {
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '';
      const name = f.path.slice(dir.length);
      const item = h('div', {
        class: `file-item ${this.selectedFile === f.path ? 'selected' : ''}`,
        role: 'option',
        tabindex: 0,
        title: f.origPath ? `${f.origPath} → ${f.path}` : f.path,
        dataset: { path: f.path },
        onclick: () => this.showFile(f),
        onkeydown: (e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const sib = e.key === 'ArrowDown' ? item.nextElementSibling : item.previousElementSibling;
            if (sib && sib.classList.contains('file-item')) {
              sib.focus();
              sib.click();
            }
          }
        },
        oncontextmenu: (e) => {
          e.preventDefault();
          this.fileMenu(e, f);
        },
      },
      h('span', { class: `st st-${f.status === '?' ? 'U' : f.status}`, title: STATUS_LABEL[f.status] || f.status }, f.status === '?' ? 'U' : f.status),
      h('span', { class: 'fname' }, h('span', { class: 'fbase' }, name), dir ? h('span', { class: 'fdir' }, dir) : null),
      f.added != null ? h('span', { class: 'fstat' }, h('span', { class: 'plus' }, `+${f.added}`), ' ', h('span', { class: 'minus' }, `-${f.deleted}`)) : null);
      this.fileList.appendChild(item);
    }
  }

  fileMenu(e, f) {
    const v = this.view;
    const c = this.commit;
    contextMenu(e.clientX, e.clientY, [
      { label: 'Log selected file…', action: () => v.fileLogDialog(f.path) },
      { label: 'Blame file at this commit…', action: () => v.blameDialog(f.path, c.sha), disabled: f.status === 'D' },
      { separator: true },
      { label: 'Reset file to this commit', action: () => v.checkoutFileDialog(f.path, c.sha), disabled: f.status === 'D' },
      { label: 'Reset file to commit before', action: () => v.checkoutFileDialog(f.origPath || f.path, c.parents[0]), disabled: !c.parents[0] || f.status === 'A' },
      { separator: true },
      { label: 'Copy path', action: () => copyText(f.path) },
    ]);
  }

  async showFile(f) {
    this.selectedFile = f.path;
    for (const el of this.fileList.querySelectorAll('.file-item')) el.classList.toggle('selected', el.dataset.path === f.path);
    const c = this.commit;
    const v = this.view;
    clear(this.diffHead).append(
      h('span', { class: 'diff-path' }, f.origPath ? `${f.origPath} → ${f.path}` : f.path),
      h('span', { class: 'spacer' }),
      v.diffOptionsControls(() => this.showFile(f)));
    if (IMAGE_EXT.test(f.path)) {
      const base = f.untrackedFrom ? null : c.parents[0];
      renderImageDiff(this.diffBody,
        f.status === 'A' || f.status === '?' || !base ? null : v.api.fileUrl(f.origPath || f.path, base),
        f.status === 'D' ? null : v.api.fileUrl(f.path, f.untrackedFrom || c.sha));
      return;
    }
    const token = (this._ftoken = Symbol());
    try {
      const d = await v.api.get('/commit-diff', {
        sha: c.sha, path: f.path, origPath: f.origPath, untrackedFrom: f.untrackedFrom, ...v.diffParams(),
      });
      if (token !== this._ftoken) return;
      renderDiff(this.diffBody, d.files[0], { mode: 'commit' });
    } catch (e) {
      showError(e, 'Cannot load diff');
    }
  }
}

/** Commit table with graph. Used for History (search=false) and Search (search=true). */
export class CommitBrowser {
  constructor(view, { search = false } = {}) {
    this.view = view;
    this.search = search;
    this.commits = [];
    this.selected = new Set();
    this.hasMore = false;
    this.allBranches = localStorage.getItem('gk.allBranches') !== '0';
    this.query = { q: '', type: 'message' };
    this.toolbar = h('div', { class: 'history-toolbar' });
    this.tableHead = h('div', { class: 'commit-row commit-head' },
      h('span', { class: 'c-graph' }, 'Graph'), h('span', { class: 'c-desc' }, 'Description'), h('span', { class: 'c-date' }, 'Date'), h('span', { class: 'c-author' }, 'Author'), h('span', { class: 'c-sha' }, 'Commit'));
    this.rowsEl = h('div', { class: 'commit-rows', tabindex: 0, role: 'grid', 'aria-label': 'Commits', onkeydown: (e) => this.onKey(e) });
    this.scroll = h('div', { class: 'commit-scroll', onscroll: () => this.onScroll() }, this.rowsEl);
    this.table = h('div', { class: 'commit-table' }, this.tableHead, this.scroll);
    this.detail = new CommitDetail(view);
    const sp = h('div', { class: 'splitter-v' });
    this.top = h('div', { class: 'history-top' }, this.toolbar, this.table);
    this.el = h('div', { class: 'history-view' }, this.top, sp, this.detail.el);
    splitter(sp, { direction: 'vertical', target: this.top, min: 120, max: 2000, storageKey: search ? 'gk.searchTopH' : 'gk.historyTopH' });
    this.buildToolbar();
    this.detail.clear(search ? 'Type a search and press Enter' : undefined);
  }

  buildToolbar() {
    clear(this.toolbar);
    if (this.search) {
      const input = h('input', { type: 'search', class: 'search-input', placeholder: 'Search…', 'aria-label': 'Search text', 'data-testid': 'search-input', value: this.query.q });
      const type = h('select', { 'aria-label': 'Search in', 'data-testid': 'search-type' },
        [['message', 'Commit messages'], ['content', 'File changes'], ['author', 'Authors'], ['path', 'File path'], ['sha', 'Commit SHA']].map(([v, l]) => h('option', { value: v, selected: v === this.query.type }, l)));
      const all = h('label', { class: 'check-inline' }, h('input', { type: 'checkbox', checked: this.allBranches, onchange: (e) => { this.allBranches = e.target.checked; } }), 'All branches');
      const go = () => {
        this.query = { q: input.value.trim(), type: type.value };
        this.load(true);
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      this.toolbar.append(icon('search'), input, type, all, h('button', { class: 'btn', onclick: go, 'data-testid': 'search-go' }, 'Search'));
      this.searchInput = input;
    } else {
      const sel = h('select', { 'aria-label': 'Branches to show', 'data-testid': 'history-scope', onchange: (e) => {
        this.allBranches = e.target.value === 'all';
        localStorage.setItem('gk.allBranches', this.allBranches ? '1' : '0');
        this.load(true);
      } }, h('option', { value: 'all', selected: this.allBranches }, 'All branches'), h('option', { value: 'current', selected: !this.allBranches }, 'Current branch'));
      const order = h('select', { 'aria-label': 'Sort order', onchange: (e) => {
        this.view.app.saveSettings({ historyOrder: e.target.value });
        this.load(true);
      } }, h('option', { value: 'date', selected: this.view.app.settings.historyOrder !== 'topo' }, 'Date order'), h('option', { value: 'topo', selected: this.view.app.settings.historyOrder === 'topo' }, 'Ancestor order'));
      const jump = h('input', { type: 'search', class: 'jump-input', placeholder: 'Jump to SHA, branch or tag…', 'aria-label': 'Jump to commit', onkeydown: (e) => {
        if (e.key === 'Enter' && jump.value.trim()) this.jumpTo(jump.value.trim());
      } });
      this.toolbar.append(sel, order, h('span', { class: 'spacer' }), jump);
    }
  }

  params(skip) {
    const p = { limit: PAGE, skip, all: this.allBranches, order: this.view.app.settings.historyOrder === 'topo' ? 'topo' : 'date' };
    if (this.search) {
      p.q = this.query.q;
      p.searchType = this.query.type;
    }
    return p;
  }

  async load(reset = true) {
    if (this.search && !this.query.q) {
      this.commits = [];
      this.render();
      return;
    }
    const token = (this._token = Symbol());
    const skip = reset ? 0 : this.commits.length;
    this.loading = true;
    let res;
    try {
      res = await this.view.api.get('/log', this.params(skip));
    } catch (e) {
      this.loading = false;
      showError(e, 'Cannot load history');
      return;
    }
    if (token !== this._token) return;
    this.loading = false;
    this.commits = reset ? res.commits : this.commits.concat(res.commits);
    this.hasMore = res.hasMore;
    this.render();
    if (reset) {
      const still = [...this.selected].filter((s) => this.commits.some((c) => c.sha === s));
      this.selected = new Set(still);
      if (!still.length) {
        const first = this.commits.find((c) => c.sha !== 'WORKDIR');
        if (first && !this.search) this.select(first.sha);
        else if (!first) this.detail.clear(this.search ? 'No commits found' : 'No commits yet');
        else this.detail.clear(`${this.commits.length}${this.hasMore ? '+' : ''} commits found`);
      } else this.markSelection();
    }
  }

  rowsData() {
    const st = this.view.status;
    const list = this.commits.slice();
    if (!this.search && st && st.files.length && st.headSha && list.some((c) => c.sha === st.headSha)) {
      list.unshift({ sha: 'WORKDIR', parents: [st.headSha], subject: 'Uncommitted changes', refs: [], workdir: true });
    }
    return list;
  }

  render() {
    const list = this.rowsData();
    const { rows, maxWidth } = computeGraph(list);
    const gw = Math.min(maxWidth, 16) * LANE_W + 8;
    this.el.style.setProperty('--graph-w', `${Math.max(gw, 50)}px`);
    clear(this.rowsEl);
    const headSha = this.view.status && this.view.status.headSha;
    const frag = document.createDocumentFragment();
    list.forEach((c, i) => {
      const g = rows[i];
      const graph = h('span', { class: 'c-graph' });
      graph.innerHTML = rowSvg(g, Math.min(maxWidth, 16), { isWorkdir: !!c.workdir, isHead: c.sha === headSha, isMerge: c.parents.length > 1 });
      const row = h('div', {
        class: `commit-row ${c.workdir ? 'workdir' : ''} ${this.selected.has(c.sha) ? 'selected' : ''} ${c.sha === headSha ? 'is-head' : ''}`,
        role: 'row',
        dataset: { sha: c.sha },
        style: { height: `${ROW_H}px` },
        onclick: (e) => this.onRowClick(e, c),
        ondblclick: () => !c.workdir && this.view.checkoutCommitDialog(c),
        oncontextmenu: (e) => {
          e.preventDefault();
          if (c.workdir) return;
          if (!this.selected.has(c.sha)) this.select(c.sha);
          this.view.commitMenu(e, c, [...this.selected]);
        },
      },
      graph,
      h('span', { class: 'c-desc' }, c.workdir ? h('em', null, `Uncommitted changes (${this.view.status.files.length})`) : [refBadges(c.refs), h('span', { class: 'subject' }, c.subject)]),
      h('span', { class: 'c-date', title: c.workdir ? '' : fmtDate(c.authorTime) }, c.workdir ? '' : fmtDate(c.authorTime)),
      h('span', { class: 'c-author', title: c.workdir ? '' : `${c.author} <${c.authorEmail}>` }, c.workdir ? '' : c.author),
      h('span', { class: 'c-sha' }, c.workdir ? '*' : c.sha.slice(0, 7)));
      frag.appendChild(row);
    });
    if (this.hasMore) frag.appendChild(h('div', { class: 'load-more' }, h('button', { class: 'btn btn-sm', onclick: () => this.load(false) }, 'Load more commits')));
    if (!list.length) frag.appendChild(h('div', { class: 'empty' }, this.search ? (this.query.q ? 'No commits match your search' : 'Type text above and press Enter to search') : 'No commits yet. Make your first commit in File status.'));
    this.rowsEl.appendChild(frag);
  }

  onScroll() {
    const s = this.scroll;
    if (this.hasMore && !this.loading && s.scrollTop + s.clientHeight > s.scrollHeight - 300) this.load(false);
  }

  onRowClick(e, c) {
    if (c.workdir) {
      this.view.setView('status');
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      if (this.selected.has(c.sha)) this.selected.delete(c.sha);
      else this.selected.add(c.sha);
      this.markSelection();
      if (this.selected.size === 1) this.detail.show([...this.selected][0]);
      return;
    }
    if (e.shiftKey && this.selected.size) {
      const shas = this.commits.map((x) => x.sha);
      const last = [...this.selected].pop();
      const a = shas.indexOf(last);
      const b = shas.indexOf(c.sha);
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) this.selected.add(shas[i]);
      this.markSelection();
      return;
    }
    this.select(c.sha);
  }

  select(sha) {
    this.selected = new Set([sha]);
    this.markSelection();
    this.detail.show(sha);
  }

  markSelection() {
    for (const r of this.rowsEl.querySelectorAll('.commit-row')) r.classList.toggle('selected', this.selected.has(r.dataset.sha));
  }

  onKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const shas = this.commits.map((c) => c.sha);
    const cur = [...this.selected].pop();
    let i = shas.indexOf(cur);
    i = e.key === 'ArrowDown' ? Math.min(shas.length - 1, i + 1) : Math.max(0, i - 1);
    if (shas[i]) {
      this.select(shas[i]);
      const row = this.rowsEl.querySelector(`[data-sha="${shas[i]}"]`);
      if (row) row.scrollIntoView({ block: 'nearest' });
    }
  }

  /** Find a commit by SHA/ref, loading more history when needed. */
  async jumpTo(ref) {
    const token = (this._jumpToken = Symbol());
    const stale = () => token !== this._jumpToken;
    let sha = ref;
    try {
      const r = await this.view.api.get('/log', { q: ref, searchType: 'sha' });
      if (!r.commits.length) throw new Error(`Cannot find commit "${ref}"`);
      sha = r.commits[0].sha;
    } catch (e) {
      showError(e, 'Jump to commit');
      return;
    }
    if (stale()) return;
    if (this.view.view !== 'history') this.view.setView('history');
    const has = () => this.commits.some((c) => c.sha === sha);
    if (!has() || this.search) await this.load(true);
    for (let tries = 0; tries < 20 && !has() && this.hasMore && !stale(); tries++) await this.load(false);
    if (stale()) return;
    if (!has()) {
      if (!this.allBranches) {
        this.allBranches = true;
        localStorage.setItem('gk.allBranches', '1');
        this.buildToolbar();
        await this.load(true);
        if (stale()) return;
        if (!has()) return showError(new Error('That commit is not in the loaded history'), 'Jump to commit');
      } else {
        showError(new Error('That commit is not in the loaded history'), 'Jump to commit');
        return;
      }
    }
    this.select(sha);
    const row = this.rowsEl.querySelector(`[data-sha="${sha}"]`);
    if (row) row.scrollIntoView({ block: 'center' });
  }
}
