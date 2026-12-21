// The dialogs: new project and task, project and workspace settings, people, labels,
// bringing tasks in from a file, exporting, the bin and the help pages.
import { h, dialog, confirmBox, formDialog, busy } from './ui.js';
import { iconEl } from './icons.js';
import { pickFiles, saveFile, text } from './platform.js';
import { app } from './app.js';
import * as ops from './core/ops.js';
import { TYPES, PRIORITIES, CATEGORIES, PROJECT_STATES, FIELD_TYPES, COLOURS, newId } from './core/model.js';
import { TEMPLATES, useTemplate, saveAsTemplate } from './core/templates.js';
import { applySchedule } from './core/schedule.js';
import { parseCsv, toCsv, exportRows, IMPORT_FIELDS, guessMapping, importRows } from './core/csv.js';
import { toIcs } from './core/ics.js';
import { writeXlsx } from './core/xlsx.js';
import { toMspdi, importMspdi } from './core/mspdi.js';
import { parseFilterText } from './core/query.js';
import { dayName, isDate } from './core/dates.js';
import { localDay } from './core/reports.js';
import { fmtDate, pickColour } from './widgets.js';

// ---- small form pieces ---------------------------------------------------------------
const F = (label, control, cls = '') => h('label', { class: `field ${cls}` }, h('span', {}, label), control);
const txt = (value, attrs = {}) => { const i = h('input', { type: 'text', autocomplete: 'off', spellcheck: false, ...attrs }); i.value = value ?? ''; return i; };
const sel = (options, value, attrs = {}) => h('select', attrs, options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
const tick = (label, checked, attrs = {}) => { const i = h('input', { type: 'checkbox', checked: !!checked, ...attrs }); return [h('label', { class: 'field inline' }, i, h('span', { class: 'ticklabel' }, label)), i]; };
const swatch = (get, set) => { const b = h('button', { class: 'swatchbtn', type: 'button', title: 'Colour', style: { background: get() }, onclick: () => pickColour(b, get(), (c) => { set(c); b.style.background = c; }) }); return b; };
const peopleOptions = () => app.state.people.filter((p) => p.active).map((p) => [p.id, p.name]);
const err = () => h('div', { class: 'error' });
const safeName = (s) => String(s || 'tasks').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'tasks';

// ---- new project ----------------------------------------------------------------------
export async function newProject() {
  const all = [...TEMPLATES, ...app.state.templates];
  let chosen = all[0], keyTouched = false;
  const taken = app.state.projects.map((p) => p.key);
  const name = txt('', { placeholder: 'Such as "Website relaunch"', id: 'npName', oninput: () => { if (!keyTouched) key.value = name.value.trim() ? ops.suggestKey(name.value, taken) : ''; } });
  const key = txt('', { id: 'npKey', maxLength: 8, placeholder: 'WEB', oninput: () => { keyTouched = true; key.value = key.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); } });
  const start = h('input', { type: 'date', value: app.today, id: 'npStart' });
  const tiles = h('div', { class: 'tiles' });
  const e = err();
  const draw = () => tiles.replaceChildren(...all.map((t) => h('button', { type: 'button', class: `tile${t === chosen ? ' on' : ''}`, dataset: { template: t.id }, onclick: () => { chosen = t; draw(); } },
    h('b', {}, t.name), h('small', {}, t.about), h('em', {}, t.tasks.length ? `${t.tasks.length} tasks to start with` : 'No tasks'))));
  draw();
  const ok = await dialog({
    title: 'New project', wide: true,
    content: h('div', {}, h('div', { class: 'grid3' }, F('Project name', name, 'span2'), F('Short code for task numbers', key), F('Starts on', start)), h('p', { class: 'sub' }, 'Start from'), tiles, e),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Create project', value: true, primary: true, validate: () => { e.textContent = name.value.trim() ? '' : 'Give the project a name.'; return !e.textContent; } }],
  });
  if (!ok) return null;
  const id = app.commit('New project', (d) => useTemplate(d, chosen, { name: name.value.trim(), start: isDate(start.value) ? start.value : app.today, key: key.value || undefined }));
  if (id) { app.setScope({ kind: 'project', id }); if (chosen.tasks.length && app.view === 'overview') app.setView('list'); }
  return id;
}

