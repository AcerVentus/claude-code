// Sidebar: page thumbnails (select, reorder, page actions), bookmarks and comments.
import { h, s, icon, clear, debounce } from './dom.js';
import { store, on, saveSettings, findObject } from './store.js';
import { app } from './app.js';
import { showMenu } from './menu.js';
import { promptDialog, confirmDialog } from './ui.js';
import * as actions from './actions.js';
import { buildObject, labelOf, revealObject, openComment } from './overlay.js';
import { ANNOT_TYPES } from '../model.js';
import { menuItems } from './commands.js';
import { openExternal } from './platform.js';

const THUMB_W = 96;
let selected = new Set();
let anchor = null;
let gridEl = null;

/** The thumbnail selection counts only while the Pages panel is on screen, where it can be seen. */
const selectionShown = () => !!gridEl && gridEl.offsetParent !== null;
export const selectedPages = () => (selectionShown() ? [...selected].sort((a, b) => a - b) : []);
app.selectedPages = selectedPages;
app.targetPages = () => { const sel = selectedPages(); return sel.length ? sel : [app.viewer.current]; };

/* ---------- pages ---------- */

function pagesPanel() {
  const grid = h('div.ix-thumbs', { role: 'listbox', 'aria-label': 'Pages', 'aria-multiselectable': 'true', tabIndex: 0 });
  const tools = h('div.ix-side-tools');
  gridEl = grid;
  let thumbs = [];
  let token = 0;
  let queue = [];
  let working = null; // the rebuild (token) whose thumbnails are being drawn
  let ownScroll = 0; // when this panel last moved the document view itself
  const goTo = (index) => { ownScroll = performance.now(); app.viewer.scrollToPage(index); };
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const t = thumbs[Number(e.target.dataset.page)];
      if (!t || t.el !== e.target) continue;
      t.visible = e.isIntersecting;
      if (e.isIntersecting && !t.done && !queue.includes(t)) queue.push(t);
    }
    pump();
  }, { root: null, rootMargin: '300px' });

  async function pump() {
    // One run per rebuild: a run for thumbnails that no longer exist must not block the new ones.
    if (working === token) return;
    const my = token;
    working = my;
    try {
      while (queue.length && my === token) {
        const t = queue.shift();
        if (t.done || !t.visible) continue;
        const view = app.viewer.views[t.index];
        if (!view) continue;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const viewport = view.page.getViewport({ scale: (THUMB_W * dpr) / view.width1 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width)); canvas.height = Math.max(1, Math.round(viewport.height));
        try {
          await view.page.render({ canvas, viewport, intent: 'display' }).promise;
        } catch { continue; }
        if (my !== token) return;
        t.frame.querySelector('canvas')?.remove();
        t.frame.prepend(canvas);
        t.done = true;
      }
    } finally {
      if (working === my) working = null;
      if (queue.length && my === token) pump();
    }
  }

  const drawObjects = (t) => {
    const view = app.viewer.views[t.index];
    const list = store.doc?.pages[t.index] || [];
    t.svg.replaceChildren();
    if (!view || !list.length) return;
    const g = s('g', { transform: `matrix(${view.viewport1.transform.join(' ')})` });
    for (const o of list) g.append(buildObject(o, { thumb: true }).node);
    t.svg.append(g);
  };

  const syncSelection = () => {
    for (const t of thumbs) {
      const on_ = selected.has(t.index);
      t.el.classList.toggle('ix-selected', on_);
      t.el.setAttribute('aria-selected', String(on_));
      t.el.classList.toggle('ix-current', t.index === app.viewer.current);
    }
  };

  let cursor = null;
  const select = (index, e) => {
    cursor = index;
    if (e && e.shiftKey && anchor !== null) {
      const [a, b] = [Math.min(anchor, index), Math.max(anchor, index)];
      if (!(e.ctrlKey || e.metaKey)) selected = new Set();
      for (let i = a; i <= b; i++) selected.add(i);
    } else if (e && (e.ctrlKey || e.metaKey)) {
      if (selected.has(index)) selected.delete(index); else selected.add(index);
      anchor = index;
    } else { selected = new Set([index]); anchor = index; }
    syncSelection();
  };

  let dropTarget = null;
  const clearDrop = () => { if (dropTarget) dropTarget.el.classList.remove('ix-drop-before', 'ix-drop-after'); dropTarget = null; };

  function rebuild() {
    token++;
    queue = [];
    observer.disconnect();
    const top = grid.parentElement?.scrollTop || 0;
    const views = app.viewer?.views || [];
    selected = new Set([...selected].filter((i) => i < views.length));
    if (anchor !== null && anchor >= views.length) anchor = null;
    thumbs = views.map((view, index) => {
      const hgt = Math.max(8, Math.round((THUMB_W * view.height1) / view.width1));
      const svg = s('svg', { viewBox: `0 0 ${view.width1} ${view.height1}`, preserveAspectRatio: 'none' });
      const frame = h('div.ix-thumb-frame', { style: { width: `${THUMB_W}px`, height: `${hgt}px` } }, svg);
      const el = h('div.ix-thumb', { role: 'option', draggable: actions.editable(), dataset: { page: String(index) }, title: `Page ${index + 1}` }, frame, h('span.ix-thumb-label', String(index + 1)));
      const t = { index, el, frame, svg, done: false, visible: false };
      el.addEventListener('click', (e) => { select(index, e); if (!e.shiftKey && !e.ctrlKey && !e.metaKey) goTo(index); grid.focus({ preventScroll: true }); });
      el.addEventListener('dblclick', () => goTo(index));
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!selected.has(index)) select(index, null);
        showMenu(menuItems(['page.rotateCw', 'page.rotateCcw', 'sep', 'page.duplicate', 'page.deleteNow', 'sep', 'page.insert', 'page.extract', 'page.crop', 'file.exportImages']), { x: e.clientX, y: e.clientY });
      });
      el.addEventListener('dragstart', (e) => {
        if (!actions.editable()) { e.preventDefault(); return; }
        if (!selected.has(index)) select(index, null);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-insys-pages', JSON.stringify(selectedPages()));
      });
      el.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes('application/x-insys-pages')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const r = el.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        clearDrop();
        dropTarget = t;
        el.classList.add(after ? 'ix-drop-after' : 'ix-drop-before');
        t.after = after;
      });
      el.addEventListener('dragleave', () => { if (dropTarget === t) clearDrop(); });
      el.addEventListener('drop', async (e) => {
        if (!e.dataTransfer.types.includes('application/x-insys-pages')) return;
        e.preventDefault();
        e.stopPropagation();
        const before = index + (t.after ? 1 : 0);
        clearDrop();
        const moving = selectedPages();
        const firstNew = before - moving.filter((i) => i < before).length;
        const ok = await actions.movePages(moving, before);
        if (ok) { selected = new Set(moving.map((_, k) => firstNew + k)); anchor = firstNew; syncSelection(); goTo(firstNew); }
      });
      el.addEventListener('dragend', clearDrop);
      drawObjects(t);
      return t;
    });
    grid.replaceChildren(...thumbs.map((t) => t.el));
    for (const t of thumbs) observer.observe(t.el);
    if (grid.parentElement) grid.parentElement.scrollTop = top;
    syncSelection();
  }

  grid.addEventListener('keydown', (e) => {
    if (!store.doc) return;
    const n = thumbs.length;
    const cur = Math.min(n - 1, cursor ?? anchor ?? app.viewer.current);
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size) { e.preventDefault(); e.stopPropagation(); app.run('page.deleteNow'); }
    else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); selected = new Set(thumbs.map((t) => t.index)); syncSelection(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault(); e.stopPropagation();
      const next = Math.min(n - 1, Math.max(0, cur + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1)));
      if (e.shiftKey) { if (anchor === null) anchor = cur; select(next, { shiftKey: true }); } else select(next, null);
      thumbs[next]?.el.scrollIntoView({ block: 'nearest' });
      goTo(next);
    } else if (e.key === 'Escape' && selected.size) { e.stopPropagation(); selected = new Set(); syncSelection(); }
  });

  const btn = (id) => {
    const c = app.commandInfo(id);
    return h('button.ix-tb', { type: 'button', title: c.label.replace(/…$/, ''), 'aria-label': c.label.replace(/…$/, ''), dataset: { cmd: id }, onclick: () => app.run(id) }, icon(c.icon || 'info', 16));
  };
  tools.append(btn('page.rotateCcw'), btn('page.rotateCw'), btn('page.insert'), btn('page.duplicate'), btn('page.deleteNow'), btn('page.extract'));
  const refreshTools = () => { for (const b of tools.children) b.disabled = !app.commandEnabled(b.dataset.cmd); };

  on('viewer', () => { rebuild(); refreshTools(); });
  on('objects', (d) => { for (const t of thumbs) if (!d?.pages || d.pages.includes(t.index)) drawObjects(t); });
  on('view', () => { for (const t of thumbs) t.el.classList.toggle('ix-current', t.index === app.viewer.current); });
  on('doc', () => { selected = new Set(); anchor = null; cursor = null; });
  on('page', () => {
    // A single selected page is "the page I clicked". Once the reader moves on to
    // another page in the document view, page commands follow the page on screen.
    if (selected.size === 1 && !selected.has(app.viewer.current) && performance.now() - ownScroll > 600) { selected = new Set(); anchor = null; syncSelection(); refreshTools(); }
    const t = thumbs[app.viewer.current];
    for (const x of thumbs) x.el.classList.toggle('ix-current', x === t);
    if (t && grid.offsetParent) t.el.scrollIntoView({ block: 'nearest' });
  });
  for (const ev of ['doc', 'history', 'selection']) on(ev, refreshTools);
  return { el: [tools, h('div.ix-side-scroll', grid)], onShow: () => { rebuild(); refreshTools(); } };
}

