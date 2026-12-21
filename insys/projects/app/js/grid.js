// A table of rows and columns that can hold many thousands of rows: only the rows in view are
// drawn. Cells are picked with the mouse or the arrow keys and edited in place.
//
// The table knows nothing about tasks or resources. Whoever makes it says how many rows there are,
// which columns to show and what a cell reads (`opts.cell`), and is told what the user typed
// (`opts.commit`). Rows are known by their place (0 is the first row in view order) and by a key
// that stays the same when rows move (a task's id); the selection holds keys.
import { h } from './ui.js';
import { icon } from './icons.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const MIN_WIDTH = 30;

export class Grid {
  /**
   * @param {HTMLElement} host
   * @param {object} opts
   *   columns()            [{ id, title, head, width, align, fixed, tree, edit: 'text'|'select' }]
   *   count()              number of rows
   *   extra                empty rows shown after the last one, for typing a new row into
   *   key(k)               the row's lasting key (null for an empty row)
   *   indexOf(key)         the row with that key, or -1
   *   cell(k, col)         { text, title, cls, indent, caret: 'open'|'closed'|null, icons: [{ icon, title, cls }] }
   *   rowClass(k)          classes for the whole row
   *   editable(k, col)     may this cell be typed into
   *   editText(k, col)     the text an edit starts with (default: what the cell reads)
   *   editOptions(k, col)  for a select: { options: [{ value, label }], value }
   *   commit(k, col, value)  the user typed `value`; return false to keep the editor open
   *   selection            { rows: Set, active, col, anchor }, shared with the view
   *   onSelect(), onOpen(k), onCaret(k), onContext(k, col, event), onDelete(), onResize(colId, width), onHeader(event)
   *   rowHeight, headerHeight, label
   */
  constructor(host, opts) {
    this.o = { rowHeight: 28, headerHeight: 44, extra: 0, ...opts };
    this.sel = opts.selection;
    this.cur = { k: 0, col: this.sel.col || 'name' };
    this.editing = null;
    this.head = h('div', { class: 'grid-head', role: 'row' });
    this.rowsEl = h('div', { class: 'grid-rows' });
    this.canvas = h('div', { class: 'grid-canvas' }, this.rowsEl);
    this.el = h('div', { class: 'grid', tabIndex: 0, role: 'grid', 'aria-label': opts.label || 'Table' }, this.head, this.canvas);
    this.head.style.height = `${this.o.headerHeight}px`;
    host.append(this.el);
    this.el.addEventListener('scroll', () => this._draw());
    this.el.addEventListener('keydown', (e) => this._key(e));
    this.rowsEl.addEventListener('mousedown', (e) => this._mouseDown(e));
    this.rowsEl.addEventListener('dblclick', (e) => this._dblClick(e));
    this.rowsEl.addEventListener('contextmenu', (e) => this._context(e));
    this.head.addEventListener('mousedown', (e) => this._headDown(e));
    this.head.addEventListener('contextmenu', (e) => { if (this.o.onHeader) { e.preventDefault(); this.o.onHeader(e); } });
    this._resize = new ResizeObserver(() => this._draw());
    this._resize.observe(this.el);
    this.render();
  }
  destroy() { this._resize.disconnect(); this.el.remove(); }
  get total() { return this.o.count() + this.o.extra; }
  focus() { this.el.focus({ preventScroll: true }); }

  /** The data or the columns changed: lay the table out again. */
  render() {
    this.cols = this.o.columns();
    let x = 0;
    this.left = new Map();
    for (const c of this.cols) { this.left.set(c.id, x); x += c.width; }
    this.width = x;
    this.canvas.style.width = `${x}px`;
    this.canvas.style.height = `${this.total * this.o.rowHeight}px`;
    this.head.style.width = `${x}px`;
    this.head.innerHTML = this.cols.map((c) => `<div class="gh${c.align === 'right' ? ' right' : ''}${c.fixed ? ' fixed' : ''}" data-col="${esc(c.id)}" style="width:${c.width}px" title="${esc(c.title)}" role="columnheader"><span>${esc(c.head ?? c.title)}</span><i class="grip" data-grip="${esc(c.id)}"></i></div>`).join('');
    // the cursor follows its row when rows moved
    if (this.sel.active != null) { const k = this.o.indexOf(this.sel.active); if (k >= 0) this.cur.k = k; else this.sel.active = null; }
    if (!this.cols.some((c) => c.id === this.cur.col)) this.cur.col = (this.cols.find((c) => c.edit) || this.cols[0]).id;
    this.cur.k = Math.max(0, Math.min(this.cur.k, Math.max(0, this.total - 1)));
    this._draw(true);
    if (this.editing) this._placeEditor();
  }

