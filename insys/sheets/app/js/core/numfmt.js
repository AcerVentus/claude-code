// Number formats: turning a value and a format code such as "#,##0.00" or "d mmm yyyy"
// into the text shown in a cell. The codes are the ones Excel uses.
import { serialToYmd, serialWeekday, MONTHS, DAYS, MAX_SERIAL, isErr } from './values.js';

export const BUILTIN_FORMATS = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)',
  41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)', 42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', 44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};

const COLORS = { black: '#000000', blue: '#0000ff', cyan: '#00a0b0', green: '#008000', magenta: '#c000c0', red: '#e00000', white: '#ffffff', yellow: '#b09000' };

/** A positive number with exactly `nd` decimals, rounded the way people expect (1.005 to 2 places is 1.01). */
export function roundFixed(a, nd) {
  if (!Number.isFinite(a)) return String(a);
  if (nd > 20) nd = 20;
  const s = String(Number(a.toPrecision(15)));
  if (s.includes('e')) return a.toFixed(nd);
  const r = Number(`${Math.round(Number(`${s}e${nd}`))}e-${nd}`);
  return (Number.isFinite(r) ? r : a).toFixed(nd);
}

/** The "General" look of a number: as many digits as fit in about 11 characters. */
export function formatGeneral(v, maxChars = 11) {
  if (v === 0) return '0';
  if (!Number.isFinite(v)) return String(v);
  const a = Math.abs(v), sign = v < 0 ? '-' : '';
  const sci = () => {
    let [m, e] = a.toExponential(Math.max(0, Math.min(5, maxChars - 6))).split('e');
    if (m.includes('.')) m = m.replace(/0+$/, '').replace(/\.$/, '');
    const en = Number(e);
    return `${sign}${m}E${en < 0 ? '-' : '+'}${String(Math.abs(en)).padStart(2, '0')}`;
  };
  if (a >= 10 ** Math.min(maxChars, 11)) return sci();
  const intDigits = a >= 1 ? Math.floor(Math.log10(a)) + 1 : 1;
  const decimals = Math.max(0, Math.min(maxChars - 1 - intDigits, 15));
  let s = roundFixed(a, decimals);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (a < 1e-4 && Math.abs(Number(s) - a) > a * 1e-9) return sci();
  if (s === '0') return sci();
  return sign + s;
}

// ---- reading a format code -------------------------------------------------------------
function splitSections(code) {
  const out = [];
  let cur = '', i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '"') { const j = code.indexOf('"', i + 1); const e = j < 0 ? code.length : j + 1; cur += code.slice(i, e); i = e; continue; }
    if (ch === '[') { const j = code.indexOf(']', i + 1); const e = j < 0 ? code.length : j + 1; cur += code.slice(i, e); i = e; continue; }
    if (ch === '\\' || ch === '_' || ch === '*') { cur += code.slice(i, i + 2); i += 2; continue; }
    if (ch === ';') { out.push(cur); cur = ''; i++; continue; }
    cur += ch; i++;
  }
  out.push(cur);
  return out;
}

