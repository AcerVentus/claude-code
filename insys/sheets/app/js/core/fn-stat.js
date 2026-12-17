// Functions: probability distributions and statistical tests.
import { S, R, num, int, bool, first, arr, nums } from './eval.js';
import { E, FErr } from './values.js';
import { combin, variance, sum, pairsOf } from './fn-math.js';

// ---- numerical building blocks ---------------------------------------------------------------------
const LG = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
export function gammaln(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - gammaln(1 - x);
  x -= 1;
  let a = LG[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LG[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
export function gamma(x) {
  if (x === Math.floor(x)) {
    if (x <= 0) throw E.NUM;
    if (x <= 171) { let r = 1; for (let i = 2; i < x; i++) r *= i; return r; }
  }
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  return Math.exp(gammaln(x));
}
/** Regularised lower incomplete gamma P(a, x). */
export function gammaP(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let ap = a, del = 1 / a, s = del;
    for (let n = 0; n < 1000; n++) { ap += 1; del *= x / ap; s += del; if (Math.abs(del) < Math.abs(s) * 1e-16) break; }
    return Math.min(1, s * Math.exp(-x + a * Math.log(x) - gammaln(a)));
  }
  return 1 - gammaQcf(a, x);
}
function gammaQcf(a, x) {
  const tiny = 1e-300;
  let b = x + 1 - a, c = 1 / tiny, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-16) break;
  }
  return Math.exp(-x + a * Math.log(x) - gammaln(a)) * h;
}
export const gammaQ = (a, x) => (x <= 0 ? 1 : x < a + 1 ? 1 - gammaP(a, x) : gammaQcf(a, x));
/** Regularised incomplete beta I_x(a, b). */
export function betaI(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(gammaln(a + b) - gammaln(a) - gammaln(b) + a * Math.log(x) + b * Math.log(1 - x));
  const cf = (x2, a2, b2) => {
    const tiny = 1e-300, qab = a2 + b2, qap = a2 + 1, qam = a2 - 1;
    let c = 1, d = 1 - (qab * x2) / qap;
    if (Math.abs(d) < tiny) d = tiny;
    d = 1 / d;
    let h = d;
    for (let m = 1; m < 2000; m++) {
      const m2 = 2 * m;
      let aa = (m * (b2 - m) * x2) / ((qam + m2) * (a2 + m2));
      d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d; h *= d * c;
      aa = (-(a2 + m) * (qab + m) * x2) / ((a2 + m2) * (qap + m2));
      d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-16) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (front * cf(x, a, b)) / a : 1 - (front * cf(1 - x, b, a)) / b;
}
export const erf = (x) => (x < 0 ? -gammaP(0.5, x * x) : gammaP(0.5, x * x));
export const erfc = (x) => (x < 0 ? 1 + gammaP(0.5, x * x) : gammaQ(0.5, x * x));
export const normCdf = (z) => 0.5 * erfc(-z / Math.SQRT2);
export const normPdf = (z) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
export function normInv(p) {
  if (p <= 0 || p >= 1) throw E.NUM;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  let x;
  if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  else if (p > 1 - 0.02425) { const q = Math.sqrt(-2 * Math.log(1 - p)); x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  else { const q = p - 0.5, r = q * q; x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1); }
  for (let i = 0; i < 2; i++) { // polish
    const e = normCdf(x) - p, u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
    x -= u / (1 + (x * u) / 2);
  }
  return x;
}
/** The x where an increasing function reaches p, searched between lo and hi (widened when needed). */
function invert(cdf, p, lo, hi, grow = true) {
  if (grow) { let n = 0; while (cdf(hi) < p && n++ < 200) { lo = hi; hi *= 2; } n = 0; while (cdf(lo) > p && n++ < 200) { hi = lo; lo = lo < 0 ? lo * 2 : lo / 2 - 1; } }
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2;
    if (mid === lo || mid === hi) break;
    if (cdf(mid) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
const prob = (p) => { p = num(p); if (p < 0 || p > 1) throw E.NUM; return p; };
const pos = (x) => { x = num(x); if (x <= 0) throw E.NUM; return x; };
const cumFlag = (c) => bool(c);

// ---- normal -----------------------------------------------------------------------------------------
S('NORM.DIST NORMDIST', 4, 4, ([x, m, s, c]) => { s = pos(s); const z = (num(x) - num(m)) / s; return cumFlag(c) ? normCdf(z) : normPdf(z) / s; });
S('NORM.S.DIST', 1, 2, ([z, c]) => (c === undefined || cumFlag(c) ? normCdf(num(z)) : normPdf(num(z))));
S('NORMSDIST', 1, 1, ([z]) => normCdf(num(z)));
S('NORM.INV NORMINV', 3, 3, ([p, m, s]) => num(m) + pos(s) * normInv(num(p)));
S('NORM.S.INV NORMSINV', 1, 1, ([p]) => normInv(num(p)));
S('GAUSS', 1, 1, ([z]) => normCdf(num(z)) - 0.5);
S('PHI', 1, 1, ([z]) => normPdf(num(z)));
S('LOGNORM.DIST', 4, 4, ([x, m, s, c]) => { x = pos(x); s = pos(s); const z = (Math.log(x) - num(m)) / s; return cumFlag(c) ? normCdf(z) : normPdf(z) / (s * x); });
S('LOGNORMDIST', 3, 3, ([x, m, s]) => normCdf((Math.log(pos(x)) - num(m)) / pos(s)));
S('LOGNORM.INV LOGINV', 3, 3, ([p, m, s]) => Math.exp(num(m) + pos(s) * normInv(num(p))));
S('CONFIDENCE CONFIDENCE.NORM', 3, 3, ([a, s, n]) => { a = num(a); n = int(n); if (a <= 0 || a >= 1 || n < 1) throw E.NUM; return (normInv(1 - a / 2) * pos(s)) / Math.sqrt(n); });
S('ERF ERF.PRECISE', 1, 2, ([a, b]) => (b === undefined ? erf(num(a)) : erf(num(b)) - erf(num(a))));
S('ERFC ERFC.PRECISE', 1, 1, ([x]) => erfc(num(x)));
S('GAMMA', 1, 1, ([x]) => { x = num(x); if (x === 0 || (x < 0 && x === Math.floor(x))) throw E.NUM; return gamma(x); });
S('GAMMALN GAMMALN.PRECISE', 1, 1, ([x]) => gammaln(pos(x)));

// ---- Student's t ---------------------------------------------------------------------------------------
const tCdf = (x, df) => { const p = 0.5 * betaI(df / (df + x * x), df / 2, 0.5); return x >= 0 ? 1 - p : p; };
const tPdf = (x, df) => Math.exp(gammaln((df + 1) / 2) - gammaln(df / 2)) / Math.sqrt(df * Math.PI) * (1 + (x * x) / df) ** (-(df + 1) / 2);
const dfOf = (d) => { d = int(d); if (d < 1) throw E.NUM; return d; };
const tInv = (p, df) => { if (p <= 0 || p >= 1) throw E.NUM; return p === 0.5 ? 0 : invert((x) => tCdf(x, df), p, -10, 10); };
S('T.DIST', 3, 3, ([x, d, c]) => (cumFlag(c) ? tCdf(num(x), dfOf(d)) : tPdf(num(x), dfOf(d))));
S('T.DIST.RT', 2, 2, ([x, d]) => 1 - tCdf(num(x), dfOf(d)));
S('T.DIST.2T', 2, 2, ([x, d]) => { x = num(x); if (x < 0) throw E.NUM; d = dfOf(d); return betaI(d / (d + x * x), d / 2, 0.5); });
S('TDIST', 3, 3, ([x, d, tails]) => { x = num(x); tails = int(tails); if (x < 0 || (tails !== 1 && tails !== 2)) throw E.NUM; d = dfOf(d); const two = betaI(d / (d + x * x), d / 2, 0.5); return tails === 2 ? two : two / 2; });
S('T.INV', 2, 2, ([p, d]) => tInv(num(p), dfOf(d)));
S('T.INV.2T TINV', 2, 2, ([p, d]) => { p = num(p); if (p <= 0 || p > 1) throw E.NUM; return p === 1 ? 0 : Math.abs(tInv(1 - p / 2, dfOf(d))); });
S('CONFIDENCE.T', 3, 3, ([a, s, n]) => { a = num(a); n = int(n); if (a <= 0 || a >= 1 || n < 2) throw E.NUM; return (Math.abs(tInv(1 - a / 2, n - 1)) * pos(s)) / Math.sqrt(n); });

// ---- chi-squared, F, beta, gamma -------------------------------------------------------------------------
const chiCdf = (x, k) => gammaP(k / 2, x / 2);
S('CHISQ.DIST', 3, 3, ([x, k, c]) => { x = num(x); k = dfOf(k); if (x < 0) throw E.NUM; return cumFlag(c) ? chiCdf(x, k) : x === 0 ? (k === 2 ? 0.5 : 0) : Math.exp((k / 2 - 1) * Math.log(x) - x / 2 - (k / 2) * Math.LN2 - gammaln(k / 2)); });
S('CHISQ.DIST.RT CHIDIST', 2, 2, ([x, k]) => { x = num(x); if (x < 0) throw E.NUM; return gammaQ(dfOf(k) / 2, x / 2); });
S('CHISQ.INV', 2, 2, ([p, k]) => { p = prob(p); k = dfOf(k); if (p === 1) throw E.NUM; return p === 0 ? 0 : invert((x) => chiCdf(x, k), p, 0, Math.max(10, k * 2)); });
S('CHISQ.INV.RT CHIINV', 2, 2, ([p, k]) => { p = prob(p); k = dfOf(k); if (p === 0) throw E.NUM; return p === 1 ? 0 : invert((x) => chiCdf(x, k), 1 - p, 0, Math.max(10, k * 2)); });
const fCdf = (x, d1, d2) => betaI((d1 * x) / (d1 * x + d2), d1 / 2, d2 / 2);
S('F.DIST', 4, 4, ([x, d1, d2, c]) => {
  x = num(x); d1 = dfOf(d1); d2 = dfOf(d2);
  if (x < 0) throw E.NUM;
  if (cumFlag(c)) return fCdf(x, d1, d2);
  if (x === 0) return d1 === 2 ? 1 : d1 < 2 ? E.NUM : 0;
  return Math.exp(0.5 * (d1 * Math.log(d1 * x) + d2 * Math.log(d2) - (d1 + d2) * Math.log(d1 * x + d2)) - Math.log(x) - (gammaln(d1 / 2) + gammaln(d2 / 2) - gammaln((d1 + d2) / 2)));
});
S('F.DIST.RT FDIST', 3, 3, ([x, d1, d2]) => { x = num(x); if (x < 0) throw E.NUM; return 1 - fCdf(x, dfOf(d1), dfOf(d2)); });
S('F.INV', 3, 3, ([p, d1, d2]) => { p = prob(p); d1 = dfOf(d1); d2 = dfOf(d2); if (p === 1) throw E.NUM; return p === 0 ? 0 : invert((x) => fCdf(x, d1, d2), p, 0, 10); });
S('F.INV.RT FINV', 3, 3, ([p, d1, d2]) => { p = prob(p); d1 = dfOf(d1); d2 = dfOf(d2); if (p === 0) throw E.NUM; return p === 1 ? 0 : invert((x) => fCdf(x, d1, d2), 1 - p, 0, 10); });
S('BETA.DIST', 4, 6, ([x, a, b, c, lo, hi]) => {
  x = num(x); a = pos(a); b = pos(b); lo = lo === undefined ? 0 : num(lo); hi = hi === undefined ? 1 : num(hi);
  if (lo >= hi || x < lo || x > hi) throw E.NUM;
  const t = (x - lo) / (hi - lo);
  if (cumFlag(c)) return betaI(t, a, b);
  return Math.exp(gammaln(a + b) - gammaln(a) - gammaln(b) + (a - 1) * Math.log(t) + (b - 1) * Math.log(1 - t)) / (hi - lo);
});
S('BETADIST', 3, 5, ([x, a, b, lo, hi]) => { x = num(x); a = pos(a); b = pos(b); lo = lo === undefined ? 0 : num(lo); hi = hi === undefined ? 1 : num(hi); if (lo >= hi || x < lo || x > hi) throw E.NUM; return betaI((x - lo) / (hi - lo), a, b); });
S('BETA.INV BETAINV', 3, 5, ([p, a, b, lo, hi]) => { p = prob(p); a = pos(a); b = pos(b); lo = lo === undefined ? 0 : num(lo); hi = hi === undefined ? 1 : num(hi); if (lo >= hi) throw E.NUM; return lo + (hi - lo) * invert((x) => betaI(x, a, b), p, 0, 1, false); });
S('GAMMA.DIST GAMMADIST', 4, 4, ([x, a, b, c]) => {
  x = num(x); a = pos(a); b = pos(b);
  if (x < 0) throw E.NUM;
  if (cumFlag(c)) return gammaP(a, x / b);
  return x === 0 ? (a === 1 ? 1 / b : 0) : Math.exp((a - 1) * Math.log(x) - x / b - a * Math.log(b) - gammaln(a));
});
S('GAMMA.INV GAMMAINV', 3, 3, ([p, a, b]) => { p = prob(p); a = pos(a); b = pos(b); if (p === 1) throw E.NUM; return p === 0 ? 0 : b * invert((x) => gammaP(a, x), p, 0, Math.max(10, a * 2)); });

// ---- discrete and waiting-time distributions -----------------------------------------------------------------
const lnChoose = (n, k) => gammaln(n + 1) - gammaln(k + 1) - gammaln(n - k + 1);
const binomPmf = (k, n, p) => (p === 0 ? (k === 0 ? 1 : 0) : p === 1 ? (k === n ? 1 : 0) : Math.exp(lnChoose(n, k) + k * Math.log(p) + (n - k) * Math.log(1 - p)));
const binomCdf = (k, n, p) => { let s = 0; for (let i = 0; i <= k; i++) s += binomPmf(i, n, p); return Math.min(1, s); };
S('BINOM.DIST BINOMDIST', 4, 4, ([k, n, p, c]) => { k = int(k); n = int(n); p = prob(p); if (k < 0 || k > n) throw E.NUM; return cumFlag(c) ? binomCdf(k, n, p) : binomPmf(k, n, p); });
S('BINOM.DIST.RANGE', 3, 4, ([n, p, a, b]) => { n = int(n); p = prob(p); a = int(a); b = b === undefined ? a : int(b); if (a < 0 || a > b || b > n) throw E.NUM; let s = 0; for (let i = a; i <= b; i++) s += binomPmf(i, n, p); return s; });
S('BINOM.INV CRITBINOM', 3, 3, ([n, p, a]) => { n = int(n); p = prob(p); a = num(a); if (n < 0 || a <= 0 || a >= 1) throw E.NUM; let s = 0; for (let k = 0; k <= n; k++) { s += binomPmf(k, n, p); if (s >= a - 1e-15) return k; } return n; });
S('NEGBINOM.DIST', 4, 4, ([f, s, p, c]) => {
  f = int(f); s = int(s); p = prob(p);
  if (f < 0 || s < 1) throw E.NUM;
  const pmf = (k) => Math.exp(lnChoose(k + s - 1, k) + s * Math.log(p) + k * Math.log(1 - p));
  if (!cumFlag(c)) return pmf(f);
  let t = 0; for (let k = 0; k <= f; k++) t += pmf(k); return t;
});
S('NEGBINOMDIST', 3, 3, ([f, s, p]) => { f = int(f); s = int(s); p = prob(p); if (f < 0 || s < 1) throw E.NUM; return Math.exp(lnChoose(f + s - 1, f) + s * Math.log(p) + f * Math.log(1 - p)); });
function hyper(k, n, K, N) { return Math.exp(lnChoose(K, k) + lnChoose(N - K, n - k) - lnChoose(N, n)); }
S('HYPGEOM.DIST', 5, 5, ([k, n, K, N, c]) => {
  k = int(k); n = int(n); K = int(K); N = int(N);
  if (k < 0 || n <= 0 || K <= 0 || N <= 0 || n > N || K > N || k > Math.min(n, K) || k < Math.max(0, n - N + K)) throw E.NUM;
  if (!cumFlag(c)) return hyper(k, n, K, N);
  let s = 0; for (let i = Math.max(0, n - N + K); i <= k; i++) s += hyper(i, n, K, N); return s;
});
S('HYPGEOMDIST', 4, 4, ([k, n, K, N]) => { k = int(k); n = int(n); K = int(K); N = int(N); if (k < 0 || n <= 0 || K <= 0 || N <= 0 || n > N || K > N || k > Math.min(n, K) || k < Math.max(0, n - N + K)) throw E.NUM; return hyper(k, n, K, N); });
S('POISSON.DIST POISSON', 3, 3, ([k, m, c]) => { k = int(k); m = num(m); if (k < 0 || m < 0) throw E.NUM; return cumFlag(c) ? gammaQ(k + 1, m) : Math.exp(k * Math.log(m || 1e-300) - m - gammaln(k + 1)) * (m === 0 && k > 0 ? 0 : 1); });
S('EXPON.DIST EXPONDIST', 3, 3, ([x, l, c]) => { x = num(x); l = pos(l); if (x < 0) throw E.NUM; return cumFlag(c) ? 1 - Math.exp(-l * x) : l * Math.exp(-l * x); });
S('WEIBULL.DIST WEIBULL', 4, 4, ([x, a, b, c]) => { x = num(x); a = pos(a); b = pos(b); if (x < 0) throw E.NUM; return cumFlag(c) ? 1 - Math.exp(-((x / b) ** a)) : (a / b ** a) * x ** (a - 1) * Math.exp(-((x / b) ** a)); });

// ---- tests ---------------------------------------------------------------------------------------------------
R('Z.TEST ZTEST', 2, 3, ([a, x, s]) => {
  const v = nums([arr(a)]);
  if (!v.length) throw E.NA;
  const m = sum(v) / v.length;
  const sd = s === undefined ? Math.sqrt(variance(v, true)) : num(first(s));
  if (sd <= 0) throw E.NUM;
  return 1 - normCdf((m - num(first(x))) / (sd / Math.sqrt(v.length)));
});
R('T.TEST TTEST', 4, 4, ([a, b, tails, type]) => {
  tails = int(first(tails)); type = int(first(type));
  if ((tails !== 1 && tails !== 2) || type < 1 || type > 3) throw E.NUM;
  let t, df;
  if (type === 1) {
    const [x, y] = pairsOf(a, b);
    if (x.length < 2) throw E.DIV0;
    const d = x.map((v, i) => v - y[i]);
    const sd = Math.sqrt(variance(d, true));
    if (sd === 0) throw E.DIV0;
    t = (sum(d) / d.length) / (sd / Math.sqrt(d.length)); df = d.length - 1;
  } else {
    const x = nums([arr(a)]), y = nums([arr(b)]);
    if (x.length < 2 || y.length < 2) throw E.DIV0;
    const mx = sum(x) / x.length, my = sum(y) / y.length, vx = variance(x, true), vy = variance(y, true);
    if (type === 2) { df = x.length + y.length - 2; const sp = ((x.length - 1) * vx + (y.length - 1) * vy) / df; t = (mx - my) / Math.sqrt(sp * (1 / x.length + 1 / y.length)); }
    else { const a1 = vx / x.length, b1 = vy / y.length; t = (mx - my) / Math.sqrt(a1 + b1); df = (a1 + b1) ** 2 / (a1 ** 2 / (x.length - 1) + b1 ** 2 / (y.length - 1)); }
  }
  const two = betaI(df / (df + t * t), df / 2, 0.5);
  return tails === 2 ? two : two / 2;
});
R('CHISQ.TEST CHITEST', 2, 2, ([a, b]) => {
  const A = arr(a), B = arr(b);
  if (A.rows !== B.rows || A.cols !== B.cols) throw E.NA;
  let chi = 0;
  for (let i = 0; i < A.data.length; i++) {
    const o = A.data[i], e = B.data[i];
    if (o instanceof FErr) throw o;
    if (e instanceof FErr) throw e;
    if (typeof o !== 'number' || typeof e !== 'number') continue;
    if (e === 0) throw E.DIV0;
    chi += (o - e) ** 2 / e;
  }
  const df = A.rows > 1 && A.cols > 1 ? (A.rows - 1) * (A.cols - 1) : Math.max(A.rows, A.cols) - 1;
  if (df < 1) throw E.NA;
  return gammaQ(df / 2, chi / 2);
});
R('F.TEST FTEST', 2, 2, ([a, b]) => {
  const x = nums([arr(a)]), y = nums([arr(b)]);
  if (x.length < 2 || y.length < 2) throw E.DIV0;
  const vx = variance(x, true), vy = variance(y, true);
  if (vx === 0 || vy === 0) throw E.DIV0;
  const f = vx / vy, p = 1 - fCdf(f, x.length - 1, y.length - 1);
  return 2 * Math.min(p, 1 - p);
});
export { combin };
