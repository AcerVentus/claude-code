// Reviewing in the real window: tracked changes, comments, find and replace, word count,
// language and spelling, and locking a document.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, settle, ev, act, docJson, paras, texts, select, toEnd, typeLines, key, tab, tool, pick, dlg, dialogTitle, field, ok } from './helpers-ui.mjs';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app.close(); });
async function fresh(lines = []) {
  for (let i = 0; i < 4 && await page.locator('#dialogs .backdrop, #menus .menu').count(); i++) await page.keyboard.press('Escape');
  await ev(page, async () => { for (const d of [...window.insys.app.docs]) { d.dirty = false; await window.insys.docs.closeDoc(d); } await window.insys.docs.newDoc('blank'); });
  await page.waitForSelector('.docscroll:not([hidden]) .ProseMirror');
  await settle(page);
  await ev(page, () => window.insys.mainEd().focus());
  if (lines.length) await typeLines(page, lines);
}
/** Each paragraph as [how the paragraph mark is tracked, [text, 'ins' | 'del' | ''], ...]. */
const tracked = async () => (await paras(page)).map((p) => [p.track ? p.track.type : null, ...p.runs.map((r) => [r.text, r.marks.ins ? 'ins' : r.marks.del ? 'del' : ''])]);
const shown = () => page.evaluate(() => [...document.querySelectorAll('.pmdoc .flow p')].map((p) => p.innerText.replace(/\n/g, '')).filter(Boolean));
const side = async (name) => { await page.click(`#sideTabs [data-tab="${name}"]`); await drawn(page); };
const cards = () => page.evaluate(() => [...document.querySelectorAll('#sideBody .tcard')].map((c) => `${c.dataset.type}: ${c.querySelector('.ctext, .tline, .what') ? c.querySelector('.ctext, .tline, .what').textContent : c.innerText.split('\n').slice(-3, -2)[0]}`));

