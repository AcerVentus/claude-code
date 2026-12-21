// The store holds the open workspace. Every change goes through commit(), which
// makes undo and redo possible and tells the window to redraw and save.
// State objects are never changed in place: a change makes new objects for what
// changed and shares the rest, so keeping older states for undo costs very little.
import { Calendar, minDate, maxDate } from './dates.js';
import { nowStamp, newId, isDone } from './model.js';

const KINDS = ['people', 'labels', 'projects', 'tasks', 'sprints', 'filters', 'templates'];

/** A workspace being changed. Used only inside Store.commit(). */
export class Draft {
  constructor(state, { by = null, now = nowStamp() } = {}) {
    this.s = { ...state };
    this.by = by; this.now = now;
    this.changed = false;
    this._own = new Set();      // objects already copied in this draft, safe to modify
    this._ownLists = new Set(); // lists already copied
    this._maps = {};
  }
  _list(kind) {
    if (!this._ownLists.has(kind)) { this.s[kind] = [...this.s[kind]]; this._ownLists.add(kind); }
    this.changed = true;
    return this.s[kind];
  }
  _map(kind) {
    if (!this._maps[kind]) this._maps[kind] = new Map(this.s[kind].map((x, i) => [x.id, i]));
    return this._maps[kind];
  }
  all(kind) { return this.s[kind]; }
  get(kind, id) { const i = this._map(kind).get(id); return i === undefined ? null : this.s[kind][i]; }
  /** A copy of the item that may be modified. Lists inside it must still be replaced, never pushed to. */
  edit(kind, id) {
    const i = this._map(kind).get(id);
    if (i === undefined) throw new Error(`Nothing with id ${id} in ${kind}.`);
    const list = this._list(kind);
    if (!this._own.has(list[i])) { list[i] = { ...list[i] }; this._own.add(list[i]); }
    return list[i];
  }
  add(kind, item) {
    const list = this._list(kind);
    list.push(item); this._own.add(item);
    this._map(kind).set(item.id, list.length - 1);
    return item;
  }
  remove(kind, id) {
    if (this._map(kind).get(id) === undefined) return;
    this.s[kind] = this._list(kind).filter((x) => x.id !== id);
    delete this._maps[kind];
  }
  settings(patch) { this.s.settings = { ...this.s.settings, ...patch }; this.changed = true; }
  rename(name) { this.s.name = name; this.changed = true; }
  /** One line in the workspace's activity feed. */
  log(kind, text, { taskId = null, projectId = null } = {}) {
    const entry = { id: newId('a'), at: this.now, by: this.by, kind, taskId, projectId, text };
    this.s.activity = [...this.s.activity.slice(-2999), entry];
    this.changed = true;
  }
  project(id) { return this.get('projects', id); }
  task(id) { return this.get('tasks', id); }
  /** Tasks of a project that are not in the bin. */
  tasksOf(projectId) { return this.s.tasks.filter((t) => t.projectId === projectId && !t.deletedAt); }
  childrenOf(id) { return this.s.tasks.filter((t) => t.parent === id && !t.deletedAt).sort((a, b) => a.order - b.order); }
  calendar() { return new Calendar(this.s.settings); }
  finish() { this.s.updatedAt = this.now; return this.s; }
}