function lexSection(src) {
  const toks = [];
  const sec = { tokens: toks, color: null, cond: null, kind: 'lit' };
  const lit = (v) => { const last = toks[toks.length - 1]; if (last && last.k === 'lit') last.v += v; else toks.push({ k: 'lit', v }); };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i], lo = ch.toLowerCase();
    if (ch === '[') {
      const j = src.indexOf(']', i + 1);
      const body = j < 0 ? src.slice(i + 1) : src.slice(i + 1, j);
      i = j < 0 ? n : j + 1;
      const low = body.toLowerCase();
      let m;
      if (COLORS[low]) sec.color = COLORS[low];
      else if (/^color\s*\d+$/.test(low)) { /* palette colours are not shown */ }
      else if (body[0] === '$') { const cur = body.slice(1).split('-')[0]; if (cur) lit(cur); }
      else if ((m = /^(<=|>=|<>|<|>|=)\s*(-?\d+(?:\.\d+)?)$/.exec(body))) sec.cond = { op: m[1], n: Number(m[2]) };
      else if (/^(h+|m+|s+)$/.test(low)) toks.push({ k: 'elapsed', v: low[0], len: low.length });
      continue;
    }
    if (ch === '"') { const j = src.indexOf('"', i + 1); lit(j < 0 ? src.slice(i + 1) : src.slice(i + 1, j)); i = j < 0 ? n : j + 1; continue; }
    if (ch === '\\') { if (i + 1 < n) lit(src[i + 1]); i += 2; continue; }
    if (ch === '_') { lit(' '); i += 2; continue; }
    if (ch === '*') { i += 2; continue; }
    if (ch === '@') { toks.push({ k: 'at' }); i++; continue; }
    if (lo === 'g' && src.slice(i, i + 7).toLowerCase() === 'general') { toks.push({ k: 'gen' }); i += 7; continue; }
    if (ch === '0' || ch === '#' || ch === '?') { toks.push({ k: 'ph', v: ch }); i++; continue; }
    if (ch === '.') { toks.push({ k: 'dot' }); i++; continue; }
    if (ch === ',') { toks.push({ k: 'comma' }); i++; continue; }
    if (ch === '%') { toks.push({ k: 'pct' }); i++; continue; }
    if (ch === '/') { toks.push({ k: 'slash' }); i++; continue; }
    if (lo === 'e' && (src[i + 1] === '+' || src[i + 1] === '-')) { toks.push({ k: 'exp', sign: src[i + 1] }); i += 2; continue; }
    if (lo === 'a') {
      const five = src.slice(i, i + 5), three = src.slice(i, i + 3);
      if (five.toLowerCase() === 'am/pm') { toks.push({ k: 'ampm', v: five }); i += 5; continue; }
      if (three.toLowerCase() === 'a/p') { toks.push({ k: 'ampm', v: three }); i += 3; continue; }
    }
    if (lo === 'y' || lo === 'm' || lo === 'd' || lo === 'h' || lo === 's') {
      let j = i;
      while (j < n && src[j].toLowerCase() === lo) j++;
      toks.push({ k: 'date', v: lo, len: j - i });
      i = j;
      continue;
    }
    lit(ch); i++;
  }
  const has = (k) => toks.some((t) => t.k === k);
  if (has('date') || has('ampm') || has('elapsed')) {
    sec.kind = 'date';
    // ".000" after seconds shows fractions of a second; other number signs are plain text in a date
    const out = [];
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (t.k === 'dot' && toks[k + 1] && toks[k + 1].k === 'ph' && toks[k + 1].v === '0') {
        let len = 0;
        while (toks[k + 1] && toks[k + 1].k === 'ph' && toks[k + 1].v === '0') { len++; k++; }
        out.push({ k: 'subsec', len });
      } else if (t.k === 'dot') out.push({ k: 'lit', v: '.' });
      else if (t.k === 'comma') out.push({ k: 'lit', v: ',' });
      else if (t.k === 'slash') out.push({ k: 'lit', v: '/' });
      else if (t.k === 'pct') out.push({ k: 'lit', v: '%' });
      else if (t.k === 'ph') out.push({ k: 'lit', v: t.v === '0' ? '0' : '' });
      else if (t.k === 'exp') out.push({ k: 'lit', v: 'E' + t.sign });
      else out.push(t);
    }
    // "m" means minutes right after hours or right before seconds, otherwise months
    const dated = out.filter((t) => t.k === 'date' || t.k === 'elapsed');
    dated.forEach((t, idx) => {
      if (t.k !== 'date' || t.v !== 'm' || t.len > 2) return;
      const prev = dated[idx - 1], next = dated[idx + 1];
      if ((prev && prev.v === 'h') || (next && next.v === 's')) t.v = 'min';
    });
    sec.tokens = out;
    sec.subsec = Math.max(0, ...out.filter((t) => t.k === 'subsec').map((t) => t.len));
    sec.ampm = out.some((t) => t.k === 'ampm');
    return sec;
  }
  if (has('gen')) { sec.kind = 'general'; return sec; }
  if (has('ph')) {
    sec.kind = 'number';
    // commas: between digit places they group thousands, after the last digit place each divides by 1000
    let lastPh = -1, firstPh = -1;
    toks.forEach((t, k) => { if (t.k === 'ph') { lastPh = k; if (firstPh < 0) firstPh = k; } });
    const expAt = toks.findIndex((t) => t.k === 'exp');
    let dotAt = toks.findIndex((t) => t.k === 'dot');
    if (expAt >= 0 && dotAt > expAt) dotAt = -1;
    sec.scale = 0; sec.group = false; sec.pct = 0;
    const lastNumPh = expAt >= 0 ? Math.max(...toks.map((t, k) => (t.k === 'ph' && k < expAt ? k : -1))) : lastPh;
    toks.forEach((t, k) => {
      if (t.k === 'pct') sec.pct++;
      if (t.k !== 'comma') return;
      if (k > lastNumPh && (expAt < 0 || k < expAt)) { sec.scale++; t.k = 'skip'; }
      else if (k > firstPh && (dotAt < 0 || k < dotAt)) { sec.group = true; t.k = 'skip'; }
      else { t.k = 'lit'; t.v = ','; }
    });
    for (let k = 0, seenDot = false; k < toks.length; k++) { // only the first dot is the decimal point
      if (toks[k].k !== 'dot') continue;
      if (seenDot || (expAt >= 0 && k > expAt)) { toks[k] = { k: 'lit', v: '.' }; } else seenDot = true;
    }
    const slashAt = toks.findIndex((t, k) => t.k === 'slash' && toks[k - 1] && toks[k - 1].k === 'ph');
    if (expAt >= 0) sec.sci = true;
    else if (slashAt >= 0 && dotAt < 0) {
      sec.frac = true;
      let a = slashAt - 1;
      while (a >= 0 && toks[a].k === 'ph') { toks[a].role = 'num'; a--; }
      let b = slashAt + 1, fixed = '';
      while (b < toks.length && toks[b].k === 'ph') { toks[b].role = 'den'; b++; }
      if (b === slashAt + 1 && toks[b] && toks[b].k === 'lit') { const m = /^\d+/.exec(toks[b].v); if (m) { fixed = m[0]; toks[b].v = toks[b].v.slice(fixed.length); } }
      sec.fixedDen = fixed ? Number(fixed) : 0;
      sec.denLen = b - slashAt - 1;
      toks.forEach((t, k) => { if (t.k === 'ph' && !t.role) t.role = 'int'; if (t.k === 'slash' && k !== slashAt) { t.k = 'lit'; t.v = '/'; } });
    }
    toks.forEach((t) => { if (t.k === 'slash' && !sec.frac) { t.k = 'lit'; t.v = '/'; } });
    return sec;
  }
  if (has('at')) sec.kind = 'text';
  for (const t of toks) { // signs that only mean something next to digit places
    if (t.k === 'dot') { t.k = 'lit'; t.v = '.'; } else if (t.k === 'comma') { t.k = 'lit'; t.v = ','; } else if (t.k === 'slash') { t.k = 'lit'; t.v = '/'; }
    else if (t.k === 'pct') { t.k = 'lit'; t.v = '%'; } else if (t.k === 'exp') { t.k = 'lit'; t.v = 'E' + t.sign; }
  }
  return sec;
}

