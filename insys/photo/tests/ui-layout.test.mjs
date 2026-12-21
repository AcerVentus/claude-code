// The window on a narrow screen: the menus of the top bar stay in reach, and the options of
// the tool in use that do not fit are under "More options", never off the edge.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, blank, painted, tool } from './helpers-ui.mjs';

let app, page;
after(async () => { await app?.close(); });
async function open(width, height) {
  await app?.close();
  app = await launch({ width, height });
  page = app.page;
  await blank(page, 200, 150);
}
/** What of a row hangs over its right edge or the edge of the window. */
const outside = (sel) => page.evaluate((sel) => {
  const row = document.querySelector(sel), edge = Math.min(row.getBoundingClientRect().right, innerWidth) + 0.5;
  return [...row.children].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.left < 0 || b.right > edge); }).map((e) => e.id || e.dataset.action || e.dataset.menu || e.className);
}, sel);
const options = () => page.evaluate(() => {
  const o = document.getElementById('toolOptions'), more = document.getElementById('optionsMore'), tray = o.querySelector('.ix-tray');
  const name = (e) => (e.querySelector('[name]') || e).getAttribute('name') || e.dataset.action || e.className;
  return { more: !more.hidden, open: !tray.hidden, inRow: [...o.children].filter((e) => e !== more && e !== tray).map(name), away: [...tray.children].map(name), bar: document.getElementById('toolbar').offsetHeight };
});

test('the menus of the top bar are never cut off, down to the smallest window', async () => {
  await open(1440, 900);
  assert.deepEqual(await outside('#mainbar'), []);
  assert.ok(await page.isVisible('#mainbar [data-action="open"] span'), 'a wide window shows the words on the buttons');
  // 820 is the smallest window; on Windows its frame leaves about 804 for the page
  for (const width of [1100, 1020, 900, 820, 804]) {
    await page.setViewportSize({ width, height: 600 });
    await painted(page);
    assert.deepEqual(await outside('#mainbar'), [], `at ${width} pixels wide`);
    for (const m of ['edit', 'image', 'layer', 'select', 'adjust', 'filter', 'view', 'more']) assert.ok(await page.isVisible(`#mainbar [data-menu="${m}"]`), `${m} at ${width}`);
  }
  // the last menu still opens at the narrowest width
  await page.click('#mainbar [data-menu="more"]');
  assert.ok(await page.isVisible('.menu [data-id="about"]'));
  await page.keyboard.press('Escape');
  assert.deepEqual(app.errors, []);
});

test('tool options that do not fit are under "More options": the row stays one row and nothing is off the edge', async () => {
  await open(1440, 900);
  await tool(page, 'brush');
  let o = await options();
  assert.deepEqual([o.more, o.inRow, o.away], [false, ['toolname', 'opt-size', 'opt-hardness', 'opt-opacity', 'opt-flow'], []]);
  const bar = o.bar;
  for (const width of [1000, 820]) {
    await page.setViewportSize({ width, height: 600 });
    await painted(page);
    o = await options();
    assert.equal(o.more, true, `at ${width}`);
    assert.equal(o.bar, bar, 'the tool row keeps its height');
    assert.deepEqual([...o.inRow, ...o.away], ['toolname', 'opt-size', 'opt-hardness', 'opt-opacity', 'opt-flow'], 'no option is lost, and they keep their order');
    assert.equal(o.inRow[0], 'toolname', 'the name of the tool always stays');
    assert.ok(o.away.includes('opt-flow'));
    assert.deepEqual(await outside('#toolOptions'), [], `at ${width}`);
    assert.deepEqual(await outside('#toolbar'), [], `at ${width}`);
  }
  // an option in the tray sets what the tool does
  await page.click('#optionsMore');
  assert.equal((await options()).open, true);
  const box = await page.locator('#toolOptions .ix-tray').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 820 && box.y + box.height <= 600, 'the tray lies inside the window');
  const flow = page.locator('#toolOptions .ix-tray [name="opt-flow"]');
  await flow.fill('35'); await flow.dispatchEvent('change');
  assert.equal(await page.evaluate(() => window.insysApp.opts.brush.flow), 35);
  await page.keyboard.press('Escape');
  assert.equal((await options()).open, false);
  // another tool: its own options are fitted the same way
  await tool(page, 'eyedropper');
  o = await options();
  assert.deepEqual([o.inRow[0], o.inRow.length + o.away.length], ['toolname', 2]);
  await tool(page, 'brush');
  assert.equal(await page.locator('#toolOptions [name="opt-flow"]').inputValue(), '35');
  // wide again: every option is back in the row
  await page.setViewportSize({ width: 1440, height: 900 });
  await painted(page);
  o = await options();
  assert.deepEqual([o.more, o.away.length, o.inRow.length], [false, 0, 5]);
  assert.deepEqual(app.errors, []);
});
