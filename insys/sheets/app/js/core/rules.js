// Conditional formatting (what a cell looks like because of its value) and data validation (what may be typed).
import { FErr, FArr, RefVal } from './values.js';
import { shiftFormula } from './formula.js';
import { compare, arr, str } from './eval.js';
import { formatValue } from './numfmt.js';
import { inRange } from './refs.js';

const truthy = (v) => v === true || (typeof v === 'number' && v !== 0);
const single = (v) => {
  if (v instanceof RefVal) return v.sheet.wb.valueAt(v.sheet, v.r1, v.c1);
  if (v instanceof FArr) return v.data.length ? v.data[0] : null;
  return v;
};
/** Work out a rule's formula as if it stood in (r, c). The formula is written for the top left cell of the rule's first range. */
function evalAt(wb, sheet, rule, f, r, c) {
  if (f === undefined || f === null || f === '') return null;
  const o = rule.ranges[0];
  let src = String(f);
  if (r !== o.r1 || c !== o.c1) { try { src = shiftFormula(src, r - o.r1, c - o.c1); } catch { return null; } }
  return wb.evalText(src, sheet, r, c);
}
const scalarAt = (wb, sheet, rule, f, r, c) => single(evalAt(wb, sheet, rule, f, r, c));

/** Everything about a rule that depends on all its cells, worked out once per recalculation. */
function stats(wb, sheet, rule) {
  let st = wb.caches.get(rule);
  if (st) return st;
  st = { res: new Map() };
  wb.caches.set(rule, st);
  const numbers = () => {
    if (st.nums) return st.nums;
    const nums = [];
    for (const g of rule.ranges) wb.scan(new RefVal(sheet, g.r1, g.c1, g.r2, g.c2), (v) => { if (typeof v === 'number') nums.push(v); });
    nums.sort((a, b) => a - b);
    return (st.nums = nums);
  };
  st.numbers = numbers;
  st.counts = () => {
    if (st.cnt) return st.cnt;
    const cnt = new Map();
    for (const g of rule.ranges) wb.scan(new RefVal(sheet, g.r1, g.c1, g.r2, g.c2), (v) => { if (v instanceof FErr) return; const k = typeof v === 'string' ? `s${v.toLowerCase()}` : `${typeof v}${v}`; cnt.set(k, (cnt.get(k) || 0) + 1); });
    return (st.cnt = cnt);
  };
  /** The number a point of a colour scale or data bar stands for. */
  st.point = (p, fallbackLow) => {
    const nums = numbers();
    if (!nums.length) return 0;
    const lo = nums[0], hi = nums[nums.length - 1];
    const val = () => { if (typeof p.val === 'number') return p.val; const o = rule.ranges[0]; const v = single(wb.evalText(String(p.val ?? 0), sheet, o.r1, o.c1)); return typeof v === 'number' ? v : 0; };
    switch (p.type) {
      case 'min': return lo;
      case 'max': return hi;
      case 'num': case 'formula': return val();
      case 'percent': return lo + ((hi - lo) * val()) / 100;
      case 'percentile': { const k = (Math.max(0, Math.min(100, val())) / 100) * (nums.length - 1), i = Math.floor(k); return i + 1 < nums.length ? nums[i] + (nums[i + 1] - nums[i]) * (k - i) : nums[i]; }
      default: return fallbackLow ? lo : hi;
    }
  };
  return st;
}
const keyOf = (v) => (typeof v === 'string' ? `s${v.toLowerCase()}` : `${typeof v}${v}`);
const hexRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
function mix(a, b, t) {
  const x = hexRgb(a), y = hexRgb(b);
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}
const CELL_IS = {
  equal: (c) => c === 0, notEqual: (c) => c !== 0, greaterThan: (c) => c > 0, lessThan: (c) => c < 0, greaterThanOrEqual: (c) => c >= 0, lessThanOrEqual: (c) => c <= 0,
};

