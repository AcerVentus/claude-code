// Typing into a cell: the box over the cell, the formula bar, picking references with the mouse or
// the arrow keys, and the list of functions that appears while a formula is typed.
import { h } from './ui.js';
import { rangeName, quoteSheet, MAX_ROWS, MAX_COLS } from './core/refs.js';
import { tokenize, formulaRefs, cycleAbsolute } from './core/formula.js';
import { editText } from './core/numfmt.js';
import { FN_INFO, suggestFunctions } from './fninfo.js';
import { refColor, CELL_FONT } from './grid.js';

const INSERT_AFTER = new Set(['=', '(', ',', '+', '-', '*', '/', '^', '&', '<', '>', ':', ';', '{']);

export class Editor {
  constructor(app) {
    this.app = app;
    this.box = document.getElementById('cellEditor');
    this.bar = document.getElementById('fxInput');
    this.list = document.getElementById('fnList');
    this.hint = document.getElementById('fnHint');
    this.active = false;
    this.cell = null;      // { sheet, r, c }
    this.mode = 'enter';   // 'enter': arrow keys leave the cell or pick cells; 'edit': they move the caret
    this.span = null;      // the reference last put in by pointing: { start, end }
    this.pointAt = null;   // where arrow-key pointing stands: { sheet, r, c, r0, c0 }
    this.items = []; this.pick = 0;
    for (const el of [this.box, this.bar]) {
      el.addEventListener('input', () => this.onInput(el));
      el.addEventListener('keydown', (e) => this.onKey(e, el));
      el.addEventListener('pointerup', () => { if (this.active) { this.mode = 'edit'; this.span = null; this.pointAt = null; this.refresh(); } });
      el.addEventListener('keyup', (e) => { if (this.active && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) this.refresh(); });
    }
    this.bar.addEventListener('focus', () => { if (!this.active && !this.app.readOnlyNow()) this.start({ fromBar: true, mode: 'edit' }); });
    this.list.addEventListener('pointerdown', (e) => { e.preventDefault(); const li = e.target.closest('[data-name]'); if (li) this.accept(li.dataset.name); });
  }
  get grid() { return this.app.grid; }
  get wb() { return this.app.wb(); }
  /** Where the typing happens: the box over the cell, or the formula bar (also while another sheet is in view). */
  get input() { return this.fromBar || (this.active && this.wb.sheet !== this.cell.sheet) ? this.bar : this.box; }
  get text() { return this.input.value; }
  get isFormula() { return this.active && this.text.startsWith('=') && this.text.length >= 1; }

