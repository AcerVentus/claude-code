// The font list for the Text tool: search box on top, every font shown in its own letters.
import { h, showPopover, closeMenu } from './ui.js';
import { fontGroups, cssFamily, previewAll, loadSystemFonts, systemFontsState, onFontsChanged } from './fonts.js';

let redraw = null;
onFontsChanged(() => { if (redraw) redraw(); });

export function openFontPicker(anchor, current, choose) {
  const search = h('input', { type: 'search', placeholder: 'Search fonts', 'aria-label': 'Search fonts', spellcheck: false, autocomplete: 'off' });
  const list = h('div', { class: 'fontlist', role: 'listbox', 'aria-label': 'Fonts' });
  const panel = h('div', { class: 'menu fontmenu' }, h('div', { class: 'fontsearch' }, search), list);
  let active = null;
  const setActive = (el) => {
    if (active) active.classList.remove('active');
    active = el;
    if (el) { el.classList.add('active'); el.scrollIntoView({ block: 'nearest' }); }
  };
  const pickFont = (id) => { closeMenu(); choose(id); };

  const draw = () => {
    if (!panel.isConnected && redraw === draw && panel.dataset.shown) { redraw = null; return; }
    const q = search.value.trim().toLowerCase();
    const keepTop = list.scrollTop;
    list.replaceChildren();
    for (const group of fontGroups()) {
      const fonts = group.fonts.filter((f) => !q || f.name.toLowerCase().includes(q) || (f.like || '').toLowerCase().includes(q));
      const isSystem = group.label === 'On this computer';
      if (!fonts.length && !(isSystem && !q)) continue;
      list.append(h('div', { class: 'label' }, group.label));
      if (isSystem && !group.fonts.length) {
        const state = systemFontsState();
        list.append(h('div', { class: 'fontnote' }, state === 'loading' ? 'Looking for the fonts on this computer…'
          : state === 'unavailable' ? 'The fonts installed on this computer are offered in the desktop app.'
            : 'The fonts installed on this computer could not be listed.'));
        continue;
      }
      for (const f of fonts) {
        list.append(h('button', { class: `fontitem${f.id === current ? ' on' : ''}`, role: 'option', 'aria-selected': f.id === current ? 'true' : 'false', dataset: { font: f.id }, onclick: () => pickFont(f.id) },
          h('span', { class: 'nm', style: { fontFamily: cssFamily(f.id) } }, f.name),
          f.like ? h('span', { class: 'like' }, `like ${f.like}`) : null));
      }
    }
    if (!list.children.length) list.append(h('div', { class: 'fontnote' }, 'No font with that name.'));
    list.scrollTop = keepTop;
    setActive(q ? list.querySelector('.fontitem') : null);
  };
  redraw = draw;

  search.addEventListener('input', () => { list.scrollTop = 0; draw(); });
  search.addEventListener('keydown', (e) => {
    e.stopPropagation();
    const items = [...list.querySelectorAll('.fontitem')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = items.indexOf(active) + (e.key === 'ArrowDown' ? 1 : -1);
      setActive(items[Math.max(0, Math.min(items.length - 1, i))] || null);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const el = active || items[0];
      if (el) pickFont(el.dataset.font);
    } else if (e.key === 'Escape') closeMenu();
  });
  // Clicking in the list must not take the typing cursor out of text that is being edited.
  panel.addEventListener('pointerdown', (e) => { if (e.target !== search) e.preventDefault(); });

  draw();
  showPopover(anchor, panel);
  panel.dataset.shown = '1';
  const on = list.querySelector('.fontitem.on');
  if (on) on.scrollIntoView({ block: 'center' });
  previewAll();
  loadSystemFonts();
  return panel;
}