/* ---------- bookmarks ---------- */

function bookmarksPanel() {
  const tree = h('ul.ix-tree', { role: 'tree' });
  const empty = h('div.ix-side-empty');
  const tools = h('div.ix-side-tools');
  let outline = [];
  let token = 0;
  const collapsed = new Set();
  const shapeOf = (items) => items.map((it) => shapeOf(it.items || []));

  const addBookmark = async (after = null) => {
    if (!actions.editable()) return;
    const page = app.viewer.current;
    const title = await promptDialog('Add bookmark', { label: `Name of the bookmark for page ${page + 1}`, value: `Page ${page + 1}`, ok: 'Add', validate: (v) => (v.trim() ? null : 'Enter a name.') });
    if (title === null) return;
    await actions.bookmarkAdd(shapeOf(outline), title.trim(), page, after);
    Object.assign(store.settings, { sidebar: 'bookmarks', sidebarOpen: true }); saveSettings();
  };
  app.addBookmark = () => addBookmark(null);

  const renderLevel = (items, parent, path) => {
    items.forEach((it, i) => {
      const p = [...path, i];
      const key = p.join('.');
      const kids = it.items || [];
      const li = h('li', { role: 'treeitem' });
      const open = !collapsed.has(key);
      const row = h('div.ix-tree-row',
        kids.length ? h('button.ix-tree-toggle', { type: 'button', 'aria-label': open ? 'Collapse' : 'Expand', onclick: () => { if (open) collapsed.add(key); else collapsed.delete(key); render(); } }, icon(open ? 'chevronDown' : 'chevronRight', 13)) : h('span.ix-tree-toggle'),
        h('button.ix-tree-title', { type: 'button', title: it.title, style: { fontWeight: it.bold ? '700' : '400', fontStyle: it.italic ? 'italic' : 'normal' }, onclick: () => { if (it.dest) app.linkService.goToDestination(it.dest); else if (it.url) openExternal(it.url); } }, it.title || '(untitled)'));
      if (actions.editable()) {
        row.append(
          h('button.ix-tb', { type: 'button', title: 'Rename', onclick: async () => {
            const title = await promptDialog('Rename bookmark', { label: 'Name', value: it.title, ok: 'Rename', validate: (v) => (v.trim() ? null : 'Enter a name.') });
            if (title !== null && title.trim() !== it.title) await actions.bookmarkRename(shapeOf(outline), p, title.trim());
          } }, icon('text', 13)),
          h('button.ix-tb', { type: 'button', title: 'Delete', onclick: async () => {
            const ok = await confirmDialog('Delete bookmark', `Delete the bookmark “${it.title}”${kids.length ? ' and the bookmarks inside it' : ''}?`, { ok: 'Delete', danger: true });
            if (ok) await actions.bookmarkDelete(shapeOf(outline), p);
          } }, icon('trash', 13)));
      }
      li.append(row);
      if (kids.length && open) { const ul = h('ul', { role: 'group' }); renderLevel(kids, ul, p); li.append(ul); }
      parent.append(li);
    });
  };
  const render = () => {
    clear(tree);
    renderLevel(outline, tree, []);
    empty.hidden = outline.length > 0;
    empty.textContent = store.doc ? 'This document has no bookmarks.' : '';
    tools.hidden = !actions.editable();
  };
  const load = async () => {
    const my = ++token;
    outline = [];
    const pdf = app.viewer?.pdf;
    if (pdf) { try { outline = (await pdf.getOutline()) || []; } catch { outline = []; } }
    if (my !== token) return;
    render();
  };
  tools.append(h('button.ix-btn', { type: 'button', onclick: () => addBookmark(null) }, icon('plus', 15), 'Bookmark this page'));
  on('viewer', load);
  return { el: [tools, h('div.ix-side-scroll', tree, empty)], onShow: load };
}

