// Functions: arithmetic, rounding, trigonometry, sums and counts with conditions, everyday statistics.
import { S, R, num, int, str, first, arr, each, nums, fin, criteria, compare, approxEq } from './eval.js';
import { E, FErr, FArr, RefVal } from './values.js';

// ---- rounding that behaves like decimal arithmetic -------------------------------------------------
const sh = (x, n) => { const [m, e = '0'] = String(x).split('e'); return Number(`${m}e${Number(e) + n}`); };
const tidy = (x) => (Number.isFinite(x) && x !== 0 ? Number(x.toPrecision(15)) : x);
export function roundTo(x, n, how = Math.round) {
  if (!Number.isFinite(x) || x === 0) return x;
  if (n > 15) return x;
  const a = tidy(Math.abs(x));
  const r = sh(how(sh(a, n)), -n);
  return x < 0 ? -r : r;
}
const whole = (q) => { const r = Math.round(q); return Math.abs(q - r) < 1e-9 * Math.max(1, Math.abs(q)) ? r : q; };
const P = Math.PI;

S('ABS', 1, 1, ([x]) => Math.abs(num(x)));
S('SIGN', 1, 1, ([x]) => Math.sign(num(x)));
S('INT', 1, 1, ([x]) => Math.floor(whole(num(x))));
S('TRUNC ROUNDDOWN', 1, 2, ([x, n]) => roundTo(num(x), n === undefined ? 0 : int(n), Math.floor));
S('ROUND', 2, 2, ([x, n]) => roundTo(num(x), int(n)));
S('ROUNDUP', 2, 2, ([x, n]) => roundTo(num(x), int(n), Math.ceil));
S('MROUND', 2, 2, ([x, m]) => {
  x = num(x); m = num(m);
  if (m === 0 || x === 0) return 0;
  if (x * m < 0) throw E.NUM;
  return tidy(Math.round(whole(Math.abs(x / m)) + 0) * Math.abs(m) * Math.sign(x));
});
S('CEILING', 2, 2, ([x, s]) => {
  x = num(x); s = num(s);
  if (s === 0 || x === 0) return 0;
  if (x > 0 && s < 0) throw E.NUM;
  return tidy(Math.ceil(whole(x / s)) * s);
});
S('FLOOR', 2, 2, ([x, s]) => {
  x = num(x); s = num(s);
  if (x === 0) return 0;
  if (s === 0) throw E.DIV0;
  if (x > 0 && s < 0) throw E.NUM;
  return tidy(Math.floor(whole(x / s)) * s);
});
S('CEILING.MATH', 1, 3, ([x, s, mode]) => {
  x = num(x); s = Math.abs(s === undefined ? 1 : num(s));
  if (s === 0) return 0;
  return tidy(x < 0 && mode !== undefined && num(mode) !== 0 ? -Math.ceil(whole(-x / s)) * s : Math.ceil(whole(x / s)) * s);
});
S('FLOOR.MATH', 1, 3, ([x, s, mode]) => {
  x = num(x); s = Math.abs(s === undefined ? 1 : num(s));
  if (s === 0) return 0;
  return tidy(x < 0 && mode !== undefined && num(mode) !== 0 ? -Math.floor(whole(-x / s)) * s : Math.floor(whole(x / s)) * s);
});
S('CEILING.PRECISE ISO.CEILING', 1, 2, ([x, s]) => { x = num(x); s = Math.abs(s === undefined ? 1 : num(s)); return s === 0 ? 0 : tidy(Math.ceil(whole(x / s)) * s); });
S('FLOOR.PRECISE', 1, 2, ([x, s]) => { x = num(x); s = Math.abs(s === undefined ? 1 : num(s)); return s === 0 ? 0 : tidy(Math.floor(whole(x / s)) * s); });
S('EVEN', 1, 1, ([x]) => { x = num(x); const a = Math.ceil(whole(Math.abs(x) / 2)) * 2; return x < 0 ? -a : a; });
S('ODD', 1, 1, ([x]) => { x = num(x); let a = Math.ceil(whole(Math.abs(x))); if (a % 2 === 0) a += 1; return x < 0 ? -a : a; });
S('MOD', 2, 2, ([n, d]) => {
  n = num(n); d = num(d);
  if (d === 0) throw E.DIV0;
  const r = n - d * Math.floor(whole(n / d));
  return Math.abs(r) < Math.abs(d) * 1e-12 ? 0 : tidy(r);
});
S('QUOTIENT', 2, 2, ([a, b]) => { a = num(a); b = num(b); if (b === 0) throw E.DIV0; return Math.trunc(a / b); });
S('POWER', 2, 2, ([a, b]) => { a = num(a); b = num(b); if (a === 0 && b === 0) throw E.NUM; if (a === 0 && b < 0) throw E.DIV0; return fin(a ** b); });
S('SQRT', 1, 1, ([x]) => fin(Math.sqrt(num(x))));
S('SQRTPI', 1, 1, ([x]) => fin(Math.sqrt(num(x) * P)));
S('EXP', 1, 1, ([x]) => fin(Math.exp(num(x))));
S('LN', 1, 1, ([x]) => { x = num(x); if (x <= 0) throw E.NUM; return Math.log(x); });
S('LOG10', 1, 1, ([x]) => { x = num(x); if (x <= 0) throw E.NUM; return Math.log10(x); });
S('LOG', 1, 2, ([x, b]) => {
  x = num(x); b = b === undefined ? 10 : num(b);
  if (x <= 0 || b <= 0) throw E.NUM;
  if (b === 1) throw E.DIV0;
  return b === 10 ? Math.log10(x) : b === 2 ? Math.log2(x) : Math.log(x) / Math.log(b);
});
S('PI', 0, 0, () => P);
S('DEGREES', 1, 1, ([x]) => (num(x) * 180) / P);
S('RADIANS', 1, 1, ([x]) => (num(x) * P) / 180);
for (const [name, f] of Object.entries({ SIN: Math.sin, COS: Math.cos, TAN: Math.tan, ATAN: Math.atan, SINH: Math.sinh, COSH: Math.cosh, TANH: Math.tanh, ASINH: Math.asinh })) S(name, 1, 1, ([x]) => fin(f(num(x))));
S('ASIN', 1, 1, ([x]) => fin(Math.asin(num(x))));
S('ACOS', 1, 1, ([x]) => fin(Math.acos(num(x))));
S('ACOSH', 1, 1, ([x]) => fin(Math.acosh(num(x))));
S('ATANH', 1, 1, ([x]) => fin(Math.atanh(num(x))));
S('ATAN2', 2, 2, ([x, y]) => { x = num(x); y = num(y); if (x === 0 && y === 0) throw E.DIV0; return Math.atan2(y, x); });
const recip = (f) => ([x]) => { const v = f(num(x)); if (v === 0) throw E.DIV0; return fin(1 / v); };
S('COT', 1, 1, recip(Math.tan)); S('SEC', 1, 1, recip(Math.cos)); S('CSC', 1, 1, recip(Math.sin));
S('COTH', 1, 1, recip(Math.tanh)); S('SECH', 1, 1, recip(Math.cosh)); S('CSCH', 1, 1, recip(Math.sinh));
S('ACOT', 1, 1, ([x]) => P / 2 - Math.atan(num(x)));
S('ACOTH', 1, 1, ([x]) => { x = num(x); if (Math.abs(x) <= 1) throw E.NUM; return 0.5 * Math.log((x + 1) / (x - 1)); });

