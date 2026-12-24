// Files through the window: opening with the file chooser, saving, exporting, projects, Photoshop files,
// dropping, the clipboard, and the question about changes that are not saved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, show, blank, painted, state, px, flatHash, flatBitmap, dropFiles, click, drag, tool, colors, run, ok, dialogButton, dialogGone, dialogTitle, field, toastText, clearToasts, settle, chooseFile, downloadOf, addLayer, waitToast, zoom, layerRows } from './helpers-ui.mjs';
import { picture, flat, same, maxDiff, png, tmp, oracle, fs, path, Bitmap } from './helpers-core.mjs';
import { decodePng, encodePng } from '../app/js/core/png.js';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app.close(); });
const noErrors = () => { assert.deepEqual(app.errors, []); };
const write = (name, bytes) => { const f = path.join(tmp, name); fs.writeFileSync(f, bytes); return f; };
const openBar = () => page.click('#mainbar [data-action="open"]');
const more = async (id) => { await page.click('[data-menu="more"]'); await page.click(`.menu [data-id="${id}"]`); };
const dialogText = () => page.evaluate(() => { const d = document.querySelector('#dialogs .backdrop:last-child .dlg'); return d ? d.textContent : null; });
/** Wait for a dialog with this title. */
const waitDialog = (title) => page.waitForFunction((t) => { const d = document.querySelector('#dialogs .backdrop:last-child .dlg h2'); return d && d.textContent === t; }, title);
const pickFormat = (value) => page.click(`#dialogs .dlg input[name="format"][value="${value}"]`);

test('open a PNG with the file chooser: the exact pixels, also under see-through parts', async () => {
  const src = picture(64, 48, 5, 'soft'), file = write('Holiday.png', encodePng(src));
  await chooseFile(page, () => page.click('#welcome [data-action="open"]'), file); await page.waitForFunction(() => window.insysApp.doc); await settle(page);
  const s = await state(page);
  assert.deepEqual([s.w, s.h, s.layers.length, s.dirty, s.file.name, s.file.format], [64, 48, 1, false, 'Holiday.png', 'png']);
  assert.ok(same(await flatBitmap(page), src));
  assert.match(await page.title(), /^Holiday\.png - InSys Photo$/);
  noErrors();
});

test('open JPEG (also one stored sideways), WebP, GIF and BMP', async () => {
  for (const [kind, name] of [['plain', 'a.jpg'], ['rotated', 'b.jpg'], ['webp', 'c.webp'], ['gif', 'd.gif'], ['bmp', 'e.bmp']]) {
    const file = path.join(tmp, name); oracle('makejpeg', file, kind);
    await chooseFile(page, openBar, file); await page.waitForFunction((n) => window.insysApp.file.name === n, name); await settle(page);
    const s = await state(page); assert.deepEqual([s.w, s.h, s.dirty], [64, 48, false], `${name} is 64 x 48 and upright`);
    assert.equal(s.file.format, { 'a.jpg': 'jpeg', 'b.jpg': 'jpeg', 'c.webp': 'webp' }[name] || null, 'GIF and BMP can be opened but are not saved over');
    const tol = name.endsWith('.jpg') ? 8 : name.endsWith('.gif') ? 40 : 0;
    const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
    assert.ok(near(await px(page, 10, 30), [200, 30, 40, 255]), `${name} left ${await px(page, 10, 30)}`);
    assert.ok(near(await px(page, 50, 30), [20, 60, 210, 255]), `${name} right ${await px(page, 50, 30)}`);
    assert.ok(near(await px(page, 30, 3), [240, 240, 240, 255]), `${name} top ${await px(page, 30, 3)}`);
  }
  noErrors();
});

