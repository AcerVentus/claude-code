// The one shared object every part of the window works with: the open project, what is on
// screen, and the settings of this computer. main.js fills in the rest.
import { nowMoment, parseMoment } from './core/time.js';
import { formatDate, formatMoney } from './core/datefmt.js';
import { formatDuration } from './core/duration.js';
import { outline } from './core/outline.js';
import { earnedValue } from './core/cost.js';
import { OpError } from './core/ops.js';
import { CycleError } from './core/schedule.js';
import { CalendarError } from './core/calendar.js';

/** True for an error that says the change cannot be made (as against a fault in the app). */
export const isUserError = (err) => err instanceof OpError || err instanceof CycleError || err instanceof CalendarError;

const PREFS_KEY = 'insys-projects-prefs';
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; } };

/** The views, in the order of the rail. `kind` says what the rows are, which decides the tools on the bar. */
export const VIEWS = {
  gantt: { title: 'Gantt chart', kind: 'tasks', time: true, chart: true },
  tracking: { title: 'Tracking Gantt', kind: 'tasks', time: true, chart: true },
  network: { title: 'Network diagram', kind: 'tasks', time: false, chart: true, zoom: true },
  'task-usage': { title: 'Task usage', kind: 'tasks', time: true },
  resources: { title: 'Resource sheet', kind: 'resources' },
  'resource-usage': { title: 'Resource usage', kind: 'resources', time: true },
  graph: { title: 'Resource graph', kind: 'resources', time: true },
  reports: { title: 'Reports', kind: 'none' },
};

export const DEFAULT_COLUMNS = {
  gantt: ['id', 'info', 'name', 'duration', 'start', 'finish', 'predecessors', 'resources'],
  tracking: ['id', 'info', 'name', 'percent', 'start', 'finish', 'baselineStart', 'baselineFinish', 'finishVar'],
  resources: ['id', 'info', 'name', 'type', 'initials', 'group', 'max', 'rate', 'perUse', 'accrual', 'calendar', 'work', 'cost'],
};

const newSelection = () => ({ rows: new Set(), active: null, col: 'name', anchor: null });

export const app = {
  store: null,            // core/store.js Store, or null while the start card is showing
  path: null,             // where the project file is (desktop app)
  fileName: null,         // its name, when it has been saved or opened
  foreign: null,          // 'mspdi' or 'xer' when the project came from another program's file and has not been saved as .isproj
  view: 'gantt',
  viewObj: null,
  sel: newSelection(),    // tasks
  resSel: newSelection(), // resources
  filter: 'all',
  filterText: '',
  now: nowMoment(),
  prefs: {
    theme: 'system', dateStyle: 'dmy', showTime: false,
    zoom: { gantt: 2, tracking: 2 }, split: { gantt: 637, tracking: 639 }, columns: {}, widths: {},
    critical: true, slack: false, links: true, barText: true, baseline: 0,
    usageScale: 'week', usageShow: 'work', networkZoom: 1, report: 'overview', graphResource: null,
    ...loadPrefs(),
  },
  savePrefs() { try { localStorage.setItem(PREFS_KEY, JSON.stringify(app.prefs)); } catch { /* private mode */ } },
  resetSelection() { app.sel = newSelection(); app.resSel = newSelection(); },
  get doc() { return app.store.doc; },
  get sched() { return app.store.sched; },
  get fig() { return app.store.fig; },
  get S() { return app.store.doc.settings; },
  columns(table) { const c = app.prefs.columns[table]; return Array.isArray(c) && c.length ? c : DEFAULT_COLUMNS[table]; },

  _ctx: null,
  /** Everything the tables need to show a row, worked out once per change. */
  ctx() {
    const st = app.store;
    if (app._ctx && app._ctx.store === st && app._ctx.changes === st.changes && app._ctx.prefs === app.prefsStamp) return app._ctx;
    const doc = st.doc, sched = st.sched, fig = st.fig, S = doc.settings;
    const dateOpts = { style: app.prefs.dateStyle, time: app.prefs.showTime };
    let ev = null;
    const c = {
      store: st, changes: st.changes, prefs: app.prefsStamp, doc, sched, fig, S, o: sched.outline,
      rowOf: sched.outline.index, baseline: app.prefs.baseline || 0, style: app.prefs.dateStyle, now: app.now,
      date: (m) => formatDate(m, dateOpts),
      stamp: (text) => formatDate(parseMoment(text), dateOpts),
      money: (n) => formatMoney(n, S.currency),
      dur: (minutes, unit = 'd', opts) => formatDuration(minutes, unit, S, opts),
      /** The date earned value is measured at: the status date, or today. */
      status: parseMoment(S.statusDate) ?? app.now,
      ev: () => ev || (ev = earnedValue(doc, sched, fig, parseMoment(S.statusDate) ?? app.now, app.prefs.baseline || 0)),
      resById: new Map(doc.resources.map((r) => [r.id, r])),
      calById: new Map(doc.calendars.map((cal) => [cal.id, cal])),
    };
    app._ctx = c;
    return c;
  },
  prefsStamp: 0,
  /** A setting that changes how rows read (date style, baseline) was changed. */
  prefsChanged() { app.prefsStamp++; app.savePrefs(); },

  /** Make a change to the project. Shows a message instead of breaking when it cannot be done. */
  commit(label, fn) {
    try {
      const result = app.store.commit(label, fn);
      if (Array.isArray(result) && result.length && typeof result[0] === 'string') app.toast(result.join(' '), { ms: 7000 });
      return result === undefined ? true : result;
    } catch (err) {
      if (!isUserError(err)) throw err;
      app.toast(err.message || String(err), { error: true });
      return undefined;
    }
  },
  outline() { return outline(app.doc.tasks); },
  // filled in by main.js
  render() {}, toast() {}, run() {}, setView() {}, notice() {}, status() {},
};
