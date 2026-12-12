// The dialogs: what is known about a task, a link, a resource and the project; calendars;
// baselines; progress; leveling; which columns to show.
import { app, isUserError, DEFAULT_COLUMNS } from './app.js';
import { h, dialog, toast, busy } from './ui.js';
import { applyIcons } from './icons.js';
import { DAY, dayOf, parseMoment, iso, isoDay, clock, parseClock } from './core/time.js';
import { formatDate, parsePercent, parseMoney, formatNumber, formatPercent, DAYS_LONG } from './core/datefmt.js';
import { parseDuration, formatDuration, formatWork, parseWork } from './core/duration.js';
import { CONSTRAINTS, TASK_TYPES, ACCRUALS, RESOURCE_TYPES, BASELINES, newId } from './core/model.js';
import * as ops from './core/ops.js';
import { level, applyLeveling } from './core/level.js';
import { TASK_FIELDS, TASK_FIELD_GROUPS, RESOURCE_FIELDS, RESOURCE_FIELD_GROUPS } from './fields.js';

// ---- small builders ---------------------------------------------------------------------------
const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', { class: 'hint' }, hint) : null);
function text(value, attrs = {}) {
  const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: false, ...attrs });
  input.value = value ?? '';
  return input;
}
/** A date box. With "show the time of day" on it also takes a time. Holds "" when empty. */
function dateBox(stamp, attrs = {}) {
  const withTime = !!app.prefs.showTime;
  const input = h('input', { type: withTime ? 'datetime-local' : 'date', ...attrs });
  input.value = stamp ? (withTime ? String(stamp).slice(0, 16) : String(stamp).slice(0, 10)) : '';
  input.dataset.was = input.value;
  return input;
}
const changed = (input) => input.value !== input.dataset.was;
function select(options, value, attrs = {}) {
  return h('select', attrs, options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
}
function check(label, on, attrs = {}) {
  const input = h('input', { type: 'checkbox', checked: !!on, ...attrs });
  const el = h('label', { class: 'field inline' }, input, h('span', { class: 'checklabel' }, label));
  el.input = input;
  return el;
}
const pairs = (table) => Object.entries(table).map(([value, label]) => ({ value, label }));
const row2 = (...cells) => h('div', { class: 'row2' }, cells);
/** Tabs inside a dialog: [{ id, label, pane }]. */
function tabset(defs, active) {
  const buttons = defs.map((d) => h('button', { type: 'button', dataset: { tab: d.id }, onclick: () => show(d.id) }, d.label));
  const el = h('div', { class: 'tabset' }, h('div', { class: 'seg', role: 'tablist' }, buttons), defs.map((d) => { d.pane.classList.add('pane'); d.pane.dataset.pane = d.id; return d.pane; }));
  function show(id) {
    for (const b of buttons) b.classList.toggle('on', b.dataset.tab === id);
    for (const d of defs) d.pane.hidden = d.id !== id;
  }
  show(defs.some((d) => d.id === active) ? active : defs[0].id);
  return el;
}
/** Run a change from a dialog's OK button: false keeps the dialog open when the change is refused. */
function attempt(label, fn) {
  try { return app.commit(label, fn) !== undefined; } catch (err) { if (!isUserError(err)) throw err; toast(err.message, { error: true }); return false; }
}
const refuse = (message, input) => { toast(message, { error: true }); if (input) input.focus(); return false; };

const lagText = (l, S) => (l.lagPercent ? `${formatNumber(l.lagPercent)}%` : l.lag ? `${l.lag < 0 ? '-' : ''}${formatDuration(Math.abs(l.lag), l.lagUnit || 'd', S, { elapsed: !!l.lagElapsed, short: true })}` : '');
/** "2d", "-1d", "3ed", "50%" to the lag fields of a link, or null. */
function parseLag(value, S) {
  const s = String(value ?? '').trim();
  if (!s || s === '0') return { lag: 0, lagUnit: 'd', lagElapsed: false, lagPercent: null };
  const pct = /^([+-]?\d+(?:[.,]\d+)?)\s*%$/.exec(s);
  if (pct) return { lag: 0, lagUnit: 'd', lagElapsed: false, lagPercent: Number(pct[1].replace(',', '.')) };
  const d = parseDuration(s, S);
  return d ? { lag: d.minutes, lagUnit: d.unit, lagElapsed: d.elapsed, lagPercent: null } : null;
}
const LINK_TYPES = [{ value: 'FS', label: 'Finish to start (FS)' }, { value: 'SS', label: 'Start to start (SS)' }, { value: 'FF', label: 'Finish to finish (FF)' }, { value: 'SF', label: 'Start to finish (SF)' }];

// ---- a task -------------------------------------------------------------------------------------
export async function taskInfo(id, tab = 'general') {
  const c = app.ctx(), i = c.rowOf.get(id);
  if (i == null) return;
  const t = c.doc.tasks[i], r = c.sched.rows[i], f = c.fig.rows[i], summary = c.o.summary[i], S = c.S;
  const off = summary ? { disabled: true, title: 'A summary task takes this from the tasks under it' } : {};
  const when = { style: c.style, time: true };

  // general
  const name = text(t.name);
  const durWas = summary ? c.dur(r.duration) : c.dur(t.duration, t.unit, { elapsed: t.elapsed });
  const duration = text(durWas, off);
  const estimated = check('This is an estimate', t.estimated, off);
  const pctWas = String(Math.round(f.percent));
  const percent = text(pctWas, { inputMode: 'numeric' });
  const priority = text(String(t.priority ?? 500), { inputMode: 'numeric' });
  const milestone = check('Show as a milestone', t.milestone || (!summary && t.duration === 0), off);
  const manual = check('Placed by hand: links and constraints do not move it', t.manual, off);
  const manualStart = dateBox(t.manualStart, off);
  const facts = h('table', { class: 'kv' },
    h('tr', {}, h('td', {}, 'Start'), h('td', {}, formatDate(r.start, when))),
    h('tr', {}, h('td', {}, 'Finish'), h('td', {}, formatDate(r.finish, when))),
    h('tr', {}, h('td', {}, 'Slack'), h('td', {}, r.actualFinish != null ? 'Finished' : r.critical ? 'None: this task is critical' : `${c.dur(r.totalSlack)} in all, ${c.dur(r.freeSlack)} before the next task moves`)),
    h('tr', {}, h('td', {}, 'Work and cost'), h('td', {}, `${formatWork(f.work)}, ${c.money(f.cost)}`)));
  const general = h('div', {}, field('Name', name), row2(field('Duration', duration, 'Such as 5d, 2w, 4h, or 3ed for days round the clock'), field('Percent complete', percent)), row2(estimated, milestone), row2(field('Priority (0 to 1000)', priority, '1000 is never delayed by leveling'), field('Start, when placed by hand', manualStart)), manual, h('h3', {}, 'As scheduled'), facts);

  // predecessors
  const others = c.doc.tasks.map((x, k) => ({ value: x.id, label: `${k + 1}  ${x.name || '(no name)'}` })).filter((o) => o.value !== id);
  const linkRows = [];
  const linkBody = h('tbody');
  function addLinkRow(l) {
    const row = { id: l ? l.id : null, task: select(others, l ? l.from : (others[0] || {}).value, { 'aria-label': 'Task' }), type: select(LINK_TYPES, l ? l.type : 'FS', { 'aria-label': 'Type' }), lag: text(l ? lagText(l, S) : '', { 'aria-label': 'Lag', placeholder: '0d' }) };
    row.el = h('tr', {}, h('td', {}, row.task), h('td', {}, row.type), h('td', {}, row.lag), h('td', {}, h('button', { type: 'button', class: 'mini', title: 'Remove this link', 'aria-label': 'Remove this link', dataset: { icon: 'close' }, onclick: () => { linkRows.splice(linkRows.indexOf(row), 1); row.el.remove(); } })));
    applyIcons(row.el);
    linkRows.push(row);
    linkBody.append(row.el);
    return row;
  }
  const into = c.doc.links.filter((l) => l.to === id).sort((a, b) => c.rowOf.get(a.from) - c.rowOf.get(b.from));
  for (const l of into) addLinkRow(l);
  const addLinkBtn = h('button', { type: 'button', id: 'tiAddLink', disabled: !others.length, onclick: () => { addLinkRow(null); } }, 'Add a predecessor');
  const preds = h('div', {}, h('p', {}, 'This task waits for the tasks listed here. Lag is time added after the link: 2d, -1d for an overlap, 3ed for days round the clock, or 50% of the earlier task.'),
    h('table', { class: 'edit', id: 'tiLinks' }, h('thead', {}, h('tr', {}, h('th', {}, 'Task'), h('th', {}, 'Type'), h('th', {}, 'Lag'), h('th', {}))), linkBody), addLinkBtn);

  // resources
  const resOptions = c.doc.resources.map((x) => ({ value: x.id, label: x.name }));
  const assignRows = [];
  const assignBody = h('tbody');
  const amountText = (res, a) => (res.type === 'work' ? formatPercent(a.units) : res.type === 'material' ? formatNumber(a.units) : c.money(a.cost));
  function addAssignRow(a) {
    const res0 = a ? c.resById.get(a.resource) : c.doc.resources.find((x) => !assignRows.some((q) => q.res.value === x.id)) || c.doc.resources[0];
    const row = { id: a ? a.id : null, res: select(resOptions, res0.id, { 'aria-label': 'Resource', disabled: !!a }), amount: text(a ? amountText(res0, a) : res0.type === 'work' ? '100%' : res0.type === 'material' ? '1' : `${S.currency}0`, { 'aria-label': 'Units or amount' }), work: text(a && res0.type === 'work' ? formatWork(c.fig.assignments.get(a.id) ? c.fig.assignments.get(a.id).work : a.work) : '', { 'aria-label': 'Work', placeholder: res0.type === 'work' ? 'from the duration' : '', disabled: res0.type !== 'work' }) };
    row.amount.dataset.was = row.amount.value; row.work.dataset.was = row.work.value;
    row.res.addEventListener('change', () => { const res = c.resById.get(row.res.value); row.amount.value = res.type === 'work' ? '100%' : res.type === 'material' ? '1' : `${S.currency}0`; row.work.disabled = res.type !== 'work'; row.work.value = ''; });
    row.el = h('tr', {}, h('td', {}, row.res), h('td', {}, row.amount), h('td', {}, row.work), h('td', {}, h('button', { type: 'button', class: 'mini', title: 'Take this resource off the task', 'aria-label': 'Take this resource off the task', dataset: { icon: 'close' }, onclick: () => { assignRows.splice(assignRows.indexOf(row), 1); row.el.remove(); } })));
    applyIcons(row.el);
    assignRows.push(row);
    assignBody.append(row.el);
  }
  for (const a of c.doc.assignments.filter((x) => x.task === id && c.resById.has(x.resource))) addAssignRow(a);
  const typeSel = select(pairs(TASK_TYPES), t.type, off);
  const effort = check('Effort driven: more people shorten the task', t.effort, off);
  const resources = summary
    ? h('div', {}, h('p', {}, 'Resources go on the tasks under a summary, not on the summary itself.'))
    : h('div', {}, h('p', {}, c.doc.resources.length ? 'Units are a share of a person\'s time (100% is full time), an amount of a material, or a sum of money for a cost.' : 'This project has no resources yet. Add them in the Resource sheet, or type names in the Resources column of the table.'),
      h('table', { class: 'edit', id: 'tiAssign' }, h('thead', {}, h('tr', {}, h('th', {}, 'Resource'), h('th', {}, 'Units or amount'), h('th', {}, 'Work'), h('th', {}))), assignBody),
      h('button', { type: 'button', id: 'tiAddRes', disabled: !c.doc.resources.length, onclick: () => { addAssignRow(null); } }, 'Add a resource'),
      row2(field('When people are added or the duration changes, keep', typeSel), effort));

  // advanced
  const constraint = select(pairs(CONSTRAINTS), t.constraint, off);
  const constraintDate = dateBox(t.constraintDate, off);
  const syncConstraint = () => { constraintDate.disabled = summary || constraint.value === 'asap' || constraint.value === 'alap'; };
  constraint.addEventListener('change', syncConstraint); syncConstraint();
  const deadline = dateBox(t.deadline, off);
  const calendar = select([{ value: '', label: 'None: the project\'s calendar' }, ...c.doc.calendars.map((cal) => ({ value: cal.id, label: cal.name }))], t.calendar || '', off);
  const ignoreRes = check('Ignore the calendars of the people on it', t.ignoreResCal, off);
  const wbs = text(t.wbs || '', { placeholder: c.o.wbs[i] });
  const code = text(t.code || '');
  const fixedCost = text(formatNumber(t.fixedCost || 0, 2, true));
  const fixedAccrual = select(pairs(ACCRUALS), t.fixedAccrual || 'end');
  const actualStart = dateBox(t.actualStart, off), actualFinish = dateBox(t.actualFinish, off), resume = dateBox(t.resume, off);
  const advanced = h('div', {}, row2(field('Constraint', constraint), field('Constraint date', constraintDate)), row2(field('Deadline', deadline, 'A mark on the chart; it does not move the task'), field('WBS code', wbs)),
    row2(field('Activity ID', code, 'The ID this task has in Primavera files'), h('div', {})),
    row2(field('Task calendar', calendar), ignoreRes), row2(field(`Fixed cost (${S.currency})`, fixedCost), field('Fixed cost falls due', fixedAccrual)),
    h('h3', {}, 'What has happened'), row2(field('Actual start', actualStart), field('Actual finish', actualFinish)), row2(field('Work stopped; take it up again on', resume), h('span')));

  // notes
  const notes = h('textarea', { id: 'tiNotes', 'aria-label': 'Notes' });
  notes.value = t.notes || '';
  const notesPane = h('div', {}, notes);

  const content = tabset([{ id: 'general', label: 'General', pane: general }, { id: 'predecessors', label: 'Predecessors', pane: preds }, { id: 'resources', label: 'Resources', pane: resources }, { id: 'advanced', label: 'Advanced', pane: advanced }, { id: 'notes', label: 'Notes', pane: notesPane }], tab);
  await dialog({
    title: `Task ${i + 1}: ${t.name || '(no name)'}`, wide: true, content,
    onOpen: (box) => { box.classList.add('taskinfo'); },
    buttons: [{ label: 'Cancel', value: false }, {
      label: 'OK', value: true, primary: true,
      validate: () => {
        const patch = {};
        if (name.value !== t.name) patch.name = name.value;
        if (!summary) {
          if (typeSel.value !== t.type) patch.type = typeSel.value;
          if (effort.input.checked !== !!t.effort) patch.effort = effort.input.checked;
          if (duration.value.trim() !== durWas || estimated.input.checked !== !!t.estimated) {
            const d = parseDuration(duration.value, S);
            if (!d) return refuse('A duration looks like "5d", "2w", "4h", or "3ed" for days round the clock.', duration);
            patch.duration = { ...d, estimated: d.estimated || estimated.input.checked };
          }
          const wasMile = t.milestone || t.duration === 0;
          if (milestone.input.checked !== wasMile) patch.milestone = milestone.input.checked;
          if (constraint.value !== t.constraint) patch.constraint = constraint.value;
          if (changed(constraintDate) && !constraintDate.disabled) patch.constraintDate = constraintDate.value;
          if (changed(deadline)) patch.deadline = deadline.value;
          if ((calendar.value || null) !== (t.calendar || null)) patch.calendar = calendar.value || null;
          if (ignoreRes.input.checked !== !!t.ignoreResCal) patch.ignoreResCal = ignoreRes.input.checked;
          if (manual.input.checked !== !!t.manual) patch.manual = manual.input.checked;
          if (changed(manualStart) && (manual.input.checked || manualStart.value)) { patch.manual = true; patch.manualStart = manualStart.value; }
        }
        if (percent.value.trim() !== pctWas) {
          const p = parsePercent(percent.value);
          if (p == null) return refuse('Percent complete is a number from 0 to 100.', percent);
          patch.percent = p * 100;
        }
        if (!summary) {
          if (changed(actualStart)) patch.actualStart = actualStart.value;
          if (changed(actualFinish)) patch.actualFinish = actualFinish.value;
          if (changed(resume)) patch.resume = resume.value;
        }
        if (priority.value.trim() !== String(t.priority ?? 500)) patch.priority = Number(priority.value);
        if ((wbs.value.trim() || null) !== (t.wbs || null)) patch.wbs = wbs.value;
        if (code.value.trim() !== (t.code || '')) patch.code = code.value;
        const fixed = parseMoney(fixedCost.value || '0');
        if (fixed == null) return refuse('The fixed cost is not an amount of money.', fixedCost);
        if (Math.abs(fixed - (t.fixedCost || 0)) > 1e-9) patch.fixedCost = fixed;
        if (fixedAccrual.value !== (t.fixedAccrual || 'end')) patch.fixedAccrual = fixedAccrual.value;
        if (notes.value !== (t.notes || '')) patch.notes = notes.value;
        // links
        const links = [];
        for (const row of linkRows) {
          const lag = parseLag(row.lag.value, S);
          if (!lag) return refuse('A lag looks like "2d", "-1d", "3ed" or "50%".', row.lag);
          if (links.some((x) => x.from === row.task.value)) return refuse('A task is listed twice among the predecessors.', row.task);
          links.push({ id: row.id, from: row.task.value, type: row.type.value, ...lag });
        }
        // assignments
        const assigns = [];
        for (const row of assignRows) {
          const res = c.resById.get(row.res.value);
          if (assigns.some((x) => x.resource === res.id)) return refuse(`${res.name} is listed twice.`, row.res);
          const entry = { id: row.id, resource: res.id, type: res.type };
          if (!row.id || row.amount.value !== row.amount.dataset.was) {
            if (res.type === 'work') { const u = parsePercent(row.amount.value); if (u == null || !(u > 0)) return refuse('Units are a share of the person\'s time, such as 100% or 50%.', row.amount); entry.units = u; }
            else if (res.type === 'material') { const n = Number(row.amount.value.replace(',', '.')); if (!Number.isFinite(n) || n < 0) return refuse('The amount of a material is a number.', row.amount); entry.units = n; }
            else { const n = parseMoney(row.amount.value); if (n == null || n < 0) return refuse('That is not an amount of money.', row.amount); entry.cost = n; }
          }
          if (res.type === 'work' && row.work.value.trim() && row.work.value !== row.work.dataset.was) { const w = parseWork(row.work.value, S); if (w == null) return refuse('Work is a number of hours, such as "40h".', row.work); entry.work = w; }
          assigns.push(entry);
        }
        return attempt('Change task', (d) => {
          const said = Object.keys(patch).length ? ops.setTask(d, id, patch) : [];
          const keep = new Set(links.filter((l) => l.id).map((l) => l.id));
          for (const l of d.links.filter((x) => x.to === id)) if (!keep.has(l.id)) ops.removeLink(d, l.id);
          for (const l of links) {
            const { id: lid, ...rest } = l;
            if (!lid) { ops.addLink(d, { ...rest, to: id }); continue; }
            const was = d.links.find((x) => x.id === lid);
            if (was.from !== rest.from || was.type !== rest.type || was.lag !== rest.lag || (was.lagPercent || null) !== (rest.lagPercent || null) || !!was.lagElapsed !== rest.lagElapsed || (rest.lag && was.lagUnit !== rest.lagUnit)) ops.updateLink(d, lid, rest);
          }
          if (!summary) {
            const kept = new Set(assigns.filter((a) => a.id).map((a) => a.id));
            for (const a of d.assignments.filter((x) => x.task === id)) if (!kept.has(a.id)) ops.unassign(d, a.id);
            for (const a of assigns) {
              let aid = a.id;
              if (!aid) aid = ops.assign(d, id, a.resource, a.type === 'cost' ? { cost: a.cost } : { units: a.units });
              else if (a.units !== undefined) ops.setAssignment(d, aid, { units: a.units });
              else if (a.cost !== undefined) ops.setAssignment(d, aid, { cost: a.cost });
              if (a.work !== undefined) ops.setAssignment(d, aid, { work: a.work });
            }
          }
          return said;
        });
      },
    }],
  });
}

// ---- a link -----------------------------------------------------------------------------------------
export async function linkInfo(linkId) {
  const c = app.ctx(), l = c.doc.links.find((x) => x.id === linkId);
  if (!l) return;
  const a = c.doc.tasks[c.rowOf.get(l.from)], b = c.doc.tasks[c.rowOf.get(l.to)];
  const type = select(LINK_TYPES, l.type), lag = text(lagText(l, c.S), { placeholder: '0d' });
  const result = await dialog({
    title: 'Link between tasks',
    content: h('div', {}, h('table', { class: 'kv' }, h('tr', {}, h('td', {}, 'From'), h('td', {}, `${c.rowOf.get(l.from) + 1}  ${a.name}`)), h('tr', {}, h('td', {}, 'To'), h('td', {}, `${c.rowOf.get(l.to) + 1}  ${b.name}`))),
      field('Type', type), field('Lag', lag, 'Time added after the link: 2d, -1d for an overlap, 3ed for days round the clock, or 50% of the earlier task')),
    buttons: [{ label: 'Delete the link', value: 'delete' }, { label: 'Cancel', value: false }, {
      label: 'OK', value: true, primary: true,
      validate: () => {
        const parsed = parseLag(lag.value, c.S);
        if (!parsed) return refuse('A lag looks like "2d", "-1d", "3ed" or "50%".', lag);
        return attempt('Change link', (d) => { ops.updateLink(d, linkId, { type: type.value, ...parsed }); });
      },
    }],
  });
  if (result === 'delete') app.commit('Delete link', (d) => { ops.removeLink(d, linkId); });
}

// ---- who works on the selected tasks ---------------------------------------------------------------------
export async function assignResources(ids) {
  const c = app.ctx();
  const tasks = ids.filter((id) => !c.o.summary[c.rowOf.get(id)]);
  if (!tasks.length) { toast('Resources go on the tasks under a summary, not on the summary itself.'); return; }
  const rows = [];
  const body = h('tbody');
  function addRow(res, fresh = false) {
    const on = fresh ? [] : tasks.map((id) => c.doc.assignments.find((a) => a.task === id && a.resource === res.id)).filter(Boolean);
    const all = on.length === tasks.length, some = on.length > 0 && !all;
    const box = h('input', { type: 'checkbox', checked: all || fresh, indeterminate: some, 'aria-label': `Assign ${res.name}` });
    const first = on[0];
    const amount = text(res.type === 'work' ? formatPercent(first ? first.units : 1) : res.type === 'material' ? formatNumber(first ? first.units : 1) : formatNumber(first ? first.cost : 0, 2, true), { 'aria-label': `Units for ${res.name}`, class: 'short' });
    amount.dataset.was = amount.value;
    const row = { res, box, amount, fresh, was: all ? 'all' : some ? 'some' : 'none' };
    rows.push(row);
    body.append(h('tr', {}, h('td', {}, box), h('td', {}, res.name), h('td', {}, RESOURCE_TYPES[res.type]), h('td', {}, amount), h('td', { class: 'num' }, res.type === 'cost' ? '' : res.type === 'material' ? c.money(res.rate) : `${c.money(res.rate)}/hr`)));
  }
  for (const res of c.doc.resources) addRow(res);
  const newName = text('', { placeholder: 'Name of a new resource', id: 'asNew', dataset: { enter: '1' } });
  const add = () => {
    const nm = newName.value.trim();
    if (!nm) return;
    if (rows.some((x) => x.res.name.toLowerCase() === nm.toLowerCase())) { toast(`${nm} is already in the list.`); return; }
    addRow({ id: newId('r'), name: nm, type: 'work', rate: 0 }, true);
    newName.value = '';
  };
  newName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  await dialog({
    title: tasks.length === 1 ? `Assign resources to "${c.doc.tasks[c.rowOf.get(tasks[0])].name}"` : `Assign resources to ${tasks.length} tasks`, wide: true,
    content: h('div', {}, h('p', {}, 'Tick who works on the task. Units are a share of a person\'s time, an amount of a material, or a sum of money for a cost.'),
      h('div', { class: 'scrollbox' }, h('table', { class: 'edit', id: 'asList' }, h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, 'Resource'), h('th', {}, 'Type'), h('th', {}, 'Units'), h('th', { class: 'num' }, 'Rate'))), body)),
      h('div', { class: 'addrow' }, newName, h('button', { type: 'button', onclick: add }, 'Add'))),
    buttons: [{ label: 'Cancel', value: false }, {
      label: 'Assign', value: true, primary: true,
      validate: () => {
        const plan = [];
        for (const row of rows) {
          const state = row.box.indeterminate ? 'some' : row.box.checked ? 'all' : 'none';
          const amountChanged = row.amount.value !== row.amount.dataset.was;
          if (state === row.was && !amountChanged && !row.fresh) continue;
          let value = null;
          if (state === 'all') {
            if (row.res.type === 'work') { value = parsePercent(row.amount.value); if (value == null || !(value > 0)) return refuse('Units are a share of the person\'s time, such as 100% or 50%.', row.amount); }
            else if (row.res.type === 'material') { value = Number(row.amount.value.replace(',', '.')); if (!Number.isFinite(value) || value < 0) return refuse('The amount of a material is a number.', row.amount); }
            else { value = parseMoney(row.amount.value); if (value == null || value < 0) return refuse('That is not an amount of money.', row.amount); }
          }
          plan.push({ row, state, value, amountChanged });
        }
        if (!plan.length) return true;
        return attempt('Assign resources', (d) => {
          for (const { row, state, value, amountChanged } of plan) {
            let rid = row.res.id;
            if (row.fresh) { if (state !== 'all') continue; rid = ops.addResource(d, { name: row.res.name }); }
            for (const id of tasks) {
              const a = d.assignments.find((x) => x.task === id && x.resource === rid);
              if (state === 'none') { if (a) ops.unassign(d, a.id); continue; }
              if (state !== 'all') continue;
              if (!a) ops.assign(d, id, rid, row.res.type === 'cost' ? { cost: value } : { units: value });
              else if (amountChanged) ops.setAssignment(d, a.id, row.res.type === 'cost' ? { cost: value } : { units: value });
            }
          }
        });
      },
    }],
  });
}