test('files that are not pictures say so and leave the open picture alone', async () => {
  await show(page, flat(40, 30, [10, 120, 200, 255]), { name: 'keep.png', format: 'png' }); const before = await flatHash(page);
  const bad = [['notes.png', Buffer.from('this is not a picture')], ['empty.jpg', Buffer.alloc(0)], ['cut.png', Buffer.from(encodePng(picture(50, 50, 1, 'opaque')).subarray(0, 60))], ['broken.psd', Buffer.concat([Buffer.from('8BPS'), Buffer.alloc(40, 7)])], ['broken.insysphoto', Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(60, 9)])]];
  for (const [name, bytes] of bad) {
    await clearToasts(page);
    await chooseFile(page, openBar, write(name, bytes)); await waitToast(page, /not a picture that can be opened here|Photoshop file could not be read|it is damaged/);
    const s = await state(page); assert.equal(s.file.name, 'keep.png', `${name}: ${await toastText(page)}`); assert.equal(await flatHash(page), before);
    assert.equal(await dialogTitle(page), null);
  }
  await clearToasts(page);
  noErrors();
});

test('Save writes the same kind of file back; it never flattens layers without asking', async () => {
  const src = picture(80, 60, 8, 'opaque');
  await chooseFile(page, openBar, write('Beach.png', encodePng(src))); await page.waitForFunction(() => window.insysApp.file.name === 'Beach.png'); await settle(page);
  await zoom(page, 4); await tool(page, 'pencil'); await colors(page, [255, 0, 0]); await drag(page, [[10, 10], [40, 10]]);
  assert.equal((await state(page)).dirty, true); assert.match(await page.title(), /^Beach\.png • - InSys Photo$|^• Beach\.png|Beach\.png\*/);
  let dl = await downloadOf(page, () => page.keyboard.press('Control+s')); await waitToast(page, /Saved Beach\.png/); await clearToasts(page);
  assert.equal(dl.name, 'Beach.png'); assert.ok(same(decodePng(dl.bytes), await flatBitmap(page))); assert.deepEqual((await px(page, 20, 10)).slice(0, 3), [255, 0, 0]);
  assert.equal(oracle('imginfo', write('saved-beach.png', dl.bytes)).format, 'PNG');
  let s = await state(page); assert.equal(s.dirty, false);
  // undo after saving: the picture differs from the file again
  await page.keyboard.press('Control+z'); assert.equal((await state(page)).dirty, true); await page.keyboard.press('Control+y'); assert.equal((await state(page)).dirty, false);
  // with a second layer, Save asks instead of writing a flat PNG over the file
  await addLayer(page, flat(20, 20, [0, 200, 0, 255]), 'Patch', 30, 20);
  await page.click('#mainbar [data-action="save"]'); await waitDialog('Save as');
  assert.match(await dialogText(), /layers or other things that a PNG file cannot hold/);
  assert.equal(await page.locator('#dialogs .dlg input[name="format"]:checked').getAttribute('value'), 'project');
  await dialogButton(page, 'false'); await dialogGone(page); s = await state(page); assert.equal(s.dirty, true); assert.equal(s.file.name, 'Beach.png');
  // a flat copy can be written on purpose; the open picture keeps its layers and still counts as not saved
  await page.keyboard.press('Control+s'); await waitDialog('Save as'); await pickFormat('png');
  dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Saved a copy as Beach\.png/); await clearToasts(page);
  assert.ok(same(decodePng(dl.bytes), await flatBitmap(page))); s = await state(page); assert.equal(s.dirty, true); assert.equal(s.layers.length, 2); assert.equal(s.file.format, 'png');
  // the project keeps everything, and becomes the file that Save writes from then on
  await page.keyboard.press('Control+Shift+s'); await waitDialog('Save as');
  dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Saved Beach\.insysphoto/); await clearToasts(page);
  assert.equal(dl.name, 'Beach.insysphoto'); s = await state(page); assert.deepEqual([s.dirty, s.file.name, s.file.format], [false, 'Beach.insysphoto', 'project']);
  const info = oracle('zipinfo', write('Beach.insysphoto', dl.bytes)); assert.equal(info.bad, null); assert.equal(info.manifest.layers.length, 2);
  await tool(page, 'pencil'); await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[1].id); }); await drag(page, [[32, 22], [45, 22]]);
  dl = await downloadOf(page, () => page.keyboard.press('Control+s')); await waitToast(page, /Saved Beach\.insysphoto/); await clearToasts(page);
  assert.equal(dl.name, 'Beach.insysphoto'); assert.equal((await state(page)).dirty, false);
  const want = await flatBitmap(page), layersWere = (await state(page)).layers.map((l) => [l.name, l.x, l.y, l.w, l.h]);
  // open that project again: the same layers and the same picture
  await blank(page, 10, 10);
  await chooseFile(page, openBar, write('Beach2.insysphoto', dl.bytes)); await page.waitForFunction(() => window.insysApp.file.name === 'Beach2.insysphoto'); await settle(page);
  s = await state(page); assert.deepEqual(s.layers.map((l) => [l.name, l.x, l.y, l.w, l.h]), layersWere); assert.equal(s.file.format, 'project'); assert.equal(s.dirty, false);
  assert.ok(same(await flatBitmap(page), want));
  noErrors();
});

