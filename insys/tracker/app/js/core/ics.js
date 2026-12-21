// Calendar export: tasks with dates as all-day events in an .ics file that
// Outlook, Apple Calendar and Google Calendar can open.
import { addDays } from './dates.js';

const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Lines longer than 75 bytes must be folded. */
function fold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}
export function toIcs(index, tasks, { name = 'InSys Tracker', stamp = new Date().toISOString() } = {}) {
  const dt = (d) => d.replace(/-/g, '');
  const now = stamp.replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//InSys//InSys Tracker//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(name)}`];
  for (const t of tasks) {
    const r = index.rollup(t);
    if (!r.due) continue;
    const who = index.person(t.assignee);
    const project = index.project(t.projectId);
    lines.push('BEGIN:VEVENT', `UID:${t.id}@insys-tracker`, `DTSTAMP:${now}`, `DTSTART;VALUE=DATE:${dt(r.start || r.due)}`, `DTEND;VALUE=DATE:${dt(addDays(r.due, 1))}`,
      `SUMMARY:${esc(`${t.type === 'milestone' ? '◆ ' : ''}${index.key(t)} ${t.title}`)}`,
      `DESCRIPTION:${esc([`Project: ${project.name}`, who ? `Assignee: ${who.name}` : '', t.description].filter(Boolean).join('\n'))}`,
      `CATEGORIES:${esc(project.name)}`, 'STATUS:CONFIRMED', 'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