const cache = new Map();
export function parseFormat(code) {
  let f = cache.get(code);
  if (f) return f;
  let sections;
  try { sections = splitSections(code).map(lexSection); } catch { sections = [lexSection('General')]; }
  f = { sections, hasCond: sections.some((s) => s.cond) };
  if (cache.size > 2000) cache.clear();
  cache.set(code, f);
  return f;
}

/** True when the format shows its numbers as dates or times. */
export function isDateFormat(code) {
  if (!code || code === 'General') return false;
  const f = parseFormat(code);
  return f.sections[0].kind === 'date';
}
export function isTextFormat(code) { return code === '@'; }

// ---- writing a value ------------------------------------------------------------------
function intDigitsOut(tokens, digits, group) {
  // tokens: the digit places of the whole-number part, left to right. Returns one text per place.
  const out = new Array(tokens.length).fill('');
  const n = tokens.length;
  const sep = (k, ch) => (group && k > 0 && k % 3 === 0 && ch !== '' && ch !== ' ' ? ',' : '');
  for (let k = 0; k < n; k++) { // k counts places from the right
    const t = tokens[n - 1 - k];
    const d = digits[digits.length - 1 - k];
    const ch = d !== undefined ? d : t.v === '0' ? '0' : t.v === '?' ? ' ' : '';
    out[n - 1 - k] = ch + sep(k, ch);
  }
  if (digits.length > n) { // more digits than places: the rest go in front of the first place
    let extra = '';
    for (let k = n; k < digits.length; k++) { const ch = digits[digits.length - 1 - k]; extra = ch + sep(k, ch) + extra; }
    if (n) out[0] = extra + out[0]; else return [extra];
  }
  return out;
}

