// Pop-up menus (used by the menu bar and for context menus).
import { h, icon } from './dom.js';

let current = null;
export function closeMenu() { if (current) current.close(); }
export const menuOpen = () => !!current;

/**
 * items: [{ label, icon?, key?, disabled?, checked?, run } | 'sep']
 * at: { x, y } or an element to drop down from.
 */
export function showMenu(items, at, { onClose = null, onNavigate = null } = {}) {
  closeMenu();
  const el = h('div.ix-menu', { role: 'menu' });
  const buttons = [];
  for (const it of items) {
    if (it === 'sep') { if (el.lastChild && !el.lastChild.classList.contains('ix-menu-sep')) el.append(h('div.ix-menu-sep', { role: 'separator' })); continue; }
    const btn = h('button.ix-menu-item', { type: 'button', role: 'menuitem', disabled: !!it.disabled, onclick: () => { close(); it.run(); } },
      h('span.ix-mi-icon', it.checked ? icon('check', 15) : it.icon ? icon(it.icon, 15) : null), h('span.ix-mi-label', it.label), it.key ? h('span.ix-mi-key', it.key) : null);
    buttons.push(btn);
    el.append(btn);
  }
  if (el.lastChild?.classList.contains('ix-menu-sep')) el.lastChild.remove();
  document.body.append(el);
  let x; let y;
  if (at instanceof Element) { const r = at.getBoundingClientRect(); x = r.left; y = r.bottom + 2; } else { x = at.x; y = at.y; }
  x = Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 4));
  y = Math.max(4, Math.min(y, window.innerHeight - el.offsetHeight - 4));
  Object.assign(el.style, { left: `${x}px`, top: `${y}px` });
  const enabled = () => buttons.filter((b) => !b.disabled);
  const onDown = (e) => { if (!el.contains(e.target) && !(at instanceof Element && at.contains(e.target))) close(); };
  const onKey = (e) => {
    const list = enabled();
    const i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); if (at instanceof HTMLElement) at.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); list[(i - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); list[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); list[list.length - 1]?.focus(); }
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && onNavigate) { e.preventDefault(); e.stopPropagation(); onNavigate(e.key === 'ArrowRight' ? 1 : -1); }
    else if (e.key === 'Tab') { e.preventDefault(); close(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.stopPropagation(); }
  };
  function close() {
    if (current !== handle) return;
    current = null;
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    el.remove();
    onClose?.();
  }
  const handle = { close, el, anchor: at };
  current = handle;
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  return handle;
}
