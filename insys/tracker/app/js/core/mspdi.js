// Microsoft Project XML (the "MSPDI" format, which Project opens and saves as .xml):
// writing a project out in it and reading one in.
import { Index } from './store.js';
import { addProject, addTask, addPerson } from './ops.js';
import { addDays } from './dates.js';
import { nowStamp } from './model.js';

const esc = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const LINK = { FF: 0, FS: 1, SF: 2, SS: 3 };
const LINK_BACK = ['FF', 'FS', 'SF', 'SS'];
const PRIORITY = { urgent: 900, high: 700, normal: 500, low: 300 };
const dur = (hours) => `PT${Math.floor(hours)}H${Math.round((hours % 1) * 60)}M0S`;

/** One project as Microsoft Project XML text. */
export function toMspdi(state, projectId) {
  const index = new Index(state);
  const project = index.project(projectId);
  const cal = index.cal;
  const hpd = state.settings.hoursPerDay;
  const rows = index.outline(projectId);
  const uid = new Map(rows.map((r, i) => [r.task.id, i + 1]));
  const people = state.people;
  const ruid = new Map(people.map((p, i) => [p.id, i + 1]));
  const stats = index.projectStats(projectId, null);
  const startDay = project.start || stats.start || nowStamp().slice(0, 10);
  const tag = (name, value) => `<${name}>${esc(value)}</${name}>`;
  const halfDay = Math.min(4, hpd / 2);
  const hh = (h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}:00`;
  const endOfDay = hh(8 + hpd + (hpd > 4 ? 1 : 0));
  const times = hpd > 4
    ? `<WorkingTimes><WorkingTime><FromTime>08:00:00</FromTime><ToTime>${hh(8 + halfDay)}</ToTime></WorkingTime><WorkingTime><FromTime>${hh(9 + halfDay)}</FromTime><ToTime>${endOfDay}</ToTime></WorkingTime></WorkingTimes>`
    : `<WorkingTimes><WorkingTime><FromTime>08:00:00</FromTime><ToTime>${endOfDay}</ToTime></WorkingTime></WorkingTimes>`;
  const out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', '<Project xmlns="http://schemas.microsoft.com/project">',
    tag('SaveVersion', 14), tag('Name', project.name), tag('Title', project.name), tag('CreationDate', project.createdAt.slice(0, 19)),
    tag('ScheduleFromStart', 1), tag('StartDate', `${startDay}T08:00:00`), tag('CalendarUID', 1), tag('DefaultStartTime', '08:00:00'), tag('DefaultFinishTime', endOfDay),
    tag('MinutesPerDay', hpd * 60), tag('MinutesPerWeek', hpd * 60 * cal.workdays.size), tag('DaysPerMonth', 20), tag('DurationFormat', 7), tag('WeekStartDay', state.settings.weekStart),
    '<Calendars><Calendar>', tag('UID', 1), tag('Name', 'Standard'), tag('IsBaseCalendar', 1), tag('BaseCalendarUID', -1), '<WeekDays>'];
  for (let d = 0; d < 7; d++) out.push(`<WeekDay><DayType>${d + 1}</DayType><DayWorking>${cal.workdays.has(d) ? 1 : 0}</DayWorking>${cal.workdays.has(d) ? times : ''}</WeekDay>`);
  out.push('</WeekDays>');
  if (state.settings.holidays.length) {
    out.push('<Exceptions>');
    for (const h of state.settings.holidays) out.push(`<Exception><EnteredByOccurrences>0</EnteredByOccurrences><TimePeriod><FromDate>${h.date}T00:00:00</FromDate><ToDate>${h.date}T23:59:00</ToDate><Occurrences>1</Occurrences></TimePeriod><Name>${esc(h.name)}</Name><Type>1</Type><DayWorking>0</DayWorking></Exception>`);
    out.push('</Exceptions>');
  }
  out.push('</Calendar></Calendars>', '<Tasks>');
  const assignments = [];
  rows.forEach((row, i) => {
    const t = row.task, r = index.rollup(t);
    const ms = t.type === 'milestone';
    // A milestone that waits for other work marks the end of its day; a kick-off marks the start of it.
    const msTime = ms && t.deps.some((x) => uid.has(x.id)) ? endOfDay : '08:00:00';
    const days = r.start ? (ms ? 0 : Math.max(1, cal.count(r.start, r.due))) : 1;
    out.push('<Task>', tag('UID', i + 1), tag('ID', i + 1), tag('Name', t.title), tag('Type', 0), tag('IsNull', 0), tag('CreateDate', t.createdAt.slice(0, 19)),
      tag('WBS', row.wbs), tag('OutlineNumber', row.wbs), tag('OutlineLevel', row.depth + 1), tag('Priority', PRIORITY[t.priority] || 500));
    if (r.start) out.push(tag('Start', `${r.start}T${ms ? msTime : '08:00:00'}`), tag('Finish', `${r.due}T${ms ? msTime : endOfDay}`));
    out.push(tag('Duration', dur(days * hpd)), tag('DurationFormat', 7));
    if (t.estimate != null && !row.summary) out.push(tag('Work', dur(t.estimate)));
    out.push(tag('Milestone', ms ? 1 : 0), tag('Summary', row.summary ? 1 : 0), tag('PercentComplete', r.progress));
    if (r.start && !row.summary) out.push(tag('Manual', 1), tag('ManualStart', `${r.start}T${ms ? msTime : '08:00:00'}`), tag('ManualFinish', `${r.due}T${ms ? msTime : endOfDay}`), tag('ManualDuration', dur(days * hpd)));
    if (t.description) out.push(tag('Notes', t.description));
    for (const dep of t.deps) {
      if (!uid.has(dep.id)) continue;
      out.push(`<PredecessorLink><PredecessorUID>${uid.get(dep.id)}</PredecessorUID><Type>${LINK[dep.type]}</Type><CrossProject>0</CrossProject><LinkLag>${dep.lag * hpd * 600}</LinkLag><LagFormat>7</LagFormat></PredecessorLink>`);
    }
    out.push('</Task>');
    if (t.assignee && ruid.has(t.assignee) && !row.summary) assignments.push([i + 1, ruid.get(t.assignee)]);
  });
  out.push('</Tasks>', '<Resources>');
  people.forEach((p, i) => out.push(`<Resource><UID>${i + 1}</UID><ID>${i + 1}</ID>${tag('Name', p.name)}<Type>1</Type>${p.email ? tag('EmailAddress', p.email) : ''}<MaxUnits>${(p.capacity / hpd).toFixed(2)}</MaxUnits></Resource>`));
  out.push('</Resources>', '<Assignments>');
  assignments.forEach(([t, r], i) => out.push(`<Assignment><UID>${i + 1}</UID><TaskUID>${t}</TaskUID><ResourceUID>${r}</ResourceUID><Units>1</Units></Assignment>`));
  out.push('</Assignments>', '</Project>');
  return out.join('\n') + '\n';
}

// ---- a small XML reader (elements and text only, which is all this format uses) -------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m));
export function parseXml(text) {
  const root = { name: '#root', kids: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s>/]+)([^>]*?)(\/?)>|([^<]+)/g;
  for (let m; (m = re.exec(text));) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length > 1) stack.pop(); }
    else if (m[3]) {
      const node = { name: m[3].replace(/^.*:/, ''), kids: [], text: '' };
      top.kids.push(node);
      if (!m[5]) stack.push(node);
      if (stack.length > 200) throw new Error('This XML file is nested too deeply to read.');
    } else if (m[6]) top.text += unesc(m[6]);
  }
  return root;
}
const kid = (n, name) => n.kids.find((k) => k.name === name);
const val = (n, name) => { const k = n && kid(n, name); return k ? k.text.trim() : ''; };
const all = (n, name) => (n ? n.kids.filter((k) => k.name === name) : []);
const hoursOf = (s) => { const m = /^P(?:(\d+)D)?T?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(s || ''); return m ? (+m[1] || 0) * 24 + (+m[2] || 0) + (+m[3] || 0) / 60 + (+m[4] || 0) / 3600 : null; };

/**
 * Reads a Microsoft Project XML file into a new project. Returns { projectId, tasks, people }.
 * Calendars other than working weekdays and one-day holidays are not carried over.
 */
export function importMspdi(d, text, { name } = {}) {
  const proj = kid(parseXml(text), 'Project');
  if (!proj || !kid(proj, 'Tasks')) throw new Error('This is not a Microsoft Project XML file.');
  const minutesPerDay = Number(val(proj, 'MinutesPerDay')) || 480;
  const projectId = addProject(d, { name: name || val(proj, 'Title') || val(proj, 'Name').replace(/\.(xml|mpp)$/i, '') || 'Imported project', start: val(proj, 'StartDate').slice(0, 10) || null });
  const people = new Map();
  let madePeople = 0;
  for (const r of all(kid(proj, 'Resources'), 'Resource')) {
    const n = val(r, 'Name');
    if (!n || val(r, 'UID') === '0') continue;
    const found = d.all('people').find((p) => p.name.toLowerCase() === n.toLowerCase());
    if (!found) madePeople++;
    people.set(val(r, 'UID'), found ? found.id : addPerson(d, { name: n, email: val(r, 'EmailAddress') }));
  }
  const assignee = new Map();
  for (const a of all(kid(proj, 'Assignments'), 'Assignment')) if (!assignee.has(val(a, 'TaskUID')) && people.has(val(a, 'ResourceUID'))) assignee.set(val(a, 'TaskUID'), people.get(val(a, 'ResourceUID')));
  const project = d.project(projectId);
  const doneStatus = project.statuses.find((s) => s.category === 'done').id;
  const doingStatus = (project.statuses.find((s) => s.category === 'doing') || project.statuses[0]).id;
  const ids = new Map(), links = [], path = [];
  let count = 0;
  for (const t of all(kid(proj, 'Tasks'), 'Task')) {
    const uid = val(t, 'UID'), level = Number(val(t, 'OutlineLevel')) || 1;
    if (val(t, 'IsNull') === '1' || !val(t, 'Name') || uid === '0' || val(t, 'OutlineLevel') === '0') continue;
    const ms = val(t, 'Milestone') === '1';
    const pc = Math.max(0, Math.min(100, Number(val(t, 'PercentComplete')) || 0));
    const pr = Number(val(t, 'Priority')) || 500;
    const start = val(t, 'Start').slice(0, 10) || val(t, 'ManualStart').slice(0, 10) || null;
    let due = val(t, 'Finish').slice(0, 10) || val(t, 'ManualFinish').slice(0, 10) || null;
    // A finish written as midnight means the end of the day before.
    if (due && start && due > start && !ms && /T00:00:00/.test(val(t, 'Finish'))) due = addDays(due, -1);
    path.length = level - 1;
    const work = hoursOf(val(t, 'Work'));
    const id = addTask(d, {
      projectId, title: val(t, 'Name'), description: val(t, 'Notes'), type: ms ? 'milestone' : 'task', start, due,
      priority: pr >= 850 ? 'urgent' : pr >= 600 ? 'high' : pr <= 400 ? 'low' : 'normal', assignee: assignee.get(uid) || null,
      status: pc >= 100 ? doneStatus : pc > 0 ? doingStatus : undefined, progress: pc, estimate: work && val(t, 'Summary') !== '1' ? Math.round(work * 100) / 100 : null,
      parent: path[level - 2] || null,
    });
    path[level - 1] = id;
    ids.set(uid, id); count++;
    for (const l of all(t, 'PredecessorLink')) links.push({ id, pred: val(l, 'PredecessorUID'), type: LINK_BACK[Number(val(l, 'Type'))] || 'FS', lag: val(l, 'LagFormat') === '19' || val(l, 'LagFormat') === '20' ? 0 : Math.round((Number(val(l, 'LinkLag')) || 0) / 10 / minutesPerDay) });
  }
  for (const l of links) {
    if (!ids.has(l.pred) || ids.get(l.pred) === l.id) continue;
    const t = d.edit('tasks', l.id);
    t.deps = [...t.deps.filter((x) => x.id !== ids.get(l.pred)), { id: ids.get(l.pred), type: l.type, lag: l.lag }];
  }
  // working week and holidays, when the file has a base calendar
  const base = all(kid(proj, 'Calendars'), 'Calendar').find((c) => val(c, 'UID') === val(proj, 'CalendarUID')) || all(kid(proj, 'Calendars'), 'Calendar')[0];
  const result = { projectId, tasks: count, people: madePeople, workdays: null };
  if (base) {
    const days = all(kid(base, 'WeekDays'), 'WeekDay').filter((w) => Number(val(w, 'DayType')) >= 1 && Number(val(w, 'DayType')) <= 7);
    const working = days.filter((w) => val(w, 'DayWorking') === '1').map((w) => Number(val(w, 'DayType')) - 1);
    if (days.length === 7 && working.length) result.workdays = working;
  }
  // The imported plan keeps its own dates: tasks in Project may be placed by hand.
  d.edit('projects', projectId).autoSchedule = false;
  return result;
}
