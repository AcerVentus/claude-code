// Pointer tools: pan, draw, shapes, notes, text placement, whiteout,
// redaction marks, and text mark-up created from the current text selection.
import { store, on, setTool, setSelection, commitObjects, findObject, status } from './store.js';
import { app } from './app.js';
import { s, h, icon, debounce } from './dom.js';
import { NOTE_SIZE, MARKUP_TYPES, ANNOT_TYPES, newId } from '../model.js';
import { buildObject, editText, finishTextEditing, openComment, closeComment, layoutText } from './overlay.js';

const CAPTURE_TOOLS = new Set(['hand', 'ink', 'rect', 'ellipse', 'line', 'arrow', 'whiteout', 'redact', 'text', 'note', 'sigbox']);
const DRAG_SHAPES = new Set(['rect', 'ellipse', 'line', 'arrow', 'whiteout', 'redact', 'sigbox']);
export const STICKY_TOOLS = new Set(['hand', 'ink', 'highlight', 'underline', 'strikeout', 'whiteout', 'redact']);

/** Common fields of a new object of `type`, using the current default style. */
export function newObject(type, extra = {}) {
  const o = { type, id: newId(), ...structuredClone(store.settings.styles[type] || {}), ...extra };
  if (o.fill === null) delete o.fill;
  if (ANNOT_TYPES.has(type)) {
    const now = new Date().toISOString();
    o.created = now; o.modified = now;
    if (store.settings.author) o.author = store.settings.author;
  }
  return o;
}

export function addObject(page, o, label, { select = true } = {}) {
  commitObjects(label, (pages) => { pages[page].push(o); }, { pages: [page] });
  if (select) setSelection({ page, id: o.id });
}

/* ---------- text selection -> mark-up ---------- */

/** Client rectangles of the selected text, per page view, merged into one per line. */
function selectionRects() {
  const sel = window.getSelection();
  const out = new Map();
  if (!sel || sel.isCollapsed) return out;
  const add = (node, range) => {
    const span = node.parentElement;
    const layer = span?.closest('.textLayer');
    if (!layer || !span.closest('.ix-page') || span.classList.contains('endOfContent')) return;
    const view = app.viewer.views[Number(span.closest('.ix-page').dataset.page)];
    if (!view) return;
    const r = document.createRange();
    r.selectNodeContents(node);
    if (node === range.startContainer) r.setStart(node, range.startOffset);
    if (node === range.endContainer) r.setEnd(node, range.endOffset);
    if (r.collapsed) return;
    for (const rect of r.getClientRects()) {
      if (rect.width < 0.5 || rect.height < 0.5) continue;
      if (!out.has(view)) out.set(view, []);
      out.get(view).push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    }
  };
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i);
    const rootNode = range.commonAncestorContainer;
    if (rootNode.nodeType === Node.TEXT_NODE) { add(rootNode, range); continue; }
    const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (range.intersectsNode(n)) add(n, range);
  }
  for (const [view, rects] of out) out.set(view, mergeLines(rects));
  return out;
}

function mergeLines(rects) {
  const sorted = rects.slice().sort((a, b) => a.top - b.top || a.left - b.left);
  const lines = [];
  for (const r of sorted) {
    const hgt = r.bottom - r.top;
    let placed = false;
    for (const line of lines) {
      const overlap = Math.min(line.bottom, r.bottom) - Math.max(line.top, r.top);
      const lh = line.bottom - line.top;
      if (overlap < 0.6 * Math.min(hgt, lh)) continue;
      const gap = Math.max(r.left - line.right, line.left - r.right);
      if (gap > Math.max(hgt, lh)) continue; // a different column
      line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right);
      line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom);
      placed = true;
      break;
    }
    if (!placed) lines.push({ ...r });
  }
  return lines;
}

export const hasTextSelection = () => selectionRects().size > 0;

/** Turn the current text selection into highlight/underline/strikeout objects. */
export function markupFromSelection(type) {
  const map = selectionRects();
  if (!map.size) return 0;
  let last = null;
  const created = [];
  for (const [view, rects] of map) {
    const quads = rects.map((r) => {
      const tl = view.clientToPdf(r.left, r.top); const tr = view.clientToPdf(r.right, r.top);
      const bl = view.clientToPdf(r.left, r.bottom); const br = view.clientToPdf(r.right, r.bottom);
      return [...tl, ...tr, ...bl, ...br];
    });
    created.push([view.index, newObject(type, { quads })]);
  }
  commitObjects(`Add ${type}`, (pages) => { for (const [p, o] of created) { pages[p].push(o); last = { page: p, id: o.id }; } }, { pages: created.map(([p]) => p) });
  window.getSelection()?.removeAllRanges();
  hideSelTools();
  return last ? created.length : 0;
}

