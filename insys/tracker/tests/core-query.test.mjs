import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TODAY } from './helpers-core.mjs';
import { runQuery, parseFilterText, sortTasks, groupTasks, emptyQuery, isEmptyQuery } from '../app/js/core/query.js';
import * as reports from '../app/js/core/reports.js';
import { sampleWorkspace, TEMPLATES, useTemplate, saveAsTemplate } from '../app/js/core/templates.js';
import { Index, Store } from '../app/js/core/store.js';
import { normaliseWorkspace } from '../app/js/core/model.js';

function world() {
  const f = fixture();
  const t = {
    login: f.add({ title: 'Fix the login page', type: 'bug', priority: 'urgent', assignee: f.ids.ana, labels: [f.ids.bug, f.ids.ui], due: '2026-03-06', description: 'Crash on Safari' }),
    docs: f.add({ title: 'Write the docs', assignee: f.ids.ben, due: '2026-03-09', priority: 'low' }),
    api: f.add({ title: 'Build the API', assignee: f.ids.ben, due: '2026-03-12', status: f.status('In progress'), labels: [f.ids.bug] }),
    plan: f.add({ title: 'Plan next quarter', due: '2026-03-20' }),
    idea: f.add({ title: 'Someday idea' }),
    old: f.add({ title: 'Old work', status: f.status('Done'), assignee: f.ids.ana, due: '2026-03-02' }),
  };
  f.run((d) => f.ops.addDependency(d, t.plan, t.api));
  const ctx = { today: TODAY, me: f.ids.ben, weekStart: 1 };
  const find = (text, extra = {}) => runQuery(f.store.index, { ...emptyQuery(), text, ...extra }, ctx).map((x) => x.title).sort();
  return { f, t, ctx, find };
}

test('typed filters: words, people, labels, status, priority, dates and flags', () => {
  const { find } = world();
  assert.deepEqual(find(''), ['Build the API', 'Fix the login page', 'Plan next quarter', 'Someday idea', 'Write the docs'], 'finished work is hidden by default');
  assert.deepEqual(find('is:all').length, 6);
  assert.deepEqual(find('is:done'), ['Old work']);
  assert.deepEqual(find('safari'), ['Fix the login page'], 'searches descriptions');
  assert.deepEqual(find('the api'), ['Build the API'], 'all words must be there');
  assert.deepEqual(find('@ben'), ['Build the API', 'Write the docs']);
  assert.deepEqual(find('assignee:me'), ['Build the API', 'Write the docs']);
  assert.deepEqual(find('assignee:none'), ['Plan next quarter', 'Someday idea']);
  assert.deepEqual(find('#bug'), ['Build the API', 'Fix the login page']);
  assert.deepEqual(find('#bug #ui'), ['Fix the login page'], 'both labels');
  assert.deepEqual(find('status:"in progress"'), ['Build the API']);
  assert.deepEqual(find('status:doing'), ['Build the API'], 'the kind of status works too');
  assert.deepEqual(find('priority:urgent,low'), ['Fix the login page', 'Write the docs']);
  assert.deepEqual(find('type:bug'), ['Fix the login page']);
  assert.deepEqual(find('due:overdue'), ['Fix the login page']);
  assert.deepEqual(find('due:today'), ['Write the docs']);
  assert.deepEqual(find('due:week'), ['Build the API', 'Write the docs']);
  assert.deepEqual(find('due:none'), ['Someday idea']);
  assert.deepEqual(find('is:blocked'), ['Plan next quarter']);
  assert.deepEqual(find('is:unassigned is:unscheduled'), ['Someday idea']);
  assert.deepEqual(find('APO-3'), ['Build the API']);
  assert.deepEqual(find('project:apollo @ana'), ['Fix the login page']);
  assert.deepEqual(find('@nobodyhere'), []);
});

test('the same filters as choices instead of typing', () => {
  const { find, f } = world();
  assert.deepEqual(find('', { assignees: ['me'], state: 'all' }), ['Build the API', 'Write the docs']);
  assert.deepEqual(find('', { priorities: ['urgent'], labels: [f.ids.ui] }), ['Fix the login page']);
  assert.deepEqual(find('', { due: { from: '2026-03-10', to: '2026-03-31' } }), ['Build the API', 'Plan next quarter']);
  assert.deepEqual(find('', { flags: ['overdue'] }), ['Fix the login page']);
  assert.ok(isEmptyQuery(emptyQuery()));
  assert.ok(!isEmptyQuery({ ...emptyQuery(), text: 'x' }));
  assert.deepEqual(parseFilterText('@ana #bug "two words" due:week is:done WEB-12').keys, ['web-12']);
});

