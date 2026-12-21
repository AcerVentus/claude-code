// Overview: where things stand. Numbers, projects, what is coming up and what happened lately.
import { h } from '../ui.js';
import { iconEl } from '../icons.js';
import { app } from '../app.js';
import { summary, byStatus, projectHealth, localDay } from '../core/reports.js';
import { criticalPath } from '../core/schedule.js';
import { sortTasks } from '../core/query.js';
import { avatar, dueText, doneToggle, progressBar, fmtDate, fmtFull, typeIcon, prioFlag, CAT_COLOUR } from '../widgets.js';
import { splitBar } from '../charts.js';
import * as dialogs from '../dialogs.js';

const tile = (label, value, { note = '', cls = '', filter = null } = {}) => h(filter ? 'button' : 'div', {
  class: `stat ${cls}`, dataset: { stat: label }, title: filter ? 'Show these tasks in the list' : null,
  onclick: filter ? () => { app.filterText = filter; app.setView('list'); } : null,
}, h('span', {}, label), h('b', {}, String(value)), h('small', {}, note));

const taskLine = (t) => h('div', { class: `tline${app.index.done(t) ? ' done' : ''}`, dataset: { key: app.index.key(t) }, onclick: () => app.openTask(t.id) },
  doneToggle(t), typeIcon(t), h('span', { class: 'grow ell' }, t.title), app.scope.kind === 'project' ? null : h('small', { class: 'ell proj' }, app.index.project(t.projectId).name),
  prioFlag(t), dueText(t), avatar(app.index.person(t.assignee), 'sm'));

function projectCard(p) {
  const hl = projectHealth(app.index, p.id, app.today);
  return h('button', { class: 'pcard', dataset: { project: p.key }, onclick: () => app.setScope({ kind: 'project', id: p.id }) },
    h('div', { class: 'phead' }, h('span', { class: 'dot', style: { background: p.colour } }), h('b', { class: 'grow ell' }, p.name), h('span', { class: `health ${hl.state}` }, hl.label)),
    progressBar(hl.percent || 0, 'wide'),
    h('div', { class: 'pfoot' }, h('span', {}, `${hl.done || 0} of ${hl.total || 0} done`), hl.overdue ? h('span', { class: 'late' }, `${hl.overdue} overdue`) : null, h('span', { class: 'grow' }),
      p.due || hl.due ? h('span', {}, `Due ${fmtDate(p.due || hl.due)}`) : null, avatar(app.index.person(p.lead), 'sm')));
}

function activity(projectId) {
  const idx = app.index;
  const items = app.state.activity.filter((a) => !projectId || a.projectId === projectId).slice(-14).reverse();
  if (!items.length) return h('p', { class: 'placeholder' }, 'Nothing has happened yet.');
  return h('div', { class: 'feed' }, items.map((a) => {
    const t = a.taskId ? idx.task(a.taskId) : null;
    return h('div', { class: `fitem${t && !t.deletedAt ? ' link' : ''}`, onclick: t && !t.deletedAt ? () => app.openTask(t.id) : null },
      avatar(idx.person(a.by), 'sm'), h('span', { class: 'grow' }, h('b', {}, (idx.person(a.by) || {}).name || 'A rule'), ` ${a.text}`), h('small', {}, fmtDate(localDay(a.at))));
  }));
}