// ---- new task ---------------------------------------------------------------------------
export async function newTask({ parent = null, projectId = null } = {}) {
  const pid = projectId || app.defaultProject();
  if (!pid) { app.toast('Make a project first: tasks live in projects.'); await newProject(); return null; }
  const parentTask = parent ? app.index.task(parent) : null;
  const title = txt('', { placeholder: 'What needs doing?', id: 'ntTitle' });
  const project = sel(app.state.projects.filter((p) => p.state !== 'archived' || p.id === pid).map((p) => [p.id, p.name]), pid, { id: 'ntProject', disabled: !!parentTask });
  const type = sel(TYPES.filter((t) => !parentTask || t.id !== 'epic').map((t) => [t.id, t.name]), 'task', { id: 'ntType' });
  const assignee = sel([['', 'Nobody'], ...peopleOptions()], app.scope.kind === 'my' ? app.me : '', { id: 'ntAssignee' });
  const priority = sel(PRIORITIES.map((p) => [p.id, p.name]), 'normal', { id: 'ntPriority' });
  const start = h('input', { type: 'date', id: 'ntStart' }), due = h('input', { type: 'date', id: 'ntDue' });
  const estimate = txt('', { inputmode: 'decimal', placeholder: 'Hours', id: 'ntEstimate' });
  const desc = h('textarea', { placeholder: 'Details (optional)', id: 'ntDesc' });
  const e = err();
  const res = await dialog({
    title: parentTask ? `New subtask of ${app.index.key(parentTask)}` : 'New task', wide: true,
    content: h('div', {}, F('Task name', title), h('div', { class: 'grid3' }, F('Project', project), F('Type', type), F('Priority', priority), F('Assignee', assignee), F('Start date', start), F('Due date', due), F('Estimate', estimate)), F('Description', desc), e),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Add and open', value: 'open', validate: () => check() }, { label: 'Add task', value: true, primary: true, validate: () => check() }],
  });
  function check() {
    const n = estimate.value.trim() === '' ? 0 : Number(estimate.value.replace(',', '.'));
    e.textContent = !title.value.trim() ? 'Give the task a name.' : !(Number.isFinite(n) && n >= 0) ? 'The estimate is a number of hours, such as 4 or 1.5.' : '';
    return !e.textContent;
  }
  if (!res) return null;
  const id = app.commit('Add task', (d) => ops.addTask(d, {
    projectId: project.value, parent: parentTask ? parentTask.id : null, title: title.value.trim(), type: type.value, assignee: assignee.value || null, priority: priority.value,
    start: start.value || null, due: due.value || null, estimate: estimate.value.trim() === '' ? null : Number(estimate.value.replace(',', '.')), description: desc.value,
  }));
  if (id && res === 'open') app.openTask(id);
  else if (id) app.toast(`Added ${app.index.key(app.index.task(id))}.`, { action: { label: 'Open', fn: () => app.openTask(id) } });
  return id;
}

export async function logTime(taskId) {
  const t = app.index.task(taskId);
  const v = await formDialog({
    title: `Log time on ${app.index.key(t)}`, okLabel: 'Log time',
    fields: [{ name: 'hours', label: 'Hours', placeholder: 'Such as 1.5' }, { name: 'date', label: 'Day', type: 'date', value: app.today },
      { name: 'person', label: 'Who', type: 'select', value: app.me || '', options: app.state.people.map((p) => ({ value: p.id, label: p.name })) }, { name: 'note', label: 'Note (optional)' }],
    validate: (x) => { const n = Number(String(x.hours).replace(',', '.')); return !(n > 0 && n <= 1000) ? 'Enter the hours as a number, such as 2 or 0.5.' : !isDate(x.date) ? 'Choose the day.' : null; },
  });
  if (v) app.commit('Log time', (d) => ops.logTime(d, taskId, { date: v.date, hours: Number(String(v.hours).replace(',', '.')), note: v.note, person: v.person || null }));
}

export async function moveToProject(ids) {
  const first = app.index.task(ids[0]);
  const v = await formDialog({
    title: ids.length > 1 ? `Move ${ids.length} tasks to another project` : `Move ${app.index.key(first)} to another project`, okLabel: 'Move',
    fields: [{ type: 'info', text: 'The tasks get new numbers in the other project. Subtasks move with them, and links to tasks left behind are kept.' },
      { name: 'project', label: 'Project', type: 'select', options: app.state.projects.filter((p) => p.id !== first.projectId).map((p) => ({ value: p.id, label: p.name })) }],
  });
  if (!v || !v.project) return;
  app.commit('Move to project', (d) => { for (const id of ids) if (d.task(id) && d.task(id).projectId !== v.project) ops.moveToProject(d, id, v.project); });
  app.selected.clear(); app.render();
}