/** Does the rule apply to the value in (r, c)? For colour scales and data bars, returns what to draw. */
function test(wb, sheet, rule, r, c) {
  const v = wb.valueAt(sheet, r, c);
  switch (rule.type) {
    case 'cellIs': {
      if (v instanceof FErr) return false;
      const a = scalarAt(wb, sheet, rule, rule.f1, r, c);
      if (a instanceof FErr) return false;
      if (rule.op === 'between' || rule.op === 'notBetween') {
        const b = scalarAt(wb, sheet, rule, rule.f2, r, c);
        if (b instanceof FErr) return false;
        const lo = compare(a, b) <= 0 ? a : b, hi = lo === a ? b : a;
        const inside = compare(v, lo) >= 0 && compare(v, hi) <= 0;
        return rule.op === 'between' ? inside : !inside;
      }
      const fn = CELL_IS[rule.op];
      return fn ? fn(compare(v, a)) : false;
    }
    case 'expression': return truthy(scalarAt(wb, sheet, rule, rule.f1, r, c));
    case 'text': {
      const needle = String(rule.text ?? '').toLowerCase();
      if (!needle || v instanceof FErr) return false;
      const t = str(v).toLowerCase();
      switch (rule.textOp) {
        case 'notContains': return !t.includes(needle);
        case 'beginsWith': return t.startsWith(needle);
        case 'endsWith': return t.endsWith(needle);
        default: return t.includes(needle);
      }
    }
    case 'top': {
      if (typeof v !== 'number') return false;
      const nums = stats(wb, sheet, rule).numbers();
      if (!nums.length) return false;
      const n = Math.max(1, Math.min(nums.length, rule.percent ? Math.floor((nums.length * (rule.rank || 10)) / 100) : Math.round(rule.rank || 10)));
      return rule.bottom ? v <= nums[n - 1] : v >= nums[nums.length - n];
    }
    case 'average': {
      if (typeof v !== 'number') return false;
      const st = stats(wb, sheet, rule), nums = st.numbers();
      if (!nums.length) return false;
      if (st.avg === undefined) st.avg = nums.reduce((a, b) => a + b, 0) / nums.length;
      return rule.above === false ? (rule.equalAverage ? v <= st.avg : v < st.avg) : (rule.equalAverage ? v >= st.avg : v > st.avg);
    }
    case 'duplicate': case 'unique': {
      if (v === null || v instanceof FErr) return false;
      const n = stats(wb, sheet, rule).counts().get(keyOf(v)) || 0;
      return rule.type === 'duplicate' ? n > 1 : n === 1;
    }
    case 'blanks': return v === null || (typeof v === 'string' && v.trim() === '');
    case 'noBlanks': return !(v === null || (typeof v === 'string' && v.trim() === ''));
    case 'errors': return v instanceof FErr;
    case 'noErrors': return !(v instanceof FErr);
    case 'colorScale': {
      if (typeof v !== 'number' || !rule.points || rule.points.length < 2) return false;
      const st = stats(wb, sheet, rule);
      if (!st.stops) st.stops = rule.points.map((p, i) => st.point(p, i === 0));
      const stops = st.stops, pts = rule.points;
      if (v <= stops[0]) return { fill: pts[0].color };
      for (let i = 1; i < stops.length; i++) {
        if (v <= stops[i]) { const span = stops[i] - stops[i - 1]; return { fill: span > 0 ? mix(pts[i - 1].color, pts[i].color, (v - stops[i - 1]) / span) : pts[i].color }; }
      }
      return { fill: pts[pts.length - 1].color };
    }
    case 'dataBar': {
      if (typeof v !== 'number') return false;
      const st = stats(wb, sheet, rule);
      if (!st.bar) {
        let lo = st.point(rule.min || { type: 'min' }, true);
        const hi = st.point(rule.max || { type: 'max' }, false);
        if ((!rule.min || rule.min.type === 'min') && lo > 0) lo = 0; // bars grow from zero unless there are negative numbers
        st.bar = { lo, hi };
      }
      const { lo, hi } = st.bar;
      return { bar: { frac: hi > lo ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : v >= hi ? 1 : 0, color: rule.color || '#3fb97a' } };
    }
    default: return false;
  }
}