test('sorting puts empty values last in both directions and breaks ties by the original order', () => {
  const { f } = world();
  const idx = f.store.index;
  const by = (key, dir) => sortTasks(idx, idx.live, key, dir).map((t) => t.title);
  assert.deepEqual(by('due', 1), ['Old work', 'Fix the login page', 'Write the docs', 'Build the API', 'Plan next quarter', 'Someday idea']);
  assert.deepEqual(by('due', -1), ['Plan next quarter', 'Build the API', 'Write the docs', 'Fix the login page', 'Old work', 'Someday idea']);
  assert.deepEqual(by('priority', 1).slice(0, 1), ['Fix the login page']);
  assert.deepEqual(by('assignee', 1).slice(-2), ['Plan next quarter', 'Someday idea']);
  assert.deepEqual(by('status', 1).slice(-2), ['Build the API', 'Old work'], 'in workflow order, not alphabetical');
  assert.deepEqual(by('key', -1)[0], 'Old work');
});

test('grouping by status, person, label and due date', () => {
  const { f, ctx } = world();
  const idx = f.store.index;
  const g = (by) => groupTasks(idx, idx.live, by, ctx).map((x) => `${x.name}:${x.tasks.length}`);
  assert.deepEqual(g('status'), ['To do:4', 'In progress:1', 'Done:1']);
  assert.deepEqual(g('assignee'), ['Ana Ruiz:2', 'Ben Okafor:2', 'Unassigned:2']);
  assert.deepEqual(g('priority'), ['Urgent:1', 'Normal:4', 'Low:1']);
  assert.deepEqual(g('label'), ['bug:2', 'ui:1', 'No label:4'], 'a task with two labels appears under both');
  assert.deepEqual(g('due'), ['Overdue:1', 'Today:1', 'This week:1', 'Next week:1', 'Earlier:1', 'No due date:1']);
});

test('report numbers add up', () => {
  const { f, t } = world();
  f.run((d) => { f.ops.logTime(d, t.api, { date: '2026-03-09', hours: 3, person: f.ids.ben }); f.ops.logTime(d, t.login, { date: '2026-03-05', hours: 1.5, person: f.ids.ana }); });
  const idx = f.store.index;
  const s = reports.summary(idx, idx.live, TODAY);
  assert.deepEqual([s.total, s.open, s.done, s.overdue, s.dueSoon, s.unassigned, s.doing, s.logged, s.percent], [6, 5, 1, 1, 2, 2, 1, 4.5, 17]);
  assert.deepEqual(reports.byStatus(idx, idx.live).map((x) => [x.name, x.count]), [['To do', 4], ['In progress', 1], ['Done', 1]]);
  const ana = reports.byAssignee(idx, idx.live, TODAY).find((r) => r.name === 'Ana Ruiz');
  assert.deepEqual([ana.open, ana.done, ana.overdue, ana.logged], [1, 1, 1, 1.5]);
  const time = reports.timeReport(idx, idx.live, '2026-03-09', '2026-03-15');
  assert.equal(time.total, 3);
  assert.deepEqual(time.people.map((p) => [p.name, p.hours]), [['Ben Okafor', 3]]);
  assert.deepEqual(reports.byLabel(idx, idx.live).map((l) => [l.name, l.open + l.done]), [['bug', 2], ['ui', 1]]);
});

