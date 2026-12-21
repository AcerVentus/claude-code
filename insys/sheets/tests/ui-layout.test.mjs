// The window itself: the tool row stays one row whatever the width of the window, and rows
// and columns can be deleted by typing a range.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, val, fx, values, select, fill, menu, ok, dialogGone, toastText, activeCell, style, painted } from './helpers-ui.mjs';

let app, page;
after(async () => { await app?.close(); });
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
async function open(width, height) {
  await app?.close();
  app = await launch({ width, height });
  page = app.page;
  page.setDefaultTimeout(10000);
}
/** How the tool row stands: its height, what is in it, what is under "More tools". */
const row = () => page.evaluate(() => {
  const bar = document.getElementById('toolbar'), more = document.getElementById('toolbarMore'), tray = bar.querySelector('.ix-tray');
  const name = (el) => el.id || el.dataset.action || el.dataset.menu || (el.classList.contains('sep') ? '|' : el.tagName);
  const inRow = [...bar.children].filter((el) => el !== more && el !== tray);
  // tools on one line have their middles at the same height, give or take a pixel of rounding
  const mids = inRow.filter((el) => !el.classList.contains('sep')).map((el) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2);
  return {
    height: bar.offsetHeight, lines: Math.max(...mids) - Math.min(...mids) < 3 ? 1 : 2, more: !more.hidden, trayOpen: !tray.hidden,
    inRow: inRow.map(name), away: [...tray.children].map(name),
    cut: inRow.some((el) => el.getBoundingClientRect().right > bar.getBoundingClientRect().right + 0.5) || (!more.hidden && more.getBoundingClientRect().right > bar.getBoundingClientRect().right + 0.5),
    top: document.getElementById('topbar').offsetHeight,
  };
});
const ALL = 34; // tools and dividing lines in the row

test('on a wide window every tool is in the row and there is no "More tools" button', async () => {
  await open(1360, 840);
  const r = await row();
  assert.equal(r.more, false);
  assert.equal(r.inRow.length, ALL);
  assert.equal(r.away.length, 0);
  assert.equal(r.lines, 1);
  assert.equal(r.cut, false);
  assert.equal(app.errors.length, 0, app.errors.join('\n'));
});

test('on a narrow window the tool row is still one row of the same height: the tools that do not fit are under "More tools"', async () => {
  await open(1360, 840);
  const wide = await row();
  for (const [w, h] of [[1100, 700], [1000, 700], [760, 480]]) {
    await page.setViewportSize({ width: w, height: h });
    await painted(page); // the row is fitted again before the window is next drawn
    const r = await row();
    assert.equal(r.more, true);
    assert.equal(r.height, wide.height, `at ${w} pixels the row is as high as on a wide window`);
    assert.equal(r.top, wide.top, `at ${w} pixels the bars take no more height than on a wide window`);
    assert.equal(r.lines, 1, `at ${w} pixels the tools stand on one line`);
    assert.equal(r.cut, false, `at ${w} pixels nothing hangs over the edge of the row`);
    assert.equal(r.inRow.length + r.away.length, ALL, 'no tool is lost');
    assert.ok(r.away.length > 0);
    assert.notEqual(r.inRow[r.inRow.length - 1], '|', 'the row does not end in a dividing line');
    assert.equal(r.trayOpen, false);
  }
  // the first tools stay, the last ones go, in their own order
  const r = await row();
  assert.deepEqual(r.inRow.slice(0, 4), ['fontName', 'fontSize', '|', 'btnBold']);
  assert.deepEqual(r.away.slice(-3), ['pivot', 'condfmt', 'validation']);
  // wide again: everything is back in the row, in the order it had
  await page.setViewportSize({ width: 1360, height: 840 });
  await painted(page);
  assert.equal((await row()).more, false);
  assert.deepEqual((await row()).inRow, wide.inRow);
  assert.equal(app.errors.length, 0, app.errors.join('\n'));
});

test('the tools under "More tools" are the real ones: they show the state of the cell and they work', async () => {
  await open(760, 480);
  await fill(page, 'A1', [[1], [2], [3]]);
  await select(page, 'A1');
  // the tray opens under the button and closes with a press elsewhere or Escape
  await page.click('#toolbarMore');
  assert.equal((await row()).trayOpen, true);
  assert.equal(await page.getAttribute('#toolbarMore', 'aria-expanded'), 'true');
  const box = await page.locator('#toolbar .ix-tray').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 760 && box.y + box.height <= 480, 'the tray lies inside the window');
  await page.keyboard.press('Escape');
  assert.equal((await row()).trayOpen, false);
  await page.click('#toolbarMore');
  await page.mouse.click(300, 400);
  assert.equal((await row()).trayOpen, false);
  // a button in the tray: percent
  await select(page, 'A1');
  await page.click('#toolbarMore');
  await page.click('.ix-tray [data-action="fmt-percent"]');
  assert.equal((await style(page, 'A1')).fmt, '0%');
  // a list in the tray shows the format of the cell, and sets it
  assert.equal(await page.inputValue('.ix-tray #numFmt'), '__custom');
  await page.selectOption('.ix-tray #numFmt', '#,##0');
  assert.equal((await style(page, 'A1')).fmt, '#,##0');
  await select(page, 'A2');
  assert.equal(await page.inputValue('#numFmt'), 'General');
  // a tool in the tray that opens a menu: the menu opens beside it and its item works
  await select(page, 'A4');
  if ((await row()).trayOpen === false) await page.click('#toolbarMore');
  await page.click('.ix-tray [data-menu="autosum"]');
  await page.waitForSelector('.menu');
  const m = await page.locator('.menu').boundingBox();
  assert.ok(m.x >= 0 && m.y > 0 && m.x + m.width <= 760, 'the menu is on screen');
  await page.click('.menu button >> nth=0');
  await page.keyboard.press('Enter');
  assert.equal(await fx(page, 'A4'), 'SUM(A1:A3)');
  assert.equal(await val(page, 'A4'), 6.0);
  assert.equal(app.errors.length, 0, app.errors.join('\n'));
});

