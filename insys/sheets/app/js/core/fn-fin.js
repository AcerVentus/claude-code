// Functions: money over time, number bases and units, and the database (D...) functions.
import { S, R, num, int, str, bool, first, arr, nums, fin, criteria } from './eval.js';
import { E, FErr, FArr } from './values.js';
import { sum, variance } from './fn-math.js';

// ---- loans and investments ------------------------------------------------------------------------------
const opt = (x, d = 0) => (x === undefined ? d : num(x));
const typeOf = (t) => (t === undefined ? 0 : num(t) !== 0 ? 1 : 0);
function pmt(r, n, pv, fv, t) {
  if (n === 0) throw E.NUM;
  if (r === 0) return -(pv + fv) / n;
  const g = (1 + r) ** n;
  return (-r * (pv * g + fv)) / ((1 + r * t) * (g - 1));
}
function fv(r, n, p, pv, t) {
  if (r === 0) return -(pv + p * n);
  const g = (1 + r) ** n;
  return -(pv * g + (p * (1 + r * t) * (g - 1)) / r);
}
function pv(r, n, p, f, t) {
  if (r === 0) return -(f + p * n);
  const g = (1 + r) ** n;
  return -(f + (p * (1 + r * t) * (g - 1)) / r) / g;
}
function ipmt(r, per, n, p0, f, t) {
  if (per < 1 || per > n) throw E.NUM;
  const pay = pmt(r, n, p0, f, t);
  const interest = per === 1 ? (t === 1 ? 0 : -p0) : t === 1 ? fv(r, per - 2, pay, p0, 1) - pay : fv(r, per - 1, pay, p0, 0);
  return interest * r;
}
S('PMT', 3, 5, ([r, n, p, f, t]) => fin(pmt(num(r), num(n), num(p), opt(f), typeOf(t))));
S('FV', 3, 5, ([r, n, p, v, t]) => fin(fv(num(r), num(n), num(p), opt(v), typeOf(t))));
S('PV', 3, 5, ([r, n, p, f, t]) => fin(pv(num(r), num(n), num(p), opt(f), typeOf(t))));
S('NPER', 3, 5, ([r, p, v, f, t]) => {
  r = num(r); p = num(p); v = num(v); f = opt(f); t = typeOf(t);
  if (r === 0) { if (p === 0) throw E.NUM; return -(v + f) / p; }
  const a = p * (1 + r * t) - f * r, b = p * (1 + r * t) + v * r;
  if (b === 0 || a / b <= 0) throw E.NUM;
  return Math.log(a / b) / Math.log(1 + r);
});
S('IPMT', 4, 6, ([r, per, n, p, f, t]) => fin(ipmt(num(r), num(per), num(n), num(p), opt(f), typeOf(t))));
S('PPMT', 4, 6, ([r, per, n, p, f, t]) => { r = num(r); n = num(n); p = num(p); f = opt(f); t = typeOf(t); return fin(pmt(r, n, p, f, t) - ipmt(r, num(per), n, p, f, t)); });
S('ISPMT', 4, 4, ([r, per, n, p]) => { n = num(n); if (n === 0) throw E.DIV0; return -num(p) * num(r) * (1 - num(per) / n); });
const cum = (interest) => ([r, n, p, s, e, t]) => {
  r = num(r); n = num(n); p = num(p); s = Math.ceil(num(s)); e = Math.floor(num(e)); t = num(t);
  if (r <= 0 || n <= 0 || p <= 0 || s < 1 || e < s || e > n || (t !== 0 && t !== 1)) throw E.NUM;
  let total = 0;
  const pay = pmt(r, n, p, 0, t);
  for (let k = s; k <= e; k++) { const i = ipmt(r, k, n, p, 0, t); total += interest ? i : pay - i; }
  return total;
};
S('CUMIPMT', 6, 6, cum(true));
S('CUMPRINC', 6, 6, cum(false));
function solve(f, guess) { // a root of f near guess: Newton's method, then a wider search
  let x = guess;
  for (let i = 0; i < 60; i++) {
    const y = f(x);
    if (!Number.isFinite(y)) break;
    if (Math.abs(y) < 1e-11) return x;
    const h = Math.max(1e-7, Math.abs(x) * 1e-7), d = (f(x + h) - f(x - h)) / (2 * h);
    if (!Number.isFinite(d) || d === 0) break;
    const nx = x - y / d;
    if (!Number.isFinite(nx)) break;
    if (Math.abs(nx - x) < 1e-13 * Math.max(1, Math.abs(x))) return Math.abs(f(nx)) < 1e-6 ? nx : NaN;
    x = nx <= -1 ? (x - 1) / 2 : nx;
  }
  // look for a change of sign and close in on it
  let lo = -0.999999, prev = f(lo);
  for (let k = 1; k <= 4000; k++) {
    const hi = -0.999999 + (k / 4000) ** 2 * 1000, cur = f(hi);
    if (Number.isFinite(prev) && Number.isFinite(cur) && prev * cur <= 0) {
      let a = lo, b = hi, fa = prev;
      for (let i = 0; i < 200; i++) { const m = (a + b) / 2, fm = f(m); if (fa * fm <= 0) b = m; else { a = m; fa = fm; } }
      return (a + b) / 2;
    }
    lo = hi; prev = cur;
  }
  return NaN;
}
S('RATE', 3, 6, ([n, p, v, f, t, guess]) => {
  n = num(n); p = num(p); v = num(v); f = opt(f); t = typeOf(t);
  if (n <= 0) throw E.NUM;
  const g = (r) => (Math.abs(r) < 1e-10 ? v + p * n + f : v * (1 + r) ** n + (p * (1 + r * t) * ((1 + r) ** n - 1)) / r + f);
  return fin(solve(g, opt(guess, 0.1)));
});
R('NPV', 2, 255, ([r, ...vals]) => { r = num(first(r)); if (r === -1) throw E.DIV0; return sum(nums(vals).map((v, i) => v / (1 + r) ** (i + 1))); });
R('IRR', 1, 2, ([vals, guess]) => {
  const v = nums([arr(vals)]);
  if (!v.some((x) => x > 0) || !v.some((x) => x < 0)) throw E.NUM;
  return fin(solve((r) => v.reduce((s, x, i) => s + x / (1 + r) ** i, 0), guess === undefined ? 0.1 : num(first(guess))));
});
function datedFlows(vals, dates) {
  const v = arr(vals).data, d = arr(dates).data;
  if (v.length !== d.length || !v.length) throw E.NUM;
  const flows = v.map((x, i) => { if (x instanceof FErr) throw x; if (d[i] instanceof FErr) throw d[i]; if (typeof x !== 'number' || typeof d[i] !== 'number') throw E.VALUE; return { x, t: (Math.floor(d[i]) - Math.floor(d[0])) / 365 }; });
  if (flows.some((f) => f.t < 0)) throw E.NUM;
  return flows;
}
R('XNPV', 3, 3, ([r, vals, dates]) => { r = num(first(r)); if (r <= -1) throw E.NUM; return sum(datedFlows(vals, dates).map((f) => f.x / (1 + r) ** f.t)); });
R('XIRR', 2, 3, ([vals, dates, guess]) => {
  const flows = datedFlows(vals, dates);
  if (!flows.some((f) => f.x > 0) || !flows.some((f) => f.x < 0)) throw E.NUM;
  return fin(solve((r) => flows.reduce((s, f) => s + f.x / (1 + r) ** f.t, 0), guess === undefined ? 0.1 : num(first(guess))));
});
R('MIRR', 3, 3, ([vals, fr, rr]) => {
  const v = nums([arr(vals)]), f = num(first(fr)), r = num(first(rr)), n = v.length;
  let neg = 0, posv = 0;
  v.forEach((x, i) => { if (x < 0) neg += x / (1 + f) ** i; else posv += x * (1 + r) ** (n - 1 - i); });
  if (neg === 0 || posv === 0) throw E.DIV0;
  return (-posv / neg) ** (1 / (n - 1)) - 1;
});
S('SLN', 3, 3, ([c, s, l]) => { l = num(l); if (l === 0) throw E.DIV0; return (num(c) - num(s)) / l; });
S('SYD', 4, 4, ([c, s, l, p]) => { l = num(l); p = num(p); if (l <= 0 || p <= 0 || p > l) throw E.NUM; return ((num(c) - num(s)) * (l - p + 1) * 2) / (l * (l + 1)); });
S('DB', 4, 5, ([c, s, l, p, m]) => {
  c = num(c); s = num(s); l = num(l); p = int(p); m = m === undefined ? 12 : int(m);
  if (c < 0 || s < 0 || l <= 0 || p < 1 || m < 1 || m > 12 || p > l + (m < 12 ? 1 : 0)) throw E.NUM;
  if (c === 0) return 0;
  const rate = Math.round((1 - (s / c) ** (1 / l)) * 1000) / 1000;
  let total = (c * rate * m) / 12;
  if (p === 1) return total;
  let dep = 0;
  for (let k = 2; k <= p; k++) { dep = k === l + 1 ? ((c - total) * rate * (12 - m)) / 12 : (c - total) * rate; total += dep; }
  return dep;
});
S('DDB', 4, 5, ([c, s, l, p, f]) => {
  c = num(c); s = num(s); l = num(l); p = num(p); f = f === undefined ? 2 : num(f);
  if (c < 0 || s < 0 || l <= 0 || p < 1 || p > l || f <= 0) throw E.NUM;
  let total = 0, dep = 0;
  for (let k = 1; k <= p; k++) { dep = Math.max(0, Math.min((c - total) * Math.min(1, f / l), c - s - total)); total += dep; }
  return dep;
});
S('EFFECT', 2, 2, ([r, n]) => { r = num(r); n = int(n); if (r <= 0 || n < 1) throw E.NUM; return (1 + r / n) ** n - 1; });
S('NOMINAL', 2, 2, ([r, n]) => { r = num(r); n = int(n); if (r <= 0 || n < 1) throw E.NUM; return ((1 + r) ** (1 / n) - 1) * n; });
S('PDURATION', 3, 3, ([r, p, f]) => { r = num(r); p = num(p); f = num(f); if (r <= 0 || p <= 0 || f <= 0) throw E.NUM; return (Math.log(f) - Math.log(p)) / Math.log(1 + r); });
S('RRI', 3, 3, ([n, p, f]) => { n = num(n); p = num(p); f = num(f); if (n <= 0 || p === 0) throw E.NUM; return fin((f / p) ** (1 / n) - 1); });
R('FVSCHEDULE', 2, 2, ([p, rates]) => nums([arr(rates)]).reduce((a, r) => a * (1 + r), num(first(p))));
S('DOLLARDE', 2, 2, ([d, f]) => { d = num(d); f = int(f); if (f < 0) throw E.NUM; if (f === 0) throw E.DIV0; const whole = Math.trunc(d); const digits = Math.ceil(Math.log10(f)); return whole + ((d - whole) * 10 ** digits) / f; });
S('DOLLARFR', 2, 2, ([d, f]) => { d = num(d); f = int(f); if (f < 0) throw E.NUM; if (f === 0) throw E.DIV0; const whole = Math.trunc(d); const digits = Math.ceil(Math.log10(f)); return whole + ((d - whole) * f) / 10 ** digits; });