test('burndown, flow and velocity follow the days tasks were finished on', () => {
  const f = fixture();
  const s = f.run((d) => f.ops.addSprint(d, f.ids.project, { start: '2026-03-09', end: '2026-03-13' }));
  const ids = [1, 2, 3, 4].map((n) => f.add({ title: `T${n}`, sprint: s, points: n }, '2026-03-06T12:00:00Z'));
  f.run((d) => f.ops.startSprint(d, s), '2026-03-09T12:00:00Z');
  f.set(ids[0], { status: f.status('Done') }, '2026-03-09T12:00:00Z');
  f.set(ids[3], { status: f.status('Done') }, '2026-03-11T12:00:00Z');
  const idx = f.store.index;
  const sprintTasks = idx.live.filter((t) => t.sprint === s);
  const bd = reports.burndown(idx, sprintTasks, '2026-03-09', '2026-03-13', '2026-03-11', 'points');
  assert.equal(bd.total, 10);
  assert.deepEqual(bd.days.map((d) => d.actual), [9, 9, 5, null, null]);
  assert.deepEqual(bd.days.map((d) => d.ideal), [8, 6, 4, 2, 0]);
  const byCount = reports.burndown(idx, sprintTasks, '2026-03-09', '2026-03-13', '2026-03-13');
  assert.deepEqual(byCount.days.map((d) => d.actual), [3, 3, 2, 2, 2]);
  const fl = reports.flow(idx, idx.live, '2026-03-02', '2026-03-15', 'week');
  assert.deepEqual(fl.map((b) => [b.date, b.created, b.done, b.open]), [['2026-03-02', 4, 0, 4], ['2026-03-09', 0, 2, 2]]);
  f.run((d) => f.ops.completeSprint(d, s), '2026-03-13T16:00:00Z');
  const v = reports.velocity(f.store.index, f.ids.project);
  assert.deepEqual(v.sprints.map((x) => [x.plannedPoints, x.donePoints, x.plannedTasks, x.doneTasks]), [[10, 5, 4, 2]]);
  assert.equal(v.averagePoints, 5);
});

test('workload spreads each task over its working days and compares it with capacity', () => {
  const f = fixture();
  f.add({ title: 'Two weeks', assignee: f.ids.ana, start: '2026-03-09', due: '2026-03-20', estimate: 40 });
  f.add({ title: 'No estimate', assignee: f.ids.ana, start: '2026-03-09', due: '2026-03-10' });
  f.add({ title: 'Half done', assignee: f.ids.ben, start: '2026-03-16', due: '2026-03-17', estimate: 16, progress: 50 });
  f.add({ title: 'Finished', assignee: f.ids.ben, start: '2026-03-09', due: '2026-03-10', estimate: 16, status: f.status('Done') });
  f.add({ title: 'Nobody', start: '2026-03-09', due: '2026-03-09', estimate: 4 });
  const idx = f.store.index;
  const w = reports.workload(idx, idx.live, '2026-03-09', '2026-03-22');
  assert.deepEqual(w.buckets.map((b) => [b.start, b.workdays]), [['2026-03-09', 5], ['2026-03-16', 5]]);
  const row = (name) => w.rows.find((r) => r.person.name === name);
  assert.deepEqual(row('Ana Ruiz').cells.map((c) => [c.hours, c.capacity]), [[36, 40], [20, 40]]);
  assert.deepEqual(row('Ben Okafor').cells.map((c) => c.hours), [0, 8], 'finished work and the done half do not count');
  assert.deepEqual(row('Unassigned').cells.map((c) => c.hours), [4, 0]);
  const daily = reports.workload(idx, idx.live, '2026-03-09', '2026-03-10', { unit: 'day' });
  assert.deepEqual(daily.rows.find((r) => r.person.name === 'Ana Ruiz').cells.map((c) => c.hours), [12, 12], 'over a full day on both days');
});

test('project health compares work done with time used', () => {
  const f = fixture();
  f.run((d) => f.ops.updateProject(d, f.ids.project, { start: '2026-03-02', due: '2026-03-13' }));
  assert.equal(reports.projectHealth(f.store.index, f.ids.project, TODAY).state, 'none');
  const ids = [1, 2, 3, 4].map((n) => f.add({ title: `T${n}`, due: '2026-03-13' }));
  assert.equal(reports.projectHealth(f.store.index, f.ids.project, TODAY).state, 'off-track', '60% of the time gone, nothing done');
  f.set(ids[0], { status: f.status('Done') }); f.set(ids[1], { status: f.status('Done') });
  const h = reports.projectHealth(f.store.index, f.ids.project, TODAY);
  assert.deepEqual([h.state, h.expected, h.actual], ['on-track', 60, 50]);
  f.set(ids[2], { status: f.status('Done') }); f.set(ids[3], { status: f.status('Done') });
  assert.equal(reports.projectHealth(f.store.index, f.ids.project, TODAY).state, 'done');
});

