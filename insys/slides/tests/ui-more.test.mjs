// More of the window: the look of pictures and tables, the lines that help to line things up
// while dragging, and slides copied from one presentation into another.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, key, act, slide, deckInfo, boxOf, drag, raw, drawShape, typeTitle, titles, download, choose, bigPng, openFiles, dlg, dialogTitle, toastText } from './helpers-ui.mjs';
import { needsPython, tmpDir, validate, pyRead, save } from './helpers-core.mjs';

const P = (id) => `#panel [data-id="${id}"]`;
const slider = async (page, sel, value) => { await page.locator(sel).evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, value); await drawn(page); };
const media = (page, id) => page.evaluate((id) => { const d = window.insys.app.doc; const s = d.deck.slides[d.view.slideId].shapes.find((x) => x.id === id); const m = d.deck.media.get(s.media); return { type: m.type, size: m.bytes.length, ext: m.ext }; }, id);
const blank = async (page) => { await key(page, 'Mod+m'); await page.click('#btnLayout'); await page.click('#menus [data-layout][data-name="Blank"]'); await drawn(page); };
/** A photo-like picture of 1600 by 1200 as PNG bytes (several megabytes: noise does not pack). */
const photo = (page) => page.evaluate(() => {
  const c = Object.assign(document.createElement('canvas'), { width: 1600, height: 1200 });
  const g = c.getContext('2d');
  const im = g.createImageData(1600, 1200);
  let s = 7;
  for (let i = 0; i < im.data.length; i += 4) { s = (s * 1103515245 + 12345) & 0x7fffffff; const v = ((i / 4) % 1600) / 8 + (s % 40); im.data[i] = v; im.data[i + 1] = 255 - v; im.data[i + 2] = 100 + ((s >> 8) % 64); im.data[i + 3] = 255; }
  g.putImageData(im, 0, 0);
  return c.toDataURL('image/png').split(',')[1];
}).then((b64) => Buffer.from(b64, 'base64'));
const addPicture = async (page, name, data) => {
  const before = (await slide(page)).shapes.filter((x) => x.kind === 'pic').length;
  await choose(page, () => page.click('#toolbar [data-action="add-picture"]'), [{ name, type: 'image/png', data }]);
  await page.waitForFunction((n) => { const { app } = window.insys; return app.doc.deck.slides[app.doc.view.slideId].shapes.filter((x) => x.kind === 'pic').length > n; }, before);
  await drawn(page);
  return (await slide(page)).shapes.filter((x) => x.kind === 'pic').at(-1).id;
};

