// Functions: logic, information about values, looking things up, and arrays that spill.
import { S, R, L, num, int, str, bool, first, arr, deref, flat, compare, approxEq, wildcardRegex, hasWildcard, FUNCS } from './eval.js';
import { E, FErr, FArr, RefVal } from './values.js';
import { MAX_ROWS, MAX_COLS, cellName, quoteSheet, colName } from './refs.js';
import { tokenize } from './formula.js';

// ---- logic ----------------------------------------------------------------------------------------------
const pickAt = (x, r, c) => (x instanceof FArr ? ((r < x.rows || x.rows === 1) && (c < x.cols || x.cols === 1) ? x.get(x.rows === 1 ? 0 : r, x.cols === 1 ? 0 : c) : E.NA) : x);
const truth = (v) => { try { return bool(v); } catch (e) { return e; } };
L('IF', 2, 3, (n, ctx, ev) => {
  const cond = deref(ev(n[0], ctx));
  if (!(cond instanceof FArr)) {
    if (cond instanceof FErr) return cond;
    if (bool(cond)) return n[1].t === 'empty' ? 0 : ev(n[1], ctx);
    return n.length < 3 ? false : n[2].t === 'empty' ? 0 : ev(n[2], ctx);
  }
  const yes = n[1].t === 'empty' ? 0 : deref(ev(n[1], ctx)), no = n.length < 3 ? false : n[2].t === 'empty' ? 0 : deref(ev(n[2], ctx));
  const rows = Math.max(cond.rows, yes instanceof FArr ? yes.rows : 1, no instanceof FArr ? no.rows : 1);
  const cols = Math.max(cond.cols, yes instanceof FArr ? yes.cols : 1, no instanceof FArr ? no.cols : 1);
  const out = new FArr(rows, cols);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const t = truth(pickAt(cond, r, c)); out.set(r, c, t instanceof FErr ? t : pickAt(t ? yes : no, r, c)); }
  return out;
});
L('IFS', 2, 254, (n, ctx, ev) => {
  for (let i = 0; i + 1 < n.length; i += 2) { const c = first(ev(n[i], ctx)); if (c instanceof FErr) return c; if (bool(c)) return ev(n[i + 1], ctx); }
  return E.NA;
});
const rescue = (test) => (n, ctx, ev) => {
  const v = deref(ev(n[0], ctx));
  const alt = () => (n[1].t === 'empty' ? '' : ev(n[1], ctx));
  if (v instanceof FArr) { if (!v.data.some(test)) return v; const a = deref(alt()); return new FArr(v.rows, v.cols, v.data.map((x, i) => (test(x) ? pickAt(a, Math.floor(i / v.cols), i % v.cols) : x))); }
  return test(v) ? alt() : v;
};
L('IFERROR', 2, 2, rescue((v) => v instanceof FErr));
L('IFNA', 2, 2, rescue((v) => v === E.NA));
L('SWITCH', 3, 254, (n, ctx, ev) => {
  const x = first(ev(n[0], ctx));
  if (x instanceof FErr) return x;
  let i = 1;
  for (; i + 1 < n.length; i += 2) { const k = first(ev(n[i], ctx)); if (k instanceof FErr) return k; if (compare(x, k) === 0) return ev(n[i + 1], ctx); }
  return i < n.length ? ev(n[i], ctx) : E.NA;
});
L('CHOOSE', 2, 255, (n, ctx, ev) => {
  const i = first(ev(n[0], ctx));
  if (i instanceof FErr) return i;
  const k = int(i);
  if (k < 1 || k >= n.length) return E.VALUE;
  return n[k].t === 'empty' ? null : ev(n[k], ctx);
});
L('LET', 3, 253, (n, ctx, ev) => {
  if (n.length % 2 === 0) return E.VALUE;
  let scope = ctx.scope || null;
  for (let i = 0; i + 1 < n.length; i += 2) {
    const nameNode = n[i];
    const name = nameNode.t === 'name' && nameNode.sheet === null ? nameNode.v.toLowerCase() : null;
    if (!name) return E.NAME;
    scope = { name, value: ev(n[i + 1], { ...ctx, scope }), up: scope };
  }
  return ev(n[n.length - 1], { ...ctx, scope });
});
function logical(args, f, start) {
  let acc = start, seen = false;
  for (const a of args) {
    if (a instanceof RefVal || a instanceof FArr) {
      for (const v of arr(a).data) {
        if (v instanceof FErr) throw v;
        if (typeof v === 'boolean' || typeof v === 'number') { acc = f(acc, typeof v === 'number' ? v !== 0 : v); seen = true; }
      }
    } else if (a !== null && a !== undefined) { acc = f(acc, bool(a)); seen = true; } else if (a === null) { acc = f(acc, false); seen = true; }
  }
  if (!seen) throw E.VALUE;
  return acc;
}
R('AND', 1, 255, (args) => logical(args, (a, b) => a && b, true));
R('OR', 1, 255, (args) => logical(args, (a, b) => a || b, false));
R('XOR', 1, 255, (args) => logical(args, (a, b) => a !== b, false));
S('NOT', 1, 1, ([x]) => !bool(x));
S('TRUE', 0, 0, () => true);
S('FALSE', 0, 0, () => false);

