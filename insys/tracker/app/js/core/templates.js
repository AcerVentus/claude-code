// Ready-made projects to start from, the sample workspace, and saving a project
// of your own as a template.
import { Index, Draft } from './store.js';
import { addProject, addTask, addPerson, addLabel, addSprint, startSprint, completeSprint, updateTask, logTime, addComment, setBaseline } from './ops.js';
import { applySchedule } from './schedule.js';
import { Calendar } from './dates.js';
import { newWorkspace, newId } from './model.js';

const S = (...names) => names.map((n) => { const [name, category] = n.split('|'); return { name, category: category || 'todo' }; });
const KANBAN = S('To do', 'In progress|doing', 'Done|done');

// A task line is [ref, title, offset, days, options]. `offset` is working days after the
// project starts, `days` its length (0 for a milestone). Options: parent, deps, labels,
// priority, estimate, points, checklist, type.
export const TEMPLATES = [
  { id: 'blank', name: 'Blank project', about: 'An empty project with a simple To do, In progress, Done workflow.', project: { statuses: KANBAN }, tasks: [] },
  {
    id: 'software', name: 'Software release', about: 'Plan, build, test and ship a release, with a backlog and two sprints.',
    project: { statuses: S('Backlog', 'To do', 'In progress|doing', 'In review|doing', 'Done|done'), sprints: 2 },
    tasks: [
      ['plan', 'Planning', 0, 5, { type: 'epic' }],
      ['scope', 'Agree the scope of the release', 0, 2, { parent: 'plan', priority: 'high', points: 3 }],
      ['design', 'Design the main screens', 2, 3, { parent: 'plan', deps: ['scope'], points: 5, labels: ['design'] }],
      ['kick', 'Kick-off', 4, 0, { parent: 'plan', deps: ['design'] }],
      ['build', 'Build', 5, 15, { type: 'epic' }],
      ['api', 'Build the API', 5, 6, { parent: 'build', deps: ['kick'], points: 8, labels: ['backend'], estimate: 40 }],
      ['ui', 'Build the user interface', 7, 8, { parent: 'build', deps: ['design'], points: 8, labels: ['frontend'], estimate: 56 }],
      ['auth', 'Sign-in and accounts', 11, 4, { parent: 'build', deps: ['api'], points: 5, labels: ['backend'], estimate: 24 }],
      ['int', 'Connect the interface to the API', 15, 5, { parent: 'build', deps: ['ui', 'auth'], points: 5, estimate: 32 }],
      ['test', 'Test', 20, 6, { type: 'epic' }],
      ['qa', 'Test the whole release', 20, 4, { parent: 'test', deps: ['int'], points: 5, labels: ['testing'], checklist: ['Sign-in', 'Main flows', 'Edge cases', 'Performance'] }],
      ['fix', 'Fix what testing finds', 22, 4, { parent: 'test', deps: [['qa', 'SS', 2]], type: 'bug', priority: 'high', points: 5 }],
      ['ship', 'Ship', 26, 3, { type: 'epic' }],
      ['notes', 'Write the release notes', 26, 1, { parent: 'ship', deps: ['fix'], points: 1 }],
      ['deploy', 'Deploy to production', 27, 1, { parent: 'ship', deps: ['notes'], priority: 'urgent', points: 2, checklist: ['Back up the database', 'Deploy', 'Smoke test', 'Tell the team'] }],
      ['live', 'Release is live', 27, 0, { parent: 'ship', deps: ['deploy'] }],
    ],
  },
  {
    id: 'marketing', name: 'Marketing campaign', about: 'From the brief to launch day and the wrap-up report.',
    project: { statuses: S('Ideas', 'Planned', 'In progress|doing', 'In review|doing', 'Published|done') },
    tasks: [
      ['brief', 'Write the campaign brief', 0, 2, { priority: 'high' }],
      ['aud', 'Define the audience and the message', 2, 2, { deps: ['brief'] }],
      ['budget', 'Agree the budget', 2, 1, { deps: ['brief'] }],
      ['creative', 'Creative', 4, 8, {}],
      ['copy', 'Write the copy', 4, 3, { parent: 'creative', deps: ['aud'], labels: ['content'] }],
      ['visual', 'Design the visuals', 5, 5, { parent: 'creative', deps: ['aud'], labels: ['design'] }],
      ['page', 'Build the landing page', 7, 4, { parent: 'creative', deps: ['copy'], labels: ['web'] }],
      ['approve', 'Sign-off', 10, 0, { deps: ['visual', 'page', 'budget'] }],
      ['sched', 'Schedule posts and emails', 11, 2, { deps: ['approve'], checklist: ['Email', 'Social posts', 'Paid ads'] }],
      ['launch', 'Launch day', 12, 0, { deps: ['sched'] }],
      ['watch', 'Watch the results and adjust', 13, 10, { deps: ['launch'] }],
      ['report', 'Write the wrap-up report', 23, 2, { deps: ['watch'] }],
    ],
  },
  {
    id: 'event', name: 'Event plan', about: 'Venue, speakers, invitations and the day itself.',
    project: { statuses: KANBAN },
    tasks: [
      ['goal', 'Agree the goals, date and budget', 0, 3, { priority: 'high' }],
      ['venue', 'Book the venue', 3, 5, { deps: ['goal'], priority: 'high', checklist: ['Shortlist three', 'Visit', 'Sign the contract'] }],
      ['speak', 'Confirm the speakers', 3, 10, { deps: ['goal'] }],
      ['cater', 'Arrange catering', 8, 4, { deps: ['venue'] }],
      ['invite', 'Send the invitations', 13, 2, { deps: ['venue', 'speak'] }],
      ['reg', 'Track registrations', 15, 15, { deps: ['invite'] }],
      ['agenda', 'Publish the agenda', 15, 2, { deps: ['speak'] }],
      ['kit', 'Order badges, signs and equipment', 20, 5, { deps: ['venue'] }],
      ['run', 'Run-through with the team', 29, 1, { deps: ['kit', 'agenda', 'cater'] }],
      ['day', 'Event day', 30, 0, { deps: [['run', 'FS', 1], ['reg', 'FS', 1]] }],
      ['thanks', 'Send thank-yous and the survey', 31, 2, { deps: ['day'] }],
    ],
  },
  {
    id: 'onboarding', name: 'New starter onboarding', about: 'Everything a new colleague needs in their first month.',
    project: { statuses: KANBAN },
    tasks: [
      ['before', 'Before day one', 0, 5, {}],
      ['contract', 'Send the contract and welcome email', 0, 1, { parent: 'before', priority: 'high' }],
      ['kit', 'Order a laptop and set up accounts', 1, 4, { parent: 'before', deps: ['contract'], checklist: ['Laptop', 'Email', 'Chat', 'Shared drives'] }],
      ['desk', 'Prepare the desk and access card', 3, 2, { parent: 'before' }],
      ['d1', 'First day', 5, 0, {}],
      ['week1', 'First week', 5, 5, {}],
      ['tour', 'Welcome, tour and introductions', 5, 1, { parent: 'week1', deps: ['d1'] }],
      ['tools', 'Walk through the tools and ways of working', 6, 2, { parent: 'week1', deps: ['tour'] }],
      ['buddy', 'Pair with a buddy on real work', 7, 3, { parent: 'week1' }],
      ['goals', 'Agree goals for the first 90 days', 10, 2, { deps: ['tools'] }],
      ['check', 'One-month check-in', 20, 0, { deps: ['goals'] }],
    ],
  },
  {
    id: 'bugs', name: 'Bug tracker', about: 'Report, confirm, fix and verify problems.',
    project: { statuses: S('New', 'Confirmed', 'In progress|doing', 'Fixed|doing', 'Closed|done') },
    tasks: [],
  },
  {
    id: 'construction', name: 'Building project', about: 'A phased plan with dependencies from design to handover.',
    project: { statuses: S('Not started', 'Under way|doing', 'Complete|done') },
    tasks: [
      ['pre', 'Pre-construction', 0, 25, {}],
      ['survey', 'Site survey', 0, 5, { parent: 'pre' }],
      ['design', 'Design and drawings', 5, 10, { parent: 'pre', deps: ['survey'] }],
      ['permit', 'Planning permission', 15, 10, { parent: 'pre', deps: ['design'], priority: 'high' }],
      ['go', 'Permission granted', 24, 0, { parent: 'pre', deps: ['permit'] }],
      ['site', 'Structure', 25, 35, {}],
      ['ground', 'Groundworks and foundations', 25, 10, { parent: 'site', deps: ['go'] }],
      ['frame', 'Frame and walls', 35, 15, { parent: 'site', deps: ['ground'] }],
      ['roof', 'Roof', 50, 10, { parent: 'site', deps: ['frame'] }],
      ['tight', 'Weathertight', 59, 0, { parent: 'site', deps: ['roof'] }],
      ['fit', 'Fit-out', 60, 30, {}],
      ['mep', 'Electrics and plumbing, first fix', 60, 10, { parent: 'fit', deps: ['tight'] }],
      ['plaster', 'Plastering', 70, 7, { parent: 'fit', deps: ['mep'] }],
      ['second', 'Second fix and finishes', 77, 10, { parent: 'fit', deps: ['plaster'] }],
      ['snag', 'Snagging', 87, 3, { parent: 'fit', deps: ['second'], checklist: ['Walk round with the client', 'List the defects', 'Fix and re-check'] }],
      ['hand', 'Handover', 89, 0, { deps: ['snag'] }],
    ],
  },
];

