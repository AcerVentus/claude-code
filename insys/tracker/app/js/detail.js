// The details panel: everything about one task, on the right of the window.
import { h, showMenu, formDialog } from './ui.js';
import { iconEl } from './icons.js';
import { app } from './app.js';
import * as ops from './core/ops.js';
import { TYPES, DEP_TYPES, newId, statusOf } from './core/model.js';
import { describeRecur } from './core/recur.js';
import { localDay } from './core/reports.js';
import { avatar, statusPill, prioFlag, labelChips, fmtDate, fmtFull, hoursText, doneToggle, typeIcon, progressBar, pickStatus, pickAssignee, pickPriority, pickLabels, pickDate, pickTask, richText, TYPE_ICON } from './widgets.js';
import { taskMenu } from './views/list.js';
import * as dialogs from './dialogs.js';

let tab = 'comments', stale = false, wired = false;
const typing = (root) => { const a = document.activeElement; return !!a && root.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'range', 'radio'].includes(a.type))); };
const set = (id, patch, label = 'Edit task') => app.commit(label, (d) => ops.updateTask(d, id, patch));
const when = (stamp) => { const d = new Date(stamp); return Number.isNaN(d.getTime()) ? '' : `${fmtDate(localDay(stamp))}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** A text box that saves when you leave it or press Enter. */
function field(value, save, attrs = {}) {
  const input = h('input', { type: 'text', value: value ?? '', ...attrs });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); else if (e.key === 'Escape') { input.value = value ?? ''; input.blur(); } });
  input.addEventListener('change', () => save(input.value));
  return input;
}
const number = (value, save, attrs = {}) => field(value ?? '', (v) => { const n = v.trim() === '' ? null : Number(v.replace(',', '.')); if (n === null || (Number.isFinite(n) && n >= 0)) save(n); else app.render(); }, { inputmode: 'decimal', class: 'short', ...attrs });

function timerText() {
  const t = app.prefs.timer;
  if (!t) return '';
  const s = Math.max(0, Math.floor((Date.now() - t.at) / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
setInterval(() => { const el = document.getElementById('timerClock'); if (el) el.textContent = timerText(); }, 1000);
function stopTimer() {
  const t = app.prefs.timer;
  if (!t) return;
  app.prefs.timer = null; app.savePrefs();
  const hours = Math.max(0.02, Math.round(((Date.now() - t.at) / 3600000) * 100) / 100);
  if (app.index.task(t.id)) app.commit('Log time', (d) => ops.logTime(d, t.id, { date: app.today, hours, note: 'Timer' }));
  app.toast(`Logged ${hoursText(hours)}.`);
}

function repeatDialog(t) {
  const r = t.recur || { freq: 'none', interval: 1, weekdays: [], until: '', from: 'due' };
  return formDialog({
    title: 'Repeat this task', okLabel: 'Save',
    fields: [
      { type: 'info', text: 'When a repeating task is finished, the next one is made for you with the same details.' },
      { name: 'freq', label: 'Repeats', type: 'select', value: r.freq, options: [['none', 'Does not repeat'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['yearly', 'Every year']].map(([value, label]) => ({ value, label })) },
      { name: 'interval', label: 'Every how many (days, weeks, months or years)', type: 'number', value: r.interval, min: 1, max: 365 },
      { name: 'from', label: 'Count the next one from', type: 'select', value: r.from, options: [{ value: 'due', label: 'The due date' }, { value: 'done', label: 'The day it is finished' }] },
      { name: 'until', label: 'Stop after (leave empty to go on)', type: 'date', value: r.until || '' },
    ],
  }).then((v) => { if (v) set(t.id, { recur: v.freq === 'none' ? null : { freq: v.freq, interval: Math.max(1, Math.round(v.interval) || 1), weekdays: [], until: v.until || null, from: v.from } }, 'Change repeat'); });
}

function build(t) {
  const idx = app.index, project = idx.project(t.projectId), r = idx.rollup(t);
  const kids = idx.children(t.id), parent = idx.parentOf(t);
  const row = (label, control, cls = '') => h('div', { class: `frow ${cls}` }, h('span', { class: 'flabel' }, label), h('div', { class: 'fval' }, control));
  const fbtn = (content, onclick, data) => h('button', { class: 'fbtn', dataset: { field: data }, onclick: (e) => onclick(e.currentTarget) }, content);
  const sprintList = app.state.sprints.filter((s) => s.projectId === t.projectId && s.state !== 'done');

  // title
  const title = h('textarea', { class: 'dtitle', rows: 1, 'aria-label': 'Task name', id: 'detailTitle' });
  title.value = t.title;
  const grow = () => { title.style.height = 'auto'; title.style.height = `${title.scrollHeight}px`; };
  title.addEventListener('input', grow);
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur(); } else if (e.key === 'Escape') { title.value = t.title; title.blur(); } });
  title.addEventListener('change', () => { if (title.value.trim()) set(t.id, { title: title.value.trim() }, 'Rename task'); else title.value = t.title; });
  requestAnimationFrame(grow);

  // description: shown as text, becomes a box to type in when clicked
  const desc = h('div', { class: 'ddesc', id: 'detailDesc' });
  const showDesc = () => {
    desc.replaceChildren(t.description ? richText(t.description) : h('p', { class: 'placeholder' }, 'Add a description…'));
    desc.onclick = (e) => {
      if (e.target.closest('a')) return;
      const box = h('textarea', { rows: Math.min(16, Math.max(4, t.description.split('\n').length + 1)), placeholder: 'What needs doing? You can use **bold**, *italic*, `code`, lists with "- " and web links.' });
      box.value = t.description;
      box.addEventListener('blur', () => { if (box.value !== t.description) set(t.id, { description: box.value }, 'Edit description'); else showDesc(); });
      box.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { box.value = t.description; box.blur(); } });
      desc.onclick = null; desc.replaceChildren(box); box.focus();
    };
  };
  showDesc();

  // subtasks
  const sub = h('input', { type: 'text', placeholder: 'Add a subtask and press Enter', id: 'subAdd', onkeydown: (e) => {
    if (e.key !== 'Enter' || !sub.value.trim()) return;
    app.focusAfter = '#subAdd';
    app.commit('Add subtask', (d) => ops.addTask(d, { projectId: t.projectId, parent: t.id, title: sub.value.trim(), assignee: t.assignee }));
    stale = false; app.render(); sub.blur();
  } });
  // checklist
  const setList = (list, label) => set(t.id, { checklist: list }, label);
  const chk = h('input', { type: 'text', placeholder: 'Add a checklist item and press Enter', id: 'chkAdd', onkeydown: (e) => {
    if (e.key !== 'Enter' || !chk.value.trim()) return;
    app.focusAfter = '#chkAdd';
    setList([...t.checklist, { id: newId('c'), text: chk.value.trim(), done: false }], 'Add checklist item'); chk.blur();
  } });
  // dependencies
  const preds = t.deps.map((d) => ({ d, task: idx.task(d.id) })).filter((x) => x.task && !x.task.deletedAt);
  const succs = idx.successors.get(t.id) || [];
  const depRow = ({ d, task }) => h('div', { class: 'drow', dataset: { dep: idx.key(task) } },
    h('button', { class: 'linkish', onclick: () => app.openTask(task.id) }, h('span', { class: 'key' }, idx.key(task)), task.title), statusPill(task),
    h('select', { title: 'How the two tasks are linked', onchange: (e) => app.commit('Change link', (dr) => ops.addDependency(dr, t.id, task.id, e.target.value, d.lag)) }, DEP_TYPES.map((x) => h('option', { value: x.id, selected: x.id === d.type, title: x.hint }, x.name))),
    h('label', { class: 'lag', title: 'Working days to wait in between (negative for an overlap)' }, field(d.lag, (v) => { const n = Math.round(Number(v)); if (Number.isFinite(n)) app.commit('Change waiting time', (dr) => ops.addDependency(dr, t.id, task.id, d.type, n)); else app.render(); }, { class: 'short', inputmode: 'numeric', 'aria-label': 'Waiting days' }), 'days'),
    h('button', { class: 'mini', title: 'Remove this link', onclick: () => app.commit('Remove link', (dr) => ops.removeDependency(dr, t.id, task.id)) }, iconEl('close')));
  // time
  const running = app.prefs.timer && app.prefs.timer.id === t.id;
  // comments and history
  const comment = h('textarea', { rows: 2, placeholder: 'Write a comment. Ctrl+Enter to post.', id: 'commentBox', onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) post(); } });
  const post = () => { if (!comment.value.trim()) return; const text = comment.value.trim(); comment.value = ''; comment.blur(); app.commit('Comment', (d) => ops.addComment(d, t.id, text)); };
  const custom = project.fields.map((f) => {
    const v = t.fields[f.id];
    const save = (val) => set(t.id, { fields: { ...t.fields, [f.id]: val } }, `Change ${f.name}`);
    let control;
    if (f.type === 'checkbox') control = h('input', { type: 'checkbox', checked: !!v, onchange: (e) => save(e.target.checked) });
    else if (f.type === 'select') control = h('select', { onchange: (e) => save(e.target.value) }, h('option', { value: '' }, ''), f.options.map((o) => h('option', { value: o, selected: o === v }, o)));
    else if (f.type === 'date') control = fbtn(v ? fmtDate(v) : h('span', { class: 'placeholder' }, 'None'), (el) => pickDate(el, v || null, save, { heading: f.name }));
    else if (f.type === 'number') control = number(v, save);
    else control = field(v, save);
    return row(f.name, control);
  });

  return h('div', { class: 'dwrap', dataset: { task: t.id } },
    h('div', { class: 'dhead' },
      doneToggle(t), h('span', { class: 'key' }, idx.key(t)),
      h('button', { class: 'fbtn type', title: 'Type', dataset: { field: 'type' }, onclick: (e) => showMenu(e.currentTarget, [{ heading: 'Type' }, ...TYPES.map((x) => ({ el: h('button', { role: 'menuitem', disabled: x.id === 'milestone' && kids.length > 0, onclick: () => { document.body.click(); set(t.id, { type: x.id }, 'Change type'); } }, iconEl(TYPE_ICON[x.id]), h('span', { class: 'grow' }, x.name), t.type === x.id ? '✓' : '') }))]) }, typeIcon(t), TYPES.find((x) => x.id === t.type).name),
      h('span', { class: 'grow' }),
      h('button', { class: 'tb', title: 'More', dataset: { action: 'task-menu' }, onclick: (e) => taskMenu(t, e.currentTarget) }, iconEl('more')),
      h('button', { class: 'tb', title: 'Close (Esc)', dataset: { action: 'close-task' }, onclick: () => app.closeTask() }, iconEl('close'))),
    h('div', { class: 'dbody', dataset: { scroll: 'detail' } },
      parent ? h('button', { class: 'crumb linkish', onclick: () => app.openTask(parent.id) }, iconEl('up'), `${idx.key(parent)} ${parent.title}`) : null,
      title,
      h('div', { class: 'fgrid' },
        row('Project', h('span', { class: 'ro' }, h('span', { class: 'dot', style: { background: project.colour } }), project.name)),
        row('Status', fbtn(statusPill(t), (el) => pickStatus(el, [t.id]), 'status')),
        row('Assignee', fbtn([avatar(idx.person(t.assignee), 'sm'), idx.person(t.assignee) ? idx.person(t.assignee).name : h('span', { class: 'placeholder' }, 'Nobody')], (el) => pickAssignee(el, [t.id]), 'assignee')),
        row('Priority', fbtn(prioFlag(t, true), (el) => pickPriority(el, [t.id]), 'priority')),
        r.summary
          ? row('Dates', h('span', { class: 'ro', title: 'A task with subtasks spans its subtasks' }, r.start ? `${fmtDate(r.start)} to ${fmtDate(r.due)}` : 'From its subtasks'))
          : t.type === 'milestone'
            ? row('Date', fbtn(t.due ? fmtFull(t.due) : h('span', { class: 'placeholder' }, 'No date'), (el) => pickDate(el, t.due, (v) => set(t.id, { due: v, start: v }, 'Change date')), 'due'))
            : [row('Start', fbtn(t.start ? fmtFull(t.start) : h('span', { class: 'placeholder' }, 'No start date'), (el) => pickDate(el, t.start, (v) => set(t.id, { start: v }, 'Change start date'), { heading: 'Start date' }), 'start')),
              row('Due', fbtn(t.due ? h('span', { class: t.due < app.today && !idx.done(t) ? 'late' : '' }, fmtFull(t.due)) : h('span', { class: 'placeholder' }, 'No due date'), (el) => pickDate(el, t.due, (v) => set(t.id, { due: v }, 'Change due date'), { heading: 'Due date' }), 'due'))],
        row('Progress', r.summary ? [progressBar(r.progress), h('small', {}, ` ${r.progress}% (from subtasks)`)] : [h('input', { type: 'range', min: 0, max: 100, step: 5, value: r.progress, 'aria-label': 'Progress', id: 'detailProgress', onchange: (e) => set(t.id, { progress: Number(e.target.value) }, 'Change progress') }), h('small', {}, ` ${r.progress}%`)]),
        row('Estimate', r.summary ? h('span', { class: 'ro' }, `${hoursText(r.estimate)} in subtasks`) : [number(t.estimate, (v) => set(t.id, { estimate: v }, 'Change estimate'), { 'aria-label': 'Estimate in hours', id: 'detailEstimate' }), h('small', {}, ' hours')]),
        row('Points', r.summary ? h('span', { class: 'ro' }, String(r.points)) : number(t.points, (v) => set(t.id, { points: v }, 'Change points'), { 'aria-label': 'Points' })),
        sprintList.length || t.sprint ? row('Sprint', h('select', { onchange: (e) => set(t.id, { sprint: e.target.value || null }, 'Change sprint') }, h('option', { value: '' }, 'Backlog'), app.state.sprints.filter((s) => s.projectId === t.projectId && (s.state !== 'done' || s.id === t.sprint)).map((s) => h('option', { value: s.id, selected: s.id === t.sprint }, s.name)))) : null,
        row('Labels', fbtn(t.labels.length ? labelChips(t) : h('span', { class: 'placeholder' }, 'None'), (el) => pickLabels(el, [t.id]), 'labels')),
        row('Repeat', fbtn(t.recur ? [iconEl('repeat'), describeRecur(t.recur)] : h('span', { class: 'placeholder' }, 'Does not repeat'), () => repeatDialog(t), 'repeat')),
        row('Reminder', [h('input', { type: 'datetime-local', value: t.reminder || '', 'aria-label': 'Reminder', onchange: (e) => set(t.id, { reminder: e.target.value || null }, 'Change reminder') })]),
        custom,
      ),
      h('h4', {}, 'Description'), desc,
      t.type === 'milestone' ? null : [h('h4', {}, 'Subtasks', kids.length ? h('span', { class: 'count' }, `${kids.filter((k) => idx.done(k)).length}/${kids.length}`) : null),
        h('div', { class: 'sublist' }, kids.map((k) => h('div', { class: `srow${idx.done(k) ? ' done' : ''}` }, doneToggle(k), h('button', { class: 'linkish grow', onclick: () => app.openTask(k.id) }, k.title), avatar(idx.person(k.assignee), 'sm'))), sub)],
      h('h4', {}, 'Checklist', t.checklist.length ? h('span', { class: 'count' }, `${t.checklist.filter((c) => c.done).length}/${t.checklist.length}`) : null),
      h('div', { class: 'sublist' }, t.checklist.map((c) => h('label', { class: `srow${c.done ? ' done' : ''}` },
        h('input', { type: 'checkbox', checked: c.done, onchange: () => setList(t.checklist.map((x) => (x.id === c.id ? { ...x, done: !x.done } : x)), 'Tick checklist item') }), h('span', { class: 'grow' }, c.text),
        h('button', { class: 'mini', title: 'Remove', onclick: (e) => { e.preventDefault(); setList(t.checklist.filter((x) => x.id !== c.id), 'Remove checklist item'); } }, iconEl('close')))), chk),
      h('h4', {}, 'Waits for', h('button', { class: 'mini', title: 'Add a task this one waits for', dataset: { action: 'add-dep' }, onclick: async () => { const pred = await pickTask({ title: `What must happen before "${t.title}"?`, allow: (x) => x.id !== t.id && !t.deps.some((d) => d.id === x.id) }); if (pred) app.commit('Link tasks', (d) => ops.addDependency(d, t.id, pred)); } }, iconEl('plus'))),
      preds.length ? h('div', { class: 'sublist' }, preds.map(depRow)) : h('p', { class: 'placeholder' }, 'Nothing. Add a task that has to finish first.'),
      succs.length ? [h('h4', {}, 'Holds up'), h('div', { class: 'sublist' }, succs.map((s) => h('div', { class: 'drow' }, h('button', { class: 'linkish', onclick: () => app.openTask(s.task.id) }, h('span', { class: 'key' }, idx.key(s.task)), s.task.title), statusPill(s.task))))] : null,
      h('h4', {}, 'Time', h('span', { class: 'count' }, `${hoursText(r.logged) || '0h'}${r.estimate ? ` of ${hoursText(r.estimate)}` : ''} logged`)),
      h('div', { class: 'timebar' },
        running ? h('button', { class: 'tb on', dataset: { action: 'timer' }, onclick: stopTimer }, iconEl('stop'), h('span', { id: 'timerClock' }, timerText()), ' Stop and log')
          : h('button', { class: 'tb', dataset: { action: 'timer' }, onclick: () => { if (app.prefs.timer) stopTimer(); app.prefs.timer = { id: t.id, at: Date.now() }; app.savePrefs(); app.render(); } }, iconEl('play'), 'Start timer'),
        h('button', { class: 'tb', dataset: { action: 'log-time' }, onclick: () => dialogs.logTime(t.id) }, iconEl('plus'), 'Log time')),
      t.time.length ? h('div', { class: 'sublist' }, [...t.time].sort((a, b) => b.date.localeCompare(a.date)).map((e) => h('div', { class: 'srow time' }, h('span', { class: 'key' }, fmtDate(e.date)), h('b', {}, hoursText(e.hours)), h('span', { class: 'grow ell' }, [(idx.person(e.person) || {}).name, e.note].filter(Boolean).join(' · ')),
        h('button', { class: 'mini', title: 'Remove this entry', onclick: () => set(t.id, { time: t.time.filter((x) => x.id !== e.id) }, 'Remove time entry') }, iconEl('close'))))) : null,
      h('h4', {}, 'Links', h('button', { class: 'mini', title: 'Add a link to a web page or document', dataset: { action: 'add-link' }, onclick: async () => {
        const v = await formDialog({ title: 'Add a link', okLabel: 'Add', fields: [{ name: 'url', label: 'Web address', placeholder: 'https://' }, { name: 'title', label: 'Name (optional)' }], validate: (x) => (/^(https?:\/\/|mailto:)\S+$/i.test(x.url.trim()) ? null : 'Enter a web address that starts with https:// or http://') });
        if (v) set(t.id, { links: [...t.links, { id: newId('k'), url: v.url.trim(), title: v.title.trim() }] }, 'Add link');
      } }, iconEl('plus'))),
      t.links.length ? h('div', { class: 'sublist' }, t.links.map((l) => h('div', { class: 'srow' }, iconEl('link'), h('a', { href: l.url, class: 'grow ell', title: l.url }, l.title || l.url), h('button', { class: 'mini', title: 'Remove', onclick: () => set(t.id, { links: t.links.filter((x) => x.id !== l.id) }, 'Remove link') }, iconEl('close'))))) : null,
      h('div', { class: 'tabs dtabs' },
        h('button', { class: `tab${tab === 'comments' ? ' active' : ''}`, onclick: () => { tab = 'comments'; app.render(); } }, `Comments${t.comments.length ? ` (${t.comments.length})` : ''}`),
        h('button', { class: `tab${tab === 'history' ? ' active' : ''}`, dataset: { tab: 'history' }, onclick: () => { tab = 'history'; app.render(); } }, 'History')),
      tab === 'comments'
        ? h('div', { class: 'comments' }, t.comments.map((c) => h('div', { class: 'comment' }, avatar(idx.person(c.author), 'sm'), h('div', { class: 'grow' }, h('div', { class: 'chead' }, h('b', {}, (idx.person(c.author) || {}).name || (c.author ? 'Someone' : 'A rule')), h('small', {}, when(c.at)),
          h('button', { class: 'mini', title: 'Delete this comment', onclick: () => set(t.id, { comments: t.comments.filter((x) => x.id !== c.id) }, 'Delete comment') }, iconEl('close'))), richText(c.text)))),
        h('div', { class: 'cbox' }, comment, h('button', { class: 'primary', dataset: { action: 'post-comment' }, onclick: post }, 'Comment')))
        : h('div', { class: 'history' },
          [...t.history].reverse().map((x) => h('div', { class: 'hrow' }, h('small', {}, when(x.at)), h('span', {}, h('b', {}, (idx.person(x.by) || {}).name || 'Someone'), ` changed ${x.field === 'due' ? 'the due date' : x.field === 'start' ? 'the start date' : x.field === 'parent' ? 'the parent task' : `the ${x.field}`}${x.from ? ` from ${x.from}` : ''} to ${x.to || 'nothing'}`))),
          h('div', { class: 'hrow' }, h('small', {}, when(t.createdAt)), h('span', {}, h('b', {}, (idx.person(t.createdBy) || {}).name || 'Someone'), ' created the task')),
          t.completedAt ? h('div', { class: 'hrow' }, h('small', {}, when(t.completedAt)), h('span', {}, `Finished: ${statusOf(project, t).name}`)) : null),
    ));
}

export function renderDetail(el) {
  if (!wired) {
    wired = true;
    el.addEventListener('focusout', () => setTimeout(() => { if (stale && !typing(el)) { stale = false; app.render(); } }, 0));
  }
  if (!app.detailId) { el.hidden = true; el.replaceChildren(); stale = false; return; }
  const t = app.index.task(app.detailId);
  el.hidden = false;
  // Do not pull the text box out from under someone who is typing; redraw when they leave it.
  if (typing(el) && el.firstChild && el.firstChild.dataset.task === t.id) { stale = true; return; }
  stale = false;
  el.replaceChildren(build(t));
}