function bestFraction(x, maxDen) {
  // closest fraction to x (0 <= x < 1) with a denominator up to maxDen
  let best = [0, 1], bestErr = x;
  let [a, b, c, d] = [0, 1, 1, 1];
  if (1 - x < bestErr) { best = [1, 1]; bestErr = 1 - x; }
  while (b + d <= maxDen) {
    const num = a + c, den = b + d;
    const err = Math.abs(x - num / den);
    if (err < bestErr - 1e-15) { best = [num, den]; bestErr = err; }
    if (num / den < x) { a = num; b = den; } else if (num / den > x) { c = num; d = den; } else break;
  }
  return best;
}

function formatNumberSection(sec, value) {
  const toks = sec.tokens;
  let x = Math.abs(value);
  if (sec.pct) x *= 100 ** sec.pct;
  if (sec.scale) x /= 1000 ** sec.scale;
  let out = '';
  if (sec.frac) {
    const hasInt = toks.some((t) => t.role === 'int');
    let whole = hasInt ? Math.floor(x + 1e-12) : 0;
    const rest = x - whole;
    let num, den;
    if (sec.fixedDen) { den = sec.fixedDen; num = Math.round(rest * den); }
    else [num, den] = bestFraction(rest < 0 ? 0 : rest - Math.floor(rest), 10 ** Math.max(1, sec.denLen) - 1);
    if (!hasInt) num += Math.floor(rest) * den;
    if (hasInt && num === den) { whole += 1; num = 0; }
    const showFrac = num !== 0 || !hasInt;
    const intToks = toks.filter((t) => t.role === 'int'), numToks = toks.filter((t) => t.role === 'num'), denToks = toks.filter((t) => t.role === 'den');
    const intTxt = intDigitsOut(intToks, whole === 0 ? '' : String(whole), sec.group);
    const numTxt = intDigitsOut(numToks, String(num), false);
    const denStr = String(den);
    let ii = 0, ni = 0, di = 0;
    for (const t of toks) {
      if (t.k === 'lit') out += t.v;
      else if (t.k === 'ph' && t.role === 'int') out += intTxt[ii++];
      else if (t.k === 'ph' && t.role === 'num') out += showFrac ? numTxt[ni++] : ' ';
      else if (t.k === 'slash') out += showFrac ? `/${sec.fixedDen ? denStr : ''}` : sec.fixedDen ? ' '.repeat(denStr.length + 1) : ' ';
      else if (t.k === 'ph' && t.role === 'den') { out += showFrac ? (di < denStr.length ? (di === denToks.length - 1 ? denStr.slice(di) : denStr[di]) : t.v === '0' ? '0' : t.v === '?' ? ' ' : '') : ' '; di++; }
      else if (t.k === 'pct') out += '%';
    }
    if (whole === 0 && num === 0 && hasInt && !/\d/.test(out)) out = out.replace(/\s*$/, '0');
    return out;
  }
  const dotAt = toks.findIndex((t) => t.k === 'dot');
  const expAt = toks.findIndex((t) => t.k === 'exp');
  const endNum = expAt >= 0 ? expAt : toks.length;
  const intToks = [], decToks = [];
  for (let k = 0; k < endNum; k++) if (toks[k].k === 'ph') (dotAt >= 0 && k > dotAt ? decToks : intToks).push(toks[k]);
  let exponent = 0;
  if (sec.sci) {
    const ni = Math.max(1, intToks.length);
    if (x !== 0) {
      exponent = Math.floor(Math.log10(x));
      if (ni > 1) exponent = Math.floor(exponent / ni) * ni;
      let m = x / 10 ** exponent;
      if (Number(roundFixed(m, decToks.length)) >= 10 ** (ni > 1 ? ni : 1)) { exponent += ni > 1 ? ni : 1; m = x / 10 ** exponent; }
      if (ni === 1 && Number(roundFixed(m, decToks.length)) < 1) { exponent -= 1; m = x / 10 ** exponent; }
      x = m;
    }
  }
  const s = roundFixed(x, decToks.length);
  let [intStr, decStr = ''] = s.split('.');
  if (intStr === '0') intStr = '';
  const intTxt = intDigitsOut(intToks, intStr, sec.group);
  let lastNeeded = -1;
  decToks.forEach((t, k) => { if (t.v !== '#' || /[1-9]/.test(decStr.slice(k))) lastNeeded = k; });
  let ii = 0, di = 0, ei = 0;
  const expToks = expAt >= 0 ? toks.slice(expAt + 1).filter((t) => t.k === 'ph') : [];
  const expTxt = expAt >= 0 ? intDigitsOut(expToks, String(Math.abs(exponent)), false) : [];
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.k === 'lit') out += t.v;
    else if (t.k === 'pct') out += '%';
    else if (t.k === 'dot') { if (!intToks.length && intStr) out += intStr; out += '.'; }
    else if (t.k === 'exp') out += `E${exponent < 0 ? '-' : t.sign === '+' ? '+' : ''}`;
    else if (t.k === 'ph') {
      if (expAt >= 0 && k > expAt) out += expTxt[ei++];
      else if (dotAt >= 0 && k > dotAt) { const d = decStr[di]; out += di <= lastNeeded ? (t.v === '?' && d === '0' && !/[1-9]/.test(decStr.slice(di)) ? ' ' : d) : ''; di++; }
      else out += intTxt[ii++];
    }
  }
  return out;
}