let selTools = null;
function hideSelTools() { if (selTools) { selTools.remove(); selTools = null; } }
function showSelTools() {
  hideSelTools();
  if (store.tool !== 'select' || !store.doc || store.doc.readOnly) return;
  const map = selectionRects();
  if (!map.size) return;
  let right = -Infinity; let bottom = -Infinity; let left = Infinity;
  for (const rects of map.values()) for (const r of rects) { if (r.bottom > bottom) { bottom = r.bottom; right = r.right; left = r.left; } }
  const btn = (type, name, title) => h('button.ix-tb', { title, onpointerdown: (e) => e.preventDefault(), onclick: () => markupFromSelection(type) }, icon(name, 17));
  selTools = h('div.ix-seltools', { role: 'toolbar', 'aria-label': 'Selected text' },
    btn('highlight', 'highlight', 'Highlight'), btn('underline', 'underline', 'Underline'), btn('strikeout', 'strikeout', 'Strikethrough'),
    h('button.ix-tb', { title: 'Copy', onpointerdown: (e) => e.preventDefault(), onclick: () => { document.execCommand('copy'); hideSelTools(); status('Text copied.'); } }, icon('copy', 17)));
  document.body.append(selTools);
  const x = Math.min(Math.max(8, (left + right) / 2 - selTools.offsetWidth / 2), window.innerWidth - selTools.offsetWidth - 8);
  const y = Math.min(bottom + 8, window.innerHeight - selTools.offsetHeight - 8);
  Object.assign(selTools.style, { left: `${x}px`, top: `${y}px` });
}

/* ---------- rectangle requests (visible digital signature) ---------- */

let rectRequest = null;
/** Ask the user to drag a rectangle on a page. Resolves to { page, rect: [x1, y1, x2, y2] } or null. */
export function requestRect(message) {
  cancelRectRequest();
  return new Promise((resolve) => {
    rectRequest = { resolve };
    setTool('sigbox');
    status(message, 'info', 0);
  });
}
function cancelRectRequest(result = null) {
  if (!rectRequest) return;
  const r = rectRequest;
  rectRequest = null;
  status('');
  r.resolve(result);
}

/* ---------- pointer tools ---------- */

let inkSession = null; // { page, id } so consecutive strokes become one drawing

function preview(view, obj) {
  const g = s('g', { class: 'ix-preview', transform: `matrix(${view.viewport1.transform.join(' ')})` });
  const { node, multiply } = buildObject(obj, { hitScale: view.scale });
  if (multiply) g.append(multiply);
  g.append(node);
  view.svg.querySelector('.ix-preview')?.remove();
  view.svg.append(g);
}
const clearPreview = (view) => view.svg.querySelector('.ix-preview')?.remove();

function track(e, { move, up, cancel }) {
  const target = e.currentTarget instanceof Element ? e.currentTarget : e.target;
  try { target.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  const onMove = (ev) => { if (ev.pointerId === e.pointerId) move(ev); };
  const end = (fn) => (ev) => {
    if (ev && ev.pointerId !== undefined && ev.pointerId !== e.pointerId) return;
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onUp);
    target.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    try { target.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    fn?.(ev);
  };
  const onUp = end(up);
  const onCancel = end(cancel);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); onCancel(); } };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
  target.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
}

function pagePoint(view, e) {
  // Keep points on the page even when the pointer leaves it mid-drag.
  const r = view.el.getBoundingClientRect();
  const cx = Math.min(Math.max(e.clientX, r.left), r.right); const cy = Math.min(Math.max(e.clientY, r.top), r.bottom);
  return view.clientToPdf(cx, cy);
}

function startPan(e) {
  const c = app.viewerEl;
  const start = { x: e.clientX, y: e.clientY, left: c.scrollLeft, top: c.scrollTop };
  c.classList.add('ix-panning');
  const stop = () => c.classList.remove('ix-panning');
  track(e, { move: (ev) => { c.scrollLeft = start.left - (ev.clientX - start.x); c.scrollTop = start.top - (ev.clientY - start.y); }, up: stop, cancel: stop });
}

