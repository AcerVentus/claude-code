// Working out the value of a formula tree, and the helpers the function library is written with.
import { E, FErr, FArr, RefVal, isErr, textToNumber } from './values.js';
import { numberText } from './numfmt.js';
import { MAX_ROWS, MAX_COLS } from './refs.js';

/** Every function the app knows: NAME -> { f, min, max, kind } */
export const FUNCS = new Map();

// ---- turning values into the type a function needs --------------------------------------
/** A reference or array reduced to one value (its top-left one). */
export function first(x) {
  if (x instanceof RefVal) return x.sheet.wb.valueAt(x.sheet, x.r1, x.c1);
  if (x instanceof FArr) return x.data.length ? x.data[0] : null;
  return x;
}
/** Any value as a number. Throws the error value when it cannot be one. */
export function num(x) {
  if (typeof x === 'number') return x;
  if (x === null || x === undefined) return 0;
  if (typeof x === 'boolean') return x ? 1 : 0;
  if (typeof x === 'string') { const n = textToNumber(x); if (n === null) throw E.VALUE; return n; }
  if (x instanceof FErr) throw x;
  return num(first(x));
}
export const int = (x) => Math.trunc(num(x));
export function str(x) {
  if (typeof x === 'string') return x;
  if (x === null || x === undefined) return '';
  if (typeof x === 'number') return numberText(x);
  if (typeof x === 'boolean') return x ? 'TRUE' : 'FALSE';
  if (x instanceof FErr) throw x;
  return str(first(x));
}
export function bool(x) {
  if (typeof x === 'boolean') return x;
  if (x === null || x === undefined) return false;
  if (typeof x === 'number') return x !== 0;
  if (typeof x === 'string') { const u = x.toUpperCase(); if (u === 'TRUE') return true; if (u === 'FALSE') return false; throw E.VALUE; }
  if (x instanceof FErr) throw x;
  return bool(first(x));
}
/** Check that a result is a real number. */
export const fin = (n) => { if (Number.isNaN(n) || n === Infinity || n === -Infinity) throw E.NUM; return n; };

// ---- ranges and arrays ---------------------------------------------------------------------
/** The part of a reference that can hold anything: cut down to the used area of its sheet. */
function clamp(ref) {
  const b = ref.sheet.wb.bounds(ref.sheet);
  return { r2: Math.min(ref.r2, Math.max(b.rows - 1, ref.r1)), c2: Math.min(ref.c2, Math.max(b.cols - 1, ref.c1)) };
}
/** Any value as a block of values. Whole-column references are cut down to the used rows. */
export function arr(x) {
  if (x instanceof FArr) return x;
  if (x instanceof RefVal) {
    const { r2, c2 } = clamp(x);
    const rows = r2 - x.r1 + 1, cols = c2 - x.c1 + 1;
    const out = new FArr(rows, cols);
    const wb = x.sheet.wb;
    let i = 0;
    for (let r = x.r1; r <= r2; r++) for (let c = x.c1; c <= c2; c++) out.data[i++] = wb.valueAt(x.sheet, r, c);
    return out;
  }
  return new FArr(1, 1, [x === undefined ? null : x]);
}
/** A single-cell reference becomes its value, a larger one a block of values; other values pass through. */
export function deref(x) {
  if (x instanceof RefVal) return x.single ? x.sheet.wb.valueAt(x.sheet, x.r1, x.c1) : arr(x);
  return x;
}
/** Call cb(value) for every value that is not empty. Stops and returns the first truthy thing cb returns. */
export function each(x, cb) {
  if (x instanceof RefVal) return x.sheet.wb.scan(x, cb);
  if (x instanceof FArr) { for (const v of x.data) if (v !== null) { const s = cb(v); if (s) return s; } return undefined; }
  if (x !== null && x !== undefined) return cb(x);
  return undefined;
}
const isMulti = (x) => x instanceof FArr || x instanceof RefVal;

/**
 * The numbers in a list of arguments, by the usual rules of SUM and friends: typed values are
 * converted (TRUE is 1, "12" is 12), while inside ranges and arrays only real numbers count.
 * With `all` (the ...A functions) text in ranges counts as 0 and TRUE as 1.
 */