// ---- project settings ---------------------------------------------------------------------
export async function projectSettings(id, startTab = 'general') {
  const project = app.index.project(id);
  if (!project) return;
  const w = JSON.parse(JSON.stringify({ name: project.name, key: project.key, description: project.description, colour: project.colour, lead: project.lead, state: project.state, start: project.start, due: project.due, autoSchedule: project.autoSchedule, autoParent: project.autoParent, statuses: project.statuses, fields: project.fields, rules: project.rules }));
  let tab = startTab;
  const body = h('div', { class: 'settings-body' });
  const e = err();
  const tabs = h('div', { class: 'seg' });
  const rowBtns = (list, i, redraw, canDelete = true) => [
    h('button', { type: 'button', class: 'mini', title: 'Move up', disabled: i === 0, onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; redraw(); } }, iconEl('up')),
    h('button', { type: 'button', class: 'mini', title: 'Move down', disabled: i === list.length - 1, onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; redraw(); } }, iconEl('down')),
    h('button', { type: 'button', class: 'mini', title: 'Remove', disabled: !canDelete, onclick: () => { list.splice(i, 1); redraw(); } }, iconEl('trash'))];
  const pages = {
    general: () => [
      h('div', { class: 'grid3' }, F('Name', txt(w.name, { id: 'psName', oninput: (ev) => { w.name = ev.target.value; } }), 'span2'), F('Code', txt(w.key, { maxLength: 8, oninput: (ev) => { ev.target.value = ev.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); w.key = ev.target.value; } })),
        F('State', sel(PROJECT_STATES.map((s) => [s.id, s.name]), w.state, { onchange: (ev) => { w.state = ev.target.value; } })),
        F('Lead', sel([['', 'Nobody'], ...peopleOptions()], w.lead || '', { onchange: (ev) => { w.lead = ev.target.value || null; } })),
        F('Colour', swatch(() => w.colour, (c) => { w.colour = c; })),
        F('Starts', h('input', { type: 'date', value: w.start || '', onchange: (ev) => { w.start = ev.target.value || null; } })), F('Due', h('input', { type: 'date', value: w.due || '', onchange: (ev) => { w.due = ev.target.value || null; } }))),
      F('What the project is for', (() => { const a = h('textarea', { oninput: () => { w.description = a.value; } }); a.value = w.description; return a; })()),
      tick('Keep linked tasks in order: when a task moves or runs late, push the tasks that wait for it', w.autoSchedule, { onchange: (ev) => { w.autoSchedule = ev.target.checked; } })[0],
      tick('Finish a task when all of its subtasks are finished', w.autoParent, { onchange: (ev) => { w.autoParent = ev.target.checked; } })[0],
    ],
    workflow: () => [
      h('p', {}, 'The statuses a task goes through, in order. Each one counts as not started, in progress or done. A limit warns on the board when a column holds too many tasks.'),
      h('div', { class: 'erows' }, h('div', { class: 'erow head' }, h('span', {}, 'Name'), h('span', {}, 'Counts as'), h('span', {}, 'Limit'), h('span', {})),
        w.statuses.map((s, i) => h('div', { class: 'erow', dataset: { status: s.name } }, txt(s.name, { 'aria-label': 'Status name', oninput: (ev) => { s.name = ev.target.value; } }),
          sel(CATEGORIES.map((c) => [c.id, c.name]), s.category, { 'aria-label': 'Counts as', onchange: (ev) => { s.category = ev.target.value; } }),
          txt(s.wip || '', { class: 'short', inputmode: 'numeric', placeholder: 'None', 'aria-label': 'Limit', oninput: (ev) => { s.wip = Math.max(0, Math.round(Number(ev.target.value)) || 0); } }),
          h('span', { class: 'btns' }, rowBtns(w.statuses, i, draw, w.statuses.length > 2))))),
      h('button', { type: 'button', dataset: { action: 'add-status' }, onclick: () => { w.statuses.splice(Math.max(1, w.statuses.length - 1), 0, { id: newId('s'), name: 'New status', category: 'doing', wip: 0 }); draw(); } }, 'Add a status'),
    ],
    fields: () => [
      h('p', {}, 'Extra details every task in this project can hold, such as a cost, a customer or a version.'),
      w.fields.length ? h('div', { class: 'erows' }, h('div', { class: 'erow head' }, h('span', {}, 'Name'), h('span', {}, 'Kind'), h('span', {}, 'Choices'), h('span', {})),
        w.fields.map((f, i) => h('div', { class: 'erow' }, txt(f.name, { 'aria-label': 'Field name', oninput: (ev) => { f.name = ev.target.value; } }),
          sel(FIELD_TYPES.map((t) => [t.id, t.name]), f.type, { 'aria-label': 'Kind', onchange: (ev) => { f.type = ev.target.value; draw(); } }),
          f.type === 'select' ? txt(f.options.join(', '), { placeholder: 'Small, Medium, Large', 'aria-label': 'Choices', oninput: (ev) => { f.options = ev.target.value.split(',').map((x) => x.trim()).filter(Boolean); } }) : h('span', {}),
          h('span', { class: 'btns' }, rowBtns(w.fields, i, draw))))) : h('p', { class: 'placeholder' }, 'No extra fields yet.'),
      h('button', { type: 'button', dataset: { action: 'add-field' }, onclick: () => { w.fields.push({ id: newId('f'), name: 'New field', type: 'text', options: [] }); draw(); } }, 'Add a field'),
    ],
    rules: () => {
      const valueFor = (ev) => (ev === 'status' ? [['', 'anything'], ...w.statuses.map((s) => [s.id, s.name])] : ev === 'assigned' ? [['', 'anyone'], ...peopleOptions()] : ev === 'priority' ? [['', 'anything'], ...PRIORITIES.map((p) => [p.id, p.name])] : null);
      const actionValue = (a) => {
        const on = (ev) => { a.value = ev.target.value; };
        if (a.set === 'status') return sel(w.statuses.map((s) => [s.id, s.name]), a.value, { onchange: on });
        if (a.set === 'assignee') return sel([['', 'nobody'], ...peopleOptions()], a.value, { onchange: on });
        if (a.set === 'priority') return sel(PRIORITIES.map((p) => [p.id, p.name]), a.value, { onchange: on });
        if (a.set === 'label') return sel(app.state.labels.map((l) => [l.id, l.name]), a.value, { onchange: on });
        if (a.set === 'progress') return txt(a.value, { class: 'short', inputmode: 'numeric', oninput: (ev) => { a.value = Math.max(0, Math.min(100, Number(ev.target.value) || 0)); } });
        if (a.set === 'due') return h('span', { class: 'inline' }, txt(a.value, { class: 'short', inputmode: 'numeric', oninput: (ev) => { a.value = Math.round(Number(ev.target.value)) || 0; } }), ' days from that day');
        return txt(a.value, { placeholder: 'What the comment says', oninput: on });
      };
      const firstValue = (set) => (set === 'status' ? w.statuses[0].id : set === 'priority' ? 'high' : set === 'label' ? (app.state.labels[0] || {}).id || '' : set === 'progress' ? 0 : set === 'due' ? 3 : '');
      return [
        h('p', {}, 'Rules do routine steps for you. Each one says: when this happens to a task in this project, change that.'),
        w.rules.map((r, i) => h('div', { class: 'rule', dataset: { rule: String(i) } },
          h('div', { class: 'rule-head' }, h('input', { type: 'checkbox', checked: r.on, title: 'Turn this rule on or off', onchange: (ev) => { r.on = ev.target.checked; } }), txt(r.name, { placeholder: 'Name of the rule', oninput: (ev) => { r.name = ev.target.value; } }),
            h('button', { type: 'button', class: 'mini', title: 'Delete this rule', onclick: () => { w.rules.splice(i, 1); draw(); } }, iconEl('trash'))),
          h('div', { class: 'rule-line' }, h('b', {}, 'When'), sel([['created', 'a task is created'], ['status', 'the status becomes'], ['assigned', 'it is assigned to'], ['priority', 'the priority becomes']], r.when.event, { onchange: (ev) => { r.when.event = ev.target.value; r.when.value = ''; draw(); } }),
            valueFor(r.when.event) ? sel(valueFor(r.when.event), r.when.value, { onchange: (ev) => { r.when.value = ev.target.value; } }) : null),
          r.then.map((a, k) => h('div', { class: 'rule-line' }, h('b', {}, k ? 'and' : 'Then'),
            sel([['status', 'set the status to'], ['assignee', 'assign it to'], ['priority', 'set the priority to'], ['label', 'add the label'], ['progress', 'set progress (%) to'], ['due', 'make it due'], ['comment', 'add a comment']], a.set, { onchange: (ev) => { a.set = ev.target.value; a.value = firstValue(a.set); draw(); } }),
            actionValue(a), r.then.length > 1 ? h('button', { type: 'button', class: 'mini', title: 'Remove this step', onclick: () => { r.then.splice(k, 1); draw(); } }, iconEl('close')) : null)),
          h('button', { type: 'button', class: 'linkish', onclick: () => { r.then.push({ set: 'priority', value: 'high' }); draw(); } }, 'Add another step'))),
        w.rules.length ? null : h('p', { class: 'placeholder' }, 'No rules yet. For example: when the status becomes In review, assign it to the project lead.'),
        h('button', { type: 'button', dataset: { action: 'add-rule' }, onclick: () => { w.rules.push({ id: newId('r'), name: '', on: true, when: { event: 'status', value: '' }, then: [{ set: 'priority', value: 'high' }] }); draw(); } }, 'Add a rule'),
      ];
    },
    plan: () => {
      const base = app.index.project(id).baseline;
      return [
        h('h4', {}, 'Baseline'),
        h('p', {}, base ? `A baseline was saved on ${fmtDate(localDay(base.at))} for ${Object.keys(base.tasks).length} tasks. The timeline can show it as thin grey bars, so you can see what slipped.` : 'A baseline is a copy of today\'s dates. Save one when the plan is agreed, and the timeline can show later how far things have moved.'),
        h('div', { class: 'inline' }, h('button', { type: 'button', dataset: { action: 'set-baseline' }, onclick: () => { app.commit('Save baseline', (d) => ops.setBaseline(d, id)); app.prefs.baseline = true; app.savePrefs(); app.toast('Baseline saved.'); draw(); } }, base ? 'Save a new baseline' : 'Save a baseline'),
          base ? h('button', { type: 'button', onclick: () => { app.commit('Clear baseline', (d) => ops.setBaseline(d, id, true)); draw(); } }, 'Clear it') : null),
        h('h4', {}, 'Tidy the schedule'),
        h('p', {}, 'Move tasks so that every link between them holds. Finished tasks never move.'),
        h('div', { class: 'inline' }, h('button', { type: 'button', dataset: { action: 'push' }, onclick: () => { const n = app.commit('Tidy schedule', (d) => applySchedule(d, id, 'push')); app.toast(n ? `Moved ${n} task${n === 1 ? '' : 's'} later.` : 'Nothing needed to move.'); } }, 'Push late starts'),
          h('button', { type: 'button', dataset: { action: 'tighten' }, onclick: () => { const n = app.commit('Tighten schedule', (d) => applySchedule(d, id, 'tighten')); app.toast(n ? `Moved ${n} task${n === 1 ? '' : 's'}.` : 'Nothing needed to move.'); } }, 'Close the gaps too')),
      ];
    },
  };
  const names = { general: 'General', workflow: 'Workflow', fields: 'Fields', rules: 'Rules', plan: 'Schedule' };
  function draw() {
    tabs.replaceChildren(...Object.keys(pages).map((k) => h('button', { type: 'button', class: k === tab ? 'on' : '', dataset: { tab: k }, onclick: () => { tab = k; draw(); } }, names[k])));
    body.replaceChildren(...[pages[tab]()].flat(Infinity).filter(Boolean));
  }
  draw();
  const ok = await dialog({
    title: `Settings for ${project.name}`, wide: true, content: h('div', {}, tabs, body, e),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Save', value: true, primary: true, validate: () => {
      const names2 = w.statuses.map((s) => s.name.trim().toLowerCase());
      e.textContent = !w.name.trim() ? 'The project needs a name.' : !w.key ? 'The project needs a short code.' : names2.some((n) => !n) ? 'Every status needs a name.' : new Set(names2).size !== names2.length ? 'Two statuses have the same name.'
        : !w.statuses.some((s) => s.category === 'done') ? 'One status has to count as done.' : !w.statuses.some((s) => s.category !== 'done') ? 'One status has to count as not done.' : app.state.projects.some((p) => p.id !== id && p.key === w.key) ? `Another project already uses the code ${w.key}.` : '';
      return !e.textContent;
    } }],
  });
  if (!ok) return;
  app.commit('Change project settings', (d) => {
    ops.updateProject(d, id, { name: w.name.trim(), key: w.key, description: w.description, colour: w.colour, lead: w.lead, state: w.state, start: w.start, due: w.due, autoSchedule: w.autoSchedule, autoParent: w.autoParent, fields: w.fields });
    if (JSON.stringify(w.statuses) !== JSON.stringify(d.project(id).statuses)) ops.setStatuses(d, id, w.statuses);
    ops.updateProject(d, id, { rules: w.rules });
  });
}

