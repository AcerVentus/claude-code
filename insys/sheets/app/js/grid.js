// The sheet on screen: a canvas that draws the visible cells, with scrolling, selection and resizing.
import { MAX_ROWS, MAX_COLS, colName } from './core/refs.js';
import { FErr } from './core/values.js';
import { formatValue } from './core/numfmt.js';
import { condFormatAt, validationAt } from './core/rules.js';
import { filterExtent } from './core/ops.js';

export const HEADER_H = 22;
const PAD = 4;
export const CELL_FONT = 'Calibri, "Segoe UI", -apple-system, "Helvetica Neue", Arial, sans-serif';
const DEFAULT_PT = 11;
/** How light a colour like #rrggbb is, from 0 (black) to 1 (white). */
function luminance(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex || '');
  if (!m) return 1;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => { const v = parseInt(x, 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const REF_COLORS = ['#2f6fde', '#d9481c', '#7a3ff2', '#0c8f5a', '#c2267d', '#b07a00', '#1697a6'];
export const refColor = (i) => REF_COLORS[i % REF_COLORS.length];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class Grid {
  /** `host` is the element the grid fills; `app` gives { wb, on: { ...callbacks } }. */
  constructor(host, app) {
    this.host = host;
    this.app = app;
    this.canvas = host.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.vbar = host.querySelector('.vbar');
    this.hbar = host.querySelector('.hbar');
    this.sel = { ranges: [{ r1: 0, c1: 0, r2: 0, c2: 0 }], active: { r: 0, c: 0 }, anchor: { r: 0, c: 0 } };
    this.scroll = { r: 0, c: 0 };
    this.rows = []; this.cols = [];
    this.headerW = 44;
    this.clipRange = null;      // the copied range, shown with a dashed edge
    this.refBoxes = [];         // references of the formula being edited
    this.pointing = false;      // clicks pick references for the editor
    this.fillPreview = null;
    this.widths = new Map();
    this.colors = {};
    this.drag = null;
    this.frame = 0;
    this.readTheme();
    new ResizeObserver(() => this.resize()).observe(host);
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.onUp(e));
    this.canvas.addEventListener('dblclick', (e) => this.onDouble(e));
    this.canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); const p = this.point(e); const h = this.hit(p.x, p.y); this.app.on.contextMenu(e.clientX, e.clientY, h); });
    host.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.bindBar(this.vbar, true);
    this.bindBar(this.hbar, false);
    this.resize();
  }
  get wb() { return this.app.wb(); }
  get sheet() { return this.wb.sheet; }
  get zoom() { return this.sheet.zoom || 1; }

  readTheme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    const dark = document.documentElement.dataset.theme === 'dark';
    this.colors = {
      dark, sheet: dark ? '#1a1a19' : '#ffffff', ink: dark ? '#f0efec' : '#0b0b0b', grid: dark ? '#33332f' : '#e3e2dc', header: v('--surface'), headerInk: v('--muted'), headerLine: v('--line-strong'),
      accent: v('--accent'), accentSoft: v('--accent-soft'), link: dark ? '#7fb0ff' : '#1a5fd0', muted: v('--muted'),
    };
    this.widths.clear();
    this.invalidate();
  }

  // ---- geometry ---------------------------------------------------------------------------------
  colW(c) { return Math.round(this.sheet.colWidth(c) * this.zoom); }
  rowH(r) { return Math.round(this.sheet.rowHeight(r) * this.zoom); }
  get headH() { return Math.round(HEADER_H * Math.max(1, Math.min(this.zoom, 1.5))); }
  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    this.w = w - 14; this.h = h - 14; // room for the scroll bars
    this.canvas.style.width = `${this.w}px`; this.canvas.style.height = `${this.h}px`;
    this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
    this.dpr = dpr;
    this.invalidate();
  }
  /** Work out which rows and columns are on screen and where. */
  layout() {
    const s = this.sheet, fr = s.freeze;
    this.scroll.r = clamp(this.scroll.r, fr.rows, MAX_ROWS - 1);
    this.scroll.c = clamp(this.scroll.c, fr.cols, MAX_COLS - 1);
    const ctx = this.ctx;
    ctx.font = `${Math.round(11 * Math.max(1, Math.min(this.zoom, 1.5)))}px ${CELL_FONT}`;
    const rows = [], cols = [];
    const headH = this.headH;
    let y = headH;
    for (let r = 0; r < fr.rows; r++) { const h = this.rowH(r); if (h) rows.push({ r, y, h, frozen: true }); y += h; }
    this.fy = y;
    for (let r = this.scroll.r; r < MAX_ROWS && y < this.h; r++) { const h = this.rowH(r); if (h) rows.push({ r, y, h }); y += h; }
    const lastRow = rows.length ? rows[rows.length - 1].r : 0;
    this.headerW = Math.max(40, Math.ceil(ctx.measureText(String(lastRow + 1)).width) + 18);
    let x = this.headerW;
    for (let c = 0; c < fr.cols; c++) { const w = this.colW(c); if (w) cols.push({ c, x, w, frozen: true }); x += w; }
    this.fx = x;
    for (let c = this.scroll.c; c < MAX_COLS && x < this.w; c++) { const w = this.colW(c); if (w) cols.push({ c, x, w }); x += w; }
    this.rows = rows; this.cols = cols;
    this.rowAt = new Map(rows.map((o) => [o.r, o]));
    this.colAt = new Map(cols.map((o) => [o.c, o]));
    // how many whole rows and columns fit, for paging and for the scroll bars
    this.pageRows = Math.max(1, rows.filter((o) => !o.frozen && o.y + o.h <= this.h).length);
    this.pageCols = Math.max(1, cols.filter((o) => !o.frozen && o.x + o.w <= this.w).length);
    this.updateBars();
  }
  /**
   * Where things are is worked out when a frame is drawn. A place can be asked for before the
   * first frame (the app is ready a moment before it has drawn anything); then it is worked out now.
   */
  placed() { if (!this.colAt) this.layout(); }
  /** The left edge of a column, also when it is scrolled out of view (then it lies outside the canvas). */
  posX(c) {
    this.placed();
    const o = this.colAt.get(c);
    if (o) return o.x;
    if (c < this.sheet.freeze.cols) { let x = this.headerW; for (let i = 0; i < c; i++) x += this.colW(i); return x; }
    let x = this.fx;
    if (c < this.scroll.c) { for (let i = Math.max(c, this.scroll.c - 3000); i < this.scroll.c; i++) x -= this.colW(i); return x; }
    for (let i = this.scroll.c; i < Math.min(c, this.scroll.c + 3000); i++) x += this.colW(i);
    return x;
  }
  posY(r) {
    this.placed();
    const o = this.rowAt.get(r);
    if (o) return o.y;
    if (r < this.sheet.freeze.rows) { let y = this.headH; for (let i = 0; i < r; i++) y += this.rowH(i); return y; }
    let y = this.fy;
    if (r < this.scroll.r) { for (let i = Math.max(r, this.scroll.r - 5000); i < this.scroll.r; i++) y -= this.rowH(i); return y; }
    for (let i = this.scroll.r; i < Math.min(r, this.scroll.r + 5000); i++) y += this.rowH(i);
    return y;
  }
  /** The rectangle of a range on the canvas (parts of it may lie outside). */
  rangeRect(g) {
    const x1 = this.posX(g.c1), y1 = this.posY(g.r1);
    const x2 = g.c2 >= MAX_COLS - 1 ? this.w + 10 : this.posX(g.c2) + this.colW(g.c2), y2 = g.r2 >= MAX_ROWS - 1 ? this.h + 10 : this.posY(g.r2) + this.rowH(g.r2);
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
  /** The rectangle of one cell (its whole merged block), in pixels of the page. Used to place the editor and menus. */
  cellBox(r, c) {
    const m = this.sheet.mergeAt(r, c) || { r1: r, c1: c, r2: r, c2: c };
    const rc = this.rangeRect(m), b = this.canvas.getBoundingClientRect();
    return { left: b.left + rc.x, top: b.top + rc.y, width: rc.w, height: rc.h, x: rc.x, y: rc.y };
  }
  point(e) { const b = this.canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }
  /** What lies under a point of the canvas. */
  hit(x, y) {
    const inHeadX = x < this.headerW, inHeadY = y < this.headH;
    let col = null, row = null;
    for (const o of this.cols) if (x >= o.x && x < o.x + o.w) { col = o; break; }
    for (const o of this.rows) if (y >= o.y && y < o.y + o.h) { row = o; break; }
    if (!col && this.cols.length && x >= this.headerW) col = this.cols[this.cols.length - 1];
    if (!row && this.rows.length && y >= this.headH) row = this.rows[this.rows.length - 1];
    if (inHeadX && inHeadY) return { area: 'corner' };
    if (inHeadY) {
      // the edge between two column letters resizes the column on its left
      for (const o of this.cols) { const edge = o.x + o.w; if (Math.abs(x - edge) <= 4) return { area: 'colEdge', c: o.c }; }
      if (this.cols.length && Math.abs(x - this.cols[0].x) <= 3 && this.cols[0].c > 0 && this.sheet.hiddenCols.has(this.cols[0].c - 1)) return { area: 'colEdge', c: this.cols[0].c - 1 };
      return { area: 'colHeader', c: col ? col.c : 0 };
    }
    if (inHeadX) {
      for (const o of this.rows) { const edge = o.y + o.h; if (Math.abs(y - edge) <= 3) return { area: 'rowEdge', r: o.r }; }
      return { area: 'rowHeader', r: row ? row.r : 0 };
    }
    const r = row ? row.r : 0, c = col ? col.c : 0;
    const out = { area: 'cell', r, c };
    // the small square at the corner of the selection
    const g = this.primary();
    if (g && !this.pointing) { const rc = this.rangeRect(g); if (Math.abs(x - (rc.x + rc.w)) <= 5 && Math.abs(y - (rc.y + rc.h)) <= 5) out.fillHandle = true; }
    const btn = this.buttonAt(r, c);
    if (btn && col && row && x >= col.x + col.w - 18 && y >= row.y + row.h - 20) out.button = btn;
    return out;
  }
  /** A filter arrow or a list arrow that sits in this cell, if any. */
  buttonAt(r, c) {
    const s = this.sheet, f = s.filter;
    if (f && r === f.range.r1 && c >= f.range.c1 && c <= f.range.c2) return { kind: 'filter', offset: c - f.range.c1, on: !!(f.cols && f.cols[c - f.range.c1]) };
    const a = this.sel.active;
    if (a.r === r && a.c === c && s.validations.length) { const v = validationAt(s, r, c); if (v && v.type === 'list' && v.dropdown !== false) return { kind: 'list', rule: v }; }
    return null;
  }
  primary() { return this.sel.ranges[this.sel.ranges.length - 1]; }

  // ---- scrolling --------------------------------------------------------------------------------
  scrollTo(r, c) {
    const fr = this.sheet.freeze;
    const nr = clamp(Math.round(r), fr.rows, MAX_ROWS - 1), nc = clamp(Math.round(c), fr.cols, MAX_COLS - 1);
    if (nr === this.scroll.r && nc === this.scroll.c) return;
    this.scroll.r = nr; this.scroll.c = nc;
    this.app.on.scrolled();
    this.invalidate();
  }
  /** Scroll as little as needed to bring a cell into view. */
  reveal(r, c) {
    this.layout();
    const fr = this.sheet.freeze;
    let sr = this.scroll.r, sc = this.scroll.c;
    if (r >= fr.rows) {
      if (r < sr) sr = r;
      else { const o = this.rowAt.get(r); if (!o || o.y + o.h > this.h) { let room = this.h - this.fy - this.rowH(r), top = r; while (top > fr.rows && room - this.rowH(top - 1) >= 0) { top--; room -= this.rowH(top); } sr = Math.max(sr, top); if (!o && r < sr) sr = r; } }
    }
    if (c >= fr.cols) {
      if (c < sc) sc = c;
      else { const o = this.colAt.get(c); if (!o || o.x + o.w > this.w) { let room = this.w - this.fx - this.colW(c), left = c; while (left > fr.cols && room - this.colW(left - 1) >= 0) { left--; room -= this.colW(left); } sc = Math.max(sc, left); } }
    }
    this.scrollTo(sr, sc);
  }
  onWheel(e) {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); this.app.on.zoomBy(e.deltaY < 0 ? 0.1 : -0.1); return; }
    e.preventDefault();
    let dy = e.deltaY, dx = e.deltaX;
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    const unit = e.deltaMode === 1 ? 1 : 1 / 34;
    this.wheelY = (this.wheelY || 0) + dy * unit; this.wheelX = (this.wheelX || 0) + dx * (e.deltaMode === 1 ? 1 : 1 / 60);
    const stepY = Math.trunc(this.wheelY), stepX = Math.trunc(this.wheelX);
    if (stepY) this.wheelY -= stepY;
    if (stepX) this.wheelX -= stepX;
    if (stepY || stepX) this.scrollBy(stepY, stepX);
  }
  /** Scroll by whole rows and columns, stepping over hidden ones. */
  scrollBy(dr, dc) {
    let r = this.scroll.r, c = this.scroll.c;
    const s = this.sheet;
    for (let i = 0; i < Math.abs(dr); i++) { let n = r + Math.sign(dr); while (n > s.freeze.rows && n < MAX_ROWS - 1 && s.hiddenRows.has(n)) n += Math.sign(dr); r = clamp(n, s.freeze.rows, MAX_ROWS - 1); }
    for (let i = 0; i < Math.abs(dc); i++) { let n = c + Math.sign(dc); while (n > s.freeze.cols && n < MAX_COLS - 1 && s.hiddenCols.has(n)) n += Math.sign(dc); c = clamp(n, s.freeze.cols, MAX_COLS - 1); }
    this.scrollTo(r, c);
  }
  extent() {
    const b = this.wb.bounds(this.sheet);
    return { rows: Math.min(MAX_ROWS, Math.max(b.rows + 40, this.scroll.r + this.pageRows + 20, 100)), cols: Math.min(MAX_COLS, Math.max(b.cols + 12, this.scroll.c + this.pageCols + 6, 26)) };
  }
  updateBars() {
    const ext = this.extent(), fr = this.sheet.freeze;
    const set = (bar, pos, page, total) => {
      const thumb = bar.firstElementChild, len = bar.dataset.v ? bar.clientHeight : bar.clientWidth;
      const size = Math.max(24, Math.round((len * page) / Math.max(page, total)));
      const at = Math.round(((len - size) * pos) / Math.max(1, total - page));
      if (bar.dataset.v) { thumb.style.height = `${size}px`; thumb.style.top = `${clamp(at, 0, len - size)}px`; } else { thumb.style.width = `${size}px`; thumb.style.left = `${clamp(at, 0, len - size)}px`; }
    };
    set(this.vbar, this.scroll.r - fr.rows, this.pageRows, ext.rows - fr.rows);
    set(this.hbar, this.scroll.c - fr.cols, this.pageCols, ext.cols - fr.cols);
  }
  bindBar(bar, vertical) {
    const thumb = bar.firstElementChild;
    bar.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const fr = this.sheet.freeze;
      const len = vertical ? bar.clientHeight : bar.clientWidth, size = vertical ? thumb.offsetHeight : thumb.offsetWidth;
      const ext = this.extent();
      const total = vertical ? ext.rows - fr.rows : ext.cols - fr.cols, page = vertical ? this.pageRows : this.pageCols;
      const b = bar.getBoundingClientRect(), tb = thumb.getBoundingClientRect();
      const posOf = (ev) => (vertical ? ev.clientY - b.top : ev.clientX - b.left);
      if (e.target !== thumb) { // a click beside the thumb pages
        const before = posOf(e) < (vertical ? tb.top - b.top : tb.left - b.left);
        if (vertical) this.scrollBy(before ? -this.pageRows : this.pageRows, 0); else this.scrollBy(0, before ? -this.pageCols : this.pageCols);
        return;
      }
      const grab = posOf(e) - (vertical ? tb.top - b.top : tb.left - b.left);
      bar.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const frac = clamp((posOf(ev) - grab) / Math.max(1, len - size), 0, 1);
        const idx = Math.round(frac * Math.max(0, total - page));
        if (vertical) this.scrollTo(fr.rows + idx, this.scroll.c); else this.scrollTo(this.scroll.r, fr.cols + idx);
      };
      const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); };
      bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
    });
  }

  // ---- selection --------------------------------------------------------------------------------
  /** The range a cell stands for: its merged block, or just itself. */
  block(r, c) { const m = this.sheet.mergeAt(r, c); return m ? { r1: m.r1, c1: m.c1, r2: m.r2, c2: m.c2 } : { r1: r, c1: c, r2: r, c2: c }; }
  /** Grow a range until it holds every merged block it touches. */
  grow(g) {
    const out = { ...g };
    for (let again = true; again;) {
      again = false;
      for (const m of this.sheet.merges) if (m.r1 <= out.r2 && out.r1 <= m.r2 && m.c1 <= out.c2 && out.c1 <= m.c2 && (m.r1 < out.r1 || m.r2 > out.r2 || m.c1 < out.c1 || m.c2 > out.c2)) { out.r1 = Math.min(out.r1, m.r1); out.r2 = Math.max(out.r2, m.r2); out.c1 = Math.min(out.c1, m.c1); out.c2 = Math.max(out.c2, m.c2); again = true; }
    }
    return out;
  }
  select(r, c, { extend = false, add = false, reveal = true } = {}) {
    r = clamp(r, 0, MAX_ROWS - 1); c = clamp(c, 0, MAX_COLS - 1);
    if (extend) {
      const a = this.sel.anchor;
      this.sel.ranges[this.sel.ranges.length - 1] = this.grow({ r1: Math.min(a.r, r), c1: Math.min(a.c, c), r2: Math.max(a.r, r), c2: Math.max(a.c, c) });
      this.sel.focus = { r, c };
    } else {
      const m = this.block(r, c);
      const range = { ...m };
      if (add) this.sel.ranges.push(range); else this.sel.ranges = [range];
      this.sel.active = { r: m.r1, c: m.c1 }; this.sel.anchor = { r: m.r1, c: m.c1 }; this.sel.focus = { r, c };
    }
    if (reveal) this.reveal(r, c);
    this.selectionChanged();
  }
  selectRange(g, active = null) {
    const range = this.grow({ r1: clamp(g.r1, 0, MAX_ROWS - 1), c1: clamp(g.c1, 0, MAX_COLS - 1), r2: clamp(g.r2, 0, MAX_ROWS - 1), c2: clamp(g.c2, 0, MAX_COLS - 1) });
    this.sel.ranges = [range];
    const a = active || { r: range.r1, c: range.c1 };
    const m = this.block(a.r, a.c);
    this.sel.active = { r: m.r1, c: m.c1 }; this.sel.anchor = { ...this.sel.active }; this.sel.focus = { r: range.r2, c: range.c2 };
    this.selectionChanged();
  }
  selectionChanged() { this.sheet.view.sel = { r: this.sel.active.r, c: this.sel.active.c }; this.app.on.selection(); this.invalidate(); }
  /** Keep the selection inside the sheet and whole after the sheet changed under it. */
  normalize() {
    const s = this.sel;
    s.ranges = s.ranges.map((g) => this.grow({ r1: clamp(g.r1, 0, MAX_ROWS - 1), c1: clamp(g.c1, 0, MAX_COLS - 1), r2: clamp(g.r2, 0, MAX_ROWS - 1), c2: clamp(g.c2, 0, MAX_COLS - 1) }));
    const m = this.block(clamp(s.active.r, 0, MAX_ROWS - 1), clamp(s.active.c, 0, MAX_COLS - 1));
    s.active = { r: m.r1, c: m.c1 };
  }
  /** Move the active cell with the arrow keys. `jump` goes to the edge of the data, as Ctrl+arrow does. */
  move(dr, dc, { extend = false, jump = false, page = false } = {}) {
    const s = this.sheet;
    const from = extend ? (this.sel.focus || this.sel.active) : this.sel.active;
    let r = from.r, c = from.c;
    const m = this.sheet.mergeAt(r, c);
    if (m && !extend) { if (dr > 0) r = m.r2; if (dc > 0) c = m.c2; }
    const stepR = (n) => { let x = n; do { x += Math.sign(dr); } while (x > 0 && x < MAX_ROWS - 1 && s.hiddenRows.has(x)); return clamp(x, 0, MAX_ROWS - 1); };
    const stepC = (n) => { let x = n; do { x += Math.sign(dc); } while (x > 0 && x < MAX_COLS - 1 && s.hiddenCols.has(x)); return clamp(x, 0, MAX_COLS - 1); };
    if (jump) {
      const has = (rr, cc) => this.wb.valueAt(s, rr, cc) !== null;
      const b = this.wb.bounds(s);
      if (dr) {
        const limit = dr > 0 ? Math.max(b.rows - 1, 0) : 0;
        let n = r;
        if (has(r, c) && n !== limit && has(r + Math.sign(dr), c)) { while (n !== limit && has(n + Math.sign(dr), c)) n += Math.sign(dr); }
        else { n += Math.sign(dr); while (n > 0 && n < limit && !has(n, c)) n += Math.sign(dr); if (dr > 0 && (n > limit || !has(n, c))) n = r >= limit ? MAX_ROWS - 1 : has(limit, c) ? limit : MAX_ROWS - 1; }
        r = clamp(n, 0, MAX_ROWS - 1);
      }
      if (dc) {
        const limit = dc > 0 ? Math.max(b.cols - 1, 0) : 0;
        let n = c;
        if (has(r, c) && n !== limit && has(r, c + Math.sign(dc))) { while (n !== limit && has(r, n + Math.sign(dc))) n += Math.sign(dc); }
        else { n += Math.sign(dc); while (n > 0 && n < limit && !has(r, n)) n += Math.sign(dc); if (dc > 0 && (n > limit || !has(r, n))) n = c >= limit ? MAX_COLS - 1 : has(r, limit) ? limit : MAX_COLS - 1; }
        c = clamp(n, 0, MAX_COLS - 1);
      }
    } else if (page) {
      r = clamp(r + dr * this.pageRows, 0, MAX_ROWS - 1); c = clamp(c + dc * this.pageCols, 0, MAX_COLS - 1);
      this.scrollBy(dr * this.pageRows, dc * this.pageCols);
    } else {
      if (dr) r = stepR(r);
      if (dc) c = stepC(c);
      // step over the rest of a merged block
      const t = this.sheet.mergeAt(r, c);
      if (t && !extend) { r = t.r1; c = t.c1; }
    }
    this.select(r, c, { extend });
  }
  /** Enter and Tab walk through the selected range when more than one cell is selected. */
  advance(dr, dc) {
    const g = this.primary(), a = this.sel.active;
    const many = this.sel.ranges.length === 1 && (g.r1 !== g.r2 || g.c1 !== g.c2) && !(this.sheet.mergeAt(a.r, a.c) && this.sameRange(this.sheet.mergeAt(a.r, a.c), g));
    if (!many) { this.move(dr, dc); return; }
    let r = a.r, c = a.c;
    for (let guard = 0; guard < 10000; guard++) {
      if (dr) { r += dr; if (r > g.r2) { r = g.r1; c = c + 1 > g.c2 ? g.c1 : c + 1; } else if (r < g.r1) { r = g.r2; c = c - 1 < g.c1 ? g.c2 : c - 1; } }
      else { c += dc; if (c > g.c2) { c = g.c1; r = r + 1 > g.r2 ? g.r1 : r + 1; } else if (c < g.c1) { c = g.c2; r = r - 1 < g.r1 ? g.r2 : r - 1; } }
      const m = this.sheet.mergeAt(r, c);
      if ((!m || (m.r1 === r && m.c1 === c)) && !this.sheet.hiddenRows.has(r) && !this.sheet.hiddenCols.has(c)) break;
    }
    this.sel.active = { r, c };
    this.reveal(r, c);
    this.selectionChanged();
  }
  sameRange(a, b) { return a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2; }

  // ---- mouse ------------------------------------------------------------------------------------
  cursorFor(h) {
    if (h.area === 'colEdge') return 'col-resize';
    if (h.area === 'rowEdge') return 'row-resize';
    if (h.area === 'cell' && h.fillHandle) return 'crosshair';
    if (h.area === 'cell' && h.button) return 'pointer';
    if (h.area === 'cell') return 'cell';
    return 'default';
  }
  onDown(e) {
    if (e.button === 2) { // a right click inside the selection keeps it
      const p = this.point(e), h = this.hit(p.x, p.y);
      if (h.area === 'cell' && !this.sel.ranges.some((g) => h.r >= g.r1 && h.r <= g.r2 && h.c >= g.c1 && h.c <= g.c2)) { if (!this.app.on.beforeSelect()) return; this.select(h.r, h.c, { reveal: false }); }
      else if (h.area === 'colHeader' && !this.sel.ranges.some((g) => g.r1 === 0 && g.r2 === MAX_ROWS - 1 && h.c >= g.c1 && h.c <= g.c2)) { if (!this.app.on.beforeSelect()) return; this.selectRange({ r1: 0, c1: h.c, r2: MAX_ROWS - 1, c2: h.c }, { r: this.scroll.r, c: h.c }); }
      else if (h.area === 'rowHeader' && !this.sel.ranges.some((g) => g.c1 === 0 && g.c2 === MAX_COLS - 1 && h.r >= g.r1 && h.r <= g.r2)) { if (!this.app.on.beforeSelect()) return; this.selectRange({ r1: h.r, c1: 0, r2: h.r, c2: MAX_COLS - 1 }, { r: h.r, c: this.scroll.c }); }
      return;
    }
    if (e.button !== 0) return;
    const p = this.point(e), h = this.hit(p.x, p.y);
    const s = this.sheet;
    this.canvas.setPointerCapture(e.pointerId);
    if (this.pointing && (h.area === 'cell' || h.area === 'colHeader' || h.area === 'rowHeader')) {
      e.preventDefault();
      const start = h.area === 'cell' ? { r: h.r, c: h.c } : h.area === 'colHeader' ? { r: 0, c: h.c } : { r: h.r, c: 0 };
      this.drag = { kind: 'point', area: h.area, start };
      this.pointTo(h, h);
      return;
    }
    if (h.area === 'colEdge') { e.preventDefault(); this.drag = { kind: 'colSize', c: h.c, x0: p.x, w0: s.colWidths.get(h.c) ?? s.defColW, hidden: s.hiddenCols.has(h.c) }; return; }
    if (h.area === 'rowEdge') { e.preventDefault(); this.drag = { kind: 'rowSize', r: h.r, y0: p.y, h0: s.rowHeights.get(h.r) ?? s.defRowH }; return; }
    if (!this.app.on.beforeSelect()) return; // an edit in progress could not be finished
    this.app.on.focusGrid();
    if (h.area === 'corner') { this.selectRange({ r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }, { r: this.scroll.r, c: this.scroll.c }); return; }
    if (h.area === 'colHeader') {
      if (e.shiftKey) { const a = this.sel.anchor; this.sel.ranges = [{ r1: 0, c1: Math.min(a.c, h.c), r2: MAX_ROWS - 1, c2: Math.max(a.c, h.c) }]; this.selectionChanged(); }
      else { const g = { r1: 0, c1: h.c, r2: MAX_ROWS - 1, c2: h.c }; if (e.ctrlKey || e.metaKey) { this.sel.ranges.push(g); this.sel.active = { r: this.scroll.r, c: h.c }; this.sel.anchor = { r: 0, c: h.c }; this.selectionChanged(); } else { this.selectRange(g, { r: this.scroll.r, c: h.c }); this.sel.anchor = { r: 0, c: h.c }; } }
      this.drag = { kind: 'cols', c0: this.sel.anchor.c };
      return;
    }
    if (h.area === 'rowHeader') {
      if (e.shiftKey) { const a = this.sel.anchor; this.sel.ranges = [{ r1: Math.min(a.r, h.r), c1: 0, r2: Math.max(a.r, h.r), c2: MAX_COLS - 1 }]; this.selectionChanged(); }
      else { const g = { r1: h.r, c1: 0, r2: h.r, c2: MAX_COLS - 1 }; if (e.ctrlKey || e.metaKey) { this.sel.ranges.push(g); this.sel.active = { r: h.r, c: this.scroll.c }; this.sel.anchor = { r: h.r, c: 0 }; this.selectionChanged(); } else { this.selectRange(g, { r: h.r, c: this.scroll.c }); this.sel.anchor = { r: h.r, c: 0 }; } }
      this.drag = { kind: 'rows', r0: this.sel.anchor.r };
      return;
    }
    if (h.button) { this.select(h.r, h.c, { reveal: false }); this.app.on.cellButton(h.button, h.r, h.c); return; }
    if (h.fillHandle) { e.preventDefault(); this.drag = { kind: 'fill', src: { ...this.primary() } }; return; }
    const link = s.links.get(h.r * MAX_COLS + h.c);
    if (link && (e.ctrlKey || e.metaKey)) { this.select(h.r, h.c, { reveal: false }); this.app.on.openLink(link); return; }
    this.select(h.r, h.c, { extend: e.shiftKey, add: (e.ctrlKey || e.metaKey) && !e.shiftKey, reveal: false });
    this.drag = { kind: 'select' };
  }
  pointTo(a, b) {
    const d = this.drag;
    let g;
    if (d.area === 'colHeader') g = { r1: 0, c1: Math.min(d.start.c, b.c ?? d.start.c), r2: MAX_ROWS - 1, c2: Math.max(d.start.c, b.c ?? d.start.c) };
    else if (d.area === 'rowHeader') g = { r1: Math.min(d.start.r, b.r ?? d.start.r), c1: 0, r2: Math.max(d.start.r, b.r ?? d.start.r), c2: MAX_COLS - 1 };
    else g = this.grow({ r1: Math.min(d.start.r, b.r ?? d.start.r), c1: Math.min(d.start.c, b.c ?? d.start.c), r2: Math.max(d.start.r, b.r ?? d.start.r), c2: Math.max(d.start.c, b.c ?? d.start.c) });
    this.app.on.pointRef(g);
  }
  onMove(e) {
    const p = this.point(e);
    const d = this.drag;
    if (!d) { const h = this.hit(p.x, p.y); this.canvas.style.cursor = this.cursorFor(h); this.app.on.hover(h, e); return; }
    const s = this.sheet;
    if (d.kind === 'colSize') { d.w = clamp(Math.round(d.w0 + (p.x - d.x0) / this.zoom), 0, 1200); if (d.hidden && d.w < 4) return; this.sizeGuide = { x: this.posX(d.c) + Math.round(d.w * this.zoom), label: `Width: ${d.w}` }; this.invalidate(); return; }
    if (d.kind === 'rowSize') { d.h = clamp(Math.round(d.h0 + (p.y - d.y0) / this.zoom), 0, 800); this.sizeGuide = { y: this.posY(d.r) + Math.round(d.h * this.zoom), label: `Height: ${d.h}` }; this.invalidate(); return; }
    const h = this.hit(clamp(p.x, this.headerW + 1, this.w - 1), clamp(p.y, this.headH + 1, this.h - 1));
    this.autoScroll(p);
    if (d.kind === 'point') { this.pointTo(d.start, h); return; }
    if (d.kind === 'select') { if (h.r !== undefined && (!this.sel.focus || h.r !== this.sel.focus.r || h.c !== this.sel.focus.c)) this.select(h.r, h.c, { extend: true, reveal: false }); return; }
    if (d.kind === 'cols') { const c = h.c ?? d.c0; this.sel.ranges[this.sel.ranges.length - 1] = { r1: 0, c1: Math.min(d.c0, c), r2: MAX_ROWS - 1, c2: Math.max(d.c0, c) }; this.selectionChanged(); return; }
    if (d.kind === 'rows') { const r = h.r ?? d.r0; this.sel.ranges[this.sel.ranges.length - 1] = { r1: Math.min(d.r0, r), c1: 0, r2: Math.max(d.r0, r), c2: MAX_COLS - 1 }; this.selectionChanged(); return; }
    if (d.kind === 'fill') {
      const g = d.src;
      if (h.r === undefined) return;
      // fill goes one way: whichever of down, up, right or left the pointer has moved furthest
      const down = h.r - g.r2, up = g.r1 - h.r, right = h.c - g.c2, left = g.c1 - h.c;
      const best = Math.max(down, up, right, left);
      let dest = null;
      if (best > 0) {
        if (best === down) dest = { ...g, r2: h.r }; else if (best === up) dest = { ...g, r1: h.r }; else if (best === right) dest = { ...g, c2: h.c }; else dest = { ...g, c1: h.c };
      }
      d.dest = dest;
      this.fillPreview = dest;
      this.invalidate();
    }
  }
  autoScroll(p) {
    clearTimeout(this.autoTimer);
    const dr = p.y > this.h - 8 ? 1 : p.y < this.fy + 2 && this.scroll.r > this.sheet.freeze.rows ? -1 : 0;
    const dc = p.x > this.w - 8 ? 1 : p.x < this.fx + 2 && this.scroll.c > this.sheet.freeze.cols ? -1 : 0;
    if (!dr && !dc) return;
    this.scrollBy(dr, dc);
    this.autoTimer = setTimeout(() => { if (this.drag) { this.layout(); this.onMove({ clientX: p.x + this.canvas.getBoundingClientRect().left, clientY: p.y + this.canvas.getBoundingClientRect().top }); } }, 60);
  }
  onUp(e) {
    clearTimeout(this.autoTimer);
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (d.kind === 'colSize') { this.sizeGuide = null; if (d.w !== undefined && d.w !== d.w0) this.app.on.resizeCol(d.c, d.w); this.invalidate(); }
    else if (d.kind === 'rowSize') { this.sizeGuide = null; if (d.h !== undefined && d.h !== d.h0) this.app.on.resizeRow(d.r, d.h); this.invalidate(); }
    else if (d.kind === 'fill') { this.fillPreview = null; if (d.dest) this.app.on.fill(d.src, d.dest); this.invalidate(); }
    else if (d.kind === 'point') this.app.on.pointDone();
  }
  onDouble(e) {
    const p = this.point(e), h = this.hit(p.x, p.y);
    if (h.area === 'colEdge') this.app.on.autoFitCol(h.c);
    else if (h.area === 'rowEdge') this.app.on.autoFitRow(h.r);
    else if (h.area === 'cell' && !h.button && !this.pointing) this.app.on.edit(h.r, h.c);
  }

  // ---- drawing ----------------------------------------------------------------------------------
  invalidate() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); }); }
  fontFor(st) {
    const px = Math.round(((st.size || DEFAULT_PT) * 96) / 72 * this.zoom * 100) / 100;
    return `${st.italic ? 'italic ' : ''}${st.bold ? '700 ' : ''}${px}px ${st.font ? `"${st.font}", ` : ''}${CELL_FONT}`;
  }
  measure(font, text) {
    const key = `${font}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) { if (this.ctx.font !== font) this.ctx.font = font; w = this.ctx.measureText(text).width; if (this.widths.size > 20000) this.widths.clear(); this.widths.set(key, w); }
    return w;
  }
  /** What a cell shows: { text, color, align, kind } or null for nothing. */
  display(r, c, st, widthPx) {
    const v = this.wb.valueAt(this.sheet, r, c);
    if (v === null) return null;
    const chars = Math.max(1, Math.floor((widthPx / this.zoom - 2 * PAD) / 7.2));
    const f = formatValue(v, st.fmt, Math.min(11, Math.max(chars, 3)));
    const kind = typeof v === 'number' ? 'num' : typeof v === 'string' ? 'text' : v instanceof FErr ? 'err' : 'bool';
    return { text: f.text, color: f.color, kind, align: st.align || (kind === 'num' ? 'right' : kind === 'text' ? 'left' : 'center') };
  }
  wrapLines(font, text, width) {
    const out = [];
    for (const para of text.split('\n')) {
      if (this.measure(font, para) <= width) { out.push(para); continue; }
      let line = '';
      for (const word of para.split(/(\s+)/)) {
        if (!word) continue;
        if (this.measure(font, line + word) <= width || !line) {
          if (!line && this.measure(font, word) > width) { // a single word longer than the cell is cut
            let piece = '';
            for (const ch of word) { if (this.measure(font, piece + ch) > width && piece) { out.push(piece); piece = ''; } piece += ch; }
            line = piece;
          } else line += word;
        } else { out.push(line.trimEnd()); line = word.trimStart(); }
      }
      out.push(line.trimEnd());
    }
    return out;
  }
  draw() {
    const ctx = this.ctx, s = this.sheet, wb = this.wb, C = this.colors;
    if (!this.w) return;
    this.layout();
    const { rows, cols } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = C.sheet;
    ctx.fillRect(0, 0, this.w, this.h);
    const headH = this.headH, headW = this.headerW;
    const right = cols.length ? cols[cols.length - 1].x + cols[cols.length - 1].w : headW, bottom = rows.length ? rows[rows.length - 1].y + rows[rows.length - 1].h : headH;
    const hasCf = s.condFormats.length > 0;
    const merges = s.merges.length ? s.merges : null;
    const covered = (r, c) => { if (!merges) return null; for (const m of merges) if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) return m; return null; };

    // grid lines
    if (s.showGrid) {
      ctx.fillStyle = C.grid;
      for (const o of cols) ctx.fillRect(o.x + o.w - 1, headH, 1, bottom - headH);
      for (const o of rows) ctx.fillRect(headW, o.y + o.h - 1, right - headW, 1);
    }
    // each cell's background, and what conditional formatting adds
    const cells = [];
    const seenMerge = new Set();
    for (const ro of rows) {
      const line = s.rows[ro.r];
      const rowStyled = s.rowStyles.has(ro.r);
      for (const co of cols) {
        let r = ro.r, c = co.c, x = co.x, y = ro.y, w = co.w, h = ro.h;
        const m = covered(r, c);
        if (m) {
          if (seenMerge.has(m)) continue;
          seenMerge.add(m);
          const rc = this.rangeRect(m);
          r = m.r1; c = m.c1; x = rc.x; y = rc.y; w = rc.w; h = rc.h;
        }
        const cell = m ? s.cell(r, c) : line && line[c];
        const spilled = !cell && s.spill.size ? s.spill.has(r * MAX_COLS + c) : false;
        if (!cell && !spilled && !m && !rowStyled && !s.colStyles.has(c) && !hasCf) continue;
        const st = s.styleAt(r, c);
        const cf = hasCf ? condFormatAt(wb, s, r, c) : null;
        const fill = (cf && cf.fill) || st.fill;
        if (fill || m) { ctx.fillStyle = fill || C.sheet; ctx.fillRect(x - 1, y - 1, w + 1, h + 1); if (!fill && s.showGrid) { ctx.fillStyle = C.grid; ctx.fillRect(x + w - 1, y, 1, h); ctx.fillRect(x, y + h - 1, w, 1); } }
        if (cf && cf.bar) { ctx.fillStyle = cf.bar.color; ctx.globalAlpha = 0.55; ctx.fillRect(x + 2, y + 2, Math.max(0, (w - 5) * cf.bar.frac), h - 5); ctx.globalAlpha = 1; }
        cells.push({ r, c, x, y, w, h, st, cf, m, fill });
      }
    }
    // borders
    for (const o of cells) {
      const b = o.st.border;
      if (!b) continue;
      if (b.t) this.line(o.x - 1, o.y - 1, o.x + o.w, o.y - 1, b.t);
      if (b.b) this.line(o.x - 1, o.y + o.h - 1, o.x + o.w, o.y + o.h - 1, b.b);
      if (b.l) this.line(o.x - 1, o.y - 1, o.x - 1, o.y + o.h, b.l);
      if (b.r) this.line(o.x + o.w - 1, o.y - 1, o.x + o.w - 1, o.y + o.h, b.r);
    }
    // text
    ctx.save();
    ctx.beginPath(); ctx.rect(headW, headH, this.w - headW, this.h - headH); ctx.clip();
    const empty = (r, c) => wb.valueAt(s, r, c) === null && !covered(r, c);
    for (const o of cells) this.drawText(o, empty);
    // long text from a cell that is scrolled out on the left still shows
    if (cols.length) {
      const firstScrolled = cols.find((o) => !o.frozen);
      if (firstScrolled && firstScrolled.c > 0) {
        for (const ro of rows) {
          if (!empty(ro.r, firstScrolled.c)) continue;
          for (let c = firstScrolled.c - 1; c >= Math.max(s.freeze.cols, firstScrolled.c - 30); c--) {
            if (wb.valueAt(s, ro.r, c) === null) continue;
            if (typeof wb.valueAt(s, ro.r, c) === 'string' && !covered(ro.r, c)) {
              const st = s.styleAt(ro.r, c);
              if (!st.wrap && (!st.align || st.align === 'left')) { ctx.save(); ctx.beginPath(); ctx.rect(this.fx, ro.y, this.w, ro.h); ctx.clip(); this.drawText({ r: ro.r, c, x: this.posX(c), y: ro.y, w: this.colW(c), h: ro.h, st, cf: hasCf ? condFormatAt(wb, s, ro.r, c) : null, m: null, clipLeft: this.fx }, empty); ctx.restore(); }
            }
            break;
          }
        }
      }
    }
    ctx.restore();

    this.drawSelection();
    this.drawHeaders();
    // the lines that mark frozen rows and columns
    ctx.fillStyle = C.headerLine;
    if (s.freeze.rows && this.fy > headH) ctx.fillRect(0, this.fy - 1, this.w, 1);
    if (s.freeze.cols && this.fx > headW) ctx.fillRect(this.fx - 1, 0, 1, this.h);
    if (this.sizeGuide) {
      ctx.fillStyle = C.accent;
      if (this.sizeGuide.x !== undefined) ctx.fillRect(this.sizeGuide.x - 1, 0, 1, this.h); else ctx.fillRect(0, this.sizeGuide.y - 1, this.w, 1);
      ctx.font = `11px ${CELL_FONT}`;
      const tw = ctx.measureText(this.sizeGuide.label).width + 10;
      const tx = this.sizeGuide.x !== undefined ? Math.min(this.sizeGuide.x + 4, this.w - tw) : headW + 4, ty = this.sizeGuide.y !== undefined ? Math.min(this.sizeGuide.y + 4, this.h - 20) : headH + 4;
      ctx.fillRect(tx, ty, tw, 18); ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(this.sizeGuide.label, tx + 5, ty + 9);
    }
    this.app.on.drawn();
  }
  line(x1, y1, x2, y2, b) {
    const ctx = this.ctx;
    const wide = b.style === 'medium' || b.style === 'mediumDashed' ? 2 : b.style === 'thick' ? 3 : 1;
    ctx.fillStyle = b.color || '#000';
    ctx.strokeStyle = b.color || '#000';
    const horizontal = y1 === y2;
    if (b.style === 'double') {
      if (horizontal) { ctx.fillRect(x1, y1 - 1, x2 - x1, 1); ctx.fillRect(x1, y1 + 1, x2 - x1, 1); } else { ctx.fillRect(x1 - 1, y1, 1, y2 - y1); ctx.fillRect(x1 + 1, y1, 1, y2 - y1); }
      return;
    }
    const dash = b.style === 'dashed' || b.style === 'mediumDashed' ? [4, 2] : b.style === 'dotted' || b.style === 'hair' ? [1, 2] : b.style && b.style.includes('ash') ? [6, 2, 2, 2] : null;
    if (!dash) { if (horizontal) ctx.fillRect(x1, y1 - Math.floor((wide - 1) / 2), x2 - x1, wide); else ctx.fillRect(x1 - Math.floor((wide - 1) / 2), y1, wide, y2 - y1); return; }
    ctx.save(); ctx.setLineDash(dash); ctx.lineWidth = wide; ctx.beginPath();
    if (horizontal) { ctx.moveTo(x1, y1 + 0.5); ctx.lineTo(x2, y1 + 0.5); } else { ctx.moveTo(x1 + 0.5, y1); ctx.lineTo(x1 + 0.5, y2); }
    ctx.stroke(); ctx.restore();
  }
  /**
   * The colour to write a cell in. In the light theme this is what the cell says. In the dark theme the sheet is dark,
   * so text without a colour is light, but on a light fill it stays dark, and near-black text on the bare sheet is
   * shown light (files from other programs often set black where they mean "the usual colour").
   */
  inkFor(color, fill, link) {
    const C = this.colors;
    if (!C.dark) return color || (link ? C.link : C.ink);
    if (fill) { if (color) return color; return luminance(fill) > 0.4 ? '#0b0b0b' : link ? C.link : C.ink; }
    if (color && luminance(color) < 0.03) return C.ink;
    return color || (link ? C.link : C.ink);
  }
  drawText(o, empty) {
    const ctx = this.ctx, s = this.sheet, C = this.colors, z = this.zoom;
    const st = o.st;
    const d = this.display(o.r, o.c, st, o.w);
    const btn = this.buttonAt(o.r, o.c);
    if (btn) this.drawButton(o, btn);
    if (!d || d.text === '') return;
    const cf = o.cf;
    const font = this.fontFor(cf && (cf.bold || cf.italic) ? { ...st, bold: st.bold || cf.bold, italic: st.italic || cf.italic } : st);
    const link = s.links.has(o.r * MAX_COLS + o.c);
    const color = this.inkFor((cf && cf.color) || d.color || st.color || null, (cf && cf.fill) || st.fill || null, link);
    const pad = Math.round(PAD * z) + (st.indent ? st.indent * 9 * z : 0);
    const px = ((st.size || DEFAULT_PT) * 96) / 72 * z;
    const lineH = Math.round(px * 1.25);
    const inner = o.w - 2 * Math.round(PAD * z) - (btn ? 16 : 0);
    let lines = [d.text], clipX = o.x, clipW = o.w - 1;
    let align = d.align;
    if (st.rotate) {
      ctx.save(); ctx.beginPath(); ctx.rect(o.x, o.y, o.w - 1, o.h - 1); ctx.clip();
      ctx.translate(o.x + o.w / 2, o.y + o.h / 2); ctx.rotate((-st.rotate * Math.PI) / 180);
      ctx.font = font; ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(d.text, 0, 0);
      ctx.restore();
      return;
    }
    if (st.wrap || d.text.includes('\n')) lines = st.wrap ? this.wrapLines(font, d.text, Math.max(8, inner - (st.indent ? st.indent * 9 * z : 0))) : d.text.split('\n');
    else {
      const tw = this.measure(font, d.text);
      if (tw > inner) {
        if (d.kind === 'num') { // a number that does not fit is never cut short
          const n = Math.max(1, Math.floor(inner / Math.max(1, this.measure(font, '#'))));
          lines = ['#'.repeat(n)];
        } else if (d.kind === 'text' && !o.m && !btn) {
          // text may run on over empty neighbours
          const need = tw + pad - o.w + 2;
          const cols = this.cols;
          const i = cols.findIndex((k) => k.c === o.c);
          if (i >= 0) {
            if (align === 'left' || align === 'center') {
              let extra = 0, j = i + 1;
              while (j < cols.length && extra < need && !cols[j].frozen === !cols[i].frozen && empty(o.r, cols[j].c)) { this.eraseGrid(cols[j - 1], o); extra += cols[j].w; j++; }
              clipW += extra;
            }
            if (align === 'right' || align === 'center') {
              let extra = 0, j = i - 1;
              while (j >= 0 && extra < need && !cols[j].frozen === !cols[i].frozen && empty(o.r, cols[j].c)) { this.eraseGrid(cols[j], o); extra += cols[j].w; j--; }
              clipX -= extra; clipW += extra;
            }
          } else if (o.clipLeft !== undefined) {
            // the cell itself is scrolled out on the left: its text runs over the empty cells that are on screen
            let end = o.clipLeft;
            for (const k of cols) { if (k.frozen) continue; if (end - o.x >= tw + pad + 2 || !empty(o.r, k.c)) break; if (k.x > o.clipLeft) this.eraseGrid({ x: k.x - 1, w: 1 }, o); end = k.x + k.w; }
            clipW = end - o.x;
          }
        }
      }
    }
    ctx.save();
    ctx.beginPath();
    const cx = o.clipLeft !== undefined ? Math.max(clipX, o.clipLeft) : clipX;
    ctx.rect(cx, o.y, clipW - (cx - clipX), o.h - 1);
    ctx.clip();
    ctx.font = font; ctx.fillStyle = color; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    const total = lines.length * lineH;
    const valign = st.valign || 'bottom';
    let y = valign === 'top' ? o.y + Math.round(2 * z) : valign === 'middle' ? o.y + (o.h - total) / 2 : o.y + o.h - total - Math.round(2 * z);
    if (total > o.h && valign !== 'top') y = o.y + Math.round(1 * z);
    for (const text of lines) {
      const tw = this.measure(font, text);
      let x;
      if (align === 'right') x = o.x + o.w - pad - (btn ? 16 : 0) - tw - 1;
      else if (align === 'center') x = o.x + (o.w - tw) / 2;
      else x = o.x + pad;
      const base = Math.round(y + lineH * 0.78);
      ctx.fillText(text, Math.round(x), base);
      if (st.underline || (cf && cf.underline) || link) ctx.fillRect(Math.round(x), base + Math.max(1, Math.round(px * 0.1)), Math.ceil(tw), Math.max(1, Math.round(px / 14)));
      if (st.strike || (cf && cf.strike)) ctx.fillRect(Math.round(x), base - Math.round(px * 0.28), Math.ceil(tw), Math.max(1, Math.round(px / 14)));
      y += lineH;
    }
    ctx.restore();
  }
  /** Take out the grid line at the right edge of a cell that text runs across. */
  eraseGrid(col, o, xAt) {
    if (!this.sheet.showGrid) return;
    const x = xAt !== undefined ? xAt : col ? col.x + col.w - 1 : null;
    if (x === null) return;
    this.ctx.fillStyle = o.fill || this.colors.sheet;
    this.ctx.fillRect(x, o.y, 1, o.h - 1);
  }
  drawButton(o, btn) {
    const ctx = this.ctx, C = this.colors;
    const size = 16, x = o.x + o.w - size - 2, y = o.y + o.h - size - 3;
    ctx.fillStyle = btn.on ? C.accent : C.header;
    ctx.strokeStyle = C.headerLine;
    ctx.beginPath(); ctx.roundRect(x + 0.5, y + 0.5, size, size, 3); ctx.fill(); ctx.stroke();
    ctx.fillStyle = btn.on ? '#fff' : C.headerInk;
    ctx.beginPath(); ctx.moveTo(x + 4.5, y + 6.5); ctx.lineTo(x + 12.5, y + 6.5); ctx.lineTo(x + 8.5, y + 11.5); ctx.closePath(); ctx.fill();
  }
  drawSelection() {
    const ctx = this.ctx, C = this.colors;
    const headW = this.headerW, headH = this.headH;
    ctx.save();
    ctx.beginPath(); ctx.rect(headW, headH, this.w - headW, this.h - headH); ctx.clip();
    const clipTo = (rc) => ({ x: Math.max(rc.x, headW - 2), y: Math.max(rc.y, headH - 2), x2: Math.min(rc.x + rc.w, this.w + 4), y2: Math.min(rc.y + rc.h, this.h + 4) });
    const a = this.sel.active, ab = this.rangeRect(this.block(a.r, a.c));
    const last = this.sel.ranges.length - 1;
    this.sel.ranges.forEach((g, i) => {
      const rc = clipTo(this.rangeRect(g));
      if (rc.x2 <= rc.x || rc.y2 <= rc.y) return;
      const single = this.sameRange(g, this.block(a.r, a.c));
      if (!single || this.sel.ranges.length > 1) {
        // a tint over the range, leaving the active cell clear
        ctx.fillStyle = C.accent; ctx.globalAlpha = 0.12;
        const inside = i === last && a.r >= g.r1 && a.r <= g.r2 && a.c >= g.c1 && a.c <= g.c2;
        if (!inside) ctx.fillRect(rc.x, rc.y, rc.x2 - rc.x - 1, rc.y2 - rc.y - 1);
        else {
          const hx = Math.max(rc.x, ab.x), hy = Math.max(rc.y, ab.y), hx2 = Math.min(rc.x2 - 1, ab.x + ab.w - 1), hy2 = Math.min(rc.y2 - 1, ab.y + ab.h - 1);
          ctx.fillRect(rc.x, rc.y, rc.x2 - rc.x - 1, Math.max(0, hy - rc.y));
          ctx.fillRect(rc.x, hy2, rc.x2 - rc.x - 1, Math.max(0, rc.y2 - 1 - hy2));
          ctx.fillRect(rc.x, hy, Math.max(0, hx - rc.x), Math.max(0, hy2 - hy));
          ctx.fillRect(hx2, hy, Math.max(0, rc.x2 - 1 - hx2), Math.max(0, hy2 - hy));
        }
        ctx.globalAlpha = 1;
      }
      if (i === last) {
        ctx.strokeStyle = C.accent; ctx.lineWidth = 2;
        ctx.strokeRect(rc.x, rc.y, rc.x2 - rc.x - 1, rc.y2 - rc.y - 1);
        if (!this.pointing && this.sel.ranges.length === 1) { ctx.fillStyle = C.accent; ctx.fillRect(rc.x2 - 5, rc.y2 - 5, 7, 7); ctx.strokeStyle = C.sheet; ctx.lineWidth = 1; ctx.strokeRect(rc.x2 - 5.5, rc.y2 - 5.5, 7, 7); }
      } else { ctx.strokeStyle = C.accent; ctx.lineWidth = 1; ctx.strokeRect(rc.x + 0.5, rc.y + 0.5, rc.x2 - rc.x - 2, rc.y2 - rc.y - 2); }
    });
    if (this.fillPreview) { const rc = this.rangeRect(this.fillPreview); ctx.setLineDash([4, 3]); ctx.strokeStyle = C.accent; ctx.lineWidth = 1.5; ctx.strokeRect(rc.x, rc.y, rc.w - 1, rc.h - 1); ctx.setLineDash([]); }
    if (this.clipRange && this.clipRange.sheet === this.sheet) { const rc = this.rangeRect(this.clipRange.range); ctx.setLineDash([5, 3]); ctx.lineDashOffset = 0; ctx.strokeStyle = C.accent; ctx.lineWidth = 2; ctx.strokeRect(rc.x, rc.y, rc.w - 1, rc.h - 1); ctx.setLineDash([]); }
    for (const b of this.refBoxes) {
      if (b.sheet !== this.sheet) continue;
      const rc = this.rangeRect(b.range);
      ctx.strokeStyle = b.color; ctx.lineWidth = 2; ctx.setLineDash(b.live ? [4, 3] : []);
      ctx.strokeRect(rc.x, rc.y, rc.w - 1, rc.h - 1);
      ctx.fillStyle = b.color; ctx.globalAlpha = 0.08; ctx.fillRect(rc.x, rc.y, rc.w - 1, rc.h - 1); ctx.globalAlpha = 1; ctx.setLineDash([]);
    }
    ctx.restore();
  }
  drawHeaders() {
    const ctx = this.ctx, C = this.colors, s = this.sheet;
    const headW = this.headerW, headH = this.headH;
    const selCols = new Map(), selRows = new Map();
    for (const g of this.sel.ranges) {
      const fullC = g.r1 === 0 && g.r2 === MAX_ROWS - 1, fullR = g.c1 === 0 && g.c2 === MAX_COLS - 1;
      for (const o of this.cols) if (o.c >= g.c1 && o.c <= g.c2) selCols.set(o.c, selCols.get(o.c) === 2 || fullC ? 2 : 1);
      for (const o of this.rows) if (o.r >= g.r1 && o.r <= g.r2) selRows.set(o.r, selRows.get(o.r) === 2 || fullR ? 2 : 1);
    }
    ctx.fillStyle = C.header;
    ctx.fillRect(0, 0, this.w, headH); ctx.fillRect(0, 0, headW, this.h);
    ctx.font = `${Math.round(11 * Math.max(1, Math.min(this.zoom, 1.5)))}px ${CELL_FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const o of this.cols) {
      const k = selCols.get(o.c);
      if (k) { ctx.fillStyle = k === 2 ? C.accent : C.accentSoft; ctx.fillRect(o.x, 0, o.w, headH); }
      ctx.fillStyle = k === 2 ? '#fff' : k ? C.ink : C.headerInk;
      if (o.w > 14) ctx.fillText(colName(o.c), o.x + o.w / 2, headH / 2 + 1);
      ctx.fillStyle = C.headerLine; ctx.fillRect(o.x + o.w - 1, 0, 1, headH);
      if (o.c > 0 && s.hiddenCols.has(o.c - 1)) { ctx.fillStyle = C.accent; ctx.fillRect(o.x - 2, 2, 3, headH - 4); }
    }
    for (const o of this.rows) {
      const k = selRows.get(o.r);
      if (k) { ctx.fillStyle = k === 2 ? C.accent : C.accentSoft; ctx.fillRect(0, o.y, headW, o.h); }
      ctx.fillStyle = k === 2 ? '#fff' : k ? C.ink : s.hiddenRows.get(o.r + 1) === 2 || s.filter && o.r > s.filter.range.r1 && o.r <= s.filter.range.r2 && Object.keys(s.filter.cols || {}).length ? C.accent : C.headerInk;
      if (o.h > 9) ctx.fillText(String(o.r + 1), headW / 2, o.y + o.h / 2 + 1);
      ctx.fillStyle = C.headerLine; ctx.fillRect(0, o.y + o.h - 1, headW, 1);
      if (o.r > 0 && s.hiddenRows.has(o.r - 1)) { ctx.fillStyle = C.accent; ctx.fillRect(2, o.y - 2, headW - 4, 3); }
    }
    ctx.fillStyle = C.header; ctx.fillRect(0, 0, headW, headH);
    ctx.fillStyle = C.headerLine;
    ctx.fillRect(0, headH - 1, this.w, 1); ctx.fillRect(headW - 1, 0, 1, this.h);
    ctx.beginPath(); ctx.moveTo(headW - 4, headH - 4); ctx.lineTo(headW - 4, headH - 13); ctx.lineTo(headW - 13, headH - 4); ctx.closePath(); ctx.fill();
  }
  /** The width a column needs to show everything in it (sheet pixels, before zoom). */
  fitWidth(c) {
    const s = this.sheet, b = this.wb.bounds(s);
    let best = 0;
    const last = Math.min(b.rows, 5000);
    for (let r = 0; r < last; r++) {
      if (s.mergeAt(r, c)) continue;
      const v = this.wb.valueAt(s, r, c);
      if (v === null) continue;
      const st = s.styleAt(r, c);
      const text = formatValue(v, st.fmt).text;
      const z = this.zoom;
      const w = Math.max(...text.split('\n').map((t) => this.measure(this.fontFor(st), t))) / z + 2 * PAD + 3 + (st.indent ? st.indent * 9 : 0) + (this.buttonAt(r, c) ? 18 : 0);
      if (w > best) best = w;
    }
    return best ? Math.min(600, Math.ceil(best)) : null;
  }
  /** The height a row needs for its wrapped text and font sizes (sheet pixels), or null for the default. */
  fitHeight(r) {
    const s = this.sheet, b = this.wb.bounds(s);
    let best = 0;
    for (let c = 0; c < b.cols; c++) {
      const v = this.wb.valueAt(s, r, c);
      if (v === null) continue;
      const st = s.styleAt(r, c);
      const px = ((st.size || DEFAULT_PT) * 96) / 72;
      const text = formatValue(v, st.fmt).text;
      const m = s.mergeAt(r, c);
      if (m && m.r1 !== m.r2) continue;
      let width = 0;
      for (let k = m ? m.c1 : c; k <= (m ? m.c2 : c); k++) width += s.colWidth(k);
      const z = this.zoom;
      const n = st.wrap ? this.wrapLines(this.fontFor(st), text, Math.max(8, (width - 2 * PAD) * z)).length : text.split('\n').length;
      best = Math.max(best, Math.round(n * Math.round(px * 1.25) + 3));
    }
    return best > s.defRowH ? Math.min(600, best) : null;
  }
}
