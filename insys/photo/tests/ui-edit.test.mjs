// Selections, cropping, moving and transforming, and the Layers panel, all through the window.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, show, blank, painted, state, px, layerPx, maskPx, selAt, flatHash, count, at, screenPx, click, drag, tool, option, colors, menu, run, ok, dialogButton, dialogGone, dialogTitle, field, toastText, clearToasts, zoom, layerRows, layerRow, addLayer, waitToast, panelApply, panelCancel, setPanel, panelField } from './helpers-ui.mjs';
import { picture, flat, Bitmap } from './helpers-core.mjs';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app.close(); });
const noErrors = () => { assert.deepEqual(app.errors, []); };
const near = (a, b, tol = 2) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
const sel = async () => (await state(page)).sel;
/** A white picture with a red square (60 to 139) and a blue disc, for the selection tools to find. */
function shapes() {
  const b = flat(300, 200, [255, 255, 255, 255]);
  for (let y = 60; y < 140; y++) for (let x = 60; x < 140; x++) b.setPixel(x, y, [220, 20, 20, 255]);
  for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) if (Math.hypot(x - 220, y - 100) < 40) b.setPixel(x, y, [20, 20, 220, 255]);
  return b;
}

test('rectangle and ellipse selection: drag, add, take away, overlap, square, click away', async () => {
  await show(page, shapes()); await zoom(page, 2);
  await tool(page, 'select-rect');
  await drag(page, [[50, 40], [150, 120]]);
  assert.deepEqual(await sel(), { count: 8000, x: 50, y: 40, w: 100, h: 80 });
  assert.deepEqual((await state(page)).history, ['Rectangular selection']);
  await drag(page, [[140, 100], [200, 160]], { keys: ['Shift'] });
  assert.deepEqual(await sel(), { count: 8000 + 3600 - 200, x: 50, y: 40, w: 150, h: 120 });
  await drag(page, [[50, 40], [100, 80]], { keys: ['Alt'] });
  assert.equal((await sel()).count, 8000 + 3600 - 200 - 2000); assert.equal(await selAt(page, 60, 50), 0); assert.equal(await selAt(page, 120, 50), 255);
  await drag(page, [[0, 0], [120, 200]], { keys: ['Shift', 'Alt'] });
  assert.deepEqual(await sel(), { count: 3600, x: 50, y: 40, w: 70, h: 80 });
  // a click without dragging lets go of the selection
  await click(page, 250, 30); assert.equal(await sel(), null);
  // the mode can also be set in the options bar; Shift pressed after starting keeps a square
  await drag(page, [[10, 10], [60, 60]]); await option(page, 'mode', 'add'); await drag(page, [[200, 10], [250, 60]]);
  assert.equal((await sel()).count, 5000); await option(page, 'mode', 'replace');
  const a = await at(page, 20, 20), b = await at(page, 120, 70);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 3 }); await page.keyboard.down('Shift'); await page.mouse.move(b.x + 1, b.y); await page.mouse.up(); await page.keyboard.up('Shift'); await painted(page);
  const sq = await sel(); assert.equal(sq.w, sq.h); assert.ok(Math.abs(sq.w - 100) <= 1);
  // ellipse, with soft edges from the feather option
  await tool(page, 'select-ellipse'); await drag(page, [[100, 50], [200, 150]]);
  const e = await sel(); assert.ok(Math.abs(e.count - Math.PI * 2500) < 200, `ellipse of ${e.count} pixels`); // the soft edge pixels count too assert.equal(await selAt(page, 150, 100), 255); assert.equal(await selAt(page, 103, 53), 0);
  await option(page, 'feather', 6); await drag(page, [[100, 50], [200, 150]]);
  const edge = await selAt(page, 100, 100); assert.ok(edge > 60 && edge < 200, `feathered edge is ${edge}`);
  await option(page, 'feather', 0);
  // Ctrl+A, Ctrl+Shift+I, Ctrl+D
  await page.locator('#toolOptions [name="opt-feather"]').press('Enter'); // back to the picture: now Ctrl+A means the picture, not the text in the box
  await page.keyboard.press('Control+a'); assert.equal((await sel()).count, 60000);
  await drag(page, [[100, 50], [200, 150]]); await page.keyboard.press('Control+Shift+i'); assert.ok(Math.abs((await sel()).count - (60000 - Math.PI * 2500)) < 200);
  await page.keyboard.press('Control+d'); assert.equal(await sel(), null);
  await page.keyboard.press('Control+z'); assert.ok(await sel(), 'a selection can be undone back');
  noErrors();
});

