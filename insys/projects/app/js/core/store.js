// The open project: the data, its schedule and figures, and the history of changes.
//
// Every change goes through commit(). The change is made on a copy; if it fails (a link that
// would run in a circle, a value that cannot be read) the project is left exactly as it was.
// Undo and redo step through whole copies of the project.
import { schedule } from './schedule.js';
import { figures } from './cost.js';
import { nowStamp } from './model.js';

const HISTORY = 100;

export class Store {
  constructor(doc) {
    this.listeners = new Set();
    this.reset(doc);
  }
  /** Take a new project (a file was opened or made): the history starts again. */
  reset(doc) {
    this.doc = doc;
    this.sched = schedule(doc);
    this.fig = figures(doc, this.sched);
    this.undoStack = []; this.redoStack = [];
    this.changes = 0;      // counts every change, for "has this been saved"
    this.savedAt = 0;
    this._emit('reset');
  }
  get dirty() { return this.changes !== this.savedAt; }
  markSaved() { this.savedAt = this.changes; this._emit('saved'); }

  /**
   * Make a change. `fn(draft)` edits a copy of the project and may throw; what it returns is
   * returned from commit. Nothing changes when it throws, or when the result cannot be scheduled.
   */
  commit(label, fn) {
    const draft = structuredClone(this.doc);
    const result = fn(draft);
    const sched = schedule(draft);
    const fig = figures(draft, sched);
    draft.updatedAt = nowStamp();
    this.undoStack.push({ doc: this.doc, label });
    if (this.undoStack.length > HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this._set(draft, sched, fig);
    this._emit('change', label);
    return result;
  }
  _set(doc, sched, fig) { this.doc = doc; this.sched = sched; this.fig = fig; this.changes++; }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get undoLabel() { return this.canUndo ? this.undoStack[this.undoStack.length - 1].label : ''; }
  get redoLabel() { return this.canRedo ? this.redoStack[this.redoStack.length - 1].label : ''; }
  undo() {
    const step = this.undoStack.pop();
    if (!step) return false;
    this.redoStack.push({ doc: this.doc, label: step.label });
    const sched = schedule(step.doc);
    this._set(step.doc, sched, figures(step.doc, sched));
    this._emit('undo', step.label);
    return true;
  }
  redo() {
    const step = this.redoStack.pop();
    if (!step) return false;
    this.undoStack.push({ doc: this.doc, label: step.label });
    const sched = schedule(step.doc);
    this._set(step.doc, sched, figures(step.doc, sched));
    this._emit('redo', step.label);
    return true;
  }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(kind, label) { for (const fn of [...this.listeners]) fn(kind, label); }

  // ---- looking things up ----
  row(taskId) { return this.sched.outline.index.get(taskId); }
  task(taskId) { const i = this.row(taskId); return i == null ? null : this.doc.tasks[i]; }
  resource(id) { return this.doc.resources.find((r) => r.id === id) || null; }
}