  _range() {
    const rh = this.o.rowHeight, top = this.el.scrollTop, height = Math.max(0, this.el.clientHeight - this.o.headerHeight);
    const first = Math.max(0, Math.floor(top / rh) - 4), last = Math.min(this.total - 1, Math.ceil((top + height) / rh) + 4);
    return { first, last };
  }
  _draw(force = false) {
    const { first, last } = this._range();
    if (!force && this._drawn && this._drawn.first === first && this._drawn.last === last) return;
    this._drawn = { first, last };
    const rh = this.o.rowHeight, n = this.o.count();
    const out = [];
    for (let k = first; k <= last; k++) {
      const key = k < n ? this.o.key(k) : null;
      const selected = key != null && this.sel.rows.has(key);
      out.push(`<div class="grid-row${k >= n ? ' blank' : ''}${selected ? ' sel' : ''} ${k < n && this.o.rowClass ? this.o.rowClass(k) : ''}" data-k="${k}" style="top:${k * rh}px;height:${rh}px" role="row" aria-selected="${selected}">`);
      for (const c of this.cols) {
        const active = k === this.cur.k && c.id === this.cur.col;
        const cell = k < n ? this.o.cell(k, c) : { text: '' };
        let inner = '';
        if (cell.icons) inner += cell.icons.map((ic) => `<span class="ico ${esc(ic.cls || '')}" title="${esc(ic.title)}">${icon(ic.icon)}</span>`).join('');
        if (c.tree && k < n) inner += `<span class="ind" style="width:${(cell.indent || 0) * 16}px"></span><span class="caret${cell.caret ? ` ${cell.caret}` : ''}"${cell.caret ? ' data-caret="1"' : ''}>${cell.caret ? icon('caret') : ''}</span>`;
        inner += `<span class="txt">${esc(cell.text)}</span>`;
        out.push(`<div class="gc c-${esc(c.id)}${c.align === 'right' ? ' right' : ''}${c.fixed ? ' fixed' : ''}${active ? ' active' : ''}${cell.cls ? ` ${esc(cell.cls)}` : ''}" data-col="${esc(c.id)}" style="width:${c.width}px" role="gridcell"${cell.title || cell.text ? ` title="${esc(cell.title || cell.text)}"` : ''}>${inner}</div>`);
      }
      out.push('</div>');
    }
    this.rowsEl.innerHTML = out.join('');
  }

