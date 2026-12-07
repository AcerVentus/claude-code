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
  assert.match(await s.page.title(), /^basic\.pdf - InSys PDF Editor$/);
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

test('bars and menus give calm hover feedback: colours ease, nothing moves', async () => {
  const read = (sel) => s.page.evaluate((sel) => {
    const el = document.querySelector(sel), c = getComputedStyle(el), r = el.getBoundingClientRect();
    return { props: c.transitionProperty, ms: parseFloat(c.transitionDuration) * 1000, box: [r.x, r.y, r.width, r.height], bg: c.backgroundColor };
  }, sel);
  for (const sel of ['#mainbar [data-action="open"]', '#toolbar [data-tool="hand"]', '#sidebar .tab']) {
    const before = await read(sel);
    assert.match(before.props, /background-color/, `${sel} eases its background`);
    assert.ok(before.ms > 50 && before.ms < 250, `${sel} takes a short moment, got ${before.ms}ms`);
    await s.page.hover(sel);
    await s.page.waitForTimeout(260);
    const over = await read(sel);
    assert.deepEqual(over.box, before.box, `${sel} does not move or resize when hovered`);
  }
  await s.page.hover('#toolbar [data-tool="hand"]');
  await s.page.waitForTimeout(260);
  const hovered = (await read('#toolbar [data-tool="hand"]')).bg;
  await s.page.mouse.move(700, 500);
  await s.page.waitForTimeout(260);
  assert.notEqual((await read('#toolbar [data-tool="hand"]')).bg, hovered, 'the highlight goes away again');
});

test('undo and redo icons are mirror images of one clean arrow', async () => {
  const paths = await s.page.evaluate(() => ['undo', 'redo'].map((a) => [...document.querySelectorAll(`#mainbar [data-action="${a}"] svg path`)].map((p) => { const b = p.getBBox(); return [b.x, b.y, b.width, b.height].map((n) => Math.round(n * 10) / 10); })));
  const [undo, redo] = paths;
  assert.equal(undo.length, 2); assert.equal(redo.length, 2);
  // the arrow head and the curve meet at the same height, and redo mirrors undo about the middle (x = 12)
  assert.equal(undo[0][1] + undo[0][3] / 2, undo[1][1], 'the curve starts at the tip of the arrow head');
  undo.forEach((u, i) => { const r = redo[i]; assert.ok(Math.abs((24 - (u[0] + u[2])) - r[0]) < 0.2 && u[1] === r[1] && Math.abs(u[2] - r[2]) < 0.2, `part ${i} mirrors: ${u} vs ${r}`); });
});

test('the drawing pointer is one that stays visible on dark areas', async () => {
  if (!(await app(() => !!window.insysApp.doc))) await open(s.page, fixture('basic.pdf'), 'basic.pdf');
  await s.page.click('#toolbar [data-tool="rect"]');
  await s.page.waitForSelector('.objLayer');
  const cursor = await s.page.evaluate(() => getComputedStyle(document.querySelector('.objLayer')).cursor);
  assert.match(cursor, /^url\(.*\) 12 12, crosshair$/, cursor);
  await s.page.click('#toolbar [data-tool="select"]');
});