// ---- a resource --------------------------------------------------------------------------------------
export async function resourceInfo(id) {
  const c = app.ctx(), k = c.doc.resources.findIndex((x) => x.id === id);
  if (k < 0) return;
  const r = c.doc.resources[k], F = RESOURCE_FIELDS;
  const keys = ['name', 'type', 'initials', 'group', 'max', 'rate', 'overtime', 'perUse', 'accrual', 'calendar', 'unitLabel', 'code', 'email'];
  const inputs = {};
  for (const key of keys) {
    const f = F[key];
    inputs[key] = f.edit === 'select' ? select(f.options(c, k), f.value(c, k)) : text(f.get(c, k));
    inputs[key].dataset.was = inputs[key].value;
    if (f.can && !f.can(c, k)) inputs[key].disabled = true;
  }
  const notes = h('textarea', { 'aria-label': 'Notes' });
  notes.value = r.notes || '';
  const on = c.doc.assignments.filter((a) => a.resource === id);
  const fig = c.fig.resources.get(id);
  const pair = (a, b) => row2(field(F[a].title, inputs[a]), b ? field(F[b].title, inputs[b]) : h('span'));
  await dialog({
    title: `Resource ${k + 1}: ${r.name}`, wide: true,
    content: h('div', {}, pair('name', 'type'), pair('initials', 'group'), pair('max', 'calendar'), pair('rate', 'overtime'), pair('perUse', 'accrual'), pair('unitLabel', 'code'), field('Email', inputs.email), field('Notes', notes),
      h('p', {}, `On ${on.length} ${on.length === 1 ? 'task' : 'tasks'}. ${r.type === 'work' ? `${formatWork(fig.work)} of work, ` : ''}${c.money(fig.cost)} in all.${fig.overallocated ? ' Asked for more than its maximum at some time.' : ''}`)),
    buttons: [{ label: 'Cancel', value: false }, {
      label: 'OK', value: true, primary: true,
      validate: () => {
        const patch = {};
        try {
          // the type first: it decides what the other boxes mean
          for (const key of ['type', ...keys.filter((x) => x !== 'type')]) { const inp = inputs[key]; if (!inp.disabled && inp.value !== inp.dataset.was) Object.assign(patch, F[key].set(c, k, inp.value)); }
        } catch (err) { if (!isUserError(err)) throw err; return refuse(err.message); }
        if (notes.value !== (r.notes || '')) patch.notes = notes.value;
        if (!Object.keys(patch).length) return true;
        return attempt('Change resource', (d) => { ops.setResource(d, id, patch); });
      },
    }],
  });
}