export function nums(args, all = false) {
  const out = [];
  for (const a of args) {
    if (isMulti(a)) {
      each(a, (v) => {
        if (typeof v === 'number') out.push(v);
        else if (v instanceof FErr) throw v;
        else if (all) { if (typeof v === 'boolean') out.push(v ? 1 : 0); else if (typeof v === 'string') out.push(0); }
      });
    } else out.push(num(a));
  }
  return out;
}
/** All values of the arguments in reading order, empty ones included (as null). */
export function flat(args) {
  const out = [];
  for (const a of args) { if (isMulti(a)) { const d = arr(a).data; for (let i = 0; i < d.length; i++) out.push(d[i]); } else out.push(a === undefined ? null : a); }
  return out;
}

// ---- comparing ---------------------------------------------------------------------------------
const rank = (v) => (typeof v === 'number' ? 1 : typeof v === 'string' ? 2 : typeof v === 'boolean' ? 3 : 0);
export const approxEq = (a, b) => a === b || Math.abs(a - b) < Math.abs(a) * 3.5527136788005e-15; // 2^-48
/** -1, 0 or 1. Numbers sort before text, text before TRUE and FALSE; text ignores upper and lower case. */
export function compare(a, b) {
  if (a === null || a === undefined) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null || b === undefined) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 1) return approxEq(a, b) ? 0 : a < b ? -1 : 1;
  if (ra === 2) { const x = a.toLowerCase(), y = b.toLowerCase(); return x === y ? 0 : x < y ? -1 : 1; }
  return a === b ? 0 : a ? 1 : -1;
}

// ---- criteria ("&gt;5", "a*") as used by SUMIF, COUNTIF and the database functions ----------------
export function wildcardRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '~' && i + 1 < pattern.length && '*?~'.includes(pattern[i + 1])) re += `\\${pattern[++i]}`.replace('\\~', '~');
    else if (ch === '*') re += '[\\s\\S]*';
    else if (ch === '?') re += '[\\s\\S]';
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}
export const hasWildcard = (s) => /[*?]/.test(s);
/** A test function for one criterion. */
export function criteria(crit) {
  crit = first(crit);
  if (crit instanceof FErr) return (v) => v === crit;
  if (crit === null || crit === undefined) crit = 0;
  if (typeof crit === 'number') return (v) => (typeof v === 'number' ? approxEq(v, crit) : typeof v === 'string' && v.trim() !== '' && textToNumber(v) === crit);
  if (typeof crit === 'boolean') return (v) => v === crit;
  const m = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(crit);
  const op = m[1] || '', rest = m[2];
  if (rest === '') {
    if (op === '') return (v) => v === null || v === '';
    if (op === '=') return (v) => v === null;
    if (op === '<>') return (v) => v !== null;
    return () => false;
  }
  const up = rest.toUpperCase();
  const asBool = up === 'TRUE' ? true : up === 'FALSE' ? false : null;
  const n = asBool === null ? textToNumber(rest) : null;
  if (asBool !== null) {
    if (op === '<>') return (v) => v !== asBool;
    return op === '' || op === '=' ? (v) => v === asBool : () => false;
  }
  if (n !== null) {
    switch (op) {
      case '': case '=': return (v) => (typeof v === 'number' ? approxEq(v, n) : typeof v === 'string' && v.trim() !== '' && textToNumber(v) === n);
      case '<>': return (v) => !(typeof v === 'number' ? approxEq(v, n) : typeof v === 'string' && v.trim() !== '' && textToNumber(v) === n);
      case '<': return (v) => typeof v === 'number' && v < n && !approxEq(v, n);
      case '<=': return (v) => typeof v === 'number' && (v <= n || approxEq(v, n));
      case '>': return (v) => typeof v === 'number' && v > n && !approxEq(v, n);
      default: return (v) => typeof v === 'number' && (v >= n || approxEq(v, n));
    }
  }
  if (op === '' || op === '=' || op === '<>') {
    const re = hasWildcard(rest) ? wildcardRegex(rest) : null;
    const low = rest.toLowerCase();
    const hit = (v) => typeof v === 'string' && (re ? re.test(v) : v.toLowerCase() === low);
    return op === '<>' ? (v) => !hit(v) : hit;
  }
  const low = rest.toLowerCase();
  return (v) => {
    if (typeof v !== 'string') return false;
    const x = v.toLowerCase();
    return op === '<' ? x < low : op === '<=' ? x <= low : op === '>' ? x > low : x >= low;
  };
}

// ---- defining functions ---------------------------------------------------------------------------
function register(names, spec) { for (const n of names.split(' ')) FUNCS.set(n, spec); }
const guard = (f) => (args, ctx) => {
  try {
    const v = f(args, ctx);
    if (typeof v === 'number' && !Number.isFinite(v)) return E.NUM;
    return v === undefined ? null : v;
  } catch (e) { if (e instanceof FErr) return e; throw e; }
};