const pad = (n, len) => String(n).padStart(len, '0');
function formatDateSection(sec, value) {
  if (value < 0 || value > MAX_SERIAL + 1) return null;
  const p = 10 ** sec.subsec;
  const total = Math.round(value * 86400 * p) / p; // seconds since day 0, rounded to what is shown
  const day = Math.floor(total / 86400 + 1e-9);
  const secs = Math.max(0, total - day * 86400);
  const { y, m, d } = serialToYmd(day);
  const H = Math.floor(secs / 3600), MI = Math.floor((secs - H * 3600) / 60), S = Math.floor(secs - H * 3600 - MI * 60 + 1e-7);
  const frac = secs - Math.floor(secs + 1e-7);
  const elapsedKinds = sec.tokens.filter((t) => t.k === 'elapsed').map((t) => t.v);
  let out = '';
  for (const t of sec.tokens) {
    if (t.k === 'lit') out += t.v;
    else if (t.k === 'at') out += '';
    else if (t.k === 'ampm') {
      const pm = H >= 12;
      const two = t.v.length === 5;
      const txt = two ? (pm ? 'PM' : 'AM') : pm ? 'P' : 'A';
      out += t.v[0] === 'a' ? txt.toLowerCase() : txt;
    } else if (t.k === 'subsec') out += `.${pad(Math.min(p - 1, Math.round(frac * p)), t.len)}`;
    else if (t.k === 'elapsed') {
      const n = t.v === 'h' ? Math.floor(total / 3600 + 1e-9) : t.v === 'm' ? Math.floor(total / 60 + 1e-9) : Math.floor(total + 1e-7);
      out += pad(n, t.len);
    } else if (t.k === 'date') {
      switch (t.v) {
        case 'y': out += t.len <= 2 ? pad(y % 100, 2) : pad(y, 4); break;
        case 'm': out += t.len === 1 ? m : t.len === 2 ? pad(m, 2) : t.len === 3 ? MONTHS[m - 1].slice(0, 3) : t.len === 4 ? MONTHS[m - 1] : MONTHS[m - 1][0]; break;
        case 'd': out += t.len === 1 ? d : t.len === 2 ? pad(d, 2) : t.len === 3 ? DAYS[serialWeekday(day)].slice(0, 3) : DAYS[serialWeekday(day)]; break;
        case 'h': { const h = sec.ampm ? (H % 12 || 12) : H; out += t.len === 1 ? h : pad(h, 2); break; }
        case 'min': { const mi = elapsedKinds.includes('m') ? MI : MI; out += t.len === 1 ? mi : pad(mi, 2); break; }
        case 's': { const sv = elapsedKinds.includes('s') ? S : S; out += t.len === 1 ? sv : pad(sv, 2); break; }
        default: break;
      }
    }
  }
  return out;
}