// ---- information ---------------------------------------------------------------------------------------------
const probe = (names, test) => R(names, 1, 1, ([x]) => { x = deref(x); return x instanceof FArr ? x.map(test) : test(x); });
probe('ISBLANK', (v) => v === null);
probe('ISNUMBER', (v) => typeof v === 'number');
probe('ISTEXT', (v) => typeof v === 'string');
probe('ISNONTEXT', (v) => typeof v !== 'string');
probe('ISLOGICAL', (v) => typeof v === 'boolean');
probe('ISERROR', (v) => v instanceof FErr);
probe('ISERR', (v) => v instanceof FErr && v !== E.NA);
probe('ISNA', (v) => v === E.NA);
S('ISEVEN', 1, 1, ([x]) => { if (typeof x === 'boolean') throw E.VALUE; return Math.trunc(num(x)) % 2 === 0; });
S('ISODD', 1, 1, ([x]) => { if (typeof x === 'boolean') throw E.VALUE; return Math.abs(Math.trunc(num(x)) % 2) === 1; });
R('ISREF', 1, 1, ([x]) => x instanceof RefVal);
R('ISFORMULA', 1, 1, ([x]) => { if (!(x instanceof RefVal)) throw E.VALUE; return !!x.sheet.wb.formulaAt(x.sheet, x.r1, x.c1); });
R('FORMULATEXT', 1, 1, ([x]) => { if (!(x instanceof RefVal)) throw E.VALUE; const f = x.sheet.wb.formulaAt(x.sheet, x.r1, x.c1); if (!f) throw E.NA; return `=${f}`; });
S('NA', 0, 0, () => E.NA);
const ERR_TYPES = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A'];
R('ERROR.TYPE', 1, 1, ([x]) => { x = first(x); if (!(x instanceof FErr)) throw E.NA; const i = ERR_TYPES.indexOf(x.code); return i < 0 ? (x === E.SPILL ? 9 : x === E.CALC ? 14 : 3) : i + 1; });
R('TYPE', 1, 1, ([x]) => { if (x instanceof FArr || (x instanceof RefVal && !x.single)) return 64; x = first(x); return typeof x === 'string' ? 2 : typeof x === 'boolean' ? 4 : x instanceof FErr ? 16 : 1; });
R('SHEET', 0, 1, ([x], ctx) => { if (x === undefined) return ctx.wb.sheets.indexOf(ctx.sheet) + 1; if (x instanceof RefVal) return ctx.wb.sheets.indexOf(x.sheet) + 1; const s = ctx.wb.sheetByName(str(first(x))); if (!s) throw E.NA; return ctx.wb.sheets.indexOf(s) + 1; });
R('SHEETS', 0, 1, (a, ctx) => ctx.wb.sheets.length);
R('CELL', 1, 2, ([kind, ref], ctx) => {
  const k = str(first(kind)).toLowerCase();
  const g = ref instanceof RefVal ? ref : new RefVal(ctx.sheet, ctx.r, ctx.c, ctx.r, ctx.c);
  switch (k) {
    case 'row': return g.r1 + 1;
    case 'col': return g.c1 + 1;
    case 'address': return (g.sheet !== ctx.sheet ? `${quoteSheet(g.sheet.name)}!` : '') + cellName(g.r1, g.c1, true, true);
    case 'contents': return first(g);
    case 'type': { const v = first(g); return v === null ? 'b' : typeof v === 'string' ? 'l' : 'v'; }
    case 'filename': return ctx.wb.fileLabel ? `[${ctx.wb.fileLabel}]${g.sheet.name}` : '';
    default: throw E.VALUE;
  }
});

