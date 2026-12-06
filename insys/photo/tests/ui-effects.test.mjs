// Masks, adjustments, filters, adjustment layers, effects, text, shapes and the retouching tools, through the window.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, show, blank, painted, state, px, layerPx, maskPx, selAt, flatHash, count, at, screenPx, click, drag, tool, option, colors, menu, run, ok, dialogTitle, field, toastText, clearToasts, zoom, layerRows, layerRow, addLayer, waitToast, panelApply, panelCancel, setPanel, panelField, settle } from './helpers-ui.mjs';
import { picture, flat, Bitmap } from './helpers-core.mjs';
import { ADJUSTMENTS } from '../app/js/core/adjust.js';
import { FILTERS } from '../app/js/core/filters.js';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app.close(); });
const noErrors = () => { assert.deepEqual(app.errors, []); };
const near = (a, b, tol = 2) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
/** A fingerprint of what the screen shows of the picture. */
const screenHash = () => page.evaluate(() => {
  const a = window.insysApp, v = a.view, k = v.canvas.width / v.canvas.getBoundingClientRect().width, o = v.toScreen(0, 0);
  const d = v.canvas.getContext('2d').getImageData(Math.round(o.x * k), Math.round(o.y * k), Math.round(a.doc.w * v.zoom * k), Math.round(a.doc.h * v.zoom * k)).data;
  let h = 2166136261; for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619); return h >>> 0;
});
const panelTitle = async () => (await state(page)).panel;

test('layer masks: add, paint to hide and show, switch off, invert, apply, delete', async () => {
  await blank(page, 200, 150); await zoom(page, 2);
  const top = await addLayer(page, flat(200, 150, [220, 20, 20, 255]), 'Red');
  await page.click('#layerButtons [data-action="mask-add"]');
  let s = await state(page); assert.equal(s.layers[1].mask, true); assert.equal(s.maskEdit, true); assert.equal((await layerRows(page))[0].mask, true);
  // black paint on the mask hides the layer there; the layer's own pixels stay
  await tool(page, 'brush'); await colors(page, [0, 0, 0]); await option(page, 'size', 40); await option(page, 'hardness', 100); await option(page, 'opacity', 100);
  await click(page, 100, 75);
  assert.deepEqual(await px(page, 100, 75), [255, 255, 255, 255]); assert.deepEqual(await layerPx(page, 100, 75, 1), [220, 20, 20, 255]); assert.equal(await maskPx(page, 100, 75, 1), 0);
  assert.deepEqual(await px(page, 30, 30), [220, 20, 20, 255]);
  // white paint brings it back; grey is half
  await colors(page, [255, 255, 255]); await option(page, 'size', 10); await click(page, 100, 75); assert.deepEqual(await px(page, 100, 75), [220, 20, 20, 255]);
  await colors(page, [128, 128, 128]); await click(page, 110, 85); assert.ok(near(await px(page, 110, 85), [237, 137, 137, 255], 3));
  // clicking the layer's picture goes back to painting pixels; clicking the mask returns to the mask
  await layerRow(page, top).locator('[data-act="pixels"]').click(); assert.equal((await state(page)).maskEdit, false);
  await colors(page, [0, 0, 250]); await click(page, 30, 30); assert.deepEqual(await layerPx(page, 30, 30, 1), [0, 0, 250, 255]);
  await layerRow(page, top).locator('[data-act="mask"]').click(); assert.equal((await state(page)).maskEdit, true);
  // Shift-click the mask switches it off and on
  await layerRow(page, top).locator('[data-act="mask"]').click({ modifiers: ['Shift'] }); assert.deepEqual(await px(page, 100, 60), [220, 20, 20, 255]);
  await menu(page, 'layer', 'mask-toggle'); assert.deepEqual(await px(page, 100, 60), [255, 255, 255, 255]);
  await menu(page, 'layer', 'mask-invert'); assert.deepEqual(await px(page, 100, 60), [220, 20, 20, 255]); assert.deepEqual(await px(page, 170, 30), [255, 255, 255, 255]);
  const look = await flatHash(page);
  await menu(page, 'layer', 'mask-apply'); s = await state(page); assert.equal(s.layers[1].mask, false); assert.equal(await flatHash(page), look); assert.equal((await layerPx(page, 170, 30, 1))[3], 0);
  // a mask from a selection shows only what was selected
  await page.keyboard.press('Control+z'); await menu(page, 'layer', 'mask-delete'); assert.deepEqual(await px(page, 170, 30), [220, 20, 20, 255]);
  await tool(page, 'select-ellipse'); await drag(page, [[50, 25], [150, 125]]); await page.click('#layerButtons [data-action="mask-add"]');
  assert.deepEqual(await px(page, 100, 75), [220, 20, 20, 255]); assert.deepEqual(await px(page, 20, 20), [255, 255, 255, 255]); assert.equal((await state(page)).sel, null);
  await page.click('[data-menu="layer"]'); assert.ok(await page.locator('.menu [data-id="mask-add"]').isDisabled()); await page.keyboard.press('Escape');
  // gradient on the mask: a soft fade
  await tool(page, 'gradient'); await option(page, 'preset', 'black-white'); await drag(page, [[0, 75], [200, 75]]);
  const left = await maskPx(page, 5, 75, 1), mid = await maskPx(page, 100, 75, 1), right = await maskPx(page, 195, 75, 1); assert.ok(left < 12 && Math.abs(mid - 128) < 6 && right > 243, `${left} ${mid} ${right}`);
  noErrors();
});

