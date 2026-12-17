// Cell addresses: converting between "B7" and row/column numbers (both 0-based inside the app).
export const MAX_ROWS = 1048576;
export const MAX_COLS = 16384;

const names = [];
export function colName(c) {
  if (names[c]) return names[c];
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  if (c < 1024) names[c] = s;
  return s;
}
export function colIndex(name) {
  let n = 0;
  for (let i = 0; i < name.length; i++) {
    const k = name.charCodeAt(i) & ~32; // upper case
    if (k < 65 || k > 90) return -1;
    n = n * 26 + (k - 64);
  }
  return n - 1;
}
export const cellName = (r, c, absR = false, absC = false) => `${absC ? '$' : ''}${colName(c)}${absR ? '$' : ''}${r + 1}`;

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/;
/** "B7" or "$B$7" to { r, c, absR, absC }, or null when it is not a cell address. */
export function parseCellName(s) {
  const m = CELL.exec(s);
  if (!m) return null;
  const c = colIndex(m[2]), r = Number(m[4]) - 1;
  if (c < 0 || c >= MAX_COLS || r < 0 || r >= MAX_ROWS) return null;
  return { r, c, absR: !!m[3], absC: !!m[1] };
}

/** "A1", "A1:C5", "B:D" or "2:9" to { r1, c1, r2, c2 } (ordered), or null. */
export function parseRangeName(s) {
  s = String(s).trim().replace(/\$/g, '');
  const parts = s.split(':');
  if (parts.length > 2) return null;
  const one = (p) => {
    const cell = parseCellName(p);
    if (cell) return { r: cell.r, c: cell.c };
    if (/^[A-Za-z]{1,3}$/.test(p)) { const c = colIndex(p); return c >= 0 && c < MAX_COLS ? { c } : null; }
    if (/^\d{1,7}$/.test(p)) { const r = Number(p) - 1; return r >= 0 && r < MAX_ROWS ? { r } : null; }
    return null;
  };
  const a = one(parts[0]), b = parts.length === 2 ? one(parts[1]) : a;
  if (!a || !b) return null;
  if ((a.r === undefined) !== (b.r === undefined) || (a.c === undefined) !== (b.c === undefined)) return null;
  if (parts.length === 1 && (a.r === undefined || a.c === undefined)) return null;
  const r1 = a.r === undefined ? 0 : Math.min(a.r, b.r), r2 = a.r === undefined ? MAX_ROWS - 1 : Math.max(a.r, b.r);
  const c1 = a.c === undefined ? 0 : Math.min(a.c, b.c), c2 = a.c === undefined ? MAX_COLS - 1 : Math.max(a.c, b.c);
  return { r1, c1, r2, c2 };
}

/** { r1, c1, r2, c2 } to "A1:C5" (or "A1" for one cell, "B:D" and "2:9" for whole columns and rows). */
export function rangeName(g, abs = false) {
  const d = abs ? '$' : '';
  const fullRows = g.r1 === 0 && g.r2 === MAX_ROWS - 1, fullCols = g.c1 === 0 && g.c2 === MAX_COLS - 1;
  if (fullRows && !fullCols) return `${d}${colName(g.c1)}:${d}${colName(g.c2)}`;
  if (fullCols && !fullRows) return `${d}${g.r1 + 1}:${d}${g.r2 + 1}`;
  const a = cellName(g.r1, g.c1, abs, abs);
  return g.r1 === g.r2 && g.c1 === g.c2 ? a : `${a}:${cellName(g.r2, g.c2, abs, abs)}`;
}

/** Sheet names need quotes in formulas unless they are plain words. */
export function quoteSheet(name) {
  if (/^[A-Za-z_¡-￿][\w.¡-￿]*$/.test(name) && !parseCellName(name) && !/^(true|false)$/i.test(name) && !/^[rc]\d*$/i.test(name)) return name;
  return `'${name.replace(/'/g, "''")}'`;
}
export const sheetRangeName = (sheetName, g, abs = false) => `${quoteSheet(sheetName)}!${rangeName(g, abs)}`;

export const inRange = (g, r, c) => r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2;
export const rangesOverlap = (a, b) => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;
export const normRange = (r1, c1, r2, c2) => ({ r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) });
