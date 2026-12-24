// Every change to a deck as a step that can be undone and done again.
//
// A change names the parts of the deck it touches: 'deck' (the order of the slides, the slide
// size and the other facts about the whole deck), 'slide:<id>', 'layout:<id>', 'master:<id>',
// 'theme:<id>', or 'all' for a change that reaches everywhere (another theme, another slide
// size). A copy of each part is kept from before and after the change. A part that is not
// there before (a new slide) is removed again by undo.

const TABLES = { slide: 'slides', layout: 'layouts', master: 'masters', theme: 'themes' };
function take(deck, part) {
  if (part === 'all') return structuredClone({ meta: deck.meta, order: deck.order, slides: deck.slides, layouts: deck.layouts, masters: deck.masters, themes: deck.themes });
  if (part === 'deck') return structuredClone({ meta: deck.meta, order: deck.order });
  const [kind, id] = part.split(':');
  const v = deck[TABLES[kind]][id];
  return v === undefined ? null : structuredClone(v);
}
function put(deck, part, copy) {
  if (part === 'all') { Object.assign(deck, structuredClone(copy)); return; }
  if (part === 'deck') { const c = structuredClone(copy); deck.meta = c.meta; deck.order = c.order; return; }
  const [kind, id] = part.split(':');
  if (copy === null) delete deck[TABLES[kind]][id]; else deck[TABLES[kind]][id] = structuredClone(copy);
}

export class History {
  constructor(deck, limit = Infinity) {
    this.deck = deck;
    this.limit = limit;
    this.done = [];       // steps that can be undone
    this.undone = [];     // steps that can be done again
    this.version = 0;     // goes up with every change, undo and redo
    this.saved = 0;       // the version that is on disk
    this.savedStep = null; // the step that was the latest when the deck was saved (null: none had been made)
    this.listeners = new Set();
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(step, how) { for (const fn of this.listeners) { try { fn(step, how); } catch (err) { console.error(err); } } }
  /** Whether the deck differs from what is on disk. Undoing back to the saved state makes it clean again. */
  get dirty() { return (this.done[this.done.length - 1] || null) !== this.savedStep; }
  markSaved() { this.saved = this.version; this.savedStep = this.done[this.done.length - 1] || null; }
  canUndo() { return this.done.length > 0; }
  canRedo() { return this.undone.length > 0; }
  undoLabel() { return this.done.length ? this.done[this.done.length - 1].label : ''; }
  redoLabel() { return this.undone.length ? this.undone[this.undone.length - 1].label : ''; }

  /**
   * Change the deck. `parts` lists what `fn` will touch; `fn(deck)` makes the change in place.
   * With `opts.merge` (any string), a change that follows another with the same string within
   * two seconds becomes one step with it: typing, or nudging with the arrow keys.
   */
  edit(label, parts, fn, opts = {}) {
    parts = [...new Set(parts)];
    const before = parts.map((p) => take(this.deck, p));
    let result;
    try { result = fn(this.deck); } catch (err) { parts.forEach((p, i) => put(this.deck, p, before[i])); throw err; }
    this.record(label, parts, before, opts);
    return result;
  }
  /** Start a change that is made bit by bit (a drag). End it with commit() or cancel(). */
  begin(parts) { parts = [...new Set(parts)]; return { parts, before: parts.map((p) => take(this.deck, p)) }; }
  commit(open, label, opts = {}) { this.record(label, open.parts, open.before, opts); }
  cancel(open) { open.parts.forEach((p, i) => put(this.deck, p, open.before[i])); this.emit({ label: '', parts: open.parts }, 'cancel'); }

  record(label, parts, before, opts) {
    const after = parts.map((p) => take(this.deck, p));
    const now = Date.now();
    const last = this.done[this.done.length - 1];
    const same = last && opts.merge && last.merge === opts.merge && now - last.time < 2000 && !this.undone.length && last !== this.savedStep
      && last.parts.length === parts.length && last.parts.every((p, i) => p === parts[i]);
    let step;
    if (same) { last.after = after; last.time = now; step = last; } else {
      step = { label, parts, before, after, merge: opts.merge || null, time: now, view: opts.view || null };
      this.done.push(step);
      if (this.done.length > this.limit) this.done.shift();
    }
    this.undone.length = 0;
    this.version++;
    this.emit(step, 'do');
    return step;
  }
  undo() {
    const step = this.done.pop();
    if (!step) return null;
    step.parts.forEach((p, i) => put(this.deck, p, step.before[i]));
    this.undone.push(step);
    this.version++;
    this.emit(step, 'undo');
    return step;
  }
  redo() {
    const step = this.undone.pop();
    if (!step) return null;
    step.parts.forEach((p, i) => put(this.deck, p, step.after[i]));
    this.done.push(step);
    this.version++;
    this.emit(step, 'redo');
    return step;
  }
}
/** The name of the part a slide, layout or master is in a change: partOf({ kind: 'slide', id }). */
export const partOf = (ref) => `${ref.kind}:${ref.id}`;
