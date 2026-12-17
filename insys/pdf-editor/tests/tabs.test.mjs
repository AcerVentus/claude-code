// Several documents open at once, each in a tab of its own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, shutdown, open, fixture, output, writeOut, pdfText, pixelAt, clickAt, drag, py } from './helpers.mjs';

let s;
before(async () => { s = await launch(); });
after(async () => { await s.close(); await shutdown(); });
const app = (fn, arg) => s.page.evaluate(fn, arg);
const tabs = () => s.page.locator('#doctabList .ix-doctab');
const names = () => s.page.locator('#doctabList .ix-doctab .nm').allTextContents();
const activeName = () => s.page.locator('#doctabList .ix-doctab.active .nm').textContent();
const shown = (pages) => s.page.waitForFunction((n) => window.insysApp.viewer.pagesCount === n && !!document.querySelector('.pdfViewer .page[data-loaded="true"] canvas'), pages, { timeout: 20000 });
const tab = (name) => s.page.locator('#doctabList .ix-doctab', { has: s.page.locator('.nm', { hasText: new RegExp(`^${name.replace(/\./g, '\\.')}$`) }) });
const save = async (name) => writeOut(name, await output(s.page));
const closeAll = () => app(async () => { for (const d of [...window.insysApp.docs]) await window.insysApp.closeTab(d, { ask: false }); });
const typeText = async (x, y, text) => {
  await s.page.click('#toolbar [data-tool="text"]');
  await clickAt(s.page, 1, x, y);
  await s.page.waitForSelector('textarea.textEditor');
  await s.page.keyboard.type(text);
  await s.page.keyboard.press('Escape');
  await s.page.waitForFunction(() => !document.querySelector('textarea.textEditor'));
  await s.page.click('#toolbar [data-tool="select"]');
};

test('with nothing open there is no tab row', async () => {
  assert.equal(await s.page.locator('#doctabs').isHidden(), true);
  assert.equal(await s.page.locator('#welcome').isVisible(), true);
});

test('a second PDF opens in a tab of its own and the first one stays open', async () => {
  assert.equal(await open(s.page, fixture('basic.pdf'), 'basic.pdf'), true);
  assert.equal(await s.page.locator('#doctabs').isVisible(), true);
  assert.deepEqual(await names(), ['basic.pdf']);
  assert.equal(await open(s.page, fixture('mixed.pdf'), 'mixed.pdf'), true);
  assert.deepEqual(await names(), ['basic.pdf', 'mixed.pdf']);
  assert.equal(await activeName(), 'mixed.pdf');
  assert.equal(await tabs().nth(1).getAttribute('aria-selected'), 'true');
  assert.equal(await tabs().nth(0).getAttribute('aria-selected'), 'false');
  assert.equal(await app(() => window.insysApp.docs.length), 2);
  assert.match(await s.page.title(), /^mixed\.pdf - /);
  const mixedPages = await app(() => window.insysApp.viewer.pagesCount);
  assert.notEqual(mixedPages, 5);
  // the tab row sits at the very top, above the app bar
  const rowBox = await s.page.locator('#doctabs').boundingBox(), barBox = await s.page.locator('#mainbar').boundingBox();
  assert.equal(rowBox.y, 0);
  assert.ok(rowBox.y + rowBox.height <= barBox.y + 1);
});