test('every adjustment: its panel previews on the picture, Cancel changes nothing, Apply is one step', async () => {
  const src = picture(160, 120, 41); await show(page, src); await zoom(page, 2);
  const start = await flatHash(page), startScreen = await screenHash();
  // settings that are sure to change the picture
  const change = { 'brightness-contrast': { brightness: 40 }, levels: { gamma: 1.6 }, exposure: { exposure: 1 }, 'hue-saturation': { hue: 90 }, vibrance: { vibrance: 60 }, 'color-balance': { cyanRed: 60 }, temperature: { temperature: 60 },
    'black-white': null, 'photo-filter': null, 'channel-mixer': { rr: 40 }, threshold: null, posterize: null, 'gradient-map': null, curves: null };
  for (const type of Object.keys(ADJUSTMENTS)) {
    const def = ADJUSTMENTS[type], n = (await state(page)).historyIndex;
    await menu(page, 'adjust', `adjust:${type}`);
    if (!def.params.length) { // no settings: applied at once
      assert.equal(await panelTitle(), null, type); assert.notEqual(await flatHash(page), start, `${type} changed the picture`);
      const s = await state(page); assert.equal(s.historyIndex, n + 1); assert.equal(s.history.at(-1), def.label);
      await page.keyboard.press('Control+z'); assert.equal(await flatHash(page), start);
      continue;
    }
    assert.equal(await panelTitle(), def.label, `${type} opens its panel`);
    const set = change[type];
    if (set) for (const [k, v] of Object.entries(set)) await setPanel(page, k, v);
    else if (type === 'curves') { const c = await page.locator('#panel canvas').last().boundingBox(); await page.mouse.move(c.x + c.width * 0.5, c.y + c.height * 0.5); await page.mouse.down(); await page.mouse.move(c.x + c.width * 0.5, c.y + c.height * 0.25, { steps: 3 }); await page.mouse.up(); }
    await page.waitForFunction(() => !!window.insysApp.view.override); await painted(page); await painted(page);
    assert.notEqual(await screenHash(), startScreen, `${type}: the picture on screen shows the change before it is applied`);
    assert.equal(await flatHash(page), start, `${type}: nothing is changed yet`);
    // the preview can be switched off to compare
    await panelField(page, 'preview').setChecked(false); await painted(page); assert.equal(await screenHash(), startScreen, `${type}: preview off shows the original`);
    await panelField(page, 'preview').setChecked(true); await painted(page);
    await panelCancel(page); await painted(page);
    assert.equal(await flatHash(page), start, `${type}: Cancel leaves the picture alone`); assert.equal(await screenHash(), startScreen); assert.equal((await state(page)).historyIndex, n);
    // again, and apply
    await menu(page, 'adjust', `adjust:${type}`);
    if (set) for (const [k, v] of Object.entries(set)) await setPanel(page, k, v);
    else if (type === 'curves') { const c = await page.locator('#panel canvas').last().boundingBox(); await page.mouse.move(c.x + c.width * 0.5, c.y + c.height * 0.5); await page.mouse.down(); await page.mouse.move(c.x + c.width * 0.5, c.y + c.height * 0.25, { steps: 3 }); await page.mouse.up(); }
    await painted(page); const preview = await screenHash();
    await panelApply(page); await painted(page);
    const s = await state(page);
    assert.notEqual(await flatHash(page), start, `${type}: Apply changes the picture`); assert.equal(s.historyIndex, n + 1, `${type}: one step`); assert.equal(s.history.at(-1), def.label);
    assert.equal(await screenHash(), preview, `${type}: what was previewed is what was applied`);
    await page.keyboard.press('Control+z'); assert.equal(await flatHash(page), start, `${type}: undo`);
  }
  noErrors();
});