function startInk(e, view) {
  const page = view.index;
  const pts = [...pagePoint(view, e)];
  const style = store.settings.styles.ink;
  const minDist = 0.9 / view.scale;
  const draft = newObject('ink', { paths: [pts] });
  preview(view, draft);
  track(e, {
    move: (ev) => {
      const events = ev.getCoalescedEvents?.() || [ev];
      for (const ce of events.length ? events : [ev]) {
        const [x, y] = pagePoint(view, ce);
        if (Math.hypot(x - pts[pts.length - 2], y - pts[pts.length - 1]) >= minDist) pts.push(x, y);
      }
      preview(view, draft);
    },
    up: () => {
      clearPreview(view);
      if (pts.length === 2) pts.push(pts[0] + 0.01, pts[1]); // a tap leaves a dot
      const prev = inkSession && inkSession.page === page ? findObject(page, inkSession.id) : null;
      if (prev && prev.color === style.color && prev.width === style.width && (prev.opacity ?? 1) === (style.opacity ?? 1)) {
        commitObjects('Draw', (pages) => { const o = pages[page].find((x) => x.id === prev.id); o.paths.push(pts); o.modified = new Date().toISOString(); }, { pages: [page] });
      } else {
        addObject(page, draft, 'Draw', { select: false });
        inkSession = { page, id: draft.id };
      }
    },
    cancel: () => clearPreview(view),
  });
}

