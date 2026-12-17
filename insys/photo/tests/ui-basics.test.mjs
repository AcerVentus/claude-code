// The window: starting, new pictures, tools, painting, undo, zoom, and what the screen shows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, show, blank, painted, state, px, layerPx, flatHash, count, at, screenPx, click, drag, tool, option, colors, menu, run, ok, dialogButton, dialogGone, dialogTitle, field, toastText, clearToasts, settle } from './helpers-ui.mjs';
import { picture, flat, Bitmap } from './helpers-core.mjs';
import { BLEND_MODES } from '../app/js/core/blend.js';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app.close(); });
const noErrors = () => { assert.deepEqual(app.errors, []); };
const near = (a, b, tol = 2) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);

test('starts with a welcome card, and commands that need a picture say so', async () => {
  assert.equal(await page.title(), 'InSys Photo');
  assert.ok(await page.isVisible('#welcome h1'));
  assert.equal(await state(page), null);
  await page.keyboard.press('Control+a');
  assert.match(await toastText(page), /Open a picture or make a new one first/);
  await clearToasts(page);
  await page.click('[data-menu="filter"]');
  assert.ok(await page.locator('.menu [data-id="filter:gaussian-blur"]').isDisabled());
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.menu').count(), 0);
  noErrors();
});

test('New picture: the dialog makes the picture that was asked for', async () => {
  await page.click('#welcome [data-action="new"]');
  assert.equal(await dialogTitle(page), 'New picture');
  await field(page, 'width').fill('320'); await field(page, 'height').fill('200'); await field(page, 'background').selectOption('transparent');
  await ok(page);
  let s = await state(page);
  assert.deepEqual([s.w, s.h, s.layers.length, s.dirty, s.file.name], [320, 200, 1, false, 'Untitled']);
  assert.equal((await px(page, 5, 5))[3], 0);
  assert.equal(await page.isVisible('#welcome'), false);
  assert.match(await page.title(), /^Untitled - InSys Photo$/);
  // refuses sizes that cannot be
  await page.evaluate(() => { window.insysApp.doc.savedIndex = 0; });
  await page.click('#mainbar [data-action="new"]');
  await field(page, 'width').fill('0'); await page.click('#dialogs .dlg button.primary');
  assert.equal(await dialogTitle(page), 'New picture', 'the dialog stays open');
  assert.match(await page.locator('#dialogs .dlg .error').textContent(), /from 1 to 16,000/);
  await field(page, 'width').fill('640'); await field(page, 'height').fill('480'); await field(page, 'background').selectOption('white'); await ok(page);
  s = await state(page);
  assert.deepEqual([s.w, s.h], [640, 480]); assert.deepEqual(await px(page, 5, 5), [255, 255, 255, 255]);
  noErrors();
});

test('every tool can be picked from the strip and by its key', async () => {
  await blank(page, 400, 300);
  const ids = await page.evaluate(() => Object.keys(window.insysApp.tools).filter((t) => t !== 'transform'));
  assert.ok(ids.length >= 29, `there are ${ids.length} tools`);
  for (const id of ids) {
    await tool(page, id);
    assert.equal((await state(page)).tool, id);
    const b = page.locator(`#tools [data-tool="${id}"]`);
    assert.equal(await b.getAttribute('aria-checked'), 'true', `${id} is shown as picked`);
    assert.ok((await page.locator('#toolOptions .toolname').textContent()).length > 2);
    assert.ok((await page.locator('#statusHint').textContent()).length > 10, `${id} explains itself in the status bar`);
  }
  // keys: B is the brush, B again the pencil; V the move tool; M twice the ellipse
  await page.locator('#viewHost').focus();
  await page.keyboard.press('b'); assert.equal((await state(page)).tool, 'brush');
  await page.keyboard.press('b'); assert.equal((await state(page)).tool, 'pencil');
  await page.keyboard.press('v'); assert.equal((await state(page)).tool, 'move');
  await page.keyboard.press('m'); const m1 = (await state(page)).tool; await page.keyboard.press('m'); const m2 = (await state(page)).tool;
  assert.deepEqual([m1, m2].sort(), ['select-ellipse', 'select-rect'], 'M steps through the two marquee tools');
  await page.keyboard.press('w'); const w1 = (await state(page)).tool; assert.ok(['wand', 'quick-select'].includes(w1));
  // a group opens its other tools on a second click
  const w2 = w1 === 'wand' ? 'quick-select' : 'wand';
  await page.click(`#tools [data-tool="${w1}"]`);
  await page.click(`.menu [data-id="tool-${w2}"]`);
  assert.equal((await state(page)).tool, w2);
  await page.click('#tools [data-tool="brush"], #tools [data-tool="pencil"]');
  assert.ok(['brush', 'pencil'].includes((await state(page)).tool));
  noErrors();
});