/**
 * A function of plain values. Given a range or array where one value is expected it works
 * on every value and gives back an array. Errors in the arguments are passed straight on.
 */
export function S(names, min, max, f) {
  const g = guard(f);
  register(names, {
    min, max,
    f: (args, ctx) => {
      let rows = 1, cols = 1, multi = false;
      const a = new Array(args.length);
      for (let i = 0; i < args.length; i++) {
        let x = args[i];
        if (x instanceof RefVal) x = x.single ? x.sheet.wb.valueAt(x.sheet, x.r1, x.c1) : arr(x);
        if (x instanceof FArr) {
          if (x.rows === 1 && x.cols === 1) x = x.data[0];
          else { multi = true; if (x.rows > rows) rows = x.rows; if (x.cols > cols) cols = x.cols; }
        }
        a[i] = x;
      }
      if (!multi) { for (const x of a) if (x instanceof FErr) return x; return g(a, ctx); }
      const out = new FArr(rows, cols);
      const xs = new Array(a.length);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          let err = null;
          for (let i = 0; i < a.length; i++) {
            let x = a[i];
            if (x instanceof FArr) x = (r < x.rows || x.rows === 1) && (c < x.cols || x.cols === 1) ? x.get(x.rows === 1 ? 0 : r, x.cols === 1 ? 0 : c) : E.NA;
            if (x instanceof FErr && !err) err = x;
            xs[i] = x;
          }
          out.data[r * cols + c] = err || g(xs.slice(), ctx);
        }
      }
      return out;
    },
  });
}
/** A function that gets its arguments as they are: references, arrays, values or errors. */
export function R(names, min, max, f) { register(names, { min, max, f: guard(f) }); }
/** A function that decides itself which arguments to work out (IF, IFERROR, ...). f(nodes, ctx, ev). */
export function L(names, min, max, f) {
  register(names, { min, max, lazy: true, f: (nodes, ctx, ev) => { try { const v = f(nodes, ctx, ev); return v === undefined ? null : v; } catch (e) { if (e instanceof FErr) return e; throw e; } } });
}

// ---- operators ------------------------------------------------------------------------------------
function arith(op, a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') {
    if (a instanceof FErr) return a;
    if (b instanceof FErr) return b;
    try { a = num(a); b = num(b); } catch (e) { return e; }
  }
  let r;
  switch (op) {
    case '+': r = a + b; if (r !== 0 && Math.abs(r) < Math.abs(a) * 3.5527136788005e-15) r = 0; break;
    case '-': r = a - b; if (r !== 0 && Math.abs(r) < Math.abs(a) * 3.5527136788005e-15) r = 0; break;
    case '*': r = a * b; break;
    case '/': if (b === 0) return E.DIV0; r = a / b; break;
    default: // ^
      if (a === 0 && b === 0) return E.NUM;
      if (a === 0 && b < 0) return E.DIV0;
      r = a ** b;
  }
  return Number.isFinite(r) ? r : E.NUM;
}
function scalarOp(op, a, b) {
  switch (op) {
    case '+': case '-': case '*': case '/': case '^': return arith(op, a, b);
    case '&':
      if (a instanceof FErr) return a;
      if (b instanceof FErr) return b;
      return str(a) + str(b);
    default: {
      if (a instanceof FErr) return a;
      if (b instanceof FErr) return b;
      const c = compare(a, b);
      switch (op) { case '=': return c === 0; case '<>': return c !== 0; case '<': return c < 0; case '<=': return c <= 0; case '>': return c > 0; default: return c >= 0; }
    }
  }
}
function binary(op, a, b) {
  a = deref(a); b = deref(b);
  const am = a instanceof FArr, bm = b instanceof FArr;
  if (!am && !bm) return scalarOp(op, a, b);
  const rows = Math.max(am ? a.rows : 1, bm ? b.rows : 1), cols = Math.max(am ? a.cols : 1, bm ? b.cols : 1);
  const out = new FArr(rows, cols);
  const pick = (x, m, r, c) => (!m ? x : (r < x.rows || x.rows === 1) && (c < x.cols || x.cols === 1) ? x.get(x.rows === 1 ? 0 : r, x.cols === 1 ? 0 : c) : E.NA);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.data[r * cols + c] = scalarOp(op, pick(a, am, r, c), pick(b, bm, r, c));
  return out;
}
function unary(f, x) {
  x = deref(x);
  const one = (v) => { if (v instanceof FErr) return v; try { return f(num(v)); } catch (e) { return e; } };
  return x instanceof FArr ? x.map(one) : one(x);
}

