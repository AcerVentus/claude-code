// The window, driven as a person drives it: typing, drawing, moving, formatting, undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, key, act, slide, deckInfo, boxOf, at, drag, pick, raw, handles, drawShape, typeTitle, choose, bigPng, toastText, px } from './helpers-ui.mjs';

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what || 'value'}: ${a} is not within ${tol} of ${b}`);

test('typing a title: click, type, and the text is in the placeholder; while typing it sits where it is drawn afterwards', async () => {
  const { page, errors, close } = await launch();
  try {
    let s = await slide(page);
    assert.deepEqual(s.shapes.map((x) => x.ph), ['ctrTitle', 'subTitle']);
    const b = await boxOf(page, 2);
    await page.mouse.click(b.cx, b.cy);
    await drawn(page);
    assert.equal(await page.evaluate(() => !!window.insys.editing()), true, 'one click on an empty placeholder starts typing');
    await page.keyboard.type('Quarterly review');
    await drawn(page);
    const typing = await page.evaluate(() => { const p = document.querySelector('#textlayer p'); const r = document.createRange(); r.selectNodeContents(p); const b = r.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
    await key(page, 'Escape');
    s = await slide(page);
    assert.equal(s.shapes[0].text, 'Quarterly review');
    assert.deepEqual(s.sel, [2], 'Escape leaves the text and keeps the shape selected');
    const drawnAt = await page.evaluate(() => { const p = document.querySelector('#slide g.sl-sh[data-id="2"] p'); const r = document.createRange(); r.selectNodeContents(p); const b = r.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
    near(typing.x, drawnAt.x, 1.5, 'left edge of the text while typing');
    near(typing.y, drawnAt.y, 1.5, 'top edge of the text while typing');
    near(typing.w, drawnAt.w, 1.5, 'width of the text while typing');
    await key(page, 'Escape');
    assert.deepEqual((await slide(page)).sel, []);
    // the subtitle, two lines
    const sb = await boxOf(page, 3);
    await page.mouse.click(sb.cx, sb.cy); await drawn(page);
    await page.keyboard.type('Finance team'); await page.keyboard.press('Enter'); await page.keyboard.type('March 2027');
    await key(page, 'Escape'); await key(page, 'Escape');
    s = await slide(page);
    assert.equal(s.shapes[1].text, 'Finance team\nMarch 2027');
    const d = await deckInfo(page);
    assert.equal(d.undo, 3, 'typing is one step to undo for each paragraph');
    assert.equal(d.dirty, true);
    await key(page, 'Mod+z');
    assert.equal((await slide(page)).shapes[1].text, 'Finance team', 'undo takes the last paragraph away first');
    await key(page, 'Mod+z'); await key(page, 'Mod+z');
    s = await slide(page);
    assert.deepEqual(s.shapes.map((x) => x.text || ''), ['', '']);
    assert.equal((await deckInfo(page)).dirty, false);
    await key(page, 'Mod+y');
    assert.equal((await slide(page)).shapes[0].text, 'Quarterly review');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a shape: draw it, type into it, move, resize, rotate, nudge with the arrows, duplicate, delete, and undo it all', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    assert.equal((await deckInfo(page)).order.length, 2);
    await page.click('#toolShape');
    assert.equal(await page.locator('#menus [data-prst]').count() >= 170, true, 'the picker offers the preset shapes');
    await page.keyboard.press('Escape');
    const id = await drawShape(page, 'ellipse', [0.5, 0.45], [0.7, 0.75]);
    let sh = await raw(page, id);
    assert.equal(sh.geom.prst, 'ellipse');
    const size = (await deckInfo(page)).size;
    near(sh.x / size.w, 0.5, 0.01, 'left'); near(sh.y / size.h, 0.45, 0.01, 'top'); near(sh.w / size.w, 0.2, 0.01, 'width'); near(sh.h / size.h, 0.3, 0.01, 'height');
    assert.equal(await page.evaluate(() => window.insys.app.tool), 'select', 'after drawing, the arrow tool is back');
    await page.keyboard.type('Hello'); await drawn(page);
    await key(page, 'Escape');
    assert.equal((await raw(page, id)).text.paras[0].runs[0].text, 'Hello');
    // move by dragging its edge
    let b = await boxOf(page, id);
    await drag(page, { x: b.cx, y: b.y + 6 }, { x: b.cx - 150, y: b.y + 6 - 40 });
    const moved = await raw(page, id);
    const scale = sh.w / b.w;       // EMU for one pixel on screen
    near(moved.x, sh.x - 150 * scale, 6 * scale, 'moved left');
    near(moved.y, sh.y - 40 * scale, 6 * scale, 'moved up');
    assert.deepEqual([moved.w, moved.h], [sh.w, sh.h]);
    // resize by the corner
    let hs = await handles(page);
    assert.deepEqual(Object.keys(hs).sort(), ['e', 'n', 'ne', 'nw', 'rot', 's', 'se', 'sw', 'w'].sort());
    await drag(page, hs.se, { x: hs.se.x + 60, y: hs.se.y + 30 });
    const sized = await raw(page, id);
    near(sized.w, moved.w + 60 * scale, 6 * scale, 'wider'); near(sized.h, moved.h + 30 * scale, 6 * scale, 'taller');
    assert.deepEqual([sized.x, sized.y], [moved.x, moved.y], 'the opposite corner stays put');
    // rotate a quarter turn: drag the round handle to the right of the middle
    hs = await handles(page);
    b = await boxOf(page, id);
    await drag(page, hs.rot, { x: b.cx + 200, y: b.cy });
    assert.equal((await raw(page, id)).rot, 90);
    // arrows
    const before = await raw(page, id);
    await key(page, 'ArrowRight'); await key(page, 'ArrowRight'); await key(page, 'ArrowDown');
    const nudged = await raw(page, id);
    assert.ok(nudged.x > before.x && nudged.y > before.y);
    assert.equal(nudged.x - before.x, 2 * (nudged.y - before.y), 'two steps right, one down');
    // duplicate, delete
    await key(page, 'Mod+d');
    let s = await slide(page);
    assert.equal(s.shapes.filter((x) => x.prst === 'ellipse').length, 2);
    assert.notEqual(s.sel[0], id, 'the copy is selected');
    await key(page, 'Delete');
    s = await slide(page);
    assert.equal(s.shapes.filter((x) => x.prst === 'ellipse').length, 1);
    // undo everything, redo everything
    const n = (await deckInfo(page)).undo;
    for (let i = 0; i < n; i++) await key(page, 'Mod+z');
    let d = await deckInfo(page);
    assert.deepEqual([d.order.length, d.undo, d.redo, d.dirty], [1, 0, n, false]);
    for (let i = 0; i < n; i++) await key(page, 'Mod+y');
    d = await deckInfo(page);
    assert.equal(d.order.length, 2);
    s = await slide(page);
    assert.equal(s.shapes.filter((x) => x.prst === 'ellipse').length, 1);
    assert.equal((await raw(page, id)).rot, 90);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a text box, an arrow, and a connector that stays on its shapes when one moves', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    await page.click('#toolbar [data-tool="text"]'); await drawn(page);
    await drag(page, await at(page, 0.1, 0.6), await at(page, 0.4, 0.7));
    assert.equal(await page.evaluate(() => !!window.insys.editing()), true, 'a new text box is ready for typing');
    await page.keyboard.type('A text box'); await key(page, 'Escape');
    let s = await slide(page);
    const box = s.shapes.at(-1);
    assert.equal(box.text, 'A text box');
    assert.equal((await raw(page, box.id)).txBox, true);
    await page.click('#toolLine'); await pick(page, 'Arrow');
    await drag(page, await at(page, 0.5, 0.5), await at(page, 0.7, 0.6));
    s = await slide(page);
    const arrow = await raw(page, s.shapes.at(-1).id);
    assert.equal(arrow.line.tail.type, 'triangle');
    assert.ok(arrow.w > 0 && arrow.h > 0);
    const r1 = await drawShape(page, 'rect', [0.5, 0.7], [0.6, 0.85]);
    const r2 = await drawShape(page, 'ellipse', [0.8, 0.7], [0.9, 0.85]);
    await page.click('#toolConnector'); await drawn(page);
    await page.locator('#menus .menu button').first().click(); await drawn(page);
    const b1 = await boxOf(page, r1), b2 = await boxOf(page, r2);
    await drag(page, { x: b1.x + b1.w - 8, y: b1.cy }, { x: b2.x + 8, y: b2.cy });
    s = await slide(page);
    const cid = s.shapes.at(-1).id;
    let c = await raw(page, cid);
    assert.equal(c.kind, 'cxn');
    assert.deepEqual([c.st.id, c.end.id], [r1, r2], 'both ends took hold of a shape');
    const sh1 = await raw(page, r1), sh2 = await raw(page, r2);
    assert.equal(c.x, sh1.x + sh1.w, 'it starts on the right edge of the first shape');
    assert.equal(c.x + c.w, sh2.x, 'and ends on the left edge of the second');
    // move the second shape up: the connector's end goes with it
    await page.mouse.click(b2.cx, b2.cy); await drawn(page);
    await drag(page, { x: b2.cx, y: b2.cy }, { x: b2.cx, y: b2.cy - 150 });
    const up = await raw(page, r2);
    assert.ok(up.y < sh2.y);
    c = await raw(page, cid);
    assert.ok(c.h > 0, 'the connector now climbs');
    const endY = c.flipV ? c.y : c.y + c.h;
    near(endY, up.y + up.h / 2, 2, 'its far end is at the middle of the moved shape');
    // deleting the shape leaves the connector, loose
    await key(page, 'Delete');
    c = await raw(page, cid);
    assert.equal(c.end, undefined);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a table: put in, typed into with Tab between cells, cells joined, rows and columns added', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    await page.click('#toolTable'); await drawn(page);
    await page.click('#menus .tgrid button[data-r="3"][data-c="4"]'); await drawn(page);
    let s = await slide(page);
    const t = s.shapes.find((x) => x.kind === 'tbl');
    assert.deepEqual([t.rows.length, t.rows[0].length], [3, 4]);
    const cellAt = (r, c) => page.evaluate(([id, r, c]) => { const td = document.querySelector(`#slide g[data-id="${id}"] td[data-cell="${r},${c}"]`); const b = td.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }, [t.id, r, c]);
    const p = await cellAt(0, 0);
    await page.mouse.click(p.x, p.y); await drawn(page);
    await page.keyboard.type('Region'); await page.keyboard.press('Tab'); await page.keyboard.type('Q1'); await page.keyboard.press('Tab'); await page.keyboard.type('Q2'); await drawn(page);
    await key(page, 'Escape');
    s = await slide(page);
    assert.deepEqual(s.shapes.find((x) => x.kind === 'tbl').rows[0], ['Region', 'Q1', 'Q2', '']);
    await drag(page, await cellAt(1, 0), await cellAt(1, 1));
    await act(page, 'merge-cells');
    let tb = await raw(page, t.id);
    assert.equal(tb.rows[1].cells[0].gridSpan, 2);
    assert.equal(tb.rows[1].cells[1].hMerge, true);
    await act(page, 'row-below');
    await act(page, 'col-right');
    tb = await raw(page, t.id);
    assert.deepEqual([tb.rows.length, tb.cols.length], [4, 5]);
    assert.equal(tb.w, tb.cols.reduce((a, b) => a + b, 0));
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a picture: put in from a file, cropped from one side, and brought back by undo', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    const png = await bigPng(page);
    await choose(page, () => page.click('#toolbar [data-action="add-picture"]'), [{ name: 'blue.png', type: 'image/png', data: png }]);
    await page.waitForFunction(() => { const { app } = window.insys; return app.doc.deck.slides[app.doc.view.slideId].shapes.some((x) => x.kind === 'pic'); });
    await drawn(page);
    let s = await slide(page);
    const pic = s.shapes.find((x) => x.kind === 'pic');
    assert.deepEqual([px(pic.w), px(pic.h)], [240, 120], 'a picture comes in at its own size');
    assert.deepEqual(s.sel, [pic.id]);
    assert.equal((await raw(page, pic.id)).descr, undefined);
    await act(page, 'crop');
    const hs = await handles(page);
    assert.ok(hs['crop-e'], 'crop handles are shown');
    const b = await boxOf(page, pic.id);
    await drag(page, hs['crop-e'], { x: hs['crop-e'].x - b.w / 4, y: hs['crop-e'].y });
    await key(page, 'Escape');
    const cut = await raw(page, pic.id);
    near(cut.crop.r, 25000, 1500, 'a quarter cut from the right');
    near(px(cut.w), 180, 4, 'the picture is narrower by what was cut');
    assert.equal(px(cut.h), 120);
    await key(page, 'Mod+z');
    assert.equal((await raw(page, pic.id)).crop, undefined);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('text: list levels with Tab, bold and italic on a selection, colour, size, numbers, find and replace', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    let s = await slide(page);
    const obj = s.shapes.find((x) => x.ph !== 'title');
    const b = await boxOf(page, obj.id);
    await page.mouse.click(b.x + 40, b.y + 30); await drawn(page);
    await page.keyboard.type('First point'); await page.keyboard.press('Enter');
    await page.keyboard.press('Tab'); await page.keyboard.type('Detail under it'); await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Tab'); await page.keyboard.type('Second point');
    await drawn(page);
    let body = (await raw(page, obj.id)).text;
    assert.deepEqual(body.paras.map((p) => [p.pr.lvl || 0, p.runs.map((r) => r.text).join('')]), [[0, 'First point'], [1, 'Detail under it'], [0, 'Second point']]);
    await page.keyboard.press('Home'); await page.keyboard.press('Shift+Control+ArrowRight'); await drawn(page);
    await key(page, 'Mod+b'); await key(page, 'Mod+i');
    body = (await raw(page, obj.id)).text;
    const first = body.paras[2].runs[0];
    assert.match(first.text, /^Second ?$/);
    assert.deepEqual([first.rp.b, first.rp.i], [true, true]);
    assert.equal(body.paras[2].runs.at(-1).rp.b, undefined, 'the rest of the line is as it was');
    await page.click('#props [data-id="text-color"]'); await drawn(page);
    await page.locator('#menus button[data-color]').nth(8).click(); await drawn(page);
    body = (await raw(page, obj.id)).text;
    assert.equal(body.paras[2].runs[0].rp.fill.t, 'solid');
    await page.fill('#props [data-id="font-size"]', '28'); await page.keyboard.press('Enter'); await drawn(page);
    body = (await raw(page, obj.id)).text;
    assert.equal(body.paras[2].runs[0].rp.sz, 28);
    assert.equal(await page.evaluate(() => !!window.insys.editing()), true, 'the text is still being edited after the size box');
    await key(page, 'Mod+a'); await act(page, 'numbers');
    body = (await raw(page, obj.id)).text;
    assert.deepEqual(body.paras.map((p) => p.pr.bu && p.pr.bu.t), ['auto', 'auto', 'auto']);
    await key(page, 'Escape'); await key(page, 'Escape');
    await typeTitle(page, 'Point of order');
    // find and replace
    await key(page, 'Mod+f');
    await page.fill('#findInput', 'point'); await drawn(page);
    await page.waitForFunction(() => /3/.test(document.getElementById('findCount').textContent));
    await page.fill('#replaceInput', 'idea');
    await page.click('#findbar [data-action="replace-all"]'); await drawn(page);
    s = await slide(page);
    assert.deepEqual(s.shapes.map((x) => x.text), ['idea of order', 'First idea\nDetail under it\nSecond idea']);
    assert.match(await toastText(page), /3 places replaced/);
    await key(page, 'Escape');
    await key(page, 'Mod+z');
    assert.deepEqual((await slide(page)).shapes.map((x) => x.text), ['Point of order', 'First point\nDetail under it\nSecond point'], 'replacing everywhere is one step to undo');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('copy and paste: a shape to another slide, and text from outside as plain text', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    const id = await drawShape(page, 'star5', [0.3, 0.5], [0.45, 0.8]);
    const sh = await raw(page, id);
    await key(page, 'Mod+c');
    await page.locator('#thumbs .thumb').first().click(); await drawn(page);
    await page.click('#viewport', { position: { x: 5, y: 5 } }); await drawn(page);
    await key(page, 'Mod+v');
    let s = await slide(page);
    const pasted = s.shapes.find((x) => x.prst === 'star5');
    assert.ok(pasted, 'the star is on the first slide');
    assert.deepEqual([pasted.x, pasted.y, pasted.w, pasted.h], [sh.x, sh.y, sh.w, sh.h], 'on another slide it lands in the same place');
    assert.deepEqual(s.sel, [pasted.id]);
    await key(page, 'Mod+v');
    s = await slide(page);
    const stars = s.shapes.filter((x) => x.prst === 'star5');
    assert.equal(stars.length, 2);
    assert.ok(stars[1].x > stars[0].x, 'a second paste on the same slide is set off a little');
    // cut takes it away and paste brings it back
    await key(page, 'Mod+x');
    assert.equal((await slide(page)).shapes.filter((x) => x.prst === 'star5').length, 1);
    // text from another program becomes a text box
    await key(page, 'Escape');
    await page.evaluate(() => navigator.clipboard.writeText('From somewhere else'));
    await key(page, 'Mod+v');
    await page.waitForFunction(() => { const { app } = window.insys; return app.doc.deck.slides[app.doc.view.slideId].shapes.some((x) => x.txBox); });
    s = await slide(page);
    assert.equal(s.shapes.at(-1).text, 'From somewhere else');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