export const overview = {
  id: 'overview', name: 'Overview', icon: 'home', hint: 'Where things stand: numbers, what is coming up and what changed lately.', filterable: false,
  render(stage) {
    const idx = app.index;
    const tasks = app.tasks('all');
    const sm = summary(idx, tasks, app.today);
    const open = tasks.filter((t) => !idx.done(t) && !idx.isSummary(t.id));
    const upcoming = sortTasks(idx, open.filter((t) => t.due), 'due', 1).slice(0, 9);
    const nodate = open.filter((t) => !t.due).length;
    const project = app.project;
    const who = (idx.person(app.me) || {}).name || '';
    const hour = new Date().getHours();
    const head = project
      ? h('div', { class: 'ohead' }, h('span', { class: 'bigdot', style: { background: project.colour } }), h('div', { class: 'grow' }, h('h2', {}, project.name), h('p', {}, project.description || 'No description yet.')),
        h('button', { class: 'tb', dataset: { action: 'project-settings' }, onclick: () => dialogs.projectSettings(project.id) }, iconEl('gear'), 'Project settings'))
      : h('div', { class: 'ohead' }, h('div', { class: 'grow' }, h('h2', {}, app.scope.kind === 'my' ? `Good ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}${who && who !== 'Me' ? `, ${who.split(' ')[0]}` : ''}` : app.scopeTitle()), h('p', {}, fmtFull(app.today))));
    const tiles = h('div', { class: 'stats' },
      tile('Open', sm.open, { note: `${sm.doing} in progress`, filter: 'is:open' }),
      tile('Due in the next 7 days', sm.dueSoon, { filter: 'due:next7' }),
      tile('Overdue', sm.overdue, { cls: sm.overdue ? 'bad' : '', note: sm.overdue ? 'Needs a look' : 'Nothing late', filter: 'is:overdue' }),
      tile('Done', `${sm.percent}%`, { note: `${sm.done} of ${sm.total} tasks`, filter: 'is:done' }));
    const cards = [];
    if (project) {
      const hl = projectHealth(idx, project.id, app.today);
      const cp = criticalPath(idx, project.id);
      const crit = [...cp.critical].map((id) => idx.task(id)).filter((t) => t && !idx.done(t) && !idx.isSummary(t.id));
      const ms = sortTasks(idx, idx.tasksOf(project.id).filter((t) => t.type === 'milestone'), 'due', 1);
      cards.push(h('section', { class: 'ocard', dataset: { card: 'health' } }, h('h3', {}, 'Health', h('span', { class: `health ${hl.state}` }, hl.label)),
        h('div', { class: 'meter' }, h('div', {}, h('span', {}, 'Work done'), progressBar(hl.actual, 'wide'), h('b', {}, `${hl.actual}%`)), h('div', {}, h('span', {}, 'Time used'), progressBar(hl.expected, 'wide time'), h('b', {}, `${hl.expected}%`))),
        h('table', { class: 'kv' },
          h('tr', {}, h('td', {}, 'Runs'), h('td', {}, hl.start ? `${fmtDate(hl.start)} to ${fmtDate(hl.due)}` : 'No dates yet')),
          h('tr', {}, h('td', {}, 'Lead'), h('td', {}, (idx.person(project.lead) || {}).name || 'Nobody')),
          cp.end ? h('tr', {}, h('td', {}, 'Critical path'), h('td', {}, crit.length ? h('button', { class: 'linkish', onclick: () => { app.filterText = 'is:critical'; app.setView('list'); } }, `${crit.length} open task${crit.length === 1 ? '' : 's'} decide the end date, ${fmtDate(cp.end)}`) : `Ends ${fmtDate(cp.end)}`)) : null,
          project.baseline ? h('tr', {}, h('td', {}, 'Baseline'), h('td', {}, `Saved ${fmtDate(localDay(project.baseline.at))}`)) : null)),
      h('section', { class: 'ocard', dataset: { card: 'status' } }, h('h3', {}, 'By status'), splitBar(byStatus(idx, tasks).map((r, i, all) => ({ name: r.name, value: r.count, colour: r.category === 'doing' && all.filter((x) => x.category === 'doing').indexOf(r) > 0 ? 'var(--cat-doing-2)' : CAT_COLOUR[r.category] }))),
        ms.length ? [h('h3', { class: 'gap' }, 'Milestones'), h('div', { class: 'tlines' }, ms.slice(0, 6).map(taskLine))] : null));
    } else {
      const projects = app.state.projects.filter((p) => p.state !== 'archived');
      cards.push(h('section', { class: 'ocard span2', dataset: { card: 'projects' } }, h('h3', {}, 'Projects', h('button', { class: 'mini', title: 'New project', onclick: () => dialogs.newProject() }, iconEl('plus'))),
        projects.length ? h('div', { class: 'pcards' }, projects.map(projectCard)) : h('div', { class: 'empty big' }, h('p', {}, 'No projects yet. A project holds the tasks for one piece of work.'), h('button', { class: 'primary', onclick: () => dialogs.newProject() }, 'New project'))));
    }
    cards.push(h('section', { class: 'ocard', dataset: { card: 'upcoming' } }, h('h3', {}, app.scope.kind === 'my' ? 'Coming up for you' : 'Coming up'),
      upcoming.length ? h('div', { class: 'tlines' }, upcoming.map(taskLine)) : h('p', { class: 'placeholder' }, 'No open task has a due date.'),
      nodate ? h('button', { class: 'linkish more', onclick: () => { app.filterText = 'due:none'; app.setView('list'); } }, `${nodate} open task${nodate === 1 ? ' has' : 's have'} no due date`) : null),
    h('section', { class: 'ocard', dataset: { card: 'activity' } }, h('h3', {}, 'Lately'), activity(project ? project.id : null)));
    stage.append(h('div', { class: 'overview', dataset: { scroll: 'overview' } }, head, tiles, h('div', { class: 'ogrid' }, cards)));
  },
};