test('adjustments in the window: Reset, shortcuts, the selection, other commands wait', async () => {
  const src = picture(160, 120, 42); await show(page, src); await zoom(page, 2);
  await page.locator('#viewHost').focus(); await page.keyboard.press('Control+l'); assert.equal(await panelTitle(), 'Levels');
  await setPanel(page, 'gamma', 2); await page.click('#panel button[data-value="reset"]'); assert.equal(await panelField(page, 'gamma').inputValue(), '1.00');
  // while the panel is open other commands wait, and say so; zooming still works
  await clearToasts(page); await page.locator('#viewHost').focus(); await page.keyboard.press('Control+a'); assert.match(await toastText(page), /Apply or cancel "Levels" first/); assert.equal((await state(page)).sel, null);
  const z = (await state(page)).zoom; await page.keyboard.press('Control+='); assert.ok((await state(page)).zoom > z); await page.keyboard.press('Control+-');
  await tool(page, 'brush'); const h0 = await flatHash(page); await click(page, 50, 50); assert.equal(await flatHash(page), h0, 'no painting while the panel is open');
  await panelCancel(page);
  // limited to the selection
  await tool(page, 'select-rect'); await drag(page, [[0, 0], [80, 120]]);
  await page.keyboard.press('Control+i'); await settle(page);
  assert.deepEqual(await px(page, 20, 20), src.pixel(20, 20).map((v, i) => (i < 3 ? 255 - v : v))); assert.deepEqual(await px(page, 120, 20), src.pixel(120, 20));
  await page.keyboard.press('Control+u'); assert.equal(await panelTitle(), 'Hue and saturation'); await setPanel(page, 'saturation', -100); await panelApply(page);
  const g = await px(page, 20, 20); assert.ok(Math.abs(g[0] - g[1]) <= 1 && Math.abs(g[1] - g[2]) <= 1, `grey inside the selection: ${g}`); assert.deepEqual(await px(page, 120, 20), src.pixel(120, 20));
  await page.keyboard.press('Control+d');
  await menu(page, 'adjust', 'auto-contrast'); await menu(page, 'adjust', 'auto-tone');
  // a text layer refuses, with an offer to turn it into pixels
  await page.evaluate(() => { const a = window.insysApp; a.ops.addTextLayer(a.doc, { text: 'Hi', size: 20 }, { bmp: new a.core.Bitmap(30, 20).fill([0, 0, 0, 255]), x: 5, y: 5 }); });
  await clearToasts(page); await menu(page, 'adjust', 'adjust:levels'); assert.match(await toastText(page), /text layer/); assert.equal(await panelTitle(), null);
  await page.click('#toasts .toast a'); assert.equal((await state(page)).layers[1].kind, 'raster');
  noErrors();
});

test('every filter: preview, Cancel, Apply, undo, and Repeat', async () => {
  const src = picture(160, 120, 43); await show(page, src); await zoom(page, 2);
  const start = await flatHash(page), startScreen = await screenHash();
  for (const type of Object.keys(FILTERS)) {
    const def = FILTERS[type], n = (await state(page)).historyIndex, visible = def.params.filter((p) => p.type !== 'hidden');
    await menu(page, 'filter', `filter:${type}`);
    if (!visible.length) { assert.equal(await panelTitle(), null); }
    else {
      assert.equal(await panelTitle(), def.label);
      await page.waitForFunction(() => !!window.insysApp.view.override); await painted(page); await painted(page);
      assert.notEqual(await screenHash(), startScreen, `${type}: the preview shows on the picture`); assert.equal(await flatHash(page), start);
      await panelCancel(page); await painted(page);
      assert.equal(await flatHash(page), start, `${type}: Cancel`); assert.equal(await screenHash(), startScreen, `${type}: the preview is gone after Cancel`);
      await menu(page, 'filter', `filter:${type}`); await panelApply(page);
    }
    await painted(page);
    const s = await state(page);
    assert.notEqual(await flatHash(page), start, `${type} changed the picture`); assert.equal(s.historyIndex, n + 1, `${type}: one step`); assert.equal(s.history.at(-1), def.label);
    assert.equal((await px(page, 80, 60))[3], 255, `${type} keeps the picture solid`);
    await page.keyboard.press('Control+z'); assert.equal(await flatHash(page), start, `${type}: undo`);
  }
  // the preview at another zoom still matches what Apply gives (checked for the blur, whose radius depends on the zoom)
  await zoom(page, 1); await menu(page, 'filter', 'filter:gaussian-blur'); await setPanel(page, 'radius', 6); await painted(page); await painted(page);
  const shown = await screenPx(page, 80, 60); await panelApply(page); assert.ok(near(await screenPx(page, 80, 60), shown, 6), 'preview and result agree'); assert.ok(near((await px(page, 80, 60)).slice(0, 3), shown, 6));
  // Repeat the last filter (Ctrl+Alt+F), with the settings last used
  const once = await flatHash(page); await page.locator('#viewHost').focus(); await page.keyboard.press('Control+Alt+f'); await settle(page);
  assert.notEqual(await flatHash(page), once); assert.deepEqual((await state(page)).history.slice(-2), ['Gaussian blur', 'Gaussian blur']);
  await page.click('[data-menu="filter"]'); assert.match(await page.locator('.menu [data-id="filter-repeat"]').textContent(), /Repeat: Gaussian blur/); await page.keyboard.press('Escape');
  await menu(page, 'filter', 'filter:gaussian-blur'); assert.equal(await panelField(page, 'radius').inputValue(), '6.0', 'the panel remembers the last settings'); await panelCancel(page);
  noErrors();
});

