// Formulas as text: splitting them into tokens, building a tree, and rewriting the
// cell references in them when cells are copied, moved, inserted or deleted.
import { MAX_ROWS, MAX_COLS, colIndex, colName, quoteSheet } from './refs.js';
import { E, errFromCode } from './values.js';

export class FormulaError extends Error {}

const RE_WS = /\s+/y;
const RE_NUM = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const RE_ERR = /#(?:DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!|SPILL!|CALC!|CIRC!)/iy;
const RE_SHEET = /(?:'((?:[^']|'')+)'|([A-Za-z_¡-￿][\w.¡-￿]*))!/y;
const RE_CELLS = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?::(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7}))?(?![\w.¡-￿(])/y;
const RE_COLS = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![\w.¡-￿(])/y;
const RE_ROWS = /(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![\w.])/y;
const RE_IDENT = /[A-Za-z_\\¡-￿][\w.?\\¡-￿]*/y;
const RE_OP = /<=|>=|<>|[-+*/^&=<>%:#@]/y;

const at = (re, s, i) => { re.lastIndex = i; return re.exec(s); };
const okCol = (c) => c >= 0 && c < MAX_COLS;
const okRow = (r) => r >= 0 && r < MAX_ROWS;

/**
 * Split a formula (without the leading "=") into tokens.
 * A reference token carries: sheet (or null), r1 c1 r2 c2 (0-based), which parts are absolute
 * (a1r a1c a2r a2c), and kind: 'cell', 'range', 'cols' or 'rows'.
 */
export function tokenize(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    let m;
    if ((m = at(RE_WS, src, i))) { i = RE_WS.lastIndex; continue; }
    const ch = src[i];
    if (ch === '"') {
      let j = i + 1, s = '';
      for (;;) {
        if (j >= n) throw new FormulaError('A text in quotes is not closed.');
        if (src[j] === '"') { if (src[j + 1] === '"') { s += '"'; j += 2; continue; } break; }
        s += src[j++];
      }
      out.push({ t: 'str', v: s, s: i, e: j + 1 });
      i = j + 1;
      continue;
    }
    if (ch === '(') { out.push({ t: '(', s: i, e: ++i }); continue; }
    if (ch === ')') { out.push({ t: ')', s: i, e: ++i }); continue; }
    if (ch === ',') { out.push({ t: ',', s: i, e: ++i }); continue; }
    if (ch === ';') { out.push({ t: ';', s: i, e: ++i }); continue; }
    if (ch === '{') { out.push({ t: '{', s: i, e: ++i }); continue; }
    if (ch === '}') { out.push({ t: '}', s: i, e: ++i }); continue; }
    if (ch === '[') throw new FormulaError('References to tables and other workbooks are not supported.');
    if ((m = at(RE_ERR, src, i))) { out.push({ t: 'err', v: errFromCode(m[0]), s: i, e: (i = RE_ERR.lastIndex) }); continue; }

    // a reference, with or without a sheet name in front
    let j = i, sheet = null;
    if ((m = at(RE_SHEET, src, i))) { sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2]; j = RE_SHEET.lastIndex; }
    if (sheet !== null && (m = at(RE_ERR, src, j)) && m[0].toUpperCase() === '#REF!') { out.push({ t: 'err', v: E.REF, s: i, e: (i = RE_ERR.lastIndex) }); continue; }
    if ((m = at(RE_CELLS, src, j))) {
      const c1 = colIndex(m[2]), r1 = Number(m[4]) - 1;
      if (okCol(c1) && okRow(r1)) {
        if (m[6] === undefined) {
          out.push({ t: 'ref', kind: 'cell', sheet, r1, c1, r2: r1, c2: c1, a1c: !!m[1], a1r: !!m[3], a2c: !!m[1], a2r: !!m[3], s: i, e: (i = RE_CELLS.lastIndex) });
          continue;
        }
        const c2 = colIndex(m[6]), r2 = Number(m[8]) - 1;
        if (okCol(c2) && okRow(r2)) {
          out.push({ t: 'ref', kind: 'range', sheet, r1, c1, r2, c2, a1c: !!m[1], a1r: !!m[3], a2c: !!m[5], a2r: !!m[7], s: i, e: (i = RE_CELLS.lastIndex) });
          continue;
        }
      }
    }
    if ((m = at(RE_COLS, src, j))) {
      const c1 = colIndex(m[2]), c2 = colIndex(m[4]);
      if (okCol(c1) && okCol(c2)) {
        out.push({ t: 'ref', kind: 'cols', sheet, r1: 0, c1, r2: MAX_ROWS - 1, c2, a1c: !!m[1], a2c: !!m[3], a1r: true, a2r: true, s: i, e: (i = RE_COLS.lastIndex) });
        continue;
      }
    }
    if ((m = at(RE_ROWS, src, j))) {
      const r1 = Number(m[2]) - 1, r2 = Number(m[4]) - 1;
      if (okRow(r1) && okRow(r2)) {
        out.push({ t: 'ref', kind: 'rows', sheet, r1, c1: 0, r2, c2: MAX_COLS - 1, a1r: !!m[1], a2r: !!m[3], a1c: true, a2c: true, s: i, e: (i = RE_ROWS.lastIndex) });
        continue;
      }
    }
    if (sheet !== null) {
      // "Sheet!name": a name that belongs to one sheet
      if ((m = at(RE_IDENT, src, j))) { out.push({ t: 'name', v: m[0], sheet, s: i, e: (i = RE_IDENT.lastIndex) }); continue; }
      throw new FormulaError('There is no cell reference after the sheet name.');
    }
    if ((m = at(RE_NUM, src, i))) { out.push({ t: 'num', v: Number(m[0]), s: i, e: (i = RE_NUM.lastIndex) }); continue; }
    if ((m = at(RE_IDENT, src, i))) {
      let k = RE_IDENT.lastIndex;
      const end = k;
      while (k < n && /\s/.test(src[k])) k++;
      const raw = m[0];
      if (src[k] === '(') {
        out.push({ t: 'func', v: raw.replace(/^(_xlfn\.|_xlws\.)+/i, '').toUpperCase(), s: i, e: k + 1 });
        i = k + 1;
      } else {
        const up = raw.toUpperCase();
        if (up === 'TRUE' || up === 'FALSE') out.push({ t: 'bool', v: up === 'TRUE', s: i, e: end });
        else out.push({ t: 'name', v: raw.replace(/^_xlpm\./i, ''), sheet: null, s: i, e: end });
        i = end;
      }
      continue;
    }
    if ((m = at(RE_OP, src, i))) { out.push({ t: 'op', v: m[0], s: i, e: (i = RE_OP.lastIndex) }); continue; }
    throw new FormulaError(`The character "${ch}" is not expected here.`);
  }
  return out;
}

