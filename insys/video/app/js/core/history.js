// Undo and redo. Edits never change a project, they return a new one, so the history is simply the
// list of projects as they were, each with the name of the edit that led away from it.
export class History {
  constructor(project, limit = 200) { this.limit = limit; this.reset(project); }
  reset(project) { this.past = []; this.future = []; this.current = project; this.saved = project; this.lastKey = null; this.lastAt = 0; }
  /** Take a new state of the project. `label` names the edit, for the Undo menu. */
  push(project, label, key = null) {
    if (project === this.current) return;
    // small changes of one setting made in quick succession (a slider being dragged, a number being
    // typed) count as one step
    const now = Date.now();
    if (key && key === this.lastKey && now - this.lastAt < 1500 && this.past.length) { this.current = project; this.lastAt = now; this.future = []; return; }
    this.lastKey = key; this.lastAt = now;
    this.past.push({ project: this.current, label });
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.current = project;
  }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  get undoLabel() { return this.canUndo ? this.past[this.past.length - 1].label : ''; }
  get redoLabel() { return this.canRedo ? this.future[this.future.length - 1].label : ''; }
  undo() {
    if (!this.canUndo) return null;
    const step = this.past.pop();
    this.lastKey = null;
    this.future.push({ project: this.current, label: step.label });
    this.current = step.project;
    return step.label;
  }
  redo() {
    if (!this.canRedo) return null;
    const step = this.future.pop();
    this.past.push({ project: this.current, label: step.label });
    this.current = step.project;
    return step.label;
  }
  /** Has the project changed since it was last saved? */
  get dirty() { return this.current !== this.saved; }
  markSaved() { this.saved = this.current; }
}