function pickSection(f, v) {
  const s = f.sections;
  if (f.hasCond) {
    const test = (c) => { switch (c.op) { case '<': return v < c.n; case '<=': return v <= c.n; case '>': return v > c.n; case '>=': return v >= c.n; case '=': return v === c.n; default: return v !== c.n; } };
    for (let i = 0; i < Math.min(s.length, 2); i++) if (s[i].cond && test(s[i].cond)) return { sec: s[i], abs: s[i].cond.op[0] === '<' && s[i].cond.n <= 0 };
    for (let i = 0; i < Math.min(s.length, 3); i++) if (!s[i].cond) return { sec: s[i], abs: i === 1 && s[0].cond && s[0].cond.op[0] === '>' };
    return { sec: null };
  }
  const numeric = s.length >= 4 ? 3 : s[s.length - 1].kind === 'text' && s.length > 1 ? s.length - 1 : s.length;
  if (numeric >= 3) return v > 0 ? { sec: s[0] } : v < 0 ? { sec: s[1], abs: true } : { sec: s[2] };
  if (numeric === 2) return v >= 0 ? { sec: s[0] } : { sec: s[1], abs: true };
  return { sec: s[0] };
}

/**
 * The text a cell shows for value `v` under format `code`.
 * Returns { text, color } where color is set when the format asks for one (for example red negatives).
 * `width` (characters) limits the General look, as a narrow column does.
 */
export function formatValue(v, code, width) {
  if (v === null || v === undefined) return { text: '' };
  if (isErr(v)) return { text: v.code };
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE' };
  const general = !code || code === 'General';
  if (typeof v === 'string') {
    if (general) return { text: v };
    const f = parseFormat(code);
    const sec = f.sections.length >= 4 ? f.sections[3] : f.sections.find((s) => s.kind === 'text');
    if (!sec || sec.kind !== 'text') return { text: v };
    return { text: sec.tokens.map((t) => (t.k === 'at' ? v : t.k === 'lit' ? t.v : '')).join(''), color: sec.color || undefined };
  }
  if (typeof v !== 'number') return { text: String(v) };
  if (!Number.isFinite(v)) return { text: '#NUM!' };
  if (general) return { text: formatGeneral(v, width) };
  const f = parseFormat(code);
  const { sec, abs } = pickSection(f, v);
  if (!sec) return { text: '########', overflow: true };
  const color = sec.color || undefined;
  if (sec.kind === 'date') {
    const text = formatDateSection(sec, v);
    return text === null ? { text: '########', overflow: true, color } : { text, color };
  }
  if (sec.kind === 'general') {
    const body = formatGeneral(abs ? Math.abs(v) : v, width);
    return { text: sec.tokens.map((t) => (t.k === 'gen' ? body : t.k === 'lit' ? t.v : '')).join(''), color };
  }
  if (sec.kind === 'text') return { text: sec.tokens.map((t) => (t.k === 'at' ? formatGeneral(v) : t.k === 'lit' ? t.v : '')).join(''), color };
  if (sec.kind === 'lit') return { text: sec.tokens.map((t) => (t.k === 'lit' ? t.v : '')).join(''), color };
  const body = formatNumberSection(sec, v);
  return { text: v < 0 && !abs ? `-${body}` : body, color };
}