  // ---- the cursor and the selection ------------------------------------------------------------
  _cellAt(e) {
    const cellEl = e.target.closest('.gc'), rowEl = e.target.closest('.grid-row');
    if (!cellEl || !rowEl) return null;
    return { k: Number(rowEl.dataset.k), col: cellEl.dataset.col, caret: !!e.target.closest('[data-caret]') };
  }
  /** Put the cursor on a cell. `mode`: 'one' (select that row alone), 'toggle', 'range', 'keep'. */
  moveTo(k, col, mode = 'one', { scroll = true } = {}) {
    k = Math.max(0, Math.min(k, this.total - 1));
    const n = this.o.count();
    const key = k < n ? this.o.key(k) : null;
    this.cur = { k, col: col ?? this.cur.col };
    this.sel.col = this.cur.col;
    this.sel.active = key;
    if (mode === 'toggle' && key != null) { if (this.sel.rows.has(key)) this.sel.rows.delete(key); else this.sel.rows.add(key); this.sel.anchor = key; }
    else if (mode === 'range' && key != null) {
      const from = this.sel.anchor != null ? this.o.indexOf(this.sel.anchor) : -1;
      const a = from >= 0 ? from : k;
      this.sel.rows.clear();
      for (let i = Math.min(a, k); i <= Math.max(a, k) && i < n; i++) this.sel.rows.add(this.o.key(i));
    } else if (mode === 'one') { this.sel.rows.clear(); if (key != null) this.sel.rows.add(key); this.sel.anchor = key; }
    if (scroll) this.scrollTo(k, this.cur.col);
    this._draw(true);
    if (this.o.onSelect) this.o.onSelect();
  }
  /** Bring a cell into view. */
  scrollTo(k, colId = null) {
    const rh = this.o.rowHeight, top = k * rh, height = this.el.clientHeight - this.o.headerHeight;
    if (top < this.el.scrollTop) this.el.scrollTop = top;
    else if (top + rh > this.el.scrollTop + height) this.el.scrollTop = top + rh - height;
    const c = colId ? this.cols.find((x) => x.id === colId) : null;
    if (c && !c.fixed) {
      const fixed = this.cols.filter((x) => x.fixed).reduce((w, x) => w + x.width, 0);
      const left = this.left.get(c.id);
      if (left - fixed < this.el.scrollLeft) this.el.scrollLeft = left - fixed;
      else if (left + c.width > this.el.scrollLeft + this.el.clientWidth) this.el.scrollLeft = left + c.width - this.el.clientWidth;
    }
  }
  _mouseDown(e) {
    if (e.button !== 0) return;
    const at = this._cellAt(e);
    if (!at) return;
    if (this.editing && !this._finishEdit()) { e.preventDefault(); return; }
    if (at.caret) { e.preventDefault(); if (this.o.onCaret) this.o.onCaret(at.k); return; }
    const col = this.cols.find((c) => c.id === at.col);
    const mode = e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'one';
    // a click on the number at the start of a row picks the row; the cursor goes to its name
    this.moveTo(at.k, col && col.fixed ? this.cur.col : at.col, mode, { scroll: false });
    this.focus();
    e.preventDefault();
  }
  _dblClick(e) {
    const at = this._cellAt(e);
    if (!at || at.caret) return;
    const col = this.cols.find((c) => c.id === at.col);
    if (col && col.edit && this.o.editable(at.k, col)) this.startEdit(at.k, at.col);
    else if (this.o.onOpen && at.k < this.o.count()) this.o.onOpen(at.k);
  }
  _context(e) {
    const at = this._cellAt(e);
    if (!at || !this.o.onContext) return;
    e.preventDefault();
    const key = at.k < this.o.count() ? this.o.key(at.k) : null;
    if (key == null || !this.sel.rows.has(key)) this.moveTo(at.k, at.col, 'one', { scroll: false });
    this.o.onContext(at.k, at.col, e);
  }
  _stepCol(by) {
    const i = this.cols.findIndex((c) => c.id === this.cur.col);
    let j = i + by;
    while (j >= 0 && j < this.cols.length && this.cols[j].fixed) j += by;
    return j >= 0 && j < this.cols.length ? this.cols[j].id : this.cur.col;
  }
  _key(e) {
    if (this.editing || e.target !== this.el) return;
    const mod = e.ctrlKey || e.metaKey, page = Math.max(1, Math.floor((this.el.clientHeight - this.o.headerHeight) / this.o.rowHeight) - 1);
    const go = (k, col, shift) => { e.preventDefault(); this.moveTo(k, col, shift ? 'range' : 'one'); };
    switch (e.key) {
      case 'ArrowDown': if (!e.altKey) go(this.cur.k + 1, null, e.shiftKey); return;
      case 'ArrowUp': if (!e.altKey) go(this.cur.k - 1, null, e.shiftKey); return;
      case 'ArrowRight': if (!e.altKey && !mod) go(this.cur.k, this._stepCol(1)); return;
      case 'ArrowLeft': if (!e.altKey && !mod) go(this.cur.k, this._stepCol(-1)); return;
      case 'PageDown': go(this.cur.k + page, null, e.shiftKey); return;
      case 'PageUp': go(this.cur.k - page, null, e.shiftKey); return;
      case 'Home': go(mod ? 0 : this.cur.k, (this.cols.find((c) => !c.fixed) || this.cols[0]).id); return;
      case 'End': go(mod ? this.total - 1 : this.cur.k, this.cols[this.cols.length - 1].id); return;
      case 'Tab': go(this.cur.k, this._stepCol(e.shiftKey ? -1 : 1)); return;
      case 'Enter': case 'F2':
        if (e.shiftKey || mod) return;
        e.preventDefault();
        if (!this.startEdit(this.cur.k, this.cur.col) && e.key === 'Enter') this.moveTo(this.cur.k + 1);
        return;
      case 'Delete': case 'Backspace': if (this.o.onDelete) { e.preventDefault(); this.o.onDelete(e); } return;
      case ' ': if (mod || e.shiftKey) return; break;
      default:
    }
    // typing starts an edit that replaces what the cell holds
    if (e.key.length === 1 && !mod && !e.altKey) {
      const col = this.cols.find((c) => c.id === this.cur.col);
      if (col && col.edit === 'text' && this.startEdit(this.cur.k, this.cur.col, e.key)) e.preventDefault();
    }
  }

