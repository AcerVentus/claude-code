// Generic interface building blocks: dialogs, busy indicator, toasts, form controls.
import { h, icon } from './dom.js';
import { app } from './app.js';

let openCount = 0;
export const modalOpen = () => openCount > 0 || app.busy > 0;

function focusables(el) {
  return [...el.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled && n.offsetParent !== null);
}

/**
 * Open a modal dialog.
 *  buttons: [{ label, value, primary, danger, left, onClick(close) }]
 *  A button without onClick closes the dialog with its `value`.
 * Returns { el, body, close(value), result: Promise<value> } (Escape resolves null).
 */
export function openDialog({ title, body, buttons = [{ label: 'Close', value: null, primary: true }], wide = false, focus = null, dismissable = true }) {
  let resolve;
  const result = new Promise((r) => { resolve = r; });
  const previous = document.activeElement;
  const bodyEl = h('div.ix-dialog-body', body);
  const foot = h('div.ix-dialog-foot');
  let closed = false;
  const close = (value = null) => {
    if (closed) return;
    closed = true;
    openCount--;
    backdrop.remove();
    try { previous?.focus?.({ preventScroll: true }); } catch { /* element is gone */ }
    resolve(value);
  };
  const controls = [];
  for (const b of buttons) {
    const btn = h(`button.ix-btn${b.primary ? '.ix-primary' : ''}${b.danger ? '.ix-danger' : ''}${b.left ? '.ix-foot-left' : ''}`, { type: 'button', onclick: () => (b.onClick ? b.onClick(close, btn) : close(b.value)) }, b.label);
    if (b.primary) btn.dataset.primary = '';
    if (b.id) btn.dataset.id = b.id;
    controls.push(btn);
    foot.append(btn);
  }
  const dialog = h(`div.ix-dialog${wide ? '.ix-wide' : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div.ix-dialog-head', h('h2', title), dismissable ? h('button.ix-tb', { title: 'Close', onclick: () => close(null) }, icon('close', 16)) : null),
    bodyEl, foot);
  const backdrop = h('div.ix-backdrop', dialog);
  backdrop.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' && dismissable) { e.preventDefault(); close(null); return; }
    if (e.key === 'Enter' && !e.shiftKey && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement) && !(e.target instanceof HTMLSelectElement)) {
      const primary = foot.querySelector('[data-primary]:not(:disabled)');
      if (primary) { e.preventDefault(); primary.click(); }
      return;
    }
    if (e.key === 'Tab') {
      const items = focusables(dialog);
      if (!items.length) return;
      const first = items[0]; const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  for (const type of ['keyup', 'keypress', 'pointerdown', 'wheel', 'paste', 'copy', 'cut']) backdrop.addEventListener(type, (e) => e.stopPropagation());
  openCount++;
  document.body.append(backdrop);
  const target = (typeof focus === 'function' ? focus() : focus) || bodyEl.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=range]), textarea, select') || foot.querySelector('[data-primary]') || controls[0];
  target?.focus?.();
  if (target instanceof HTMLInputElement && target.type !== 'file') { try { target.select(); } catch { /* not a text input */ } }
  return { el: dialog, body: bodyEl, foot, close, result };
}

export function alertDialog(title, message, { kind = 'info' } = {}) {
  return openDialog({ title, body: h(`div${kind === 'error' ? '.ix-error' : ''}`, { style: { whiteSpace: 'pre-wrap' } }, message), buttons: [{ label: 'OK', value: true, primary: true }] }).result;
}

/** Resolves true (ok), false (the `no` button, if any) or null (cancelled). */
export function confirmDialog(title, message, { ok = 'OK', cancel = 'Cancel', no = null, danger = false } = {}) {
  const buttons = [{ label: cancel, value: null }];
  if (no) buttons.push({ label: no, value: false });
  buttons.push({ label: ok, value: true, primary: !danger, danger });
  return openDialog({ title, body: h('div', { style: { whiteSpace: 'pre-wrap' } }, message), buttons, focus: () => null }).result;
}

export function promptDialog(title, { label = '', value = '', type = 'text', placeholder = '', ok = 'OK', hint = '', validate = null } = {}) {
  const input = h('input.ix-input', { type, value, placeholder, autocomplete: type === 'password' ? 'off' : undefined });
  const err = h('div.ix-error', { hidden: true });
  const dlg = openDialog({
    title,
    body: [field(label, input, hint), err],
    buttons: [{ label: 'Cancel', value: null }, {
      label: ok, primary: true, onClick: (close) => {
        const problem = validate ? validate(input.value) : null;
        if (problem) { err.textContent = problem; err.hidden = false; input.focus(); return; }
        close(input.value);
      },
    }],
  });
  return dlg.result;
}

/* ---------- form controls ---------- */

export function field(label, control, hint = '') {
  return h('label.ix-field', label ? h('span', label) : null, control, hint ? h('small', hint) : null);
}

export function checkbox(label, checked = false, hint = '') {
  const input = h('input', { type: 'checkbox', checked });
  const el = h('label.ix-check', input, h('span', label, hint ? h('div.ix-hint', hint) : null));
  return { el, input, get value() { return input.checked; } };
}

export function select(options, value) {
  const el = h('select.ix-select');
  for (const [v, label] of options) el.append(h('option', { value: v, selected: String(v) === String(value) }, label));
  return el;
}

let radioSeq = 0;
export function radioList(options, value) {
  const name = `ix-radio-${++radioSeq}`;
  const el = h('div.ix-radio-list', { role: 'radiogroup' });
  const inputs = [];
  for (const [v, label, hint] of options) {
    const input = h('input', { type: 'radio', name, value: v, checked: v === value });
    inputs.push(input);
    el.append(h('label.ix-check', input, h('span', label, hint ? h('div.ix-hint', hint) : null)));
  }
  return { el, inputs, get value() { return inputs.find((i) => i.checked)?.value ?? null; }, onChange(fn) { for (const i of inputs) i.addEventListener('change', () => fn(i.value)); } };
}

export function segmented(options, value, onChange) {
  const el = h('div.ix-seg', { role: 'tablist' });
  let current = value;
  const btns = options.map(([v, label]) => h('button', { type: 'button', role: 'tab', class: v === value ? 'ix-active' : '', onclick: () => { current = v; for (const b of btns) b.classList.toggle('ix-active', b.dataset.value === v); onChange(v); }, dataset: { value: v } }, label));
  el.append(...btns);
  return { el, get value() { return current; } };
}

/* ---------- busy indicator ---------- */

app.busy = 0;
let busyEl = null;
let busyTimer = 0;

/**
 * Run a long task with the interface locked. Errors are shown to the user and
 * the function then resolves to `undefined`.
 * `fn` receives a progress reporter: progress(done, total, label?).
 */
export async function runBusy(label, fn) {
  if (app.busy > 0) { // nested call: reuse the visible indicator
    return fn(() => {});
  }
  app.busy++;
  const text = h('span', label);
  const bar = h('div');
  const progressEl = h('div.ix-progress', { hidden: true }, bar);
  busyEl = h('div.ix-busy', { role: 'alert', 'aria-busy': 'true' }, h('div.ix-busy-card', { style: { visibility: 'hidden' } }, h('div.ix-busy-row', h('div.ix-spinner'), text), progressEl));
  for (const type of ['keydown', 'keyup', 'pointerdown', 'wheel']) busyEl.addEventListener(type, (e) => { e.stopPropagation(); e.preventDefault(); });
  document.body.append(busyEl);
  const card = busyEl.firstChild;
  busyTimer = setTimeout(() => { card.style.visibility = 'visible'; }, 250);
  const blockKeys = (e) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener('keydown', blockKeys, true);
  const progress = (done, total, note) => {
    if (note) text.textContent = note;
    if (total > 0) { progressEl.hidden = false; bar.style.width = `${Math.round((100 * done) / total)}%`; }
  };
  try {
    // Let the indicator paint before heavy synchronous work starts.
    await new Promise((r) => { setTimeout(r, 0); });
    return await fn(progress);
  } catch (e) {
    console.error(e);
    endBusy(blockKeys);
    await alertDialog('Something went wrong', friendlyError(e), { kind: 'error' });
    return undefined;
  } finally {
    endBusy(blockKeys);
  }
}

function endBusy(blockKeys) {
  if (!busyEl) return;
  clearTimeout(busyTimer);
  window.removeEventListener('keydown', blockKeys, true);
  busyEl.remove();
  busyEl = null;
  app.busy = 0;
}

export function friendlyError(e) {
  if (!e) return 'Unknown error.';
  if (e.name === 'PdfError') return e.message;
  if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return 'Permission to access the file was denied.';
  if (e.name === 'QuotaExceededError') return 'There is not enough storage space.';
  if (/out of memory|allocation failed|Array buffer allocation/i.test(String(e.message))) return 'There is not enough memory for this operation.';
  return String(e.message || e);
}

/* ---------- toasts ---------- */

let toastHost = null;
export function toast(message, kind = 'info', timeout = 5000) {
  if (!toastHost) { toastHost = h('div.ix-toasts', { 'aria-live': 'polite' }); document.body.append(toastHost); }
  const el = h('div.ix-toast', { dataset: { kind }, role: kind === 'error' ? 'alert' : 'status' }, message);
  toastHost.append(el);
  const remove = () => el.remove();
  el.addEventListener('click', remove);
  if (timeout) setTimeout(remove, timeout);
  return remove;
}