// ---- number bases and bits ------------------------------------------------------------------------------------
const BASES = { BIN: [2, 10, 512], OCT: [8, 10, 536870912], HEX: [16, 10, 549755813888] };
function fromBase(text, base) {
  const [b, digits, half] = BASES[base];
  const s = (typeof text === 'number' ? String(text) : str(text)).trim();
  if (s === '') return 0;
  if (s.length > digits || !new RegExp(`^[${'0123456789abcdef'.slice(0, b)}]+$`, 'i').test(s)) throw E.NUM;
  const v = parseInt(s, b);
  return v >= half ? v - half * 2 : v;
}
function toBase(n, base, places) {
  const [b, digits, half] = BASES[base];
  n = Math.trunc(n);
  if (n < -half || n >= half) throw E.NUM;
  if (n < 0) return (n + half * 2).toString(b).toUpperCase();
  const s = n.toString(b).toUpperCase();
  if (places === undefined) return s;
  const p = int(places);
  if (p < s.length || p > digits) throw E.NUM;
  return s.padStart(p, '0');
}
for (const from of ['BIN', 'OCT', 'HEX']) {
  S(`${from}2DEC`, 1, 1, ([t]) => fromBase(t, from));
  S(`DEC2${from}`, 1, 2, ([n, p]) => toBase(num(n), from, p));
  for (const to of ['BIN', 'OCT', 'HEX']) if (to !== from) S(`${from}2${to}`, 1, 2, ([t, p]) => toBase(fromBase(t, from), to, p));
}
const bits = (x) => { x = num(x); if (x < 0 || x !== Math.floor(x) || x >= 2 ** 48) throw E.NUM; return BigInt(x); };
S('BITAND', 2, 2, ([a, b]) => Number(bits(a) & bits(b)));
S('BITOR', 2, 2, ([a, b]) => Number(bits(a) | bits(b)));
S('BITXOR', 2, 2, ([a, b]) => Number(bits(a) ^ bits(b)));
const shift = (dir) => ([a, n]) => { n = int(n) * dir; if (Math.abs(n) > 53) throw E.NUM; const v = n >= 0 ? bits(a) << BigInt(n) : bits(a) >> BigInt(-n); if (v >= 2n ** 48n) throw E.NUM; return Number(v); };
S('BITLSHIFT', 2, 2, shift(1));
S('BITRSHIFT', 2, 2, shift(-1));
S('DELTA', 1, 2, ([a, b]) => (num(a) === opt(b) ? 1 : 0));
S('GESTEP', 1, 2, ([a, b]) => (num(a) >= opt(b) ? 1 : 0));