// ---- the project --------------------------------------------------------------------------------------
export async function projectInfo() {
  const c = app.ctx(), S = c.S, doc = c.doc;
  const name = text(doc.name), start = dateBox(S.start), statusDate = dateBox(S.statusDate);
  const calendar = select(doc.calendars.map((cal) => ({ value: cal.id, label: cal.name })), S.calendar);
  const currency = text(S.currency, { class: 'short' }), currencyCode = text(S.currencyCode || '', { class: 'short' });
  const hoursDay = text(formatNumber(S.minutesPerDay / 60)), hoursWeek = text(formatNumber(S.minutesPerWeek / 60)), daysMonth = text(formatNumber(S.daysPerMonth));
  const dayStart = h('input', { type: 'time', value: clock(S.dayStart) }), dayEnd = h('input', { type: 'time', value: clock(S.dayEnd % DAY) });
  const weekStart = select([{ value: '1', label: 'Monday' }, { value: '0', label: 'Sunday' }, { value: '6', label: 'Saturday' }], String(S.weekStart));
  const critical = text(formatNumber((S.criticalSlack || 0) / S.minutesPerDay));
  const author = text(S.author), manager = text(S.manager), company = text(S.company);
  const notes = h('textarea', { 'aria-label': 'Notes' });
  notes.value = S.notes || '';
  const when = { style: c.style, time: true };
  const b = doc.baselineInfo[c.baseline];
  const stats = h('table', { class: 'kv' },
    h('tr', {}, h('td', {}, 'Start'), h('td', {}, formatDate(c.sched.start, when))),
    h('tr', {}, h('td', {}, 'Finish'), h('td', {}, formatDate(c.sched.finish, when))),
    h('tr', {}, h('td', {}, 'Length'), h('td', {}, c.dur(c.sched.calendar.work(c.sched.start, c.sched.finish)))),
    h('tr', {}, h('td', {}, 'Tasks'), h('td', {}, `${doc.tasks.length}, ${formatPercent(c.fig.total.percent / 100)} complete`)),
    h('tr', {}, h('td', {}, 'Work'), h('td', {}, `${formatWork(c.fig.total.work)}, of which ${formatWork(c.fig.total.actualWork)} done`)),
    h('tr', {}, h('td', {}, 'Cost'), h('td', {}, `${c.money(c.fig.total.cost)}, of which ${c.money(c.fig.total.actualCost)} spent`)),
    h('tr', {}, h('td', {}, 'Baseline'), h('td', {}, b ? `Saved ${new Date(b.savedAt).toLocaleString()}` : 'None saved')));
  const general = h('div', {}, field('Project name', name), row2(field('Start date', start, 'Tasks without links or constraints start here'), field('Status date', statusDate, 'The date progress is reported up to; empty means today')),
    row2(field('Project calendar', calendar), field('Week starts on', weekStart)), row2(field('Manager', manager), field('Company', company)), field('Author', author));
  const options = h('div', {}, row2(field('Currency symbol', currency), field('Currency code', currencyCode)), row2(field('Hours in a day', hoursDay, 'What "1d" of duration means'), field('Hours in a week', hoursWeek)),
    row2(field('Days in a month', daysMonth), field('Tasks are critical when slack is at most (days)', critical)), row2(field('A day starts at', dayStart, 'The time a date gets when typed without one'), field('A day ends at', dayEnd)));
  const content = tabset([{ id: 'general', label: 'General', pane: general }, { id: 'options', label: 'Units and money', pane: options }, { id: 'stats', label: 'Statistics', pane: h('div', {}, stats) }, { id: 'notes', label: 'Notes', pane: h('div', {}, notes) }], 'general');
  await dialog({
    title: 'Project information', wide: true, content,
    buttons: [{ label: 'Cancel', value: false }, {
      label: 'OK', value: true, primary: true,
      validate: () => {
        const patch = {};
        const number = (input, what) => { const n = Number(String(input.value).replace(',', '.')); if (!Number.isFinite(n)) { refuse(`${what} is a number.`, input); return null; } return n; };
        if (name.value !== doc.name) patch.name = name.value;
        if (changed(start)) patch.start = start.value;
        if (changed(statusDate)) patch.statusDate = statusDate.value;
        if (calendar.value !== S.calendar) patch.calendar = calendar.value;
        if (currency.value !== S.currency) patch.currency = currency.value;
        if (currencyCode.value !== (S.currencyCode || '')) patch.currencyCode = currencyCode.value;
        const hd = number(hoursDay, 'Hours in a day'), hw = number(hoursWeek, 'Hours in a week'), dm = number(daysMonth, 'Days in a month'), cs = number(critical, 'The slack limit');
        if (hd == null || hw == null || dm == null || cs == null) return false;
        if (Math.round(hd * 60) !== S.minutesPerDay) patch.minutesPerDay = Math.round(hd * 60);
        if (Math.round(hw * 60) !== S.minutesPerWeek) patch.minutesPerWeek = Math.round(hw * 60);
        if (dm !== S.daysPerMonth) patch.daysPerMonth = dm;
        const perDay = patch.minutesPerDay || S.minutesPerDay;
        if (Math.round(cs * perDay) !== (S.criticalSlack || 0)) patch.criticalSlack = Math.round(cs * perDay);
        const ds = parseClock(dayStart.value), de = parseClock(dayEnd.value);
        if (ds == null || de == null) return refuse('The start and end of a day are times, such as 08:00 and 17:00.', dayStart);
        if (ds !== S.dayStart) patch.dayStart = ds;
        if ((de || DAY) !== S.dayEnd) patch.dayEnd = de || DAY;
        if (Number(weekStart.value) !== S.weekStart) patch.weekStart = Number(weekStart.value);
        if (author.value !== S.author) patch.author = author.value;
        if (manager.value !== S.manager) patch.manager = manager.value;
        if (company.value !== S.company) patch.company = company.value;
        if (notes.value !== (S.notes || '')) patch.notes = notes.value;
        if (!Object.keys(patch).length) return true;
        return attempt('Change project information', (d) => { ops.setProject(d, patch); });
      },
    }],
  });
}

