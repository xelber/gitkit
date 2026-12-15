// Diff rendering with hunk and line selection, and patch building for partial stage/unstage/discard.
import { h, clear } from './ui.js';
import { buildPatch } from './patch.js';

export { buildPatch };

const MAX_LINES = 4000;
export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

function lineNo(n) {
  return n == null ? '' : String(n);
}

/**
 * Render a parsed diff file into container.
 * opts.mode: 'unstaged' | 'staged' | 'untracked' | 'commit' | 'readonly'
 * opts.onApply({ patch, cached, reverse, label }) is called for hunk/line actions.
 */
export function renderDiff(container, file, opts = {}) {
  clear(container);
  const { mode = 'readonly', onApply } = opts;
  if (!file) {
    container.appendChild(h('div', { class: 'diff-empty' }, opts.emptyText || 'No changes'));
    return;
  }
  if (file.binary) {
    container.appendChild(h('div', { class: 'diff-empty' }, 'Binary file. The content cannot be shown as text.'));
    return;
  }
  if (!file.hunks.length) {
    container.appendChild(h('div', { class: 'diff-empty' }, file.status === 'renamed' ? 'File renamed without content changes' : 'No content changes (mode or empty file)'));
    return;
  }
  const selection = new Map(); // hunkIndex -> Set(lineIndex)
  let anchor = null;
  const wrap = h('div', { class: 'diff', role: 'table', 'aria-label': 'Diff' });
  let shown = 0;
  let truncated = false;
  const canSelect = mode === 'unstaged' || mode === 'staged' || mode === 'untracked';
  // git cannot apply part of a patch in reverse to a new file, or any partial reverse patch to a deleted file.
  const reverseLinesOk = !(file.status === 'added' || file.status === 'deleted');
  const forwardLinesOk = !(file.status === 'added' && mode !== 'untracked');

  file.hunks.forEach((hunk, hi) => {
    if (truncated) return;
    const actions = h('div', { class: 'hunk-actions' });
    const refreshActions = () => {
      clear(actions);
      const sel = selection.get(hi);
      const hasSel = sel && sel.size > 0;
      const btn = (label, fn, cls = '', testid) => h('button', { class: `btn btn-sm ${cls}`, 'data-testid': testid, onclick: (e) => { e.stopPropagation(); fn(); } }, label);
      const apply = (label, reverse, cached, selected) => {
        let patch;
        try {
          patch = buildPatch(file, [{ hunk, selected }], reverse);
        } catch (e) {
          if (opts.onError) opts.onError(e);
          return;
        }
        if (patch && onApply) onApply({ patch, reverse, cached, label });
      };
      if (mode === 'unstaged' || mode === 'untracked') {
        if (hasSel && forwardLinesOk) actions.appendChild(btn('Stage lines', () => apply('Stage lines', false, true, sel), 'btn-primary', 'stage-lines'));
        actions.appendChild(btn('Stage hunk', () => apply('Stage hunk', false, true, null), '', 'stage-hunk'));
        if (mode === 'unstaged') {
          if (hasSel && reverseLinesOk) actions.appendChild(btn('Discard lines', () => apply('Discard lines', true, false, sel), 'btn-danger-outline', 'discard-lines'));
          actions.appendChild(btn('Discard hunk', () => apply('Discard hunk', true, false, null), 'btn-danger-outline', 'discard-hunk'));
        }
      } else if (mode === 'staged') {
        if (hasSel && reverseLinesOk) actions.appendChild(btn('Unstage lines', () => apply('Unstage lines', true, true, sel), 'btn-primary', 'unstage-lines'));
        actions.appendChild(btn('Unstage hunk', () => apply('Unstage hunk', true, true, null), '', 'unstage-hunk'));
      }
    };
    wrap.appendChild(h('div', { class: 'hunk-header' },
      h('span', { class: 'hunk-title' }, `Hunk ${hi + 1}: Lines ${hunk.newStart}-${hunk.newStart + Math.max(0, hunk.newLines - 1)}`, hunk.section ? h('span', { class: 'hunk-section' }, hunk.section) : null),
      actions));
    refreshActions();
    hunk.lines.forEach((l, li) => {
      if (shown >= MAX_LINES && !opts.showAll) {
        truncated = true;
        return;
      }
      shown++;
      const cls = l.type === '+' ? 'add' : l.type === '-' ? 'del' : l.type === '\\' ? 'meta' : 'ctx';
      const row = h('div', { class: `dl ${cls}`, role: 'row' },
        h('span', { class: 'ln' }, lineNo(l.oldNo)),
        h('span', { class: 'ln' }, lineNo(l.newNo)),
        h('span', { class: 'sign' }, l.type === '\\' ? '' : l.type),
        h('span', { class: 'code' }, l.type === '\\' ? l.text : l.text || ' '));
      const lineOk = mode === 'staged' ? reverseLinesOk : forwardLinesOk || (mode === 'unstaged' && reverseLinesOk);
      if (canSelect && lineOk && (l.type === '+' || l.type === '-')) {
        row.classList.add('selectable');
        row.title = 'Click to select this line. Shift-click selects a range.';
        row.addEventListener('click', (e) => {
          let sel = selection.get(hi);
          if (!sel) selection.set(hi, (sel = new Set()));
          if (e.shiftKey && anchor && anchor.hi === hi) {
            const [a, b] = [Math.min(anchor.li, li), Math.max(anchor.li, li)];
            for (let k = a; k <= b; k++) {
              const t = hunk.lines[k].type;
              if (t === '+' || t === '-') sel.add(k);
            }
          } else if (sel.has(li)) sel.delete(li);
          else sel.add(li);
          anchor = { hi, li };
          for (const r of wrap.querySelectorAll(`[data-h="${hi}"]`)) r.classList.toggle('selected', sel.has(+r.dataset.l));
          refreshActions();
        });
        row.dataset.h = hi;
        row.dataset.l = li;
      }
      wrap.appendChild(row);
    });
  });
  container.appendChild(wrap);
  if (truncated) {
    container.appendChild(h('div', { class: 'diff-more' },
      `This diff is large. Only the first ${MAX_LINES} lines are shown. `,
      h('button', { class: 'btn btn-sm', onclick: () => renderDiff(container, file, { ...opts, showAll: true }) }, 'Show all lines')));
  }
}

export function renderImageDiff(container, oldUrl, newUrl) {
  clear(container);
  const side = (label, url) => h('div', { class: 'img-side' }, h('div', { class: 'img-label' }, label),
    url ? h('img', { src: url, alt: label, onerror: (e) => e.target.replaceWith(h('div', { class: 'diff-empty' }, 'No image')) }) : h('div', { class: 'diff-empty' }, 'No image'));
  container.appendChild(h('div', { class: 'img-diff' }, side('Before', oldUrl), side('After', newUrl)));
}