  // ---- editing in place ------------------------------------------------------------------------
  /** Start typing in a cell. Returns false when the cell cannot be edited. */
  startEdit(k, colId, seed = null) {
    const col = this.cols.find((c) => c.id === colId);
    if (!col || !col.edit || !this.o.editable(k, col)) return false;
    if (this.editing && !this._finishEdit()) return false;
    this.moveTo(k, colId, this.sel.rows.size > 1 && this.sel.rows.has(this.o.key(k)) ? 'keep' : 'one');
    let input;
    if (col.edit === 'select') {
      const { options, value } = this.o.editOptions(k, col);
      input = h('select', { class: 'grid-editor' }, options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
      input.addEventListener('change', () => this._finishEdit());
    } else {
      input = h('input', { class: `grid-editor${col.align === 'right' ? ' right' : ''}`, type: 'text', autocomplete: 'off', spellcheck: false });
      input.value = seed != null ? seed : k >= this.o.count() ? '' : this.o.editText ? this.o.editText(k, col) : this.o.cell(k, col).text;
    }
    input.setAttribute('aria-label', col.title);
    this.editing = { k, col, input, was: input.value };
    this.canvas.append(input);
    this._placeEditor();
    input.addEventListener('keydown', (e) => this._editKey(e));
    input.addEventListener('blur', () => { if (this.editing && this.editing.input === input && !this._leaving) this._finishEdit({ fromBlur: true }); });
    input.focus({ preventScroll: true });
    if (input.select && seed == null) input.select();
    return true;
  }
  _placeEditor() {
    const { k, col, input } = this.editing;
    const c = this.cols.find((x) => x.id === col.id);
    if (!c) { this.cancelEdit(); return; }
    Object.assign(input.style, { left: `${this.left.get(c.id)}px`, top: `${k * this.o.rowHeight}px`, width: `${Math.max(c.width, 60)}px`, height: `${this.o.rowHeight}px` });
  }
  _editKey(e) {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); this.cancelEdit(); }
    else if (e.key === 'Enter') { e.preventDefault(); const { k } = this.editing; if (this._finishEdit()) this.moveTo(Math.min(k + 1, this.total - 1)); }
    else if (e.key === 'Tab') { e.preventDefault(); const { k } = this.editing; if (this._finishEdit()) this.moveTo(k, this._stepCol(e.shiftKey ? -1 : 1)); }
  }
  /** Take what was typed. Returns false when it was refused and the editor stays open. */
  _finishEdit({ fromBlur = false } = {}) {
    const ed = this.editing;
    if (!ed) return true;
    const value = ed.input.value;
    if (value === ed.was && ed.col.edit !== 'select') { this.cancelEdit(!fromBlur); return true; }
    this._leaving = true;
    let ok = true;
    try { ok = this.o.commit(ed.k, ed.col, value) !== false; } finally { this._leaving = false; }
    if (!ok && !fromBlur) { ed.input.focus(); return false; }
    this.cancelEdit(!fromBlur);
    return ok;
  }
  cancelEdit(refocus = true) {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    this._leaving = true;
    ed.input.remove();
    this._leaving = false;
    if (refocus) this.focus();
  }

  // ---- column widths ---------------------------------------------------------------------------
  _headDown(e) {
    const grip = e.target.closest('[data-grip]');
    if (!grip || e.button !== 0) { if (this.o.onHeader && e.target.closest('.gh') && e.detail === 2) this.o.onHeader(e); return; }
    e.preventDefault();
    const col = this.cols.find((c) => c.id === grip.dataset.grip);
    const startX = e.clientX, startW = col.width;
    const move = (ev) => { col.width = Math.max(MIN_WIDTH, Math.round(startW + ev.clientX - startX)); if (this.o.onResize) this.o.onResize(col.id, col.width, false); this.render(); };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); document.body.classList.remove('resizing'); if (this.o.onResize) this.o.onResize(col.id, col.width, true); };
    addEventListener('mousemove', move);
    addEventListener('mouseup', up);
    document.body.classList.add('resizing');
  }
}
