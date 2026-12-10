// The calculation engine against results from LibreOffice and against results checked by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EXPECTED, EXCEL_DIFFERS } from './formula-cases.mjs';
import { formulas, ourResults, libreOfficeResults, findSoffice, sameResult } from './oracle.mjs';

const saved = JSON.parse(fs.readFileSync(new URL('./fixtures/libreoffice-results.json', import.meta.url), 'utf8'));
const ours = ourResults();

function compare(reference, label) {
  const problems = [];
  let checked = 0;
  formulas.forEach((f, i) => {
    let want;
    if (EXCEL_DIFFERS.has(f)) want = EXCEL_DIFFERS.get(f)[0];
    else if (EXPECTED.has(f)) want = EXPECTED.get(f);
    else if (reference.has(f)) { want = reference.get(f); if (want === '#NAME?' && ours[i] !== '#NAME?') { problems.push(`${f}: ${label} does not know this function and no expected result is listed`); return; } }
    else { problems.push(`${f}: no result to compare with`); return; }
    checked++;
    if (!sameResult(ours[i], want)) problems.push(`=${f}  gives ${JSON.stringify(ours[i])}, expected ${JSON.stringify(want)}`);
  });
  assert.deepEqual(problems, []);
  return checked;
}

test('every formula has a result that is not an internal failure', () => {
  formulas.forEach((f, i) => assert.notEqual(ours[i], undefined, f));
});

test(`formulas match the results saved from ${saved.version}`, () => {
  const n = compare(new Map(saved.results), 'the saved LibreOffice run');
  assert.equal(n, formulas.length);
});

test('formulas match LibreOffice on this machine', { skip: findSoffice() ? false : 'LibreOffice is not installed' }, () => {
  const so = findSoffice();
  const live = libreOfficeResults(so);
  compare(new Map(formulas.map((f, i) => [f, live[i]])), so.version);
});

test('the notes on where Excel differs from LibreOffice are still needed', () => {
  const ref = new Map(saved.results);
  for (const [f, [want]] of EXCEL_DIFFERS) assert.ok(!sameResult(ref.get(f), want), `${f}: LibreOffice agrees, so this note can go`);
});