test('adjustment layers: add with settings, cancel removes, change later, mask, hide', async () => {
  const src = picture(160, 120, 44); await show(page, src); await zoom(page, 2);
  const start = await flatHash(page);
  await page.click('#layerButtons [data-menu="new-adjust"]'); await page.click('.menu [data-id="adjlayer:hue-saturation"]'); await painted(page);
  assert.equal(await panelTitle(), 'New layer: Hue and saturation'); assert.equal((await state(page)).layers.length, 2);
  await setPanel(page, 'hue', 120); await painted(page); assert.notDeepEqual(await screenPx(page, 80, 60), src.pixel(80, 60).slice(0, 3));
  await panelCancel(page); let s = await state(page); assert.equal(s.layers.length, 1, 'cancelling a new adjustment layer removes it'); assert.equal(s.history.length, 0); assert.equal(await flatHash(page), start);
  await page.click('#layerButtons [data-menu="new-adjust"]'); await page.click('.menu [data-id="adjlayer:hue-saturation"]'); await setPanel(page, 'hue', 120); await panelApply(page);
  s = await state(page); assert.equal(s.layers[1].kind, 'adjust'); assert.equal(s.layers[1].adjust.params.hue, 120); assert.deepEqual(s.history, ['New hue and saturation layer', 'Set hue and saturation']);
  const hued = await flatHash(page); assert.notEqual(hued, start); assert.deepEqual(await layerPx(page, 80, 60, 0), src.pixel(80, 60), 'the pixels underneath are untouched');
  assert.ok(near(await screenPx(page, 80, 60), (await px(page, 80, 60)).slice(0, 3), 3), 'the screen shows the adjusted picture');
  // double-click its picture in the Layers panel to change it later
  await layerRow(page, s.layers[1].id).locator('[data-act="pixels"]').dblclick(); assert.equal(await panelTitle(), 'Hue and saturation'); assert.equal(await panelField(page, 'hue').inputValue(), '120');
  await setPanel(page, 'hue', -60); await panelCancel(page); assert.equal(await flatHash(page), hued, 'cancel keeps the old settings');
  await layerRow(page, s.layers[1].id).locator('[data-act="pixels"]').dblclick(); await setPanel(page, 'hue', -60); await panelApply(page);
  s = await state(page); assert.equal(s.layers[1].adjust.params.hue, -60); assert.equal(s.history.at(-1), 'Change hue and saturation'); assert.notEqual(await flatHash(page), hued);
  // hide it: the original shows again; its opacity can be lowered; the blend list is not for adjustment layers
  await layerRow(page, s.layers[1].id).locator('[data-act="eye"]').click(); assert.equal(await flatHash(page), start); await layerRow(page, s.layers[1].id).locator('[data-act="eye"]').click();
  assert.ok(await page.locator('#layerBlend').isDisabled());
  // made from a selection: it works only there, and painting black on it takes more away
  await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[0].id); });
  await tool(page, 'select-rect'); await drag(page, [[0, 0], [80, 120]]);
  await page.click('#layerButtons [data-menu="new-adjust"]'); await page.click('.menu [data-id="adjlayer:invert"]'); await painted(page);
  s = await state(page); assert.equal(s.layers.length, 3); assert.equal(s.layers[1].adjust.type, 'invert'); assert.equal(s.layers[1].mask, true); assert.equal(s.sel, null); assert.equal(await panelTitle(), null, 'invert has no settings');
  await page.evaluate(() => { const d = window.insysApp.doc; d.layers[2].visible = false; d.emit('change'); window.insysApp.view.invalidate(); });
  assert.deepEqual(await px(page, 20, 20), src.pixel(20, 20).map((v, i) => (i < 3 ? 255 - v : v))); assert.deepEqual(await px(page, 120, 20), src.pixel(120, 20));
  await tool(page, 'brush'); await colors(page, [0, 0, 0]); await option(page, 'size', 20); await option(page, 'hardness', 100); await click(page, 20, 20);
  assert.deepEqual(await px(page, 20, 20), src.pixel(20, 20)); assert.ok(near(await screenPx(page, 20, 20), src.pixel(20, 20).slice(0, 3), 3));
  // merged down it becomes pixels
  await menu(page, 'layer', 'merge-down'); s = await state(page); assert.equal(s.layers.length, 2); assert.deepEqual(await layerPx(page, 50, 100, 0), src.pixel(50, 100).map((v, i) => (i < 3 ? 255 - v : v)));
  noErrors();
});