test('a picture: brighter, more contrast, cut to a shape, replaced by another, made smaller in the file, and all of it saved', { skip: needsPython }, async () => {
  const { page, errors, close } = await launch();
  try {
    await blank(page);
    await page.click('#btnPanel'); await drawn(page);
    const id = await addPicture(page, 'photo.png', await photo(page));
    const first = await media(page, id);
    assert.equal(first.type, 'image/png');
    assert.ok(first.size > 1_000_000, `the test picture is large (${first.size} bytes)`);
    assert.match(await page.locator('#panel .hintline').first().textContent(), /^PNG, \d+(\.\d)? MB$/);
    // brightness and contrast
    await slider(page, P('bright'), 40);
    await slider(page, P('contrast'), -30);
    let p = await raw(page, id);
    assert.deepEqual([p.bright, p.contrast], [40, -30]);
    const filter = () => page.evaluate((id) => document.querySelector(`#slide g.sl-sh[data-id="${id}"] image`).style.filter, id);
    assert.match(await filter(), /brightness\(1\.4\)/);
    assert.match(await filter(), /contrast\(0\.7\)/);
    assert.deepEqual((await slide(page)).sel, [id], 'the picture stays selected while the panel is used');
    // one undo takes a whole slide of the slider back
    await key(page, 'Mod+z');
    assert.equal((await raw(page, id)).contrast, undefined);
    assert.equal((await raw(page, id)).bright, 40);
    await page.evaluate((id) => window.insys.stage.select([id]), id); await drawn(page);
    // cut to a shape
    await page.click(P('crop-shape')); await drawn(page);
    await page.click('#menus .shapemenu button[data-prst="ellipse"]'); await drawn(page);
    assert.equal((await raw(page, id)).geom.prst, 'ellipse');
    assert.equal(await page.locator(`#slide g.sl-sh[data-id="${id}"] [clip-path]`).count() >= 1, true, 'the picture is drawn cut to the shape');
    // make the pictures smaller
    await act(page, 'compress-pictures');
    assert.equal(await dialogTitle(page), 'Make the pictures smaller');
    assert.match(await dlg(page).textContent(), /The 1 picture takes \d+(\.\d)? MB of the file\./);
    await dlg(page).locator('select').selectOption('96');
    await dlg(page).locator('button.primary').click();
    await page.waitForFunction(() => document.getElementById('busy').hidden && !document.querySelector('#dialogs .dlg'));
    await drawn(page);
    const small = await media(page, id);
    assert.equal(small.type, 'image/jpeg', 'a photo becomes a JPEG');
    assert.ok(small.size < first.size / 4, `the picture is much smaller (${first.size} to ${small.size} bytes)`);
    assert.match(await toastText(page), /smaller|saved/i);
    assert.equal((await raw(page, id)).bright, 40, 'its settings are kept');
    await key(page, 'Mod+z');
    assert.deepEqual(await media(page, id), first, 'undo brings the original back');
    await key(page, 'Mod+y');
    assert.equal((await media(page, id)).size, small.size);
    // the file
    const file = await download(page, () => key(page, 'Mod+s'));
    const saved = save(tmpDir(), 'picture.pptx', file.data);
    assert.deepEqual(validate(saved), []);
    assert.ok(file.data.length < first.size / 3, 'the saved file holds the small picture only');
    const py = pyRead(saved);
    assert.equal(py.slides[1].shapes.at(-1).type, 'PICTURE');
    await openFiles(page, [{ name: 'picture again.pptx', data: file.data }]);
    await page.locator('#thumbs .thumb').nth(1).click(); await drawn(page);
    const again = (await slide(page)).shapes.find((x) => x.kind === 'pic');
    const back = await raw(page, again.id);
    assert.deepEqual([back.bright, back.geom.prst, back.w, back.h], [40, 'ellipse', p.w, p.h], 'brightness, shape and size come back from the file');
    await page.locator('#doctabList .ix-doctab').first().click(); await drawn(page);
    // replaced by another picture: the place and the settings stay
    await page.evaluate((id) => window.insys.stage.select([id]), id); await drawn(page);
    await choose(page, () => act(page, 'replace-picture'), [{ name: 'blue.png', type: 'image/png', data: await bigPng(page) }]);
    await page.waitForFunction(([id, size]) => { const d = window.insys.app.doc; const s = d.deck.slides[d.view.slideId].shapes.find((x) => x.id === id); return d.deck.media.get(s.media).bytes.length !== size; }, [id, small.size]);
    await drawn(page);
    const swapped = await raw(page, id);
    assert.equal((await media(page, id)).type, 'image/png');
    assert.deepEqual([swapped.bright, swapped.geom.prst], [40, 'ellipse']);
    assert.ok(Math.abs((swapped.x + swapped.w / 2) - (p.x + p.w / 2)) < 20000 && Math.abs((swapped.y + swapped.h / 2) - (p.y + p.h / 2)) < 20000, 'the new picture sits where the old one was');
    assert.ok(Math.abs(swapped.w / swapped.h - 2) < 0.02, 'in its own proportions (2 to 1)');
    // everything taken off again
    await act(page, 'picture-reset');
    const plain = await raw(page, id);
    assert.deepEqual([plain.bright, plain.contrast, plain.geom.prst], [undefined, undefined, 'rect']);
    assert.equal(await filter(), '');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a table: a style, its options, borders and a colour for chosen cells, drawn on the slide and saved', { skip: needsPython }, async () => {
  const { page, errors, close } = await launch();
  try {
    await blank(page);
    await page.click('#btnPanel'); await drawn(page);
    await page.click('#toolTable'); await drawn(page);
    await page.click('#menus .tgrid button[data-r="3"][data-c="3"]'); await drawn(page);
    const t = (await slide(page)).shapes.find((x) => x.kind === 'tbl');
    const cellAt = (r, c) => page.evaluate(([id, r, c]) => { const td = document.querySelector(`#slide g[data-id="${id}"] td[data-cell="${r},${c}"]`); const b = td.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }, [t.id, r, c]);
    const cellCss = (r, c) => page.evaluate(([id, r, c]) => { const td = document.querySelector(`#slide g[data-id="${id}"] td[data-cell="${r},${c}"]`); const cs = getComputedStyle(td); return { bg: cs.backgroundColor, top: cs.borderTopWidth, topStyle: cs.borderTopStyle, weight: getComputedStyle(td.querySelector('p, div') || td).fontWeight }; }, [t.id, r, c]);
    const select = async () => { await page.evaluate((id) => window.insys.stage.select([id]), t.id); await drawn(page); };
    assert.equal(await page.locator('#panel .tstyles button').count(), 28, 'twenty-eight table styles are on offer');
    const before = await raw(page, t.id);
    const head0 = await cellCss(0, 0), body0 = await cellCss(1, 0);
    assert.notEqual(head0.bg, body0.bg, 'a new table has a header row in another colour');
    // another style
    await page.click('#panel .tstyles button[title="Grid - Accent 2"]'); await drawn(page);
    let tb = await raw(page, t.id);
    assert.notEqual(tb.look.styleId, before.look.styleId);
    assert.equal(await page.locator('#panel .tstyles button.on').getAttribute('title'), 'Grid - Accent 2');
    assert.notEqual((await cellCss(0, 0)).bg, head0.bg, 'the header takes the colour of the new style');
    assert.deepEqual((await slide(page)).sel, [t.id], 'the table stays selected');
    // options: no header row, banded columns
    await page.locator(P('tbl-firstRow')).uncheck(); await drawn(page);
    tb = await raw(page, t.id);
    assert.equal(!!tb.look.firstRow, false);
    assert.equal((await cellCss(0, 1)).bg, (await cellCss(2, 1)).bg, 'without a header the first row is banded like the third');
    await page.locator(P('tbl-firstRow')).check(); await drawn(page);
    assert.equal((await raw(page, t.id)).look.firstRow, true);
    // borders and a colour for the four cells at the bottom right
    await drag(page, await cellAt(1, 1), await cellAt(2, 2));
    assert.deepEqual(await page.evaluate(() => { const r = window.insys.format.cellRange(); return [r.r0, r.c0, r.r1, r.c1]; }), [1, 1, 2, 2]);
    await page.click('#panel [data-border="outer"]'); await drawn(page);
    tb = await raw(page, t.id);
    assert.equal(tb.rows[1].cells[1].borders.t.w, 12700);
    assert.equal(tb.rows[1].cells[1].borders.l.w, 12700);
    assert.equal(tb.rows[1].cells[1].borders.b, undefined, 'an outside border is not put between the chosen cells');
    assert.equal(tb.rows[2].cells[2].borders.b.w, 12700);
    assert.equal(tb.rows[0].cells[0].borders, undefined, 'cells that were not chosen are left alone');
    await page.selectOption(P('fill-type'), 'solid'); await drawn(page);
    await page.click(P('fill-color')); await drawn(page);
    await page.fill('#menus .colormenu input[type="text"]', '#FFD54A');
    await page.press('#menus .colormenu input[type="text"]', 'Enter'); await drawn(page);
    tb = await raw(page, t.id);
    assert.deepEqual(tb.rows[1].cells[1].fill, { t: 'solid', c: { t: 'rgb', v: 'FFD54A' } });
    assert.deepEqual(tb.rows[2].cells[2].fill, { t: 'solid', c: { t: 'rgb', v: 'FFD54A' } });
    assert.equal(tb.rows[1].cells[0].fill, undefined);
    assert.equal((await cellCss(1, 1)).bg, 'rgb(255, 213, 74)');
    assert.equal((await cellCss(2, 2)).bg, 'rgb(255, 213, 74)');
    assert.notEqual((await cellCss(1, 0)).bg, 'rgb(255, 213, 74)');
    // no borders at all on the whole table
    await key(page, 'Escape'); await select();
    await page.click('#panel [data-border="none"]'); await drawn(page);
    tb = await raw(page, t.id);
    assert.equal(tb.rows.every((r) => r.cells.every((c) => ['t', 'b', 'l', 'r'].every((s) => c.borders[s].fill.t === 'none'))), true);
    await key(page, 'Mod+z');
    assert.equal((await raw(page, t.id)).rows[0].cells[0].borders, undefined, 'one undo takes the borders of the whole table back');
    // the file: valid, read by another reader, and the same again when opened
    const file = await download(page, () => key(page, 'Mod+s'));
    const saved = save(tmpDir(), 'table.pptx', file.data);
    assert.deepEqual(validate(saved), []);
    const py = pyRead(saved);
    const pt = py.slides[1].shapes.find((x) => x.type === 'TABLE');
    assert.ok(pt, 'the other reader finds the table');
    await openFiles(page, [{ name: 'table again.pptx', data: file.data }]);
    await page.locator('#thumbs .thumb').nth(1).click(); await drawn(page);
    const again = (await slide(page)).shapes.find((x) => x.kind === 'tbl');
    const back = await raw(page, again.id);
    tb = await page.evaluate((id) => { const d = window.insys.app.docs[0]; return d.deck.slides[d.deck.order[1]].shapes.find((x) => x.id === id); }, t.id);
    assert.deepEqual(back.look, tb.look);
    assert.deepEqual(back.rows.map((r) => r.cells.map((c) => [c.fill || null, c.borders || null])), tb.rows.map((r) => r.cells.map((c) => [c.fill || null, c.borders || null])));
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('while a shape is dragged, lines show where it lines up with another shape, and it lands exactly there', async () => {
  const { page, errors, close } = await launch();
  try {
    await blank(page);
    const a = await drawShape(page, 'rect', [0.1, 0.15], [0.3, 0.35]);
    const b = await drawShape(page, 'ellipse', [0.55, 0.6], [0.7, 0.8]);
    const A = await raw(page, a);
    const ba = await boxOf(page, a), bb = await boxOf(page, b);
    // drag the second so that its middle comes within a few points of the first one's middle line
    const to = { x: bb.cx, y: ba.cy + 4 };
    await page.mouse.move(bb.cx, bb.cy); await page.mouse.down();
    await page.mouse.move(bb.cx, (bb.cy + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await drawn(page);
    const lines = await page.evaluate(() => [...document.querySelectorAll('#overlay line.snap, #stage line.snap')].map((l) => ({ x1: +l.getAttribute('x1'), y1: +l.getAttribute('y1'), x2: +l.getAttribute('x2'), y2: +l.getAttribute('y2') })));
    assert.equal(lines.length >= 1, true, 'a line is shown while dragging');
    assert.ok(lines.some((l) => l.y1 === l.y2 && Math.abs(l.x2 - l.x1) > 50), 'it runs across, from one shape to the other');
    await page.mouse.up(); await drawn(page);
    const B = await raw(page, b);
    assert.equal(B.y + B.h / 2, A.y + A.h / 2, 'the middles are on one line exactly');
    assert.equal(await page.locator('line.snap').count(), 0, 'the line goes when the drag ends');
    // an edge to an edge
    const b2 = await boxOf(page, b);
    await drag(page, { x: b2.cx, y: b2.cy }, { x: b2.cx + (ba.x + ba.w - b2.x) + 3, y: b2.cy + 150 });
    const B2 = await raw(page, b);
    assert.equal(B2.x, A.x + A.w, 'its left edge lands on the right edge of the other');
    // a move of a few points snaps back onto the edge; with Alt held it is taken as it is
    const count = (await slide(page)).shapes.length;
    let b3 = await boxOf(page, b);
    await drag(page, { x: b3.cx, y: b3.cy }, { x: b3.cx + 4, y: b3.cy });
    assert.equal((await raw(page, b)).x, B2.x, 'without Alt the shape stays on the edge');
    b3 = await boxOf(page, b);
    await page.keyboard.down('Alt');
    await drag(page, { x: b3.cx, y: b3.cy }, { x: b3.cx + 4, y: b3.cy });
    await page.keyboard.up('Alt');
    const B3 = await raw(page, b);
    assert.ok(B3.x > B2.x && B3.x - B2.x < 100000, `with Alt it moved by the few points asked for (${B3.x - B2.x})`);
    assert.equal((await slide(page)).shapes.length, count, 'and Alt made no copy');
    // Ctrl leaves the original and moves a copy
    b3 = await boxOf(page, b);
    await page.keyboard.down('Control');
    await drag(page, { x: b3.cx, y: b3.cy }, { x: b3.cx + 120, y: b3.cy + 60 });
    await page.keyboard.up('Control');
    const after = await slide(page);
    assert.equal(after.shapes.length, count + 1, 'dragging with Ctrl made a copy');
    assert.deepEqual([(await raw(page, b)).x, (await raw(page, b)).y], [B3.x, B3.y], 'the original stayed');
    const copy = after.shapes.at(-1);
    assert.deepEqual(after.sel, [copy.id], 'the copy is the one selected');
    assert.notEqual((await raw(page, copy.id)).x, B3.x);
    await key(page, 'Mod+z');
    assert.equal((await slide(page)).shapes.length, count, 'one undo takes the copy away');
    // a click with Ctrl on a selected shape takes it out of the selection, on another one adds it
    await page.evaluate((ids) => window.insys.stage.select(ids), [a, b]); await drawn(page);
    const pa = await boxOf(page, a);
    await page.keyboard.down('Control'); await page.mouse.click(pa.cx, pa.cy); await page.keyboard.up('Control'); await drawn(page);
    assert.deepEqual((await slide(page)).sel, [b]);
    await page.keyboard.down('Control'); await page.mouse.click(pa.cx, pa.cy); await page.keyboard.up('Control'); await drawn(page);
    assert.deepEqual((await slide(page)).sel.sort(), [a, b].sort());
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('slides copied in one presentation are pasted into another, in the look of that one', async () => {
  const { page, errors, close } = await launch();
  try {
    await typeTitle(page, 'From the first');
    await key(page, 'Mod+m'); await typeTitle(page, 'Second of the first');
    const star = await drawShape(page, 'star5', [0.6, 0.5], [0.8, 0.85]);
    await key(page, 'Escape');
    // a second presentation in another theme
    await key(page, 'Mod+n');
    await page.waitForFunction(() => window.insys.app.docs.length === 2); await drawn(page);
    await typeTitle(page, 'The other one');
    await page.click('#btnTheme'); await drawn(page);
    await page.click('#menus [data-theme="harbour"]'); await drawn(page);
    const otherFont = await page.evaluate(() => Object.values(window.insys.app.doc.deck.themes)[0].fonts.major.latin);
    // copy both slides of the first
    await page.locator('#doctabList .ix-doctab').first().click(); await drawn(page);
    await page.locator('#thumbs .thumb').first().click(); await drawn(page);
    await page.locator('#thumbs .thumb').nth(1).click({ modifiers: ['Shift'] }); await drawn(page);
    assert.equal(await page.locator('#thumbs .thumb[aria-selected="true"]').count(), 2);
    await key(page, 'Mod+c');
    // paste into the second
    await page.locator('#doctabList .ix-doctab').nth(1).click(); await drawn(page);
    await page.locator('#thumbs .thumb').first().click(); await drawn(page);
    await key(page, 'Mod+v');
    await page.waitForFunction(() => window.insys.app.doc.deck.order.length === 3); await drawn(page);
    assert.deepEqual(await titles(page), ['The other one', 'From the first', 'Second of the first']);
    const info = await page.evaluate(() => { const d = window.insys.app.doc.deck; return { masters: Object.keys(d.masters).length, layouts: Object.keys(d.layouts).length, names: d.order.map((id) => d.layouts[d.slides[id].layoutId].name), theme: Object.values(d.themes)[0].name }; });
    assert.deepEqual(info, { masters: 1, layouts: 11, names: ['Title Slide', 'Title Slide', 'Title and Content'], theme: 'Harbour' }, 'the pasted slides use the layouts of this presentation');
    await page.locator('#thumbs .thumb').nth(2).click(); await drawn(page);
    const s = await slide(page);
    assert.equal(s.shapes.some((x) => x.prst === 'star5' || (x.geom && x.geom.prst === 'star5')), true, 'the star came along');
    const font = await page.evaluate(() => { const p = document.querySelector('#slide g.sl-sh p span, #slide g.sl-sh p'); return getComputedStyle(p).fontFamily; });
    assert.match(font, new RegExp(otherFont), 'the title is in the font of this presentation');
    // the first presentation is untouched, and one undo takes the pasted slides away
    await key(page, 'Mod+z');
    assert.deepEqual(await titles(page), ['The other one']);
    await page.locator('#doctabList .ix-doctab').first().click(); await drawn(page);
    assert.deepEqual(await titles(page), ['From the first', 'Second of the first']);
    assert.equal((await deckInfo(page)).name, 'Presentation 1.pptx');
    assert.ok(star);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
