// Reading and writing text files with one row per line: .csv (commas or semicolons) and .tsv (tabs).
import { parseInput } from './values.js';
import { editText } from './numfmt.js';
import { tokenize } from './formula.js';
import { FUNCS } from './eval.js';
import { Workbook } from './model.js';
import { MAX_ROWS, MAX_COLS } from './refs.js';

/** Bytes to text: UTF-8 and UTF-16 with a byte order mark, UTF-8 without one, and Windows Latin as the last resort. */
export function decodeText(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

/** The character that separates the cells: the candidate that splits the first lines most evenly. */
export function detectDelimiter(text, fallback = ',') {
  const sample = text.slice(0, 20000);
  let best = fallback, bestScore = 0;
  for (const d of [',', ';', '\t', '|']) {
    const rows = parseDelimited(sample, d, 30);
    if (sample.length === 20000 && rows.length > 1) rows.pop(); // the last line may be cut short
    if (!rows.length) continue;
    const counts = rows.map((r) => r.length);
    const first = counts[0];
    if (first < 2) continue;
    const same = counts.filter((n) => n === first).length / counts.length;
    const score = same * 100 + Math.min(first, 50) / 100 + (d === fallback ? 0.001 : 0);
    if (same >= 0.6 && score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

/** Split delimited text into rows of texts. Cells in double quotes may hold the delimiter and line breaks. */
export function parseDelimited(text, delim = ',', maxRows = Infinity) {
  const rows = [];
  let row = [], i = 0;
  const n = text.length;
  if (!n) return rows;
  for (;;) {
    let cell = '';
    if (text[i] === '"') {
      i++;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) { cell += text.slice(i); i = n; break; }
        cell += text.slice(i, q);
        if (text[q + 1] === '"') { cell += '"'; i = q + 2; continue; }
        i = q + 1;
        break;
      }
      // anything between the closing quote and the next delimiter is kept as it is
      while (i < n && text[i] !== delim && text[i] !== '\n' && text[i] !== '\r') cell += text[i++];
    } else {
      let j = i;
      while (j < n) { const ch = text[j]; if (ch === delim || ch === '\n' || ch === '\r') break; j++; }
      cell = text.slice(i, j);
      i = j;
    }
    row.push(cell);
    if (i >= n) { rows.push(row); break; }
    if (text[i] === delim) { i++; if (i >= n) { row.push(''); rows.push(row); break; } continue; }
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
    i++;
    rows.push(row);
    row = [];
    if (rows.length >= maxRows || i >= n) break;
  }
  return rows;
}

/** A workbook with one sheet from delimited text. Returns { wb, warnings, delimiter }. */
export function readCsv(text, { delimiter, name = 'Sheet1' } = {}) {
  const delim = delimiter || detectDelimiter(text);
  const rows = parseDelimited(text, delim);
  const wb = new Workbook();
  const sheet = wb.sheets[0];
  sheet.name = name.slice(0, 31).replace(/[\\/?*[\]:]/g, ' ').trim() || 'Sheet1';
  const warnings = [];
  const fmtIds = new Map();
  let cut = false;
  const usable = (f) => { try { return tokenize(f).every((t) => t.t !== 'func' || FUNCS.has(t.v)); } catch { return false; } };
  for (let r = 0; r < rows.length; r++) {
    if (r >= MAX_ROWS) { cut = true; break; }
    const src = rows[r];
    let line = null;
    for (let c = 0; c < src.length; c++) {
      if (c >= MAX_COLS) { cut = true; break; }
      const t = src[c];
      if (t === '') continue;
      let cell;
      // numbers that would lose something as numbers stay as text: leading zeros, and more digits than a number holds
      if (/^[+-]?0\d+$/.test(t) || /^[+-]?\d{16,}$/.test(t)) cell = { v: t, f: undefined, s: 0 };
      else {
        const p = parseInput(t);
        if (p.f !== undefined) cell = usable(p.f) ? { v: null, f: p.f, s: 0 } : { v: t, f: undefined, s: 0 };
        else {
          let s = 0;
          if (p.fmt) { s = fmtIds.get(p.fmt); if (s === undefined) { s = wb.styleId({ fmt: p.fmt }); fmtIds.set(p.fmt, s); } }
          cell = { v: p.v, f: undefined, s };
        }
      }
      if (!line) line = sheet.rows[r] = [];
      line[c] = cell;
      if (c >= sheet.maxCol) sheet.maxCol = c + 1;
    }
  }
  if (cut) warnings.push('This file has more rows or columns than a sheet can hold. The rest was left out.');
  wb.recalc();
  wb.dirty = false;
  return { wb, warnings, delimiter: delim };
}

/** One sheet as delimited text: the values, written so that reading them back gives the same values. */
export function writeCsv(wb, sheet, { delimiter = ',', eol = '\r\n' } = {}) {
  const b = wb.bounds(sheet);
  const needsQuotes = new RegExp(`["\\r\\n${delimiter === '\t' ? '\\t' : delimiter.replace(/[|\\]/g, '\\$&')}]|^\\s|\\s$`);
  const lines = [];
  let lastRow = -1;
  for (let r = 0; r < b.rows; r++) {
    const out = [];
    let last = -1;
    for (let c = 0; c < b.cols; c++) {
      const v = wb.valueAt(sheet, r, c);
      let t = '';
      if (v !== null) {
        t = editText(v, sheet.styleAt(r, c).fmt);
        if (needsQuotes.test(t)) t = `"${t.replace(/"/g, '""')}"`;
        last = c;
      }
      out.push(t);
    }
    out.length = last + 1;
    lines.push(out.join(delimiter));
    if (last >= 0) lastRow = r;
  }
  lines.length = lastRow + 1;
  return lines.length ? lines.join(eol) + eol : '';
}