export function factorial(n) { if (n < 0) throw E.NUM; if (n > 170) throw E.NUM; let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }
export function combin(n, k) {
  if (n < 0 || k < 0 || k > n) throw E.NUM;
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}
S('FACT', 1, 1, ([n]) => factorial(int(n)));
S('FACTDOUBLE', 1, 1, ([n]) => { n = int(n); if (n < -1) throw E.NUM; let r = 1; for (let i = n; i > 1; i -= 2) r *= i; return fin(r); });
S('COMBIN', 2, 2, ([n, k]) => combin(int(n), int(k)));
S('COMBINA', 2, 2, ([n, k]) => { n = int(n); k = int(k); if (n < 0 || k < 0) throw E.NUM; return n === 0 && k === 0 ? 1 : combin(n + k - 1, k); });
S('PERMUT', 2, 2, ([n, k]) => { n = int(n); k = int(k); if (n < 0 || k < 0 || k > n) throw E.NUM; let r = 1; for (let i = 0; i < k; i++) r *= n - i; return fin(r); });
S('PERMUTATIONA', 2, 2, ([n, k]) => { n = int(n); k = int(k); if (n < 0 || k < 0) throw E.NUM; return fin(n ** k); });
const gcd2 = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
R('GCD', 1, 255, (args) => nums(args).map((v) => { if (v < 0) throw E.NUM; return Math.trunc(v); }).reduce(gcd2, 0));
R('LCM', 1, 255, (args) => nums(args).map((v) => { if (v < 0) throw E.NUM; return Math.trunc(v); }).reduce((a, b) => (a === 0 || b === 0 ? 0 : (a / gcd2(a, b)) * b), 1));
R('MULTINOMIAL', 1, 255, (args) => { const v = nums(args).map((x) => { if (x < 0) throw E.NUM; return Math.trunc(x); }); let r = factorial(v.reduce((a, b) => a + b, 0)); for (const x of v) r /= factorial(x); return Math.round(r); });
S('RAND', 0, 0, () => Math.random());
S('RANDBETWEEN', 2, 2, ([a, b]) => { a = Math.ceil(num(a)); b = Math.floor(num(b)); if (a > b) throw E.NUM; return a + Math.floor(Math.random() * (b - a + 1)); });
S('ROMAN', 1, 2, ([n]) => {
  n = int(n);
  if (n < 0 || n > 3999) throw E.VALUE;
  let out = '';
  for (const [v, s] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]) while (n >= v) { out += s; n -= v; }
  return out;
});
S('ARABIC', 1, 1, ([t]) => {
  let s = str(t).trim().toUpperCase(), sign = 1;
  if (s.startsWith('-')) { sign = -1; s = s.slice(1); }
  const val = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < s.length; i++) { const v = val[s[i]]; if (!v) throw E.VALUE; total += val[s[i + 1]] > v ? -v : v; }
  return sign * total;
});
S('BASE', 2, 3, ([n, radix, len]) => {
  n = int(n); radix = int(radix); len = len === undefined ? 0 : int(len);
  if (n < 0 || radix < 2 || radix > 36 || len < 0 || len > 255) throw E.NUM;
  return n.toString(radix).toUpperCase().padStart(len, '0');
});
S('DECIMAL', 2, 2, ([t, radix]) => {
  radix = int(radix);
  if (radix < 2 || radix > 36) throw E.NUM;
  const s = str(t).trim().toLowerCase();
  if (!s) return 0;
  let v = 0;
  for (const ch of s) { const d = parseInt(ch, 36); if (Number.isNaN(d) || d >= radix) throw E.NUM; v = v * radix + d; }
  return v;
});

