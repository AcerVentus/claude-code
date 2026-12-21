// The window on a narrow screen, and exporting a range of pages: the top bar is always one row
// with nothing cut off, and a PDF can be made of the pages typed as a range such as 2-5, 8.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, settle, ev, act, select, key, typeLines, dialogTitle, field, dlg, ok, pages } from './helpers-ui.mjs';

let app, page;
after(async () => { await app?.close(); });
async function open(width, height, lines = []) {
  await app?.close();
  app = await launch({ width, height });
  page = app.page;
  await ev(page, () => window.insys.mainEd().focus());
  if (lines.length) await typeLines(page, lines);
  await settle(page);
}
const bar = () => page.evaluate(() => {
  const row = document.getElementById('mainbar'), more = document.getElementById('mainMore'), tray = row.querySelector('.ix-tray');
  const edge = Math.min(row.getBoundingClientRect().right, innerWidth) + 0.5;
  const name = (e) => e.id || e.className;
  const inRow = [...row.children].filter((e) => e !== more && e !== tray);
  return {
    more: !more.hidden, open: !tray.hidden, height: row.offsetHeight, away: [...tray.children].map(name), inRow: inRow.map(name),
    cut: [...row.children].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.left < 0 || b.right > edge); }).map(name),
    tabs: [...document.querySelectorAll('#rtabs .rtab')].filter((t) => !t.hidden).map((t) => t.textContent),
  };
});
const toasts = () => page.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | '));

test('the top bar is one row with nothing cut off, down to the smallest window', async () => {
  await open(1440, 900);
  const wide = await bar();
  assert.deepEqual([wide.more, wide.away, wide.cut], [false, [], []]);
  assert.ok(await page.isVisible('#mainbar .ix-mark > span'), 'a wide window shows the name of the app');
  // 900 is the smallest window; on Windows its frame leaves about 884 for the page
  for (const width of [1000, 900, 884]) {
    await page.setViewportSize({ width, height: 600 });
    await drawn(page);
    const b = await bar();
    assert.deepEqual(b.cut, [], `at ${width} pixels wide`);
    assert.equal(b.height, wide.height);
    assert.deepEqual([b.more, b.away], [false, []], `at ${width} everything is still in the bar`);
  }
  assert.deepEqual(app.errors, []);
});

test('when a tab for a table appears on a narrow window, the buttons at the right go under "More" and come back after', async () => {
  await open(884, 600, ['Above the table']);
  const before = await bar();
  await ev(page, () => { const { mainEd, commands } = window.insys; mainEd().exec(commands.insertTable(2, 2)); });
  await settle(page);
  let b = await bar();
  assert.ok(b.tabs.includes('Table'));
  assert.deepEqual(b.cut, [], 'nothing hangs over the edge');
  assert.equal(b.more, true);
  assert.deepEqual(b.away.filter((n) => n !== 'sep'), ['btnPrint', 'btnPdf'], 'the last buttons moved, in their own order');
  assert.deepEqual(b.inRow.slice(0, before.inRow.indexOf('grow') + 1), before.inRow.slice(0, before.inRow.indexOf('grow') + 1), 'the tabs and what is left of them never move');
  // the buttons under "More" work
  await page.evaluate(() => { window.printed = 0; window.print = () => { window.printed++; }; });
  await page.click('#mainMore');
  assert.equal((await bar()).open, true);
  const box = await page.locator('#mainbar .ix-tray').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 884, 'the tray lies inside the window');
  await page.click('#mainbar .ix-tray #btnPrint');
  await page.waitForFunction(() => window.printed === 1);
  await page.keyboard.press('Escape');
  // out of the table: its tab goes and the buttons are back
  await select(page, 'Above', { collapse: 'start' });
  await settle(page);
  b = await bar();
  assert.ok(!b.tabs.includes('Table'));
  assert.deepEqual([b.more, b.away, b.cut], [false, [], []]);
  assert.deepEqual(b.inRow, before.inRow);
  assert.deepEqual(app.errors, []);
});

test('a PDF of a range of pages: the range is asked for, checked against the pages there are, and handed on tidy', async () => {
  await open(1440, 900, ['One', 'Two', 'Three']);
  for (const word of ['Two', 'Three']) { await select(page, word, { collapse: 'start' }); await key(page, 'Mod+Enter'); }
  await settle(page);
  assert.equal((await pages(page)).total, 3);
  await page.evaluate(() => { window.printed = 0; window.print = () => { window.printed++; }; });
  await act(page, 'export-pdf-pages');
  assert.equal(await dialogTitle(page), 'Export a range of pages as a PDF');
  assert.match(await dlg(page).textContent(), /Pages to export \(1 to 3\), for example 1-2, 3/);
  assert.equal(await dlg(page).locator('[name="pages"]').inputValue(), '3', 'the page the cursor is on is offered');
  for (const bad of ['0', '4', '2-5', '3-1', 'all', '']) {
    await field(page, 'pages', bad);
    await page.click('#dialogs .backdrop:last-child .dlg button.primary');
    assert.match(await dlg(page).locator('.error').textContent(), /Type page numbers between 1 and 3, such as 1-2, 3\./, `"${bad}" is refused`);
  }
  assert.equal(await page.evaluate(() => window.printed), 0);
  await field(page, 'pages', '3, 1 to 2, 1');
  await ok(page);
  await page.waitForFunction(() => window.printed === 1);
  // in the browser the print window takes over; the range is said as it will be used: in order, each page once
  assert.match(await toasts(), /choose pages 1-3 in the print window/);
  // Cancel does nothing
  await act(page, 'export-pdf-pages');
  await page.keyboard.press('Escape');
  await drawn(page);
  assert.equal(await page.evaluate(() => window.printed), 1);
  // the File menu has it
  await page.click('#btnFile');
  assert.equal(await page.locator('#menus .menu button', { hasText: 'PDF of a range of pages…' }).count(), 1);
  await page.keyboard.press('Escape');
  // web layout has no pages to count
  await act(page, 'view-web');
  await settle(page);
  await act(page, 'export-pdf-pages');
  assert.equal(await dialogTitle(page), null);
  assert.match(await toasts(), /Page ranges go by the pages of the Pages view/);
  assert.deepEqual(app.errors, []);
});