export async function saveTemplate(id) {
  const p = app.index.project(id);
  const v = await formDialog({ title: 'Save as a template', okLabel: 'Save template', fields: [{ type: 'info', text: 'The tasks, their order, lengths, links and checklists are kept. People, comments and logged time are left out.' }, { name: 'name', label: 'Name of the template', value: p.name }], validate: (x) => (x.name.trim() ? null : 'Give the template a name.') });
  if (v && app.commit('Save template', (d) => saveAsTemplate(d, id, v.name.trim()))) app.toast('Template saved. Choose it when you make a new project.');
}
export async function deleteProject(id) {
  const p = app.index.project(id);
  const n = app.index.tasksOf(id).length;
  if (!(await confirmBox(`Delete ${p.name}?`, `The project and its ${n} task${n === 1 ? '' : 's'} are removed. You can bring them back with Undo until you close the app.`, 'Delete project'))) return;
  if (app.scope.kind === 'project' && app.scope.id === id) app.scope = { kind: 'all', id: null };
  app.commit('Delete project', (d) => ops.deleteProject(d, id));
}
export async function templates() {
  const box = h('div', {});
  const draw = () => box.replaceChildren(
    h('p', {}, 'Templates are starting points for new projects. To make your own, right-click a project in the side panel and choose "Save as a template".'),
    h('div', { class: 'erows' }, [...TEMPLATES.map((t) => [t, false]), ...app.state.templates.map((t) => [t, true])].map(([t, mine]) => h('div', { class: 'erow tpl' }, h('span', {}, h('b', {}, t.name), h('small', {}, ` ${t.about}`)), h('span', {}, `${t.tasks.length} tasks`),
      mine ? h('button', { type: 'button', class: 'mini', title: 'Delete this template', onclick: () => { app.commit('Delete template', (d) => d.remove('templates', t.id)); draw(); } }, iconEl('trash')) : h('small', {}, 'Included')))));
  draw();
  const go = await dialog({ title: 'Project templates', wide: true, content: box, buttons: [{ label: 'Close', value: false }, { label: 'New project…', value: true, primary: true }] });
  if (go) newProject();
}