// ---- sums ------------------------------------------------------------------------------------------
const add = (v) => { let s = 0, c = 0; for (const x of v) { const y = x - c, t = s + y; c = t - s - y; s = t; } return s; }; // keeps small terms from getting lost
export const sum = (v) => { const s = add(v); return s !== 0 && Math.abs(s) < 1e-15 * Math.max(...v.map(Math.abs), 0) ? 0 : s; };
R('SUM', 1, 255, (args) => sum(nums(args)));
R('PRODUCT', 1, 255, (args) => { const v = nums(args); return v.length ? fin(v.reduce((a, b) => a * b, 1)) : 0; });
R('SUMSQ', 1, 255, (args) => sum(nums(args).map((x) => x * x)));
R('SUMPRODUCT', 1, 255, (args) => {
  const as = args.map((a) => arr(a));
  const { rows, cols } = as[0];
  for (const a of as) if (a.rows !== rows || a.cols !== cols) throw E.VALUE;
  const terms = [];
  for (let i = 0; i < rows * cols; i++) {
    let p = 1;
    for (const a of as) { const v = a.data[i]; if (v instanceof FErr) throw v; p *= typeof v === 'number' ? v : 0; }
    terms.push(p);
  }
  return sum(terms);
});
function pairsOf(a, b) {
  const A = arr(a), B = arr(b);
  if (A.data.length !== B.data.length) throw E.NA;
  const xs = [], ys = [];
  for (let i = 0; i < A.data.length; i++) {
    const x = A.data[i], y = B.data[i];
    if (x instanceof FErr) throw x;
    if (y instanceof FErr) throw y;
    if (typeof x === 'number' && typeof y === 'number') { xs.push(x); ys.push(y); }
  }
  return [xs, ys];
}
R('SUMX2MY2', 2, 2, ([a, b]) => { const [x, y] = pairsOf(a, b); return sum(x.map((v, i) => v * v - y[i] * y[i])); });
R('SUMX2PY2', 2, 2, ([a, b]) => { const [x, y] = pairsOf(a, b); return sum(x.map((v, i) => v * v + y[i] * y[i])); });
R('SUMXMY2', 2, 2, ([a, b]) => { const [x, y] = pairsOf(a, b); return sum(x.map((v, i) => (v - y[i]) ** 2)); });