const STYLE_KEYS = ['color', 'fill', 'bold', 'italic', 'underline', 'strike'];
/**
 * What conditional formatting adds to the look of a cell: null, or an object with any of
 * color, fill, bold, italic, underline, strike and bar ({ frac, color }).
 * Earlier rules win where two rules set the same thing.
 */
export function condFormatAt(wb, sheet, r, c) {
  const rules = sheet.condFormats;
  if (!rules.length) return null;
  let out = null;
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    let hit = false;
    for (const g of rule.ranges) if (inRange(g, r, c)) { hit = true; break; }
    if (!hit) continue;
    const st = stats(wb, sheet, rule);
    const key = r * 16384 + c;
    let res = st.res.get(key);
    if (res === undefined) { try { res = test(wb, sheet, rule, r, c); } catch { res = false; } st.res.set(key, res); }
    if (!res) continue;
    out = out || {};
    if (res === true) { const s = rule.style || {}; for (const k of STYLE_KEYS) if (s[k] !== undefined && s[k] !== null && s[k] !== false && out[k] === undefined) out[k] = s[k]; }
    else { if (res.fill && out.fill === undefined) out.fill = res.fill; if (res.bar && !out.bar) out.bar = res.bar; }
    if (rule.stopIfTrue) break;
  }
  return out;
}

/** A sentence that says what a rule does, for the list of rules. */
export function describeRule(rule) {
  const q = (s) => `"${s}"`;
  switch (rule.type) {
    case 'cellIs': {
      const ops = { equal: 'equal to', notEqual: 'not equal to', greaterThan: 'greater than', lessThan: 'less than', greaterThanOrEqual: 'at least', lessThanOrEqual: 'at most' };
      if (rule.op === 'between') return `Value is between ${rule.f1} and ${rule.f2}`;
      if (rule.op === 'notBetween') return `Value is not between ${rule.f1} and ${rule.f2}`;
      return `Value is ${ops[rule.op] || rule.op} ${rule.f1}`;
    }
    case 'expression': return `Formula: =${rule.f1}`;
    case 'text': return `Text ${{ contains: 'contains', notContains: 'does not contain', beginsWith: 'begins with', endsWith: 'ends with' }[rule.textOp || 'contains']} ${q(rule.text)}`;
    case 'top': return `${rule.bottom ? 'Bottom' : 'Top'} ${rule.rank || 10}${rule.percent ? '%' : ''}`;
    case 'average': return `${rule.above === false ? 'Below' : 'Above'} average`;
    case 'duplicate': return 'Duplicate values';
    case 'unique': return 'Unique values';
    case 'blanks': return 'Blank cells';
    case 'noBlanks': return 'Cells that are not blank';
    case 'errors': return 'Errors';
    case 'noErrors': return 'Cells without errors';
    case 'colorScale': return `Colour scale, ${rule.points.length} colours`;
    case 'dataBar': return 'Data bars';
    default: return 'Rule';
  }
}