test('tracked changes: what is typed is marked as added, what is deleted stays and is struck out', async () => {
  await fresh(['The quick brown fox.']);
  assert.equal(await page.textContent('#stTrack'), 'Track changes: off');
  await key(page, 'Mod+Shift+e');
  assert.equal(await page.textContent('#stTrack'), 'Track changes: on');
  assert.equal((await docJson(page)).attrs.settings.track, true, 'the setting is part of the document, as in Word');
  await page.keyboard.type(' Added.');
  await select(page, 'quick '); await page.keyboard.press('Delete'); await drawn(page);
  assert.deepEqual(await tracked(), [[null, ['The ', ''], ['quick ', 'del'], ['brown fox.', ''], [' Added.', 'ins']]]);
  const ins = (await paras(page))[0].runs[3].marks.ins;
  assert.equal(ins.author, 'Test Writer');
  assert.match(ins.date, /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(await page.locator('.pmdoc .flow ins.trk').textContent(), ' Added.');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.pmdoc .flow del.trk')).textDecorationLine), 'line-through');
  // what I typed myself and delete again just goes
  await toEnd(page); await page.keyboard.type('xyz'); for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace'); await drawn(page);
  assert.deepEqual(await tracked(), [[null, ['The ', ''], ['quick ', 'del'], ['brown fox.', ''], [' Added.', 'ins']]]);
  // typing over a selection is a deletion and an insertion
  await select(page, 'brown'); await page.keyboard.type('red'); await drawn(page);
  assert.deepEqual((await tracked())[0].slice(1), [['The ', ''], ['quick brown', 'del'], ['red', 'ins'], [' fox.', ''], [' Added.', 'ins']], 'deletions side by side are one change');
});

test('the three ways of looking at tracked changes', async () => {
  await act(page, 'view-final');
  assert.deepEqual(await shown(), ['The red fox. Added.']);
  await act(page, 'view-original');
  assert.deepEqual(await shown(), ['The quick brown fox.']);
  await tab(page, 'review');
  await tool(page, 'view-mode'); await pick(page, 'All changes marked');
  assert.deepEqual(await shown(), ['The quick brownred fox. Added.']);
});

test('the Changes list: one card for each change, accepted or rejected one at a time or all together', async () => {
  await side('changes');
  assert.equal(await page.textContent('#sideTabs [data-tab="changes"] .n'), '3');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#sideBody .tcard')].map((c) => c.dataset.type)), ['del', 'ins', 'ins']);
  assert.match(await page.locator('#sideBody .tcard').first().innerText(), /Test Writer[\s\S]*Deleted: quick brown/);
  // reject the deletion: the words are back for good
  await page.locator('#sideBody .tcard').first().locator('[data-act="reject"]').click(); await drawn(page);
  assert.deepEqual((await tracked())[0].slice(1), [['The quick brown', ''], ['red', 'ins'], [' fox.', ''], [' Added.', 'ins']]);
  // accept the one the cursor is in, from the tools
  await select(page, 'red', { collapse: 'end' });
  await tool(page, 'accept');
  assert.deepEqual((await tracked())[0].slice(1), [['The quick brownred fox.', ''], [' Added.', 'ins']]);
  // "next change" selects the one that is left
  await ev(page, () => window.insys.mainEd().goTo(1));
  await tool(page, 'next-change');
  assert.equal(await ev(page, () => { const s = window.insys.mainEd().state; return s.doc.textBetween(s.selection.from, s.selection.to); }), ' Added.');
  await act(page, 'reject-all');
  assert.deepEqual(await tracked(), [[null, ['The quick brownred fox.', '']]]);
  assert.equal(await page.locator('#sideBody .tcard').count(), 0);
  await key(page, 'Mod+z');
  assert.equal((await tracked())[0].length, 3, 'rejecting everything is one step to undo');
  await act(page, 'accept-all');
  assert.deepEqual(await tracked(), [[null, ['The quick brownred fox. Added.', '']]]);
});

test('a new paragraph and a joined paragraph are tracked too', async () => {
  await fresh(['One two', 'Three']);
  await act(page, 'track');
  await select(page, 'One', { collapse: 'end' }); await page.keyboard.press('Enter'); await drawn(page);
  assert.deepEqual(await tracked(), [['ins', ['One', '']], [null, [' two', '']], [null, ['Three', '']]]);
  await select(page, 'Three', { collapse: 'start' }); await page.keyboard.press('Backspace'); await drawn(page);
  assert.deepEqual(await tracked(), [['ins', ['One', '']], ['del', [' two', '']], [null, ['Three', '']]]);
  await act(page, 'reject-all');
  assert.deepEqual(await texts(page), ['One two', 'Three']);
  await key(page, 'Mod+z');
  await act(page, 'accept-all');
  assert.deepEqual(await texts(page), ['One', ' twoThree']);
  await act(page, 'track');
  assert.equal(await page.textContent('#stTrack'), 'Track changes: off');
  await toEnd(page); await page.keyboard.type('!'); await drawn(page);
  assert.deepEqual((await tracked())[1], [null, [' twoThree!', '']], 'with tracking off, typing is just typing');
});

test('comments: written against a piece of text, answered, resolved and deleted', async () => {
  await fresh(['Please check this sentence carefully.', 'And this one.']);
  await select(page, 'this sentence');
  await key(page, 'Mod+Alt+m');
  assert.equal(await page.locator('#sideBody .ccard.draft .cquote').textContent(), 'this sentence');
  await page.fill('#draftText', 'Is this right?');
  await page.click('#postComment'); await drawn(page);
  const comments = () => docJson(page).then((d) => Object.values(d.attrs.comments));
  let list = await comments();
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].author, list[0].initials, list[0].text, list[0].done, list[0].parent], ['Test Writer', 'TW', 'Is this right?', false, null]);
  const run = (await paras(page))[0].runs.find((r) => r.text === 'this sentence');
  assert.equal(run.marks.comment.id, list[0].id);
  assert.equal(await page.locator('.pmdoc .flow .cmt, .pmdoc .flow [data-comment]').first().textContent(), 'this sentence');
  assert.equal(await page.textContent('#sideTabs [data-tab="comments"] .n'), '1');
  // a reply, posted with Ctrl+Enter
  const card = page.locator(`#sideBody .ccard[data-id="${list[0].id}"]`);
  await card.locator('textarea').fill('Yes, checked.');
  await card.locator('textarea').press('Control+Enter'); await drawn(page);
  list = await comments();
  assert.equal(list.length, 2);
  assert.equal(list[1].parent, list[0].id);
  assert.deepEqual(await card.locator('.ctext').allTextContents(), ['Is this right?', 'Yes, checked.']);
  // a second comment, from the tool this time; Escape drops a draft
  await select(page, 'And this');
  await tab(page, 'review'); await tool(page, 'comment');
  await page.fill('#draftText', 'never posted'); await page.locator('#draftText').press('Escape'); await drawn(page);
  assert.equal((await comments()).length, 2);
  await tool(page, 'comment');
  await page.fill('#draftText', 'Second thought'); await page.locator('#draftText').press('Control+Enter'); await drawn(page);
  assert.equal(await page.locator('#sideBody .ccard:not(.draft)').count(), 2);
  assert.equal(await page.locator('#sideBody .panebar .count').textContent(), '2 open');
  // resolve the first one
  await card.locator('[data-act="resolve"]').click(); await drawn(page);
  assert.equal((await comments())[0].done, true);
  assert.equal(await page.locator('#sideBody .panebar .count').textContent(), '1 open');
  // a click on a card selects the text it is about
  await page.locator('#sideBody .ccard', { hasText: 'Second thought' }).locator('.cquote').click(); await drawn(page);
  assert.equal(await ev(page, () => { const s = window.insys.mainEd().state; return s.doc.textBetween(s.selection.from, s.selection.to) || s.doc.textBetween(s.selection.$from.start(), s.selection.$from.end()); }).then((t) => t.includes('And this')), true);
  // hide and show the marks in the text
  await tool(page, 'show-comments');
  assert.equal(await ev(page, () => window.insys.app.doc.view.comments), false);
  await tool(page, 'show-comments');
  // delete the first, with its reply
  await card.locator('[data-act="delete"]').click(); await drawn(page);
  if (await page.locator('#dialogs .dlg').count()) await ok(page);
  list = await comments();
  assert.deepEqual(list.map((c) => c.text), ['Second thought']);
  assert.ok(!(await paras(page))[0].runs.some((r) => r.marks.comment), 'the mark on the text went with it');
  await key(page, 'Mod+z');
  assert.equal((await comments()).length, 3, 'and Undo brings the comment back');
});

