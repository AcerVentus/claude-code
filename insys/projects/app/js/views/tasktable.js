// The table of tasks at the left of the Gantt charts: which rows it shows, what a cell reads,
// and what typing, the caret and the right mouse button do.
import { app, isUserError } from '../app.js';
import { Grid } from '../grid.js';
import { TASK_FIELDS, visibleTasks } from '../fields.js';
import * as ops from '../core/ops.js';
import { showMenu } from '../ui.js';

/** Fields that the Delete key empties. */
const CLEARABLE = new Set(['predecessors', 'successors', 'resources', 'deadline', 'constraintDate', 'notes', 'start', 'finish', 'actualStart', 'actualFinish', 'wbs', 'code']);

/** The columns of a table as the grid wants them, with the widths the user dragged them to. */
export function gridColumns(table, fields) {
  const widths = app.prefs.widths[table] || {};
  return app.columns(table).filter((id) => fields[id]).map((id) => {
    const f = fields[id];
    return { id, title: f.title, head: f.head, align: f.align, fixed: f.fixed, tree: f.tree, edit: f.edit, width: widths[id] || f.width };
  });
}
export function storeWidth(table, id, width, done) {
  (app.prefs.widths[table] ||= {})[id] = width;
  if (done) app.savePrefs();
}

/**
 * @param {HTMLElement} host
 * @param {object} o   table: name of the column set ('gantt', 'tracking'); headerHeight; onSelect()
 */
export function makeTaskTable(host, o) {
  const state = { rows: [], place: new Map() };
  const refresh = () => {
    const c = app.ctx();
    state.rows = visibleTasks(c, { filter: app.filter, text: app.filterText });
    state.place = new Map(state.rows.map((i, k) => [c.doc.tasks[i].id, k]));
  };
  refresh();
  const grid = new Grid(host, {
    label: 'Tasks', headerHeight: o.headerHeight, rowHeight: o.rowHeight || 28, extra: 30, selection: app.sel,
    columns: () => gridColumns(o.table, TASK_FIELDS),
    count: () => state.rows.length,
    key: (k) => app.doc.tasks[state.rows[k]].id,
    indexOf: (id) => state.place.get(id) ?? -1,
    cell(k, col) {
      const c = app.ctx(), i = state.rows[k], f = TASK_FIELDS[col.id], t = c.doc.tasks[i];
      const cell = { text: f.get(c, i) };
      if (f.icons) cell.icons = f.icons(c, i);
      if (f.tone) cell.cls = f.tone(c, i);
      if (f.tree) { cell.indent = t.level; cell.caret = c.o.summary[i] ? (t.collapsed ? 'closed' : 'open') : null; }
      return cell;
    },
    rowClass(k) {
      const c = app.ctx(), i = state.rows[k], r = c.sched.rows[i];
      return `${c.o.summary[i] ? 'summary' : ''}${app.prefs.critical && r.critical && r.actualFinish == null && !c.o.summary[i] ? ' crit' : ''}${r.actualFinish != null ? ' done' : ''}`;
    },
    editable(k, col) {
      if (k >= state.rows.length) return col.id === 'name';
      const f = TASK_FIELDS[col.id];
      return !!f.set && (!f.can || f.can(app.ctx(), state.rows[k]));
    },
    editOptions(k, col) { const c = app.ctx(), f = TASK_FIELDS[col.id]; return { options: f.options(c, state.rows[k]), value: f.value(c, state.rows[k]) }; },
    commit(k, col, value) {
      const c = app.ctx();
      if (k >= state.rows.length) {
        const name = String(value).trim();
        if (!name) return true;
        let id = null;
        const ok = app.commit('Add task', (d) => { id = ops.addTask(d, { name }); });
        if (ok !== undefined && id) { app.sel.rows = new Set([id]); app.sel.active = id; }
        return ok !== undefined;
      }
      const i = state.rows[k], f = TASK_FIELDS[col.id], id = c.doc.tasks[i].id;
      let patch;
      try { patch = f.set(c, i, value); } catch (err) { if (!isUserError(err)) throw err; app.toast(err.message, { error: true }); return false; }
      return app.commit(`Change ${f.title.toLowerCase()}`, (d) => ops.setTask(d, id, patch)) !== undefined;
    },
    onSelect: () => { if (o.onSelect) o.onSelect(); app.status(); },
    onOpen: () => app.run('task-info'),
    onCaret(k) {
      // which summaries are closed is kept with the project but is not a change to undo
      const t = app.doc.tasks[state.rows[k]];
      t.collapsed = !t.collapsed;
      app.render();
    },
    onDelete() {
      const colId = grid.cur.col;
      if (!app.sel.rows.size) return;
      if (colId === 'name' || app.sel.rows.size > 1) { app.run('delete-task'); return; }
      if (!CLEARABLE.has(colId)) return;
      const c = app.ctx(), k = grid.cur.k;
      if (k >= state.rows.length) return;
      const f = TASK_FIELDS[colId], i = state.rows[k];
      if (f.can && !f.can(c, i)) return;
      grid.o.commit(k, { id: colId }, '');
    },
    onContext(k, col, e) {
      const has = k < state.rows.length;
      showMenu({ x: e.clientX, y: e.clientY }, [
        { label: 'Task information…', fn: () => app.run('task-info'), disabled: !has, hint: 'Shift+F2' },
        { label: 'Assign resources…', fn: () => app.run('assign'), disabled: !has },
        '-',
        { label: 'New task above', fn: () => app.run('new-task'), hint: 'Insert' },
        { label: 'New milestone above', fn: () => app.run('new-milestone') },
        { label: 'Delete', fn: () => app.run('delete-task'), disabled: !has },
        '-',
        { label: 'Indent', fn: () => app.run('indent'), disabled: !has },
        { label: 'Outdent', fn: () => app.run('outdent'), disabled: !has },
        { label: 'Move up', fn: () => app.run('move-up'), disabled: !has },
        { label: 'Move down', fn: () => app.run('move-down'), disabled: !has },
        '-',
        { label: 'Link the selected tasks', fn: () => app.run('link'), disabled: app.sel.rows.size < 2, hint: 'Ctrl+L' },
        { label: 'Remove their links', fn: () => app.run('unlink'), disabled: !has },
        '-',
        { label: 'Mark 100% complete', fn: () => app.run('pct-100'), disabled: !has },
        { label: 'Mark 50% complete', fn: () => app.run('pct-50'), disabled: !has },
        { label: 'Mark as not started', fn: () => app.run('pct-0'), disabled: !has },
        '-',
        { label: 'Scroll the chart to this task', fn: () => app.run('scroll-to-task'), disabled: !has },
      ]);
    },
    onResize: (id, width, done) => storeWidth(o.table, id, width, done),
    onHeader: () => app.run('columns'),
  });
  return {
    grid,
    get rows() { return state.rows; },
    /** The row of the table a task sits in, or -1 when it is not shown. */
    place: (id) => state.place.get(id) ?? -1,
    update() { refresh(); grid.render(); },
    destroy() { grid.destroy(); },
  };
}