// ---- calendars ----------------------------------------------------------------------------------------
const hoursText = (hours) => hours.map(([a, b]) => `${clock(a)}-${b === DAY ? '24:00' : clock(b)}`).join(', ');
/** "08:00-12:00, 13:00-17:00" to [[480, 720], [780, 1020]]; "" is a day off; null when it cannot be read. */
export function parseHours(value) {
  const s = String(value ?? '').trim();
  if (!s || /^(off|none|closed|-)$/i.test(s)) return [];
  const out = [];
  for (const part of s.split(/[,;]+/)) {
    const m = /^\s*(.+?)\s*(?:-|–|to)\s*(.+?)\s*$/i.exec(part);
    if (!m) return null;
    const a = parseClock(m[1]);
    let b = parseClock(m[2]);
    if (b === 0) b = DAY;
    if (a == null || b == null || b <= a) return null;
    out.push([a, b]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

export async function calendarsDialog(startWith = null) {
  const c = app.ctx();
  const draft = structuredClone(c.doc.calendars);
  const fresh = new Set(), gone = new Set();
  let current = draft.find((x) => x.id === (startWith || c.S.calendar)) || draft[0];
  const picker = h('select', { id: 'calPick', 'aria-label': 'Calendar' });
  const nameBox = text('', { id: 'calName' });
  const baseBox = h('select', { id: 'calBase', 'aria-label': 'Based on' });
  const weekBody = h('tbody'), exBody = h('tbody');
  const usedBy = (id) => {
    const tasks = c.doc.tasks.filter((t) => t.calendar === id).length, res = c.doc.resources.filter((r) => r.calendar === id).length;
    return [id === c.S.calendar ? 'the project' : '', tasks ? `${tasks} ${tasks === 1 ? 'task' : 'tasks'}` : '', res ? `${res} ${res === 1 ? 'resource' : 'resources'}` : ''].filter(Boolean).join(', ');
  };
  const used = h('p', { id: 'calUsed' });
  function fill() {
    picker.replaceChildren(...draft.map((cal) => h('option', { value: cal.id, selected: cal === current }, cal.name)));
    nameBox.value = current.name;
    const below = (id) => { for (let b = id, n = 0; b && n < 60; n++) { if (b === current.id) return true; b = (draft.find((x) => x.id === b) || {}).base; } return false; };
    baseBox.replaceChildren(h('option', { value: '' }, 'Nothing: it stands on its own'), ...draft.filter((cal) => cal !== current && !below(cal.id)).map((cal) => h('option', { value: cal.id, selected: cal.id === current.base }, cal.name)));
    const u = usedBy(current.id);
    used.textContent = u ? `Used by ${u}.` : fresh.has(current.id) ? 'New: not used by anything yet.' : 'Not used by anything.';
    weekBody.replaceChildren(...[1, 2, 3, 4, 5, 6, 0].map((d) => {
      const own = current.week[d];
      const box = text(own ? hoursText(own) : '', { placeholder: current.base ? 'as the calendar it is based on' : 'day off', 'aria-label': `${DAYS_LONG[d]} hours`, dataset: { day: String(d) } });
      box.addEventListener('change', () => {
        const hours = box.value.trim() === '' ? (current.base ? null : []) : parseHours(box.value);
        if (hours === null && box.value.trim() !== '') { box.classList.add('bad'); toast('Working hours look like "08:00-12:00, 13:00-17:00". Leave the box empty for a day off.', { error: true }); return; }
        box.classList.remove('bad');
        current.week[d] = hours;
        box.value = hours ? hoursText(hours) : '';
      });
      const off = h('button', { type: 'button', class: 'mini', title: `Make ${DAYS_LONG[d]} a day off`, 'aria-label': `Make ${DAYS_LONG[d]} a day off`, onclick: () => { current.week[d] = []; fill(); } }, 'Off');
      return h('tr', {}, h('td', {}, DAYS_LONG[d]), h('td', {}, box), h('td', {}, current.base || (own && own.length) ? off : null), h('td', { class: 'muted' }, own && !own.length ? 'Day off' : ''));
    }));
    exBody.replaceChildren(...current.exceptions.map((ex, n) => {
      const nm = text(ex.name, { placeholder: 'Holiday', 'aria-label': 'Name' });
      const from = h('input', { type: 'date', value: String(ex.from).slice(0, 10), 'aria-label': 'First day' }), to = h('input', { type: 'date', value: String(ex.to ?? ex.from).slice(0, 10), 'aria-label': 'Last day' });
      const hours = text(hoursText(ex.hours || []), { placeholder: 'day off', 'aria-label': 'Working hours' });
      nm.addEventListener('change', () => { ex.name = nm.value; });
      // An exception of one day stays one day when its date is changed, and the last day is never before the first.
      from.addEventListener('change', () => {
        if (!from.value) return;
        const oneDay = !to.value || to.value === String(ex.from).slice(0, 10);
        ex.from = from.value;
        if (oneDay || to.value < from.value) { to.value = from.value; ex.to = from.value; }
      });
      to.addEventListener('change', () => { if (!to.value) return; if (to.value < from.value) to.value = from.value; ex.to = to.value; });
      hours.addEventListener('change', () => { const hrs = parseHours(hours.value); if (hrs === null) { hours.classList.add('bad'); toast('Working hours look like "08:00-12:00". Leave the box empty for time off.', { error: true }); return; } hours.classList.remove('bad'); ex.hours = hrs; });
      return h('tr', {}, h('td', {}, nm), h('td', {}, from), h('td', {}, to), h('td', {}, hours), h('td', {}, h('button', { type: 'button', class: 'mini', title: 'Remove', 'aria-label': 'Remove this exception', onclick: () => { current.exceptions.splice(n, 1); fill(); } }, '✕')));
    }));
  }
  picker.addEventListener('change', () => { current = draft.find((x) => x.id === picker.value); fill(); });
  // Only the name in the list changes: drawing the tables again here would take away the box that was just
  // clicked, because this runs as the name box loses the focus.
  nameBox.addEventListener('change', () => {
    if (!nameBox.value.trim()) { nameBox.value = current.name; return; }
    current.name = nameBox.value.trim();
    nameBox.value = current.name;
    for (const o of picker.options) if (o.value === current.id) o.textContent = current.name;
  });
  baseBox.addEventListener('change', () => {
    current.base = baseBox.value || null;
    if (!current.base) current.week = current.week.map((x) => x || []);
    fill();
  });
  const make = (copy) => {
    const cal = { id: newId('c'), name: copy ? `${current.name} copy` : 'New calendar', base: copy ? current.base : null, week: copy ? structuredClone(current.week) : [[], [[480, 720], [780, 1020]], [[480, 720], [780, 1020]], [[480, 720], [780, 1020]], [[480, 720], [780, 1020]], [[480, 720], [780, 1020]], []], exceptions: copy ? structuredClone(current.exceptions) : [] };
    draft.push(cal); fresh.add(cal.id); current = cal; fill(); nameBox.focus(); nameBox.select();
  };
  const remove = () => {
    if (draft.length < 2) { toast('A project needs at least one calendar.'); return; }
    if (current.id === c.S.calendar) { toast('This is the project\'s calendar. Choose another calendar for the project first.', { error: true }); return; }
    const child = draft.find((x) => x.base === current.id);
    if (child) { toast(`"${child.name}" is based on this calendar. Change that first.`, { error: true }); return; }
    if (!fresh.has(current.id)) gone.add(current.id);
    fresh.delete(current.id);
    draft.splice(draft.indexOf(current), 1);
    current = draft[0]; fill();
  };
  const today = isoDay(dayOf(app.now));
  fill();
  await dialog({
    title: 'Working time and calendars', wide: true,
    onOpen: (box) => box.classList.add('calendars'),
    content: h('div', {},
      h('div', { class: 'calbar' }, picker, h('button', { type: 'button', id: 'calNew', onclick: () => make(false) }, 'New'), h('button', { type: 'button', id: 'calCopy', onclick: () => make(true) }, 'Copy'), h('button', { type: 'button', id: 'calDelete', onclick: remove }, 'Delete')),
      row2(field('Name', nameBox), field('Based on', baseBox, 'A calendar based on another takes its hours and holidays from it, except where it says otherwise')),
      used,
      h('h3', {}, 'Working hours in a week'),
      h('table', { class: 'edit', id: 'calWeek' }, h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Hours, such as 08:00-12:00, 13:00-17:00'), h('th', {}), h('th', {}))), weekBody),
      h('h3', {}, 'Exceptions: holidays and days with other hours'),
      h('table', { class: 'edit', id: 'calEx' }, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'First day'), h('th', {}, 'Last day'), h('th', {}, 'Hours (empty is time off)'), h('th', {}))), exBody),
      h('button', { type: 'button', id: 'calAddEx', onclick: () => { current.exceptions.push({ name: '', from: today, to: today, hours: [] }); fill(); } }, 'Add an exception')),
    buttons: [{ label: 'Cancel', value: false }, {
      label: 'OK', value: true, primary: true,
      validate: () => {
        if (document.querySelector('.calendars input.bad')) return refuse('Correct the hours marked in red first.');
        return attempt('Change calendars', (d) => {
          const ids = new Map();
          for (const cal of draft) ids.set(cal.id, fresh.has(cal.id) ? ops.addCalendar(d, { name: cal.name }) : cal.id);
          // a calendar is set after the one it is based on, so that no step sees a half-made calendar
          const depth = (cal, n = 0) => { const b = cal.base && n < 60 ? draft.find((x) => x.id === cal.base) : null; return b ? 1 + depth(b, n + 1) : 0; };
          for (const cal of [...draft].sort((x, y) => depth(x) - depth(y))) ops.setCalendar(d, ids.get(cal.id), { name: cal.name, base: cal.base ? ids.get(cal.base) : null, week: cal.week, exceptions: cal.exceptions });
          for (const id of gone) ops.deleteCalendar(d, id);
        });
      },
    }],
  });
}

// ---- baselines -----------------------------------------------------------------------------------------
const baselineName = (n) => (n === 0 ? 'Baseline' : `Baseline ${n}`);
export async function baselineDialog() {
  const c = app.ctx();
  if (!c.doc.tasks.length) { toast('There are no tasks to save a baseline for.'); return; }
  const options = Array.from({ length: BASELINES }, (_, n) => { const info = c.doc.baselineInfo[n]; return { value: String(n), label: `${baselineName(n)}${info ? ` (saved ${new Date(info.savedAt).toLocaleDateString()})` : ''}` }; });
  const which = select(options, String(c.baseline), { id: 'blWhich' });
  const what = h('div', {},
    h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'blWhat', value: 'set', checked: true }), h('span', {}, h('b', {}, 'Set the baseline'), h('small', {}, 'Keep the dates, work and cost of today\'s plan to compare against later'))),
    h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'blWhat', value: 'file' }), h('span', {}, h('b', {}, 'Take the baseline from a file…'), h('small', {}, 'Keep the dates of another Microsoft Project or Primavera file, such as the baseline schedule a contractor sent; tasks are matched by activity ID, then by name'))),
    h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'blWhat', value: 'clear' }), h('span', {}, h('b', {}, 'Clear the baseline'), h('small', {}, 'Forget what was kept'))));
  const picked = app.sel.rows.size;
  const scope = select([{ value: 'all', label: 'The whole project' }, ...(picked ? [{ value: 'sel', label: `The ${picked} selected ${picked === 1 ? 'task' : 'tasks'}` }] : [])], 'all', { id: 'blScope' });
  const show = check('Compare against this baseline in the Tracking Gantt and the variance columns', true);
  let fromFile = null;
  const ok = await dialog({
    title: 'Baseline',
    content: h('div', {}, field('Which baseline', which), what, field('For', scope), show),
    buttons: [{ label: 'Cancel', value: false }, {
      label: 'OK', value: true, primary: true,
      validate: () => {
        const n = Number(which.value), choice = what.querySelector('input:checked').value, clear = choice === 'clear';
        if (choice === 'file') { fromFile = n; return true; } // the file is asked for once this dialog has closed
        const ids = scope.value === 'sel' ? [...app.sel.rows] : null;
        if (clear && !c.doc.tasks.some((t) => t.baselines && t.baselines[n])) return refuse(`${baselineName(n)} has not been saved, so there is nothing to clear.`);
        const done = attempt(clear ? `Clear ${baselineName(n).toLowerCase()}` : `Set ${baselineName(n).toLowerCase()}`, (d) => { if (clear) ops.clearBaseline(d, n, ids); else ops.setBaseline(d, n, ids); });
        if (done && show.input.checked && !clear && app.prefs.baseline !== n) { app.prefs.baseline = n; app.prefsChanged(); app.render(); }
        if (done) toast(clear ? `${baselineName(n)} was cleared.` : `${baselineName(n)} was saved.`);
        return done;
      },
    }],
  });
  if (ok && fromFile != null) return app.baselineFromFile(fromFile);
  return ok;
}