test('a JPEG with see-through parts is not saved over without asking', async () => {
  const file = path.join(tmp, 'photo.jpg'); oracle('makejpeg', file, 'plain');
  await chooseFile(page, openBar, file); await page.waitForFunction(() => window.insysApp.file.name === 'photo.jpg'); await settle(page);
  await zoom(page, 4); await tool(page, 'pencil'); await colors(page, [0, 0, 0]); await drag(page, [[5, 20], [30, 20]]);
  let dl = await downloadOf(page, () => page.keyboard.press('Control+s')); await waitToast(page, /Saved photo\.jpg/); await clearToasts(page);
  const info = oracle('imginfo', write('photo-out.jpg', dl.bytes)); assert.equal(info.format, 'JPEG'); assert.deepEqual(info.size, [64, 48]);
  const ref = png(await flatBitmap(page), 'photo-ref'); const d = oracle('imgdiff', path.join(tmp, 'photo-out.jpg'), ref); assert.ok(d.mean < 4, JSON.stringify(d));
  await tool(page, 'eraser'); await drag(page, [[40, 30], [50, 30]]); assert.equal((await px(page, 45, 30))[3], 0);
  await page.keyboard.press('Control+s'); await waitDialog('Save as'); assert.match(await dialogText(), /transparent parts, which a JPEG file cannot hold/);
  await dialogButton(page, 'false'); await dialogGone(page); assert.equal((await state(page)).dirty, true);
  noErrors();
});

