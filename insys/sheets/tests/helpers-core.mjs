// Small helpers for the tests that work on a workbook without a window.
import { Workbook } from '../app/js/core/model.js';
import { parseCellName, parseRangeName } from '../app/js/core/refs.js';
import { FErr } from '../app/js/core/values.js';

/** A workbook filled from { A1: 'text as typed', ... }. */
export function book(cells = {}) {
  const wb = new Workbook();
  type(wb, wb.sheet, cells);
  return wb;
}
export function type(wb, sheet, cells) {
  wb.transact('type', () => {
    for (const [ref, text] of Object.entries(cells)) { const p = parseCellName(ref); const res = wb.enter(sheet, p.r, p.c, text); if (!res.ok) throw new Error(`${ref}: ${res.message}`); }
  });
}
export const val = (wb, ref, sheet = wb.sheet) => { const p = parseCellName(ref); const v = wb.valueAt(sheet, p.r, p.c); return v instanceof FErr ? v.code : v; };
export const fx = (wb, ref, sheet = wb.sheet) => { const p = parseCellName(ref); return wb.formulaAt(sheet, p.r, p.c); };
export const rng = (s) => { const g = parseRangeName(s); return { r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2 }; };
/** The values of a range as rows. */
export function grid(wb, range, sheet = wb.sheet) {
  const g = rng(range), out = [];
  for (let r = g.r1; r <= g.r2; r++) { const row = []; for (let c = g.c1; c <= g.c2; c++) { const v = wb.valueAt(sheet, r, c); row.push(v instanceof FErr ? v.code : v); } out.push(row); }
  return out;
}
export const column = (wb, range, sheet) => grid(wb, range, sheet).map((r) => r[0]);