test('the brush paints where the mouse goes, in the chosen colour and size', async () => {
  await blank(page, 400, 300);
  await tool(page, 'brush'); await colors(page, [220, 30, 40]);
  await option(page, 'size', 20); await option(page, 'hardness', 100); await option(page, 'opacity', 100);
  await drag(page, [[50, 150], [350, 150]]);
  assert.deepEqual(await px(page, 200, 150), [220, 30, 40, 255]);
  assert.deepEqual(await px(page, 200, 156), [220, 30, 40, 255]);
  assert.deepEqual(await px(page, 200, 165), [255, 255, 255, 255]);
  assert.deepEqual(await px(page, 30, 150), [255, 255, 255, 255]);
  let s = await state(page);
  assert.deepEqual(s.history, ['Brush']); assert.equal(s.dirty, true); assert.match(await page.title(), /•/);
  const red = await count(page, '(r, g, b) => r === 220 && g === 30');
  assert.ok(red > 5400 && red < 6400, `painted ${red} pixels`); // 300 long, 20 wide, less the soft edge pixels
  // the screen shows it too
  assert.ok(near(await screenPx(page, 200, 150), [220, 30, 40]), `screen shows ${await screenPx(page, 200, 150)}`);
  assert.ok(near(await screenPx(page, 200, 190), [255, 255, 255]));
  // half opacity, set with the 5 key
  await page.keyboard.press('5');
  assert.equal(await page.locator('#toolOptions [name="opt-opacity"]').inputValue(), '50');
  await drag(page, [[100, 250], [300, 250]]);
  assert.ok(near(await px(page, 200, 250), [238, 143, 148, 255]), `half opacity gives ${await px(page, 200, 250)}`);
  // [ and ] change the size
  await page.keyboard.press(']'); assert.equal(await page.locator('#toolOptions [name="opt-size"]').inputValue(), '25');
  await page.keyboard.press('['); await page.keyboard.press('['); assert.equal(await page.locator('#toolOptions [name="opt-size"]').inputValue(), '15');
  // shift and click draws a straight line from the last point
  await page.keyboard.press('0'); await colors(page, [0, 0, 200]);
  await click(page, 50, 40); const p = await at(page, 350, 40);
  await page.keyboard.down('Shift'); await page.mouse.click(p.x, p.y); await page.keyboard.up('Shift'); await painted(page);
  assert.deepEqual(await px(page, 200, 40), [0, 0, 200, 255]);
  noErrors();
});

test('undo and redo, by key, button and the History panel', async () => {
  await blank(page, 300, 200);
  await tool(page, 'brush'); await colors(page, [0, 0, 0]); await option(page, 'size', 10); await option(page, 'opacity', 100);
  const hashes = [await flatHash(page)];
  for (const y of [40, 80, 120, 160]) { await drag(page, [[40, y], [260, y]]); hashes.push(await flatHash(page)); }
  assert.equal(new Set(hashes).size, 5);
  await page.keyboard.press('Control+z'); assert.equal(hashes.indexOf(await flatHash(page)), 3, 'one undo goes back one stroke');
  await page.click('#btnUndo'); assert.equal(await flatHash(page), hashes[2]);
  await page.keyboard.press('Control+y'); assert.equal(await flatHash(page), hashes[3]);
  await page.keyboard.press('Control+Shift+z'); assert.equal(await flatHash(page), hashes[4]);
  assert.ok(await page.locator('#btnRedo').isDisabled());
  await page.click('.tab[data-pane="historyPane"]');
  const rows = page.locator('#historyList [data-step]');
  assert.equal(await rows.count(), 5, 'the start plus four strokes');
  await rows.nth(1).click(); await painted(page);
  assert.equal(await flatHash(page), hashes[1]); assert.equal((await state(page)).historyIndex, 1);
  await rows.nth(0).click(); await painted(page); assert.equal(await flatHash(page), hashes[0]);
  assert.ok(await page.locator('#btnUndo').isDisabled());
  await page.keyboard.press('Control+z'); assert.match(await toastText(page), /Nothing to undo/); await clearToasts(page);
  await rows.nth(4).click(); await painted(page); assert.equal(await flatHash(page), hashes[4]);
  // a new step after going back drops the steps that were undone
  await rows.nth(2).click(); await drag(page, [[150, 10], [150, 190]]);
  assert.equal(await page.locator('#historyList [data-step]').count(), 4);
  await page.click('.tab[data-pane="layersPane"]');
  noErrors();
});

