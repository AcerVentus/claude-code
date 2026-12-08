// Where things are in the window: the tools stand in a column at the left so that the document
// gets the height, and the options for the tool in use float at the foot of the page area.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, shutdown, open, fixture, clickAt } from './helpers.mjs';

let s;
before(async () => { s = await launch(); await s.page.setViewportSize({ width: 1400, height: 900 }); await open(s.page, fixture('basic.pdf'), 'basic.pdf'); });
after(async () => { await s.close(); await shutdown(); });
const box = (sel) => s.page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; }, sel);
const TOOLS = 17;

test('the tools are a slim column at the left edge, and the bars above the document are only the tabs and the app bar', async () => {
  const rail = await box('#toolbar'), top = await box('#topbar'), view = await box('#viewerContainer'), status = await box('#status');
  assert.equal(rail.x, 0);
  assert.ok(rail.w <= 48, `the column is slim, got ${rail.w}px`);
  assert.equal(rail.y, top.bottom, 'it starts right under the bars');
  assert.equal(rail.bottom, status.y, 'and runs down to the status bar');
  assert.equal(top.h, 81, 'tab row (36) + app bar (44) + the line under them'); // the old tool ribbon added 55 more
  assert.equal(view.y, top.bottom);
  assert.equal(view.h, 900 - top.h - status.h, 'the document has all the height between the bars and the status bar');
  assert.equal(await s.page.locator('#topbar .tool').count(), 0, 'no tools are left in the bars at the top');
  assert.equal(await s.page.locator('#toolbar .tool').count(), TOOLS);
  // one column, every tool in view, top to bottom
  const xs = await s.page.evaluate(() => [...document.querySelectorAll('#toolbar .tool')].map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.top, r.bottom, r.width, r.height]; }));
  assert.equal(new Set(xs.map((r) => r[0])).size, 1);
  assert.ok(xs.every((r, i) => i === 0 || r[1] > xs[i - 1][1]));
  assert.ok(xs.every((r) => r[2] <= rail.bottom && r[3] === 34 && r[4] === 34));
});

test('with no document open there is no tool column', async () => {
  const other = await launch();
  try {
    assert.equal(await other.page.locator('#toolbar').isHidden(), true);
    assert.equal(await other.page.locator('#props').isHidden(), true);
  } finally { await other.close(); }
});

test('a tool says its name and what it does beside the column as soon as it is pointed at', async () => {
  const text = s.page.locator('#toolbar [data-tool="text"]');
  assert.equal(await text.getAttribute('aria-label'), 'Text: Add text (T)');
  assert.equal(await text.getAttribute('title'), null, 'no slow system tooltip on top of it');
  assert.equal(await s.page.locator('#toolbar [data-tool="line"]').getAttribute('aria-label'), 'Line');
  assert.equal(await text.locator('span').isHidden(), true, 'the column shows icons only');
  await text.hover();
  await s.page.waitForSelector('.ix-tip');
  assert.equal(await s.page.locator('.ix-tip').textContent(), 'TextAdd text (T)');
  const tip = await box('.ix-tip'), b = await box('#toolbar [data-tool="text"]'), rail = await box('#toolbar');
  assert.ok(tip.x >= rail.right, 'the name is beside the column, not over it');
  assert.ok(Math.abs((tip.y + tip.h / 2) - (b.y + b.h / 2)) <= 1, 'level with its button');
  await s.page.locator('#toolbar [data-tool="redact"]').hover();
  await s.page.waitForFunction(() => { const t = document.querySelector('.ix-tip'); return t && t.textContent.startsWith('Redact'); });
  assert.equal(await s.page.locator('.ix-tip').count(), 1);
  await s.page.mouse.move(700, 400);
  await s.page.waitForFunction(() => !document.querySelector('.ix-tip'));
  // pointing at a tool moves nothing
  const before = await box('#toolbar [data-tool="note"]');
  await s.page.locator('#toolbar [data-tool="note"]').hover();
  assert.deepEqual(await box('#toolbar [data-tool="note"]'), before);
  await s.page.mouse.move(700, 400);
});