// ---- sums and counts with conditions -------------------------------------------------------------------
const dims = (x) => (x instanceof RefVal || x instanceof FArr ? [x.rows, x.cols] : [1, 1]);
/**
 * Walk the cells where every condition holds. `pairs` is [range, criterion, range, criterion, ...].
 * Calls hit(index, r, c) for each match (r, c inside the ranges). Returns how many matching cells lie
 * beyond the used part of the sheet (they are all empty, which only matters when counting blanks).
 */
function matchCells(pairs, hit) {
  const tests = [], blocks = [];
  let rows0, cols0;
  for (let i = 0; i < pairs.length; i += 2) {
    const g = pairs[i];
    if (g instanceof FErr) throw g;
    const [r, c] = dims(g);
    if (i === 0) { rows0 = r; cols0 = c; } else if (r !== rows0 || c !== cols0) throw E.VALUE;
    blocks.push(arr(g));
    tests.push(criteria(pairs[i + 1]));
  }
  const rows = Math.max(...blocks.map((b) => b.rows)), cols = Math.max(...blocks.map((b) => b.cols));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let ok = true;
      for (let k = 0; k < blocks.length && ok; k++) { const b = blocks[k]; ok = tests[k](r < b.rows && c < b.cols ? b.data[r * b.cols + c] : null); }
      if (ok) hit(r, c);
    }
  }
  return tests.every((t) => t(null)) ? rows0 * cols0 - rows * cols : 0;
}
/** The block the values come from: the given range, stretched to the size of the criteria range from its top-left cell. */
function valueBlock(sumRange, like) {
  if (sumRange instanceof FErr) throw sumRange;
  if (sumRange instanceof RefVal && like instanceof RefVal) return arr(new RefVal(sumRange.sheet, sumRange.r1, sumRange.c1, sumRange.r1 + like.rows - 1, sumRange.c1 + like.cols - 1));
  return arr(sumRange);
}
const pick = (b, r, c) => (r < b.rows && c < b.cols ? b.data[r * b.cols + c] : null);
function condValues(valueRange, pairs, stretch) {
  const b = stretch ? valueBlock(valueRange, pairs[0]) : arr(valueRange);
  if (!stretch) { const [r, c] = dims(valueRange), [r0, c0] = dims(pairs[0]); if (r !== r0 || c !== c0) throw E.VALUE; }
  const out = [];
  matchCells(pairs, (r, c) => { const v = pick(b, r, c); if (v instanceof FErr) throw v; if (typeof v === 'number') out.push(v); });
  return out;
}
R('COUNTIF', 2, 2, ([g, c]) => { let n = 0; const beyond = matchCells([g, c], () => { n++; }); return n + beyond; });
R('COUNTIFS', 2, 254, (args) => { if (args.length % 2) throw E.VALUE; let n = 0; const beyond = matchCells(args, () => { n++; }); return n + beyond; });
R('SUMIF', 2, 3, ([g, c, s]) => sum(condValues(s === undefined || s === null ? g : s, [g, c], true)));
R('SUMIFS', 3, 255, ([s, ...p]) => { if (p.length % 2) throw E.VALUE; return sum(condValues(s, p, false)); });
const mean = (v) => { if (!v.length) throw E.DIV0; return sum(v) / v.length; };
R('AVERAGEIF', 2, 3, ([g, c, s]) => mean(condValues(s === undefined || s === null ? g : s, [g, c], true)));
R('AVERAGEIFS', 3, 255, ([s, ...p]) => { if (p.length % 2) throw E.VALUE; return mean(condValues(s, p, false)); });
R('MAXIFS', 3, 255, ([s, ...p]) => { if (p.length % 2) throw E.VALUE; const v = condValues(s, p, false); return v.length ? Math.max(...v) : 0; });
R('MINIFS', 3, 255, ([s, ...p]) => { if (p.length % 2) throw E.VALUE; const v = condValues(s, p, false); return v.length ? Math.min(...v) : 0; });