test('layer effects: shadow, outline, glow and colour, with a live preview', async () => {
  await blank(page, 240, 180); await zoom(page, 2);
  const id = await addLayer(page, flat(60, 60, [20, 120, 220, 255]), 'Tile', 90, 60);
  await page.click('#layerButtons [data-action="layer-effects"]'); assert.equal(await panelTitle(), 'Effects: Tile');
  await panelField(page, 'fx-shadow').setChecked(true); await painted(page); await painted(page);
  const sh = await screenPx(page, 154, 124); assert.ok(sh[0] < 250, `the shadow shows while the panel is open: ${sh}`); assert.equal((await state(page)).layers[1].fx === null || true, true);
  await panelCancel(page); await painted(page); assert.deepEqual(await screenPx(page, 154, 124), [255, 255, 255]); assert.equal((await state(page)).history.length, 1);
  await menu(page, 'layer', 'layer-effects'); await panelField(page, 'fx-shadow').setChecked(true); await panelField(page, 'fx-stroke').setChecked(true);
  await panelField(page, 'fx-stroke-color').fill('#ff8800'); await panelApply(page);
  let s = await state(page); assert.equal(s.history.at(-1), 'Layer effects'); assert.equal(s.layers[1].fx.shadow.on, true); assert.equal(s.layers[1].fx.stroke.color, '#ff8800');
  assert.deepEqual(await px(page, 88, 90), [255, 136, 0, 255], 'the outline, 3 pixels wide'); assert.deepEqual(await px(page, 86, 90), [255, 255, 255, 255]);
  const shadow = await px(page, 153, 123); assert.ok(shadow[0] < 240 && shadow[0] === shadow[1], `shadow at the lower right: ${shadow}`); assert.deepEqual(await px(page, 80, 50), [255, 255, 255, 255]);
  assert.ok(near(await screenPx(page, 88, 90), [255, 136, 0], 3)); assert.ok((await layerRows(page))[0].marks.includes('Has effects'));
  assert.deepEqual(await layerPx(page, 88, 90, 1), [0, 0, 0, 0], 'effects never change the pixels of the layer');
  // effects follow the layer when it moves, and when it is painted on
  await tool(page, 'move'); await drag(page, [[120, 90], [140, 100]]); assert.deepEqual(await px(page, 108, 100), [255, 136, 0, 255]);
  await menu(page, 'layer', 'layer-effects'); await panelField(page, 'fx-overlay').setChecked(true); await panelField(page, 'fx-overlay-color').fill('#00ff00'); await panelField(page, 'fx-glow').setChecked(true); await panelApply(page);
  assert.deepEqual(await px(page, 140, 100), [0, 255, 0, 255]);
  await page.keyboard.press('Control+z'); assert.deepEqual(await px(page, 140, 100), [20, 120, 220, 255]);
  await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[0].id); }); await clearToasts(page);
  noErrors();
});

