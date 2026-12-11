// The resource sheet: one row for each person, crew, material and cost, edited like a table.
import { app, isUserError } from '../app.js';
import { h, showMenu } from '../ui.js';
import { Grid } from '../grid.js';
import { RESOURCE_FIELDS } from '../fields.js';
import * as ops from '../core/ops.js';
import { gridColumns, storeWidth } from './tasktable.js';

export function resourceSheetView() {
  let el, grid;
  const place = () => new Map(app.doc.resources.map((r, k) => [r.id, k]));
  let where = new Map();
  return {
    table: 'resources',
    mount(host) {
      el = h('div', { class: 'sheet' });
      host.append(el);
      where = place();
      grid = new Grid(el, {
        label: 'Resources', headerHeight: 34, extra: 30, selection: app.resSel,
        columns: () => gridColumns('resources', RESOURCE_FIELDS),
        count: () => app.doc.resources.length,
        key: (k) => app.doc.resources[k].id,
        indexOf: (id) => where.get(id) ?? -1,
        cell(k, col) {
          const c = app.ctx(), f = RESOURCE_FIELDS[col.id];
          const cell = { text: f.get(c, k) };
          if (f.icons) cell.icons = f.icons(c, k);
          if (f.tone) cell.cls = f.tone(c, k);
          return cell;
        },
        rowClass: (k) => (app.ctx().fig.resources.get(app.doc.resources[k].id).overallocated ? 'over' : ''),
        editable(k, col) {
          if (k >= app.doc.resources.length) return col.id === 'name';
          const f = RESOURCE_FIELDS[col.id];
          return !!f.set && (!f.can || f.can(app.ctx(), k));
        },
        editOptions(k, col) { const c = app.ctx(), f = RESOURCE_FIELDS[col.id]; return { options: f.options(c, k), value: f.value(c, k) }; },
        commit(k, col, value) {
          const c = app.ctx();
          if (k >= c.doc.resources.length) {
            const name = String(value).trim();
            if (!name) return true;
            let id = null;
            const ok = app.commit('Add resource', (d) => { id = ops.addResource(d, { name }); });
            if (ok !== undefined && id) { app.resSel.rows = new Set([id]); app.resSel.active = id; }
            return ok !== undefined;
          }
          const f = RESOURCE_FIELDS[col.id], id = c.doc.resources[k].id;
          let patch;
          try { patch = f.set(c, k, value); } catch (err) { if (!isUserError(err)) throw err; app.toast(err.message, { error: true }); return false; }
          return app.commit(`Change ${f.title.toLowerCase()}`, (d) => { ops.setResource(d, id, patch); }) !== undefined;
        },
        onSelect: () => app.status(),
        onOpen: () => app.run('resource-info'),
        onDelete() { if (app.resSel.rows.size && (grid.cur.col === 'name' || app.resSel.rows.size > 1)) app.run('delete-resource'); },
        onContext(k, col, e) {
          const has = k < app.doc.resources.length;
          showMenu({ x: e.clientX, y: e.clientY }, [
            { label: 'Resource information…', fn: () => app.run('resource-info'), disabled: !has },
            { label: 'Change its calendar…', fn: () => app.run('calendars'), disabled: !has },
            '-',
            { label: 'New resource above', fn: () => app.run('new-resource') },
            { label: 'Delete', fn: () => app.run('delete-resource'), disabled: !has },
            '-',
            { label: 'Show its tasks in the Gantt chart', disabled: !has, fn: () => { app.filter = `res:${app.doc.resources[k].id}`; app.setView('gantt'); app.render(); } },
          ]);
        },
        onResize: (id, width, done) => storeWidth('resources', id, width, done),
        onHeader: () => app.run('columns'),
      });
    },
    update() { where = place(); grid.render(); },
    destroy() { grid.destroy(); el.remove(); },
    focus() { grid.focus(); },
    grid: () => grid,
  };
}