/* ---------- comments ---------- */

const FOREIGN_SKIP = new Set(['Link', 'Widget', 'Popup']);
const FOREIGN_NAMES = { Text: 'Note', FreeText: 'Text box', Highlight: 'Highlight', Underline: 'Underline', StrikeOut: 'Strikethrough', Squiggly: 'Squiggly underline', Ink: 'Drawing', Square: 'Rectangle', Circle: 'Ellipse', Line: 'Line', Polygon: 'Polygon', PolyLine: 'Polyline', Stamp: 'Stamp', Caret: 'Insertion mark', FileAttachment: 'Attached file' };

function commentsPanel() {
  const list = h('div');
  const empty = h('div.ix-side-empty');
  let foreign = new Map(); // page -> annotations
  let token = 0;
  let shown = false;

  const render = () => {
    clear(list);
    let count = 0;
    const pages = store.doc?.pages || [];
    for (let p = 0; p < pages.length; p++) {
      const own = pages[p].filter((o) => ANNOT_TYPES.has(o.type) || o.type === 'redact');
      const other = foreign.get(p) || [];
      if (!own.length && !other.length) continue;
      list.append(h('div.ix-comment-group', `Page ${p + 1}`));
      for (const o of own) {
        count++;
        const sel = store.selection && store.selection.page === p && store.selection.id === o.id;
        list.append(h(`button.ix-comment${sel ? '.ix-selected' : ''}`, { type: 'button', onclick: () => { if (store.tool !== 'select') app.run('tool.select'); revealObject(p, o.id); }, ondblclick: () => { if (ANNOT_TYPES.has(o.type) && findObject(p, o.id)) openComment(p, o.id); } },
          h('span.ix-comment-dot', { style: { background: o.type === 'redact' ? '#000' : o.color || '#888' } }),
          h('span.ix-comment-body', h('div', h('strong', labelOf(o))), o.author ? h('div.ix-comment-meta', o.author) : null, o.comment ? h('div.ix-comment-text', o.comment) : null)));
      }
      for (const a of other) {
        count++;
        const text = a.contentsObj?.str || '';
        const author = a.titleObj?.str || '';
        const row = h('div.ix-comment', { role: 'button', tabIndex: 0, onclick: () => { const r = a.rect; app.viewer.scrollToPage(p, r ? { x: r[0], y: r[3] } : null); } },
          h('span.ix-comment-dot', { style: { background: a.color ? `rgb(${a.color[0]},${a.color[1]},${a.color[2]})` : '#888' } }),
          h('span.ix-comment-body', h('div', h('strong', FOREIGN_NAMES[a.subtype] || a.subtype || 'Comment')), h('div.ix-comment-meta', [author, 'from the file'].filter(Boolean).join(' · ')), text ? h('div.ix-comment-text', text) : null));
        const num = parseInt(a.id, 10);
        if (actions.editable() && Number.isInteger(num)) {
          row.append(h('button.ix-tb', { type: 'button', title: 'Delete this comment', onclick: async (e) => {
            e.stopPropagation();
            const ok = await confirmDialog('Delete comment', 'Delete this comment from the document? Replies to it are deleted as well.', { ok: 'Delete', danger: true });
            if (ok) await actions.removeForeignAnnotation(p, num);
          } }, icon('trash', 14)));
        }
        list.append(row);
      }
    }
    empty.hidden = count > 0;
    empty.textContent = store.doc ? 'No comments yet. Use the highlight, note or drawing tools to add some.' : '';
  };
  const renderSoon = debounce(render, 80);

  const load = async () => {
    const my = ++token;
    foreign = new Map();
    render();
    if (!shown) return;
    const views = app.viewer?.views || [];
    for (const view of views) {
      let annots = [];
      try { annots = await view.page.getAnnotations({ intent: 'display' }); } catch { annots = []; }
      if (my !== token) return;
      const keep = annots.filter((a) => !FOREIGN_SKIP.has(a.subtype));
      if (keep.length) { foreign.set(view.index, keep); renderSoon(); }
    }
  };
  on('viewer', load);
  on('objects', renderSoon);
  on('selection', renderSoon);
  return { el: [h('div.ix-side-scroll', list, empty)], onShow: () => { shown = true; load(); }, onHide: () => { shown = false; } };
}