// ---- units ------------------------------------------------------------------------------------------------------
// each unit: [group, how many base units one of it is, takes metric prefixes]
const U = {
  g: ['mass', 1, 1], lbm: ['mass', 453.59237], ozm: ['mass', 28.349523125], stone: ['mass', 6350.29318], ton: ['mass', 907184.74], u: ['mass', 1.66053906660e-24, 1], grain: ['mass', 0.06479891], sg: ['mass', 14593.9029372064],
  m: ['length', 1, 1], mi: ['length', 1609.344], Nmi: ['length', 1852], in: ['length', 0.0254], ft: ['length', 0.3048], yd: ['length', 0.9144], ang: ['length', 1e-10, 1], ly: ['length', 9.4607304725808e15, 1], pica: ['length', 0.0254 / 6],
  yr: ['time', 31557600], day: ['time', 86400], d: ['time', 86400], hr: ['time', 3600], mn: ['time', 60], min: ['time', 60], sec: ['time', 1, 1], s: ['time', 1, 1],
  Pa: ['pressure', 1, 1], p: ['pressure', 1, 1], atm: ['pressure', 101325, 1], at: ['pressure', 101325, 1], mmHg: ['pressure', 133.322, 1], psi: ['pressure', 6894.75729316836], Torr: ['pressure', 101325 / 760],
  N: ['force', 1, 1], dyn: ['force', 1e-5, 1], dy: ['force', 1e-5, 1], lbf: ['force', 4.4482216152605],
  J: ['energy', 1, 1], e: ['energy', 1e-7, 1], c: ['energy', 4.184, 1], cal: ['energy', 4.1868, 1], eV: ['energy', 1.602176634e-19, 1], ev: ['energy', 1.602176634e-19, 1], HPh: ['energy', 2684519.537696172], hh: ['energy', 2684519.537696172], Wh: ['energy', 3600, 1], wh: ['energy', 3600, 1], flb: ['energy', 1.3558179483314], BTU: ['energy', 1055.05585262], btu: ['energy', 1055.05585262],
  W: ['power', 1, 1], w: ['power', 1, 1], HP: ['power', 745.69987158227], h: ['power', 745.69987158227], PS: ['power', 735.49875],
  T: ['magnetism', 1, 1], ga: ['magnetism', 1e-4, 1],
  l: ['volume', 1, 1], L: ['volume', 1, 1], lt: ['volume', 1, 1], tsp: ['volume', 0.00492892159375], tspm: ['volume', 0.005], tbs: ['volume', 0.01478676478125], oz: ['volume', 0.0295735295625], cup: ['volume', 0.2365882365], pt: ['volume', 0.473176473], us_pt: ['volume', 0.473176473], uk_pt: ['volume', 0.56826125], qt: ['volume', 0.946352946], uk_qt: ['volume', 1.1365225], gal: ['volume', 3.785411784], uk_gal: ['volume', 4.54609], 'm3': ['volume', 1000], 'm^3': ['volume', 1000], 'ft3': ['volume', 28.316846592], 'ft^3': ['volume', 28.316846592], 'in3': ['volume', 0.016387064], 'in^3': ['volume', 0.016387064], bushel: ['volume', 35.23907016688], barrel: ['volume', 158.987294928],
  'm2': ['area', 1], 'm^2': ['area', 1], ha: ['area', 10000], uk_acre: ['area', 4046.8564224], us_acre: ['area', 4046.87260987425], 'ft2': ['area', 0.09290304], 'ft^2': ['area', 0.09290304], 'in2': ['area', 0.00064516], 'in^2': ['area', 0.00064516], 'mi2': ['area', 2589988.110336], 'mi^2': ['area', 2589988.110336], 'yd2': ['area', 0.83612736], 'yd^2': ['area', 0.83612736], ar: ['area', 100, 1],
  bit: ['information', 1, 1], byte: ['information', 8, 1],
  'm/s': ['speed', 1, 1], 'm/sec': ['speed', 1, 1], 'm/h': ['speed', 1 / 3600, 1], 'm/hr': ['speed', 1 / 3600, 1], mph: ['speed', 0.44704], kn: ['speed', 1852 / 3600], admkn: ['speed', 0.514773333333333],
};
const PREFIX = { Y: 1e24, Z: 1e21, E: 1e18, P: 1e15, T: 1e12, G: 1e9, M: 1e6, k: 1e3, h: 1e2, da: 1e1, e: 1e1, d: 1e-1, c: 1e-2, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18, z: 1e-21, y: 1e-24 };
const BIN_PREFIX = { Yi: 2 ** 80, Zi: 2 ** 70, Ei: 2 ** 60, Pi: 2 ** 50, Ti: 2 ** 40, Gi: 2 ** 30, Mi: 2 ** 20, ki: 2 ** 10 };
const TEMP = { C: 1, cel: 1, F: 1, fah: 1, K: 1, kel: 1, Rank: 1, Reau: 1 };
function unit(name) {
  if (Object.hasOwn(U, name)) return { group: U[name][0], k: U[name][1] };
  for (const [p, f] of Object.entries(BIN_PREFIX)) if (name.startsWith(p)) { const u = U[name.slice(p.length)]; if (u && u[0] === 'information') return { group: u[0], k: u[1] * f }; }
  for (const len of [2, 1]) {
    const p = name.slice(0, len), rest = name.slice(len);
    if (Object.hasOwn(PREFIX, p) && Object.hasOwn(U, rest) && U[rest][2]) return { group: U[rest][0], k: U[rest][1] * PREFIX[p] };
  }
  return null;
}
S('CONVERT', 3, 3, ([n, from, to]) => {
  n = num(n); from = str(from); to = str(to);
  if (TEMP[from] || TEMP[to]) {
    if (!TEMP[from] || !TEMP[to]) throw E.NA;
    const toK = { C: (x) => x + 273.15, cel: (x) => x + 273.15, F: (x) => ((x - 32) * 5) / 9 + 273.15, fah: (x) => ((x - 32) * 5) / 9 + 273.15, K: (x) => x, kel: (x) => x, Rank: (x) => (x * 5) / 9, Reau: (x) => x * 1.25 + 273.15 };
    const fromK = { C: (x) => x - 273.15, cel: (x) => x - 273.15, F: (x) => ((x - 273.15) * 9) / 5 + 32, fah: (x) => ((x - 273.15) * 9) / 5 + 32, K: (x) => x, kel: (x) => x, Rank: (x) => (x * 9) / 5, Reau: (x) => (x - 273.15) / 1.25 };
    const r = fromK[to](toK[from](n));
    return Number(r.toPrecision(14));
  }
  const a = unit(from), b = unit(to);
  if (!a || !b || a.group !== b.group) throw E.NA;
  return (n * a.k) / b.k;
});