test('find: counts and steps through what it finds, with match case, whole words and patterns', async () => {
  await fresh(['The cat sat on the mat.', 'Cats like the CAT flap; concatenate.', 'Call 555-0134 or 555-0199.']);
  await key(page, 'Mod+f');
  assert.equal(await page.isVisible('#findbar'), true);
  assert.equal(await page.isHidden('#replaceRow'), true);
  const count = async (text) => { await page.fill('#findText', text); await page.locator('#findText').press('Enter'); await drawn(page); return page.textContent('#findCount'); };
  const total = async () => { await drawn(page); return (await page.textContent('#findCount')).replace(/^\d+ of /, ''); };
  assert.equal(await count('cat'), '1 of 4');
  assert.equal(await page.locator('.pmdoc .find-hit').count(), 4);
  await page.click('#findNext'); await drawn(page);
  assert.equal(await page.textContent('#findCount'), '2 of 4');
  await page.locator('#findText').press('Enter'); await drawn(page);
  assert.equal(await page.textContent('#findCount'), '3 of 4');
  assert.equal(await page.locator('.pmdoc .find-current').textContent(), 'CAT');
  await page.locator('#findText').press('Shift+Enter'); await page.click('#findPrev'); await page.click('#findPrev'); await drawn(page);
  assert.equal(await page.textContent('#findCount'), '4 of 4', 'going back from the first one comes round to the last');
  assert.equal(await page.locator('.pmdoc .find-current').textContent(), 'cat');
  await page.click('#findCase');
  assert.equal(await total(), '2', 'match case: cat and concatenate');
  await page.click('#findWord');
  assert.equal(await total(), '1');
  await page.click('#findCase');
  assert.equal(await total(), '2', 'whole words, any case: cat and CAT');
  await page.click('#findWord');
  assert.equal(await total(), '4');
  await page.click('#findRegex'); await drawn(page);
  assert.equal(await count('\\d{3}-\\d{4}'), '1 of 2');
  assert.equal(await page.locator('.pmdoc .find-current').textContent(), '555-0134');
  const bad = await count('(unclosed');
  assert.equal(await page.locator('.pmdoc .find-hit').count(), 0, `a pattern that cannot be read finds nothing instead of failing (${bad})`);
  await page.click('#findRegex');
  const none = await count('zebra');
  assert.equal(await page.locator('.pmdoc .find-hit').count(), 0, none);
  assert.equal(await page.isDisabled('#findNext'), true);
  await page.locator('#findText').press('Escape'); await drawn(page);
  assert.equal(await page.isHidden('#findbar'), true);
  assert.equal(await page.locator('.pmdoc .find-hit').count(), 0, 'the marks go when the bar closes');
});

