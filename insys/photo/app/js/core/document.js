// The picture being edited: its size, its stack of layers, the selection, and
// the history that makes every change undoable.
//
// Rules the rest of the code relies on:
// - Layers are listed bottom first. A layer is a plain object (see makeLayer).
// - Pixel buffers are never changed in place outside a transaction (undo and redo make patched copies too). Inside one,
//   ask editBitmap(layer) or editMask(layer) for a buffer that may be changed;
//   the first call swaps in a private copy, so the history still holds the old one.
// - The objects in layer.text, layer.adjust and layer.fx are replaced, never changed in place.
import { Bitmap, Mask, diffBounds, readRect, writeRect } from './pixels.js';

/** An error whose message is meant for the person using the app. */
export class UserError extends Error {
  constructor(message, code = '') { super(message); this.name = 'UserError'; this.code = code; }
}

const KEEP = Symbol('keep'); // in a history snapshot: "the buffer that is live at that moment, see the patches"
const HISTORY_BYTES = 1024 * 1024 * 1024;
const HISTORY_STEPS = 100;

export function makeLayer(props = {}) {
  return {
    id: 0, name: 'Layer', kind: 'raster', // raster, text or adjust
    visible: true, opacity: 1, blend: 'normal', locked: false,
    x: 0, y: 0, bmp: null, // where the bitmap sits in the picture; adjustment layers have no bitmap
    mask: null, maskOn: true, // a layer mask has the size and position of the bitmap (of the picture for adjustment layers)
    text: null, adjust: null, fx: null, rev: 0,
    ...props,
  };
}