test('lasso and polygon lasso', async () => {
  await show(page, shapes()); await zoom(page, 2);
  await tool(page, 'lasso');
  await drag(page, [[50, 50], [150, 50], [150, 150], [50, 150], [50, 52]], { steps: 6 });
  let s = await sel(); assert.ok(Math.abs(s.count - 10000) < 300, `lasso selected ${s.count}`); assert.equal(await selAt(page, 100, 100), 255); assert.equal(await selAt(page, 30, 100), 0);
  await tool(page, 'lasso-poly');
  for (const p of [[200, 30], [280, 30], [240, 110]]) await click(page, ...p);
  assert.equal((await state(page)).history.at(-1), 'Lasso', 'nothing yet: the shape is still open');
  await page.keyboard.press('Enter'); await painted(page);
  s = await sel(); assert.ok(Math.abs(s.count - 3200) < 200, `triangle of ${s.count}`); assert.equal(await selAt(page, 240, 50), 255); assert.equal(await selAt(page, 100, 100), 0);
  // closing by clicking the first point again; Backspace takes back a corner; Esc gives up
  for (const p of [[20, 20], [60, 20], [60, 60], [150, 190], [20, 60]]) { await click(page, ...p); if (p[0] === 150) await page.keyboard.press('Backspace'); }
  await click(page, 20, 20); s = await sel(); assert.ok(Math.abs(s.count - 1600) < 120, `square of ${s.count}`);
  await click(page, 200, 150); await click(page, 250, 150); await page.keyboard.press('Escape'); await click(page, 5, 5); await page.keyboard.press('Escape');
  assert.ok(Math.abs((await sel()).count - 1600) < 120);
  // double-click closes too
  await click(page, 200, 120); await click(page, 280, 120); const p = await at(page, 280, 180); await page.mouse.click(p.x, p.y); await page.mouse.click(p.x, p.y, { clickCount: 2, delay: 20 }); await painted(page);
  s = await sel(); assert.ok(s && s.x >= 199 && s.count > 1500 && s.count < 3000, JSON.stringify(s));
  noErrors();
});