test('replace: one at a time, all at once, with patterns, and as tracked changes', async () => {
  await fresh(['red fish, red boat, Red sky', 'dates: 2026-03-01 and 2025-12-31']);
  await key(page, 'Mod+h');
  assert.equal(await page.isVisible('#replaceRow'), true);
  for (const id of ['findCase', 'findWord', 'findRegex']) if (await page.evaluate((id) => document.getElementById(id).classList.contains('on') || document.getElementById(id).getAttribute('aria-pressed') === 'true', id)) await page.click(`#${id}`);
  await page.fill('#findText', 'red'); await page.locator('#findText').press('Enter'); await drawn(page);
  await page.fill('#replaceText', 'blue');
  await page.click('#replaceOne'); await drawn(page);
  assert.equal((await texts(page))[0], 'blue fish, red boat, Red sky');
  assert.equal(await page.textContent('#findCount'), '1 of 2');
  await page.click('#findCase');
  await page.click('#replaceAll'); await drawn(page);
  assert.equal((await texts(page))[0], 'blue fish, blue boat, Red sky');
  await page.click('#findCase');
  await ev(page, () => window.insys.mainEd().focus());
  await key(page, 'Mod+z');
  assert.equal((await texts(page))[0], 'blue fish, red boat, Red sky', 'Replace all is one step to undo');
  await key(page, 'Mod+y');
  // a pattern with groups
  await page.click('#findRegex');
  await page.fill('#findText', '(\\d{4})-(\\d{2})-(\\d{2})'); await page.locator('#findText').press('Enter'); await drawn(page);
  await page.fill('#replaceText', '$3/$2/$1');
  await page.click('#replaceAll'); await drawn(page);
  assert.equal((await texts(page))[1], 'dates: 01/03/2026 and 31/12/2025');
  await page.click('#findRegex');
  // tracked
  await act(page, 'track');
  await page.fill('#findText', 'fish'); await page.locator('#findText').press('Enter'); await drawn(page);
  await page.fill('#replaceText', 'whale');
  await page.click('#replaceAll'); await drawn(page);
  assert.deepEqual((await tracked())[0].slice(1), [['blue ', ''], ['fish', 'del'], ['whale', 'ins'], [', blue boat, Red sky', '']]);
  await page.locator('#findText').press('Escape');
});