// ---- filters -------------------------------------------------------------------------------
export async function saveFilter() {
  const typed = app.filterText.trim();
  if (!typed) return;
  const v = await formDialog({ title: 'Save this filter', okLabel: 'Save filter', fields: [{ type: 'info', text: `It will show the tasks that match "${typed}"${app.scope.kind === 'project' ? ` in ${app.project.name}` : app.scope.kind === 'my' ? ' among your own tasks' : ''}.` }, { name: 'name', label: 'Name', value: typed.replace(/[:"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) }], validate: (x) => (x.name.trim() ? null : 'Give the filter a name.') });
  if (!v) return;
  const q = app.scopeQuery();
  q.text = [q.text, typed].filter(Boolean).join(' ');
  q.state = parseFilterText(typed).state || (app.prefs.showDone ? 'all' : 'open');
  const id = app.commit('Save filter', (d) => ops.saveFilter(d, v.name.trim(), q));
  if (id) { app.filterText = ''; app.setScope({ kind: 'filter', id }); }
}

// ---- workspace settings ---------------------------------------------------------------------
export async function workspaceSettings() {
  const s = app.state.settings;
  const w = { name: app.state.name, me: s.me, weekStart: s.weekStart, workdays: new Set(s.workdays), hoursPerDay: s.hoursPerDay, dateStyle: s.dateStyle, reminders: s.reminders, holidays: s.holidays.map((x) => ({ ...x })) };
  const hol = h('div', { class: 'erows' });
  const hDate = h('input', { type: 'date', 'aria-label': 'Day off' }), hName = txt('', { placeholder: 'Name, such as "New Year"', 'aria-label': 'Name of the day off', dataset: { enter: 'own' }, onkeydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); hol.querySelector('[data-action="add-holiday"]').click(); } } });
  const drawHol = () => hol.replaceChildren(...w.holidays.sort((a, b) => a.date.localeCompare(b.date)).map((x, i) => h('div', { class: 'erow hol' }, h('span', {}, x.date), h('span', {}, x.name), h('button', { type: 'button', class: 'mini', title: 'Remove', onclick: () => { w.holidays.splice(i, 1); drawHol(); } }, iconEl('close')))),
    h('div', { class: 'erow hol' }, hDate, hName, h('button', { type: 'button', dataset: { action: 'add-holiday' }, onclick: () => { if (!isDate(hDate.value)) return; w.holidays = w.holidays.filter((x) => x.date !== hDate.value); w.holidays.push({ date: hDate.value, name: hName.value.trim() }); hDate.value = ''; hName.value = ''; drawHol(); } }, 'Add')));
  drawHol();
  const e = err();
  const ok = await dialog({
    title: 'Workspace settings', wide: true,
    content: h('div', {},
      h('div', { class: 'grid3' }, F('Name of the workspace', txt(w.name, { id: 'wsName', oninput: (ev) => { w.name = ev.target.value; } }), 'span2'),
        F('You are', sel(app.state.people.map((p) => [p.id, p.name]), w.me, { onchange: (ev) => { w.me = ev.target.value; } })),
        F('Weeks start on', sel([[1, 'Monday'], [0, 'Sunday'], [6, 'Saturday']], w.weekStart, { onchange: (ev) => { w.weekStart = Number(ev.target.value); } })),
        F('Dates look like', sel([['short', '9 Mar 2026'], ['us', 'Mar 9, 2026'], ['iso', '2026-03-09']], w.dateStyle, { onchange: (ev) => { w.dateStyle = ev.target.value; } })),
        F('Hours in a working day', txt(w.hoursPerDay, { inputmode: 'decimal', oninput: (ev) => { w.hoursPerDay = Number(ev.target.value.replace(',', '.')); } }))),
      h('p', { class: 'sub' }, 'Working days'),
      h('div', { class: 'daypick' }, [1, 2, 3, 4, 5, 6, 0].map((dn) => h('label', {}, h('input', { type: 'checkbox', checked: w.workdays.has(dn), dataset: { day: String(dn) }, onchange: (ev) => { if (ev.target.checked) w.workdays.add(dn); else w.workdays.delete(dn); } }), dayName(dn, true)))),
      h('p', { class: 'sub' }, 'Days off (public holidays, shutdowns)'), hol,
      tick('Remind me about tasks that are due and reminders I set', w.reminders, { onchange: (ev) => { w.reminders = ev.target.checked; } })[0], e),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Save', value: true, primary: true, validate: () => { e.textContent = !w.name.trim() ? 'The workspace needs a name.' : !w.workdays.size ? 'Choose at least one working day.' : !(w.hoursPerDay >= 1 && w.hoursPerDay <= 24) ? 'Hours in a working day is a number from 1 to 24.' : ''; return !e.textContent; } }],
  });
  if (!ok) return;
  app.commit('Change workspace settings', (d) => {
    if (w.name.trim() !== d.s.name) d.rename(w.name.trim());
    d.settings({ me: w.me, weekStart: w.weekStart, workdays: [...w.workdays].sort(), hoursPerDay: w.hoursPerDay, dateStyle: w.dateStyle, reminders: w.reminders, holidays: w.holidays });
    for (const p of d.all('projects')) if (p.autoSchedule) applySchedule(d, p.id);
  });
}

// ---- people and labels -----------------------------------------------------------------------
export async function people() {
  const box = h('div', {});
  const draw = () => {
    const add = txt('', { placeholder: 'Name of a new person, then Enter', id: 'personAdd', dataset: { enter: 'own' }, onkeydown: (ev) => { if (ev.key !== 'Enter') return; ev.preventDefault(); ev.stopPropagation(); if (!add.value.trim()) return; app.commit('Add person', (d) => ops.addPerson(d, { name: add.value.trim() })); draw(); box.querySelector('#personAdd').focus(); } });
    box.replaceChildren(
      h('p', {}, 'The people you assign work to. They do not sign in: this workspace lives on your computer.'),
      h('div', { class: 'erows' }, h('div', { class: 'erow person head' }, h('span', {}), h('span', {}, 'Name'), h('span', {}, 'Role'), h('span', {}, 'Hours a day'), h('span', {}, 'Open tasks'), h('span', {})),
        app.state.people.map((p) => {
          const open = app.index.live.filter((t) => t.assignee === p.id && !app.index.done(t)).length;
          const upd = (patch, label = 'Edit person') => app.commit(label, (d) => ops.updatePerson(d, p.id, patch));
          return h('div', { class: `erow person${p.active ? '' : ' off'}`, dataset: { person: p.name } },
            swatch(() => p.colour, (c) => { upd({ colour: c }); }),
            txt(p.name, { 'aria-label': 'Name', onchange: (ev) => { if (ev.target.value.trim()) upd({ name: ev.target.value.trim() }); } }),
            txt(p.role, { placeholder: 'Role', 'aria-label': 'Role', onchange: (ev) => upd({ role: ev.target.value.trim() }) }),
            txt(p.capacity, { class: 'short', inputmode: 'decimal', 'aria-label': 'Hours a day', onchange: (ev) => { const n = Number(ev.target.value.replace(',', '.')); if (n >= 0 && n <= 24) upd({ capacity: n }); else draw(); } }),
            h('span', {}, String(open), p.id === app.me ? h('small', {}, ' (you)') : null),
            h('span', { class: 'btns' },
              h('button', { type: 'button', class: 'mini', title: p.active ? 'No longer on the team: keep their finished work but hide them from pickers' : 'Back on the team', onclick: () => { upd({ active: !p.active }, p.active ? 'Mark as left' : 'Bring back'); draw(); } }, iconEl(p.active ? 'minus' : 'plus')),
              h('button', { type: 'button', class: 'mini', title: 'Remove for good. Their tasks become unassigned', disabled: p.id === app.me, onclick: async () => { if (await confirmBox(`Remove ${p.name}?`, open ? `Their ${open} open task${open === 1 ? '' : 's'} will have nobody assigned.` : 'They are removed from the workspace.', 'Remove')) { app.commit('Remove person', (d) => ops.removePerson(d, p.id)); draw(); } } }, iconEl('trash'))));
        })), add);
  };
  draw();
  await dialog({ title: 'People', wide: true, content: box, buttons: [{ label: 'Done', value: true, primary: true }] });
}
export async function labels() {
  const box = h('div', {});
  const draw = () => {
    const add = txt('', { placeholder: 'Name of a new label, then Enter', id: 'labelAdd', dataset: { enter: 'own' }, onkeydown: (ev) => { if (ev.key !== 'Enter') return; ev.preventDefault(); ev.stopPropagation(); if (!add.value.trim()) return; app.commit('Add label', (d) => ops.addLabel(d, { name: add.value.trim() })); draw(); box.querySelector('#labelAdd').focus(); } });
    box.replaceChildren(h('div', { class: 'erows' }, app.state.labels.map((l) => {
      const used = app.index.live.filter((t) => t.labels.includes(l.id)).length;
      return h('div', { class: 'erow label', dataset: { label: l.name } }, swatch(() => l.colour, (c) => { app.commit('Edit label', (d) => ops.updateLabel(d, l.id, { colour: c })); }),
        txt(l.name, { 'aria-label': 'Label name', onchange: (ev) => { if (ev.target.value.trim()) app.commit('Rename label', (d) => ops.updateLabel(d, l.id, { name: ev.target.value.trim() })); } }),
        h('span', {}, `${used} task${used === 1 ? '' : 's'}`),
        h('button', { type: 'button', class: 'mini', title: 'Delete this label', onclick: () => { app.commit('Delete label', (d) => ops.removeLabel(d, l.id)); draw(); } }, iconEl('trash')));
    }), app.state.labels.length ? null : h('p', { class: 'placeholder' }, 'No labels yet.')), add);
  };
  draw();
  await dialog({ title: 'Labels', content: box, buttons: [{ label: 'Done', value: true, primary: true }] });
}

// ---- the bin -----------------------------------------------------------------------------------
export async function bin() {
  const box = h('div', {});
  const draw = () => {
    const gone = app.state.tasks.filter((t) => t.deletedAt).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    // Show a deleted group once, not each of its subtasks.
    const ids = new Set(gone.map((t) => t.id));
    const tops = gone.filter((t) => !(t.parent && ids.has(t.parent) && app.index.task(t.parent).deletedAt === t.deletedAt));
    box.replaceChildren(tops.length ? h('div', { class: 'erows' }, tops.map((t) => h('div', { class: 'erow bin', dataset: { key: app.index.key(t) } }, h('span', { class: 'key' }, app.index.key(t)), h('span', { class: 'ell' }, t.title), h('small', {}, fmtDate(localDay(t.deletedAt))),
      h('button', { type: 'button', onclick: () => { app.commit('Restore task', (d) => ops.restoreTask(d, t.id)); draw(); } }, 'Put back')))) : h('p', { class: 'placeholder' }, 'The bin is empty.'),
    tops.length ? h('p', {}, h('button', { type: 'button', dataset: { action: 'empty-bin' }, onclick: async () => { if (await confirmBox('Empty the bin?', `${gone.length} task${gone.length === 1 ? ' is' : 's are'} removed for good.`, 'Empty the bin')) { app.commit('Empty bin', (d) => ops.purgeTasks(d)); draw(); } } }, 'Empty the bin')) : null);
  };
  draw();
  await dialog({ title: 'Bin', wide: true, content: box, buttons: [{ label: 'Done', value: true, primary: true }] });
}

// ---- export --------------------------------------------------------------------------------------
export async function exportTasks(kind, name) {
  const idx = app.index;
  const base = safeName(name);
  if (kind === 'mspdi') {
    if (!app.project) { app.toast('Choose a project in the side panel first: a Microsoft Project file holds one project.'); return; }
    const res = await saveFile({ data: toMspdi(app.state, app.project.id), defaultName: `${base}.xml`, kind: 'xml', title: 'Export as Microsoft Project XML' });
    if (res) app.toast(`Exported ${res.name || 'the project'}. Open it in Microsoft Project with File, Open.`);
    return;
  }
  // In a project keep the outline order, so the file reads like the list.
  let tasks = app.tasks('all');
  if (app.project) { const want = new Set(tasks.map((t) => t.id)); tasks = idx.outline(app.project.id).map((r) => r.task).filter((t) => want.has(t.id)); }
  if (!tasks.length) { app.toast('There are no tasks here to export.'); return; }
  let res = null;
  if (kind === 'csv') res = await saveFile({ data: toCsv(exportRows(idx, tasks)), defaultName: `${base}.csv`, kind: 'csv', title: 'Export as CSV' });
  else if (kind === 'ics') res = await saveFile({ data: toIcs(idx, tasks, { name }), defaultName: `${base}.ics`, kind: 'ics', title: 'Export as calendar events' });
  else if (kind === 'xlsx') {
    const rows = exportRows(idx, tasks);
    const time = [['Date', 'Person', 'Project', 'Key', 'Task', 'Hours', 'Note']];
    for (const t of tasks) for (const en of t.time) time.push([en.date, (idx.person(en.person) || {}).name || '', idx.project(t.projectId).name, idx.key(t), t.title, en.hours, en.note]);
    const data = await busy('Writing the workbook…', async () => writeXlsx([{ name: 'Tasks', rows }, ...(time.length > 1 ? [{ name: 'Time', rows: time }] : [])]));
    res = await saveFile({ data, defaultName: `${base}.xlsx`, kind: 'xlsx', title: 'Export as an Excel workbook' });
  }
  if (res) app.toast(`Exported ${tasks.length} task${tasks.length === 1 ? '' : 's'}${res.name ? ` to ${res.name}` : ''}.`);
}

// ---- import ---------------------------------------------------------------------------------------
export async function importFile() {
  const [file] = await pickFiles({ kind: 'import', title: 'Bring in tasks from a file' });
  if (!file) return;
  const content = text(file.data).replace(/^﻿/, '');
  if (/\.xml$/i.test(file.name) || /^\s*<\?xml|^\s*<Project[\s>]/.test(content)) {
    let out = null;
    app.commit('Import project', (d) => { out = importMspdi(d, content, { name: file.name.replace(/\.[^.]+$/, '') }); });
    if (out) { app.setScope({ kind: 'project', id: out.projectId }); app.setView('timeline'); app.toast(`Brought in ${out.tasks} task${out.tasks === 1 ? '' : 's'}${out.people ? ` and ${out.people} ${out.people === 1 ? 'person' : 'people'}` : ''} from ${file.name}.`); }
    return;
  }
  let rows;
  try { rows = parseCsv(content).filter((r) => r.some((c) => String(c).trim())); } catch (ex) { app.toast(`${file.name}: ${ex.message}`, { error: true }); return; }
  if (rows.length < 2) { app.toast(`${file.name} has no rows of tasks under its heading row.`, { error: true }); return; }
  const header = rows[0], data = rows.slice(1);
  const map = guessMapping(header);
  const target = sel([...app.state.projects.map((p) => [p.id, p.name]), ['', 'A new project named after the file']], app.project ? app.project.id : '', { id: 'imProject' });
  const dayFirst = sel([['1', 'Day first (9/3/2026 is 9 March)'], ['0', 'Month first (9/3/2026 is 3 September)']], app.state.settings.dateStyle === 'us' ? '0' : '1', { id: 'imDates' });
  const colOptions = [['-1', 'Not in the file'], ...header.map((n, i) => [String(i), `${String(n || `Column ${i + 1}`).slice(0, 40)}`])];
  const selects = {};
  const e = err();
  const sample = (i) => (i >= 0 ? data.slice(0, 3).map((r) => String(r[i] ?? '').slice(0, 30)).filter(Boolean).join(' · ') : '');
  const mapRows = IMPORT_FIELDS.map(([f, label]) => {
    const eg = h('small', { class: 'ell' }, sample(map[f] ?? -1));
    selects[f] = sel(colOptions, String(map[f] ?? -1), { dataset: { field: f }, onchange: () => { eg.textContent = sample(Number(selects[f].value)); } });
    return h('div', { class: 'erow map' }, h('span', {}, label), selects[f], eg);
  });
  const ok = await dialog({
    title: `Bring in ${data.length} row${data.length === 1 ? '' : 's'} from ${file.name}`, wide: true,
    content: h('div', {}, h('p', {}, 'Check which column of the file holds what. Columns from Jira, Asana, Trello and Microsoft Project exports are recognised by name. Statuses, people and labels that do not exist yet are created.'),
      h('div', { class: 'grid3' }, F('Put the tasks in', target, 'span2'), F('Dates in the file', dayFirst)), h('div', { class: 'erows' }, mapRows), e),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Bring in', value: true, primary: true, validate: () => { e.textContent = Number(selects.title.value) < 0 ? 'Choose the column that holds the task names.' : ''; return !e.textContent; } }],
  });
  if (!ok) return;
  const mapping = Object.fromEntries(Object.entries(selects).map(([f, s]) => [f, Number(s.value)]));
  let made = null, pid = target.value;
  await busy('Bringing in the tasks…', async () => {
    app.commit('Import tasks', (d) => {
      if (!pid) pid = ops.addProject(d, { name: file.name.replace(/\.[^.]+$/, '') });
      made = importRows(d, pid, data, mapping, { dayFirst: dayFirst.value === '1', today: app.today });
    });
  });
  if (!made) return;
  app.setScope({ kind: 'project', id: pid }); app.setView('list');
  const extra = [made.people ? `${made.people} ${made.people === 1 ? 'person' : 'people'}` : '', made.labels ? `${made.labels} label${made.labels === 1 ? '' : 's'}` : '', made.statuses ? `${made.statuses} status${made.statuses === 1 ? '' : 'es'}` : ''].filter(Boolean);
  app.toast(`Brought in ${made.tasks} task${made.tasks === 1 ? '' : 's'}${extra.length ? `, and made ${extra.join(', ')}` : ''}.${made.skipped ? ` ${made.skipped} row${made.skipped === 1 ? ' had' : 's had'} no name and ${made.skipped === 1 ? 'was' : 'were'} left out.` : ''}`, { ms: 9000, action: { label: 'Undo', fn: () => app.store.undo() } });
}

// ---- help ----------------------------------------------------------------------------------------
export function shortcuts() {
  const mod = app.platform === 'darwin' ? '⌘' : 'Ctrl';
  const rows = [['N', 'New task'], [`${mod}+K`, 'Search tasks and commands'], ['F or /', 'Filter the tasks shown'], ['1 to 8', 'Switch view'], [`${mod}+Z, ${mod}+Shift+Z`, 'Undo, redo'], ['Esc', 'Close the task details'], [`${mod}+P`, 'Print'],
    ['', 'In the list'], ['↑ ↓', 'Move between tasks'], ['Enter', 'Open the task'], ['Space', 'Finish or reopen it'], ['E or F2', 'Rename it'], ['X', 'Tick it for a bulk change'], ['Tab, Shift+Tab', 'Make it a subtask, or move it out'], ['Delete', 'Move it to the bin'],
    ['', 'While typing a new task'], ['@ana  #bug  !high', 'Who does it, a label, the priority'], ['due:fri  due:+3  due:9mar', 'When it is due'], ['est:4', 'Hours it should take'],
    ['', 'In the filter box'], ['@ana  #bug  !high', 'A person, a label, a priority'], ['status:"in review"  priority:high', 'A status, a priority'], ['due:week  due:overdue', 'When it is due'], ['is:blocked  is:critical  is:done', 'Waiting, on a critical path, finished']];
  return dialog({ title: 'Keyboard shortcuts', content: h('table', { class: 'kv keys' }, rows.map(([k, v]) => (k ? h('tr', {}, h('td', {}, h('kbd', {}, k)), h('td', {}, v)) : h('tr', {}, h('th', { colSpan: 2 }, v))))) });
}
export function about() {
  const s = app.store ? app.state : null;
  return dialog({ title: 'About InSys Tracker', content: h('div', { class: 'about' }, h('img', { src: 'vendor/suite/icon.svg', alt: '' }),
    h('p', {}, h('b', {}, 'InSys Tracker'), ` ${app.version && app.version !== 'browser' ? `version ${app.version}` : ''}`),
    h('p', {}, 'Projects, tasks, boards, timelines and reports, kept in one file on your own computer. Part of the InSys office suite.'),
    s ? h('p', {}, `This workspace: ${s.projects.length} project${s.projects.length === 1 ? '' : 's'}, ${app.index.live.length} tasks, ${s.people.length} ${s.people.length === 1 ? 'person' : 'people'}.`) : null,
    app.path ? h('p', { class: 'path' }, app.path) : null) });
}
