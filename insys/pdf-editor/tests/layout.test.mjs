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
  assert.equal(await s.page.locator('#toolbar .tool:not(.more)').count(), TOOLS);
  // one column, every tool in view, top to bottom
  const xs = await s.page.evaluate(() => [...document.querySelectorAll('#toolbar .tool:not(.more)')].map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.top, r.bottom, r.width, r.height]; }));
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

// What the column is doing: how wide it is, how many columns its buttons stand in, which tools are on view.
const railState = () => s.page.evaluate(() => {
  const rail = document.getElementById('toolbar'), r = rail.getBoundingClientRect();
  const all = [...rail.querySelectorAll('.tool:not(.more)')];
  const seen = [...rail.querySelectorAll('.tool')].filter((b) => !b.hidden);
  const b = seen.map((x) => x.getBoundingClientRect());
  return {
    w: r.width, cols: new Set(b.map((x) => Math.round(x.left))).size, tight: rail.classList.contains('tight'),
    allIn: b.every((x) => x.top >= r.top && x.bottom <= r.bottom + 1), scrolls: rail.scrollHeight > rail.clientHeight + 1,
    shown: all.filter((x) => !x.hidden).length, away: all.filter((x) => x.hidden).map((x) => x.dataset.name),
    more: !document.getElementById('railMore').hidden,
  };
});
const settle = async (w, h) => { await s.page.setViewportSize({ width: w, height: h }); await s.page.waitForTimeout(250); };

test('on a short window the tools stay in one column of the same width, with smaller buttons', async () => {
  await settle(1400, 900);
  const tall = await railState();
  assert.deepEqual({ cols: tall.cols, tight: tall.tight, shown: tall.shown, more: tall.more }, { cols: 1, tight: false, shown: TOOLS, more: false });
  await settle(1100, 640);
  const short = await railState();
  assert.deepEqual({ cols: short.cols, tight: short.tight, shown: short.shown, more: short.more, allIn: short.allIn, scrolls: short.scrolls },
    { cols: 1, tight: true, shown: TOOLS, more: false, allIn: true, scrolls: false });
  assert.equal(short.w, tall.w, 'the column is exactly as wide as before');
});

test('on a very short window the last tools move under More tools; the column still does not widen', async () => {
  await settle(1400, 900);
  const wide = (await railState()).w;
  await settle(1100, 480);
  const m = await railState();
  assert.equal(m.cols, 1);
  assert.equal(m.w, wide);
  assert.equal(m.more, true);
  assert.deepEqual({ allIn: m.allIn, scrolls: m.scrolls }, { allIn: true, scrolls: false });
  assert.ok(m.away.length >= 1 && m.shown + m.away.length === TOOLS, JSON.stringify(m));
  assert.ok(m.away.includes('Redact'), 'the tools at the end are the ones put away');
  // every tool put away is in the menu, and picking one there turns it on
  await s.page.click('#railMore');
  const items = await s.page.locator('#menus .menu button').allTextContents();
  assert.deepEqual(items, m.away);
  await s.page.click('#menus .menu button:text-is("Redact")');
  assert.equal(await s.page.evaluate(() => window.insysApp.tool), 'redact');
  assert.equal(await s.page.locator('#railMore').evaluate((b) => b.classList.contains('active')), true, 'More tools is lit while it holds the tool in use');
  await s.page.click('#toolbar [data-tool="select"]');
  assert.equal(await s.page.locator('#railMore').evaluate((b) => b.classList.contains('active')), false);
  // back on a tall window everything is in the column again
  await settle(1400, 900);
  const tall = await railState();
  assert.deepEqual({ cols: tall.cols, tight: tall.tight, shown: tall.shown, more: tall.more }, { cols: 1, tight: false, shown: TOOLS, more: false });
});

test('a warning at the top never makes the tool column wider, at any window height', async () => {
  for (let h = 900; h >= 480; h -= 20) {
    await settle(1100, h);
    await s.page.evaluate(() => window.insysApp.setNotice(''));
    await s.page.waitForTimeout(60);
    const before = await railState();
    // a long warning that takes two lines, as a signed and locked document gives
    await s.page.evaluate(() => window.insysApp.setNotice('The author of this PDF has not allowed changes. You can read and print it, but changes cannot be saved. This PDF has been digitally signed. Saving changes here will make that signature invalid. '.repeat(2)));
    await s.page.waitForTimeout(120);
    const after = await railState();
    for (const m of [before, after]) {
      assert.equal(m.cols, 1, `one column at ${h}px: ${JSON.stringify(m)}`);
      assert.deepEqual({ allIn: m.allIn, scrolls: m.scrolls }, { allIn: true, scrolls: false }, `nothing cut off at ${h}px: ${JSON.stringify(m)}`);
    }
    assert.equal(after.w, before.w, `same width with the warning at ${h}px`);
    assert.ok(after.w <= 48);
  }
  await s.page.evaluate(() => window.insysApp.setNotice(''));
  await settle(1400, 900);
});

test('no errors were logged', () => { assert.deepEqual(s.errors, []); });
