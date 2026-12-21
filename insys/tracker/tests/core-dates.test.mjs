import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Calendar, addDays, addMonths, diffDays, weekday, parseDate, isDate, startOfWeek, endOfMonth, weekNumber, formatDate, relativeDate } from '../app/js/core/dates.js';

test('plain date arithmetic', () => {
  assert.equal(addDays('2026-02-27', 3), '2026-03-02');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29'); // leap year
  assert.equal(diffDays('2026-12-31', '2027-01-01'), 1);
  assert.equal(weekday('2026-03-09'), 1); // Monday
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-11-15', 3), '2027-02-15');
  assert.equal(endOfMonth('2028-02-10'), '2028-02-29');
  assert.equal(startOfWeek('2026-03-11', 1), '2026-03-09');
  assert.equal(startOfWeek('2026-03-11', 0), '2026-03-08');
  assert.equal(weekNumber('2026-01-01'), 1);
  assert.equal(weekNumber('2027-01-01'), 53);
  assert.equal(weekNumber('2026-12-28'), 53);
});

test('only real dates count as dates', () => {
  assert.ok(isDate('2026-03-09'));
  for (const bad of ['2026-02-30', '2026-13-01', '26-03-09', '2026-3-9', '', null, 20260309]) assert.equal(isDate(bad), false, String(bad));
});

test('dates a person types are understood', () => {
  const now = '2026-03-09';
  assert.equal(parseDate('today', now), now);
  assert.equal(parseDate('Tomorrow', now), '2026-03-10');
  assert.equal(parseDate('+3', now), '2026-03-12');
  assert.equal(parseDate('+2w', now), '2026-03-23');
  assert.equal(parseDate('fri', now), '2026-03-13');
  assert.equal(parseDate('mon', now), '2026-03-16'); // next Monday, not today
  assert.equal(parseDate('3/4/2026', now), '2026-04-03');
  assert.equal(parseDate('3/4/2026', now, false), '2026-03-04');
  assert.equal(parseDate('9 Mar', now), '2026-03-09');
  assert.equal(parseDate('March 21, 2027', now), '2027-03-21');
  assert.equal(parseDate('21st march 2027', now), '2027-03-21');
  assert.equal(parseDate('31/2/2026', now), null);
  assert.equal(parseDate('soon', now), null);
});

test('dates are written the way the setting says', () => {
  assert.equal(formatDate('2026-03-09', { thisYear: 2026 }), '9 Mar');
  assert.equal(formatDate('2025-03-09', { thisYear: 2026 }), '9 Mar 2025');
  assert.equal(formatDate('2026-03-09', { style: 'us', thisYear: 2026 }), 'Mar 9');
  assert.equal(formatDate('2026-03-09', { style: 'iso' }), '2026-03-09');
  assert.equal(relativeDate('2026-03-10', '2026-03-09'), 'Tomorrow');
  assert.equal(relativeDate('2026-03-08', '2026-03-09'), 'Yesterday');
});

test('working days skip weekends and holidays', () => {
  const cal = new Calendar({ workdays: [1, 2, 3, 4, 5], holidays: [{ date: '2026-03-11', name: 'Holiday' }] });
  assert.equal(cal.isWorkday('2026-03-07'), false);
  assert.equal(cal.isWorkday('2026-03-11'), false);
  assert.equal(cal.snap('2026-03-07'), '2026-03-09');
  assert.equal(cal.snap('2026-03-08', -1), '2026-03-06');
  assert.equal(cal.add('2026-03-06', 1), '2026-03-09');
  assert.equal(cal.add('2026-03-10', 1), '2026-03-12'); // over the holiday
  assert.equal(cal.add('2026-03-09', -1), '2026-03-06');
  assert.equal(cal.count('2026-03-09', '2026-03-13'), 4);
  assert.equal(cal.count('2026-03-13', '2026-03-09'), 0);
  assert.equal(cal.between('2026-03-06', '2026-03-10'), 2);
  assert.equal(cal.between('2026-03-10', '2026-03-06'), -2);
  assert.equal(cal.end('2026-03-09', 3), '2026-03-12');
  assert.equal(cal.begin('2026-03-12', 3), '2026-03-09');
  assert.equal(cal.end('2026-03-07', 1), '2026-03-09'); // starting on a Saturday means starting on Monday
});

test('a calendar with no working days falls back to Monday to Friday', () => {
  const cal = new Calendar({ workdays: [] });
  assert.equal(cal.add('2026-03-06', 1), '2026-03-09');
});
