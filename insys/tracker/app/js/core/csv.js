// CSV in and out: exporting tasks for a spreadsheet, and bringing tasks in from
// other trackers (their column names are recognised).
import { Index } from './store.js';
import { addTask, addPerson, addLabel } from './ops.js';
import { parseDate } from './dates.js';
import { PRIORITIES, TYPES, newId, statusOf } from './model.js';

/** Reads CSV text into rows of strings. Works out whether the separator is a comma, semicolon or tab. */
export function parseCsv(text) {
  text = String(text || '').replace(/^\uFEFF/, '');
  const head = text.slice(0, 4000).split(/\r?\n/)[0] || '';
  const count = (ch) => head.split(ch).length - 1;
  const sep = count('\t') > count(',') && count('\t') >= count(';') ? '\t' : count(';') > count(',') ? ';' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false, i = 0, any = false;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => { endCell(); if (row.length > 1 || row[0] !== '' || any) rows.push(row); row = []; any = false; };
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i += 2; continue; } quoted = false; i++; continue; }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === '') { quoted = true; any = true; i++; continue; }
    if (ch === sep) { endCell(); i++; continue; }
    if (ch === '\r') { if (text[i + 1] === '\n') i++; endRow(); i++; continue; }
    if (ch === '\n') { endRow(); i++; continue; }
    cell += ch; i++;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}
