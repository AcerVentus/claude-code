// Small building blocks used by every view: avatars, status pills, date text and
// the pop-up pickers for status, person, priority, labels and dates.
import { h, showMenu, closeMenu, dialog } from './ui.js';
import { iconEl } from './icons.js';
import { app } from './app.js';
import * as ops from './core/ops.js';
import { PRIORITIES, TYPES, statusOf, initials, COLOURS } from './core/model.js';
import { relativeDate, formatDate, parseDate, addDays, startOfWeek } from './core/dates.js';

export const CAT_COLOUR = { todo: 'var(--cat-todo)', doing: 'var(--cat-doing)', done: 'var(--cat-done)' };
export const TYPE_ICON = { task: 'check', milestone: 'diamond', bug: 'bug', feature: 'star', epic: 'bolt' };

export function avatar(person, cls = '') {
  if (!person) return h('span', { class: `avatar none ${cls}`, title: 'Unassigned' }, iconEl('user'));
  return h('span', { class: `avatar ${cls}`, style: { background: person.colour }, title: person.name }, initials(person.name));
}
export function statusPill(task) {
  const s = statusOf(app.index.project(task.projectId), task);
  return h('span', { class: `pill cat-${s.category}`, title: 'Status' }, h('i', {}), s.name);
}
export function prioFlag(task, withName = false) {
  const p = PRIORITIES.find((x) => x.id === task.priority);
  return h('span', { class: `prio prio-${p.id}`, title: `${p.name} priority`, style: { color: p.colour } }, iconEl('flag'), withName ? p.name : null);
}
export const labelChip = (l) => h('span', { class: 'chip', style: { '--c': l.colour } }, l.name);
export function labelChips(task) {
  return task.labels.map((id) => app.index.labels.get(id)).filter(Boolean).map(labelChip);
}
export const fmtDate = (d) => relativeDate(d, app.today, app.state.settings.dateStyle);
export const fmtFull = (d) => (d ? formatDate(d, { style: app.state.settings.dateStyle === 'iso' ? 'iso' : 'long' }) : '');
/** The due date in words, red when it has passed and the task is not finished. */
export function dueText(task) {
  const due = app.index.rollup(task).due;
  if (!due) return h('span', { class: 'due none' }, '');
  const late = due < app.today && !app.index.done(task);
  return h('span', { class: `due${late ? ' late' : due === app.today && !app.index.done(task) ? ' today' : ''}`, title: fmtFull(due) }, fmtDate(due));
}
export function typeIcon(task) { if (task.type === 'task') return null; return h('span', { class: `type type-${task.type}`, title: TYPES.find((t) => t.id === task.type).name }, iconEl(TYPE_ICON[task.type])); }
export function progressBar(pct, cls = '') { return h('span', { class: `bar ${cls}`, title: `${pct}% done` }, h('i', { style: { width: `${pct}%` } })); }
export const hoursText = (n) => (n == null ? '' : `${Math.round(n * 10) / 10}h`);
/** The round button that finishes or reopens a task. */
export function doneToggle(task) {
  const done = app.index.done(task);
  const project = app.index.project(task.projectId);
  return h('button', {
    class: `donebox${done ? ' on' : ''}${task.type === 'milestone' ? ' ms' : ''}`, title: done ? 'Finished. Click to reopen' : 'Mark as done', 'aria-pressed': String(done),
    onclick: (e) => {
      e.stopPropagation();
      const target = done ? (project.statuses.find((s) => s.category === 'doing') || project.statuses[0]) : project.statuses.find((s) => s.category === 'done');
      app.commit(done ? 'Reopen task' : 'Finish task', (d) => ops.updateTask(d, task.id, { status: target.id }));
    },
  }, done ? iconEl('check') : null);
}

// ---- pickers -------------------------------------------------------------------
const update = (ids, patch, label) => app.commit(label, (d) => ops.bulkUpdate(d, ids, patch));

