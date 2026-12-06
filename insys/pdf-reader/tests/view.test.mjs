import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, shutdown, open, fixture, output } from './helpers.mjs';

let s;
before(async () => { s = await launch(); });
after(async () => { await s.close(); await shutdown(); });
const app = (fn, arg) => s.page.evaluate(fn, arg);

// The main button must stand out: the app's colour behind it and text that can be read on it.
const mainButton = (within) => s.page.evaluate((within) => {
  const b = [...document.querySelectorAll(`${within} button.primary`)].find((el) => el.offsetParent);
  const c = getComputedStyle(b), probe = document.createElement('i');
  probe.style.color = 'var(--accent)'; document.body.append(probe);
  const accent = getComputedStyle(probe).color; probe.remove();
  return { bg: c.backgroundColor, color: c.color, accent };
}, within);

test('the main button on the welcome card is in the app colour with readable text', async () => {
  const b = await mainButton('#welcome .card');
  assert.equal(b.bg, b.accent);
  assert.notEqual(b.color, b.bg);
});

test('opens a PDF and shows its pages, thumbnails and bookmarks', async () => {
  assert.equal(await open(s.page, fixture('basic.pdf'), 'basic.pdf'), true);
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 5);
  assert.equal(await s.page.locator('#pageCount').textContent(), '/ 5');
  await s.page.waitForSelector('#thumbs .thumb canvas');
  assert.equal(await s.page.locator('#thumbs .thumb').count(), 5);
  await s.page.click('.tab[data-tab="outline"]');
  await s.page.waitForSelector('#outline .ol-item');
  assert.deepEqual(await s.page.locator('#outline .ol-item').allTextContents(), ['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Chapter 5']);
  await s.page.locator('#outline .ol-item').nth(3).click();
  await s.page.waitForFunction(() => window.insysApp.viewer.currentPageNumber === 4);
  await s.page.click('.tab[data-tab="thumbs"]');
  assert.match(await s.page.title(), /^basic\.pdf - InSys PDF Reader$/);
});

test('saving an unchanged document writes the original bytes', async () => {
  assert.ok((await output(s.page)).equals(fixture('basic.pdf')));
});

test('page navigation by number, buttons and thumbnails', async () => {
  await s.page.fill('#pageNumber', '3');
  await s.page.press('#pageNumber', 'Enter');
  await s.page.waitForFunction(() => window.insysApp.viewer.currentPageNumber === 3);
  await s.page.click('[data-action="next-page"]');
  await s.page.waitForFunction(() => window.insysApp.viewer.currentPageNumber === 4);
  await s.page.click('[data-action="prev-page"]');
  await s.page.waitForFunction(() => window.insysApp.viewer.currentPageNumber === 3);
  await s.page.locator('#thumbs .thumb').nth(0).click();
  await s.page.waitForFunction(() => window.insysApp.viewer.currentPageNumber === 1);
  await s.page.fill('#pageNumber', '99');
  await s.page.press('#pageNumber', 'Enter');
  assert.equal(await s.page.inputValue('#pageNumber'), '1');
});

test('zoom in, out, fit width and fit page', async () => {
  await s.page.selectOption('#zoomSelect', '1');
  assert.equal(await app(() => window.insysApp.viewer.currentScale), 1);
  await s.page.click('[data-action="zoom-in"]');
  assert.equal(await app(() => window.insysApp.viewer.currentScale), 1.2);
  assert.equal(await s.page.locator('#zoomSelect option:checked').textContent(), '120%');
  await s.page.click('[data-action="zoom-out"]');
  assert.equal(await app(() => window.insysApp.viewer.currentScale), 1);
  await s.page.selectOption('#zoomSelect', 'page-width');
  const w = await app(() => { const v = window.insysApp.viewer; return [v.getPageView(0).div.offsetWidth, v.container.clientWidth]; });
  assert.ok(w[0] > w[1] * 0.9 && w[0] <= w[1], `page width ${w[0]} should fill ${w[1]}`);
  await s.page.selectOption('#zoomSelect', 'page-fit');
  const hh = await app(() => { const v = window.insysApp.viewer; return [v.getPageView(0).div.offsetHeight, v.container.clientHeight]; });
  assert.ok(hh[0] <= hh[1], 'whole page fits');
});

