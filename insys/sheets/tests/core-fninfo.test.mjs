// The list of functions the app shows (side panel, Insert function, the hints while typing) must be the list it can calculate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../app/js/core/model.js';
import { FUNCS } from '../app/js/core/eval.js';
import { FN_INFO, FN_CATEGORIES, suggestFunctions } from '../app/js/fninfo.js';

test('every function that works is described, and every described function works', () => {
  const works = [...FUNCS.keys()].sort(), described = [...FN_INFO.keys()].sort();
  assert.deepEqual(works.filter((n) => !FN_INFO.has(n)), [], 'functions without a description');
  assert.deepEqual(described.filter((n) => !FUNCS.has(n)), [], 'descriptions of functions that do not exist');
  assert.ok(works.length >= 400, `${works.length} functions`);
});

test('each description has a kind, its arguments and a sentence', () => {
  for (const f of FN_INFO.values()) {
    assert.ok(FN_CATEGORIES.includes(f.category), `${f.name} has a kind`);
    assert.equal(typeof f.args, 'string', `${f.name} lists its arguments`);
    assert.ok(f.text && f.text.length > 3 && f.text.endsWith('.'), `${f.name}: "${f.text}"`);
  }
});

test('typing the start of a name suggests the common functions first', () => {
  assert.equal(suggestFunctions('su')[0], 'SUM');
  assert.equal(suggestFunctions('vl')[0], 'VLOOKUP');
  assert.deepEqual(suggestFunctions('zzz'), []);
  assert.ok(suggestFunctions('s', 8).length === 8);
});