// ---- parser -----------------------------------------------------------------------
const CMP = new Set(['=', '<>', '<', '>', '<=', '>=']);

/** Build the tree for a formula (without the leading "="). Throws FormulaError when it cannot be read. */
export function parseFormula(src) {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => { const t = toks[p]; return t && t.t === 'op' && t.v === v; };
  const expect = (type) => {
    const t = toks[p];
    if (!t || t.t !== type) throw new FormulaError(type === ')' ? 'A closing bracket ")" is missing.' : `"${type}" is missing.`);
    p++;
    return t;
  };

  function comparison() {
    let l = concat();
    for (let t = peek(); t && t.t === 'op' && CMP.has(t.v); t = peek()) { p++; l = { t: 'bin', op: t.v, l, r: concat() }; }
    return l;
  }
  function concat() {
    let l = additive();
    while (isOp('&')) { p++; l = { t: 'bin', op: '&', l, r: additive() }; }
    return l;
  }
  function additive() {
    let l = mult();
    for (let t = peek(); t && t.t === 'op' && (t.v === '+' || t.v === '-'); t = peek()) { p++; l = { t: 'bin', op: t.v, l, r: mult() }; }
    return l;
  }
  function mult() {
    let l = power();
    for (let t = peek(); t && t.t === 'op' && (t.v === '*' || t.v === '/'); t = peek()) { p++; l = { t: 'bin', op: t.v, l, r: power() }; }
    return l;
  }
  function power() {
    let l = unary();
    while (isOp('^')) { p++; l = { t: 'bin', op: '^', l, r: unary() }; }
    return l;
  }
  function unary() {
    const t = peek();
    if (t && t.t === 'op' && (t.v === '-' || t.v === '+' || t.v === '@')) { p++; const x = unary(); return t.v === '-' ? { t: 'un', op: '-', x } : t.v === '+' ? { t: 'un', op: '+', x } : x; }
    return postfix();
  }
  function postfix() {
    let x = range();
    while (isOp('%')) { p++; x = { t: 'pct', x }; }
    return x;
  }
  function range() {
    let l = primary();
    for (;;) {
      if (isOp(':')) { p++; l = { t: 'bin', op: ':', l, r: primary() }; }
      else if (isOp('#')) { p++; l = { t: 'spill', x: l }; }
      else return l;
    }
  }
  function primary() {
    const t = toks[p++];
    if (!t) throw new FormulaError('The formula is not complete.');
    switch (t.t) {
      case 'num': return { t: 'num', v: t.v };
      case 'str': return { t: 'str', v: t.v };
      case 'bool': return { t: 'bool', v: t.v };
      case 'err': return { t: 'err', v: t.v };
      case 'ref': return t.kind === 'cell'
        ? { t: 'ref', sheet: t.sheet, r: t.r1, c: t.c1 }
        : { t: 'range', sheet: t.sheet, r1: Math.min(t.r1, t.r2), c1: Math.min(t.c1, t.c2), r2: Math.max(t.r1, t.r2), c2: Math.max(t.c1, t.c2) };
      case 'name': return { t: 'name', v: t.v, sheet: t.sheet };
      case 'func': {
        const args = [];
        if (peek() && peek().t === ')') { p++; return { t: 'call', name: t.v, args }; }
        for (;;) {
          const nx = peek();
          if (nx && (nx.t === ',' || nx.t === ')')) args.push({ t: 'empty' });
          else args.push(comparison());
          const sep = toks[p++];
          if (!sep) throw new FormulaError('A closing bracket ")" is missing.');
          if (sep.t === ')') break;
          if (sep.t !== ',') throw new FormulaError('A comma or a closing bracket is expected.');
        }
        return { t: 'call', name: t.v, args };
      }
      case '(': { const x = comparison(); expect(')'); return { t: 'paren', x }; }
      case '{': {
        const rows = [[]];
        for (;;) {
          let sign = 1;
          let c = toks[p++];
          if (c && c.t === 'op' && (c.v === '-' || c.v === '+')) { if (c.v === '-') sign = -1; c = toks[p++]; }
          if (!c) throw new FormulaError('A closing "}" is missing.');
          if (c.t === 'num') rows[rows.length - 1].push(sign * c.v);
          else if (sign === 1 && (c.t === 'str' || c.t === 'bool' || c.t === 'err')) rows[rows.length - 1].push(c.v);
          else throw new FormulaError('Only numbers, texts, TRUE and FALSE can be written between { and }.');
          const sep = toks[p++];
          if (!sep) throw new FormulaError('A closing "}" is missing.');
          if (sep.t === '}') break;
          if (sep.t === ';') rows.push([]);
          else if (sep.t !== ',') throw new FormulaError('A comma, a semicolon or "}" is expected.');
        }
        if (rows.some((r) => r.length !== rows[0].length)) throw new FormulaError('Every row between { and } needs the same number of values.');
        return { t: 'arr', rows };
      }
      default: throw new FormulaError(t.t === 'op' ? `"${t.v}" is not expected here.` : `"${t.t}" is not expected here.`);
    }
  }

  if (!toks.length) throw new FormulaError('The formula is empty.');
  const tree = comparison();
  if (p < toks.length) throw new FormulaError(toks[p].t === ')' ? 'There is a closing bracket too many.' : 'The formula cannot be read from here: ' + src.slice(toks[p].s, toks[p].s + 12));
  return tree;
}