test('the options for a tool float at the foot of the page area, appear only when there are any, and do not move the document', async () => {
  await s.page.click('#toolbar [data-tool="select"]');
  assert.equal(await s.page.locator('#props').isHidden(), true, 'nothing to set while reading');
  await s.page.click('#toolbar [data-tool="hand"]');
  assert.equal(await s.page.locator('#props').isHidden(), true);
  const viewBefore = await box('#viewerContainer');
  const pageBefore = await box('.pdfViewer .page');
  await s.page.click('#toolbar [data-tool="text"]');
  assert.equal(await s.page.locator('#props').isVisible(), true);
  assert.equal(await s.page.locator('#toolbar [data-tool="text"]').evaluate((el) => el.classList.contains('active')), true);
  assert.deepEqual(await box('#viewerContainer'), viewBefore, 'the page area keeps its size');
  assert.deepEqual(await box('.pdfViewer .page'), pageBefore, 'and the page stays where it was');
  const props = await box('#props'), stage = await box('#stage');
  assert.ok(props.bottom <= stage.bottom - 8 && props.y > stage.y + stage.h * 0.8, 'at the foot of the page area');
  assert.ok(Math.abs((props.x + props.w / 2) - (stage.x + stage.w / 2)) <= 1, 'in the middle');
  assert.ok(props.h <= 44);
  assert.equal(await s.page.locator('#propFont').isVisible(), true);
  assert.equal(await s.page.locator('#propSwatches').isHidden(), true);
  await s.page.click('#toolbar [data-tool="redact"]');
  assert.equal(await s.page.locator('#propSwatches').isVisible(), true);
  assert.equal(await s.page.locator('#propFont').isHidden(), true);
  await s.page.click('#toolbar [data-tool="select"]');
  assert.equal(await s.page.locator('#props').isHidden(), true);
});

test('the font list opens upwards from the options and stays on screen', async () => {
  await s.page.click('#toolbar [data-tool="text"]');
  await s.page.click('#propFont');
  await s.page.waitForSelector('.fontmenu');
  const menu = await box('.fontmenu'), btn = await box('#propFont');
  assert.ok(menu.bottom <= btn.y, `the list is above its button (${menu.bottom} <= ${btn.y})`);
  assert.ok(menu.y >= 0 && menu.right <= 1400);
  await s.page.keyboard.press('Escape');
  await s.page.click('#toolbar [data-tool="select"]');
});

test('the last page can be scrolled clear of the floating options', async () => {
  await s.page.click('#toolbar [data-tool="rect"]');
  await s.page.evaluate(() => { const c = document.getElementById('viewerContainer'); c.scrollTop = c.scrollHeight; });
  await s.page.waitForTimeout(300);
  const last = await s.page.evaluate(() => { const p = [...document.querySelectorAll('.pdfViewer .page')].pop().getBoundingClientRect(); return p.bottom; });
  const props = await box('#props');
  assert.ok(last <= props.y, `the foot of the last page (${last}) is above the options (${props.y})`);
  await s.page.click('#toolbar [data-tool="select"]');
  await s.page.evaluate(() => { document.getElementById('viewerContainer').scrollTop = 0; });
});

test('an item on the page shows its options when selected, and they act on it', async () => {
  await s.page.selectOption('#zoomSelect', '1');
  await s.page.click('#toolbar [data-tool="text"]');
  await clickAt(s.page, 1, 100, 300);
  await s.page.waitForSelector('textarea.textEditor');
  await s.page.keyboard.type('Options follow the selection');
  await s.page.keyboard.press('Escape');
  await s.page.waitForFunction(() => window.insysApp.doc.objs[0].length === 1 && !!window.insysApp.sel);
  assert.equal(await s.page.locator('#props').isVisible(), true);
  await s.page.click('#propBold');
  assert.equal(await s.page.evaluate(() => window.insysApp.doc.objs[0][0].bold), true);
  await s.page.click('#props [data-prop="delete"]');
  assert.equal(await s.page.evaluate(() => window.insysApp.doc.objs[0].length), 0);
  assert.equal(await s.page.locator('#props').isHidden(), true, 'nothing selected, Select tool: no options');
});

test('on a short window the tools stand two abreast, all of them still in view', async () => {
  await s.page.setViewportSize({ width: 1100, height: 560 });
  await s.page.waitForFunction(() => document.getElementById('toolbar').classList.contains('wide'));
  const m = await s.page.evaluate(() => {
    const rail = document.getElementById('toolbar'), r = rail.getBoundingClientRect();
    const b = [...rail.querySelectorAll('.tool')].map((x) => x.getBoundingClientRect());
    return { cols: new Set(b.map((x) => Math.round(x.left))).size, allIn: b.every((x) => x.top >= r.top && x.bottom <= r.bottom), scrolls: rail.scrollHeight > rail.clientHeight, w: r.width };
  });
  assert.deepEqual({ cols: m.cols, allIn: m.allIn, scrolls: m.scrolls }, { cols: 2, allIn: true, scrolls: false });
  assert.ok(m.w <= 84);
  await s.page.click('#toolbar [data-tool="arrow"]');
  assert.equal(await s.page.evaluate(() => window.insysApp.tool), 'arrow');
  await s.page.click('#toolbar [data-tool="select"]');
  await s.page.setViewportSize({ width: 1400, height: 900 });
  await s.page.waitForFunction(() => !document.getElementById('toolbar').classList.contains('wide'));
});

test('no errors were logged', () => { assert.deepEqual(s.errors, []); });