// ---- everyday statistics -------------------------------------------------------------------------------
const maxOf = (v) => { let m = -Infinity; for (const x of v) if (x > m) m = x; return m; };
const minOf = (v) => { let m = Infinity; for (const x of v) if (x < m) m = x; return m; };
const sorted = (v) => Float64Array.from(v).sort();
export function variance(v, sample) {
  const n = v.length;
  if (n < (sample ? 2 : 1)) throw E.DIV0;
  const m = sum(v) / n;
  return sum(v.map((x) => (x - m) ** 2)) / (sample ? n - 1 : n);
}
export function median(v) { if (!v.length) throw E.NUM; const s = sorted(v), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; }
export function percentileInc(v, k) {
  if (!v.length || k < 0 || k > 1) throw E.NUM;
  const s = sorted(v), pos = k * (s.length - 1), lo = Math.floor(pos);
  return lo + 1 < s.length ? s[lo] + (pos - lo) * (s[lo + 1] - s[lo]) : s[lo];
}
export function percentileExc(v, k) {
  const n = v.length;
  if (!n || k <= 0 || k >= 1) throw E.NUM;
  const pos = k * (n + 1);
  if (pos < 1 || pos > n) throw E.NUM;
  const s = sorted(v), lo = Math.floor(pos);
  return lo < n ? s[lo - 1] + (pos - lo) * (s[lo] - s[lo - 1]) : s[n - 1];
}
export function modes(v) {
  const count = new Map();
  let best = 1;
  for (const x of v) { const n = (count.get(x) || 0) + 1; count.set(x, n); if (n > best) best = n; }
  if (best < 2) throw E.NA;
  return [...count].filter(([, n]) => n === best).map(([x]) => x);
}
export const kth = (v, k, largest) => { k = Math.ceil(k); if (k < 1 || k > v.length) throw E.NUM; const s = sorted(v); return largest ? s[s.length - k] : s[k - 1]; };
function countOf(args) {
  let n = 0;
  for (const a of args) {
    if (a instanceof RefVal || a instanceof FArr) each(a, (v) => { if (typeof v === 'number') n++; });
    else if (typeof a === 'number' || typeof a === 'boolean') n++;
    else if (typeof a === 'string' && a.trim() !== '') { try { num(a); n++; } catch { /* not a number */ } }
  }
  return n;
}
R('AVERAGE', 1, 255, (args) => mean(nums(args)));
R('AVERAGEA', 1, 255, (args) => mean(nums(args, true)));
R('COUNT', 1, 255, countOf);
R('COUNTA', 1, 255, (args) => { let n = 0; for (const a of args) { if (a instanceof RefVal || a instanceof FArr) each(a, () => { n++; }); else if (a !== null && a !== undefined) n++; } return n; });
R('COUNTBLANK', 1, 1, ([g]) => { if (!(g instanceof RefVal)) return first(g) === null || first(g) === '' ? 1 : 0; let filled = 0; each(g, (v) => { if (v !== '') filled++; }); return g.rows * g.cols - filled; });
R('MAX', 1, 255, (args) => { const v = nums(args); return v.length ? maxOf(v) : 0; });
R('MIN', 1, 255, (args) => { const v = nums(args); return v.length ? minOf(v) : 0; });
R('MAXA', 1, 255, (args) => { const v = nums(args, true); return v.length ? maxOf(v) : 0; });
R('MINA', 1, 255, (args) => { const v = nums(args, true); return v.length ? minOf(v) : 0; });
R('MEDIAN', 1, 255, (args) => median(nums(args)));
R('MODE MODE.SNGL', 1, 255, (args) => modes(nums(args))[0]);
R('MODE.MULT', 1, 255, (args) => { const m = modes(nums(args)); return new FArr(m.length, 1, m); });
R('STDEV STDEV.S', 1, 255, (args) => Math.sqrt(variance(nums(args), true)));
R('STDEVP STDEV.P', 1, 255, (args) => Math.sqrt(variance(nums(args), false)));
R('STDEVA', 1, 255, (args) => Math.sqrt(variance(nums(args, true), true)));
R('STDEVPA', 1, 255, (args) => Math.sqrt(variance(nums(args, true), false)));
R('VAR VAR.S', 1, 255, (args) => variance(nums(args), true));
R('VARP VAR.P', 1, 255, (args) => variance(nums(args), false));
R('VARA', 1, 255, (args) => variance(nums(args, true), true));
R('VARPA', 1, 255, (args) => variance(nums(args, true), false));
R('LARGE', 2, 2, ([a, k]) => kth(nums([arr(a)]), num(k), true));
R('SMALL', 2, 2, ([a, k]) => kth(nums([arr(a)]), num(k), false));
R('PERCENTILE PERCENTILE.INC', 2, 2, ([a, k]) => percentileInc(nums([arr(a)]), num(k)));
R('PERCENTILE.EXC', 2, 2, ([a, k]) => percentileExc(nums([arr(a)]), num(k)));
const quart = (f) => ([a, q]) => { q = int(q); if (q < 0 || q > 4) throw E.NUM; return f(nums([arr(a)]), q / 4); };
R('QUARTILE QUARTILE.INC', 2, 2, quart(percentileInc));
R('QUARTILE.EXC', 2, 2, quart(percentileExc));
function rank([x, ref, order], avg) {
  x = num(first(x));
  const v = nums([arr(ref)]);
  const asc = order !== undefined && num(first(order)) !== 0;
  let better = 0, same = 0;
  for (const y of v) { if (approxEq(y, x)) same++; else if (asc ? y < x : y > x) better++; }
  if (!same) throw E.NA;
  return avg ? better + (same + 1) / 2 : better + 1;
}
R('RANK RANK.EQ', 2, 3, (a) => rank(a, false));
R('RANK.AVG', 2, 3, (a) => rank(a, true));
function percentRank([a, x, sig], exc) {
  const s = sorted(nums([arr(a)])), n = s.length;
  x = num(first(x));
  const digits = sig === undefined ? 3 : int(first(sig));
  if (!n || digits < 1) throw E.NUM;
  if (x < s[0] || x > s[n - 1]) throw E.NA;
  let lo = 0;
  while (lo + 1 < n && s[lo + 1] <= x) lo++;
  const frac = s[lo] === x || lo + 1 >= n ? 0 : (x - s[lo]) / (s[lo + 1] - s[lo]);
  let i = lo;
  while (i > 0 && s[i - 1] === x) i--; // the first of equal values
  const pos = (s[lo] === x ? i : lo) + frac;
  const r = exc ? (pos + 1) / (n + 1) : n === 1 ? 1 : pos / (n - 1);
  return roundTo(r, digits, Math.floor);
}
R('PERCENTRANK PERCENTRANK.INC', 2, 3, (a) => percentRank(a, false));
R('PERCENTRANK.EXC', 2, 3, (a) => percentRank(a, true));
R('AVEDEV', 1, 255, (args) => { const v = nums(args), m = mean(v); return sum(v.map((x) => Math.abs(x - m))) / v.length; });
R('DEVSQ', 1, 255, (args) => { const v = nums(args), m = mean(v); return sum(v.map((x) => (x - m) ** 2)); });
R('GEOMEAN', 1, 255, (args) => { const v = nums(args); if (!v.length || v.some((x) => x <= 0)) throw E.NUM; return Math.exp(sum(v.map(Math.log)) / v.length); });
R('HARMEAN', 1, 255, (args) => { const v = nums(args); if (!v.length || v.some((x) => x <= 0)) throw E.NUM; return v.length / sum(v.map((x) => 1 / x)); });
R('SKEW', 1, 255, (args) => { const v = nums(args), n = v.length; if (n < 3) throw E.DIV0; const m = mean(v), s = Math.sqrt(variance(v, true)); if (s === 0) throw E.DIV0; return (n / ((n - 1) * (n - 2))) * sum(v.map((x) => ((x - m) / s) ** 3)); });
R('SKEW.P', 1, 255, (args) => { const v = nums(args), n = v.length; if (n < 3) throw E.DIV0; const m = mean(v), s = Math.sqrt(variance(v, false)); if (s === 0) throw E.DIV0; return sum(v.map((x) => ((x - m) / s) ** 3)) / n; });
R('KURT', 1, 255, (args) => {
  const v = nums(args), n = v.length;
  if (n < 4) throw E.DIV0;
  const m = mean(v), s = Math.sqrt(variance(v, true));
  if (s === 0) throw E.DIV0;
  return ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * sum(v.map((x) => ((x - m) / s) ** 4)) - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3));
});
S('STANDARDIZE', 3, 3, ([x, m, s]) => { s = num(s); if (s <= 0) throw E.NUM; return (num(x) - num(m)) / s; });
R('TRIMMEAN', 2, 2, ([a, p]) => {
  const v = sorted(nums([arr(a)]));
  p = num(first(p));
  if (p < 0 || p >= 1 || !v.length) throw E.NUM;
  const cut = Math.floor((v.length * p) / 2);
  return mean(Array.from(v.slice(cut, v.length - cut)));
});
function regress(ys, xs) {
  const [y, x] = pairsOf(ys, xs);
  const n = x.length;
  if (n < 1) throw E.DIV0;
  const mx = sum(x) / n, my = sum(y) / n;
  const sxx = sum(x.map((v) => (v - mx) ** 2)), syy = sum(y.map((v) => (v - my) ** 2)), sxy = sum(x.map((v, i) => (v - mx) * (y[i] - my)));
  return { n, mx, my, sxx, syy, sxy, x, y };
}
R('CORREL PEARSON', 2, 2, ([a, b]) => { const g = regress(a, b); if (g.sxx === 0 || g.syy === 0) throw E.DIV0; return g.sxy / Math.sqrt(g.sxx * g.syy); });
R('RSQ', 2, 2, ([a, b]) => { const g = regress(a, b); if (g.sxx === 0 || g.syy === 0) throw E.DIV0; return (g.sxy * g.sxy) / (g.sxx * g.syy); });
R('COVAR COVARIANCE.P', 2, 2, ([a, b]) => { const g = regress(a, b); return g.sxy / g.n; });
R('COVARIANCE.S', 2, 2, ([a, b]) => { const g = regress(a, b); if (g.n < 2) throw E.DIV0; return g.sxy / (g.n - 1); });
R('SLOPE', 2, 2, ([y, x]) => { const g = regress(y, x); if (g.sxx === 0) throw E.DIV0; return g.sxy / g.sxx; });
R('INTERCEPT', 2, 2, ([y, x]) => { const g = regress(y, x); if (g.sxx === 0) throw E.DIV0; return g.my - (g.sxy / g.sxx) * g.mx; });
R('FORECAST FORECAST.LINEAR', 3, 3, ([x, ys, xs]) => { const g = regress(ys, xs); if (g.sxx === 0) throw E.DIV0; const b = g.sxy / g.sxx; return g.my - b * g.mx + b * num(first(x)); });
R('STEYX', 2, 2, ([y, x]) => { const g = regress(y, x); if (g.n < 3 || g.sxx === 0) throw E.DIV0; return Math.sqrt((g.syy - (g.sxy * g.sxy) / g.sxx) / (g.n - 2)); });
R('LINEST', 1, 4, ([ys, xs]) => {
  const y = arr(ys);
  const g = regress(ys, xs === undefined || xs === null ? new FArr(y.rows, y.cols, y.data.map((_, i) => i + 1)) : xs);
  if (g.sxx === 0) throw E.DIV0;
  const b = g.sxy / g.sxx;
  return new FArr(1, 2, [b, g.my - b * g.mx]);
});
R('TREND', 1, 4, ([ys, xs, nx]) => {
  const y = arr(ys);
  const known = xs === undefined || xs === null ? new FArr(y.rows, y.cols, y.data.map((_, i) => i + 1)) : xs;
  const g = regress(ys, known);
  if (g.sxx === 0) throw E.DIV0;
  const b = g.sxy / g.sxx, a = g.my - b * g.mx;
  return arr(nx === undefined || nx === null ? known : nx).map((v) => (typeof v === 'number' ? a + b * v : E.VALUE));
});
R('FREQUENCY', 2, 2, ([data, bins]) => {
  const v = nums([arr(data)]), b = sorted(nums([arr(bins)]));
  const out = new Array(b.length + 1).fill(0);
  for (const x of v) { let i = 0; while (i < b.length && x > b[i]) i++; out[i]++; }
  return new FArr(out.length, 1, out);
});
S('FISHER', 1, 1, ([x]) => { x = num(x); if (x <= -1 || x >= 1) throw E.NUM; return 0.5 * Math.log((1 + x) / (1 - x)); });
S('FISHERINV', 1, 1, ([y]) => { const e = Math.exp(2 * num(y)); return (e - 1) / (e + 1); });