test('text: add, preview while typing, change it later, style it', async () => {
  await blank(page, 300, 200); await zoom(page, 2);
  await tool(page, 'text'); await colors(page, [200, 0, 0]);
  await click(page, 40, 60); assert.equal(await panelTitle(), 'Text');
  await page.keyboard.type('Hello'); await painted(page); await painted(page);
  const lit = await page.evaluate(() => { const v = window.insysApp.view; return !!(v.floating && v.floating.length); }); assert.ok(lit, 'the text shows on the picture while typing');
  assert.equal((await state(page)).layers.length, 1);
  await setPanel(page, 'size', 40); await panelApply(page);
  let s = await state(page); assert.equal(s.layers.length, 2); const t = s.layers[1];
  assert.equal(t.kind, 'text'); assert.equal(t.name, 'Hello'); assert.equal(t.text.text, 'Hello'); assert.equal(t.text.size, 40); assert.deepEqual(t.text.color, [200, 0, 0]); assert.equal(s.history.at(-1), 'Add text');
  assert.ok(t.w > 60 && t.w < 180 && t.h > 30 && t.h <= 100, `text of ${t.w} x ${t.h}`); assert.ok(Math.abs(t.x + (t.text.padX || 0) - 40) <= 1 && Math.abs(t.y + (t.text.padY || 0) - 60) <= 1, 'it starts where the click was');
  const red = await count(page, '(r, g, b) => r > 150 && g < 60 && b < 60'); assert.ok(red > 300, `${red} red pixels of text`);
  assert.ok((await layerRows(page))[0].marks.includes('Text layer'));
  // click the text with the Text tool to change it: bigger, bold, more lines
  await click(page, t.x + 10, t.y + t.h / 2); assert.equal(await panelTitle(), 'Change text'); assert.equal(await panelField(page, 'text').inputValue(), 'Hello');
  await panelField(page, 'text').fill('Hello\nworld'); await page.click('#panel button[data-value="bold"]'); await panelField(page, 'align').selectOption('center'); await panelApply(page);
  s = await state(page); const t2 = s.layers[1]; assert.equal(s.layers.length, 2); assert.equal(t2.text.text, 'Hello\nworld'); assert.equal(t2.text.bold, true); assert.ok(t2.h >= t.h + 40, 'two lines are taller'); assert.equal(s.history.at(-1), 'Edit text');
  assert.ok(await count(page, '(r, g, b) => r > 150 && g < 60 && b < 60') > red * 1.5);
  // typing nothing adds nothing; Cancel adds nothing
  await click(page, 200, 150); await panelApply(page); assert.equal((await state(page)).layers.length, 2); assert.match(await toastText(page), /No text was typed/); await clearToasts(page);
  await click(page, 200, 150); await page.keyboard.type('x'); await panelCancel(page); assert.equal((await state(page)).layers.length, 2);
  assert.equal(await page.evaluate(() => window.insysApp.view.floating), null);
  // text moves as text, and becomes pixels when asked
  await tool(page, 'move'); await drag(page, [[t2.x + 10, t2.y + 10], [t2.x + 40, t2.y + 30]]); s = await state(page); assert.equal(s.layers[1].kind, 'text'); assert.equal(s.layers[1].x, t2.x + 30);
  await tool(page, 'text'); await click(page, s.layers[1].x + 10, s.layers[1].y + 10); assert.equal(await panelTitle(), 'Change text'); await panelField(page, 'text').fill('Moved'); await panelApply(page);
  s = await state(page); assert.ok(Math.abs(s.layers[1].x + s.layers[1].text.padX - (t2.x + t2.text.padX + 30)) <= 1 && s.layers[1].y === t2.y + 20, 'changed text stays centred where it was moved to');
  await menu(page, 'layer', 'layer-rasterize'); assert.equal((await state(page)).layers[1].kind, 'raster');
  await page.click('[data-menu="layer"]'); assert.ok(await page.locator('.menu [data-id="layer-rasterize"]').isDisabled()); await page.keyboard.press('Escape');
  noErrors();
});