test('word count, for the document and for the selection', async () => {
  await fresh(['One two three.', 'Four five']);
  await page.waitForFunction(() => document.getElementById('stWords').textContent === '5 words');
  await select(page, 'two three');
  await page.waitForFunction(() => /2 of 5 words/.test(document.getElementById('stWords').textContent));
  await key(page, 'Mod+Shift+g');
  assert.equal(await dialogTitle(page), 'Word count');
  const rows = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#dialogs .dlg tr')].slice(1).map((tr) => [tr.children[0].textContent, [tr.children[1].textContent, tr.children[2].textContent]])));
  assert.deepEqual(rows.Words, ['5', '2']);
  assert.deepEqual(rows['Characters with spaces'], ['23', '9']);
  assert.deepEqual(rows['Characters without spaces'], ['20', '8']);
  assert.deepEqual(rows.Paragraphs, ['2', '1']);
  assert.equal(rows.Pages[0], '1');
  await page.keyboard.press('Escape');
});

test('language and spelling', async () => {
  await fresh(['Bonjour tout le monde']);
  assert.equal(await page.textContent('#stLang'), 'English (United States)');
  assert.equal(await page.getAttribute('.pmdoc .ProseMirror', 'spellcheck'), 'true');
  await page.click('#stLang');
  assert.equal(await dialogTitle(page), 'Language of the document');
  await field(page, 'lang', 'fr-FR');
  await ok(page);
  assert.equal(await page.textContent('#stLang'), 'French');
  assert.equal((await docJson(page)).attrs.settings.lang, 'fr-FR');
  assert.equal(await page.getAttribute('.pmdoc .ProseMirror', 'lang'), 'fr-FR');
  await key(page, 'F7');
  assert.equal(await page.getAttribute('.pmdoc .ProseMirror', 'spellcheck'), 'false');
  await key(page, 'F7');
  assert.equal(await page.getAttribute('.pmdoc .ProseMirror', 'spellcheck'), 'true');
});

test('a locked document can be read but not changed', async () => {
  await fresh(['Hands off.']);
  await tab(page, 'review'); await tool(page, 'read-only');
  assert.equal(await page.isVisible('#stLock'), true);
  await toEnd(page); await page.keyboard.type(' more'); await page.keyboard.press('Backspace'); await drawn(page);
  await tab(page, 'home');
  assert.equal(await page.isDisabled('#ribbon [data-id="bold"]'), true);
  await ev(page, () => window.insys.act('bold'));
  assert.deepEqual(await paras(page).then((p) => p.map((x) => [x.text, x.runs.length])), [['Hands off.', 1]]);
  await page.click('#stLock'); await drawn(page);
  assert.equal(await page.isHidden('#stLock'), true);
  await toEnd(page); await page.keyboard.type(' ok'); await drawn(page);
  assert.deepEqual(await texts(page), ['Hands off. ok']);
});

test('Go to page puts the cursor at the top of that page', async () => {
  await fresh(Array.from({ length: 70 }, (_, i) => `Line number ${i + 1}`));
  await settle(page);
  assert.equal(await page.textContent('#stPage'), 'Page 3 of 3');
  await key(page, 'Mod+g');
  assert.equal(await dialogTitle(page), 'Go to page');
  await field(page, 'page', 2);
  await ok(page);
  assert.equal(await page.textContent('#stPage'), 'Page 2 of 3');
  const line = await ev(page, () => window.insys.mainEd().state.selection.$from.parent.textContent);
  assert.match(line, /^Line number \d+$/);
  const n = Number(line.split(' ')[2]);
  assert.ok(n > 25 && n < 40, `the first line of page 2 (${line})`);
});

test('nothing went wrong in the page while all this was done', () => {
  assert.deepEqual(app.errors, []);
});