/** Creates a project from a template, starting on `start`. Returns the new project's id. */
export function useTemplate(d, template, { name, start, key } = {}) {
  const cal = d.calendar();
  const first = cal.snap(start);
  const projectId = addProject(d, { name: name || template.name, key, start: first, statuses: template.project.statuses, fields: template.project.fields, colour: template.project.colour, description: template.project.description || '' });
  const ids = new Map();
  for (const line of template.tasks) {
    const [ref, title, offset, days, o = {}] = line;
    const ms = days === 0 || o.type === 'milestone';
    const s = offset == null ? null : cal.add(first, offset);
    const id = addTask(d, {
      projectId, title, type: o.type || (ms ? 'milestone' : 'task'), start: s, due: s == null ? null : ms ? s : cal.end(s, days), parent: ids.get(o.parent) || null,
      priority: o.priority || 'normal', estimate: o.estimate ?? null, points: o.points ?? null, description: o.description || '',
      labels: (o.labels || []).map((l) => addLabel(d, { name: l })), checklist: (o.checklist || []).map((text) => ({ text, done: false })),
    });
    ids.set(ref, id);
  }
  for (const [ref, , , , o = {}] of template.tasks) {
    const deps = (o.deps || []).map((x) => (Array.isArray(x) ? { id: ids.get(x[0]), type: x[1] || 'FS', lag: x[2] || 0 } : { id: ids.get(x), type: 'FS', lag: 0 })).filter((x) => x.id);
    if (deps.length) d.edit('tasks', ids.get(ref)).deps = deps;
  }
  for (let i = 0; i < (template.project.sprints || 0); i++) addSprint(d, projectId, { name: `Sprint ${i + 1}`, start: cal.add(first, i * 10), end: cal.add(first, i * 10 + 9) });
  applySchedule(d, projectId);
  // Starting from a template is not something the tasks' own history needs to show.
  return projectId;
}