// ---- progress up to a date ---------------------------------------------------------------------------------
export async function updateProjectDialog() {
  const c = app.ctx();
  const date = h('input', { type: 'date', id: 'upDate', value: (c.S.statusDate || iso(app.now)).slice(0, 10) });
  const what = h('div', {},
    h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'upWhat', value: 'done', checked: true }), h('span', {}, h('b', {}, 'Mark work as done up to this date'), h('small', {}, 'Tasks that should have finished become 100%; tasks that should be under way get the share that fits the date'))),
    h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'upWhat', value: 'move' }), h('span', {}, h('b', {}, 'Move unfinished work to after this date'), h('small', {}, 'Tasks that have not started start no earlier than the date; tasks under way take the rest of their work up again then'))));
  const picked = app.sel.rows.size;
  const scope = select([{ value: 'all', label: 'The whole project' }, ...(picked ? [{ value: 'sel', label: `The ${picked} selected ${picked === 1 ? 'task' : 'tasks'}` }] : [])], 'all', { id: 'upScope' });
  const setStatus = check('Make this the status date', true);
  await dialog({
    title: 'Update progress',
    content: h('div', {}, field('Date', date), what, field('For', scope), setStatus),
    buttons: [{ label: 'Cancel', value: false }, {
      label: 'Update', value: true, primary: true,
      validate: () => {
        if (!date.value) return refuse('Choose a date.', date);
        const move = what.querySelector('input:checked').value === 'move';
        const ids = scope.value === 'sel' ? [...app.sel.rows] : null;
        const at = `${date.value}T${clock(c.S.dayEnd % DAY || 1020)}`;
        return attempt(move ? 'Move unfinished work' : 'Update progress', (d) => {
          if (setStatus.input.checked) ops.setProject(d, { statusDate: at });
          return move ? ops.rescheduleRemaining(d, at, ids) : ops.updateAsScheduled(d, at, ids);
        });
      },
    }],
  });
}