test('Export: PNG, JPEG with quality and a colour behind see-through parts, WebP', async () => {
  const src = picture(120, 90, 4, 'opaque');
  await show(page, src, { name: 'Card.png', format: 'png' });
  await addLayer(page, flat(40, 30, [250, 200, 0, 255]), 'Label', 20, 20);
  await tool(page, 'select-rect'); await zoom(page, 2); await drag(page, [[80, 50], [110, 80]]); await page.keyboard.press('Delete'); await page.keyboard.press('Control+d');
  // the top layer was active, so nothing of the background went; make a real hole in the background instead
  await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[0].id); });
  await drag(page, [[80, 50], [110, 80]]); await page.keyboard.press('Delete'); await page.keyboard.press('Control+d'); assert.equal((await px(page, 95, 65))[3], 0);
  const want = await flatBitmap(page), ref = png(want, 'card-ref'), dirtyBefore = (await state(page)).dirty;
  // PNG: exact
  await more('export'); await waitDialog('Export'); assert.equal(await field(page, 'format').inputValue(), 'png'); assert.ok(await field(page, 'quality').isHidden());
  let dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Exported Card\.png/); await clearToasts(page);
  assert.equal(dl.name, 'Card.png'); assert.ok(same(decodePng(dl.bytes), want));
  // JPEG, on black
  await more('export'); await waitDialog('Export'); await field(page, 'format').selectOption('jpeg'); await field(page, 'matte').selectOption('black'); await field(page, 'quality').fill('95'); await field(page, 'quality').dispatchEvent('change');
  dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Exported Card\.jpg/); await clearToasts(page);
  const big = dl.bytes.length, jpg = write('card.jpg', dl.bytes); let info = oracle('imginfo', jpg); assert.equal(info.format, 'JPEG'); assert.deepEqual(info.size, [120, 90]);
  const onBlack = want.clone(); for (let i = 0; i < onBlack.data.length; i += 4) { const a = onBlack.data[i + 3] / 255; for (let c = 0; c < 3; c++) onBlack.data[i + c] = Math.round(onBlack.data[i + c] * a); onBlack.data[i + 3] = 255; }
  let d = oracle('imgdiff', jpg, png(onBlack, 'card-black')); assert.ok(d.mean < 6, JSON.stringify(d));
  const hole = decodePng(encodePng(onBlack)).pixel(95, 65); assert.deepEqual(hole.slice(0, 3), [0, 0, 0]);
  // a low quality is a smaller file
  await more('export'); await waitDialog('Export'); await field(page, 'format').selectOption('jpeg'); await field(page, 'quality').fill('20'); await field(page, 'quality').dispatchEvent('change');
  dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Exported/); await clearToasts(page);
  assert.ok(dl.bytes.length < big * 0.7, `${dl.bytes.length} against ${big}`); info = oracle('imginfo', write('card-small.jpg', dl.bytes)); assert.equal(info.format, 'JPEG');
  // the dialog says how large the file will be, for the settings chosen, and the file written is exactly that large
  const expected = async () => { await page.waitForSelector('#dialogs .dlg .export-size[data-bytes]'); return page.$eval('#dialogs .dlg .export-size', (el) => ({ bytes: Number(el.dataset.bytes), text: el.textContent })); };
  const said = (n) => `Expected size: ${n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`}`;
  await more('export'); await waitDialog('Export');
  const asPng = await expected(); assert.equal(asPng.text, said(asPng.bytes));
  await field(page, 'format').selectOption('jpeg'); await field(page, 'matte').selectOption('black'); await field(page, 'quality').fill('95'); await field(page, 'quality').dispatchEvent('change');
  assert.equal(await page.$eval('#dialogs .dlg .export-size', (el) => el.textContent), 'Working out the size…', 'a size that belongs to other settings is not left on screen');
  const fine = await expected(); assert.equal(fine.bytes, big, 'the size shown for 95% on black is the size of the file exported that way above');
  await field(page, 'quality').fill('20'); await field(page, 'quality').dispatchEvent('change');
  const coarse = await expected(); assert.ok(coarse.bytes < fine.bytes * 0.7, `${coarse.bytes} against ${fine.bytes}`); assert.equal(coarse.text, said(coarse.bytes));
  await field(page, 'matte').selectOption('white'); // the colour behind changes the file, so the size is worked out again
  assert.equal(await page.$eval('#dialogs .dlg .export-size', (el) => el.dataset.bytes || ''), '');
  const onWhite = await expected();
  dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Exported Card\.jpg/); await clearToasts(page);
  assert.equal(dl.bytes.length, onWhite.bytes, 'the file written is as large as the dialog said');
  assert.equal(oracle('imginfo', write('card-said.jpg', dl.bytes)).format, 'JPEG');
  // Export pressed before the size is worked out still writes the file for the settings on screen
  await more('export'); await waitDialog('Export'); await field(page, 'format').selectOption('webp'); await field(page, 'quality').fill('35'); await field(page, 'quality').dispatchEvent('change');
  dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Exported Card\.webp/); await clearToasts(page);
  const early = dl.bytes.length; assert.equal(oracle('imginfo', write('card-early.webp', dl.bytes)).format, 'WEBP');
  await more('export'); await waitDialog('Export'); await field(page, 'format').selectOption('webp'); await field(page, 'quality').fill('35'); await field(page, 'quality').dispatchEvent('change');
  assert.equal((await expected()).bytes, early); await dialogButton(page, 'false'); await dialogGone(page);
  // WebP keeps the hole
  await more('export'); await waitDialog('Export'); await field(page, 'format').selectOption('webp'); await field(page, 'quality').fill('100'); await field(page, 'quality').dispatchEvent('change');
  dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Exported Card\.webp/); await clearToasts(page);
  const webp = write('card.webp', dl.bytes); info = oracle('imginfo', webp); assert.equal(info.format, 'WEBP'); assert.deepEqual(info.size, [120, 90]); assert.ok(info.mean[3] < 255, 'the hole is still see-through');
  d = oracle('imgdiff', webp, png(onBlack, 'card-black2')); assert.ok(d.mean < 6, JSON.stringify(d));
  // exporting is not saving: the layers are still there and the picture is as unsaved as before
  const s = await state(page); assert.equal(s.layers.length, 2); assert.equal(s.dirty, dirtyBefore); assert.equal(s.file.name, 'Card.png');
  await more('export'); await waitDialog('Export'); await dialogButton(page, 'false'); await dialogGone(page);
  noErrors(); void ref;
});

test('Photoshop files: saved ones open in other software, and theirs open here', async () => {
  await show(page, picture(100, 70, 2, 'opaque'), { name: 'Poster.png', format: 'png' });
  await addLayer(page, picture(40, 30, 7, 'soft'), 'Sticker', 25, 15);
  await page.evaluate(() => { const a = window.insysApp, d = a.doc; a.ops.setLayerProps(d, d.layers[1].id, { opacity: 0.6, blend: 'multiply' }); });
  const want = await flatBitmap(page);
  await page.keyboard.press('Control+Shift+s'); await waitDialog('Save as'); await pickFormat('psd');
  const dl = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Saved a copy as Poster\.psd/); await clearToasts(page);
  assert.equal(dl.name, 'Poster.psd');
  const info = oracle('psdinfo', write('Poster.psd', dl.bytes), png(want, 'poster-ref'));
  assert.deepEqual(info.size, [100, 70]); assert.deepEqual(info.layers.map((l) => [l.name, l.left, l.top, l.width, l.height, l.blend]), [['Background', 0, 0, 100, 70, 'normal'], ['Sticker', 25, 15, 40, 30, 'multiply']]);
  assert.equal(info.layers[1].opacity, 153); assert.ok(info.composite.mean < 1.5, JSON.stringify(info.composite));
  if (await dialogTitle(page)) await ok(page);
  // one written by other software
  const theirs = path.join(tmp, 'theirs.psd'), made = oracle('makepsd', theirs);
  await chooseFile(page, openBar, theirs); await waitDialog('Save your changes?'); await dialogButton(page, 'discard');
  await page.waitForFunction(() => window.insysApp.file.name === 'theirs.psd'); await settle(page); if (await dialogTitle(page)) await ok(page);
  const s = await state(page); assert.deepEqual([s.w, s.h], made.size); assert.deepEqual(s.layers.map((l) => [l.name, l.x, l.y]), [['Bottom', 0, 0], ['Top patch', 7, 5]]); assert.ok(Math.abs(s.layers[1].opacity - 128 / 255) < 0.01);
  assert.equal(s.file.format, 'psd'); assert.equal(s.dirty, false);
  // Save on a Photoshop file asks, because a Photoshop file does not hold everything
  await page.keyboard.press('Control+s'); await waitDialog('Save as'); await dialogButton(page, 'false'); await dialogGone(page);
  noErrors();
});

test('dropping files: the first opens, more become layers; adding pictures as layers', async () => {
  await page.reload(); await page.waitForSelector('body[data-ready="1"]'); assert.equal(await state(page), null);
  const a = picture(90, 60, 1, 'opaque'), b = flat(30, 20, [255, 0, 255, 255]), c = flat(10, 10, [0, 255, 255, 255]);
  await dropFiles(page, [{ name: 'First.png', bytes: encodePng(a) }, { name: 'Second.png', bytes: encodePng(b) }]);
  await waitToast(page, /Added as a new layer/); await settle(page);
  let s = await state(page); assert.deepEqual([s.w, s.h, s.file.name], [90, 60, 'First.png']); assert.deepEqual(s.layers.map((l) => l.name), ['Background', 'Second']); assert.equal(s.tool, 'move');
  assert.deepEqual([s.layers[1].x, s.layers[1].y, s.layers[1].w, s.layers[1].h], [30, 20, 30, 20], 'the added picture sits in the middle');
  assert.deepEqual(await px(page, 45, 30), [255, 0, 255, 255]); assert.equal(s.dirty, true); await clearToasts(page);
  // a drop on an open picture adds layers and does not replace it
  await dropFiles(page, [{ name: 'Third.png', bytes: encodePng(c) }]); await waitToast(page, /Added as a new layer/); await clearToasts(page);
  s = await state(page); assert.deepEqual(s.layers.map((l) => l.name), ['Background', 'Second', 'Third']); assert.equal(s.file.name, 'First.png');
  // one undo per added picture
  await page.keyboard.press('Control+z'); assert.equal((await state(page)).layers.length, 2);
  // Image, Add a picture as a layer: several at once, of different kinds
  const jpg = path.join(tmp, 'side.jpg'); oracle('makejpeg', jpg, 'rotated');
  await chooseFile(page, async () => { await page.click('[data-menu="image"]'); await page.click('.menu [data-id="place"]'); }, [write('Dot.png', encodePng(c)), jpg]);
  await waitToast(page, /Added 2 pictures as new layers/); await clearToasts(page);
  s = await state(page); assert.deepEqual(s.layers.map((l) => l.name), ['Background', 'Second', 'Dot', 'side']); assert.deepEqual([s.layers[3].w, s.layers[3].h], [64, 48]);
  // something that is not a picture is skipped with a message, the rest is added
  await chooseFile(page, () => more('place'), [write('junk.png', Buffer.from('junk')), write('Dot2.png', encodePng(c))]);
  await waitToast(page, /Added as a new layer/); assert.match(await toastText(page), /not a picture/); await clearToasts(page);
  assert.deepEqual((await state(page)).layers.map((l) => l.name), ['Background', 'Second', 'Dot', 'side', 'Dot2']);
  app.errors.length = 0;
});

test('changes that are not saved: Open and New ask first', async () => {
  await show(page, flat(50, 40, [255, 255, 255, 255]), { name: 'Work.png', format: 'png' });
  await zoom(page, 4); await tool(page, 'pencil'); await colors(page, [0, 0, 255]); await drag(page, [[5, 5], [20, 5]]); const mine = await flatHash(page);
  const other = write('Other.png', encodePng(flat(20, 20, [9, 9, 9, 255])));
  // Cancel: nothing happens
  await chooseFile(page, openBar, other); await waitDialog('Save your changes?'); assert.match(await dialogText(), /"Work\.png" has changes that are not saved/);
  await dialogButton(page, 'cancel'); await dialogGone(page); let s = await state(page); assert.equal(s.file.name, 'Work.png'); assert.equal(await flatHash(page), mine); assert.equal(s.dirty, true);
  // Save: the file is written first, then the other picture opens
  let pending = page.waitForEvent('download');
  await chooseFile(page, openBar, other); await waitDialog('Save your changes?'); await dialogButton(page, 'save');
  const dl = await pending; assert.equal(dl.suggestedFilename(), 'Work.png'); const saved = decodePng(new Uint8Array(fs.readFileSync(await dl.path()))); assert.deepEqual(saved.pixel(10, 5), [0, 0, 255, 255]);
  await page.waitForFunction(() => window.insysApp.file.name === 'Other.png'); await settle(page); await clearToasts(page);
  // Don't save: the changes go
  await tool(page, 'pencil'); await zoom(page, 4); await drag(page, [[2, 2], [10, 2]]); assert.equal((await state(page)).dirty, true);
  await page.click('#mainbar [data-action="new"]'); await waitDialog('New picture'); await field(page, 'width').fill('64'); await field(page, 'height').fill('32'); await page.click('#dialogs .backdrop:last-child .dlg button.primary');
  await waitDialog('Save your changes?'); assert.match(await dialogText(), /start a new picture/); await dialogButton(page, 'discard'); await dialogGone(page);
  s = await state(page); assert.deepEqual([s.w, s.h, s.file.name, s.dirty], [64, 32, 'Untitled', false]);
  // a picture without changes is replaced without a question
  await chooseFile(page, openBar, other); await page.waitForFunction(() => window.insysApp.file.name === 'Other.png'); assert.equal(await dialogTitle(page), null);
  // a new picture that was never saved: Save asks for a name and a kind
  await blank(page, 30, 30); await tool(page, 'pencil'); await zoom(page, 4); await drag(page, [[2, 2], [10, 2]]);
  await page.keyboard.press('Control+s'); await waitDialog('Save as'); await pickFormat('png');
  const dl2 = await downloadOf(page, () => page.click('#dialogs .dlg button.primary')); await waitToast(page, /Saved Untitled\.png/); await clearToasts(page);
  assert.equal(dl2.name, 'Untitled.png'); s = await state(page); assert.deepEqual([s.dirty, s.file.name, s.file.format], [false, 'Untitled.png', 'png']);
  noErrors();
});

test('the clipboard: a picture copied in another program pastes as a layer, or opens when nothing is open', async () => {
  const outside = picture(24, 16, 9, 'opaque');
  const put = (bmp) => page.evaluate(async (b64) => { const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]); }, Buffer.from(encodePng(bmp)).toString('base64'));
  await show(page, flat(100, 80, [255, 255, 255, 255]), { name: 'Board.png', format: 'png' }); await zoom(page, 2);
  await page.bringToFront(); await put(outside);
  await page.keyboard.press('Control+v'); await page.waitForFunction(() => window.insysApp.doc.layers.length === 2); await settle(page);
  let s = await state(page); assert.deepEqual([s.layers[1].w, s.layers[1].h, s.tool], [24, 16, 'move']); assert.deepEqual([s.layers[1].x, s.layers[1].y], [38, 32], 'pasted in the middle of the view'); assert.equal(s.history.at(-1), 'Paste');
  assert.deepEqual(await px(page, 38, 32), outside.pixel(0, 0)); assert.deepEqual(await px(page, 61, 47), outside.pixel(23, 15));
  // copying inside the app wins over the older outside picture
  await tool(page, 'select-rect'); await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[0].id); }); await drag(page, [[0, 0], [10, 10]]);
  await page.keyboard.press('Control+c'); await waitToast(page, /Copied/); await clearToasts(page); await page.keyboard.press('Control+Shift+v'); await page.waitForFunction(() => window.insysApp.doc.layers.length === 3); await settle(page);
  s = await state(page); const top = s.layers.find((l) => l.w === 10 && l.h === 10); assert.ok(top, 'the copied square was pasted'); assert.deepEqual([top.x, top.y], [0, 0], 'in the same place');
  // with nothing open, pasting makes a new picture of the clipboard's size
  await page.evaluate(() => { window.insysApp.doc.savedIndex = window.insysApp.doc.historyIndex; });
  await page.reload(); await page.waitForSelector('body[data-ready="1"]'); await page.bringToFront(); await put(outside);
  await page.keyboard.press('Control+v'); await page.waitForFunction(() => window.insysApp.doc); await settle(page);
  s = await state(page); assert.deepEqual([s.w, s.h, s.layers.length, s.file.name], [24, 16, 1, 'Untitled']); assert.ok(same(await flatBitmap(page), outside));
  noErrors();
});