/** Turns one of your projects into a template you can start new projects from. */
export function saveAsTemplate(d, projectId, name) {
  const index = new Index(d.s);
  const project = index.project(projectId);
  const cal = index.cal;
  const rows = index.outline(projectId);
  const start = project.start || index.projectStats(projectId, null).start;
  const tasks = rows.map(({ task: t, summary }) => {
    const s = t.start || t.due;
    return [t.id, t.title, s && start ? Math.max(0, cal.between(cal.snap(start), cal.snap(s))) : null, t.type === 'milestone' ? 0 : s ? Math.max(1, cal.count(s, t.due || s)) : 1, {
      type: t.type, parent: t.parent || undefined, priority: t.priority, estimate: t.estimate ?? undefined, points: t.points ?? undefined, description: t.description || undefined,
      labels: t.labels.map((l) => (index.labels.get(l) || {}).name).filter(Boolean), checklist: t.checklist.map((c) => c.text),
      deps: t.deps.filter((x) => index.task(x.id) && index.task(x.id).projectId === projectId).map((x) => [x.id, x.type, x.lag]), summary,
    }];
  });
  const tpl = { id: newId('z'), name: String(name || project.name).slice(0, 80), about: `Saved from ${project.name}`, project: { statuses: project.statuses.map((s) => ({ name: s.name, category: s.category, wip: s.wip })), fields: project.fields, colour: project.colour }, tasks };
  d.add('templates', tpl);
  return tpl.id;
}