test('magic wand and quick selection find the shapes', async () => {
  await show(page, shapes()); await zoom(page, 2);
  await tool(page, 'wand'); await option(page, 'tolerance', 20); await option(page, 'antialias', false);
  await click(page, 100, 100); assert.deepEqual(await sel(), { count: 6400, x: 60, y: 60, w: 80, h: 80 });
  await click(page, 220, 100, { modifiers: ['Shift'] }); const both = (await sel()).count; assert.ok(Math.abs(both - 6400 - Math.PI * 1600) < 60);
  await click(page, 100, 100, { modifiers: ['Alt'] }); assert.ok(Math.abs((await sel()).count - Math.PI * 1600) < 60);
  await click(page, 5, 5); assert.ok(Math.abs((await sel()).count - (60000 - 6400 - Math.PI * 1600)) < 60, 'the white around the shapes');
  await option(page, 'contiguous', false); await option(page, 'tolerance', 255); await click(page, 5, 5); assert.equal((await sel()).count, 60000);
  await option(page, 'contiguous', true); await option(page, 'tolerance', 32);
  await page.keyboard.press('Control+d');
  await tool(page, 'quick-select'); await option(page, 'size', 16); await option(page, 'tolerance', 30);
  await drag(page, [[80, 80], [120, 120]]);
  let q = await sel(); // the selection grows out from the stroke and stops at the edge of the square
  assert.ok(q.x === 60 && q.y === 60 && q.w === 80 && q.h === 80 && q.count > 5000 && q.count <= 6400, JSON.stringify(q));
  assert.equal(await selAt(page, 62, 62), 255); assert.equal(await selAt(page, 58, 100), 0);
  assert.equal((await state(page)).history.at(-1), 'Quick selection');
  await drag(page, [[100, 100], [100, 110]], { keys: ['Alt'] }); assert.equal(await selAt(page, 100, 100), 0, 'Alt takes away'); q = await sel(); assert.ok(!q || q.count < 3000);
  await page.keyboard.press('Control+z'); assert.equal(await selAt(page, 100, 100), 255); await page.keyboard.press('Control+d');
  // Select menu: by colour, grow, shrink, feather, border
  await colors(page, [20, 20, 220]); await menu(page, 'select', 'select-color'); await field(page, 'v').fill('10'); await ok(page);
  const disc = (await sel()).count; assert.ok(Math.abs(disc - Math.PI * 1600) < 60);
  await menu(page, 'select', 'grow'); await field(page, 'v').fill('5'); await ok(page); assert.ok((await sel()).count > disc + 1000);
  await menu(page, 'select', 'shrink'); await field(page, 'v').fill('5'); await ok(page); assert.ok(Math.abs((await sel()).count - disc) < 200);
  await menu(page, 'select', 'border'); await field(page, 'v').fill('6'); await ok(page); assert.equal(await selAt(page, 220, 100), 0); assert.equal(await selAt(page, 220, 61), 255);
  await menu(page, 'select', 'feather'); await field(page, 'v').fill('3'); await ok(page); const f = await selAt(page, 220, 55); assert.ok(f > 0 && f < 255);
  await page.keyboard.press('Control+d');
  await page.click('[data-menu="select"]'); assert.ok(await page.locator('.menu [data-id="feather"]').isDisabled()); await page.keyboard.press('Escape');
  noErrors();
});