// ---- rewriting references ---------------------------------------------------------------
const cellText = (r, c, ar, ac) => `${ac ? '$' : ''}${colName(c)}${ar ? '$' : ''}${r + 1}`;
function refText(t) {
  const pre = t.sheet !== null ? `${quoteSheet(t.sheet)}!` : '';
  if (t.kind === 'cell') return pre + cellText(t.r1, t.c1, t.a1r, t.a1c);
  if (t.kind === 'range') return `${pre}${cellText(t.r1, t.c1, t.a1r, t.a1c)}:${cellText(t.r2, t.c2, t.a2r, t.a2c)}`;
  if (t.kind === 'cols') return `${pre}${t.a1c ? '$' : ''}${colName(t.c1)}:${t.a2c ? '$' : ''}${colName(t.c2)}`;
  return `${pre}${t.a1r ? '$' : ''}${t.r1 + 1}:${t.a2r ? '$' : ''}${t.r2 + 1}`;
}

/** Rewrite every reference token with `fn(token)`, which returns new text, or null to leave it as it is. */
function rewrite(src, fn) {
  let toks;
  try { toks = tokenize(src); } catch { return src; }
  let out = '', last = 0, changed = false;
  for (const t of toks) {
    if (t.t !== 'ref') continue;
    const text = fn(t);
    if (text == null) continue;
    out += src.slice(last, t.s) + text;
    last = t.e;
    changed = true;
  }
  return changed ? out + src.slice(last) : src;
}