export class Doc {
  constructor(w, h) {
    if (!(w >= 1 && h >= 1)) throw new UserError('A picture needs a width and a height of at least 1 pixel.');
    this.w = Math.round(w); this.h = Math.round(h);
    this.layers = [];
    this.activeId = 0;
    this.selection = null;
    this.maskEdit = false; // true while tools work on the active layer's mask instead of its pixels
    this.history = []; // entries, oldest first
    this.historyIndex = 0; // how many entries are applied
    this.savedIndex = 0; // the value of historyIndex when the picture was last saved (-1: never the same again)
    this.tx = null;
    this.nextId = 1;
    this.revCounter = 1;
    this.damage = []; // { id, rect } for the screen: what changed inside which layer (rect null = all of it)
    this.listeners = new Set();
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(what = 'change') { for (const fn of [...this.listeners]) fn(what); }

  get dirty() { return this.historyIndex !== this.savedIndex; }
  markSaved() { this.savedIndex = this.historyIndex; this.emit('saved'); }

  layer(id) { return this.layers.find((l) => l.id === id) || null; }
  get active() { return this.layer(this.activeId); }
  indexOf(id) { return this.layers.findIndex((l) => l.id === id); }
  setActive(id) {
    if (!this.layer(id) || this.activeId === id) return;
    this.activeId = id;
    const l = this.active;
    this.maskEdit = l.kind === 'adjust' ? !!l.mask : false;
    this.emit('active');
  }
  setMaskEdit(on) {
    const l = this.active;
    this.maskEdit = !!(on && l && l.mask);
    this.emit('active');
  }
  newId() { return this.nextId++; }
  /** Tell the screen that pixels of a layer changed. */
  touch(id, rect = null) {
    const l = this.layer(id);
    if (l) l.rev = ++this.revCounter;
    this.damage.push({ id, rect });
  }
  uniqueName(base) {
    const names = new Set(this.layers.map((l) => l.name));
    if (!names.has(base)) return base;
    const stem = base.replace(/ \d+$/, '');
    for (let i = 2; ; i++) if (!names.has(`${stem} ${i}`)) return `${stem} ${i}`;
  }

  // ---- transactions ---------------------------------------------------------------
  snapshot() {
    return { w: this.w, h: this.h, layers: this.layers.map((l) => ({ ...l })), activeId: this.activeId, selection: this.selection, maskEdit: this.maskEdit };
  }
  begin(label) {
    if (this.tx) throw new Error(`"${this.tx.label}" is still in progress`);
    this.tx = { label, before: this.snapshot(), copied: new Set() };
  }
  /** A bitmap of this layer that may be changed during the current transaction. */
  editBitmap(layer) {
    if (!this.tx) throw new Error('Pixels can only be changed inside a transaction');
    if (!this.tx.copied.has(layer.bmp)) { layer.bmp = layer.bmp.cloneForEdit(); this.tx.copied.add(layer.bmp); }
    return layer.bmp;
  }
  editMask(layer) {
    if (!this.tx) throw new Error('A mask can only be changed inside a transaction');
    if (!this.tx.copied.has(layer.mask)) { layer.mask = layer.mask.cloneForEdit(); this.tx.copied.add(layer.mask); }
    return layer.mask;
  }
  /** Say that a buffer made during this transaction is already private (no copy needed before changing it). */
  own(buffer) { if (this.tx && buffer) this.tx.copied.add(buffer); return buffer; }

  /** End the transaction. Returns false when nothing changed (and then nothing is added to the history). */
  commit() {
    const tx = this.tx;
    if (!tx) throw new Error('No transaction to finish');
    this.tx = null;
    const before = tx.before, after = this.snapshot(), patches = [];
    const beforeById = new Map(before.layers.map((l) => [l.id, l]));
    for (const la of after.layers) {
      const lb = beforeById.get(la.id);
      if (!lb) continue;
      for (const key of ['bmp', 'mask']) {
        const A = la[key], B = lb[key];
        if (!A || !B || A === B || A.w !== B.w || A.h !== B.h || la.x !== lb.x || la.y !== lb.y) continue;
        const r = diffBounds(B, A), live = this.layer(la.id);
        if (!r) { la[key] = B; live[key] = B; continue; } // nothing changed after all: drop the copy
        if (r.w * r.h > 0.5 * A.w * A.h) continue; // most of it changed: keeping the old buffer whole costs less than two patches
        patches.push({ id: la.id, key, rect: r, before: readRect(B, r), after: readRect(A, r) });
        la[key] = KEEP; lb[key] = KEEP;
      }
    }
    if (!patches.length && sameSnapshot(before, after)) return false;
    const entry = { label: tx.label, before, after, patches };
    entry.bytes = entryBytes(entry);
    this.history.length = this.historyIndex; // anything that was undone is gone now
    if (this.savedIndex > this.historyIndex) this.savedIndex = -1;
    this.history.push(entry);
    this.historyIndex = this.history.length;
    this.trimHistory();
    this.emit('change');
    return true;
  }
  /** Give up the transaction and put everything back as it was. */
  rollback() {
    const tx = this.tx;
    if (!tx) return;
    this.tx = null;
    this.restore(tx.before, [], 'before');
    this.emit('change');
  }
  /** Run fn as one undoable step. */
  transact(label, fn) {
    this.begin(label);
    let result;
    try { result = fn(); } catch (err) { this.rollback(); throw err; }
    this.commit();
    return result;
  }

  restore(snap, patches, side) {
    const liveById = new Map(this.layers.map((l) => [l.id, l]));
    this.w = snap.w; this.h = snap.h;
    this.layers = snap.layers.map((s) => {
      const l = { ...s }, live = liveById.get(s.id);
      for (const key of ['bmp', 'mask']) {
        if (l[key] === KEEP) l[key] = live[key];
        else if (!live || live[key] !== l[key]) this.damage.push({ id: l.id, rect: null });
      }
      l.rev = ++this.revCounter;
      return l;
    });
    for (const p of patches) {
      const l = this.layers.find((x) => x.id === p.id);
      // Never write into the buffer itself: other history steps may still hold it as "the picture at
      // that moment". A copy with the patch applied takes its place (same token, so the screen only redraws the patch).
      l[p.key] = l[p.key].cloneForEdit();
      writeRect(l[p.key], p.rect, p[side]);
      this.damage.push({ id: p.id, rect: p.rect });
    }
    this.selection = snap.selection;
    this.activeId = this.layer(snap.activeId) ? snap.activeId : (this.layers[this.layers.length - 1] || {}).id || 0;
    const a = this.active;
    this.maskEdit = !!(snap.maskEdit && a && a.mask);
  }
  get canUndo() { return !this.tx && this.historyIndex > 0; }
  get canRedo() { return !this.tx && this.historyIndex < this.history.length; }
  undo() {
    if (!this.canUndo) return null;
    const e = this.history[--this.historyIndex];
    this.restore(e.before, e.patches, 'before');
    this.emit('change');
    return e.label;
  }
  redo() {
    if (!this.canRedo) return null;
    const e = this.history[this.historyIndex++];
    this.restore(e.after, e.patches, 'after');
    this.emit('change');
    return e.label;
  }
  /** Step back or forward until exactly `index` history entries are applied. */
  goTo(index) {
    index = Math.max(0, Math.min(this.history.length, index));
    while (this.historyIndex > index) this.undo();
    while (this.historyIndex < index) this.redo();
  }
  trimHistory() {
    let total = this.history.reduce((s, e) => s + e.bytes, 0);
    while (this.history.length > 1 && (total > HISTORY_BYTES || this.history.length > HISTORY_STEPS) && this.historyIndex > 1) {
      total -= this.history.shift().bytes;
      this.historyIndex--;
      this.savedIndex = this.savedIndex > 0 ? this.savedIndex - 1 : -1;
    }
  }
  clearHistory() { this.history = []; this.historyIndex = 0; this.savedIndex = 0; }

  /** Bytes held by the layers (for the status bar). */
  get bytes() { return this.layers.reduce((s, l) => s + (l.bmp ? l.bmp.bytes : 0) + (l.mask ? l.mask.bytes : 0), 0); }
}

function sameSnapshot(a, b) {
  if (a.w !== b.w || a.h !== b.h || a.selection !== b.selection || a.layers.length !== b.layers.length) return false;
  for (let i = 0; i < a.layers.length; i++) {
    const x = a.layers[i], y = b.layers[i];
    for (const k of ['id', 'name', 'kind', 'visible', 'opacity', 'blend', 'locked', 'x', 'y', 'bmp', 'mask', 'maskOn', 'text', 'adjust', 'fx']) if (x[k] !== y[k]) return false;
  }
  return true;
}
function entryBytes(e) {
  let n = 0;
  for (const p of e.patches) n += p.before.length + p.after.length;
  const kept = new Set();
  for (const l of e.after.layers) { if (l.bmp && l.bmp !== KEEP) kept.add(l.bmp); if (l.mask && l.mask !== KEEP) kept.add(l.mask); }
  for (const l of e.before.layers) for (const key of ['bmp', 'mask']) { const b = l[key]; if (b && b !== KEEP && !kept.has(b)) n += b.bytes; }
  if (e.before.selection && e.before.selection !== e.after.selection) n += e.before.selection.bytes;
  return n;
}

/** A new picture with one layer: a background colour ([r, g, b, a]) or transparent (null). */
export function newDocument(w, h, background = [255, 255, 255, 255]) {
  if (!(w >= 1 && h >= 1 && w <= 16000 && h <= 16000)) throw new UserError('Width and height must be between 1 and 16,000 pixels.');
  if (w * h > 268000000) throw new UserError('That is more pixels than this app can hold (the limit is about 268 million).');
  const doc = new Doc(w, h);
  const bmp = new Bitmap(doc.w, doc.h);
  if (background) bmp.fill(background);
  const layer = makeLayer({ id: doc.newId(), name: background ? 'Background' : 'Layer 1', bmp });
  doc.layers.push(layer);
  doc.activeId = layer.id;
  return doc;
}
/** A picture made of one existing bitmap. */
export function documentFromBitmap(bmp, name = 'Background') {
  const doc = new Doc(bmp.w, bmp.h);
  const layer = makeLayer({ id: doc.newId(), name, bmp });
  doc.layers.push(layer);
  doc.activeId = layer.id;
  return doc;
}
export { Bitmap, Mask };