  /** Open the editor on the active cell. `text` replaces what the cell holds (the user started typing). */
  start({ text = null, fromBar = false, mode = null } = {}) {
    if (this.active) return;
    const grid = this.grid, sheet = this.wb.sheet;
    const { r, c } = grid.sel.active;
    this.cell = { sheet, r, c };
    this.fromBar = fromBar;
    this.mode = mode || (text === null ? 'edit' : 'enter');
    const cell = sheet.cell(r, c);
    const st = sheet.styleAt(r, c);
    const current = cell && cell.f !== undefined ? `=${cell.f}` : editText(this.wb.valueAt(sheet, r, c), st.fmt);
    // text a percent-formatted cell: typing 5 means 5%
    let value = text === null ? current : text;
    if (text !== null && /^[0-9.]$/.test(text) && st.fmt && /%/.test(st.fmt) && !cell) value = `${text}%`;
    this.active = true;
    this.span = null; this.pointAt = null;
    this.box.value = value; this.bar.value = value;
    const z = grid.zoom;
    Object.assign(this.box.style, { fontFamily: `${st.font ? `"${st.font}", ` : ''}${CELL_FONT}`, fontSize: `${((st.size || 11) * 96) / 72 * z}px`, fontWeight: st.bold ? '700' : '400', fontStyle: st.italic ? 'italic' : 'normal', textAlign: 'left' });
    this.box.hidden = false;
    document.body.classList.add('editing');
    this.place();
    const el = this.input;
    el.focus();
    const caret = value.endsWith('%') && text !== null && value !== text ? value.length - 1 : value.length;
    el.setSelectionRange(caret, caret);
    this.refresh();
    this.app.on.editState();
  }
  /** Put the box over its cell and make it wide enough for its text. */
  place() {
    if (!this.active) return;
    const grid = this.grid;
    if (this.wb.sheet !== this.cell.sheet) { this.box.style.visibility = 'hidden'; return; }
    const b = grid.cellBox(this.cell.r, this.cell.c);
    const host = grid.host.getBoundingClientRect();
    const x = b.left - host.left, y = b.top - host.top;
    const off = x < grid.headerW - 2 || y < grid.headH - 2 || x > grid.w || y > grid.h;
    this.box.style.visibility = off ? 'hidden' : 'visible';
    const ctx = grid.ctx;
    ctx.font = `${this.box.style.fontStyle} ${this.box.style.fontWeight} ${this.box.style.fontSize} ${this.box.style.fontFamily}`;
    const lines = this.box.value.split('\n');
    const textW = Math.max(...lines.map((t) => ctx.measureText(t).width)) + 16;
    const maxW = Math.max(60, grid.w - x - 4);
    const w = Math.min(maxW, Math.max(b.width + 1, textW));
    const lineH = parseFloat(this.box.style.fontSize) * 1.25;
    const wrapped = lines.reduce((n, t) => n + Math.max(1, Math.ceil((ctx.measureText(t).width + 12) / w)), 0);
    const hgt = Math.min(Math.max(60, grid.h - y - 4), Math.max(b.height + 1, Math.ceil(wrapped * lineH + 6)));
    Object.assign(this.box.style, { left: `${x - 1}px`, top: `${y - 1}px`, width: `${w}px`, height: `${hgt}px` });
    if (!this.list.hidden || !this.hint.hidden) this.placePopups();
  }
  placePopups() {
    const el = this.input, r = el.getBoundingClientRect();
    for (const pop of [this.list, this.hint]) {
      if (pop.hidden) continue;
      pop.style.left = `${Math.max(4, Math.min(r.left, innerWidth - pop.offsetWidth - 6))}px`;
      const below = r.bottom + 3;
      pop.style.top = `${below + pop.offsetHeight > innerHeight - 4 ? Math.max(4, r.top - pop.offsetHeight - 3) : below}px`;
    }
  }
  onInput(el) {
    if (!this.active) { // typing in the formula bar starts an edit
      if (el === this.bar) { const v = el.value; this.start({ fromBar: true, mode: 'edit' }); this.bar.value = v; this.box.value = v; } else return;
    }
    const other = el === this.box ? this.bar : this.box;
    other.value = el.value;
    this.fromBar = el === this.bar;
    this.span = null; this.pointAt = null;
    this.place();
    this.refresh(true);
  }
  /** After the text or the caret changed: colour the references, show hints, and tell the grid whether clicks pick cells. */
  refresh(typed = false) {
    if (!this.active) return;
    const text = this.text, el = this.input;
    const caret = el.selectionStart ?? text.length;
    const boxes = [];
    if (text.startsWith('=')) {
      const refs = formulaRefs(text.slice(1));
      const seen = new Map();
      for (const ref of refs) {
        const sheet = ref.sheet ? this.wb.sheetByName(ref.sheet) : this.cell.sheet;
        if (!sheet) continue;
        const key = `${sheet.id}:${ref.r1}:${ref.c1}:${ref.r2}:${ref.c2}`;
        if (!seen.has(key)) seen.set(key, refColor(seen.size));
        boxes.push({ sheet, range: { r1: ref.r1, c1: ref.c1, r2: Math.min(ref.r2, MAX_ROWS - 1), c2: Math.min(ref.c2, MAX_COLS - 1) }, color: seen.get(key), live: !!this.span && ref.s + 1 === this.span.start });
      }
    }
    this.grid.refBoxes = boxes;
    this.grid.pointing = this.canPoint();
    this.grid.invalidate();
    this.updateList(text, caret, typed);
    this.updateHint(text, caret);
    this.placePopups();
  }
  /** Is the caret at a place where a click on the sheet should put in a reference? */
  canPoint() {
    if (!this.active || !this.text.startsWith('=')) return false;
    const el = this.input, caret = el.selectionStart ?? 0;
    if (el.selectionEnd !== caret) return false;
    if (this.span && caret === this.span.end) return true;
    const before = this.text.slice(0, caret).trimEnd();
    const after = this.text.slice(caret);
    if (!INSERT_AFTER.has(before[before.length - 1])) return false;
    return after === '' || /^[\s),;+\-*/^&<>=}]/.test(after);
  }
  /** Put a reference into the formula: called by the grid when the user clicks or drags over cells. */
  insertRef(g, keepSpan = true) {
    if (!this.active) return;
    const sheet = this.wb.sheet;
    let ref = rangeName(g);
    if (sheet !== this.cell.sheet) ref = `${quoteSheet(sheet.name)}!${ref}`;
    const el = this.input, text = el.value;
    const start = this.span && keepSpan ? this.span.start : el.selectionStart, end = this.span && keepSpan ? this.span.end : el.selectionEnd;
    const next = text.slice(0, start) + ref + text.slice(end);
    this.box.value = next; this.bar.value = next;
    this.span = { start, end: start + ref.length };
    el.focus();
    el.setSelectionRange(this.span.end, this.span.end);
    this.place();
    this.refresh();
  }
  pointDone() { if (this.active) this.input.focus(); }
  /** The arrow keys pick a cell while a formula is being typed. */
  pointMove(dr, dc, extend) {
    const sheet = this.wb.sheet;
    let p = this.pointAt;
    if (!p || p.sheet !== sheet || !this.span) { const a = sheet === this.cell.sheet ? this.cell : this.grid.sel.active; p = { sheet, r: a.r, c: a.c, r0: a.r, c0: a.c }; if (extend) { /* start from the edited cell */ } }
    p.r = Math.max(0, Math.min(MAX_ROWS - 1, p.r + dr)); p.c = Math.max(0, Math.min(MAX_COLS - 1, p.c + dc));
    if (!extend) { p.r0 = p.r; p.c0 = p.c; }
    this.pointAt = p;
    const g = { r1: Math.min(p.r0, p.r), c1: Math.min(p.c0, p.c), r2: Math.max(p.r0, p.r), c2: Math.max(p.c0, p.c) };
    this.insertRef(g);
    this.pointAt = p;
    this.grid.reveal(p.r, p.c);
  }

  // ---- the list of functions and the hint for the one being typed ----------------------------
  wordAt(text, caret) {
    const m = /[A-Za-z_][A-Za-z0-9_.]*$/.exec(text.slice(0, caret));
    if (!m) return null;
    const start = caret - m[0].length;
    const prev = text.slice(0, start).trimEnd().slice(-1);
    if (start > 1 && !INSERT_AFTER.has(prev) && prev !== ' ') return null;
    if (/^[A-Za-z]{1,3}[0-9]+$/.test(m[0])) return null; // a cell address, not a name
    // inside quotes nothing is suggested
    if ((text.slice(0, start).match(/"/g) || []).length % 2) return null;
    return { word: m[0], start };
  }
  updateList(text, caret, typed) {
    let items = [];
    const w = text.startsWith('=') && this.input.selectionEnd === caret ? this.wordAt(text, caret) : null;
    if (w && (typed || !this.list.hidden) && !/^[(]/.test(text.slice(caret))) {
      items = suggestFunctions(w.word).map((name) => ({ name, text: FN_INFO.get(name).text, fn: true }));
      const p = w.word.toLowerCase();
      for (const n of this.wb.names.values()) if (n.name.toLowerCase().startsWith(p) && items.length < 10) items.push({ name: n.name, text: `Name for ${n.ref}`, fn: false });
      if (items.length === 1 && items[0].name === w.word.toUpperCase() && !items[0].fn) items = [];
    }
    this.items = items; this.word = w;
    if (!items.length) { this.list.hidden = true; return; }
    this.pick = Math.min(this.pick, items.length - 1);
    if (typed) this.pick = 0;
    this.list.replaceChildren(...items.map((it, i) => h('div', { class: `it${i === this.pick ? ' on' : ''}`, dataset: { name: it.name } }, h('b', {}, it.name), h('span', {}, it.text))));
    this.list.hidden = false;
  }
  accept(name) {
    const it = this.items.find((x) => x.name === name) || this.items[this.pick];
    if (!it || !this.word) return;
    const el = this.input, caret = el.selectionStart;
    const insert = it.fn ? `${it.name}(` : it.name;
    const next = el.value.slice(0, this.word.start) + insert + el.value.slice(caret);
    this.box.value = next; this.bar.value = next;
    const at = this.word.start + insert.length;
    el.focus(); el.setSelectionRange(at, at);
    this.list.hidden = true; this.items = [];
    this.place();
    this.refresh();
  }
  /** The function whose brackets the caret is inside, and which argument it is at. */
  callAt(text, caret) {
    let toks;
    try { toks = tokenize(text.slice(1, caret)); } catch { return null; }
    const stack = [];
    for (const t of toks) {
      if (t.t === 'func') stack.push({ name: t.v, arg: 0 });
      else if (t.t === '(' || t.t === '{') stack.push({ name: null, arg: 0 });
      else if (t.t === ')' || t.t === '}') stack.pop();
      else if ((t.t === ',' || t.t === ';') && stack.length) stack[stack.length - 1].arg++;
    }
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name) return stack[i];
    return null;
  }
  updateHint(text, caret) {
    const call = text.startsWith('=') && this.list.hidden ? this.callAt(text, caret) : null;
    const info = call ? FN_INFO.get(call.name) : null;
    if (!info) { this.hint.hidden = true; return; }
    const args = info.args ? info.args.split(', ') : [];
    let at = call.arg;
    if (at >= args.length && args.length && args[args.length - 1] === '…') at = args.length - 2;
    this.hint.replaceChildren(h('b', {}, `${info.name}(`), ...args.flatMap((a, i) => [i ? ', ' : '', i === at ? h('b', { class: 'cur' }, a) : a]), h('b', {}, ')'), h('span', {}, ` ${info.text}`));
    this.hint.hidden = false;
  }

  // ---- keys -----------------------------------------------------------------------------------
  onKey(e, el) {
    if (!this.active) {
      if (el === this.bar && e.key === 'Escape') { this.app.on.focusGrid(); }
      return;
    }
    const listOpen = !this.list.hidden && this.items.length;
    if (listOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      this.pick = (this.pick + (e.key === 'ArrowDown' ? 1 : -1) + this.items.length) % this.items.length;
      [...this.list.children].forEach((n, i) => n.classList.toggle('on', i === this.pick));
      return;
    }
    if (listOpen && e.key === 'Tab') { e.preventDefault(); this.accept(this.items[this.pick].name); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (listOpen) { this.list.hidden = true; this.items = []; this.updateHint(this.text, el.selectionStart); return; } this.cancel(); return; }
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      if (e.altKey) { el.setRangeText('\n', el.selectionStart, el.selectionEnd, 'end'); this.onInput(el); return; }
      this.commit(e.ctrlKey || e.metaKey ? { all: true } : { dr: e.shiftKey ? -1 : 1 });
      return;
    }
    if (e.key === 'Tab') { e.preventDefault(); this.commit({ dc: e.shiftKey ? -1 : 1 }); return; }
    if (e.key === 'F4') { e.preventDefault(); this.cycleRef(el); return; }
    if (e.key === 'F2') { e.preventDefault(); this.mode = this.mode === 'enter' ? 'edit' : 'enter'; return; }
    const arrow = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (arrow && this.mode === 'enter' && !e.altKey && !e.ctrlKey && !e.metaKey && el === this.box) {
      if (this.canPoint()) { e.preventDefault(); this.pointMove(arrow[0], arrow[1], e.shiftKey); return; }
      if (!this.isFormula) { e.preventDefault(); this.commit({ dr: arrow[0], dc: arrow[1] }); return; }
    }
    if (arrow) { this.span = null; this.pointAt = null; }
    e.stopPropagation(); // the grid's own shortcuts do not apply while typing
  }
  /** F4: switch the reference at the caret between A1, $A$1, A$1 and $A1. */
  cycleRef(el) {
    const text = el.value;
    if (!text.startsWith('=')) return;
    const caret = el.selectionStart;
    let toks;
    try { toks = tokenize(text.slice(1)); } catch { return; }
    const t = toks.find((x) => x.t === 'ref' && caret - 1 >= x.s && caret - 1 <= x.e);
    if (!t) return;
    const old = text.slice(1 + t.s, 1 + t.e);
    const bang = old.lastIndexOf('!');
    const ref = bang >= 0 ? old.slice(bang + 1) : old;
    const next = (bang >= 0 ? old.slice(0, bang + 1) : '') + ref.split(':').map((part) => cycleAbsolute(part)).join(':');
    const value = text.slice(0, 1 + t.s) + next + text.slice(1 + t.e);
    this.box.value = value; this.bar.value = value;
    el.setSelectionRange(1 + t.s + next.length, 1 + t.s + next.length);
    if (this.span) this.span = { start: 1 + t.s, end: 1 + t.s + next.length };
    this.refresh();
  }

  // ---- finishing ------------------------------------------------------------------------------
  close() {
    this.active = false;
    this.box.hidden = true; this.list.hidden = true; this.hint.hidden = true;
    this.items = []; this.span = null; this.pointAt = null;
    this.grid.refBoxes = []; this.grid.pointing = false;
    document.body.classList.remove('editing');
    this.app.on.editState();
  }
  cancel() {
    if (!this.active) return;
    const sheet = this.cell.sheet;
    this.close();
    this.app.on.editEnded(sheet, null);
  }
  /**
   * Put what was typed into the cell. Returns false when it was refused; the editor then stays open.
   * `move`: { dr, dc } moves on afterwards; { all: true } fills every selected cell.
   */
  commit(move = {}) {
    if (!this.active) return true;
    let text = this.text;
    if (text.startsWith('=') && text.length > 1) {
      // close brackets that were left open, as Excel does
      let depth = 0, quoted = false;
      for (const ch of text) { if (ch === '"') quoted = !quoted; else if (!quoted) { if (ch === '(') depth++; else if (ch === ')') depth--; } }
      if (!quoted && depth > 0) text += ')'.repeat(depth);
    }
    const cell = this.cell;
    const res = this.app.on.commit(cell, text, move);
    if (!res.ok) {
      this.app.on.refused(res, () => { if (this.active) { this.input.focus(); if (res.select) this.input.select(); } });
      return false;
    }
    this.close();
    this.app.on.editEnded(cell.sheet, move);
    return true;
  }
}