/** The formula as it reads once it is entered: function names, TRUE, FALSE and cell references in capitals. */
export function tidyFormula(src) {
  let tokens;
  try { tokens = tokenize(src); } catch { return src; }
  let out = '', last = 0;
  for (const t of tokens) {
    let text = null;
    if (t.t === 'func') text = src.slice(t.s, t.e).endsWith('(') ? `${t.v}(` : src.slice(t.s, t.e).toUpperCase();
    else if (t.t === 'bool') text = t.v ? 'TRUE' : 'FALSE';
    else if (t.t === 'ref') text = refText(t);
    if (text !== null) { out += src.slice(last, t.s) + text; last = t.e; }
  }
  return out + src.slice(last);
}

/** The formula as it reads after being copied `dr` rows down and `dc` columns right. */
export function shiftFormula(src, dr, dc) {
  if (!dr && !dc) return src;
  return rewrite(src, (t) => {
    const n = { ...t };
    if (!t.a1r) n.r1 += dr;
    if (!t.a2r) n.r2 += dr;
    if (!t.a1c) n.c1 += dc;
    if (!t.a2c) n.c2 += dc;
    if (t.kind === 'cell') { n.r2 = n.r1; n.c2 = n.c1; }
    if (!okRow(n.r1) || !okRow(n.r2) || !okCol(n.c1) || !okCol(n.c2)) return (t.sheet !== null ? `${quoteSheet(t.sheet)}!` : '') + '#REF!';
    return refText(n);
  });
}

/**
 * The formula as it reads after rows or columns were inserted or deleted.
 * op: { type: 'insRows' | 'delRows' | 'insCols' | 'delCols', sheet, at, n }; `ownSheet` is the sheet the formula is on.
 * Sheet names are compared without regard to case.
 */