test('filling, clearing, copying and pasting what is selected', async () => {
  await show(page, shapes()); await zoom(page, 2);
  await tool(page, 'select-rect'); await drag(page, [[10, 10], [50, 50]]);
  await colors(page, [0, 200, 0], [200, 200, 0]);
  await page.keyboard.press('Alt+Backspace'); assert.deepEqual(await px(page, 20, 20), [0, 200, 0, 255]); assert.deepEqual(await px(page, 55, 20), [255, 255, 255, 255]);
  await page.keyboard.press('Control+Backspace'); assert.deepEqual(await px(page, 20, 20), [200, 200, 0, 255]);
  await page.keyboard.press('Delete'); assert.equal((await px(page, 20, 20))[3], 0, 'cleared to transparent');
  assert.deepEqual((await state(page)).history.slice(-3), ['Fill', 'Fill', 'Clear']);
  await menu(page, 'edit', 'fill'); await field(page, 'what').selectOption('black'); await field(page, 'opacity').fill('50'); await ok(page);
  assert.ok(near(await px(page, 20, 20), [0, 0, 0, 128]));
  await menu(page, 'edit', 'stroke'); await field(page, 'width').fill('4'); await field(page, 'where').selectOption('outside'); await ok(page);
  assert.deepEqual(await px(page, 8, 30), [0, 200, 0, 255]); assert.deepEqual(await px(page, 4, 30), [255, 255, 255, 255]);
  // copy the red square, paste: a new layer in the middle of the view; paste in place: where it was
  await drag(page, [[60, 60], [140, 140]]); await page.keyboard.press('Control+c'); await waitToast(page, /Copied/);
  await page.keyboard.press('Control+v'); await painted(page);
  let s = await state(page); assert.equal(s.layers.length, 2); assert.equal(s.layers[1].name, 'Pasted layer'); assert.deepEqual([s.layers[1].w, s.layers[1].h], [80, 80]); assert.equal(s.tool, 'move'); assert.equal(s.sel, null);
  assert.deepEqual([s.layers[1].x, s.layers[1].y], [110, 60], 'in the middle of the picture');
  await page.keyboard.press('Control+Shift+v'); await painted(page); s = await state(page); assert.deepEqual([s.layers[2].x, s.layers[2].y], [60, 60]);
  // cut leaves a hole; Ctrl+J makes a layer from the selection without changing the look
  await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[0].id); });
  await tool(page, 'select-rect'); await drag(page, [[180, 60], [260, 140]]); const before = await flatHash(page);
  await page.keyboard.press('Control+j'); assert.equal(await flatHash(page), before); s = await state(page); assert.equal(s.layers.length, 4); assert.equal(s.layers[1].name, 'Layer from selection');
  await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[0].id); });
  await drag(page, [[180, 60], [260, 140]]); await page.keyboard.press('Control+x'); assert.equal((await layerPx(page, 220, 100, 0))[3], 0);
  // nothing selected on an empty part: a clear message, no step
  const n = (await state(page)).history.length; await clearToasts(page);
  await page.evaluate(() => { const a = window.insysApp; a.ops.addLayer(a.doc, 'Empty'); }); await page.keyboard.press('Control+c');
  assert.match(await toastText(page), /empty|nothing/i); assert.equal((await state(page)).history.length, n + 1);
  noErrors();
});

test('crop: drag, handles, shapes, Enter and Esc', async () => {
  const src = picture(300, 200, 21); await show(page, src); await zoom(page, 2);
  await tool(page, 'crop');
  await drag(page, [[50, 40], [200, 140]]);
  await page.keyboard.press('Escape'); await page.keyboard.press('Enter'); assert.equal((await state(page)).w, 300, 'Esc gave the crop up');
  await drag(page, [[50, 40], [200, 140]]);
  await drag(page, [[200, 140], [250, 160]]); // the corner handle
  await drag(page, [[100, 100], [110, 105]]); // inside: move the whole box
  await page.keyboard.press('Enter'); await painted(page);
  let s = await state(page); assert.deepEqual([s.w, s.h], [200, 120]); assert.deepEqual(s.history, ['Crop']);
  assert.deepEqual(await px(page, 0, 0), src.pixel(60, 45)); assert.deepEqual(await px(page, 199, 119), src.pixel(259, 164));
  await page.keyboard.press('Control+z'); assert.deepEqual([(await state(page)).w, (await state(page)).h], [300, 200]);
  // a fixed shape, applied with the button in the options bar
  await zoom(page, 2); await option(page, 'ratio', '1:1'); await drag(page, [[20, 20], [120, 60]]);
  await page.click('#toolOptions .optbtn[data-action="crop-apply"]'); await painted(page);
  s = await state(page); assert.equal(s.w, s.h); assert.equal(s.w, 100);
  await option(page, 'ratio', 'free');
  await page.click('#toolOptions .optbtn[data-action="crop-apply"]'); assert.match(await toastText(page), /Drag over the part/); await clearToasts(page);
  // Image menu: crop to the selection, canvas size, picture size, rotate, flip, trim
  await show(page, src); await zoom(page, 2); await tool(page, 'select-rect'); await drag(page, [[100, 50], [200, 150]]);
  await menu(page, 'image', 'crop-selection'); s = await state(page); assert.deepEqual([s.w, s.h], [100, 100]); assert.deepEqual(await px(page, 0, 0), src.pixel(100, 50));
  await menu(page, 'image', 'canvas-size'); assert.equal(await dialogTitle(page), 'Canvas size'); await field(page, 'width').fill('140'); await field(page, 'height').fill('120'); await ok(page);
  s = await state(page); assert.deepEqual([s.w, s.h], [140, 120]); assert.deepEqual(await px(page, 20, 10), src.pixel(100, 50)); assert.equal((await px(page, 5, 5))[3], 0);
  await menu(page, 'image', 'trim'); s = await state(page); assert.deepEqual([s.w, s.h], [100, 100]);
  await menu(page, 'image', 'image-size'); await field(page, 'width').fill('50'); await field(page, 'width').dispatchEvent('input');
  assert.equal(await field(page, 'height').inputValue(), '50', 'the height follows to keep the shape'); await ok(page);
  s = await state(page); assert.deepEqual([s.w, s.h], [50, 50]); assert.equal(s.history.at(-1), 'Image size');
  await menu(page, 'image', 'image-size'); await field(page, 'keep').setChecked(false); await field(page, 'width').fill('80'); await field(page, 'width').dispatchEvent('input'); await field(page, 'method').selectOption('nearest'); await ok(page);
  s = await state(page); assert.deepEqual([s.w, s.h], [80, 50]);
  const c = await px(page, 10, 10); await menu(page, 'image', 'rotate-cw'); s = await state(page); assert.deepEqual([s.w, s.h], [50, 80]); assert.deepEqual(await px(page, 39, 10), c);
  await menu(page, 'image', 'flip-h'); assert.deepEqual(await px(page, 10, 10), c);
  await menu(page, 'image', 'rotate-180'); assert.deepEqual(await px(page, 39, 69), c); await menu(page, 'image', 'flip-v'); await menu(page, 'image', 'rotate-ccw');
  s = await state(page); assert.deepEqual([s.w, s.h], [80, 50]);
  noErrors();
});