// ---- data validation ---------------------------------------------------------------------------------------------------
/** The validation rule that covers a cell, or null. */
export function validationAt(sheet, r, c) {
  const list = sheet.validations;
  for (let i = list.length - 1; i >= 0; i--) for (const g of list[i].ranges) if (inRange(g, r, c)) return list[i];
  return null;
}
/** The choices of a list rule, as { text, value } in the order they are given. */
export function listItems(wb, sheet, rule, r, c) {
  const f = String(rule.f1 ?? '').trim();
  if (!f) return [];
  if (f.startsWith('"') && f.endsWith('"') && f.length >= 2) return f.slice(1, -1).replace(/""/g, '"').split(',').map((s) => s.trim()).filter((s) => s !== '').map((s) => ({ text: s, value: s }));
  const v = evalAt(wb, sheet, rule, f, r, c);
  const out = [];
  if (v instanceof RefVal) {
    const b = wb.bounds(v.sheet);
    const r2 = Math.min(v.r2, b.rows - 1), c2 = Math.min(v.c2, b.cols - 1);
    for (let rr = v.r1; rr <= r2; rr++) for (let cc = v.c1; cc <= c2; cc++) {
      const x = wb.valueAt(v.sheet, rr, cc);
      if (x === null || x instanceof FErr) continue;
      out.push({ text: formatValue(x, v.sheet.styleAt(rr, cc).fmt).text, value: x });
    }
  } else if (v instanceof FArr) { for (const x of arr(v).data) if (x !== null && !(x instanceof FErr)) out.push({ text: str(x), value: x }); }
  else if (v !== null && !(v instanceof FErr)) out.push({ text: str(v), value: v });
  return out.slice(0, 5000);
}
const BETWEEN = {
  between: (v, a, b) => v >= Math.min(a, b) && v <= Math.max(a, b), notBetween: (v, a, b) => !(v >= Math.min(a, b) && v <= Math.max(a, b)),
  equal: (v, a) => v === a, notEqual: (v, a) => v !== a, greaterThan: (v, a) => v > a, lessThan: (v, a) => v < a, greaterThanOrEqual: (v, a) => v >= a, lessThanOrEqual: (v, a) => v <= a,
};
/** Is what the cell holds now allowed by its validation rule? Empty cells and cells without a rule always are. */
export function isValid(wb, sheet, r, c) {
  const rule = validationAt(sheet, r, c);
  if (!rule) return true;
  const v = wb.valueAt(sheet, r, c);
  if (v === null || v === '') return true;
  if (v instanceof FErr) return false;
  const limit = (f) => { const x = scalarAt(wb, sheet, rule, f, r, c); return typeof x === 'number' ? x : typeof x === 'boolean' ? Number(x) : null; };
  const cmp = (n) => {
    const fn = BETWEEN[rule.op || 'between'] || BETWEEN.between;
    const a = limit(rule.f1);
    if (a === null) return true; // a limit that cannot be worked out does not block typing, as in Excel
    if (rule.op === 'between' || rule.op === 'notBetween' || !rule.op) { const b = limit(rule.f2); if (b === null) return true; return fn(n, a, b); }
    return fn(n, a);
  };
  switch (rule.type) {
    case 'list': {
      const items = listItems(wb, sheet, rule, r, c);
      const t = str(v).toLowerCase();
      return items.some((it) => (typeof it.value === 'number' && typeof v === 'number' ? it.value === v : str(it.value).toLowerCase() === t || it.text.toLowerCase() === t));
    }
    case 'whole': return typeof v === 'number' && Number.isInteger(v) && cmp(v);
    case 'decimal': case 'date': return typeof v === 'number' && cmp(v);
    case 'time': return typeof v === 'number' && cmp(v);
    case 'textLength': return cmp(str(v).length);
    case 'custom': { const x = scalarAt(wb, sheet, rule, rule.f1, r, c); return x instanceof FErr ? false : truthy(x); }
    default: return true;
  }
}
/** The message to show when a rule rejects what was typed. */
export function validationMessage(rule) {
  if (rule.error) return { title: rule.errorTitle || 'This value is not allowed', text: rule.error };
  const lim = rule.op === 'between' || rule.op === 'notBetween' || !rule.op ? `${rule.op === 'notBetween' ? 'not ' : ''}between ${rule.f1} and ${rule.f2}` : `${{ equal: 'equal to', notEqual: 'not equal to', greaterThan: 'greater than', lessThan: 'less than', greaterThanOrEqual: 'at least', lessThanOrEqual: 'at most' }[rule.op]} ${rule.f1}`;
  const text = {
    list: 'Choose one of the values in the list.', whole: `Type a whole number ${lim}.`, decimal: `Type a number ${lim}.`, date: `Type a date ${lim}.`, time: `Type a time ${lim}.`,
    textLength: `Type text with a length ${lim}.`, custom: 'This value does not meet the rule set for this cell.',
  }[rule.type] || 'This value does not meet the rule set for this cell.';
  return { title: rule.errorTitle || 'This value is not allowed', text };
}