test('clicking a tab shows that document again, at the page, zoom and scroll position it was left at', async () => {
  await tab('basic.pdf').click();
  await shown(5);
  assert.equal(await activeName(), 'basic.pdf');
  assert.match(await s.page.title(), /^basic\.pdf - /);
  assert.equal(await s.page.locator('#thumbs .thumb').count(), 5);
  await s.page.selectOption('#zoomSelect', '1.5');
  await app(() => { window.insysApp.viewer.currentPageNumber = 4; });
  await s.page.waitForTimeout(200);
  await app(() => { window.insysApp.viewer.container.scrollTop += 137; });
  await s.page.waitForTimeout(200);
  const left = await app(() => ({ page: window.insysApp.viewer.currentPageNumber, scale: window.insysApp.viewer.currentScale, top: window.insysApp.viewer.container.scrollTop }));
  assert.equal(left.scale, 1.5);

  await tab('mixed.pdf').click();
  await s.page.waitForFunction(() => window.insysApp.doc.name === 'mixed.pdf' && window.insysApp.viewer.pagesCount !== 5 && window.insysApp.viewer.pagesCount > 0);
  assert.equal(await app(() => window.insysApp.viewer.currentPageNumber), 1, 'the other document is where it was left');
  assert.notEqual(await app(() => window.insysApp.viewer.currentScale), 1.5);

  await tab('basic.pdf').click();
  await shown(5);
  await s.page.waitForFunction((top) => Math.abs(window.insysApp.viewer.container.scrollTop - top) < 3, left.top);
  const back = await app(() => ({ page: window.insysApp.viewer.currentPageNumber, scale: window.insysApp.viewer.currentScale }));
  assert.deepEqual(back, { page: left.page, scale: 1.5 });
  assert.equal(await s.page.locator('#pageNumber').inputValue(), String(left.page));
  assert.match(await s.page.locator('#statusPage').textContent(), new RegExp(`Page ${left.page} of 5`));
});

test('each tab keeps its own changes, its own undo history and its own unsaved mark', async () => {
  await closeAll();
  await open(s.page, fixture('basic.pdf'), 'one.pdf');
  await open(s.page, fixture('basic.pdf'), 'two.pdf');
  await s.page.selectOption('#zoomSelect', '1');
  await typeText(100, 500, 'Only in document two');
  assert.equal(await tab('two.pdf').evaluate((el) => el.classList.contains('dirty')), true);
  assert.equal(await tab('one.pdf').evaluate((el) => el.classList.contains('dirty')), false);
  assert.equal(await s.page.locator('#btnUndo').isDisabled(), false);

  await tab('one.pdf').click();
  await shown(5);
  assert.equal(await s.page.locator('#btnUndo').isDisabled(), true, 'nothing to undo in the untouched document');
  assert.equal(await s.page.locator('.objLayer text').count(), 0, 'the other document\'s text is not drawn here');
  assert.doesNotMatch(await s.page.locator('#statusDoc').textContent(), /Not saved/);
  await s.page.selectOption('#zoomSelect', '1');
  await typeText(100, 540, 'Only in document one');
  const one = await save('tabs-one.pdf');
  assert.match(pdfText(one, 0), /Only in document one/);
  assert.doesNotMatch(pdfText(one, 0), /Only in document two/);

  await tab('two.pdf').click();
  await shown(5);
  await s.page.waitForFunction(() => document.querySelectorAll('.objLayer text').length === 1);
  assert.match(await s.page.locator('#statusDoc').textContent(), /Not saved/);
  const two = await save('tabs-two.pdf');
  assert.match(pdfText(two, 0), /Only in document two/);
  assert.doesNotMatch(pdfText(two, 0), /Only in document one/);
  // undo here takes back only this document's change
  await s.page.click('#btnUndo');
  assert.equal(await app(() => window.insysApp.doc.objs[0].length), 0);
  assert.equal(await app(() => window.insysApp.docs[0].objs[0].length), 1, 'the other document still has its text');
  await s.page.click('#btnRedo');
  assert.equal(await app(() => window.insysApp.doc.objs[0].length), 1);
});

test('closing a tab with unsaved changes asks first; Cancel keeps it, Don\'t save closes it', async () => {
  assert.deepEqual(await names(), ['one.pdf', 'two.pdf']);
  await tab('one.pdf').hover();
  await tab('one.pdf').locator('.x').click(); // not the tab on screen: it is shown so the user sees what is being asked about
  await s.page.waitForSelector('.dlg');
  assert.match(await s.page.locator('.dlg .content').textContent(), /"one\.pdf" has changes that have not been saved/);
  assert.equal(await activeName(), 'one.pdf');
  await s.page.click('.dlg button[data-value="cancel"]');
  assert.deepEqual(await names(), ['one.pdf', 'two.pdf']);
  await tab('one.pdf').hover();
  await tab('one.pdf').locator('.x').click();
  await s.page.click('.dlg button[data-value="discard"]');
  await s.page.waitForFunction(() => window.insysApp.docs.length === 1);
  assert.deepEqual(await names(), ['two.pdf']);
  assert.equal(await activeName(), 'two.pdf');
  await shown(5);
  assert.equal(await app(() => window.insysApp.doc.objs[0][0].text), 'Only in document two');
});