export class Store {
  constructor(state) {
    this.state = state;
    this.undoStack = []; this.redoStack = [];
    this.listeners = new Set();
    this.rev = 0;         // goes up with every change, undo and redo
    this._index = null;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(info) { this._index = null; this.rev++; for (const fn of [...this.listeners]) fn(info); }
  /** Looks things up and works out totals for the current state. Rebuilt after each change. */
  get index() { return this._index || (this._index = new Index(this.state)); }
  /**
   * Make a change. `fn` receives a Draft and changes it; if it changed nothing, nothing happens.
   * Returns what `fn` returns. Throwing inside `fn` leaves the workspace as it was.
   */
  commit(label, fn, opts = {}) {
    const draft = new Draft(this.state, { by: this.state.settings.me, now: opts.now });
    const result = fn(draft);
    if (!draft.changed) return result;
    if (!opts.silent) { this.undoStack.push({ state: this.state, label }); if (this.undoStack.length > 200) this.undoStack.shift(); this.redoStack = []; }
    this.state = draft.finish();
    this._emit({ label, kind: 'commit' });
    return result;
  }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  undo() {
    const step = this.undoStack.pop();
    if (!step) return null;
    this.redoStack.push({ state: this.state, label: step.label });
    this.state = step.state;
    this._emit({ label: step.label, kind: 'undo' });
    return step.label;
  }
  redo() {
    const step = this.redoStack.pop();
    if (!step) return null;
    this.undoStack.push({ state: this.state, label: step.label });
    this.state = step.state;
    this._emit({ label: step.label, kind: 'redo' });
    return step.label;
  }
  /** Open a different workspace in this store. */
  replace(state) {
    this.state = state; this.undoStack = []; this.redoStack = [];
    this._emit({ kind: 'replace' });
  }
}

/** Fast look-ups and totals for one state of the workspace. */
export class Index {
  constructor(state) {
    this.state = state;
    this.cal = new Calendar(state.settings);
    const map = (items) => new Map(items.map((x) => [x.id, x]));
    this.projects = map(state.projects); this.people = map(state.people); this.labels = map(state.labels);
    this.sprints = map(state.sprints); this.tasks = map(state.tasks);
    this.live = state.tasks.filter((t) => !t.deletedAt);
    this.kids = new Map(); this.byProject = new Map(); this.successors = new Map();
    for (const p of state.projects) this.byProject.set(p.id, []);
    for (const t of this.live) {
      this.byProject.get(t.projectId).push(t);
      const parent = t.parent && this.tasks.get(t.parent) && !this.tasks.get(t.parent).deletedAt ? t.parent : null;
      if (parent) { if (!this.kids.has(parent)) this.kids.set(parent, []); this.kids.get(parent).push(t); }
      for (const d of t.deps) {
        const pred = this.tasks.get(d.id);
        if (!pred || pred.deletedAt) continue;
        if (!this.successors.has(d.id)) this.successors.set(d.id, []);
        this.successors.get(d.id).push({ task: t, type: d.type, lag: d.lag });
      }
    }
    for (const list of this.kids.values()) list.sort((a, b) => a.order - b.order);
    this._roll = new Map();
  }
  project(id) { return this.projects.get(id) || null; }
  task(id) { return this.tasks.get(id) || null; }
  person(id) { return this.people.get(id) || null; }
  children(id) { return this.kids.get(id) || []; }
  isSummary(id) { return this.kids.has(id); }
  parentOf(t) { const p = t.parent ? this.tasks.get(t.parent) : null; return p && !p.deletedAt ? p : null; }
  tasksOf(projectId) { return this.byProject.get(projectId) || []; }
  roots(projectId) { return this.tasksOf(projectId).filter((t) => !this.parentOf(t)).sort((a, b) => a.order - b.order); }
  done(t) { const p = this.projects.get(t.projectId); return p ? isDone(p, t) : false; }
  key(t) { const p = this.projects.get(t.projectId); return p ? `${p.key}-${t.number}` : `#${t.number}`; }
  depth(t) { let d = 0; for (let p = this.parentOf(t); p && d < 50; p = this.parentOf(p)) d++; return d; }
  ancestors(t) { const out = []; for (let p = this.parentOf(t); p && out.length < 50; p = this.parentOf(p)) out.push(p); return out; }
  descendants(id) { const out = []; const walk = (x) => { for (const c of this.children(x)) { out.push(c); walk(c.id); } }; walk(id); return out; }
  /**
   * What a task adds up to. For a task with subtasks the dates span the subtasks, progress is
   * their average weighted by length, and estimates, time and points are summed.
   */
  rollup(t) {
    if (this._roll.has(t.id)) return this._roll.get(t.id);
    const kids = this.children(t.id);
    const logged = t.time.reduce((n, e) => n + e.hours, 0);
    let r;
    if (!kids.length) {
      const start = t.start || t.due, due = t.due || t.start;
      const done = this.done(t);
      r = { start, due, progress: done ? 100 : t.progress, estimate: t.estimate || 0, logged, points: t.points || 0, leaves: 1, doneLeaves: done ? 1 : 0, summary: false };
    } else {
      r = { start: null, due: null, progress: 0, estimate: 0, logged, points: 0, leaves: 0, doneLeaves: 0, summary: true };
      let weight = 0, sum = 0;
      for (const k of kids) {
        const kr = this.rollup(k);
        r.start = minDate(r.start, kr.start); r.due = maxDate(r.due, kr.due);
        r.estimate += kr.estimate; r.logged += kr.logged; r.points += kr.points; r.leaves += kr.leaves; r.doneLeaves += kr.doneLeaves;
        const w = Math.max(1, kr.start && kr.due ? this.cal.count(kr.start, kr.due) : 1) * (kr.leaves ? 1 : 1);
        weight += w; sum += w * kr.progress;
      }
      r.progress = weight ? Math.round(sum / weight) : 0;
      if (!r.start && !r.due) { r.start = t.start || t.due; r.due = t.due || t.start; }
    }
    this._roll.set(t.id, r);
    return r;
  }
  /** The project's tasks as an outline, top to bottom: [{ task, depth, wbs, summary }]. `closed` hides the subtasks of those ids. */
  outline(projectId, closed = null) {
    const out = [];
    const walk = (list, depth, prefix) => list.forEach((t, i) => {
      const wbs = `${prefix}${i + 1}`;
      const kids = this.children(t.id);
      out.push({ task: t, depth, wbs, summary: kids.length > 0 });
      if (kids.length && !(closed && closed.has(t.id))) walk(kids, depth + 1, `${wbs}.`);
    });
    walk(this.roots(projectId), 0, '');
    return out;
  }
  /** Progress of a whole project: { total, done, percent, overdue, start, due }. */
  projectStats(projectId, today) {
    const tasks = this.tasksOf(projectId).filter((t) => !this.isSummary(t.id));
    let done = 0, overdue = 0, start = null, due = null;
    for (const t of tasks) {
      const d = this.done(t);
      if (d) done++; else if (t.due && today && t.due < today) overdue++;
      start = minDate(start, t.start || t.due); due = maxDate(due, t.due || t.start);
    }
    return { total: tasks.length, done, overdue, percent: tasks.length ? Math.round((done / tasks.length) * 100) : 0, start, due };
  }
}
