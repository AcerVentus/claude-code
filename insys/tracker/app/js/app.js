// The one shared object every part of the window works with: the open workspace,
// what is on screen, and the settings of this computer. main.js fills it in.
import { today } from './core/dates.js';
import { emptyQuery, compileQuery } from './core/query.js';
import { criticalPath } from './core/schedule.js';

const PREFS_KEY = 'insys-tracker-prefs';
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; } };

export const app = {
  store: null,            // core/store.js Store, or null while the welcome card is showing
  path: null,             // where the workspace file is (desktop app)
  scope: { kind: 'my', id: null },   // my | all | project | filter
  view: 'overview',
  filterText: '',
  selected: new Set(),    // ids of ticked tasks in the list
  detailId: null,         // the task open in the details panel
  today: today(),
  prefs: { theme: 'system', sidebar: true, showDone: false, group: {}, sort: {}, views: {}, zoom: 'week', columns: null, boardBy: 'status', lanes: 'none', critical: false, baseline: false, links: true, calMode: 'month', closed: [], ...loadPrefs() },
  savePrefs() { try { localStorage.setItem(PREFS_KEY, JSON.stringify(app.prefs)); } catch { /* private mode */ } },
  get state() { return app.store.state; },
  get index() { return app.store.index; },
  get me() { return app.store.state.settings.me; },
  /** The project on screen, when the scope is one project. */
  get project() { return app.scope.kind === 'project' ? app.index.project(app.scope.id) : null; },
  scopeKey() { return app.scope.kind === 'project' || app.scope.kind === 'filter' ? `${app.scope.kind}:${app.scope.id}` : app.scope.kind; },
  ctx() { return { today: app.today, me: app.me, weekStart: app.state.settings.weekStart, critical: app.criticalSet() }; },
  _crit: null,
  /** Ids of the tasks on a critical path, over every project (worked out once per change). */
  criticalSet() {
    if (app._crit && app._crit.rev === app.store.rev) return app._crit.set;
    const set = new Set();
    for (const p of app.state.projects) for (const id of criticalPath(app.index, p.id).critical) if (!app.index.done(app.index.task(id))) set.add(id);
    app._crit = { rev: app.store.rev, set };
    return set;
  },
  /** The query the scope stands for, before what is typed in the filter box. */
  scopeQuery() {
    const q = emptyQuery();
    if (app.scope.kind === 'my') q.assignees = ['me'];
    else if (app.scope.kind === 'project') q.projects = [app.scope.id];
    else if (app.scope.kind === 'filter') { const f = app.state.filters.find((x) => x.id === app.scope.id); if (f) Object.assign(q, f.query); }
    return q;
  },
  /**
   * The tasks the current view should show. `state` is 'open', 'done' or 'all';
   * typed "is:done" or "is:all" in the filter box wins.
   */
  tasks(state = 'all') {
    const q = app.scopeQuery();
    if (app.scope.kind !== 'filter') q.state = state;
    else if (state === 'all' && q.state === 'open' && !app.prefs.showDone) q.state = 'open';
    const base = compileQuery(app.index, q, app.ctx());
    const typed = app.filterText ? compileQuery(app.index, { ...emptyQuery(), state: 'all', text: app.filterText }, app.ctx()) : null;
    const archived = new Set(app.state.projects.filter((p) => p.state === 'archived').map((p) => p.id));
    return app.index.live.filter((t) => base(t) && (!typed || typed(t)) && (app.scope.kind === 'project' || !archived.has(t.projectId)));
  },
  /** Make a change to the workspace. Shows a message instead of breaking when it cannot be done. */
  commit(label, fn) {
    try { return app.store.commit(label, fn); } catch (err) { app.toast(err.message || String(err), { error: true }); return undefined; }
  },
  // filled in by main.js
  render() {}, toast() {}, openTask() {}, setScope() {}, setView() {}, run() {},
};