export function adjustFormula(src, op, ownSheet) {
  const target = op.sheet.toLowerCase();
  const rows = op.type === 'insRows' || op.type === 'delRows';
  const ins = op.type === 'insRows' || op.type === 'insCols';
  const { at: pos, n: count } = op;
  const max = rows ? MAX_ROWS : MAX_COLS;
  return rewrite(src, (t) => {
    if ((t.sheet !== null ? t.sheet : ownSheet).toLowerCase() !== target) return null;
    if (rows ? t.kind === 'cols' : t.kind === 'rows') return null;
    let a = rows ? t.r1 : t.c1, b = rows ? t.r2 : t.c2;
    const swapped = a > b;
    if (swapped) [a, b] = [b, a];
    const dead = () => (t.sheet !== null ? `${quoteSheet(t.sheet)}!` : '') + '#REF!';
    if (ins) {
      if (b < pos) return null;
      if (a >= pos) a += count;
      b += count;
      if (b >= max) { if (a >= max) return dead(); b = max - 1; }
    } else {
      const end = pos + count; // first index after the deleted block
      if (b < pos) return null;
      if (a >= pos && b < end) return dead();
      a = a >= end ? a - count : a >= pos ? pos : a;
      b = b >= end ? b - count : pos - 1;
    }
    const n = { ...t };
    if (swapped) [a, b] = [b, a];
    if (rows) { n.r1 = a; n.r2 = b; } else { n.c1 = a; n.c2 = b; }
    return refText(n);
  });
}

/** The formula after a sheet was renamed. */
export function renameSheetInFormula(src, oldName, newName) {
  const old = oldName.toLowerCase();
  return rewrite(src, (t) => (t.sheet !== null && t.sheet.toLowerCase() === old ? refText({ ...t, sheet: newName }) : null));
}

/** The formula after its own cell was moved to another sheet: plain references keep pointing at the old sheet. */
export function qualifyFormula(src, sheetName) {
  return rewrite(src, (t) => (t.sheet === null ? refText({ ...t, sheet: sheetName }) : null));
}

/**
 * The formula after the block `from` (on sheet `sheet`) was moved by dr rows and dc columns:
 * references that pointed wholly inside the block follow it.
 */
export function moveRefsInFormula(src, sheet, from, dr, dc, ownSheet) {
  const target = sheet.toLowerCase();
  return rewrite(src, (t) => {
    if ((t.sheet !== null ? t.sheet : ownSheet).toLowerCase() !== target) return null;
    const r1 = Math.min(t.r1, t.r2), r2 = Math.max(t.r1, t.r2), c1 = Math.min(t.c1, t.c2), c2 = Math.max(t.c1, t.c2);
    if (r1 < from.r1 || r2 > from.r2 || c1 < from.c1 || c2 > from.c2) return null;
    const n = { ...t, r1: t.r1 + dr, r2: t.r2 + dr, c1: t.c1 + dc, c2: t.c2 + dc };
    if (!okRow(n.r1) || !okRow(n.r2) || !okCol(n.c1) || !okCol(n.c2)) return (t.sheet !== null ? `${quoteSheet(t.sheet)}!` : '') + '#REF!';
    return refText(n);
  });
}

/** Every reference in a formula, for colouring them while editing: [{ s, e, sheet, r1, c1, r2, c2 }]. */
export function formulaRefs(src) {
  try { return tokenize(src).filter((t) => t.t === 'ref').map((t) => ({ s: t.s, e: t.e, sheet: t.sheet, r1: Math.min(t.r1, t.r2), c1: Math.min(t.c1, t.c2), r2: Math.max(t.r1, t.r2), c2: Math.max(t.c1, t.c2) })); } catch { return []; }
}

/** Switch a reference between A1, $A$1, A$1 and $A1 (the F4 key). Returns the new text for one reference. */
export function cycleAbsolute(refStr) {
  let toks;
  try { toks = tokenize(refStr); } catch { return refStr; }
  if (toks.length !== 1 || toks[0].t !== 'ref') return refStr;
  const t = toks[0];
  const state = (t.a1r ? 2 : 0) + (t.a1c ? 1 : 0); // 0 none, 3 both, 2 row, 1 col
  const next = { 0: 3, 3: 2, 2: 1, 1: 0 }[state];
  const ar = !!(next & 2), ac = !!(next & 1);
  const n = { ...t };
  if (t.kind !== 'cols') { n.a1r = ar; n.a2r = ar; }
  if (t.kind !== 'rows') { n.a1c = ac; n.a2c = ac; }
  return refText(n);
}