// ---- leveling ------------------------------------------------------------------------------------------------
export async function levelDialog() {
  const c = app.ctx();
  const over = c.doc.resources.filter((r) => c.fig.resources.get(r.id).overallocated);
  const delayed = c.doc.tasks.filter((t) => t.levelDelay).length;
  const picks = over.map((r) => { const box = check(r.name, true); box.res = r.id; return box; });
  const priority = check('Give way by priority first, then by dates and slack', false);
  const within = check('Only use slack: never move the finish of the project', false);
  const from = h('input', { type: 'date', id: 'lvFrom', 'aria-label': 'From' }), to = h('input', { type: 'date', id: 'lvTo', 'aria-label': 'To' });
  const result = await dialog({
    title: 'Level resources',
    content: h('div', {},
      h('p', {}, over.length ? `${over.length} ${over.length === 1 ? 'resource is' : 'resources are'} asked for more than they have at some time. Leveling delays tasks until nobody is overloaded. Tasks that have started, tasks placed by hand, "must" dates and priority 1000 stay where they are.` : 'Nobody is overloaded, so there is nothing to level.'),
      over.length ? h('div', { class: 'checks', id: 'lvWho' }, picks) : null,
      over.length ? h('div', {}, priority, within, row2(field('Only overloads from', from), field('up to', to))) : null,
      delayed ? h('p', {}, `${delayed} ${delayed === 1 ? 'task is' : 'tasks are'} delayed by an earlier leveling.`) : null),
    buttons: [...(delayed ? [{ label: 'Clear leveling', value: 'clear' }] : []), { label: over.length ? 'Cancel' : 'Close', value: false }, ...(over.length ? [{ label: 'Level', value: 'level', primary: true }] : [])],
  });
  if (result === 'clear') { app.run('clear-leveling'); return; }
  if (result !== 'level') return;
  const who = picks.filter((p) => p.input.checked).map((p) => p.res);
  if (!who.length) { toast('Tick at least one resource to level.'); return; }
  const opts = { priorityFirst: priority.input.checked, withinSlack: within.input.checked, resources: who.length === over.length ? undefined : who };
  if (from.value) opts.from = parseMoment(from.value);
  if (to.value) opts.to = parseMoment(to.value) + DAY;
  const res = await busy('Leveling…', async () => level(app.doc, opts));
  if (!res.moved && !delayed) { toast(res.unresolved.length ? 'Leveling could not clear the overloads without moving tasks that must stay where they are.' : 'Nothing needed to move.'); return; }
  const ok = app.commit('Level resources', (d) => { applyLeveling(d, res.delays); });
  if (ok === undefined) return;
  const cc = app.ctx(), lines = [`${res.moved} ${res.moved === 1 ? 'task was' : 'tasks were'} delayed.`];
  if (res.after !== res.before) lines.push(`The project now finishes on ${cc.date(res.after)} instead of ${cc.date(res.before)}.`); else lines.push('The finish of the project did not move.');
  if (res.unresolved.length) {
    const names = [...new Set(res.unresolved.map((u) => (cc.resById.get(u.resource) || {}).name))].filter(Boolean);
    lines.push(`${res.unresolved.length} ${res.unresolved.length === 1 ? 'overload' : 'overloads'} could not be cleared (${names.join(', ')}): the tasks involved have started, have "must" dates, or have no room.`);
    app.notice(`Leveling: ${lines.join(' ')}`);
  }
  toast(lines.slice(0, 2).join(' '), { ms: 7000, action: { label: 'Undo', fn: () => app.run('undo') } });
}

