// Functions: text.
import { S, R, num, int, str, bool, first, arr, flat, wildcardRegex, hasWildcard } from './eval.js';
import { E, FErr, FArr, RefVal, textToNumber } from './values.js';
import { formatValue } from './numfmt.js';
import { roundTo } from './fn-math.js';

const count = (n) => { n = int(n); if (n < 0) throw E.VALUE; return n; };
const MAX_TEXT = 32767;
const limit = (s) => { if (s.length > MAX_TEXT) throw E.VALUE; return s; };

S('LEN', 1, 1, ([t]) => str(t).length);
S('LOWER', 1, 1, ([t]) => str(t).toLowerCase());
S('UPPER', 1, 1, ([t]) => str(t).toUpperCase());
S('PROPER', 1, 1, ([t]) => str(t).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()));
S('TRIM', 1, 1, ([t]) => str(t).replace(/^ +| +$/g, '').replace(/ {2,}/g, ' '));
S('CLEAN', 1, 1, ([t]) => str(t).replace(/[\x00-\x1f]/g, ''));
S('LEFT', 1, 2, ([t, n]) => str(t).slice(0, n === undefined ? 1 : count(n)));
S('RIGHT', 1, 2, ([t, n]) => { const s = str(t); n = n === undefined ? 1 : count(n); return n === 0 ? '' : s.slice(-n); });
S('MID', 3, 3, ([t, start, n]) => { start = int(start); n = count(n); if (start < 1) throw E.VALUE; return str(t).substr(start - 1, n); });
S('REPT', 2, 2, ([t, n]) => { const s = str(t); n = count(n); if (s.length * n > MAX_TEXT) throw E.VALUE; return s.repeat(n); });
S('EXACT', 2, 2, ([a, b]) => str(a) === str(b));
S('CONCATENATE', 1, 255, (args) => limit(args.map(str).join('')));
R('CONCAT', 1, 255, (args) => limit(flat(args).map((v) => { if (v instanceof FErr) throw v; return str(v); }).join('')));
R('TEXTJOIN', 3, 255, ([delim, skip, ...rest]) => {
  const d = flat([delim]).map(str), ignore = bool(first(skip));
  const parts = flat(rest).map((v) => { if (v instanceof FErr) throw v; return str(v); }).filter((s) => !ignore || s !== '');
  let out = '';
  parts.forEach((p, i) => { out += (i ? d[(i - 1) % d.length] : '') + p; });
  return limit(out);
});
S('FIND', 2, 3, ([what, within, start]) => {
  const w = str(within), f = str(what);
  start = start === undefined ? 1 : int(start);
  if (start < 1 || start > w.length + 1) throw E.VALUE;
  const i = w.indexOf(f, start - 1);
  if (i < 0) throw E.VALUE;
  return i + 1;
});
S('SEARCH', 2, 3, ([what, within, start]) => {
  const w = str(within), f = str(what);
  start = start === undefined ? 1 : int(start);
  if (start < 1 || start > w.length + 1) throw E.VALUE;
  if (!hasWildcard(f) && !f.includes('~')) { const i = w.toLowerCase().indexOf(f.toLowerCase(), start - 1); if (i < 0) throw E.VALUE; return i + 1; }
  const re = new RegExp(wildcardRegex(f).source.slice(1, -1), 'i');
  const m = re.exec(w.slice(start - 1));
  if (!m) throw E.VALUE;
  return start + m.index;
});
S('REPLACE', 4, 4, ([t, start, n, by]) => { const s = str(t); start = int(start); n = count(n); if (start < 1) throw E.VALUE; return limit(s.slice(0, start - 1) + str(by) + s.slice(start - 1 + n)); });
S('SUBSTITUTE', 3, 4, ([t, old, by, which]) => {
  const s = str(t), o = str(old), b = str(by);
  if (o === '') return s;
  if (which === undefined) return limit(s.split(o).join(b));
  const k = int(which);
  if (k < 1) throw E.VALUE;
  let i = -1;
  for (let c = 0; c < k; c++) { i = s.indexOf(o, i + (c ? o.length : 1)); if (i < 0) return s; }
  return limit(s.slice(0, i) + b + s.slice(i + o.length));
});
S('CHAR', 1, 1, ([n]) => { n = int(n); if (n < 1 || n > 255) throw E.VALUE; return String.fromCharCode(n); });
S('UNICHAR', 1, 1, ([n]) => { n = int(n); if (n < 1 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) throw E.VALUE; return String.fromCodePoint(n); });
S('CODE', 1, 1, ([t]) => { const s = str(t); if (!s) throw E.VALUE; return s.charCodeAt(0); });
S('UNICODE', 1, 1, ([t]) => { const s = str(t); if (!s) throw E.VALUE; return s.codePointAt(0); });
S('T', 1, 1, ([v]) => (typeof v === 'string' ? v : ''));
S('N', 1, 1, ([v]) => (typeof v === 'number' ? v : v === true ? 1 : 0));
S('VALUE', 1, 1, ([t]) => { if (typeof t === 'number') return t; if (typeof t === 'boolean' || t === null) throw E.VALUE; const n = textToNumber(str(t)); if (n === null) throw E.VALUE; return n; });
S('NUMBERVALUE', 1, 3, ([t, dec, grp]) => {
  if (typeof t === 'number') return t;
  const d = dec === undefined ? '.' : str(dec)[0], g = grp === undefined ? (d === ',' ? '.' : ',') : str(grp)[0];
  if (!d || d === g) throw E.VALUE;
  let s = str(t).replace(/\s+/g, '');
  if (s === '') return 0;
  let pct = 0;
  while (s.endsWith('%')) { pct++; s = s.slice(0, -1); }
  const parts = s.split(d);
  if (parts.length > 2 || (parts[1] && parts[1].includes(g))) throw E.VALUE;
  const text = parts[0].split(g).join('') + (parts.length === 2 ? `.${parts[1]}` : '');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)) throw E.VALUE;
  return Number(text) / 100 ** pct;
});
S('TEXT', 2, 2, ([v, f]) => {
  const code = str(f);
  if (typeof v === 'string') { const n = textToNumber(v); if (n === null) return formatValue(v, code).text; v = n; }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return formatValue(v === null ? 0 : v, code || 'General').text;
});
S('FIXED', 1, 3, ([n, d, noCommas]) => {
  d = d === undefined ? 2 : int(d);
  if (d > 127) throw E.VALUE;
  const x = roundTo(num(n), d);
  const places = Math.max(0, d);
  return formatValue(x, `${noCommas !== undefined && bool(noCommas) ? '0' : '#,##0'}${places ? `.${'0'.repeat(places)}` : ''}`).text;
});
S('DOLLAR', 1, 2, ([n, d]) => {
  d = d === undefined ? 2 : int(d);
  const x = roundTo(num(n), d), places = Math.max(0, d);
  const body = `$#,##0${places ? `.${'0'.repeat(places)}` : ''}`;
  return formatValue(x, `${body};(${body})`).text;
});

