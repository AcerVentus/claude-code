// Shared by the engine tests: build the workbook of test formulas, and ask LibreOffice for its results.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { Workbook } from '../app/js/core/model.js';
import { addSheet, renameSheet } from '../app/js/core/ops.js';
import { parseCellName } from '../app/js/core/refs.js';
import { FErr } from '../app/js/core/values.js';
import { writeXlsx } from '../app/js/core/xlsx-write.js';
import { readXlsx } from '../app/js/core/xlsx-read.js';
import { DATA, CASES } from './formula-cases.mjs';

export const formulas = CASES.map((c) => (Array.isArray(c) ? c[0] : c));

/** A workbook with the data on sheet "D" and formula number i in cell A(i+1) of sheet "T". */
export function buildWorkbook() {
  const wb = new Workbook();
  renameSheet(wb, wb.sheets[0], 'D');
  addSheet(wb, 'T');
  const d = wb.sheets[0], t = wb.sheets[1];
  wb.transact('fill', () => {
    for (const [ref, text] of DATA) { const p = parseCellName(ref); const res = wb.enter(d, p.r, p.c, text); if (!res.ok) throw new Error(`${ref}: ${res.message}`); }
    formulas.forEach((f, i) => { const res = wb.enter(t, i, 0, `=${f}`); if (!res.ok) throw new Error(`${f}: ${res.message}`); });
  });
  return wb;
}
export const plain = (v) => (v instanceof FErr ? v.code : v);
export function ourResults(wb = buildWorkbook()) { const t = wb.sheets[1]; return formulas.map((_, i) => plain(wb.valueAt(t, i, 0))); }

export function findSoffice() {
  for (const name of ['soffice', 'libreoffice']) { const r = spawnSync(name, ['--version'], { encoding: 'utf8' }); if (r.status === 0) return { cmd: name, version: r.stdout.trim() }; }
  return null;
}
/** The results LibreOffice works out for the same formulas (the file it is given holds no results). */
export function libreOfficeResults(soffice) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-oracle-'));
  try {
    fs.writeFileSync(path.join(dir, 'in.xlsx'), writeXlsx(buildWorkbook(), { cached: false }));
    execFileSync(soffice.cmd, [`-env:UserInstallation=file://${dir}/profile`, '--headless', '--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', path.join(dir, 'out'), path.join(dir, 'in.xlsx')], { stdio: 'ignore', timeout: 180000 });
    const { wb } = readXlsx(new Uint8Array(fs.readFileSync(path.join(dir, 'out', 'in.xlsx'))), { keepCached: true });
    const t = wb.sheets[1];
    return formulas.map((_, i) => { const cell = t.cell(i, 0); return cell ? plain(cell.cached === undefined ? cell.v : cell.cached) : null; });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** Are two results the same, allowing for the last digits of a calculation? */
export function sameResult(a, b, tol = 1e-9) {
  if (a === b) return true;
  if (a === null && b === '') return true;
  if (a === '' && b === null) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
  return false;
}