test('closing the last tab goes back to the start screen', async () => {
  await app(() => { window.insysApp.doc.dirty = false; window.insysApp.refresh(); });
  await tab('two.pdf').locator('.x').click();
  await s.page.waitForFunction(() => window.insysApp.docs.length === 0 && !window.insysApp.doc);
  assert.equal(await s.page.locator('#doctabs').isHidden(), true);
  assert.equal(await s.page.locator('#welcome').isVisible(), true);
  assert.equal(await s.page.locator('#toolbar').isHidden(), true);
  assert.equal(await s.page.locator('#thumbs .thumb').count(), 0);
  assert.equal(await s.page.title(), 'InSys PDF Editor');
  assert.equal(await s.page.locator('.pdfViewer .page').count(), 0);
});

test('the keyboard moves between tabs, the middle button closes one, and + opens another', async () => {
  for (const n of ['a.pdf', 'b.pdf', 'c.pdf']) await open(s.page, fixture('basic.pdf'), n);
  assert.equal(await activeName(), 'c.pdf');
  await s.page.keyboard.press('Control+Tab');
  await s.page.waitForFunction(() => window.insysApp.doc.name === 'a.pdf');
  await s.page.keyboard.press('Control+Shift+Tab');
  await s.page.waitForFunction(() => window.insysApp.doc.name === 'c.pdf');
  await s.page.keyboard.press('Control+Shift+Tab');
  await s.page.waitForFunction(() => window.insysApp.doc.name === 'b.pdf');
  // closing the tab on screen shows its neighbour
  await tab('b.pdf').click({ button: 'middle' });
  await s.page.waitForFunction(() => window.insysApp.docs.length === 2);
  assert.deepEqual(await names(), ['a.pdf', 'c.pdf']);
  assert.equal(await activeName(), 'c.pdf');
  await shown(5);
  // closing a tab that is not on screen leaves the one on screen alone
  await tab('a.pdf').click({ button: 'middle' });
  await s.page.waitForFunction(() => window.insysApp.docs.length === 1);
  assert.equal(await activeName(), 'c.pdf');
  const [chooser] = await Promise.all([s.page.waitForEvent('filechooser'), s.page.click('#doctabAdd')]);
  assert.equal(chooser.isMultiple(), true, 'several files can be chosen at once');
  await chooser.setFiles([
    { name: 'picked-1.pdf', mimeType: 'application/pdf', buffer: fixture('mixed.pdf') },
    { name: 'picked-2.pdf', mimeType: 'application/pdf', buffer: fixture('form.pdf') },
  ]);
  await s.page.waitForFunction(() => window.insysApp.docs.length === 3 && window.insysApp.doc.name === 'picked-2.pdf');
  assert.deepEqual(await names(), ['c.pdf', 'picked-1.pdf', 'picked-2.pdf']);
});

test('tabs can be dragged into another order, and the right-click menu closes the others', async () => {
  await s.page.dragAndDrop('#doctabList .ix-doctab:nth-child(3)', '#doctabList .ix-doctab:nth-child(1)', { targetPosition: { x: 8, y: 12 } });
  await s.page.waitForFunction(() => window.insysApp.docs[0].name === 'picked-2.pdf');
  assert.deepEqual(await names(), ['picked-2.pdf', 'c.pdf', 'picked-1.pdf']);
  assert.equal(await activeName(), 'picked-2.pdf', 'moving a tab does not change which document is on screen');
  await tab('c.pdf').click({ button: 'right' });
  await s.page.click('.menu [data-id="tab-close-others"]');
  await s.page.waitForFunction(() => window.insysApp.docs.length === 1);
  assert.deepEqual(await names(), ['c.pdf']);
  assert.equal(await activeName(), 'c.pdf');
  await shown(5);
});