/** Names of functions that newer versions of Excel need a prefix for inside the file. */
const XLFN = new Set(`ACOT ACOTH AGGREGATE ARABIC BASE BETA.DIST BETA.INV BINOM.DIST BINOM.DIST.RANGE BINOM.INV BITAND BITLSHIFT BITOR BITRSHIFT BITXOR
CEILING.MATH CEILING.PRECISE CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST COMBINA CONCAT CONFIDENCE.NORM CONFIDENCE.T COT COTH
COVARIANCE.P COVARIANCE.S CSC CSCH DAYS DECIMAL ERF.PRECISE ERFC.PRECISE EXPON.DIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FLOOR.MATH FLOOR.PRECISE
FORECAST.LINEAR FORMULATEXT GAMMA GAMMA.DIST GAMMA.INV GAMMALN.PRECISE GAUSS HYPGEOM.DIST IFNA IFS ISFORMULA ISO.CEILING ISOWEEKNUM LET
LOGNORM.DIST LOGNORM.INV MAXIFS MINIFS MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV
NUMBERVALUE PDURATION PERCENTILE.EXC PERCENTILE.INC PERCENTRANK.EXC PERCENTRANK.INC PERMUTATIONA PHI POISSON.DIST QUARTILE.EXC QUARTILE.INC
RANDARRAY RANK.AVG RANK.EQ RRI SEC SECH SEQUENCE SHEET SHEETS SKEW.P SORTBY STDEV.P STDEV.S SWITCH T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST
TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT UNICHAR UNICODE UNIQUE VAR.P VAR.S WEIBULL.DIST XLOOKUP XMATCH XOR Z.TEST
VSTACK HSTACK TAKE DROP CHOOSECOLS CHOOSEROWS TOCOL TOROW EXPAND WRAPROWS WRAPCOLS ARRAYTOTEXT VALUETOTEXT`.split(/\s+/));
const XLWS = new Set(['FILTER', 'SORT']);

/** The formula as it has to be written into an .xlsx file (newer functions get their "_xlfn." prefix). */
export function formulaForFile(src) {
  let toks;
  try { toks = tokenize(src); } catch { return src; }
  let out = '', last = 0;
  const letNames = new Set();
  toks.forEach((t, i) => {
    if (t.t === 'func' && t.v === 'LET') {
      // the names defined by LET are written with their own prefix
      let depth = 0, arg = 0;
      for (let k = i + 1; k < toks.length; k++) {
        const x = toks[k];
        if (x.t === '(' || x.t === 'func') depth++;
        else if (x.t === ')') { if (depth === 0) break; depth--; }
        else if (x.t === ',' && depth === 0) arg++;
        else if (x.t === 'name' && depth === 0 && arg % 2 === 0 && toks[k + 1] && toks[k + 1].t === ',') letNames.add(x.v.toLowerCase());
      }
    }
  });
  for (const t of toks) {
    if (t.t === 'func') {
      const raw = src.slice(t.s, t.e);
      if (/^_xl/i.test(raw)) continue;
      const pre = XLFN.has(t.v) ? '_xlfn.' : XLWS.has(t.v) ? '_xlfn._xlws.' : '';
      if (!pre) continue;
      out += src.slice(last, t.s) + pre + raw;
      last = t.e;
    } else if (t.t === 'name' && t.sheet === null && letNames.has(t.v.toLowerCase()) && !/^_xlpm\./i.test(src.slice(t.s, t.e))) {
      out += src.slice(last, t.s) + '_xlpm.' + src.slice(t.s, t.e);
      last = t.e;
    }
  }
  return out + src.slice(last);
}
/** The formula as read from an .xlsx file, without the prefixes. */
export const formulaFromFile = (src) => (src.includes('_xl') ? src.split('"').map((part, i) => (i % 2 ? part : part.replace(/_xlfn\.|_xlws\.|_xlpm\./gi, ''))).join('"') : src);