test('find counts matches and moves between them', async () => {
  await s.page.click('[data-action="find"]');
  await s.page.fill('#findInput', 'quick brown');
  await s.page.waitForFunction(() => /of 60/.test(document.getElementById('findCount').textContent));
  assert.equal(await s.page.locator('#findCount').textContent(), '1 of 60');
  await s.page.press('#findInput', 'Enter');
  await s.page.waitForFunction(() => /^2 of 60/.test(document.getElementById('findCount').textContent));
  await s.page.fill('#findInput', 'UNIQUE-MARKER-004');
  await s.page.waitForFunction(() => window.insysApp.viewer.currentPageNumber === 4);
  assert.equal(await s.page.locator('#findCount').textContent(), '1 of 1');
  await s.page.waitForSelector('.textLayer .highlight');
  await s.page.fill('#findInput', 'zebra-not-here');
  await s.page.waitForFunction(() => document.getElementById('findCount').textContent === 'Not found');
  await s.page.fill('#findInput', 'unique-marker');
  await s.page.check('#findCase');
  await s.page.waitForFunction(() => document.getElementById('findCount').textContent === 'Not found');
  await s.page.uncheck('#findCase');
  await s.page.waitForFunction(() => /of 5/.test(document.getElementById('findCount').textContent));
  await s.page.click('[data-action="find-close"]');
  assert.equal(await s.page.locator('#findbar').isHidden(), true);
});

test('text on the page can be selected', async () => {
  await s.page.selectOption('#zoomSelect', '1');
  await s.page.locator('#thumbs .thumb').nth(0).click();
  await s.page.waitForSelector('.page[data-page-number="1"] .textLayer span');
  const texts = await s.page.locator('.page[data-page-number="1"] .textLayer span').allTextContents();
  assert.ok(texts.some((t) => t.includes('Page 1 heading')));
});

test('a password-protected file asks for the password, rejects a wrong one, opens with the right one', async () => {
  const opening = open(s.page, fixture('locked-user.pdf'), 'locked-user.pdf');
  await s.page.waitForSelector('.dlg input[type="password"]');
  await s.page.fill('.dlg input[type="password"]', 'wrong');
  await s.page.click('.dlg button.primary');
  await s.page.waitForFunction(() => /not right/.test(document.querySelector('.dlg')?.textContent || ''));
  await s.page.fill('.dlg input[type="password"]', 'open-sesame');
  await s.page.click('.dlg button.primary');
  assert.equal(await opening, true);
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 2);
  assert.deepEqual(await app(() => window.insysApp.doc.security), { userPassword: 'open-sesame' });
  assert.equal(await app(() => window.insysApp.doc.locked), false);
});

test('cancelling the password prompt leaves the current document open', async () => {
  const opening = open(s.page, fixture('locked-user.pdf'), 'again.pdf');
  await s.page.waitForSelector('.dlg input[type="password"]');
  await s.page.click('.dlg .buttons button:not(.primary)');
  assert.equal(await opening, false);
  assert.equal(await app(() => window.insysApp.doc.name), 'locked-user.pdf');
});

test('a file locked against changes by its author opens read-only', async () => {
  assert.equal(await open(s.page, fixture('locked-owner.pdf'), 'locked-owner.pdf'), true);
  assert.equal(await app(() => window.insysApp.doc.locked), true);
  await s.page.waitForFunction(() => /not allowed changes/.test(document.getElementById('notice').textContent));
  // editing commands refuse
  await s.page.click('[data-action="rotate-right"]');
  await s.page.waitForSelector('.dlg');
  assert.match(await s.page.locator('.dlg h2').textContent(), /locked by its author/);
  await s.page.click('.dlg button.primary');
});

test('something that is not a PDF is refused with a message', async () => {
  assert.equal(await open(s.page, Buffer.from('hello, I am not a pdf'), 'notes.txt'), false);
  await s.page.waitForSelector('.toast.error');
  assert.match(await s.page.locator('.toast.error').last().textContent(), /not a PDF/);
  const broken = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 65)]);
  assert.equal(await open(s.page, broken, 'broken.pdf'), false);
  assert.match(await s.page.locator('.toast.error').last().textContent(), /could not be opened/);
});

test('dark theme can be chosen and is remembered', async () => {
  await app(() => window.insysApp.run('theme-dark'));
  assert.equal(await app(() => document.documentElement.dataset.theme), 'dark');
  await s.page.reload();
  await s.page.waitForFunction(() => document.body.dataset.ready === '1');
  assert.equal(await app(() => document.documentElement.dataset.theme), 'dark');
  await app(() => window.insysApp.run('theme-light'));
});

test('no errors were logged', () => { assert.deepEqual(s.errors.filter((e) => !/password|Invalid PDF|InvalidPDF|FormatError|XRef|trailer/i.test(e)), []); });

test('the main button in a dialog is in the app colour with readable text', async () => {
  if (!(await app(() => !!window.insysApp.doc))) await open(s.page, fixture('basic.pdf'), 'basic.pdf');
  await app(() => { window.insysApp.run('compress'); });
  await s.page.waitForSelector('.dlg button.primary');
  const b = await mainButton('.dlg');
  assert.equal(b.bg, b.accent);
  assert.notEqual(b.color, b.bg);
  await s.page.keyboard.press('Escape');
  await s.page.waitForSelector('.dlg', { state: 'detached' });
});