test('every template builds a project whose dates respect its own links', () => {
  for (const tpl of TEMPLATES) {
    const f = fixture();
    const pid = f.run((d) => useTemplate(d, tpl, { start: '2026-03-09' }));
    const idx = f.store.index;
    assert.equal(idx.tasksOf(pid).length, tpl.tasks.length, tpl.name);
    for (const [, title, offset, days] of tpl.tasks) {
      const t = idx.tasksOf(pid).find((x) => x.title === title);
      if (idx.isSummary(t.id)) continue;
      assert.equal(t.start, idx.cal.add('2026-03-09', offset), `${tpl.name}: "${title}" starts where the template says`);
      if (days > 0) assert.equal(idx.cal.count(t.start, t.due), days, `${tpl.name}: "${title}" length`);
    }
  }
});

test('a project saved as a template comes back the same, moved to its new start', () => {
  const f = fixture();
  const pid = f.run((d) => useTemplate(d, TEMPLATES.find((t) => t.id === 'marketing'), { start: '2026-03-09' }));
  const tplId = f.run((d) => saveAsTemplate(d, pid, 'My campaign'));
  const tpl = f.store.state.templates.find((t) => t.id === tplId);
  const again = normaliseWorkspace(JSON.parse(JSON.stringify(f.store.state))).templates[0];
  const pid2 = f.run((d) => useTemplate(d, again, { name: 'Autumn', start: '2026-09-07' }));
  const idx = f.store.index;
  const shape = (p, base) => idx.outline(p).map((r) => [r.wbs, r.task.title, r.task.type, idx.cal.between(base, r.task.start), r.task.deps.length, r.task.labels.length].join('|'));
  assert.deepEqual(shape(pid2, '2026-09-07'), shape(pid, '2026-03-09'));
  assert.equal(tpl.name, 'My campaign');
});

test('the sample workspace is valid and has something for every view', () => {
  const ws = sampleWorkspace('2026-12-07');
  assert.deepEqual(normaliseWorkspace(JSON.parse(JSON.stringify(ws))).tasks.length, ws.tasks.length);
  const idx = new Index(ws);
  assert.equal(ws.projects.length, 3);
  assert.ok(ws.sprints.some((s) => s.state === 'active') && ws.sprints.some((s) => s.state === 'done'));
  assert.ok(idx.live.some((t) => t.due < '2026-12-07' && !idx.done(t)), 'something is overdue');
  assert.ok(idx.live.some((t) => t.time.length) && idx.live.some((t) => t.comments.length) && idx.live.some((t) => t.recur));
  assert.ok(ws.projects[0].baseline);
  assert.ok(new Store(ws).index.live.length > 30);
});

test('quick add reads who, label, priority, dates and hours out of a typed name', async () => {
  const { parseQuickAdd, parseFilterText } = await import('../app/js/core/query.js');
  const people = [{ id: 'p1', name: 'Ana Ruiz', active: true }, { id: 'p2', name: 'Ben Okafor', active: true }, { id: 'p3', name: 'Old Hand', active: false }];
  const opts = { people, me: 'p1', today: '2026-03-09' }; // a Monday
  assert.deepEqual(parseQuickAdd('Write the privacy page @ben #frontend !high due:fri est:2,5', opts),
    { title: 'Write the privacy page', labels: ['frontend'], assignee: 'p2', priority: 'high', due: '2026-03-13', estimate: 2.5 });
  const b = parseQuickAdd('Call the venue @me due:+3 start:today #"big event"', opts);
  assert.deepEqual([b.title, b.assignee, b.due, b.start, b.labels], ['Call the venue', 'p1', '2026-03-12', '2026-03-09', ['big event']]);
  assert.equal(parseQuickAdd('Ship @okafor due:9mar', opts).due, '2026-03-09');
  // marks that match nothing stay in the name
  assert.equal(parseQuickAdd('Email support@acme about #12 and @nobody !soon due:someday', opts).title, 'Email support@acme about #12 and @nobody !soon due:someday');
  assert.equal(parseQuickAdd('Ask @old', opts).assignee, undefined, 'someone who has left is not picked');
  // a start after the due date is dropped rather than making a broken task
  assert.equal(parseQuickAdd('X start:+5 due:+1', opts).start, undefined);
  assert.deepEqual(parseQuickAdd('   ', opts), { title: '', labels: [] });
  assert.deepEqual(parseFilterText('@ben !urgent').priority, ['urgent']);
});