function findDelims(text, delims, ci) {
  // every place a delimiter occurs: [{ at, len }], left to right, not overlapping
  const hay = ci ? text.toLowerCase() : text;
  const ds = delims.map((d) => (ci ? d.toLowerCase() : d)).filter((d) => d !== '');
  const out = [];
  let i = 0;
  while (i < hay.length) {
    let hit = null;
    for (const d of ds) if (hay.startsWith(d, i) && (!hit || d.length > hit.length)) hit = d;
    if (hit) { out.push({ at: i, len: hit.length }); i += hit.length; } else i++;
  }
  return out;
}
function beforeAfter(after) {
  return ([t, delim, inst, mode, matchEnd, notFound]) => {
    const text = str(first(t));
    const delims = flat([delim]).map(str);
    const k = inst === undefined || inst === null ? 1 : int(first(inst));
    const ci = mode !== undefined && mode !== null && int(first(mode)) === 1;
    const end = matchEnd !== undefined && matchEnd !== null && int(first(matchEnd)) === 1;
    if (k === 0) throw E.VALUE;
    if (delims.some((d) => d === '')) return after ? (k > 0 ? text : '') : k > 0 ? '' : text;
    const hits = findDelims(text, delims, ci);
    const n = Math.abs(k);
    let hit;
    if (n <= hits.length) hit = k > 0 ? hits[n - 1] : hits[hits.length - n];
    else if (end && n === hits.length + 1) hit = k > 0 ? { at: text.length, len: 0 } : { at: 0, len: 0 };
    else { if (notFound !== undefined) return first(notFound); throw E.NA; }
    return after ? text.slice(hit.at + hit.len) : text.slice(0, hit.at);
  };
}
R('TEXTBEFORE', 2, 6, beforeAfter(false));
R('TEXTAFTER', 2, 6, beforeAfter(true));
R('TEXTSPLIT', 2, 6, ([t, colDelim, rowDelim, ignoreEmpty, mode, padWith]) => {
  const text = str(first(t));
  const ci = mode !== undefined && mode !== null && int(first(mode)) === 1;
  const skip = ignoreEmpty !== undefined && ignoreEmpty !== null && bool(first(ignoreEmpty));
  const pad = padWith === undefined ? E.NA : first(padWith);
  const split = (s, delims) => {
    if (!delims.length) return [s];
    const hits = findDelims(s, delims, ci), out = [];
    let last = 0;
    for (const h of hits) { out.push(s.slice(last, h.at)); last = h.at + h.len; }
    out.push(s.slice(last));
    return skip ? out.filter((p) => p !== '') : out;
  };
  const cd = colDelim === null || colDelim === undefined ? [] : flat([colDelim]).map(str);
  const rd = rowDelim === null || rowDelim === undefined ? [] : flat([rowDelim]).map(str);
  const rows = split(text, rd).map((r) => split(r, cd));
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length), 1);
  return FArr.from2D(rows.map((r) => { const o = r.slice(); while (o.length < width) o.push(pad); return o; }));
});
const strictText = (v) => (v instanceof FErr ? v.code : typeof v === 'string' ? `"${v}"` : str(v));
R('ARRAYTOTEXT', 1, 2, ([a, format]) => {
  if (a instanceof FErr) throw a;
  if (!(format === undefined || format === null) && num(first(format)) === 1) { const m = arr(a); const rows = []; for (let r = 0; r < m.rows; r++) rows.push(m.row(r).map(strictText).join(',')); return `{${rows.join(';')}}`; }
  return flat([a]).map((v) => (v instanceof FErr ? v.code : str(v))).join(', ');
});
S('VALUETOTEXT', 1, 2, ([v, format]) => (format !== undefined && format !== null && num(format) === 1 ? strictText(v) : str(v)));
export { RefVal, arr };