test('moving: drag, arrow keys, picking the layer under the pointer, moving selected pixels', async () => {
  await blank(page, 300, 200); await zoom(page, 2);
  const a = await addLayer(page, flat(40, 40, [220, 20, 20, 255]), 'Red', 20, 20), b = await addLayer(page, flat(40, 40, [20, 20, 220, 255]), 'Blue', 200, 100);
  await tool(page, 'move');
  await drag(page, [[40, 40], [100, 90]]); // press on the red square although the blue one is active
  let s = await state(page); assert.equal(s.activeId, a); assert.deepEqual([s.layers[1].x, s.layers[1].y], [80, 70]); assert.equal(s.history.at(-1), 'Move');
  assert.deepEqual(await px(page, 100, 90), [220, 20, 20, 255]); assert.deepEqual(await px(page, 40, 40), [255, 255, 255, 255]);
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Shift+ArrowDown'); s = await state(page); assert.deepEqual([s.layers[1].x, s.layers[1].y], [81, 80]); assert.equal(s.history.at(-1), 'Nudge');
  await drag(page, [[220, 120], [220, 60]], { keys: ['Shift'] }); s = await state(page); assert.equal(s.activeId, b); assert.deepEqual([s.layers[2].x, s.layers[2].y], [200, 40]);
  // with "pick the layer under the pointer" off, the active layer moves wherever the drag starts
  await option(page, 'autoSelect', false); await drag(page, [[10, 190], [20, 195]]); s = await state(page); assert.deepEqual([s.layers[2].x, s.layers[2].y], [210, 45]); await option(page, 'autoSelect', true);
  // a locked layer stays put and says why
  await page.evaluate((id) => { const a = window.insysApp; a.ops.setLayerProps(a.doc, id, { locked: true }); }, b); await clearToasts(page);
  await drag(page, [[220, 60], [100, 150]]); assert.match(await toastText(page), /locked/); s = await state(page); assert.deepEqual([s.layers[2].x, s.layers[2].y], [210, 45]);
  // selected pixels: only they move, and they leave a hole
  await page.evaluate((id) => { const d = window.insysApp.doc; d.setActive(id); }, a);
  await tool(page, 'select-rect'); await drag(page, [[81, 80], [101, 100]]); await tool(page, 'move'); await drag(page, [[90, 90], [30, 150]]);
  s = await state(page); assert.equal(s.history.at(-1), 'Move selection'); assert.deepEqual(await px(page, 25, 145), [220, 20, 20, 255]); assert.deepEqual(await px(page, 90, 90), [255, 255, 255, 255]); assert.deepEqual(await px(page, 110, 110), [220, 20, 20, 255]);
  assert.deepEqual({ x: s.sel.x, y: s.sel.y, w: s.sel.w }, { x: 21, y: 140, w: 20 }, 'the selection travels with the pixels');
  noErrors();
});

