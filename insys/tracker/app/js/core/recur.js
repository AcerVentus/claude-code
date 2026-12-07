// Repeating tasks: when one is finished, the next one is made from it.
import { addDays, addMonths, diffDays, weekday } from './dates.js';

export const describeRecur = (r) => {
  if (!r) return 'Does not repeat';
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.freq];
  const every = r.interval === 1 ? `Every ${unit}` : `Every ${r.interval} ${unit}s`;
  const days = r.freq === 'weekly' && r.weekdays.length ? ` on ${r.weekdays.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ')}` : '';
  return `${every}${days}${r.until ? ` until ${r.until}` : ''}${r.from === 'done' ? ', counted from the day it is finished' : ''}`;
};

/** The date after `base` on which the task falls due next. */
export function nextDate(r, base) {
  if (r.freq === 'daily') return addDays(base, r.interval);
  if (r.freq === 'monthly') return addMonths(base, r.interval);
  if (r.freq === 'yearly') return addMonths(base, 12 * r.interval);
  if (!r.weekdays.length) return addDays(base, 7 * r.interval);
  // Weekly on chosen days: the next chosen day in this week, otherwise the first one `interval` weeks on.
  const days = [...r.weekdays].sort((a, b) => a - b);
  const today = weekday(base);
  const later = days.find((d) => d > today);
  if (later !== undefined) return addDays(base, later - today);
  return addDays(base, 7 * r.interval - today + days[0]);
}

/**
 * The dates of the next occurrence of a repeating task: { start, due }, or null when the
 * repetition has ended. `finishedOn` is the day the current one was completed.
 */
export function nextOccurrence(task, finishedOn) {
  const r = task.recur;
  if (!r) return null;
  const anchor = task.due || task.start || finishedOn;
  let due = nextDate(r, r.from === 'done' ? finishedOn : anchor);
  // A task finished late skips the occurrences it missed: the next one is always after the day it was finished.
  if (r.from !== 'done') for (let i = 0; i < 1000 && due <= finishedOn; i++) due = nextDate(r, due);
  if (r.until && due > r.until) return null;
  const length = task.start && task.due ? diffDays(task.start, task.due) : 0;
  return { start: task.start ? addDays(due, -length) : null, due };
}