export function pickStatus(anchor, ids) {
  const first = app.index.task(ids[0]);
  const project = app.index.project(first.projectId);
  const same = ids.every((id) => app.index.task(id).projectId === project.id);
  const items = same
    ? project.statuses.map((s) => ({ label: s.name, checked: ids.length === 1 ? first.status === s.id : undefined, id: `status-${s.name}`, fn: () => update(ids, { status: s.id }, 'Change status') }))
    // Tasks from several projects: offer the three kinds of status, and use each project's first of that kind.
    : [['todo', 'Not started'], ['doing', 'In progress'], ['done', 'Done']].map(([cat, label]) => ({ label, id: `status-${cat}`, fn: () => app.commit('Change status', (d) => { for (const id of ids) { const t = d.task(id); const p = d.project(t.projectId); ops.updateTask(d, id, { status: (p.statuses.find((s) => s.category === cat) || p.statuses[0]).id }); } }) }));
  return showMenu(anchor, [{ heading: 'Status' }, ...items]);
}
export function pickPerson(anchor, current, fn, { none = 'Unassigned', heading = 'Assignee' } = {}) {
  const people = app.state.people.filter((p) => p.active || p.id === current);
  return showMenu(anchor, [{ heading },
    ...people.map((p) => ({ el: h('button', { role: 'menuitem', dataset: { id: `person-${p.name}` }, onclick: () => { closeMenu(); fn(p.id); } }, avatar(p, 'sm'), h('span', { class: 'grow' }, p.name, p.id === app.me ? h('small', {}, ' (me)') : null), current === p.id ? h('span', { class: 'tick' }, '✓') : null) })),
    '-', { label: none, id: 'person-none', fn: () => fn(null) }]);
}
export const pickAssignee = (anchor, ids) => pickPerson(anchor, ids.length === 1 ? app.index.task(ids[0]).assignee : undefined, (p) => update(ids, { assignee: p }, 'Assign'));
export function pickPriority(anchor, ids) {
  const cur = ids.length === 1 ? app.index.task(ids[0]).priority : null;
  return showMenu(anchor, [{ heading: 'Priority' }, ...PRIORITIES.map((p) => ({ el: h('button', { role: 'menuitem', dataset: { id: `prio-${p.id}` }, onclick: () => { closeMenu(); update(ids, { priority: p.id }, 'Change priority'); } }, h('span', { class: 'prio', style: { color: p.colour } }, iconEl('flag')), h('span', { class: 'grow' }, p.name), cur === p.id ? h('span', { class: 'tick' }, '✓') : null) }))]);
}
export function pickLabels(anchor, ids) {
  const draw = () => {
    const input = h('input', { type: 'text', placeholder: 'Find or create a label', onkeydown: (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      const name = input.value.trim();
      app.commit('Add label', (d) => { const l = ops.addLabel(d, { name }); for (const id of ids) { const t = d.task(id); if (!t.labels.includes(l)) ops.updateTask(d, id, { labels: [...t.labels, l] }); } });
      pickLabels(anchor, ids);
    }, oninput: () => { for (const b of menu.querySelectorAll('button[data-name]')) b.hidden = !b.dataset.name.includes(input.value.trim().toLowerCase()); } });
    const menu = showMenu(anchor, [{ heading: 'Labels' }, { el: h('div', { class: 'menu-input' }, input) },
      ...app.state.labels.map((l) => {
        const on = ids.every((id) => app.index.task(id).labels.includes(l.id));
        return { el: h('button', { role: 'menuitem', dataset: { name: l.name.toLowerCase(), id: `label-${l.name}` }, onclick: () => {
          app.commit('Change labels', (d) => { for (const id of ids) { const t = d.task(id); ops.updateTask(d, id, { labels: on ? t.labels.filter((x) => x !== l.id) : [...new Set([...t.labels, l.id])] }); } });
          pickLabels(anchor, ids);
        } }, h('span', { class: 'tick' }, on ? '✓' : ''), labelChip(l)) };
      })]);
    input.focus();
    return menu;
  };
  return draw();
}
/** A small pop-up for choosing a date: a date box, a place to type ("fri", "+3", "9 mar") and shortcuts. */
export function pickDate(anchor, value, fn, { heading = 'Date', clear = 'No date' } = {}) {
  const dayFirst = app.state.settings.dateStyle !== 'us';
  const box = h('input', { type: 'date', value: value || '', onchange: () => { if (box.value) { closeMenu(); fn(box.value); } } });
  const typed = h('input', { type: 'text', placeholder: 'or type: fri, +3, 9 mar', onkeydown: (e) => {
    if (e.key !== 'Enter') return;
    const d = parseDate(typed.value, app.today, dayFirst);
    if (d) { closeMenu(); fn(d); } else typed.classList.add('bad');
  } });
  const ws = startOfWeek(app.today, app.state.settings.weekStart);
  const menu = showMenu(anchor, [{ heading }, { el: h('div', { class: 'menu-input' }, box, typed) },
    { label: 'Today', id: 'date-today', fn: () => fn(app.today) }, { label: 'Tomorrow', id: 'date-tomorrow', fn: () => fn(addDays(app.today, 1)) },
    { label: 'End of this week', fn: () => fn(app.index.cal.snap(addDays(ws, 6), -1)) }, { label: 'Next week', id: 'date-nextweek', fn: () => fn(addDays(ws, 7)) },
    { label: 'In two weeks', fn: () => fn(addDays(app.today, 14)) }, '-', { label: clear, id: 'date-none', disabled: !value, fn: () => fn(null) }]);
  typed.focus();
  return menu;
}
export function pickColour(anchor, current, fn) {
  return showMenu(anchor, [{ heading: 'Colour' }, { el: h('div', { class: 'swatches' }, COLOURS.map((c) => h('button', { class: `swatch${c === current ? ' on' : ''}`, style: { background: c }, title: c, onclick: () => { closeMenu(); fn(c); } }))) }]);
}