test('free transform: scale, rotate, move, apply and cancel', async () => {
  await blank(page, 300, 200); await zoom(page, 2);
  await addLayer(page, flat(60, 40, [220, 20, 20, 255]), 'Red', 100, 80); // centre (130, 100)
  await tool(page, 'move');
  await page.keyboard.press('Control+t'); let s = await state(page); assert.equal(s.tool, 'transform');
  await drag(page, [[160, 120], [190, 140]]); // the lower right corner, away from the centre: twice the size
  await page.keyboard.press('Escape'); s = await state(page); assert.equal(s.tool, 'move'); assert.deepEqual([s.layers[1].w, s.layers[1].h], [60, 40], 'Esc leaves the layer as it was'); assert.equal(s.history.length, 1);
  await menu(page, 'edit', 'transform');
  await drag(page, [[160, 120], [190, 140]]);
  assert.ok(near(await screenPx(page, 185, 135), [220, 20, 20], 6), 'the preview shows the larger shape before it is applied');
  await page.keyboard.press('Enter'); await painted(page);
  s = await state(page); assert.deepEqual([s.layers[1].x, s.layers[1].y, s.layers[1].w, s.layers[1].h], [70, 60, 120, 80]); assert.equal(s.history.at(-1), 'Transform');
  assert.deepEqual(await px(page, 75, 65), [220, 20, 20, 255]); assert.deepEqual(await px(page, 65, 65), [255, 255, 255, 255]);
  // a side handle stretches one way only; dragging outside turns; the Apply button finishes
  await page.keyboard.press('Control+t'); await drag(page, [[190, 100], [160, 100]]); await page.click('#toolOptions .optbtn[data-action="transform-apply"]'); await painted(page);
  s = await state(page); assert.deepEqual([s.layers[1].w, s.layers[1].h], [60, 80]);
  await page.keyboard.press('Control+t'); await drag(page, [[130, 20], [240, 100]], { keys: ['Shift'], steps: 8 }); await page.keyboard.press('Enter'); await painted(page);
  s = await state(page); assert.deepEqual([s.layers[1].w, s.layers[1].h], [80, 60], 'a quarter turn'); assert.deepEqual(await px(page, 95, 100), [220, 20, 20, 255]);
  // moving inside the box in whole pixels is a plain move (every pixel kept)
  await page.keyboard.press('Control+t'); await drag(page, [[130, 100], [150, 110]]); await page.keyboard.press('Enter'); await painted(page);
  s = await state(page); assert.equal(s.history.at(-1), 'Move'); assert.deepEqual([s.layers[1].x, s.layers[1].y], [110, 80]);
  // starting another command applies the transform first; undo while transforming gives it up
  await page.keyboard.press('Control+t'); await drag(page, [[150, 110], [140, 100]]); await page.keyboard.press('Control+z'); s = await state(page); assert.equal(s.tool, 'move'); assert.deepEqual([s.layers[1].x, s.layers[1].y], [110, 80]);
  await page.keyboard.press('Control+t'); await drag(page, [[150, 110], [140, 100]]); await page.keyboard.press('Control+a'); s = await state(page); assert.deepEqual([s.layers[1].x, s.layers[1].y], [100, 70]); assert.ok(s.sel);
  await page.keyboard.press('Control+d');
  // Edit menu: flip and rotate the layer
  const c = [220, 20, 20, 255]; await menu(page, 'edit', 'layer-rotate-cw'); s = await state(page); assert.deepEqual([s.layers[1].w, s.layers[1].h], [60, 80]); assert.deepEqual(await px(page, 140, 100), c);
  await menu(page, 'edit', 'layer-flip-h'); await menu(page, 'edit', 'layer-flip-v'); await menu(page, 'edit', 'layer-rotate-ccw'); await menu(page, 'edit', 'layer-rotate-180');
  // flipping a plain square changes nothing, so those leave no step behind
  assert.deepEqual((await state(page)).history, ['Add picture as layer', 'Transform', 'Transform', 'Transform', 'Move', 'Move', 'Select all', 'Deselect', 'Rotate layer', 'Rotate layer']);
  noErrors();
});