/** Writes rows as CSV text that Excel opens correctly (with a byte-order mark when `bom`). */
export function toCsv(rows, bom = true) {
  const esc = (v) => {
    let s = v == null ? '' : String(v);
    // A cell that starts like a formula would be run by a spreadsheet; a leading apostrophe keeps it as text.
    if (typeof v === 'string' && /^[=+@]|^-(?!\d)/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return (bom ? '\uFEFF' : '') + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

export const EXPORT_COLUMNS = ['Key', 'Title', 'Project', 'Type', 'Status', 'Priority', 'Assignee', 'Labels', 'Start', 'Due', 'Estimate (h)', 'Logged (h)', 'Progress (%)', 'Points', 'Parent', 'Depends on', 'Sprint', 'Description', 'Created', 'Completed'];
/** The rows of the task export: a header and one row per task. */
export function exportRows(index, tasks) {
  const rows = [EXPORT_COLUMNS];
  for (const t of tasks) {
    const p = index.project(t.projectId), r = index.rollup(t), parent = index.parentOf(t);
    rows.push([
      index.key(t), t.title, p.name, TYPES.find((x) => x.id === t.type).name, statusOf(p, t).name, PRIORITIES.find((x) => x.id === t.priority).name,
      (index.person(t.assignee) || {}).name || '', t.labels.map((l) => (index.labels.get(l) || {}).name).filter(Boolean).join(', '),
      r.start || '', r.due || '', r.summary ? r.estimate || '' : t.estimate ?? '', r.logged || '', r.progress, r.summary ? r.points || '' : t.points ?? '',
      parent ? index.key(parent) : '',
      t.deps.map((d) => { const x = index.task(d.id); return x && !x.deletedAt ? `${index.key(x)}${d.type === 'FS' && !d.lag ? '' : d.type}${d.lag ? (d.lag > 0 ? `+${d.lag}d` : `${d.lag}d`) : ''}` : null; }).filter(Boolean).join(', '),
      (index.sprints.get(t.sprint) || {}).name || '', t.description, t.createdAt.slice(0, 10), t.completedAt ? t.completedAt.slice(0, 10) : '',
    ]);
  }
  return rows;
}

// Column names used by this app's own export and by Jira, Asana, Trello, Monday and MS Project exports.
const ALIASES = {
  title: ['title', 'name', 'summary', 'task', 'task name', 'card name', 'item', 'subject'],
  key: ['key', 'issue key', 'id', 'task id', 'card #', 'unique id', 'issue id'],
  description: ['description', 'notes', 'card description', 'details', 'body'],
  type: ['type', 'issue type', 'issuetype', 'kind'],
  status: ['status', 'section/column', 'section', 'column', 'list name', 'list', 'state', 'stage'],
  priority: ['priority'],
  assignee: ['assignee', 'assigned to', 'owner', 'members', 'resource names', 'person', 'responsible'],
  labels: ['labels', 'tags', 'label', 'components'],
  start: ['start', 'start date', 'begin', 'planned start'],
  due: ['due', 'due date', 'finish', 'end date', 'end', 'deadline', 'planned finish'],
  estimate: ['estimate (h)', 'estimate', 'original estimate', 'estimated hours', 'hours', 'work'],
  progress: ['progress (%)', 'progress', '% complete', 'percent complete', 'completion'],
  points: ['points', 'story points', 'custom field (story points)'],
  parent: ['parent', 'parent task', 'parent id', 'parent summary', 'epic link'],
  deps: ['depends on', 'predecessors', 'blocked by', 'dependencies'],
  created: ['created', 'created at', 'creation date'],
  completed: ['completed', 'completed at', 'resolved', 'date completed'],
};
export const IMPORT_FIELDS = [
  ['title', 'Task name'], ['description', 'Description'], ['status', 'Status'], ['priority', 'Priority'], ['assignee', 'Assignee'], ['labels', 'Labels'],
  ['type', 'Type'], ['start', 'Start date'], ['due', 'Due date'], ['estimate', 'Estimate (hours)'], ['progress', 'Progress'], ['points', 'Points'],
  ['key', 'Its number in the other tool'], ['parent', 'Parent task'], ['deps', 'Depends on'], ['created', 'Created on'], ['completed', 'Completed on'],
];
/** Guesses what each column of an imported file holds: { title: 1, due: 4, ... } (column positions). */
export function guessMapping(header) {
  const names = header.map((h) => String(h || '').trim().toLowerCase());
  const map = {};
  for (const [field, aliases] of Object.entries(ALIASES)) {
    for (const a of aliases) { const i = names.indexOf(a); if (i >= 0 && !Object.values(map).includes(i)) { map[field] = i; break; } }
  }
  return map;
}

const hours = (v) => {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return null;
  let m = /^(\d+(?:[.,]\d+)?)\s*(h|hr|hrs|hours?)?$/.exec(s);
  if (m) return Number(m[1].replace(',', '.'));
  m = /^(\d+(?:\.\d+)?)\s*(d|days?)$/.exec(s);
  if (m) return Number(m[1]) * 8;
  m = /^(?:(\d+)w)?\s*(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec(s);
  if (m && m[0]) return (+m[1] || 0) * 40 + (+m[2] || 0) * 8 + (+m[3] || 0) + (+m[4] || 0) / 60;
  return null;
};
const category = (name) => (/done|complete|closed|resolved|finished|shipped|fixed/i.test(name) ? 'done' : /progress|doing|review|testing|active|started|working|qa/i.test(name) ? 'doing' : 'todo');

/**
 * Creates tasks in a project from the rows of an imported file (without the header row).
 * Statuses, people and labels that do not exist yet are created. Returns counts of what was made.
 */
export function importRows(d, projectId, rows, mapping, { dayFirst = true, today } = {}) {
  const made = { tasks: 0, people: 0, labels: 0, statuses: 0, skipped: 0 };
  const get = (row, f) => (mapping[f] == null || mapping[f] < 0 ? '' : String(row[mapping[f]] ?? '').trim());
  const person = (name) => {
    name = name.split(/[,;]/)[0].trim();
    if (!name) return null;
    const found = d.all('people').find((p) => p.name.toLowerCase() === name.toLowerCase() || (p.email && p.email.toLowerCase() === name.toLowerCase()));
    if (found) return found.id;
    made.people++;
    return addPerson(d, { name });
  };
  const status = (name) => {
    if (!name) return null;
    const p = d.project(projectId);
    const found = p.statuses.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (found) return found.id;
    const s = { id: newId('s'), name: name.slice(0, 40), category: category(name), wip: 0 };
    const e = d.edit('projects', projectId);
    const at = s.category === 'done' ? e.statuses.length : e.statuses.findIndex((x) => x.category === 'done');
    e.statuses = [...e.statuses.slice(0, at), s, ...e.statuses.slice(at)];
    made.statuses++;
    return s.id;
  };
  const byKey = new Map(), byTitle = new Map(), later = [];
  for (const row of rows) {
    const title = get(row, 'title');
    if (!title) { made.skipped++; continue; }
    const labels = get(row, 'labels').split(/[,;]/).map((l) => l.trim()).filter(Boolean).map((name) => {
      if (!d.all('labels').some((l) => l.name.toLowerCase() === name.toLowerCase())) made.labels++;
      return addLabel(d, { name });
    });
    const pr = get(row, 'priority').toLowerCase();
    const ty = get(row, 'type').toLowerCase();
    const prog = parseFloat(get(row, 'progress').replace('%', ''));
    const completed = parseDate(get(row, 'completed').slice(0, 10), today, dayFirst) || parseDate(get(row, 'completed'), today, dayFirst);
    const points = parseFloat(get(row, 'points'));
    const statusId = status(get(row, 'status'));
    const id = addTask(d, {
      projectId, title, description: get(row, 'description'), status: statusId || undefined,
      priority: (PRIORITIES.find((p) => p.name.toLowerCase() === pr || p.id === pr) || (/highest|critical|blocker|p0|p1/.test(pr) ? PRIORITIES[0] : /lowest|minor|trivial/.test(pr) ? PRIORITIES[3] : /medium|major/.test(pr) ? PRIORITIES[2] : PRIORITIES[2])).id,
      type: (TYPES.find((t) => t.name.toLowerCase() === ty || t.id === ty) || (/bug|defect/.test(ty) ? TYPES[2] : /story|feature|improvement/.test(ty) ? TYPES[3] : /epic/.test(ty) ? TYPES[4] : /milestone/.test(ty) ? TYPES[1] : TYPES[0])).id,
      assignee: person(get(row, 'assignee')), labels,
      start: parseDate(get(row, 'start').slice(0, 10), today, dayFirst) || parseDate(get(row, 'start'), today, dayFirst),
      due: parseDate(get(row, 'due').slice(0, 10), today, dayFirst) || parseDate(get(row, 'due'), today, dayFirst),
      estimate: hours(get(row, 'estimate')), progress: Number.isFinite(prog) ? (prog <= 1 && /\./.test(get(row, 'progress')) ? prog * 100 : prog) : 0,
      points: Number.isFinite(points) ? points : null,
    });
    const t = d.edit('tasks', id);
    const created = parseDate(get(row, 'created').slice(0, 10), today, dayFirst);
    if (created) t.createdAt = `${created}T09:00:00Z`;
    if (t.completedAt && completed) t.completedAt = `${completed}T17:00:00Z`;
    made.tasks++;
    if (get(row, 'key')) byKey.set(get(row, 'key').toLowerCase(), id);
    if (!byTitle.has(title.toLowerCase())) byTitle.set(title.toLowerCase(), id);
    if (get(row, 'parent') || get(row, 'deps')) later.push({ id, parent: get(row, 'parent'), deps: get(row, 'deps') });
  }
  const find = (ref) => byKey.get(ref.toLowerCase()) || byTitle.get(ref.toLowerCase()) || null;
  for (const l of later) {
    const parent = l.parent && find(l.parent);
    if (parent && parent !== l.id) {
      let loop = false;
      for (let a = d.task(parent); a; a = a.parent ? d.task(a.parent) : null) if (a.id === l.id) loop = true;
      if (!loop) d.edit('tasks', l.id).parent = parent;
    }
    const deps = [];
    for (const part of l.deps.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
      const m = /^(.*?)(FS|SS|FF|SF)?\s*(?:([+-]\s*\d+)\s*d(?:ays?)?)?$/i.exec(part);
      const target = find((m ? m[1] : part).trim());
      if (target && target !== l.id && !deps.some((x) => x.id === target)) deps.push({ id: target, type: m && m[2] ? m[2].toUpperCase() : 'FS', lag: m && m[3] ? parseInt(m[3].replace(/\s/g, ''), 10) : 0 });
    }
    if (deps.length) d.edit('tasks', l.id).deps = deps;
  }
  // Drop any dependency that would make a loop, so the schedule can always be worked out.
  const index = new Index(d.s);
  for (const l of later) {
    const t = d.task(l.id);
    const safe = t.deps.filter((dep) => {
      const seen = new Set(), stack = [dep.id];
      while (stack.length) { const x = stack.pop(); if (x === l.id) return false; if (seen.has(x)) continue; seen.add(x); for (const y of (index.task(x) || { deps: [] }).deps) stack.push(y.id); }
      return true;
    });
    if (safe.length !== t.deps.length) d.edit('tasks', l.id).deps = safe;
  }
  return made;
}
