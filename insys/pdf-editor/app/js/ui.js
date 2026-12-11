// Dialogs, menus, toasts and the busy overlay.
import { applyIcons } from './icons.js';

/** Build a DOM element. Text is always inserted as text, never as HTML. */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && k !== 'list') { try { el[k] = v; } catch { el.setAttribute(k, v); } } else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function toast(message, opts = {}) {
  const el = h('div', { class: `toast${opts.error ? ' error' : ''}` }, message);
  if (opts.action) el.append(h('a', { onclick: () => { opts.action.fn(); el.remove(); } }, opts.action.label));
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), opts.ms || (opts.error ? 9000 : 4500));
  return el;
}

let busyDepth = 0;
export async function busy(text, fn) {
  const box = document.getElementById('busy');
  document.getElementById('busyText').textContent = text;
  busyDepth++;
  box.hidden = false;
  // Let the overlay paint before heavy work starts.
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try { return await fn((t) => { document.getElementById('busyText').textContent = t; }); }
  finally { if (--busyDepth === 0) box.hidden = true; }
}
export const isBusy = () => busyDepth > 0;

// ---- menus --------------------------------------------------------------------
let openMenu = null;
export function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }
export function showMenu(anchor, items) {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it === '-') menu.append(h('hr'));
    else if (it.heading) menu.append(h('div', { class: 'label' }, it.heading));
    else menu.append(h('button', { role: 'menuitem', disabled: !!it.disabled, dataset: it.id ? { id: it.id } : {}, onclick: () => { closeMenu(); it.fn(); } }, it.label));
  }
  document.getElementById('menus').append(menu);
  const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, bottom: anchor.y, top: anchor.y };
  place(menu, r);
  openMenu = menu;
  return menu;
}
/** Put a menu under the thing it belongs to, or above it when there is no room below, and keep it on screen. */
function place(panel, r) {
  const w = panel.offsetWidth, ht = panel.offsetHeight;
  const below = r.bottom + 4, above = r.top - 4 - ht;
  const top = below + ht <= innerHeight - 6 || above < 6 ? below : above;
  panel.style.left = `${Math.max(6, Math.min(r.left, innerWidth - w - 6))}px`;
  panel.style.top = `${Math.max(6, Math.min(top, innerHeight - ht - 6))}px`;
}
/** Show any panel the way a menu is shown: under its button, kept on screen, closed by a click elsewhere or Escape. */
export function showPopover(anchor, panel) {
  closeMenu();
  document.getElementById('menus').append(panel);
  place(panel, anchor.getBoundingClientRect());
  openMenu = panel;
  openMenu.anchor = anchor;
  return panel;
}
export const menuOpenFor = (anchor) => !!openMenu && openMenu.anchor === anchor;
document.addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.contains(e.target) && !(openMenu.anchor && openMenu.anchor.contains(e.target))) closeMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

// ---- names for icon-only buttons ------------------------------------------------
/**
 * Buttons that show only an icon say what they are as soon as they are pointed at or reached
 * with the keyboard: their name, and one line on what they do, beside the button.
 * Give each button data-name and, if there is more to say, data-tip.
 */
export function installTips(root, side = 'right') {
  let tip = null, timer = 0;
  const hide = () => { clearTimeout(timer); if (tip) { tip.remove(); tip = null; } };
  const show = (el) => {
    hide();
    timer = setTimeout(() => {
      if (!el.isConnected || !el.matches(':hover, :focus-visible')) return;
      const more = el.dataset.tip && el.dataset.tip.toLowerCase() !== el.dataset.name.toLowerCase() ? el.dataset.tip : '';
      tip = h('div', { class: 'ix-tip', role: 'tooltip' }, h('b', {}, el.dataset.name), more ? h('span', {}, more) : null);
      document.body.append(tip);
      const r = el.getBoundingClientRect();
      const left = side === 'right' ? r.right + 8 : r.left + r.width / 2 - tip.offsetWidth / 2;
      const top = side === 'right' ? r.top + r.height / 2 - tip.offsetHeight / 2 : r.bottom + 8;
      tip.style.left = `${Math.max(4, Math.min(innerWidth - tip.offsetWidth - 4, left))}px`;
      tip.style.top = `${Math.max(4, Math.min(innerHeight - tip.offsetHeight - 4, top))}px`;
    }, 90);
  };
  const named = (e) => (e.target instanceof Element ? e.target.closest('[data-name]') : null);
  root.addEventListener('pointerover', (e) => { const el = named(e); if (el && !el.contains(e.relatedTarget)) show(el); });
  root.addEventListener('pointerout', (e) => { const el = named(e); if (el && !el.contains(e.relatedTarget)) hide(); });
  root.addEventListener('focusin', (e) => { const el = named(e); if (el) show(el); });
  root.addEventListener('focusout', hide);
  root.addEventListener('pointerdown', hide);
  window.addEventListener('blur', hide);
}

