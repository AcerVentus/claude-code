// A sample project to explore the app with: fitting out an office. It is built through the same
// operations the window uses, from a start date (a Monday is best), so it is always a valid project.
import { newProject } from './model.js';
import * as ops from './ops.js';
import { parseMoment, iso, DAY } from './time.js';

/**
 * @param {string} start    "YYYY-MM-DD" of the first working day
 * @param {object} [opts]   progress: mark the first weeks as done and under way; baseline: save baseline 0 first
 */
export function sampleProject(start, opts = {}) {
  const { progress = true, baseline = true } = opts;
  const doc = newProject({ name: 'Office fit-out', start: parseMoment(`${start}T08:00`), author: 'Sam Rivers' });
  doc.settings.company = 'Northfield Interiors'; doc.settings.manager = 'Sam Rivers';
  const day0 = Math.floor(parseMoment(start) / DAY);
  const day = (n) => iso((day0 + n) * DAY).slice(0, 10);
  // one public holiday in the fourth week, and a calendar for the crew that works Saturdays
  doc.calendars[0].exceptions.push({ name: 'Public holiday', from: day(23), to: day(23), hours: [] });
  const sixDay = ops.addCalendar(doc, { name: 'Six-day week', base: doc.calendars[0].id });
  ops.setCalendar(doc, sixDay, { week: [null, null, null, null, null, null, [[480, 720]]] });

  const R = {};
  const res = (key, input) => { R[key] = ops.addResource(doc, input); };
  res('pm', { name: 'Sam Rivers', initials: 'SR', group: 'Management', rate: 95 });
  res('designer', { name: 'Priya Nair', initials: 'PN', group: 'Design', rate: 80 });
  res('carp', { name: 'Carpenters', initials: 'CA', group: 'Trades', rate: 55, max: 3 });
  res('elec', { name: 'Electricians', initials: 'EL', group: 'Trades', rate: 68, max: 2, calendar: sixDay });
  res('paint', { name: 'Painters', initials: 'PA', group: 'Trades', rate: 48, max: 2 });
  res('it', { name: 'Leo Brandt', initials: 'LB', group: 'IT', rate: 72 });
  res('board', { name: 'Plasterboard', type: 'material', rate: 9.5, unitLabel: 'sheets', group: 'Materials' });
  res('cable', { name: 'Data cable', type: 'material', rate: 1.2, unitLabel: 'm', group: 'Materials' });
  res('permit', { name: 'Permit fees', type: 'cost', group: 'Fees' });

  const T = {};
  const D = 480;
  const add = (key, name, days, level, extra = {}) => { T[key] = ops.addTask(doc, { name, duration: Math.round(days * D), level, ...extra }); };
  add('plan', 'Planning', 1, 0);
  add('brief', 'Agree the brief', 3, 1);
  add('survey', 'Measure and survey the floor', 2, 1);
  add('design', 'Layout and design', 8, 1);
  add('permit', 'Building permit', 10, 1, { type: 'duration' });
  add('signoff', 'Design signed off', 0, 1);
  add('build', 'Construction', 1, 0);
  add('strip', 'Strip out', 4, 1);
  add('walls', 'Partition walls', 8, 1);
  add('first', 'Electrical first fix', 6, 1);
  add('ceiling', 'Ceilings', 5, 1);
  add('plaster', 'Plaster and dry', 0, 1, { duration: 3 * 1440, elapsed: true }); // three days round the clock
  add('paint', 'Painting', 6, 1);
  add('floor', 'Flooring', 4, 1);
  add('second', 'Electrical second fix', 4, 1);
  add('fit', 'Fit-out', 1, 0);
  add('furn', 'Furniture delivery and assembly', 5, 1);
  add('network', 'Network and equipment', 4, 1);
  add('test', 'Test and commission', 2, 1);
  add('close', 'Handover', 1, 0);
  add('snag', 'Snagging', 3, 1);
  add('inspect', 'Final inspection', 1, 1, { deadline: day(88) });
  add('move', 'Move in', 0, 1);

  const link = (from, to, type = 'FS', lag = 0, more = {}) => ops.addLink(doc, { from: T[from], to: T[to], type, lag, lagUnit: 'd', ...more });
  link('brief', 'survey', 'SS', D);
  link('brief', 'design'); link('survey', 'design');
  link('design', 'permit', 'SS', 4 * D);
  link('design', 'signoff'); link('permit', 'signoff');
  link('signoff', 'strip');
  link('strip', 'walls');
  link('walls', 'first', 'SS', 3 * D);
  link('walls', 'ceiling'); link('first', 'ceiling');
  link('ceiling', 'plaster');
  link('plaster', 'paint');
  link('paint', 'floor');
  link('paint', 'second', 'FF', 2 * D);
  link('build', 'furn');
  link('second', 'network', 'SS');
  link('furn', 'test'); link('network', 'test');
  link('fit', 'snag');
  link('snag', 'inspect');
  link('inspect', 'move');

  const put = (task, r, input) => ops.assign(doc, T[task], R[r], input);
  put('brief', 'pm'); put('brief', 'designer', { units: 0.5 });
  put('survey', 'designer');
  put('design', 'designer'); put('design', 'pm', { units: 0.25 });
  put('permit', 'permit', { cost: 1800 }); put('permit', 'pm', { units: 0.1 });
  put('strip', 'carp', { units: 2 });
  put('walls', 'carp', { units: 3 }); put('walls', 'board', { units: 240 });
  put('first', 'elec', { units: 2 }); put('first', 'cable', { units: 900 });
  put('ceiling', 'carp', { units: 2 });
  put('paint', 'paint', { units: 2 });
  put('floor', 'carp', { units: 2 });
  put('second', 'elec', { units: 2 });
  put('furn', 'carp', { units: 2 });
  put('network', 'it'); put('network', 'elec');
  put('test', 'it'); put('test', 'pm', { units: 0.5 });
  put('snag', 'carp'); put('snag', 'paint');
  put('inspect', 'pm');
  ops.setTask(doc, T.furn, { fixedCost: 18500, fixedAccrual: 'start', notes: 'Desks, chairs and storage for 40 people. The supplier needs two weeks\' notice.' });
  ops.setTask(doc, T.floor, { fixedCost: 7200, fixedAccrual: 'end' });
  ops.setTask(doc, T.walls, { calendar: null, priority: 700 });
  ops.setTask(doc, T.first, { priority: 600 });

  if (baseline) ops.setBaseline(doc, 0);
  if (progress) {
    // three and a half weeks in: planning is nearly done, a little late
    ops.setTask(doc, T.brief, { percent: 100 });
    ops.setTask(doc, T.survey, { actualStart: day(2), percent: 100 });
    ops.setTask(doc, T.design, { duration: { minutes: 10 * D, unit: 'd' } });
    ops.setTask(doc, T.design, { percent: 100 });
    ops.setTask(doc, T.permit, { percent: 60 });
    ops.setProject(doc, { statusDate: day(21) });
  }
  return { doc, tasks: T, resources: R };
}