// ---- columns ---------------------------------------------------------------------------------------------------
export async function columnsDialog() {
  const table = app.viewObj && app.viewObj.table;
  if (!table) { toast('This view has no columns to choose.'); return; }
  const fields = table === 'resources' ? RESOURCE_FIELDS : TASK_FIELDS, groups = table === 'resources' ? RESOURCE_FIELD_GROUPS : TASK_FIELD_GROUPS;
  let shown = [...app.columns(table)].filter((id) => fields[id]);
  let picked = shown[0];
  const list = h('div', { class: 'collist', id: 'colShown', role: 'listbox', 'aria-label': 'Columns shown' });
  const avail = h('div', { class: 'colavail', id: 'colAvail' });
  function fill() {
    list.replaceChildren(...shown.map((id) => h('button', { type: 'button', class: id === picked ? 'on' : '', role: 'option', 'aria-selected': String(id === picked), dataset: { col: id }, onclick: () => { picked = id; fill(); } }, fields[id].title)));
    avail.replaceChildren(...groups.map(([label, ids]) => {
      const left = ids.filter((id) => !shown.includes(id));
      return left.length ? h('div', {}, h('div', { class: 'label' }, label), left.map((id) => h('button', { type: 'button', dataset: { col: id }, title: 'Add this column', onclick: () => { shown.splice(shown.indexOf(picked) + 1, 0, id); picked = id; fill(); } }, `+ ${fields[id].title}`))) : null;
    }));
  }
  const move = (by) => { const k = shown.indexOf(picked), j = k + by; if (k < 0 || j < 0 || j >= shown.length) return; [shown[k], shown[j]] = [shown[j], shown[k]]; fill(); };
  const remove = () => { if (shown.length < 2) return; const k = shown.indexOf(picked); if (k < 0) return; shown.splice(k, 1); picked = shown[Math.min(k, shown.length - 1)]; fill(); };
  fill();
  const ok = await dialog({
    title: 'Columns', wide: true,
    onOpen: (box) => box.classList.add('columns'),
    content: h('div', { class: 'colpick' },
      h('div', {}, h('h3', {}, 'Shown, in this order'), list, h('div', { class: 'colbtns' }, h('button', { type: 'button', id: 'colUp', onclick: () => move(-1) }, 'Up'), h('button', { type: 'button', id: 'colDown', onclick: () => move(1) }, 'Down'), h('button', { type: 'button', id: 'colRemove', onclick: remove }, 'Remove'), h('button', { type: 'button', id: 'colReset', onclick: () => { shown = [...DEFAULT_COLUMNS[table]]; picked = shown[0]; fill(); } }, 'Reset'))),
      h('div', {}, h('h3', {}, 'More columns'), avail)),
    buttons: [{ label: 'Cancel', value: false }, { label: 'OK', value: true, primary: true }],
  });
  if (!ok) return;
  app.prefs.columns[table] = shown;
  app.prefsChanged();
  app.render();
}

