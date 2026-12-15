// DOM helpers, icons, dialogs, context menus and toasts. No framework.

export function h(tag, props, ...children) {
  const el = tag === 'frag' ? document.createDocumentFragment() : document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled' || k === 'indeterminate') el[k] = v;
      else if (k === 'html') el.innerHTML = v; // only used with static strings
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

// Make el.append() accept nested arrays and skip null/false, like h() does.
// The code base builds children with conditionals, so this keeps every call site safe.
function flatten(list, out = []) {
  for (const c of list) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) flatten(c, out);
    else out.push(c);
  }
  return out;
}
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  const native = proto.append;
  proto.append = function (...children) {
    native.apply(this, flatten(children));
  };
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

// ---------- icons (stroke icons, 24x24) ----------
const ICONS = {
  commit: '<circle cx="12" cy="12" r="3"/><path d="M3 12h6M15 12h6"/>',
  pull: '<path d="M12 3v14M6 11l6 6 6-6M5 21h14"/>',
  push: '<path d="M18 9l-6-6-6 6M12 3v14M5 21h14"/>',
  fetch: '<path d="M12 13v8M8 17l4 4 4-4"/><path d="M20 16.7A5 5 0 0 0 18 7h-1.26A8 8 0 1 0 4 15.25"/>',
  branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  merge: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  stash: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
  discard: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  tag: '<path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1"/>',
  terminal: '<path d="M4 17l6-6-6-6M12 19h8"/>',
  settings: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  flow: '<rect x="3" y="3" width="8" height="8" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="M3.3 7 12 12l8.7-5M12 22V12"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  clone: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
};

export function icon(name, size = 16) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  return span;
}