/**
 * A workspace filled with made-up work, so that every view has something to show:
 * three projects, a small team, a finished sprint and one in progress.
 */
export function sampleWorkspace(today, userName = 'Me') {
  const ws = newWorkspace({ name: 'Sample workspace', userName });
  const cal = new Calendar(ws.settings);
  let state = ws;
  const at = (day, hour = 10) => `${day}T${String(hour).padStart(2, '0')}:00:00Z`;
  const step = (day, fn, by) => { const d = new Draft(state, { by: by || state.settings.me, now: at(day) }); const r = fn(d); state = d.finish(); return r; };
  const t0 = cal.add(today, -18);
  const people = step(t0, (d) => ['Ana Ruiz|Designer', 'Ben Okafor|Developer', 'Chloe Martin|Developer', 'Dev Patel|Tester'].map((p) => addPerson(d, { name: p.split('|')[0], role: p.split('|')[1] })));
  const [ana, ben, chloe, dev] = people;
  const me = state.settings.me;
  // 1. a software release that is half way through
  const soft = step(t0, (d) => useTemplate(d, TEMPLATES.find((t) => t.id === 'software'), { name: 'Website relaunch', key: 'WEB', start: t0 }));
  const find = (projectId, title) => state.tasks.find((t) => t.projectId === projectId && t.title === title).id;
  const statusId = (projectId, name) => state.projects.find((p) => p.id === projectId).statuses.find((s) => s.name === name).id;
  const who = { 'Agree the scope of the release': me, 'Design the main screens': ana, 'Build the API': ben, 'Build the user interface': chloe, 'Sign-in and accounts': ben, 'Connect the interface to the API': chloe, 'Test the whole release': dev, 'Fix what testing finds': ben, 'Write the release notes': me, 'Deploy to production': ben };
  step(t0, (d) => { for (const [title, person] of Object.entries(who)) updateTask(d, find(soft, title), { assignee: person }); setBaseline(d, soft); });
  const sprints = state.sprints.filter((s) => s.projectId === soft);
  step(t0, (d) => {
    for (const title of ['Agree the scope of the release', 'Design the main screens', 'Kick-off', 'Build the API', 'Build the user interface']) updateTask(d, find(soft, title), { sprint: sprints[0].id });
    for (const title of ['Sign-in and accounts', 'Connect the interface to the API', 'Test the whole release']) updateTask(d, find(soft, title), { sprint: sprints[1].id });
    startSprint(d, sprints[0].id);
  });
  const finish = (projectId, title, day, by, hours) => step(day, (d) => { const id = find(projectId, title); if (hours) logTime(d, id, { date: day, hours, person: by }); updateTask(d, id, { status: statusId(projectId, state.projects.find((p) => p.id === projectId).statuses.find((s) => s.category === 'done').name) }); }, by);
  finish(soft, 'Agree the scope of the release', cal.add(t0, 1), me, 6);
  finish(soft, 'Design the main screens', cal.add(t0, 4), ana, 20);
  finish(soft, 'Kick-off', cal.add(t0, 5), me);
  finish(soft, 'Build the API', cal.add(t0, 9), ben, 36);
  step(cal.add(t0, 9), (d) => { completeSprint(d, sprints[0].id, sprints[1].id); startSprint(d, sprints[1].id); });
  step(cal.add(today, -3), (d) => {
    const ui = find(soft, 'Build the user interface');
    updateTask(d, ui, { status: statusId(soft, 'In review'), progress: 80 });
    logTime(d, ui, { date: cal.add(today, -4), hours: 7, person: chloe }); logTime(d, ui, { date: cal.add(today, -3), hours: 6.5, person: chloe });
    addComment(d, ui, 'The header still jumps on small screens. Looking at it tomorrow.');
    const auth = find(soft, 'Sign-in and accounts');
    updateTask(d, auth, { status: statusId(soft, 'In progress'), progress: 40 });
    logTime(d, auth, { date: cal.add(today, -3), hours: 5, person: ben });
  }, chloe);
  // one task of the running sprint is finished, so its burndown has a step in it
  step(cal.add(today, -2), (d) => { logTime(d, find(soft, 'Sign-in and accounts'), { date: cal.add(today, -2), hours: 8, person: ben }); }, ben);
  finish(soft, 'Sign-in and accounts', cal.add(today, -2), ben);
  step(cal.add(today, -1), (d) => { const api = find(soft, 'Connect the interface to the API'); updateTask(d, api, { status: statusId(soft, 'In progress'), progress: 20 }); logTime(d, api, { date: cal.add(today, -1), hours: 3, person: chloe }); }, chloe);
  step(cal.add(today, -2), (d) => {
    const a = addTask(d, { projectId: soft, title: 'Search does not find words with accents', type: 'bug', priority: 'urgent', assignee: ben, due: cal.add(today, -1), labels: [addLabel(d, { name: 'backend' })], points: 2, sprint: sprints[1].id });
    addComment(d, a, 'Reported by two customers this week.');
    addTask(d, { projectId: soft, title: 'Dark mode for the dashboard', type: 'feature', priority: 'low', points: 5, labels: [addLabel(d, { name: 'frontend' })] });
    addTask(d, { projectId: soft, title: 'Export reports as PDF', type: 'feature', points: 3 });
    addTask(d, { projectId: soft, title: 'Weekly dependency updates', assignee: ben, due: cal.add(today, 2), recur: { freq: 'weekly', interval: 1 }, estimate: 1 });
  }, dev);
  // 2. a marketing campaign that starts next week
  const mkt = step(cal.add(today, -6), (d) => useTemplate(d, TEMPLATES.find((t) => t.id === 'marketing'), { name: 'Spring campaign', key: 'SPR', start: cal.add(today, -4) }));
  step(cal.add(today, -6), (d) => { for (const [title, person] of [['Write the campaign brief', me], ['Define the audience and the message', ana], ['Agree the budget', me], ['Write the copy', chloe], ['Design the visuals', ana], ['Build the landing page', chloe]]) updateTask(d, find(mkt, title), { assignee: person }); });
  finish(mkt, 'Write the campaign brief', cal.add(today, -3), me, 5);
  step(cal.add(today, -1), (d) => updateTask(d, find(mkt, 'Define the audience and the message'), { status: statusId(mkt, 'In progress'), progress: 50 }), ana);
  // 3. personal to-dos
  const todo = step(cal.add(today, -10), (d) => addProject(d, { name: 'Office', key: 'OFF', statuses: KANBAN }));
  step(cal.add(today, -5), (d) => {
    addTask(d, { projectId: todo, title: 'Renew the software licences', assignee: me, due: cal.add(today, 1), priority: 'high', reminder: null });
    addTask(d, { projectId: todo, title: 'Book the team offsite', assignee: me, due: cal.add(today, 6), checklist: [{ text: 'Pick dates', done: true }, { text: 'Find a venue', done: false }, { text: 'Send invites', done: false }] });
    addTask(d, { projectId: todo, title: 'Submit expenses', assignee: me, due: today, recur: { freq: 'monthly', interval: 1 } });
    addTask(d, { projectId: todo, title: 'Order new monitors', assignee: dev, due: cal.add(today, -2) });
    addTask(d, { projectId: todo, title: 'Tidy the shared drive', priority: 'low' });
  });
  finish(todo, 'Tidy the shared drive', cal.add(today, -2), me);
  return { ...state, activity: state.activity.slice(-400) };
}