// ---- SUBTOTAL and AGGREGATE: totals that skip rows hidden by a filter ----------------------------------------
const AGG = {
  1: mean, 2: (v) => v.length, 4: (v) => (v.length ? maxOf(v) : 0), 5: (v) => (v.length ? minOf(v) : 0),
  6: (v) => (v.length ? v.reduce((a, b) => a * b, 1) : 0), 7: (v) => Math.sqrt(variance(v, true)), 8: (v) => Math.sqrt(variance(v, false)),
  9: sum, 10: (v) => variance(v, true), 11: (v) => variance(v, false), 12: median, 13: (v) => modes(v)[0],
};
/** Values of the ranges, leaving out hidden rows, cells that are themselves subtotals, and (when asked) errors. */
function visibleValues(refs, { skipHidden, skipErrors, skipNested }) {
  const out = [];
  for (const g of refs) {
    if (g instanceof FErr) throw g;
    if (!(g instanceof RefVal)) { for (const v of arr(g).data) if (v !== null && !(skipErrors && v instanceof FErr)) out.push(v); continue; }
    const wb = g.sheet.wb, b = wb.bounds(g.sheet);
    const r2 = Math.min(g.r2, b.rows - 1), c2 = Math.min(g.c2, b.cols - 1);
    for (let r = g.r1; r <= r2; r++) {
      const hidden = wb.rowHiddenKind(g.sheet, r); // 0 shown, 1 hidden by hand, 2 hidden by a filter
      if (hidden === 2 || (hidden === 1 && skipHidden)) continue;
      for (let c = g.c1; c <= c2; c++) {
        if (skipNested) { const f = wb.formulaAt(g.sheet, r, c); if (f && /^\s*(SUBTOTAL|AGGREGATE)\s*\(/i.test(f)) continue; }
        const v = wb.valueAt(g.sheet, r, c);
        if (v === null || (skipErrors && v instanceof FErr)) continue;
        out.push(v);
      }
    }
  }
  return out;
}
const onlyNums = (vals) => vals.map((v) => { if (v instanceof FErr) throw v; return v; }).filter((v) => typeof v === 'number');
R('SUBTOTAL', 2, 255, ([code, ...refs]) => {
  let k = int(first(code));
  const skipHidden = k > 100;
  if (skipHidden) k -= 100;
  if (k < 1 || k > 11) throw E.VALUE;
  const vals = visibleValues(refs, { skipHidden, skipErrors: false, skipNested: true });
  if (k === 3) return vals.length;
  return AGG[k](onlyNums(vals));
});
R('AGGREGATE', 3, 255, ([code, opt, ...rest]) => {
  const k = int(first(code)), o = opt === null ? 0 : int(first(opt));
  if (k < 1 || k > 19 || o < 0 || o > 7) throw E.VALUE;
  const needsK = k >= 14;
  const refs = needsK ? rest.slice(0, 1) : rest;
  const vals = visibleValues(refs, { skipHidden: o === 1 || o === 3 || o === 5 || o === 7, skipErrors: o === 2 || o === 3 || o === 6 || o === 7, skipNested: o <= 3 });
  if (k === 3) return vals.length;
  const v = onlyNums(vals);
  if (!needsK) return AGG[k](v);
  if (rest.length < 2) throw E.VALUE;
  const p = num(first(rest[1]));
  switch (k) {
    case 14: return kth(v, p, true);
    case 15: return kth(v, p, false);
    case 16: return percentileInc(v, p);
    case 17: return percentileInc(v, p / 4);
    case 18: return percentileExc(v, p);
    default: return percentileExc(v, p / 4);
  }
});

export { sorted, mean, maxOf, minOf, pairsOf, compare };