test('something copied in one tab can be pasted into another, pictures included', async () => {
  await closeAll();
  await open(s.page, fixture('basic.pdf'), 'from.pdf');
  await s.page.selectOption('#zoomSelect', '1');
  await app(async (b64) => { await window.insysApp.addImageBytes(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); }, fixture('photo.jpg').toString('base64'));
  await clickAt(s.page, 1, 300, 600);
  await s.page.waitForFunction(() => window.insysApp.doc.objs[0].length === 1 && window.insysApp.sel);
  await s.page.keyboard.press('Control+c');
  await open(s.page, fixture('basic.pdf'), 'to.pdf');
  await s.page.selectOption('#zoomSelect', '1');
  await s.page.locator('#viewerContainer').focus();
  await s.page.keyboard.press('Control+v');
  await s.page.waitForFunction(() => window.insysApp.doc.name === 'to.pdf' && window.insysApp.doc.objs[0].length === 1);
  const o = await app(() => JSON.parse(JSON.stringify(window.insysApp.doc.objs[0][0])));
  assert.equal(o.type, 'image');
  const file = await save('tabs-paste.pdf');
  const c = pixelAt(file, 0, o.x + o.w / 2, o.y + o.h / 2, 10, 10);
  assert.ok(!(c[0] > 245 && c[1] > 245 && c[2] > 245), `the picture is in the second document, got ${c}`);
  // closing the tab it was copied from does not take the picture away from the copy
  await app(() => window.insysApp.closeTab(window.insysApp.docs[0], { ask: false }));
  await s.page.waitForFunction(() => window.insysApp.docs.length === 1);
  const again = await save('tabs-paste2.pdf');
  const c2 = pixelAt(again, 0, o.x + o.w / 2, o.y + o.h / 2, 10, 10);
  assert.deepEqual(c2, c);
});

test('work that goes on after opening still finishes for a tab that is no longer on screen', async () => {
  await closeAll();
  // Comments made in other programs are taken over shortly after opening. Go back to the other tab
  // in the same breath as the file opens, so that work has to finish while its tab is not on screen.
  await open(s.page, fixture('basic.pdf'), 'basic.pdf');
  await app(async (b64) => {
    await window.insysApp.openFile({ name: 'annotated.pdf', path: null, data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) });
    if (window.insysApp.doc.objs.flat().length) throw new Error('the comments were taken over before the tab could be left');
    window.insysApp.activate(window.insysApp.docs[0]);
  }, fixture('annotated.pdf').toString('base64'));
  assert.equal(await activeName(), 'basic.pdf');
  await s.page.waitForFunction(() => window.insysApp.docs[1].objs[0].length === 3, null, { timeout: 10000 });
  await shown(5);
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 5, 'the document on screen was not replaced');
  assert.equal(await app(() => window.insysApp.doc.objs.flat().length), 0);
  await tab('annotated.pdf').click();
  await s.page.waitForFunction(() => window.insysApp.doc.name === 'annotated.pdf' && document.querySelectorAll('.objLayer .obj').length >= 3);
  await s.page.click('.tab[data-tab="comments"]');
  assert.equal(await s.page.locator('#comments .cm').count(), 3);
  await s.page.click('.tab[data-tab="thumbs"]');
});

test('what was typed into a form stays there while another tab is shown', async () => {
  await closeAll();
  await open(s.page, fixture('form.pdf'), 'form.pdf');
  const field = s.page.locator('.annotationLayer input[type="text"]').first();
  await field.fill('Kept across tabs');
  await field.blur();
  await open(s.page, fixture('basic.pdf'), 'basic.pdf');
  await tab('form.pdf').click();
  await s.page.waitForFunction(() => window.insysApp.doc.name === 'form.pdf' && !!document.querySelector('.annotationLayer input[type="text"]'));
  assert.equal(await s.page.locator('.annotationLayer input[type="text"]').first().inputValue(), 'Kept across tabs');
  const file = await save('tabs-form.pdf');
  const values = py(`
import sys, json
from pypdf import PdfReader
print(json.dumps([str(v.get("/V", "")) for v in (PdfReader(sys.argv[1]).get_fields() or {}).values()]))
`, file);
  assert.match(values, /Kept across tabs/);
});