// ---- references ------------------------------------------------------------------------------------------------
R('ROW', 0, 1, ([x], ctx) => {
  if (x === undefined) return ctx.r + 1;
  if (!(x instanceof RefVal)) throw E.VALUE;
  if (x.r1 === x.r2) return x.r1 + 1;
  const n = Math.min(x.rows, Math.max(1, x.sheet.wb.bounds(x.sheet).rows - x.r1));
  return new FArr(n, 1, Array.from({ length: n }, (_, i) => x.r1 + 1 + i));
});
R('COLUMN', 0, 1, ([x], ctx) => {
  if (x === undefined) return ctx.c + 1;
  if (!(x instanceof RefVal)) throw E.VALUE;
  if (x.c1 === x.c2) return x.c1 + 1;
  const n = Math.min(x.cols, Math.max(1, x.sheet.wb.bounds(x.sheet).cols - x.c1));
  return new FArr(1, n, Array.from({ length: n }, (_, i) => x.c1 + 1 + i));
});
R('ROWS', 1, 1, ([x]) => { if (x instanceof FErr) throw x; return x instanceof RefVal || x instanceof FArr ? x.rows : 1; });
R('COLUMNS', 1, 1, ([x]) => { if (x instanceof FErr) throw x; return x instanceof RefVal || x instanceof FArr ? x.cols : 1; });
S('ADDRESS', 2, 5, ([r, c, abs, a1, sheet]) => {
  r = int(r); c = int(c); abs = abs === undefined ? 1 : int(abs);
  if (r < 1 || r > MAX_ROWS || c < 1 || c > MAX_COLS || abs < 1 || abs > 4) throw E.VALUE;
  const pre = sheet === undefined ? '' : `${quoteSheet(str(sheet))}!`;
  if (a1 !== undefined && !bool(a1)) return `${pre}R${abs === 1 || abs === 2 ? r : `[${r}]`}C${abs === 1 || abs === 3 ? c : `[${c}]`}`;
  return pre + cellName(r - 1, c - 1, abs === 1 || abs === 2, abs === 1 || abs === 3);
});
/** A piece of text such as "B2", "Sheet2!A1:C4" or a defined name, as a reference. */
function refFromText(text, ctx) {
  let toks;
  try { toks = tokenize(text.trim()); } catch { throw E.REF; }
  if (toks.length !== 1) throw E.REF;
  const t = toks[0];
  if (t.t === 'ref') {
    const sheet = t.sheet === null ? ctx.sheet : ctx.wb.sheetByName(t.sheet);
    if (!sheet) throw E.REF;
    return new RefVal(sheet, Math.min(t.r1, t.r2), Math.min(t.c1, t.c2), Math.max(t.r1, t.r2), Math.max(t.c1, t.c2));
  }
  if (t.t === 'name') { const v = ctx.wb.evalName(t.v, t.sheet, ctx); if (v instanceof RefVal) return v; }
  throw E.REF;
}
R('INDIRECT', 1, 2, ([t, a1], ctx) => {
  if (a1 !== undefined && a1 !== null && !bool(first(a1))) throw E.REF;
  return refFromText(str(first(t)), ctx);
});
R('OFFSET', 3, 5, ([ref, dr, dc, h, w]) => {
  if (ref instanceof FErr) throw ref;
  if (!(ref instanceof RefVal)) throw E.VALUE;
  const r1 = ref.r1 + int(first(dr)), c1 = ref.c1 + int(first(dc));
  const rows = h === undefined || h === null ? ref.rows : int(first(h)), cols = w === undefined || w === null ? ref.cols : int(first(w));
  if (rows === 0 || cols === 0) throw E.REF;
  const r2 = r1 + rows + (rows < 0 ? 1 : -1), c2 = c1 + cols + (cols < 0 ? 1 : -1);
  const a = Math.min(r1, r2), b = Math.max(r1, r2), c = Math.min(c1, c2), d = Math.max(c1, c2);
  if (a < 0 || c < 0 || b >= MAX_ROWS || d >= MAX_COLS) throw E.REF;
  return new RefVal(ref.sheet, a, c, b, d);
});
R('INDEX', 2, 4, ([src, rowArg, colArg]) => {
  if (src instanceof FErr) throw src;
  let r = rowArg === null || rowArg === undefined ? 0 : int(first(rowArg));
  let c = colArg === null || colArg === undefined ? 0 : int(first(colArg));
  const isRef = src instanceof RefVal;
  const a = isRef ? src : arr(src);
  if (colArg === undefined) { // one number: a position in a single row or column
    if (a.rows === 1 && a.cols > 1) { c = r; r = 1; } else if (a.cols > 1 && r !== 0) c = 0;
  }
  if (r < 0 || c < 0 || r > a.rows || c > a.cols) throw E.REF;
  if (isRef) {
    return new RefVal(src.sheet, r ? src.r1 + r - 1 : src.r1, c ? src.c1 + c - 1 : src.c1, r ? src.r1 + r - 1 : src.r2, c ? src.c1 + c - 1 : src.c2);
  }
  if (r && c) return a.get(r - 1, c - 1);
  if (r) return a.cols === 1 ? a.get(r - 1, 0) : new FArr(1, a.cols, a.row(r - 1));
  if (c) return a.rows === 1 ? a.get(0, c - 1) : new FArr(a.rows, 1, a.col(c - 1));
  return a;
});