/**
 * A dialog for choosing a task: type to search. `allow(task)` leaves out tasks that cannot be chosen.
 * Resolves with the task's id or null.
 */
export function pickTask({ title = 'Choose a task', allow = () => true, projectId = null } = {}) {
  let done;
  const list = h('div', { class: 'pick-list' });
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = app.index.live.filter((t) => allow(t) && (!projectId || t.projectId === projectId) && words.every((w) => `${app.index.key(t)} ${t.title}`.toLowerCase().includes(w))).slice(0, 60);
    list.replaceChildren(...found.map((t) => h('button', { class: 'pick', dataset: { key: app.index.key(t) }, onclick: () => done(t.id) }, h('span', { class: 'key' }, app.index.key(t)), h('span', { class: 'grow' }, t.title), statusPill(t))),
      found.length ? '' : h('div', { class: 'empty' }, 'No task matches.'));
  };
  const input = h('input', { type: 'text', placeholder: 'Type a name or a number, such as WEB-12', oninput: draw, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); const first = list.querySelector('.pick'); if (first) first.click(); } } });
  draw();
  return dialog({ title, content: h('div', {}, input, list), buttons: [{ label: 'Cancel', value: null }], onOpen: (_box, close) => { done = close; } });
}

/** Text with links made clickable and simple marks: **bold**, *italic*, `code`, lines starting with "- ". Built as elements, never as HTML. */
export function richText(text) {
  const out = h('div', { class: 'rich' });
  const inline = (line, into) => {
    const re = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|https?:\/\/[^\s<>()]+[^\s<>().,;:!?])/g;
    let last = 0;
    for (let m; (m = re.exec(line));) {
      if (m.index > last) into.append(line.slice(last, m.index));
      const s = m[0];
      if (s.startsWith('**')) into.append(h('b', {}, s.slice(2, -2)));
      else if (s.startsWith('`')) into.append(h('code', {}, s.slice(1, -1)));
      else if (s.startsWith('*')) into.append(h('i', {}, s.slice(1, -1)));
      else into.append(h('a', { href: s, target: '_blank', rel: 'noopener noreferrer' }, s));
      last = m.index + s.length;
    }
    if (last < line.length) into.append(line.slice(last));
  };
  let ul = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*[-*]\s+(.*)$/.exec(line);
    if (m) { if (!ul) { ul = h('ul'); out.append(ul); } const li = h('li'); inline(m[1], li); ul.append(li); continue; }
    ul = null;
    const p = h('p'); inline(line, p); out.append(p);
  }
  return out;
}