// ---- finding things ----------------------------------------------------------------------------------------------
let lastFind = '';
export async function findDialog() {
  const box = text(lastFind, { id: 'findText', placeholder: 'Part of a task name, or a row number' });
  const ok = await dialog({ title: 'Find a task', content: field('Find', box), buttons: [{ label: 'Cancel', value: false }, { label: 'Find next', value: true, primary: true }] });
  if (!ok || !box.value.trim()) return;
  lastFind = box.value.trim();
  const c = app.ctx(), n = c.doc.tasks.length, words = lastFind.toLowerCase();
  const from = app.sel.active != null && c.rowOf.has(app.sel.active) ? c.rowOf.get(app.sel.active) : -1;
  let hit = -1;
  if (/^\d+$/.test(lastFind) && Number(lastFind) >= 1 && Number(lastFind) <= n) hit = Number(lastFind) - 1;
  else for (let k = 1; k <= n; k++) { const i = (from + k) % n; if (c.doc.tasks[i].name.toLowerCase().includes(words)) { hit = i; break; } }
  if (hit < 0) { toast(`No task has "${lastFind}" in its name.`); return; }
  // open the summaries above it, so that the row is on screen
  for (let p = c.o.parent[hit]; p >= 0; p = c.o.parent[p]) c.doc.tasks[p].collapsed = false;
  const id = c.doc.tasks[hit].id;
  if (app.filter !== 'all' || app.filterText) { app.filter = 'all'; app.filterText = ''; document.getElementById('filterText').value = ''; }
  app.sel.rows = new Set([id]); app.sel.active = id; app.sel.anchor = id;
  if (!(app.viewObj && app.viewObj.scrollToTask)) app.setView('gantt');
  app.render();
  app.viewObj.scrollToTask(id);
  if (app.viewObj.focus) app.viewObj.focus();
}
export async function gotoDateDialog() {
  if (!(app.viewObj && app.viewObj.gotoDate)) { toast('This view has no time axis to move along.'); return; }
  const date = h('input', { type: 'date', id: 'gotoDate', value: iso(app.now).slice(0, 10) });
  const ok = await dialog({ title: 'Go to a date', content: field('Date', date), buttons: [{ label: 'Cancel', value: false }, { label: 'Go', value: true, primary: true }] });
  if (ok && date.value) app.viewObj.gotoDate(parseMoment(date.value));
}

// ---- help ----------------------------------------------------------------------------------------------------------
export function shortcutsDialog() {
  const keys = [
    ['Insert', 'New task above the selected row'], ['Enter or F2', 'Type in the selected cell'], ['Delete', 'Delete the selected tasks (on the name), or empty the cell'],
    ['Alt+Shift+Right / Left', 'Indent or outdent'], ['Ctrl+L / Ctrl+Shift+L', 'Link or unlink the selected tasks'], ['Shift+F2', 'Task information'],
    ['Ctrl+Z / Ctrl+Y', 'Undo and redo'], ['Ctrl+C, Ctrl+X, Ctrl+V', 'Copy, cut and paste whole tasks'], ['Ctrl+F', 'Find a task'],
    ['Ctrl+= / Ctrl+-', 'Zoom the time axis in or out'], ['Ctrl+0', 'Fit the whole project in the window'], ['Ctrl+1 to Ctrl+8', 'Switch view'],
    ['Ctrl+S, Ctrl+O, Ctrl+P', 'Save, open and print'], ['Drag a bar', 'Move a task (it then starts no earlier than that day)'], ['Drag the end of a bar', 'Change its duration'], ['Drag from one bar onto another', 'Link the two tasks'],
  ];
  return dialog({ title: 'Keyboard and mouse', wide: true, content: h('table', { class: 'kv keys' }, keys.map(([k, what]) => h('tr', {}, h('td', {}, h('kbd', {}, k)), h('td', {}, what)))), buttons: [{ label: 'Close', value: true, primary: true }] });
}
export function aboutDialog(version) {
  return dialog({
    title: 'About InSys Projects',
    content: h('div', { class: 'about' }, h('img', { src: 'vendor/suite/icon.svg', alt: '', width: 64, height: 64 }), h('p', {}, h('b', {}, `InSys Projects ${version || ''}`.trim())),
      h('p', {}, 'Project scheduling on your own computer: tasks and summaries, links with lags, constraints, calendars, the critical path, resources and leveling, costs, baselines and earned value.'),
      h('p', {}, 'Opens Microsoft Project files (.mpp, .mpt, .mpx, XML) and Primavera files (XER, P6 XML), and writes Microsoft Project XML, Primavera XER and Primavera P6 XML, beside its own .isproj plans. Part of the InSys suite.'),
      h('p', { class: 'small' }, 'Microsoft Project .mpp files and Primavera P6 XML are read with the open-source MPXJ library (LGPL). Its licence and those of the libraries it uses are in the "reader" folder inside the app.')),
    buttons: [{ label: 'Close', value: true, primary: true }],
  });
}