test('zoom and moving around: keys, menu, wheel, space bar, hand', async () => {
  await show(page, picture(800, 600, 3));
  const fit = (await state(page)).zoom;
  assert.ok(fit > 0.5 && fit <= 1.5, `fit zoom ${fit}`);
  await page.keyboard.press('Control+1'); assert.equal((await state(page)).zoom, 1); assert.equal(await page.locator('#zoomLabel').textContent(), '100%');
  await page.keyboard.press('Control+='); assert.equal((await state(page)).zoom, 1.5);
  await page.keyboard.press('Control+-'); await page.keyboard.press('Control+-'); assert.equal((await state(page)).zoom, 0.67);
  await page.click('#zoomLabel'); await page.click('.menu [data-id="zoom:400"]'); assert.equal((await state(page)).zoom, 4);
  // the wheel with Ctrl zooms around the pointer: the point under it stays put
  const before = await at(page, 400, 300); await page.mouse.move(before.x, before.y);
  const under = await page.evaluate(({ x, y }) => window.insysApp.view.toDoc(x, y), before);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -200); await page.keyboard.up('Control'); await painted(page);
  const z = (await state(page)).zoom; assert.ok(z > 4);
  const after = await page.evaluate(({ x, y }) => window.insysApp.view.toDoc(x, y), before);
  assert.ok(Math.abs(after.x - under.x) < 0.5 && Math.abs(after.y - under.y) < 0.5);
  // the wheel alone scrolls; space and drag moves the picture without painting
  await tool(page, 'brush'); const h0 = await flatHash(page);
  const c0 = await page.evaluate(() => window.insysApp.view.center());
  await page.mouse.wheel(0, 120); await painted(page);
  const c1 = await page.evaluate(() => window.insysApp.view.center()); assert.ok(c1.y > c0.y + 5);
  await page.locator('#viewHost').focus(); await page.keyboard.down('Space');
  await page.mouse.move(600, 400); await page.mouse.down(); await page.mouse.move(500, 330, { steps: 3 }); await page.mouse.up(); await page.keyboard.up('Space'); await painted(page);
  const c2 = await page.evaluate(() => window.insysApp.view.center()); assert.ok(c2.x > c1.x + 5 && c2.y > c1.y + 5, 'dragging with the space bar moved the view');
  assert.equal(await flatHash(page), h0, 'and painted nothing');
  await tool(page, 'hand'); await page.mouse.move(600, 400); await page.mouse.down(); await page.mouse.move(650, 430, { steps: 3 }); await page.mouse.up(); await painted(page);
  assert.equal(await flatHash(page), h0);
  await tool(page, 'zoom'); await page.keyboard.press('Control+0'); const zf = (await state(page)).zoom;
  await click(page, 400, 300); assert.ok((await state(page)).zoom > zf); await click(page, 400, 300, { modifiers: ['Alt'] }); assert.ok(Math.abs((await state(page)).zoom - zf) < 0.01);
  // at high zoom a brush stroke lands on the right pixel
  await page.evaluate(() => window.insysApp.view.setZoom(16)); await painted(page);
  await tool(page, 'pencil'); await option(page, 'size', 1); await colors(page, [1, 2, 3]);
  const c = await page.evaluate(() => { const p = window.insysApp.view.center(); return [Math.floor(p.x), Math.floor(p.y)]; });
  const sp = await at(page, c[0] + 0.5, c[1] + 0.5); await page.mouse.click(sp.x, sp.y); await painted(page);
  assert.deepEqual(await px(page, c[0], c[1]), [1, 2, 3, 255]); assert.notDeepEqual(await px(page, c[0] + 1, c[1]), [1, 2, 3, 255]);
  noErrors();
});