test('delete a range of rows: typed as 2-3, 6 they go in one step and one Undo brings them back', async () => {
  await open(1360, 840);
  await fill(page, 'A1', [['r1'], ['r2'], ['r3'], ['r4'], ['r5'], ['r6'], ['r7'], ['=A1']]);
  await select(page, 'A2:A3');
  await menu(page, 'data', 'delete-row-range');
  await page.waitForSelector('.dlg input[name="lines"]');
  assert.match(await page.textContent('.dlg'), /Rows to delete \(1 to 8\)/);
  assert.equal(await page.inputValue('.dlg input[name="lines"]'), '2-3', 'the rows selected are offered');
  // what cannot be meant is refused with a reason, and nothing is deleted
  for (const bad of ['0', '9', '5-2', 'two', '']) {
    await page.fill('.dlg input[name="lines"]', bad);
    await ok(page);
    assert.match(await page.textContent('.dlg .error'), /Type row numbers between 1 and 8, such as 2-5, 8\./, `"${bad}" is refused`);
  }
  assert.deepEqual((await values(page, 'A1:A8')).flat(), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r1']);
  await page.fill('.dlg input[name="lines"]', '2 - 3, 6');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual((await values(page, 'A1:A8')).flat(), ['r1', 'r4', 'r5', 'r7', 'r1', null, null, null]);
  assert.equal(await fx(page, 'A5'), 'A1', 'formulas below follow');
  assert.match(await toastText(page), /Deleted 3 rows \(2-3, 6\)\./);
  assert.equal(await activeCell(page), 'A2');
  await page.keyboard.press(`${mod}+z`);
  assert.deepEqual((await values(page, 'A1:A8')).flat(), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r1'], 'one Undo brings every row back');
  // "to", a long dash and a colon are understood, and so is an open end
  await menu(page, 'data', 'delete-row-range');
  await page.fill('.dlg input[name="lines"]', '1 to 2; 4:5, 7-');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual((await values(page, 'A1:A3')).flat(), ['r3', 'r6', null]);
  assert.equal(app.errors.length, 0, app.errors.join('\n'));
});

test('delete a range of columns: typed as letters, B-C, E', async () => {
  await open(1360, 840);
  await fill(page, 'A1', [['a', 'b', 'c', 'd', 'e', 'f']]);
  await select(page, 'B1');
  // from the menu of a column heading too
  const head = await page.evaluate(() => { const g = window.insysApp.grid; const b = g.cellBox(0, 1); return { x: b.left + b.width / 2, y: b.top - 8 }; });
  await page.mouse.click(head.x, head.y, { button: 'right' });
  await page.click('.menu [data-id="delete-col-range"]');
  await page.waitForSelector('.dlg input[name="lines"]');
  assert.match(await page.textContent('.dlg'), /Columns to delete \(A to F\)/);
  assert.equal(await page.inputValue('.dlg input[name="lines"]'), 'B');
  for (const bad of ['G', '2-3', 'C-B', '']) {
    await page.fill('.dlg input[name="lines"]', bad);
    await ok(page);
    assert.match(await page.textContent('.dlg .error'), /Type column letters between A and F, such as B-D, F\./, `"${bad}" is refused`);
  }
  await page.fill('.dlg input[name="lines"]', 'b-c, E');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual((await values(page, 'A1:F1')).flat(), ['a', 'd', 'f', null, null, null]);
  assert.match(await toastText(page), /Deleted 3 columns \(B-C, E\)\./);
  await page.keyboard.press(`${mod}+z`);
  assert.deepEqual((await values(page, 'A1:F1')).flat(), ['a', 'b', 'c', 'd', 'e', 'f']);
  // an empty sheet has nothing to delete
  await page.evaluate(() => window.insysApp.newBook());
  await menu(page, 'data', 'delete-col-range');
  assert.match(await toastText(page), /This sheet is empty\./);
  assert.equal(await page.locator('.dlg').count(), 0);
  assert.equal(app.errors.length, 0, app.errors.join('\n'));
});