// ---- the evaluator ----------------------------------------------------------------------------------
/**
 * Work out a formula tree. ctx: { wb, sheet, r, c, scope }.
 * The result may be a value, an error, a reference (RefVal) or an array (FArr).
 */
export function ev(node, ctx) {
  switch (node.t) {
    case 'num': case 'str': case 'bool': case 'err': return node.v;
    case 'ref': {
      const sheet = node.sheet === null ? ctx.sheet : ctx.wb.sheetByName(node.sheet);
      return sheet ? new RefVal(sheet, node.r, node.c, node.r, node.c) : E.REF;
    }
    case 'range': {
      const sheet = node.sheet === null ? ctx.sheet : ctx.wb.sheetByName(node.sheet);
      return sheet ? new RefVal(sheet, node.r1, node.c1, node.r2, node.c2) : E.REF;
    }
    case 'bin': {
      if (node.op === ':') {
        const a = ev(node.l, ctx), b = ev(node.r, ctx);
        if (a instanceof FErr) return a;
        if (b instanceof FErr) return b;
        if (!(a instanceof RefVal) || !(b instanceof RefVal) || a.sheet !== b.sheet) return E.REF;
        return new RefVal(a.sheet, Math.min(a.r1, b.r1), Math.min(a.c1, b.c1), Math.max(a.r2, b.r2), Math.max(a.c2, b.c2));
      }
      const a = ev(node.l, ctx), b = ev(node.r, ctx);
      if (typeof a === 'number' && typeof b === 'number') return arith2(node.op, a, b);
      return binary(node.op, a, b);
    }
    case 'un': return node.op === '-' ? unary((n) => -n, ev(node.x, ctx)) : deref(ev(node.x, ctx));
    case 'pct': return unary((n) => n / 100, ev(node.x, ctx));
    case 'paren': return ev(node.x, ctx);
    case 'call': {
      const fn = FUNCS.get(node.name);
      if (!fn) {
        // a name defined by LET that holds a reference cannot be called; anything else is unknown
        return E.NAME;
      }
      const n = node.args.length;
      if (n < fn.min || n > fn.max) return n === 1 && node.args[0].t === 'empty' && fn.min === 0 ? fn.f([], ctx, ev) : E.NA_ARGS;
      if (fn.lazy) return fn.f(node.args, ctx, ev);
      const args = new Array(n);
      for (let i = 0; i < n; i++) args[i] = node.args[i].t === 'empty' ? null : ev(node.args[i], ctx);
      return fn.f(args, ctx);
    }
    case 'name': {
      if (ctx.scope && node.sheet === null) { const key = node.v.toLowerCase(); for (let s = ctx.scope; s; s = s.up) if (s.name === key) return s.value; }
      return ctx.wb.evalName(node.v, node.sheet, ctx);
    }
    case 'arr': return FArr.from2D(node.rows);
    case 'spill': {
      const x = ev(node.x, ctx);
      if (x instanceof FErr) return x;
      if (!(x instanceof RefVal) || !x.single) return E.REF;
      const g = ctx.wb.spillRange(x.sheet, x.r1, x.c1);
      return g ? new RefVal(x.sheet, g.r1, g.c1, g.r2, g.c2) : x;
    }
    case 'empty': return null;
    default: return E.VALUE;
  }
}
E.NA_ARGS = E.VALUE; // a wrong number of arguments shows as #VALUE!
function arith2(op, a, b) {
  switch (op) {
    case '+': case '-': case '*': case '/': case '^': return arith(op, a, b);
    case '&': return numberText(a) + numberText(b);
    case '=': return approxEq(a, b);
    case '<>': return !approxEq(a, b);
    case '<': return a < b && !approxEq(a, b);
    case '<=': return a <= b || approxEq(a, b);
    case '>': return a > b && !approxEq(a, b);
    default: return a >= b || approxEq(a, b);
  }
}

/** The value a cell ends up with: references are looked up and an empty result counts as 0. */
export function finish(v) {
  if (v instanceof RefVal) v = v.single ? v.sheet.wb.valueAt(v.sheet, v.r1, v.c1) : arr(v);
  if (v instanceof FArr) {
    if (v.rows === 1 && v.cols === 1) v = v.data[0];
    else if (v.rows === 0 || v.cols === 0) return E.CALC;
    else return v;
  }
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number' && !Number.isFinite(v)) return E.NUM;
  return v;
}

export { MAX_ROWS, MAX_COLS };
