// Dates, money and percentages as people type them and as the tables show them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, formatStamp, parseDateText, formatNumber, formatMoney, parseMoney, parsePercent, formatPercent } from '../app/js/core/datefmt.js';
import { parseMoment } from '../app/js/core/time.js';

const today = parseMoment('2026-03-09T10:15'); // a Monday

test('a moment reads in each of the three date styles, with the time and the day when asked', () => {
  const m = parseMoment('2026-03-09T08:00');
  assert.equal(formatDate(m), '9 Mar 2026');
  assert.equal(formatDate(m, { style: 'mdy' }), 'Mar 9, 2026');
  assert.equal(formatDate(m, { style: 'iso' }), '2026-03-09');
  assert.equal(formatDate(m, { time: true }), '9 Mar 2026 08:00');
  assert.equal(formatDate(m, { weekday: true }), 'Mon 9 Mar 2026');
  assert.equal(formatDate(null), '');
  assert.equal(formatStamp('2027-12-31T17:00', { style: 'iso', time: true }), '2027-12-31 17:00');
  assert.equal(formatStamp('', {}), '');
});

test('dates are read the many ways they are typed', () => {
  const p = (text, opts = {}) => parseDateText(text, { today, ...opts });
  assert.equal(p('2026-03-09'), '2026-03-09');
  assert.equal(p('2026-03-09 14:30'), '2026-03-09T14:30');
  assert.equal(p('2026-03-09T14:30'), '2026-03-09T14:30');
  assert.equal(p('9 Mar 2026'), '2026-03-09');
  assert.equal(p('9 March 2026'), '2026-03-09');
  assert.equal(p('9th march'), '2026-03-09', 'no year: the year of today');
  assert.equal(p('Mar 9, 2026'), '2026-03-09');
  assert.equal(p('March 9'), '2026-03-09');
  assert.equal(p('Mon 9 Mar 2026'), '2026-03-09', 'what the app itself shows with the day in front');
  assert.equal(p('9 Sept 26'), '2026-09-09');
  assert.equal(p('9.3.2026'), '2026-03-09', 'with dots the day is always first');
  assert.equal(p('today'), '2026-03-09');
  assert.equal(p('tomorrow'), '2026-03-10');
  assert.equal(p('yesterday'), '2026-03-08');
  assert.equal(p('9 Mar 14:30'), '2026-03-09T14:30');
  assert.equal(p('9 Mar 2pm'), '2026-03-09T14:00');
  assert.equal(p('  9   mar   2026  '), '2026-03-09');
});

test('with slashes the chosen style decides which number is the day, unless only one reading is a date', () => {
  const p = (text, style) => parseDateText(text, { today, style });
  assert.equal(p('3/9/2026', 'dmy'), '2026-09-03');
  assert.equal(p('3/9/2026', 'mdy'), '2026-03-09');
  assert.equal(p('25/3/2026', 'dmy'), '2026-03-25');
  assert.equal(p('3/25/2026', 'dmy'), '2026-03-25', 'there is no month 25, so the 25 is the day');
  assert.equal(p('25/3/2026', 'mdy'), '2026-03-25');
  assert.equal(p('1/2', 'dmy'), '2026-02-01');
  assert.equal(p('1/2/27', 'dmy'), '2027-02-01');
});

test('what is not a date is refused, not guessed at', () => {
  const p = (text) => parseDateText(text, { today });
  for (const bad of ['', '   ', 'soon', '31 Feb 2026', '30/2/2026', '32 Mar 2026', '9 Foo 2026', '2026-13-01', '12', '9 Mar 25:00', 'Mar', '0/0/2026']) assert.equal(p(bad), null, JSON.stringify(bad));
  assert.equal(p('29 Feb 2028'), '2028-02-29', 'a leap day is a date');
  assert.equal(p('29 Feb 2027'), null);
});

test('numbers and money are written with thousands apart and read back', () => {
  assert.equal(formatNumber(1234.5), '1,234.5');
  assert.equal(formatNumber(1234.5, 2, true), '1,234.50');
  assert.equal(formatNumber(-1234567.891, 2), '-1,234,567.89');
  assert.equal(formatNumber(-0.001, 2), '0', 'never "-0"');
  assert.equal(formatNumber(NaN), '');
  assert.equal(formatNumber(null), '');
  assert.equal(formatMoney(1234.5), '$1,234.50');
  assert.equal(formatMoney(-20, '€'), '-€20.00');
  assert.equal(formatMoney(-0.001), '$0.00');
  assert.equal(formatMoney(95952), '$95,952.00');
  assert.equal(parseMoney('$1,234.50'), 1234.5);
  assert.equal(parseMoney('1 200'), 1200);
  assert.equal(parseMoney('1.2k'), 1200);
  assert.equal(parseMoney('2m'), 2000000);
  assert.equal(parseMoney('12,5'), 12.5, 'a comma before one or two digits is a decimal comma');
  assert.equal(parseMoney('-40'), -40);
  assert.equal(parseMoney(''), null);
  assert.equal(parseMoney('abc'), null);
  for (const n of [0, 1, 12.34, 999.99, 1000, 123456.78, 1e9]) assert.equal(parseMoney(formatMoney(n)), n, String(n));
});

test('percentages: 50 and 50% both mean a half', () => {
  assert.equal(parsePercent('50'), 0.5);
  assert.equal(parsePercent('50%'), 0.5);
  assert.equal(parsePercent(' 12,5 % '), 0.125);
  assert.equal(parsePercent('150'), 1.5);
  assert.equal(parsePercent('half'), null);
  assert.equal(parsePercent(''), null);
  assert.equal(formatPercent(0.5), '50%');
  assert.equal(formatPercent(0.125, 1), '12.5%');
  assert.equal(formatPercent(null), '');
});