function startShape(e, view, type) {
  const page = view.index;
  const [sx, sy] = pagePoint(view, e);
  const isLine = type === 'line' || type === 'arrow';
  const draft = type === 'sigbox'
    ? { type: 'rect', id: 'sigbox', color: '#2563eb', width: 1.5, opacity: 1, fill: '#dbe7ff', x1: sx, y1: sy, x2: sx, y2: sy }
    : newObject(type, { x1: sx, y1: sy, x2: sx, y2: sy });
  if (type === 'sigbox') draft.opacity = 0.6;
  const update = (ev) => {
    let [x, y] = pagePoint(view, ev);
    if (ev.shiftKey) {
      if (isLine) {
        const ang = Math.round(Math.atan2(y - sy, x - sx) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(x - sx, y - sy);
        x = sx + len * Math.cos(ang); y = sy + len * Math.sin(ang);
      } else if (type === 'rect' || type === 'ellipse') {
        const d = Math.max(Math.abs(x - sx), Math.abs(y - sy));
        x = sx + Math.sign(x - sx || 1) * d; y = sy + Math.sign(y - sy || 1) * d;
      }
    }
    draft.x2 = x; draft.y2 = y;
  };
  track(e, {
    move: (ev) => { update(ev); preview(view, draft); },
    up: (ev) => {
      update(ev);
      clearPreview(view);
      const w = Math.abs(draft.x2 - draft.x1); const hgt = Math.abs(draft.y2 - draft.y1);
      if (isLine ? Math.hypot(w, hgt) < 3 : (w < 3 || hgt < 3)) { if (type !== 'sigbox') status('Drag to draw.'); return; }
      if (!isLine) Object.assign(draft, { x1: Math.min(draft.x1, draft.x2), y1: Math.min(draft.y1, draft.y2), x2: Math.max(draft.x1, draft.x2), y2: Math.max(draft.y1, draft.y2) });
      if (type === 'sigbox') {
        if (w < 20 || hgt < 10) { status('That area is too small for a signature. Drag a larger rectangle.', 'error'); return; }
        const result = { page, rect: [draft.x1, draft.y1, draft.x2, draft.y2] };
        const req = rectRequest; rectRequest = null;
        status('');
        setTool('select');
        req?.resolve(result);
        return;
      }
      const sticky = STICKY_TOOLS.has(type);
      addObject(page, draft, `Add ${type === 'redact' ? 'redaction mark' : type}`, { select: !sticky });
      if (!sticky) setTool('select');
    },
    cancel: () => clearPreview(view),
  });
}

function placeNote(e, view) {
  const [vx, vy] = view.clientToView(e.clientX, e.clientY);
  const x = Math.min(Math.max(0, vx), view.width1 - NOTE_SIZE); const y = Math.min(Math.max(0, vy), view.height1 - NOTE_SIZE);
  const [px, py] = view.toPdf(x, y);
  const note = newObject('note', { x: px, y: py, w: NOTE_SIZE, h: NOTE_SIZE, rot: view.rotation });
  setTool('select');
  addObject(view.index, note, 'Add note');
  openComment(view.index, note.id);
}

function placeText(e, view) {
  const style = store.settings.styles.text;
  const [vx, vy] = view.clientToView(e.clientX, e.clientY);
  // Put the first line's middle at the click position.
  const y = Math.min(Math.max(0, vy - style.size * 0.7), Math.max(0, view.height1 - style.size * 1.4));
  const x = Math.min(Math.max(0, vx), Math.max(0, view.width1 - style.size));
  const [px, py] = view.toPdf(x, y);
  const draft = newObject('text', { x: px, y: py, rot: view.rotation, text: '' });
  const box = layoutText(draft);
  draft.w = box.w; draft.h = box.h;
  setTool('select');
  editText(view, draft, { isNew: true });
}

export function initTools() {
  const root = app.viewerEl;
  const sync = () => {
    root.dataset.tool = store.tool;
    if (CAPTURE_TOOLS.has(store.tool)) root.dataset.capture = ''; else delete root.dataset.capture;
  };
  sync();
  on('tool', () => {
    sync();
    inkSession = null;
    hideSelTools();
    if (store.tool !== 'sigbox') cancelRectRequest();
    if (store.tool !== 'select') { finishTextEditing(); closeComment(); setSelection(null); }
    if (MARKUP_TYPES.has(store.tool) && markupFromSelection(store.tool)) status('Marked the selected text. Select more text to continue.');
  });
  on('doc', () => { inkSession = null; hideSelTools(); cancelRectRequest(); });
  on('bytes', () => { inkSession = null; hideSelTools(); });
  on('selection', () => { if (store.selection) inkSession = null; });

  root.addEventListener('pointerdown', (e) => {
    if (!store.doc || !(e.target instanceof Element)) return;
    // Let the text layer extend selections past the end of a line.
    const layer = e.target.closest('.textLayer');
    if (layer && e.button === 0) layer.classList.add('selecting');
    if (!e.target.classList.contains('ix-capture')) return;
    const view = app.viewer.views[Number(e.target.closest('.ix-page')?.dataset.page)];
    if (!view) return;
    if (e.button === 1 || store.tool === 'hand') { if (e.button <= 1) { e.preventDefault(); startPan(e); } return; }
    if (e.button !== 0) return;
    e.preventDefault();
    finishTextEditing();
    root.focus({ preventScroll: true });
    const tool = store.tool;
    if (tool === 'ink') startInk(e, view);
    else if (DRAG_SHAPES.has(tool)) startShape(e, view, tool);
    else if (tool === 'note') placeNote(e, view);
    else if (tool === 'text') placeText(e, view);
  });
  // Pointer tools must not move keyboard focus or start a text selection
  // (cancelling pointerdown alone does not stop the mouse event's defaults).
  root.addEventListener('mousedown', (e) => {
    if (e.target instanceof Element && (e.target.classList.contains('ix-capture') || e.target.closest('.ix-overlay'))) e.preventDefault();
  });
  // Middle-button panning works with every tool.
  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 1 || !store.doc || (e.target instanceof Element && e.target.classList.contains('ix-capture'))) return;
    e.preventDefault();
    startPan(e);
  });
  root.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });

  const afterSelect = debounce(() => {
    if (!store.doc) return;
    if (MARKUP_TYPES.has(store.tool)) markupFromSelection(store.tool);
    else showSelTools();
  }, 10);
  document.addEventListener('pointerup', (e) => {
    for (const el of root.querySelectorAll('.textLayer.selecting')) el.classList.remove('selecting');
    if (selTools && e.target instanceof Node && selTools.contains(e.target)) return;
    afterSelect();
  });
  document.addEventListener('selectionchange', () => { if (window.getSelection()?.isCollapsed) hideSelTools(); });
  root.addEventListener('scroll', hideSelTools, { passive: true });
  document.addEventListener('keyup', (e) => { if (e.shiftKey && e.key.startsWith('Arrow') && store.tool === 'select') afterSelect(); });
}