// ---- dialogs ------------------------------------------------------------------
/**
 * Show a modal dialog. `buttons` is a list of { label, value, primary, validate }.
 * Resolves with the value of the button pressed, or null when dismissed.
 */
export function dialog({ title, content, buttons = [{ label: 'OK', value: true, primary: true }], wide = false, onOpen }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const done = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); if (prevFocus && prevFocus.focus) prevFocus.focus(); resolve(v); };
    const btnEls = buttons.map((b) => h('button', {
      class: b.primary ? 'primary' : '', dataset: { value: String(b.value) },
      onclick: async (e) => {
        if (b.validate) {
          e.currentTarget.disabled = true;
          let ok = false;
          try { ok = await b.validate(); } finally { e.target.disabled = false; }
          if (!ok) return;
        }
        done(b.value);
      },
    }, b.label));
    const box = h('div', { class: `dlg${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h2', {}, title), h('div', { class: 'content' }, content), h('div', { class: 'buttons' }, btnEls));
    const back = h('div', { class: 'backdrop' }, box);
    const cancel = buttons.find((b) => !b.primary);
    const onKey = (e) => {
      if (!back.isConnected || back !== document.getElementById('dialogs').lastElementChild) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(cancel ? cancel.value : null); }
      else if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') {
        const idx = buttons.findIndex((b) => b.primary);
        if (idx >= 0) { e.preventDefault(); e.stopPropagation(); btnEls[idx].click(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    document.getElementById('dialogs').append(back);
    applyIcons(box);
    const first = box.querySelector('input:not([type=hidden]), select, textarea') || btnEls[btnEls.length - 1];
    if (first) { first.focus(); if (first.select && first.type !== 'checkbox' && first.type !== 'radio') first.select(); }
    if (onOpen) onOpen(box, done);
  });
}

export const alertBox = (title, text) => dialog({ title, content: h('p', {}, text) });
export const confirmBox = (title, text, okLabel = 'OK', cancelLabel = 'Cancel') =>
  dialog({ title, content: h('p', {}, text), buttons: [{ label: cancelLabel, value: false }, { label: okLabel, value: true, primary: true }] });

/**
 * A simple form dialog. `fields` is a list of
 * { name, label, type: text|password|number|select|checkbox|radio|textarea|info, value, options, placeholder, min, max, step }.
 * `validate(values)` may return an error string. Resolves with the values or null.
 */
export async function formDialog({ title, fields, okLabel = 'OK', validate, wide }) {
  const inputs = {};
  const err = h('div', { class: 'error' });
  const shown = [];
  const rows = fields.map((f) => {
    const row = fieldRow(f);
    if (f.show) shown.push([row, f.show]);
    return row;
  });
  function fieldRow(f) {
    if (f.type === 'info') return h('p', {}, f.text);
    if (f.type === 'checkbox') {
      const input = h('input', { type: 'checkbox', checked: !!f.value, name: f.name });
      inputs[f.name] = () => input.checked;
      return h('label', { class: 'field inline' }, input, h('span', { style: { color: 'var(--text)', fontSize: '13px' } }, f.label));
    }
    if (f.type === 'radio') {
      const group = f.options.map((o) => h('label', { class: 'radio' },
        h('input', { type: 'radio', name: f.name, value: o.value, checked: o.value === f.value }),
        h('span', {}, h('b', {}, o.label), o.desc ? h('small', {}, o.desc) : null)));
      inputs[f.name] = () => (group.map((g) => g.querySelector('input')).find((i) => i.checked) || {}).value;
      return h('div', { class: 'field' }, f.label ? h('span', {}, f.label) : null, group);
    }
    let input;
    if (f.type === 'select') {
      input = h('select', { name: f.name }, f.options.map((o) => h('option', { value: o.value, selected: o.value === f.value }, o.label)));
    } else if (f.type === 'textarea') {
      input = h('textarea', { name: f.name, placeholder: f.placeholder || '' });
      input.value = f.value || '';
    } else {
      input = h('input', { type: f.type || 'text', name: f.name, placeholder: f.placeholder || '', min: f.min, max: f.max, step: f.step, autocomplete: 'off', spellcheck: false });
      input.value = f.value ?? '';
    }
    inputs[f.name] = () => (f.type === 'number' ? Number(input.value) : input.value);
    return h('label', { class: 'field' }, h('span', {}, f.label), input);
  }
  const read = () => Object.fromEntries(Object.entries(inputs).map(([k, fn]) => [k, fn()]));
  // a field with `show` is on view only while the answers so far call for it
  const body = h('div', {}, rows, err);
  const reveal = () => { const x = read(); for (const [row, show] of shown) row.hidden = !show(x); };
  body.addEventListener('change', reveal);
  reveal();
  const ok = await dialog({
    title, wide, content: body,
    buttons: [{ label: 'Cancel', value: false }, {
      label: okLabel, value: true, primary: true,
      validate: async () => { const msg = validate ? await validate(read()) : null; err.textContent = msg || ''; return !msg; },
    }],
  });
  return ok ? read() : null;
}