// ---- database functions ------------------------------------------------------------------------------------------------
const ANY = { any: true }; // stands for a whole record when no field was named
function dbRows(db, field, crit) {
  const d = arr(db), c = arr(crit);
  if (d.rows < 1 || c.rows < 2) throw E.VALUE;
  const heads = d.row(0).map((h) => (h === null ? '' : str(h).toLowerCase()));
  let col = -1;
  if (field !== null && field !== undefined) {
    const f = first(field);
    if (typeof f === 'number') col = Math.trunc(f) - 1;
    else col = heads.indexOf(str(f).toLowerCase());
    if (col < 0 || col >= d.cols) throw E.VALUE;
  }
  const critCols = c.row(0).map((h) => (h === null ? -1 : heads.indexOf(str(h).toLowerCase())));
  const groups = [];
  for (let r = 1; r < c.rows; r++) {
    const tests = [];
    for (let k = 0; k < c.cols; k++) { const v = c.get(r, k); if (v === null) continue; if (critCols[k] < 0) throw E.VALUE; tests.push([critCols[k], criteria(typeof v === 'string' && !/^(<=|>=|<>|=|<|>)/.test(v) && !/[*?]/.test(v) && Number.isNaN(Number(v)) ? `${v}*` : v)]); }
    groups.push(tests);
  }
  const out = [];
  for (let r = 1; r < d.rows; r++) {
    if (groups.some((tests) => tests.every(([k, t]) => t(d.get(r, k))))) out.push(col < 0 ? ANY : d.get(r, col));
  }
  return out;
}
const dnums = (rows) => rows.map((v) => { if (v instanceof FErr) throw v; if (v === ANY) throw E.VALUE; return v; }).filter((v) => typeof v === 'number');
const D = (name, f, needField = true) => R(name, needField ? 3 : 2, 3, ([db, field, crit]) => f(dbRows(db, field, crit)));
D('DSUM', (r) => sum(dnums(r)));
D('DAVERAGE', (r) => { const v = dnums(r); if (!v.length) throw E.DIV0; return sum(v) / v.length; });
D('DCOUNT', (r) => r.filter((v) => v === ANY || typeof v === 'number').length);
D('DCOUNTA', (r) => r.filter((v) => v !== null).length);
D('DMAX', (r) => { const v = dnums(r); return v.length ? Math.max(...v) : 0; });
D('DMIN', (r) => { const v = dnums(r); return v.length ? Math.min(...v) : 0; });
D('DPRODUCT', (r) => { const v = dnums(r); return v.length ? v.reduce((a, b) => a * b, 1) : 0; });
D('DGET', (r) => { if (!r.length) throw E.VALUE; if (r.length > 1) throw E.NUM; return r[0]; });
D('DSTDEV', (r) => Math.sqrt(variance(dnums(r), true)));
D('DSTDEVP', (r) => Math.sqrt(variance(dnums(r), false)));
D('DVAR', (r) => variance(dnums(r), true));
D('DVARP', (r) => variance(dnums(r), false));
export { FArr, bool };