/** The same format with one more or one fewer decimal place (the toolbar buttons). */
export function changeDecimals(code, delta, sample = 0) {
  if (!code || code === 'General') {
    const shown = formatGeneral(Math.abs(sample));
    const cur = shown.includes('E') ? 2 : (shown.split('.')[1] || '').length;
    const n = Math.max(0, Math.min(15, cur + delta));
    return n ? `0.${'0'.repeat(n)}` : '0';
  }
  if (isDateFormat(code) || code === '@') return code;
  return splitSections(code).map((sec) => {
    // find the decimal part: ".000" directly after a digit place
    const m = /([0#?])\.([0#?]+)/.exec(sec);
    if (m) {
      const n = m[2].length + delta;
      if (n > 15) return sec;
      const start = m.index + 1;
      return sec.slice(0, start) + (n > 0 ? `.${'0'.repeat(n)}` : '') + sec.slice(start + 1 + m[2].length);
    }
    if (delta < 0) return sec;
    // no decimals yet: add them after the last digit place
    let last = -1, inQ = false;
    for (let i = 0; i < sec.length; i++) {
      const ch = sec[i];
      if (ch === '"') inQ = !inQ;
      else if (ch === '\\' || ch === '_' || ch === '*') i++;
      else if (ch === '[') { const j = sec.indexOf(']', i); if (j > 0) i = j; }
      else if (!inQ && (ch === '0' || ch === '#' || ch === '?')) last = i;
    }
    return last < 0 ? sec : `${sec.slice(0, last + 1)}.${'0'.repeat(delta)}${sec.slice(last + 1)}`;
  }).join(';');
}

/** What the editor shows when a cell holding this value is opened for editing. */
export function editText(v, code) {
  if (v === null || v === undefined) return '';
  if (isErr(v)) return v.code;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') return v;
  if (code && isDateFormat(code) && v >= 0 && v <= MAX_SERIAL + 1) {
    const f = parseFormat(code).sections[0];
    const hasDate = f.tokens.some((t) => t.k === 'date' && (t.v === 'y' || t.v === 'm' || t.v === 'd'));
    const hasTime = f.tokens.some((t) => (t.k === 'date' && (t.v === 'h' || t.v === 'min' || t.v === 's')) || t.k === 'elapsed' || t.k === 'ampm');
    const frac = v - Math.floor(v);
    if (hasDate && Math.floor(v) >= 1) {
      const d = formatValue(v, 'yyyy-mm-dd').text;
      return frac > 1e-9 ? `${d} ${formatValue(v, 'hh:mm:ss').text}` : d;
    }
    if (hasTime) return formatValue(v, v >= 1 ? '[h]:mm:ss' : 'hh:mm:ss').text;
  }
  if (code && /%/.test(code) && parseFormat(code).sections[0].pct) return `${numberText(v * 100)}%`;
  return numberText(v);
}
/** A number written out in full, without losing digits (for the editor and for files). */
export function numberText(v) {
  if (Number.isInteger(v) && Math.abs(v) < 1e21) return String(v);
  const s = String(Number(v.toPrecision(15)));
  if (!s.includes('e')) return s;
  const [m, e] = s.split('e');
  return `${m}E${Number(e) < 0 ? '-' : '+'}${String(Math.abs(Number(e))).padStart(2, '0')}`;
}