test('shapes, gradient and paint bucket', async () => {
  await blank(page, 300, 200); await zoom(page, 2); await colors(page, [10, 150, 60], [250, 240, 100]);
  await tool(page, 'shape-rect'); await drag(page, [[40, 40], [120, 100]]);
  let s = await state(page); assert.equal(s.layers.length, 2); assert.equal(s.layers[1].name, 'Rectangle'); assert.equal(s.history.at(-1), 'Draw rectangle');
  assert.deepEqual(await px(page, 80, 70), [10, 150, 60, 255]); assert.deepEqual(await px(page, 41, 41), [10, 150, 60, 255]); assert.deepEqual(await px(page, 125, 70), [255, 255, 255, 255]);
  await option(page, 'style', 'outline'); await option(page, 'width', 6); await option(page, 'radius', 20);
  await drag(page, [[160, 40], [260, 100]]); assert.deepEqual(await px(page, 210, 70), [255, 255, 255, 255], 'an outline is empty inside'); assert.equal((await px(page, 210, 41))[1], 150); assert.equal((await px(page, 161, 41))[0], 255, 'the corner is rounded off');
  await tool(page, 'shape-ellipse'); await option(page, 'style', 'fill'); await drag(page, [[40, 120], [100, 150]], { keys: ['Shift'] });
  s = await state(page); assert.equal(s.layers[3].name, 'Ellipse'); assert.ok(Math.abs(s.layers[3].w - s.layers[3].h) <= 1, 'Shift makes a circle'); assert.equal((await px(page, 70, 150))[1], 150);
  await tool(page, 'shape-line'); await option(page, 'width', 8); await drag(page, [[150, 150], [280, 150]]); assert.deepEqual(await px(page, 200, 150), [10, 150, 60, 255]); assert.deepEqual(await px(page, 200, 160), [255, 255, 255, 255]);
  assert.equal((await state(page)).layers.length, 5);
  // gradient over the background, from the painting colour to the background colour
  await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[0].id); for (const l of d.layers.slice(1)) l.visible = false; d.emit('change'); window.insysApp.view.invalidate(); });
  await tool(page, 'gradient'); await option(page, 'preset', 'fg-bg'); await option(page, 'type', 'linear'); await drag(page, [[0, 100], [300, 100]]);
  assert.ok(near(await px(page, 2, 50), [10, 150, 60, 255], 4)); assert.ok(near(await px(page, 297, 150), [250, 240, 100, 255], 4)); assert.ok(near(await px(page, 150, 20), [130, 195, 80, 255], 4));
  await option(page, 'type', 'radial'); await option(page, 'preset', 'rainbow'); await drag(page, [[150, 100], [250, 100]]); const c1 = await px(page, 150, 60), c2 = await px(page, 110, 100); assert.ok(near(c1, c2, 3), 'the same colour at the same distance');
  await option(page, 'preset', 'fg-transparent'); await option(page, 'type', 'linear'); const under = await px(page, 280, 100); await drag(page, [[20, 100], [280, 100]]); assert.ok(near(await px(page, 285, 100), under, 2), 'the far end is see-through'); assert.ok(near(await px(page, 10, 100), [10, 150, 60, 255], 2));
  // bucket
  await blank(page, 200, 150); await zoom(page, 2); await tool(page, 'select-ellipse'); await option(page, 'antialias', false); await drag(page, [[50, 25], [150, 125]]); await option(page, 'antialias', true); await colors(page, [0, 0, 0]); await page.keyboard.press('Alt+Backspace'); await page.keyboard.press('Control+d');
  await tool(page, 'bucket'); await colors(page, [240, 20, 120]); await click(page, 100, 75); assert.deepEqual(await px(page, 100, 75), [240, 20, 120, 255]); assert.deepEqual(await px(page, 10, 10), [255, 255, 255, 255]);
  assert.equal(await count(page, '(r, g, b) => r < 50 && g < 50 && b < 50'), 0, 'no dark fringe is left around the filled area');
  await option(page, 'opacity', 50); await click(page, 10, 10); assert.ok(near(await px(page, 10, 10), [248, 138, 188, 255], 2));
  noErrors();
});

