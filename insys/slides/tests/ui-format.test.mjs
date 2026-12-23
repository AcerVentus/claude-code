// The look of things, set in the Format panel and the options bar, and that every setting
// arrives in the saved file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from '../app/vendor/fflate.js';
import { launch, drawn, key, act, slide, deckInfo, boxOf, at, drag, pick, raw, drawShape, typeTitle, download, choose, bigPng, openFiles, px } from './helpers-ui.mjs';
import { needsPython, tmpDir, validate, pyRead, save } from './helpers-core.mjs';

const P = (id) => `#panel [data-id="${id}"]`;
const slider = async (page, sel, value) => { await page.locator(sel).evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, value); await drawn(page); };

test('fills, outlines and effects from the Format panel are drawn on the slide and saved in the file', { skip: needsPython }, async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    await page.click('#btnLayout'); await page.click('#menus [data-layout][data-name="Blank"]'); await drawn(page);
    await page.click('#btnPanel'); await drawn(page);
    assert.equal(await page.evaluate(() => document.getElementById('panel').hidden), false);
    // a gradient
    const a = await drawShape(page, 'roundRect', [0.05, 0.1], [0.25, 0.4]);
    await page.selectOption(P('fill-type'), 'grad'); await drawn(page);
    await slider(page, P('grad-angle'), 45);
    let sh = await raw(page, a);
    assert.equal(sh.fill.t, 'grad');
    assert.equal(sh.fill.stops.length, 2);
    assert.equal(sh.fill.lin.ang, 45);
    assert.equal(await page.locator(`#slide g.sl-sh[data-id="${a}"] [fill^="url(#"]`).count() >= 1, true, 'the shape is drawn with a gradient');
    assert.deepEqual((await slide(page)).sel, [a], 'the shape stays selected while the panel is used');
    // a pattern
    const b = await drawShape(page, 'ellipse', [0.3, 0.1], [0.5, 0.4]);
    await page.selectOption(P('fill-type'), 'patt'); await drawn(page);
    assert.equal(await page.locator('#panel .patgrid button').first().getAttribute('title'), '5% dots', 'patterns have plain names');
    await page.click('#panel .patgrid button[data-pattern="horzBrick"]'); await drawn(page);
    assert.equal((await raw(page, b)).fill.prst, 'horzBrick');
    // a picture as the fill
    const c = await drawShape(page, 'hexagon', [0.55, 0.1], [0.75, 0.4]);
    const png = await bigPng(page);
    await choose(page, () => page.selectOption(P('fill-type'), 'pic'), [{ name: 'blue.png', type: 'image/png', data: png }]);
    await page.waitForFunction((id) => { const d = window.insys.app.doc; const s = d.deck.slides[d.view.slideId].shapes.find((x) => x.id === id); return s.fill && s.fill.t === 'pic' && s.fill.media; }, c);
    await drawn(page);
    assert.equal((await raw(page, c)).fill.t, 'pic');
    // see-through colour, outline with dashes
    const d = await drawShape(page, 'rect', [0.05, 0.5], [0.25, 0.8]);
    await slider(page, P('fill-alpha'), 40);
    await page.selectOption(P('line-width'), '3'); await drawn(page);
    await page.selectOption(P('line-dash'), 'dash'); await drawn(page);
    sh = await raw(page, d);
    assert.deepEqual(sh.fill.c.m, [['alpha', 60000]], '40% see-through is 60% solid');
    assert.equal(sh.line.w, 38100);
    assert.equal(sh.line.dash, 'dash');
    // effects
    const e = await drawShape(page, 'star5', [0.3, 0.5], [0.5, 0.8]);
    for (const fx of ['fx-shadow', 'fx-glow', 'fx-soft', 'fx-refl']) { await page.check(P(fx)); await drawn(page); }
    sh = await raw(page, e);
    assert.deepEqual(Object.keys(sh.fx).sort(), ['glow', 'refl', 'shadow', 'soft']);
    assert.ok(await page.locator(`#slide g.sl-sh[data-id="${e}"] [filter], #slide g.sl-sh[data-id="${e}"][filter]`).count() >= 1, 'effects are drawn');
    await page.uncheck(P('fx-glow')); await drawn(page);
    assert.equal((await raw(page, e)).fx.glow, undefined);
    // a line with arrowheads at both ends
    await page.click('#toolLine'); await pick(page, 'Line');
    await drag(page, await at(page, 0.6, 0.55), await at(page, 0.85, 0.75));
    const f = (await slide(page)).sel[0];
    await page.selectOption(P('line-head'), 'oval'); await drawn(page);
    await page.selectOption(P('line-tail'), 'stealth'); await drawn(page);
    sh = await raw(page, f);
    assert.deepEqual([sh.line.head.type, sh.line.tail.type], ['oval', 'stealth']);
    assert.ok(await page.locator(`#slide g.sl-sh[data-id="${f}"] path`).count() >= 2, 'the ends are drawn');
    // exact place and size, in the units of the window
    await page.mouse.click((await boxOf(page, d)).cx, (await boxOf(page, d)).cy); await drawn(page);
    for (const [id, v] of [['place-x', '2 cm'], ['place-y', '10 cm'], ['place-w', '5 cm'], ['place-h', '3 cm'], ['place-rot', '30']]) { await page.fill(P(id), v); await page.keyboard.press('Enter'); await drawn(page); }
    sh = await raw(page, d);
    assert.deepEqual([sh.x, sh.y, sh.w, sh.h, sh.rot], [720000, 3600000, 1800000, 1080000, 30]);
    assert.deepEqual(errors, []);
    // all of it in the file
    const file = await download(page, () => key(page, 'Mod+s'));
    const xml = strFromU8(unzipSync(new Uint8Array(file.data))['ppt/slides/slide2.xml']);
    for (const piece of ['<a:gradFill', '<a:pattFill prst="horzBrick"', '<a:blipFill', '<a:alpha val="60000"', '<a:prstDash val="dash"', '<a:outerShdw', '<a:softEdge', '<a:reflection', '<a:headEnd type="oval"', '<a:tailEnd type="stealth"', 'rot="1800000"']) assert.ok(xml.includes(piece), `the file has ${piece}`);
    const saved = save(tmpDir(), 'looks.pptx', file.data);
    assert.deepEqual(validate(saved), []);
    assert.equal(pyRead(saved).slides[1].shapes.length, 6);
    // and it comes back the same
    await openFiles(page, [{ name: 'looks-again.pptx', data: file.data }]);
    await page.locator('#thumbs .thumb').nth(1).click(); await drawn(page);
    const again = await raw(page, e);
    assert.deepEqual(Object.keys(again.fx).sort(), ['refl', 'shadow', 'soft']);
    assert.equal((await raw(page, b)).fill.prst, 'horzBrick');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('text settings: alignment, spacing, columns, where the text sits, and what happens when it does not fit', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    await page.click('#btnPanel'); await drawn(page);
    const s0 = await slide(page);
    const body = s0.shapes.find((x) => x.ph !== 'title');
    const b = await boxOf(page, body.id);
    await page.mouse.click(b.x + 40, b.y + 30); await drawn(page);
    for (let i = 1; i <= 3; i++) { await page.keyboard.type(`Point number ${i} of the list`); if (i < 3) await page.keyboard.press('Enter'); }
    await key(page, 'Escape');
    assert.deepEqual((await slide(page)).sel, [body.id]);
    await page.click('#panel section[data-sec="text"] button[title="Centre"]'); await drawn(page);
    await page.selectOption(P('line-spacing'), '1.5'); await drawn(page);
    await page.selectOption(P('letter-spacing'), '1.5'); await drawn(page);
    await page.click('#panel section[data-sec="text box"] button[title="In the middle"]'); await drawn(page);
    await page.selectOption(P('cols'), '2'); await drawn(page);
    let sh = await raw(page, body.id);
    assert.deepEqual(sh.text.paras.map((p) => p.pr.algn), ['ctr', 'ctr', 'ctr']);
    assert.deepEqual(sh.text.paras.map((p) => p.pr.lnSpc), [{ pct: 150000 }, { pct: 150000 }, { pct: 150000 }]);
    assert.equal(sh.text.paras[0].runs[0].rp.spc, 1.5);
    assert.equal(sh.text.props.anchor, 'ctr');
    assert.equal(sh.text.props.cols, 2);
    // shrink to fit, as PowerPoint does: many lines in a placeholder make the text smaller, not the box taller
    await page.selectOption(P('cols'), '1'); await drawn(page);
    const tb = await boxOf(page, body.id);
    await page.mouse.dblclick(tb.cx, tb.cy, { delay: 60 }); await drawn(page);
    await page.keyboard.press('Control+End');
    for (let i = 4; i <= 16; i++) { await page.keyboard.press('Enter'); await page.keyboard.type(`Point number ${i}`); }
    await key(page, 'Escape');
    sh = await raw(page, body.id);
    assert.equal(sh.text.props.autofit, 'norm');
    assert.ok(sh.text.props.fontScale < 1, `the text was made smaller to fit (${sh.text.props.fontScale})`);
    const fits = await page.evaluate((id) => { const g = document.querySelector(`#slide g.sl-sh[data-id="${id}"]`); const hit = g.querySelector('.sl-hit').getBoundingClientRect(); const flow = g.querySelector('.sl-flow, .sl-body').getBoundingClientRect(); return flow.bottom <= hit.bottom + 2; }, body.id);
    assert.equal(fits, true, 'and now it is inside its box');
    // a text box grows with its text instead
    await page.click('#toolbar [data-tool="text"]'); await drawn(page);
    await drag(page, await at(page, 0.05, 0.02), await at(page, 0.3, 0.06));
    await page.keyboard.type('One line');
    const id = (await slide(page)).sel[0] ?? (await slide(page)).shapes.at(-1).id;
    const h1 = (await raw(page, id)).h;
    await page.keyboard.press('Enter'); await page.keyboard.type('Two lines'); await page.keyboard.press('Enter'); await page.keyboard.type('Three');
    await key(page, 'Escape');
    const grown = await raw(page, id);
    assert.equal(grown.text.props.autofit, 'shape');
    assert.ok(grown.h > h1 * 2, 'the box is taller with three lines');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('the options bar under the slide: font, size, bold, colour and highlight for a whole shape, and the fonts on offer', async () => {
  const { page, errors, close } = await launch();
  try {
    const id = await drawShape(page, 'rect', [0.2, 0.55], [0.6, 0.85]);
    await page.keyboard.type('Sample text'); await key(page, 'Escape');
    assert.deepEqual((await slide(page)).sel, [id]);
    const bar = await page.evaluate(() => { const p = document.getElementById('props'); const r = p.getBoundingClientRect(), st = document.getElementById('stage').getBoundingClientRect(); return { hidden: p.hidden, cls: p.className, inStage: r.left >= st.left && r.right <= st.right, nearFoot: st.bottom - r.bottom < 80, rows: new Set([...p.querySelectorAll('button, select, input')].filter((e) => e.offsetParent).map((e) => Math.round(e.getBoundingClientRect().top / 12))).size }; });
    assert.equal(bar.hidden, false);
    assert.match(bar.cls, /ix-float/);
    assert.ok(bar.inStage && bar.nearFoot, 'the options float at the foot of the stage');
    assert.ok(bar.rows <= 2, 'in one row');
    await page.click('#props [data-id="bold"]'); await drawn(page);
    await page.fill('#props [data-id="font-size"]', '32'); await page.keyboard.press('Enter'); await drawn(page);
    await page.click('#props [data-id="highlight"]'); await drawn(page);
    await page.locator('#menus button[data-color]').nth(3).click(); await drawn(page);
    await page.click('#props [data-id="font"]'); await drawn(page);
    const fonts = await page.evaluate(() => [...document.querySelectorAll('#menus .menu button, #menus .fontlist button, #menus [data-font]')].map((b) => b.dataset.font || b.textContent.trim()));
    for (const name of ['Inter', 'Lato', 'Montserrat', 'Carlito', 'Arimo', 'Roboto']) assert.ok(fonts.some((f) => f.includes(name)), `${name} is among the fonts`);
    await page.locator('#menus [data-font="Lato"], #menus button:has-text("Lato")').first().click(); await drawn(page);
    const sh = await raw(page, id);
    const rp = sh.text.paras[0].runs[0].rp;
    assert.equal(rp.b, true); assert.equal(rp.sz, 32); assert.equal(rp.font, 'Lato'); assert.ok(rp.hl);
    assert.deepEqual((await slide(page)).sel, [id]);
    const fam = await page.evaluate((id) => getComputedStyle(document.querySelector(`#slide g.sl-sh[data-id="${id}"] p span`)).fontFamily, id);
    assert.match(fam, /Lato/);
    assert.equal(await page.evaluate(() => document.fonts.check('32px "Lato"')), true, 'the font is one the app carries, so it looks the same on every computer');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