export function initSidebar(container) {
  const panels = { pages: pagesPanel(), bookmarks: bookmarksPanel(), comments: commentsPanel() };
  const tabDefs = [['pages', 'Pages', 'pages'], ['bookmarks', 'Bookmarks', 'bookmark'], ['comments', 'Comments', 'comment']];
  const tabs = h('div.ix-tabs', { role: 'tablist' });
  const bodies = {};
  const buttons = {};
  for (const [id, label, ic] of tabDefs) {
    buttons[id] = h('button.ix-tab', { type: 'button', role: 'tab', title: label, onclick: () => { store.settings.sidebar = id; saveSettings(); } }, icon(ic, 16), h('span', label));
    tabs.append(buttons[id]);
    bodies[id] = h('div', { role: 'tabpanel', style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: '0' } }, panels[id].el);
  }
  container.append(tabs, ...Object.values(bodies));
  let active = null;
  const sync = () => {
    container.hidden = !store.settings.sidebarOpen;
    const want = store.settings.sidebarOpen ? (panels[store.settings.sidebar] ? store.settings.sidebar : 'pages') : null;
    for (const id of Object.keys(panels)) {
      bodies[id].hidden = id !== want;
      buttons[id].classList.toggle('ix-active', id === want);
      buttons[id].setAttribute('aria-selected', String(id === want));
    }
    if (want !== active) {
      if (active) panels[active].onHide?.();
      active = want;
      if (want) panels[want].onShow?.();
    }
  };
  on('settings', sync);
  sync();
}