test('a notice about a document comes and goes with its tab', async () => {
  await closeAll();
  await open(s.page, fixture('locked-owner.pdf'), 'locked.pdf');
  await s.page.waitForFunction(() => !document.getElementById('notice').hidden);
  assert.match(await s.page.locator('#notice').textContent(), /has not allowed changes/);
  await open(s.page, fixture('basic.pdf'), 'free.pdf');
  assert.equal(await s.page.locator('#notice').isHidden(), true);
  await tab('locked.pdf').click();
  assert.match(await s.page.locator('#notice').textContent(), /has not allowed changes/);
  assert.match(await s.page.locator('#statusDoc').textContent(), /Read only/);
});

test('a warning about a document can be dismissed, and stays away while the document is open', async () => {
  await closeAll();
  await open(s.page, fixture('locked-owner.pdf'), 'locked.pdf');
  await s.page.waitForFunction(() => !document.getElementById('notice').hidden);
  const stageTop = () => s.page.evaluate(() => document.getElementById('workspace').getBoundingClientRect().top);
  const withWarning = await stageTop();
  // the x sits inside the warning, at its right end, and names itself
  const x = s.page.locator('#noticeClose');
  assert.equal(await x.isVisible(), true);
  assert.equal(await x.getAttribute('aria-label'), 'Dismiss this message');
  const [n, b] = await s.page.evaluate(() => ['notice', 'noticeClose'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }));
  assert.ok(b.right <= n.right && b.left > n.right - 40 && b.top >= n.top && b.bottom <= n.bottom, 'the x is at the right end of the warning');
  await x.click();
  assert.equal(await s.page.locator('#notice').isHidden(), true);
  assert.ok(await stageTop() < withWarning, 'the document gets the room back');
  // it does not come back when the tab is left and returned to
  await open(s.page, fixture('basic.pdf'), 'free.pdf');
  await tab('locked.pdf').click();
  await s.page.waitForTimeout(200);
  assert.equal(await s.page.locator('#notice').isHidden(), true);
  assert.match(await s.page.locator('#statusDoc').textContent(), /Read only/, 'the status bar still says the document is read only');
  // a document opened afresh shows its warning again, and the keyboard can dismiss it too
  await closeAll();
  await open(s.page, fixture('locked-owner.pdf'), 'locked.pdf');
  await s.page.waitForFunction(() => !document.getElementById('notice').hidden);
  await s.page.focus('#noticeClose');
  await s.page.keyboard.press('Enter');
  assert.equal(await s.page.locator('#notice').isHidden(), true);
});

test('many tabs stay on one row: they scroll, the one on screen is in view, and + stays reachable', async () => {
  await closeAll();
  for (let i = 1; i <= 14; i++) await open(s.page, fixture('form.pdf'), `document number ${i}.pdf`);
  const m = await app(() => {
    const row = document.getElementById('doctabs').getBoundingClientRect(), list = document.getElementById('doctabList');
    const cur = list.querySelector('.active').getBoundingClientRect(), l = list.getBoundingClientRect(), add = document.getElementById('doctabAdd').getBoundingClientRect();
    return { rowH: row.height, scrolls: list.scrollWidth > list.clientWidth, curIn: cur.left >= l.left - 1 && cur.right <= l.right + 1, addIn: add.right <= innerWidth && add.width > 0, tops: new Set([...list.children].map((t) => Math.round(t.getBoundingClientRect().bottom))).size };
  });
  assert.deepEqual(m, { rowH: 36, scrolls: true, curIn: true, addIn: true, tops: 2 }); // the tab on screen is 1px taller: it joins the bar below
  await tabs().first().scrollIntoViewIfNeeded();
  // hovering a tab changes colours only: no tab moves or changes size
  const boxes = () => app(() => [...document.querySelectorAll('#doctabList .ix-doctab')].slice(0, 4).map((t) => { const r = t.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }));
  const beforeHover = await boxes();
  await tabs().nth(1).hover();
  await s.page.waitForTimeout(200);
  assert.deepEqual(await boxes(), beforeHover);
  await closeAll();
});

test('no errors were logged', () => { assert.deepEqual(s.errors, []); });