test('the Layers panel: add, pick, rename, hide, opacity, blend, reorder, duplicate, delete, lock', async () => {
  await show(page, picture(200, 150, 31)); await zoom(page, 2);
  await page.click('#layerButtons [data-action="layer-new"]'); await page.keyboard.press('Control+Shift+n');
  let rows = await layerRows(page); assert.deepEqual(rows.map((r) => r.name), ['Layer 2', 'Layer 1', 'Background']); assert.equal(rows[0].active, true);
  const [l2, l1, bg] = rows.map((r) => r.id);
  await layerRow(page, l1).click(); assert.equal((await state(page)).activeId, l1);
  // paint on layer 1: the background's own pixels stay as they were
  const bgBefore = await layerPx(page, 100, 75, 0);
  await tool(page, 'brush'); await colors(page, [250, 250, 0]); await option(page, 'size', 30); await option(page, 'hardness', 100); await option(page, 'opacity', 100); await click(page, 100, 75);
  assert.deepEqual(await px(page, 100, 75), [250, 250, 0, 255]); assert.deepEqual(await layerPx(page, 100, 75, 0), bgBefore); assert.deepEqual(await layerPx(page, 100, 75, 1), [250, 250, 0, 255]);
  // hide and show with the eye
  await layerRow(page, l1).locator('[data-act="eye"]').click(); assert.deepEqual(await px(page, 100, 75), bgBefore); assert.equal((await layerRows(page))[1].hidden, true);
  await clearToasts(page); await click(page, 50, 50); assert.match(await toastText(page), /hidden/); await clearToasts(page);
  await layerRow(page, l1).locator('[data-act="eye"]').click(); assert.deepEqual(await px(page, 100, 75), [250, 250, 0, 255]);
  // opacity box and blend list
  await page.fill('#layerOpacity', '50'); await page.dispatchEvent('#layerOpacity', 'change'); await painted(page);
  const half = await px(page, 100, 75); assert.ok(near(half, [(250 + bgBefore[0]) / 2, (250 + bgBefore[1]) / 2, bgBefore[2] / 2, 255], 1), `half see-through gives ${half}`);
  assert.ok(near(await screenPx(page, 100, 75), half.slice(0, 3), 3));
  await page.selectOption('#layerBlend', 'multiply'); await painted(page);
  rows = await layerRows(page); assert.equal(rows[1].sub, 'Multiply · 50%'); assert.deepEqual((await state(page)).history.slice(-2), ['Layer opacity', 'Blend mode']);
  // dragging the slider is one step in the history, however far it is dragged
  const n = (await state(page)).history.length, slider = await page.locator('#layerOpacityRange').boundingBox();
  await page.mouse.move(slider.x + slider.width * 0.5, slider.y + slider.height / 2); await page.mouse.down(); await page.mouse.move(slider.x + slider.width * 0.7, slider.y + slider.height / 2, { steps: 5 }); await page.mouse.move(slider.x + slider.width * 0.9, slider.y + slider.height / 2, { steps: 5 }); await page.mouse.up(); await painted(page);
  let s = await state(page); assert.equal(s.history.length, n + 1); assert.ok(s.layers[1].opacity > 0.8 && s.layers[1].opacity < 1);
  // rename by double-click
  await layerRow(page, l1).locator('.lname').dblclick(); await page.keyboard.type('Sun'); await page.keyboard.press('Enter');
  assert.equal((await layerRows(page))[1].name, 'Sun'); assert.equal((await state(page)).history.at(-1), 'Rename layer');
  await layerRow(page, l1).locator('.lname').dblclick(); await page.keyboard.type('Nope'); await page.keyboard.press('Escape'); assert.equal((await layerRows(page))[1].name, 'Sun');
  // reorder: keys, menu, and dragging a row
  await page.locator('#viewHost').focus(); await page.keyboard.press('Control+]'); assert.deepEqual((await layerRows(page)).map((r) => r.name), ['Sun', 'Layer 2', 'Background']);
  await page.keyboard.press('Control+]'); assert.match(await toastText(page), /already on top/); await clearToasts(page);
  await menu(page, 'layer', 'layer-bottom'); assert.deepEqual((await layerRows(page)).map((r) => r.name), ['Layer 2', 'Background', 'Sun']);
  await layerRow(page, l1).dragTo(layerRow(page, l2), { targetPosition: { x: 60, y: 4 } }); await painted(page);
  assert.deepEqual((await layerRows(page)).map((r) => r.name), ['Sun', 'Layer 2', 'Background'], 'dropped above the top row');
  await layerRow(page, l1).dragTo(layerRow(page, bg), { targetPosition: { x: 60, y: 4 } }); await painted(page);
  assert.deepEqual((await layerRows(page)).map((r) => r.name), ['Layer 2', 'Sun', 'Background']);
  // duplicate, lock, delete
  await page.click('#layerButtons [data-action="layer-duplicate"]'); rows = await layerRows(page); assert.deepEqual(rows.map((r) => r.name), ['Layer 2', 'Sun copy', 'Sun', 'Background']); assert.equal(rows[1].active, true);
  await menu(page, 'layer', 'layer-lock'); assert.ok((await layerRows(page))[1].marks.some((m) => /Locked/.test(m)));
  await clearToasts(page); await click(page, 30, 30); assert.match(await toastText(page), /locked/); await clearToasts(page);
  await layerRow(page, rows[1].id).locator('[data-act="lock"]').click(); assert.equal((await state(page)).layers[2].locked, false);
  await page.click('#layerButtons [data-action="layer-delete"]'); assert.deepEqual((await layerRows(page)).map((r) => r.name), ['Layer 2', 'Sun', 'Background']);
  // the right-click menu works on the row it was opened on
  await layerRow(page, bg).click({ button: 'right' }); await page.click('.menu [data-id="layer-duplicate"]'); assert.deepEqual((await layerRows(page)).map((r) => r.name), ['Layer 2', 'Sun', 'Background copy', 'Background']);
  // merging
  const look = await flatHash(page);
  await layerRow(page, l1).click(); await page.locator('#viewHost').focus(); await page.keyboard.press('Control+e'); await page.waitForFunction(() => window.insysApp.doc.layers.length === 3); await painted(page);
  await menu(page, 'layer', 'flatten'); s = await state(page); assert.equal(s.layers.length, 1); assert.deepEqual(s.history.slice(-2), ['Merge down', 'Flatten image']);
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); assert.equal(await flatHash(page), look);
  await page.keyboard.press('Control+Shift+e'); await page.waitForFunction(() => window.insysApp.doc.layers.length === 1);
  await menu(page, 'layer', 'layer-delete'); assert.match(await toastText(page), /last layer|only layer|at least one/i);
  noErrors();
});