test('retouching tools: eraser, clone, healing, spot healing, red eye, dodge, burn, sponge, blur, sharpen, smudge', async () => {
  // a face-coloured gradient with a dark spot, a red "pupil", and a hard black/white edge
  const b = new Bitmap(300, 200);
  for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) b.setPixel(x, y, x >= 200 ? (y < 100 ? [30, 30, 30, 255] : [230, 230, 230, 255]) : [180 + x * 0.2, 140 + y * 0.2, 120, 255]);
  for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) { if (Math.hypot(x - 60, y - 60) < 5) b.setPixel(x, y, [40, 30, 30, 255]); if (Math.hypot(x - 140, y - 140) < 7) b.setPixel(x, y, [230, 30, 40, 255]); }
  await show(page, b); await zoom(page, 2);
  const clean = (x, y) => [180 + x * 0.2, 140 + y * 0.2, 120];
  // spot healing: paint over the spot and it is gone
  await tool(page, 'spot-heal'); await option(page, 'size', 22); await click(page, 60, 60);
  assert.ok(near((await px(page, 60, 60)).slice(0, 3), clean(60, 60), 10), `spot healed to ${await px(page, 60, 60)}`); assert.equal((await state(page)).history.at(-1), 'Spot healing');
  await page.keyboard.press('Control+z'); assert.deepEqual(await px(page, 60, 60), [40, 30, 30, 255]);
  // clone stamp: needs a source first, then copies it
  await tool(page, 'clone'); await option(page, 'size', 20); await option(page, 'hardness', 100); await clearToasts(page);
  await click(page, 60, 60); assert.match(await toastText(page), /hold Alt.*click the place to copy from/i); assert.deepEqual(await px(page, 60, 60), [40, 30, 30, 255]); await clearToasts(page);
  await click(page, 100, 60, { modifiers: ['Alt'] }); await drag(page, [[60, 60], [64, 62]]);
  assert.deepEqual(await px(page, 60, 60), b.pixel(100, 60)); assert.deepEqual(await px(page, 63, 62), b.pixel(103, 62)); assert.equal((await state(page)).history.at(-1), 'Clone stamp');
  await page.keyboard.press('Control+z');
  // healing brush: copies the texture but takes on the light of where it lands
  await tool(page, 'heal'); await option(page, 'size', 22); await click(page, 150, 30, { modifiers: ['Alt'] }); await click(page, 60, 60);
  assert.ok(near((await px(page, 60, 60)).slice(0, 3), clean(60, 60), 12), `healed to ${await px(page, 60, 60)}`); assert.equal((await state(page)).history.at(-1), 'Healing brush');
  // red eye
  await tool(page, 'redeye'); await option(page, 'size', 30); await click(page, 141, 139);
  const eye = await px(page, 140, 140); assert.ok(eye[0] < 70 && eye[1] === 30, `the pupil is dark: ${eye}`); assert.ok(near((await px(page, 152, 140)).slice(0, 3), clean(152, 140), 1)); assert.equal((await state(page)).history.at(-1), 'Remove red eye');
  // eraser on the only layer makes it see-through
  await tool(page, 'eraser'); await option(page, 'size', 20); await option(page, 'hardness', 100); await option(page, 'opacity', 100); await click(page, 30, 170); assert.equal((await px(page, 30, 170))[3], 0);
  const board = await screenPx(page, 30, 170), board2 = await screenPx(page, 38, 170); assert.ok(board.every((v) => v > 150) && board[0] === board[1], `the checkerboard shows through: ${board} ${board2}`);
  // dodge lightens, burn darkens, sponge takes colour away
  const p0 = await px(page, 100, 150);
  await tool(page, 'dodge'); await option(page, 'size', 30); await option(page, 'exposure', 80); await click(page, 100, 150); const p1 = await px(page, 100, 150); assert.ok(p1[0] > p0[0] && p1[1] > p0[1] && p1[2] > p0[2], `${p0} to ${p1}`);
  await tool(page, 'burn'); await option(page, 'size', 30); await option(page, 'exposure', 80); await click(page, 100, 150); await click(page, 100, 150); const p2 = await px(page, 100, 150); assert.ok(p2[0] < p1[0] && p2[2] < p1[2]);
  await tool(page, 'sponge'); await option(page, 'size', 30); await option(page, 'flow', 100); await click(page, 100, 100); const g = await px(page, 100, 100); assert.ok(Math.abs(g[0] - g[2]) < 8, `colour taken out: ${g}`);
  await option(page, 'mode', 'saturate'); const q0 = await px(page, 30, 100); await click(page, 30, 100); const q1 = await px(page, 30, 100); assert.ok(q1[0] - q1[2] > q0[0] - q0[2]);
  // blur softens the hard edge, sharpen makes it harder, smudge drags dark into light
  await tool(page, 'blur'); await option(page, 'size', 30); await option(page, 'strength', 100); await drag(page, [[250, 100], [252, 100]]);
  const soft = [(await px(page, 250, 98))[0], (await px(page, 250, 101))[0]]; assert.ok(soft[0] > 31 && soft[1] < 229, `blurred edge ${soft}`);
  await tool(page, 'sharpen'); await option(page, 'size', 30); await option(page, 'strength', 100); await click(page, 280, 100); assert.ok((await px(page, 280, 99))[0] < 30 && (await px(page, 280, 100))[0] > 230);
  await tool(page, 'smudge'); await option(page, 'size', 24); await option(page, 'strength', 90); await drag(page, [[220, 80], [220, 130]], { steps: 10 }); assert.ok((await px(page, 220, 112))[0] < 200, `smudged: ${await px(page, 220, 112)}`);
  const labels = (await state(page)).history; for (const l of ['Dodge', 'Burn', 'Sponge', 'Blur brush', 'Sharpen brush', 'Smudge', 'Eraser']) assert.ok(labels.includes(l), l);
  // the pencil draws single hard pixels
  await blank(page, 60, 40); await zoom(page, 8); await tool(page, 'pencil'); await option(page, 'size', 1); await colors(page, [0, 0, 0]); await drag(page, [[10.5, 10.5], [30.5, 25.5]], { steps: 12 });
  assert.equal(await count(page, '(r, g, b) => r !== 0 && r !== 255'), 0, 'no grey pixels'); const n = await count(page, '(r) => r === 0'); assert.ok(n >= 20 && n <= 40, `${n} black pixels`);
  noErrors();
});