// ---------- toasts ----------
let toastHost;
export function toast(message, type = 'info', ms = 4000) {
  if (!toastHost) toastHost = document.body.appendChild(h('div', { class: 'toasts', 'aria-live': 'polite' }));
  const el = h('div', { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' },
    h('div', { class: 'toast-text' }, message),
    h('button', { class: 'toast-close', title: 'Close', onclick: () => el.remove() }, icon('x', 14)));
  toastHost.appendChild(el);
  if (ms) setTimeout(() => el.remove(), type === 'error' ? Math.max(ms, 9000) : ms);
  return el;
}

export function showError(e, title = 'Error') {
  console.error(e);
  const msg = e && e.message ? e.message : String(e);
  toast(h('div', null, h('strong', null, title), h('pre', { class: 'toast-pre' }, msg)), 'error');
}

// ---------- busy overlay with progress (fed by server-sent events) ----------
let busyCount = 0;
let busyEl;
export function setProgressLine(text) {
  if (busyEl) busyEl.querySelector('.busy-progress').textContent = text;
}
export async function busy(label, fn) {
  busyCount++;
  if (!busyEl) {
    busyEl = h('div', { class: 'busy', role: 'status' },
      h('div', { class: 'busy-box' }, h('div', { class: 'spinner' }), h('div', { class: 'busy-label' }), h('div', { class: 'busy-progress' })));
  }
  busyEl.querySelector('.busy-label').textContent = label;
  busyEl.querySelector('.busy-progress').textContent = '';
  // Show only for slow operations, so quick actions do not flash.
  const t = setTimeout(() => document.body.appendChild(busyEl), 250);
  try {
    return await fn();
  } finally {
    clearTimeout(t);
    if (--busyCount === 0) busyEl.remove();
  }
}

// ---------- modal dialogs ----------
export function modal({ title, body, buttons = [], width = 520, onClose, className = '' }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const close = (value) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      if (onClose) onClose(value);
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(value);
    };
    const footer = h('div', { class: 'modal-footer' });
    for (const b of buttons) {
      footer.appendChild(h('button', {
        class: `btn ${b.primary ? 'btn-primary' : ''} ${b.danger ? 'btn-danger' : ''}`,
        type: b.primary ? 'submit' : 'button',
        'data-testid': b.testid,
        onclick: async (ev) => {
          ev.preventDefault();
          if (b.onClick) {
            const btn = ev.currentTarget;
            btn.disabled = true;
            try {
              const r = await b.onClick();
              if (r !== false) close(r === undefined ? b.value ?? true : r);
            } catch (e) {
              showError(e);
            } finally {
              btn.disabled = false;
            }
          } else close(b.value ?? null);
        },
      }, b.label));
    }
    const dialog = h('form', { class: `modal ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, style: { width: typeof width === 'number' ? `${width}px` : width },
      onsubmit: (e) => {
        e.preventDefault();
        const primary = footer.querySelector('.btn-primary');
        if (primary && !primary.disabled) primary.click();
      } },
    h('div', { class: 'modal-header' }, h('h2', null, title), h('button', { type: 'button', class: 'icon-btn', title: 'Close', onclick: () => close(null) }, icon('x'))),
    h('div', { class: 'modal-body' }, body),
    buttons.length ? footer : null);
    const overlay = h('div', { class: 'modal-overlay', onmousedown: (e) => { if (e.target === overlay) close(null); } }, dialog);
    const onKey = (e) => {
      const top = [...document.querySelectorAll('.modal-overlay')].pop();
      if (e.key === 'Escape' && top === overlay) {
        e.stopPropagation();
        close(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    const first = dialog.querySelector('[autofocus], .modal-body input:not([type=checkbox]):not([type=radio]), .modal-body textarea, .modal-body select');
    (first || footer.querySelector('.btn-primary') || dialog).focus();
    dialog._close = close;
  });
}

export async function confirmDialog(title, message, { okLabel = 'OK', danger = false } = {}) {
  return !!(await modal({
    title,
    body: h('div', { class: 'confirm-text' }, message),
    buttons: [{ label: 'Cancel', value: false }, { label: okLabel, primary: true, danger, value: true, testid: 'confirm-ok' }],
    width: 460,
  }));
}

/**
 * Form dialog. fields: [{ name, label, type: text|textarea|checkbox|select|radio|password|info,
 * value, options: [{value,label}], placeholder, required, help }]
 * Resolves with an object of values, or null when cancelled.
 */
export function formDialog({ title, fields, okLabel = 'OK', danger = false, width = 520, validate, onSubmit, extra }) {
  const inputs = {};
  const body = h('div', { class: 'form' });
  for (const f of fields) {
    if (f.type === 'info') {
      body.appendChild(h('div', { class: 'form-info' }, f.value));
      continue;
    }
    if (f.type === 'section') {
      body.appendChild(h('div', { class: 'form-section' }, f.label));
      continue;
    }
    let input;
    const id = `f-${f.name}-${Math.random().toString(36).slice(2, 7)}`;
    if (f.type === 'textarea') {
      input = h('textarea', { id, name: f.name, rows: f.rows || 4, placeholder: f.placeholder || '', class: f.mono ? 'mono' : '' });
      input.value = f.value || '';
    } else if (f.type === 'checkbox') {
      input = h('input', { id, type: 'checkbox', name: f.name, checked: !!f.value });
    } else if (f.type === 'select') {
      input = h('select', { id, name: f.name }, (f.options || []).map((o) => h('option', { value: o.value, selected: o.value === f.value }, o.label ?? o.value)));
    } else if (f.type === 'radio') {
      input = h('div', { class: 'radio-group', role: 'radiogroup' }, (f.options || []).map((o) => h('label', { class: 'radio' },
        h('input', { type: 'radio', name: f.name, value: o.value, checked: o.value === f.value }), h('span', null, o.label, o.help ? h('small', null, o.help) : null))));
    } else {
      input = h('input', { id, type: f.type || 'text', name: f.name, placeholder: f.placeholder || '', autocomplete: 'off', spellcheck: 'false', class: f.mono ? 'mono' : '' });
      input.value = f.value ?? '';
      if (f.list) {
        const listId = `${id}-list`;
        input.setAttribute('list', listId);
        body.appendChild(h('datalist', { id: listId }, f.list.map((v) => h('option', { value: v }))));
      }
    }
    if (f.testid) input.dataset.testid = f.testid;
    if (f.autofocus) input.setAttribute('autofocus', '');
    inputs[f.name] = input;
    const row = f.type === 'checkbox'
      ? h('label', { class: 'form-row form-check', for: id }, input, h('span', null, f.label, f.help ? h('small', null, f.help) : null))
      : h('div', { class: 'form-row' }, h('label', { for: id }, f.label), input, f.help ? h('small', { class: 'help' }, f.help) : null);
    if (f.hidden) row.hidden = true;
    f._row = row;
    body.appendChild(row);
  }
  if (extra) body.appendChild(extra(inputs));
  const values = () => {
    const v = {};
    for (const f of fields) {
      const i = inputs[f.name];
      if (!i) continue;
      if (f.type === 'checkbox') v[f.name] = i.checked;
      else if (f.type === 'radio') v[f.name] = (i.querySelector('input:checked') || {}).value;
      else v[f.name] = i.value;
    }
    return v;
  };
  for (const f of fields) if (f.onChange && inputs[f.name]) inputs[f.name].addEventListener('change', () => f.onChange(values(), inputs, fields));
  return modal({
    title,
    body,
    width,
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: okLabel,
        primary: true,
        danger,
        testid: 'dialog-ok',
        onClick: async () => {
          const v = values();
          for (const f of fields) {
            if (f.required && !String(v[f.name] ?? '').trim() && !(f._row && f._row.hidden)) {
              inputs[f.name].focus();
              throw new Error(`${f.label} is required`);
            }
          }
          if (validate) {
            const msg = validate(v);
            if (msg) throw new Error(msg);
          }
          if (onSubmit) {
            const r = await onSubmit(v);
            if (r === false) return false;
          }
          return v;
        },
      },
    ],
  });
}

// ---------- context menus ----------
let openMenu = null;
export function closeMenu() {
  if (openMenu) {
    openMenu.remove();
    openMenu = null;
  }
}
document.addEventListener('mousedown', (e) => {
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu();
});
window.addEventListener('blur', closeMenu);

/** items: [{ label, action, disabled, danger, separator, submenu }] */
export function contextMenu(x, y, items) {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it.separator) {
      menu.appendChild(h('div', { class: 'menu-sep' }));
      continue;
    }
    if (it.header) {
      menu.appendChild(h('div', { class: 'menu-header' }, it.header));
      continue;
    }
    menu.appendChild(h('button', {
      class: `menu-item ${it.danger ? 'danger' : ''}`,
      role: 'menuitem',
      disabled: !!it.disabled,
      'data-testid': it.testid,
      onclick: () => {
        closeMenu();
        it.action && it.action();
      },
    }, it.label));
  }
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 4)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 4)}px`;
  openMenu = menu;
  const first = menu.querySelector('.menu-item:not([disabled])');
  if (first) first.focus();
  menu.addEventListener('keydown', (e) => {
    const list = [...menu.querySelectorAll('.menu-item:not([disabled])')];
    const i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      list[(i + 1) % list.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      list[(i - 1 + list.length) % list.length].focus();
    }
  });
  return menu;
}

// ---------- misc ----------
export function relTime(unix) {
  const s = Date.now() / 1000 - unix;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(unix);
}

export function fmtDate(unix, withTime = true) {
  const d = new Date(unix * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}` : date;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied: ${text.length > 60 ? text.slice(0, 60) + '…' : text}`, 'info', 1800);
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('Copied', 'info', 1500);
  }
}

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

/** Make a splitter element resize the previous sibling (or next with reverse). */
export function splitter(el, { direction = 'horizontal', target, min = 120, max = 2000, storageKey, reverse = false }) {
  const prop = direction === 'horizontal' ? 'width' : 'height';
  if (storageKey) {
    const saved = localStorage.getItem(storageKey);
    if (saved) target.style[prop] = saved;
  }
  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const start = direction === 'horizontal' ? e.clientX : e.clientY;
    const startSize = target.getBoundingClientRect()[prop];
    document.body.classList.add(direction === 'horizontal' ? 'resizing-h' : 'resizing-v');
    const move = (ev) => {
      const pos = direction === 'horizontal' ? ev.clientX : ev.clientY;
      const delta = reverse ? start - pos : pos - start;
      target.style[prop] = `${Math.max(min, Math.min(max, startSize + delta))}px`;
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing-h', 'resizing-v');
      if (storageKey) localStorage.setItem(storageKey, target.style[prop]);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}

export const STATUS_LABEL = {
  M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Conflict', '?': 'Untracked', '!': 'Ignored',
};
