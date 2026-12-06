import { test } from 'node:test';
import assert from 'node:assert/strict';
import { richPdf, facts, qpdfCheck } from './helpers.js';
import { getBookmarks, editBookmarks, addBookmark, renameBookmark, deleteBookmark } from '../../src/pdf/outline.js';
import { newBlankPdf } from '../../src/pdf/pages.js';

test('bookmarks can be listed, added, renamed and deleted', async () => {
  const bytes = richPdf('outline-edit');
  const before = await getBookmarks(bytes);
  assert.ok(before.length >= 1);
  const first = before[0];
  let out = await editBookmarks(bytes, (doc) => addBookmark(doc, { title: 'Zusätzlich ✓', pageIndex: 2 }));
  qpdfCheck(out);
  let list = await getBookmarks(out);
  assert.equal(list.length, before.length + 1);
  assert.deepEqual({ title: list.at(-1).title, page: list.at(-1).page }, { title: 'Zusätzlich ✓', page: 2 });

  out = await editBookmarks(out, (doc) => addBookmark(doc, { title: 'After first', pageIndex: 0, after: [0] }));
  list = await getBookmarks(out);
  assert.equal(list[1].title, 'After first');
  assert.equal(list[0].title, first.title);

  out = await editBookmarks(out, (doc) => renameBookmark(doc, [1], 'After first', 'Renamed'));
  list = await getBookmarks(out);
  assert.equal(list[1].title, 'Renamed');
  await assert.rejects(editBookmarks(out, (doc) => renameBookmark(doc, [1], 'After first', 'x')), /no longer exists/);
  await assert.rejects(editBookmarks(out, (doc) => deleteBookmark(doc, [9], 'x')), /no longer exists/);

  out = await editBookmarks(out, (doc) => deleteBookmark(doc, [1], 'Renamed'));
  out = await editBookmarks(out, (doc) => deleteBookmark(doc, [(before.length)], 'Zusätzlich ✓'));
  qpdfCheck(out);
  list = await getBookmarks(out);
  assert.deepEqual(list, before);
  const f = facts(out);
  assert.equal(f.pages.length, facts(bytes).pages.length);
});

test('bookmarks can be added to a document that has none, and the last one removed', async () => {
  const blank = await newBlankPdf('a4');
  assert.deepEqual(await getBookmarks(blank), []);
  let out = await editBookmarks(blank, (doc) => addBookmark(doc, { title: 'Start', pageIndex: 0 }));
  qpdfCheck(out);
  assert.deepEqual(await getBookmarks(out), [{ title: 'Start', page: 0, children: [] }]);
  out = await editBookmarks(out, (doc) => deleteBookmark(doc, [0], 'Start'));
  qpdfCheck(out);
  assert.deepEqual(await getBookmarks(out), []);
});