test('what the screen shows is what the engine computes, for every blend mode', async () => {
  const base = picture(64, 48, 5), top = picture(64, 48, 6, 'soft');
  await show(page, base);
  await page.evaluate((data) => {
    const a = window.insysApp, bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    a.ops.addImageLayer(a.doc, a.core.decodePng(bytes), 'Top', 0, 0);
  }, Buffer.from((await import('../app/js/core/png.js')).encodePng(top)).toString('base64'));
  await page.evaluate(() => { const v = window.insysApp.view; v.setZoom(1); });
  for (const mode of BLEND_MODES.map((m) => m[0] ?? m)) {
    for (const opacity of [1, 0.6]) {
      const r = await page.evaluate(async ({ mode, opacity }) => {
        const a = window.insysApp, d = a.doc;
        a.ops.setLayerProps(d, d.activeId, { blend: mode, opacity });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const want = a.core.flatten(d), v = a.view, k = v.canvas.width / v.canvas.getBoundingClientRect().width, o = v.toScreen(0, 0);
        const got = v.canvas.getContext('2d').getImageData(Math.round(o.x * k), Math.round(o.y * k), d.w, d.h).data;
        let worst = 0, sum = 0, n = 0;
        for (let i = 0; i < got.length; i++) { if ((i & 3) === 3) continue; const diff = Math.abs(got[i] - want.data[i]); if (diff > worst) worst = diff; sum += diff; n++; }
        return { worst, mean: sum / n };
      }, { mode, opacity });
      // the browser's own drawing rounds a little differently on nearly transparent pixels; a wrong formula would be far off everywhere
      assert.ok(r.mean <= 0.8 && r.worst <= 12, `${mode} at ${opacity * 100}%: the screen differs from the saved picture by ${JSON.stringify(r)}`);
    }
  }
  noErrors();
});

test('colours: swap, reset, the picker and the eyedropper', async () => {
  await show(page, picture(200, 150, 8));
  await colors(page, [10, 20, 30], [200, 210, 220]);
  await page.locator('#viewHost').focus(); await page.keyboard.press('x');
  let s = await state(page); assert.deepEqual([s.fg, s.bg], [[200, 210, 220], [10, 20, 30]]);
  await page.keyboard.press('d'); s = await state(page); assert.deepEqual([s.fg, s.bg], [[0, 0, 0], [255, 255, 255]]);
  await page.click('#fgColor'); assert.equal(await dialogTitle(page), 'Painting colour');
  await field(page, 'hex').fill('#3366cc'); await field(page, 'hex').dispatchEvent('change'); await ok(page);
  assert.deepEqual((await state(page)).fg, [0x33, 0x66, 0xcc]);
  assert.match(await page.locator('#fgColor').getAttribute('title'), /#3366cc/);
  await page.click('#bgColor'); await field(page, 'r').fill('12'); await field(page, 'g').fill('34'); await field(page, 'b').fill('56'); await field(page, 'b').dispatchEvent('change'); await ok(page);
  assert.deepEqual((await state(page)).bg, [12, 34, 56]);
  await page.click('#fgColor'); await field(page, 'hex').fill('#ff0000'); await dialogButton(page, 'false').catch(async () => { await page.keyboard.press('Escape'); });
  await dialogGone(page); assert.deepEqual((await state(page)).fg, [0x33, 0x66, 0xcc], 'cancel keeps the colour');
  await tool(page, 'eyedropper'); await click(page, 30, 100);
  assert.deepEqual((await state(page)).fg, (await px(page, 30, 100)).slice(0, 3));
  await click(page, 150, 20, { modifiers: ['Alt'] }); assert.deepEqual((await state(page)).bg, (await px(page, 150, 20)).slice(0, 3));
  // with a painting tool, Alt and click picks a colour without painting
  await tool(page, 'brush'); const h0 = await flatHash(page); await click(page, 100, 75, { modifiers: ['Alt'] });
  assert.deepEqual((await state(page)).fg, (await px(page, 100, 75)).slice(0, 3)); assert.equal(await flatHash(page), h0);
  noErrors();
});

test('dark and light appearance; the side panel can be hidden', async () => {
  await blank(page, 200, 150);
  await menu(page, 'view', 'theme-dark');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  const dark = await page.evaluate(() => getComputedStyle(document.getElementById('sidebar')).backgroundColor);
  await menu(page, 'view', 'theme-light');
  const light = await page.evaluate(() => getComputedStyle(document.getElementById('sidebar')).backgroundColor);
  assert.notEqual(dark, light);
  const lum = (c) => c.match(/\d+/g).slice(0, 3).reduce((s, v) => s + Number(v), 0);
  assert.ok(lum(dark) < 200 && lum(light) > 600, `${dark} / ${light}`);
  await menu(page, 'view', 'theme-system');
  const w0 = await page.evaluate(() => document.getElementById('view').getBoundingClientRect().width);
  await page.click('[data-action="toggle-sidebar"]'); await painted(page);
  assert.equal(await page.isVisible('#sidebar'), false);
  assert.ok(await page.evaluate(() => document.getElementById('view').getBoundingClientRect().width) > w0 + 100);
  await page.click('[data-action="toggle-sidebar"]'); assert.ok(await page.isVisible('#sidebar'));
  await menu(page, 'more', 'shortcuts'); assert.match(await dialogTitle(page), /shortcuts/i); await ok(page);
  await menu(page, 'more', 'about'); assert.match(await dialogTitle(page), /InSys Photo/); await ok(page);
  noErrors();
});