// ---- finding a value in a list -----------------------------------------------------------------------------
const keyOf = (v) => (typeof v === 'number' ? v : typeof v === 'string' ? `s:${v.toLowerCase()}` : typeof v === 'boolean' ? (v ? 'b:1' : 'b:0') : null);
/** The values of a one-dimensional lookup range, with a key so an index built for it can be reused during one recalculation. */
function vector(x) {
  if (x instanceof RefVal) {
    const a = arr(x);
    return { data: a.data, key: `${x.sheet.id}:${x.r1}:${x.c1}:${x.r2}:${x.c2}`, wb: x.sheet.wb, rows: a.rows, cols: a.cols };
  }
  const a = arr(x);
  return { data: a.data, key: null, wb: null, rows: a.rows, cols: a.cols };
}
function exactIndex(vec, v, wildcards = true, fromEnd = false) {
  const d = vec.data;
  if (v === null || v === undefined) return -1;
  if (typeof v === 'string' && wildcards && (hasWildcard(v) || v.includes('~'))) {
    const re = wildcardRegex(v);
    if (fromEnd) { for (let i = d.length - 1; i >= 0; i--) if (typeof d[i] === 'string' && re.test(d[i])) return i; return -1; }
    for (let i = 0; i < d.length; i++) if (typeof d[i] === 'string' && re.test(d[i])) return i;
    return -1;
  }
  if (fromEnd || !vec.key || d.length < 16) {
    const hit = (x) => (typeof v === 'number' ? typeof x === 'number' && approxEq(x, v) : typeof v === 'string' ? typeof x === 'string' && x.toLowerCase() === v.toLowerCase() : x === v);
    if (fromEnd) { for (let i = d.length - 1; i >= 0; i--) if (hit(d[i])) return i; return -1; }
    for (let i = 0; i < d.length; i++) if (hit(d[i])) return i;
    return -1;
  }
  const cache = vec.wb.lookupCache;
  let map = cache.get(vec.key);
  if (!map) {
    map = new Map();
    for (let i = 0; i < d.length; i++) { const k = keyOf(d[i]); if (k !== null && !map.has(k)) map.set(k, i); }
    cache.set(vec.key, map);
  }
  const i = map.get(keyOf(v));
  if (i !== undefined) return i;
  if (typeof v === 'number' && !Number.isInteger(v)) { for (let j = 0; j < d.length; j++) if (typeof d[j] === 'number' && approxEq(d[j], v)) return j; }
  return -1;
}
const sameKind = (a, b) => typeof a === typeof b && a !== null;
/** Sorted going up: the last place holding a value not greater than v (binary search), or -1. */
function lastNotGreater(d, v) {
  let lo = 0, hi = d.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, x = d[mid];
    if (!sameKind(x, v)) return lastNotGreaterAmong(d, v);
    if (compare(x, v) <= 0) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
/**
 * The same search when the list also holds errors, blanks or values of another kind: those are left out.
 * This is what makes LOOKUP(2,1/(range=x),results) find the last match.
 */
function lastNotGreaterAmong(d, v) {
  const at = [];
  for (let i = 0; i < d.length; i++) if (sameKind(d[i], v)) at.push(i);
  let lo = 0, hi = at.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (compare(d[at[mid]], v) <= 0) { ans = at[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
/** Sorted going down: the last place holding a value not smaller than v, or -1. */
function lastNotSmaller(d, v) {
  let lo = 0, hi = d.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, x = d[mid];
    if (x !== null && !(x instanceof FErr) && compare(x, v) >= 0) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  while (ans >= 0 && !sameKind(d[ans], v)) ans--;
  return ans;
}
/** Any order: the closest value below (dir -1) or above (dir 1) v, exact matches first. */
function nearest(d, v, dir, fromEnd) {
  let best = -1;
  const order = fromEnd ? (i) => d.length - 1 - i : (i) => i;
  for (let k = 0; k < d.length; k++) {
    const i = order(k), x = d[i];
    if (!sameKind(x, v)) continue;
    const c = compare(x, v);
    if (c === 0) return i;
    if (dir < 0 ? c < 0 : c > 0) { if (best < 0 || (dir < 0 ? compare(x, d[best]) > 0 : compare(x, d[best]) < 0)) best = i; }
  }
  return best;
}
/** Run a lookup once for each value when the thing looked up is itself a list. */
const perValue = (f) => (args, ctx) => {
  const v = deref(args[0]);
  if (v instanceof FArr && v.data.length > 1) return v.map((x) => { if (x instanceof FErr) return x; try { const r = f([x, ...args.slice(1)], ctx); return r instanceof FArr || r instanceof RefVal ? first(r) : r; } catch (e) { if (e instanceof FErr) return e; throw e; } });
  const x = v instanceof FArr ? v.data[0] : v;
  if (x instanceof FErr) throw x;
  return f([x, ...args.slice(1)], ctx);
};
R('MATCH', 2, 3, perValue(([v, list, type]) => {
  if (list instanceof FErr) throw list;
  const vec = vector(list);
  if (vec.rows > 1 && vec.cols > 1) throw E.NA;
  const t = type === undefined ? 1 : type === null ? 0 : num(first(type));
  const i = t === 0 ? exactIndex(vec, v) : t > 0 ? lastNotGreater(vec.data, v) : lastNotSmaller(vec.data, v);
  if (i < 0) throw E.NA;
  return i + 1;
}));
R('XMATCH', 2, 4, perValue(([v, list, mode, search]) => {
  if (list instanceof FErr) throw list;
  const vec = vector(list);
  const i = xfind(vec, v, mode === undefined || mode === null ? 0 : int(first(mode)), search === undefined || search === null ? 1 : int(first(search)));
  if (i < 0) throw E.NA;
  return i + 1;
}));
function xfind(vec, v, mode, search) {
  if (![0, -1, 1, 2].includes(mode) || ![1, -1, 2, -2].includes(search)) throw E.VALUE;
  if (mode === 2) return exactIndex(vec, v, true, search === -1);
  if (search === 2) { const i = lastNotGreater(vec.data, v); if (i >= 0 && compare(vec.data[i], v) === 0) return i; return mode === -1 ? i : mode === 1 ? (i + 1 < vec.data.length ? i + 1 : -1) : -1; }
  if (search === -2) { const i = lastNotSmaller(vec.data, v); if (i >= 0 && compare(vec.data[i], v) === 0) return i; return mode === 1 ? i : mode === -1 ? (i + 1 < vec.data.length ? i + 1 : -1) : -1; }
  const exact = exactIndex(vec, v, false, search === -1);
  if (exact >= 0 || mode === 0) return exact;
  return nearest(vec.data, v, mode, search === -1);
}
function tableLookup(vertical) {
  return perValue(([v, table, index, approx]) => {
    if (table instanceof FErr) throw table;
    const k = int(first(index));
    const isRef = table instanceof RefVal;
    const t = isRef ? table : arr(table);
    const width = vertical ? t.cols : t.rows;
    if (k < 1) throw E.VALUE;
    if (k > width) throw E.REF;
    const keys = isRef ? vector(vertical ? new RefVal(t.sheet, t.r1, t.c1, t.r2, t.c1) : new RefVal(t.sheet, t.r1, t.c1, t.r1, t.c2))
      : { data: vertical ? t.col(0) : t.row(0), key: null };
    const sortedLookup = approx === undefined ? true : approx === null ? false : bool(first(approx));
    const i = sortedLookup ? lastNotGreater(keys.data, v) : exactIndex(keys, v);
    if (i < 0) throw E.NA;
    if (isRef) return t.sheet.wb.valueAt(t.sheet, vertical ? t.r1 + i : t.r1 + k - 1, vertical ? t.c1 + k - 1 : t.c1 + i);
    return vertical ? t.get(i, k - 1) : t.get(k - 1, i);
  });
}
R('VLOOKUP', 3, 4, tableLookup(true));
R('HLOOKUP', 3, 4, tableLookup(false));
R('LOOKUP', 2, 3, perValue(([v, list, result]) => {
  if (list instanceof FErr) throw list;
  const a = arr(list);
  let keys, vals;
  if (result === undefined) {
    if (a.rows === 1 || a.cols === 1) keys = vals = a.data;
    else if (a.cols > a.rows) { keys = a.row(0); vals = a.row(a.rows - 1); } else { keys = a.col(0); vals = a.col(a.cols - 1); }
  } else { keys = a.data; vals = arr(result).data; }
  const i = lastNotGreater(keys, v);
  if (i < 0 || i >= vals.length) throw E.NA;
  return vals[i];
}));
R('XLOOKUP', 3, 6, (args, ctx) => {
  const [v0, list, ret, notFound, mode, search] = args;
  if (list instanceof FErr) throw list;
  if (ret instanceof FErr) throw ret;
  const vec = vector(list);
  const m = mode === undefined || mode === null ? 0 : int(first(mode)), s = search === undefined || search === null ? 1 : int(first(search));
  const along = vec.rows === 1 && vec.cols > 1; // the list runs across a row
  const isRef = ret instanceof RefVal;
  const R0 = isRef ? ret : arr(ret);
  const one = (v) => {
    if (v instanceof FErr) return v;
    const i = xfind(vec, v, m, s);
    if (i < 0) { if (notFound !== undefined && notFound !== null) return notFound; return E.NA; }
    if (along) {
      if (i >= R0.cols) return E.NA;
      if (isRef) return new RefVal(R0.sheet, R0.r1, R0.c1 + i, R0.r2, R0.c1 + i);
      return R0.rows === 1 ? R0.get(0, i) : new FArr(R0.rows, 1, R0.col(i));
    }
    if (i >= R0.rows) return E.NA;
    if (isRef) return new RefVal(R0.sheet, R0.r1 + i, R0.c1, R0.r1 + i, R0.c2);
    return R0.cols === 1 ? R0.get(i, 0) : new FArr(1, R0.cols, R0.row(i));
  };
  const v = deref(v0);
  if (v instanceof FArr && v.data.length > 1) return v.map((x) => first(one(x)));
  return one(v instanceof FArr ? v.data[0] : v);
});
S('HYPERLINK', 1, 2, ([url, label]) => (label === undefined ? str(url) : label));

// ---- arrays ----------------------------------------------------------------------------------------------------
const A = (x) => { if (x instanceof FErr) throw x; return arr(x); };
const flag = (x, dflt = false) => (x === undefined || x === null ? dflt : bool(first(x)));
const whole = (x, dflt) => (x === undefined || x === null ? dflt : int(first(x)));
R('TRANSPOSE', 1, 1, ([x]) => { const a = A(x), out = new FArr(a.cols, a.rows); for (let r = 0; r < a.rows; r++) for (let c = 0; c < a.cols; c++) out.set(c, r, a.get(r, c)); return out; });
R('SEQUENCE', 1, 4, ([rows, cols, start, step]) => {
  const r = int(first(rows)), c = whole(cols, 1), s = start === undefined || start === null ? 1 : num(first(start)), d = step === undefined || step === null ? 1 : num(first(step));
  if (r < 1 || c < 1 || r * c > 5e6) throw E.VALUE;
  return new FArr(r, c, Array.from({ length: r * c }, (_, i) => s + i * d));
});
R('RANDARRAY', 0, 5, ([rows, cols, min, max, wholeNum]) => {
  const r = whole(rows, 1), c = whole(cols, 1), lo = min === undefined || min === null ? 0 : num(first(min)), hi = max === undefined || max === null ? 1 : num(first(max)), ints = flag(wholeNum);
  if (r < 1 || c < 1 || r * c > 5e6 || lo > hi) throw E.VALUE;
  return new FArr(r, c, Array.from({ length: r * c }, () => (ints ? Math.ceil(lo) + Math.floor(Math.random() * (Math.floor(hi) - Math.ceil(lo) + 1)) : lo + Math.random() * (hi - lo))));
});
const rowsOf = (a) => Array.from({ length: a.rows }, (_, r) => a.row(r));
const colsOf = (a) => Array.from({ length: a.cols }, (_, c) => a.col(c));
const fromRows = (rows, cols) => (rows.length ? FArr.from2D(rows) : new FArr(0, cols));
const fromCols = (cols) => { const out = new FArr(cols.length ? cols[0].length : 0, cols.length); cols.forEach((col, c) => col.forEach((v, r) => out.set(r, c, v))); return out; };
R('FILTER', 2, 3, ([src, include, ifEmpty]) => {
  const a = A(src), inc = A(include);
  const byRow = inc.rows === a.rows && inc.cols === 1, byCol = inc.cols === a.cols && inc.rows === 1;
  if (!byRow && !byCol) throw E.VALUE;
  const keep = inc.data.map((v) => { if (v instanceof FErr) throw v; return typeof v === 'string' ? (() => { throw E.VALUE; })() : !!v; });
  const out = byRow ? fromRows(rowsOf(a).filter((_, i) => keep[i]), a.cols) : fromCols(colsOf(a).filter((_, i) => keep[i]));
  if (out.rows === 0 || out.cols === 0) { if (ifEmpty !== undefined && ifEmpty !== null) return ifEmpty; throw E.CALC; }
  return out;
});
const sortCompare = (x, y) => { // empty cells and errors last
  const rx = x === null ? 5 : x instanceof FErr ? 4 : 0, ry = y === null ? 5 : y instanceof FErr ? 4 : 0;
  if (rx || ry) return rx - ry;
  return compare(x, y);
};
R('SORT', 1, 4, ([src, index, order, byCol]) => {
  const a = A(src), k = whole(index, 1), dir = whole(order, 1), cols = flag(byCol);
  if ((dir !== 1 && dir !== -1) || k < 1 || k > (cols ? a.rows : a.cols)) throw E.VALUE;
  const lines = cols ? colsOf(a) : rowsOf(a);
  const idx = lines.map((_, i) => i).sort((i, j) => { const c = sortCompare(lines[i][k - 1], lines[j][k - 1]); const blank = lines[i][k - 1] === null || lines[j][k - 1] === null; return (blank ? c : dir * c) || i - j; });
  const sortedLines = idx.map((i) => lines[i]);
  return cols ? fromCols(sortedLines) : fromRows(sortedLines, a.cols);
});
R('SORTBY', 2, 127, ([src, ...by]) => {
  const a = A(src);
  const keys = [];
  for (let i = 0; i < by.length; i += 2) keys.push({ v: A(by[i]), dir: whole(by[i + 1], 1) });
  const byRow = keys[0].v.data.length === a.rows && (keys[0].v.cols === 1 || a.rows === 1 ? keys[0].v.cols === 1 : false);
  const n = byRow ? a.rows : a.cols;
  for (const k of keys) if (k.v.data.length !== n || (k.dir !== 1 && k.dir !== -1)) throw E.VALUE;
  const lines = byRow ? rowsOf(a) : colsOf(a);
  const idx = lines.map((_, i) => i).sort((i, j) => { for (const k of keys) { const c = k.dir * sortCompare(k.v.data[i], k.v.data[j]); if (c) return c; } return i - j; });
  return byRow ? fromRows(idx.map((i) => lines[i]), a.cols) : fromCols(idx.map((i) => lines[i]));
});
R('UNIQUE', 1, 3, ([src, byCol, once]) => {
  const a = A(src), cols = flag(byCol), exactlyOnce = flag(once);
  const lines = cols ? colsOf(a) : rowsOf(a);
  const seen = new Map();
  const key = (line) => line.map((v) => (v instanceof FErr ? `e:${v.code}` : v === null ? 'n:' : `${typeof v}:${typeof v === 'string' ? v.toLowerCase() : v}`)).join('\u0001');
  lines.forEach((line, i) => { const k = key(line); const e = seen.get(k); if (e) e.n++; else seen.set(k, { i, n: 1 }); });
  const keep = [...seen.values()].filter((e) => !exactlyOnce || e.n === 1).map((e) => lines[e.i]);
  if (!keep.length) throw E.CALC;
  return cols ? fromCols(keep) : fromRows(keep, a.cols);
});
const stack = (vertical) => (args) => {
  const parts = args.map(A);
  if (vertical) {
    const cols = Math.max(...parts.map((p) => p.cols));
    const rows = [];
    for (const p of parts) for (let r = 0; r < p.rows; r++) { const line = p.row(r); while (line.length < cols) line.push(E.NA); rows.push(line); }
    return fromRows(rows, cols);
  }
  const rows = Math.max(...parts.map((p) => p.rows));
  const out = [];
  for (const p of parts) for (let c = 0; c < p.cols; c++) { const line = p.col(c); while (line.length < rows) line.push(E.NA); out.push(line); }
  return fromCols(out);
};
R('VSTACK', 1, 255, stack(true));
R('HSTACK', 1, 255, stack(false));
const slice = (len, n, take) => { // which indexes survive TAKE or DROP of n
  if (n === undefined) return [0, len];
  if (take) { if (n === 0) throw E.CALC; return n > 0 ? [0, Math.min(len, n)] : [Math.max(0, len + n), len]; }
  return n >= 0 ? [Math.min(len, n), len] : [0, Math.max(0, len + n)];
};
const takeDrop = (take) => ([src, rows, cols]) => {
  const a = A(src);
  const [r1, r2] = slice(a.rows, rows === undefined || rows === null ? undefined : int(first(rows)), take);
  const [c1, c2] = slice(a.cols, cols === undefined || cols === null ? undefined : int(first(cols)), take);
  if (r2 <= r1 || c2 <= c1) throw E.CALC;
  const out = new FArr(r2 - r1, c2 - c1);
  for (let r = r1; r < r2; r++) for (let c = c1; c < c2; c++) out.set(r - r1, c - c1, a.get(r, c));
  return out;
};
R('TAKE', 2, 3, takeDrop(true));
R('DROP', 2, 3, takeDrop(false));
const choose = (byCols) => ([src, ...which]) => {
  const a = A(src), lines = byCols ? colsOf(a) : rowsOf(a);
  const picked = flat(which).map((k) => { k = int(k); const i = k > 0 ? k - 1 : lines.length + k; if (k === 0 || i < 0 || i >= lines.length) throw E.VALUE; return lines[i]; });
  return byCols ? fromCols(picked) : fromRows(picked, a.cols);
};
R('CHOOSECOLS', 2, 255, choose(true));
R('CHOOSEROWS', 2, 255, choose(false));
const toLine = (asCol) => ([src, ignore, byCol]) => {
  const a = A(src), ig = whole(ignore, 0), scanCols = flag(byCol);
  const vals = [];
  const add = (v) => { if ((ig === 1 || ig === 3) && v === null) return; if ((ig === 2 || ig === 3) && v instanceof FErr) return; vals.push(v); };
  if (scanCols) for (let c = 0; c < a.cols; c++) for (let r = 0; r < a.rows; r++) add(a.get(r, c));
  else for (const v of a.data) add(v);
  if (!vals.length) throw E.CALC;
  return asCol ? new FArr(vals.length, 1, vals) : new FArr(1, vals.length, vals);
};
R('TOCOL', 1, 3, toLine(true));
R('TOROW', 1, 3, toLine(false));
R('EXPAND', 2, 4, ([src, rows, cols, pad]) => {
  const a = A(src), r = whole(rows, a.rows), c = whole(cols, a.cols), p = pad === undefined ? E.NA : first(pad);
  if (r < a.rows || c < a.cols) throw E.VALUE;
  const out = new FArr(r, c, new Array(r * c).fill(p));
  for (let i = 0; i < a.rows; i++) for (let j = 0; j < a.cols; j++) out.set(i, j, a.get(i, j));
  return out;
});
const wrap = (byRows) => ([src, count, pad]) => {
  const a = A(src), n = int(first(count)), p = pad === undefined ? E.NA : first(pad);
  if (a.rows > 1 && a.cols > 1) throw E.VALUE;
  if (n < 1) throw E.NUM;
  const lines = Math.ceil(a.data.length / n);
  const out = byRows ? new FArr(lines, n, new Array(lines * n).fill(p)) : new FArr(n, lines, new Array(lines * n).fill(p));
  a.data.forEach((v, i) => { if (byRows) out.set(Math.floor(i / n), i % n, v); else out.set(i % n, Math.floor(i / n), v); });
  return out;
};
R('WRAPROWS', 2, 3, wrap(true));
R('WRAPCOLS', 2, 3, wrap(false));

// ---- matrices ----------------------------------------------------------------------------------------------------
const matrix = (x) => { const a = A(x); return rowsOf(a).map((row) => row.map((v) => { if (v instanceof FErr) throw v; if (typeof v !== 'number') throw E.VALUE; return v; })); };
R('MMULT', 2, 2, ([x, y]) => {
  const a = matrix(x), b = matrix(y);
  if (!a.length || !b.length || a[0].length !== b.length) throw E.VALUE;
  return FArr.from2D(a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0))));
});
function lu(m) { // determinant and inverse by elimination with pivoting
  const n = m.length;
  if (!n || m.some((r) => r.length !== n)) throw E.VALUE;
  const a = m.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  let det = 1;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    if (Math.abs(a[p][c]) < 1e-300) return { det: 0, inv: null };
    if (p !== c) { [a[p], a[c]] = [a[c], a[p]]; det = -det; }
    det *= a[c][c];
    const d = a[c][c];
    for (let j = 0; j < 2 * n; j++) a[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = a[r][c]; if (f) for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[c][j]; }
  }
  return { det, inv: a.map((r) => r.slice(n)) };
}
R('MDETERM', 1, 1, ([x]) => lu(matrix(x)).det);
R('MINVERSE', 1, 1, ([x]) => { const { inv } = lu(matrix(x)); if (!inv) throw E.NUM; return FArr.from2D(inv); });
S('MUNIT', 1, 1, ([n]) => { n = int(n); if (n < 1) throw E.VALUE; return FArr.from2D(Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => (i === j ? 1 : 0)))); });
export { FUNCS, colName };
