// Slides and views: the slide list, the sorter, the outline, notes, layouts, themes, the master
// view, slide size, guides and grid, zoom, and arranging several shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, key, act, slide, deckInfo, boxOf, at, drag, pick, raw, drawShape, typeTitle, titles, dialogTitle, ok, field, dlg, px } from './helpers-ui.mjs';

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what || 'value'}: ${a} is not within ${tol} of ${b}`);
const thumb = (page, i) => page.locator('#thumbs .thumb').nth(i);
async function fourSlides(page) {
  await typeTitle(page, 'One');
  for (const t of ['Two', 'Three', 'Four']) { await key(page, 'Mod+m'); await typeTitle(page, t); }
}

test('the slide list: duplicate, hide, move, delete, drag to another place, and its right-click menu', async () => {
  const { page, errors, close } = await launch();
  try {
    await fourSlides(page);
    assert.deepEqual(await titles(page), ['One', 'Two', 'Three', 'Four']);
    await thumb(page, 1).click(); await drawn(page);
    assert.equal((await deckInfo(page)).order.indexOf((await deckInfo(page)).at), 1);
    await key(page, 'Mod+d');
    assert.deepEqual(await titles(page), ['One', 'Two', 'Two', 'Three', 'Four']);
    await act(page, 'hide-slide');
    assert.deepEqual(await titles(page), ['One', 'Two', 'Two (hidden)', 'Three', 'Four']);
    assert.equal(await thumb(page, 2).evaluate((el) => el.classList.contains('hiddenslide')), true, 'a hidden slide is marked in the list');
    await act(page, 'move-slide-up');
    assert.deepEqual(await titles(page), ['One', 'Two (hidden)', 'Two', 'Three', 'Four']);
    await key(page, 'Delete');
    assert.deepEqual(await titles(page), ['One', 'Two', 'Three', 'Four']);
    // drag the last slide to the top
    const from = await thumb(page, 3).boundingBox(), to = await thumb(page, 0).boundingBox();
    await drag(page, { x: from.x + from.width / 2, y: from.y + from.height / 2 }, { x: from.x + from.width / 2, y: to.y + 4 }, { steps: 10 });
    assert.deepEqual(await titles(page), ['Four', 'One', 'Two', 'Three']);
    assert.equal((await slide(page)).shapes[0].text, 'Four', 'the slide that was moved is the one on screen');
    await thumb(page, 1).click({ button: 'right' }); await drawn(page);
    const menu = await page.evaluate(() => document.getElementById('menus').innerText);
    for (const word of ['New slide', 'Duplicate', 'Delete', 'Hide']) assert.ok(menu.includes(word), `the menu offers ${word}`);
    await key(page, 'Escape');
    // several slides at once: Shift-click, then delete
    await thumb(page, 1).click(); await thumb(page, 2).click({ modifiers: ['Shift'] }); await drawn(page);
    assert.equal((await deckInfo(page)).picked.length, 2);
    await key(page, 'Delete');
    assert.deepEqual(await titles(page), ['Four', 'Three']);
    await key(page, 'Mod+z');
    assert.deepEqual(await titles(page), ['Four', 'One', 'Two', 'Three'], 'one undo brings both back');
    // moving with the keyboard
    await thumb(page, 0).click(); await drawn(page);
    await key(page, 'PageDown');
    assert.equal((await slide(page)).shapes[0].text, 'One');
    await key(page, 'End');
    assert.equal((await slide(page)).shapes[0].text, 'Three');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('all slides at once, the outline, and speaker notes', async () => {
  const { page, errors, close } = await launch();
  try {
    await fourSlides(page);
    assert.equal(await page.evaluate(() => document.getElementById('notesPane').hidden), true, 'notes stay closed until asked for');
    await page.click('#btnNotes'); await drawn(page);
    await page.click('#notesText'); await page.keyboard.type('Say hello first.'); await drawn(page);
    assert.equal((await slide(page)).notes, 'Say hello first.');
    await thumb(page, 0).click(); await drawn(page);
    assert.equal(await page.inputValue('#notesText').catch(() => page.evaluate(() => document.getElementById('notesText').innerText)), '', 'every slide has its own notes');
    await thumb(page, 3).click(); await drawn(page);
    assert.match(await page.evaluate(() => document.getElementById('notesText').value ?? document.getElementById('notesText').innerText), /Say hello first\./);
    await page.click('#btnNotes'); await drawn(page);
    // all slides
    await page.click('#btnSorter'); await drawn(page);
    assert.equal(await page.locator('#sorter .thumb').count(), 4);
    assert.equal(await page.evaluate(() => document.getElementById('sidebar').offsetWidth === 0 || document.getElementById('sidebar').hidden), true, 'the slide list makes way for the sorter');
    const a = await page.locator('#sorter .thumb').nth(0).boundingBox(), c = await page.locator('#sorter .thumb').nth(2).boundingBox();
    await drag(page, { x: a.x + a.width / 2, y: a.y + a.height / 2 }, { x: c.x + c.width - 4, y: c.y + c.height / 2 }, { steps: 10 });
    assert.deepEqual(await titles(page), ['Two', 'Three', 'One', 'Four']);
    await page.locator('#sorter .thumb').nth(3).dblclick({ delay: 60 }); await drawn(page);
    const d = await deckInfo(page);
    assert.equal(d.sorter, false, 'a double-click opens the slide');
    assert.equal((await slide(page)).shapes[0].text, 'Four');
    // the outline: retitle a slide there
    await page.click('#sidebar .tab[data-tab="outline"]'); await drawn(page);
    assert.equal(await page.locator('#outline .oitem').count(), 4);
    const t = page.locator('#outline .oitem b').nth(1);
    await t.click(); await drawn(page);
    await page.keyboard.press('End'); await page.keyboard.type(' again'); await page.keyboard.press('Enter'); await drawn(page);
    assert.deepEqual(await titles(page), ['Two', 'Three again', 'One', 'Four']);
    await page.click('#sidebar .tab[data-tab="slides"]'); await drawn(page);
    assert.equal(await page.locator('#thumbs .thumb').count(), 4);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('layouts and themes: another layout keeps the text, a theme changes every slide, undo takes it back', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m'); await typeTitle(page, 'Plan');
    await page.click('#btnLayout'); await drawn(page);
    assert.equal(await page.locator('#menus [data-layout]').count(), 11);
    await page.click('#menus [data-layout][data-name="Two Content"]'); await drawn(page);
    let s = await slide(page);
    assert.deepEqual(s.shapes.map((x) => x.ph), ['title', 'obj', 'obj']);
    assert.equal(s.shapes[0].text, 'Plan');
    await page.click('#btnTheme'); await drawn(page);
    assert.equal(await page.locator('#menus [data-theme]').count(), 12);
    await page.click('#menus [data-theme="harbour"]'); await drawn(page);
    let theme = await page.evaluate(() => { const d = window.insys.app.doc.deck; return { name: Object.values(d.themes)[0].name, layouts: Object.keys(d.layouts).length, masters: Object.keys(d.masters).length, fonts: Object.values(d.themes)[0].fonts.major.latin }; });
    assert.deepEqual(theme, { name: 'Harbour', layouts: 11, masters: 1, fonts: 'Montserrat' });
    s = await slide(page);
    assert.equal(s.shapes[0].text, 'Plan');
    assert.equal(await page.evaluate(() => { const d = window.insys.app.doc.deck; return d.layouts[d.slides[d.order[1]].layoutId].name; }), 'Two Content', 'each slide keeps its kind of layout');
    // a colour variant and other fonts, from the same picker
    const variants = page.locator('#menus [data-variant]');
    assert.ok(await variants.count() >= 3, 'the theme has colour variants');
    await variants.nth(1).click(); await drawn(page);
    theme = await page.evaluate(() => Object.values(window.insys.app.doc.deck.themes)[0].name);
    assert.equal(theme, 'Harbour Pine');
    await key(page, 'Escape');
    await key(page, 'Mod+z'); await key(page, 'Mod+z');
    assert.equal(await page.evaluate(() => Object.values(window.insys.app.doc.deck.themes)[0].name), 'Paper Ink');
    assert.equal((await slide(page)).shapes[0].text, 'Plan');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('the master view: a layout\'s placeholder moved moves it on its slides; a shape on the master shows on every slide; a new layout', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m'); await typeTitle(page, 'Follows the layout');
    const before = await boxOf(page, 2);
    await act(page, 'view-master');
    assert.equal((await deckInfo(page)).mode, 'master');
    assert.equal(await page.evaluate(() => window.insys.app.doc.view.masterRef.kind), 'layout', 'it opens on the layout of the slide that was on screen');
    assert.equal(await page.locator('#thumbs .thumb').count(), 12, 'the master and its eleven layouts');
    
    let s = await slide(page);
    const t = s.shapes.find((x) => x.ph === 'title');
    const b = await boxOf(page, t.id);
    await drag(page, { x: b.cx, y: b.y + 3 }, { x: b.cx, y: b.y + 63 });
    near((await boxOf(page, t.id)).y - b.y, 60, 4, 'the placeholder moved down');
    // the master itself: a small box in a corner
    await thumb(page, 0).click(); await drawn(page);
    assert.equal(await page.evaluate(() => window.insys.app.doc.view.masterRef.kind), 'master');
    await drawShape(page, 'rect', [0.9, 0.05], [0.97, 0.15]);
    await act(page, 'master-add-layout');
    assert.equal(await page.evaluate(() => { const v = window.insys.app.doc.view.masterRef; return v.kind === 'layout' && window.insys.app.doc.deck.layouts[v.id].name; }), 'Custom layout', 'the new layout is the one on screen');
    page.evaluate(() => { window.insys.run('master-rename'); });
    await page.waitForSelector('#dialogs .dlg');
    assert.equal(await dlg(page).locator('[name="name"]').inputValue(), 'Custom layout');
    await field(page, 'name', 'My layout');
    await ok(page);
    assert.ok((await page.evaluate(() => Object.values(window.insys.app.doc.deck.layouts).map((l) => l.name))).includes('My layout'));
    await page.click('#masterbar [data-action="view-normal"]'); await drawn(page);
    assert.equal((await deckInfo(page)).mode, 'slides');
    const after = await boxOf(page, 2);
    near(after.y - before.y, 60, 4, 'the title of the slide went down with its layout');
    assert.ok(await page.locator('#slide .sl-from-master g.sl-sh').count() >= 1, 'the box on the master is drawn on the slide');
    await page.click('#btnLayout'); await drawn(page);
    assert.equal(await page.locator('#menus [data-layout]').count(), 12, 'the new layout can be picked');
    await key(page, 'Escape');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('slide size, guides and grid, and zoom', async () => {
  const { page, errors, close } = await launch();
  try {
    const id = await drawShape(page, 'rect', [0.25, 0.25], [0.75, 0.75]);
    const wide = await raw(page, id);
    page.evaluate(() => { window.insys.run('slide-size'); });
    await page.waitForSelector('#dialogs .dlg');
    assert.equal(await dialogTitle(page), 'Slide size');
    await field(page, 'preset', '4:3');
    assert.equal(await dlg(page).locator('[name="w"]').inputValue(), '25.4 cm');
    await ok(page);
    let d = await deckInfo(page);
    assert.deepEqual([d.size.w, d.size.h], [9144000, 6858000]);
    const narrow = await raw(page, id);
    near(narrow.x + narrow.w / 2, 9144000 / 2, 2, 'what was in the middle is still in the middle');
    assert.equal(Math.round((narrow.w / narrow.h) * 100), Math.round((wide.w / wide.h) * 100), 'shapes keep their proportions');
    assert.equal(await page.textContent('#statusSize'), '25.4 cm × 19.05 cm');
    // a size of one's own
    page.evaluate(() => { window.insys.run('slide-size'); });
    await page.waitForSelector('#dialogs .dlg');
    await field(page, 'preset', 'custom'); await field(page, 'w', '20 cm'); await field(page, 'h', '20 cm');
    await ok(page);
    d = await deckInfo(page);
    assert.deepEqual([d.size.w, d.size.h], [7200000, 7200000]);
    await key(page, 'Mod+z');
    assert.deepEqual((await deckInfo(page)).size.w, 9144000, 'each change of size is a step of its own');
    await key(page, 'Mod+z');
    assert.deepEqual((await deckInfo(page)).size.w, 12192000);
    assert.deepEqual(await raw(page, id), wide, 'undo puts every shape back exactly');
    // guides: shown, one added, and a shape dragged near one snaps to it
    await act(page, 'toggle-guides');
    const n = await page.locator('#overlay line.guide').count();
    assert.ok(n >= 2, 'the middle guides are shown');
    await act(page, 'add-guide-v');
    assert.equal(await page.locator('#overlay line.guide').count(), n + 1);
    await act(page, 'toggle-grid');
    assert.equal(await page.locator('#overlay pattern#ovgrid').count(), 1);
    const small = await drawShape(page, 'ellipse', [0.05, 0.05], [0.15, 0.2]);
    const sb = await boxOf(page, small);
    const mid = await at(page, 0.5, 0.5);
    await drag(page, { x: sb.cx, y: sb.cy }, { x: mid.x + 5, y: mid.y - 4 }, { steps: 12 });
    const snapped = await raw(page, small);
    assert.equal(snapped.x + snapped.w / 2, 12192000 / 2, 'the middle of the shape is exactly on the middle guide');
    assert.equal(snapped.y + snapped.h / 2, 6858000 / 2);
    await act(page, 'toggle-guides'); await act(page, 'toggle-grid');
    assert.equal(await page.locator('#overlay line.guide').count(), 0);
    // zoom
    await page.selectOption('#zoomSelect', '2'); await drawn(page);
    assert.equal(await page.textContent('#statusZoom'), '200%');
    await act(page, 'zoom-out');
    assert.ok(parseInt(await page.textContent('#statusZoom'), 10) < 200);
    await act(page, 'zoom-fit');
    const fit = await page.evaluate(() => { const v = document.getElementById('viewport').getBoundingClientRect(), s = document.querySelector('#slide svg').getBoundingClientRect(); return s.left >= v.left && s.right <= v.right && s.top >= v.top && s.bottom <= v.bottom; });
    assert.equal(fit, true, 'the whole slide is in view');
    for (let i = 0; i < 12; i++) await act(page, 'zoom-out');
    assert.equal(await page.textContent('#statusZoom'), '10%', 'zoom stops at 10%');
    for (let i = 0; i < 24; i++) await act(page, 'zoom-in');
    assert.equal(await page.textContent('#statusZoom'), '400%', 'and at 400%');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('several shapes: select with a frame, align, space evenly, group and ungroup, order, flip, and the format painter', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+m');
    await page.click('#btnLayout'); await page.click('#menus [data-layout][data-name="Blank"]'); await drawn(page);
    const a = await drawShape(page, 'rect', [0.1, 0.2], [0.2, 0.4]);
    const b = await drawShape(page, 'ellipse', [0.3, 0.3], [0.45, 0.5]);
    const c = await drawShape(page, 'triangle', [0.7, 0.5], [0.8, 0.8]);
    // a frame dragged over the empty slide selects what it covers
    await key(page, 'Escape');
    await drag(page, await at(page, 0.02, 0.05), await at(page, 0.98, 0.95));
    assert.deepEqual((await slide(page)).sel.sort(), [a, b, c].sort());
    await act(page, 'align-top');
    let [ra, rb, rc] = [await raw(page, a), await raw(page, b), await raw(page, c)];
    assert.deepEqual([rb.y, rc.y], [ra.y, ra.y]);
    await act(page, 'dist-h');
    [ra, rb, rc] = [await raw(page, a), await raw(page, b), await raw(page, c)];
    near(rb.x - (ra.x + ra.w), rc.x - (rb.x + rb.w), 2, 'the gaps are equal');
    await act(page, 'group');
    let s = await slide(page);
    assert.deepEqual(s.shapes.map((x) => x.kind), ['grp']);
    assert.equal(s.shapes[0].children.length, 3);
    assert.deepEqual(s.sel, [s.shapes[0].id]);
    const gb = await boxOf(page, s.shapes[0].id);
    await drag(page, { x: gb.x + 20, y: gb.y + 20 }, { x: gb.x + 20, y: gb.y + 100 });
    const down = await raw(page, s.shapes[0].id);
    assert.ok(down.y > ra.y, 'the group moves as one');
    await act(page, 'ungroup');
    s = await slide(page);
    assert.deepEqual(s.shapes.map((x) => x.id).sort(), [a, b, c].sort());
    assert.deepEqual(s.sel.sort(), [a, b, c].sort());
    // order
    await key(page, 'Escape');
    const ba = await boxOf(page, a);
    await page.mouse.click(ba.cx, ba.cy); await drawn(page);
    await act(page, 'front');
    assert.equal((await slide(page)).shapes.at(-1).id, a);
    await act(page, 'back');
    assert.equal((await slide(page)).shapes[0].id, a);
    await act(page, 'flip-h');
    assert.equal((await raw(page, a)).flipH, true);
    await act(page, 'rot-r');
    assert.equal((await raw(page, a)).rot, 90);
    // the format painter: give the look of the rectangle to the ellipse
    await page.click('#props [data-id="fill"]'); await drawn(page);
    await page.click('#menus button[data-color="accent4"]'); await drawn(page);
    await page.selectOption('#props [data-id="outline-width"]', { index: 5 }); await drawn(page);
    const look = await raw(page, a);
    assert.deepEqual(look.fill, { t: 'solid', c: { t: 'scheme', v: 'accent4' } });
    assert.ok(look.line && look.line.w > 0, 'the outline has a width');
    assert.deepEqual((await slide(page)).sel, [a], 'the shape stays selected while its look is changed');
    await page.click('#toolPainter'); await drawn(page);
    assert.equal(await page.evaluate(() => document.body.classList.contains('painting')), true);
    const bb = await boxOf(page, b);
    await page.mouse.click(bb.cx, bb.cy); await drawn(page);
    const painted = await raw(page, b);
    assert.deepEqual(painted.fill, look.fill);
    assert.equal(painted.line.w, look.line.w);
    assert.equal(painted.geom.prst, 'ellipse', 'only the look is taken, not the shape');
    assert.equal(await page.evaluate(() => window.insys.app.tool), 'select', 'the painter is put down after one use');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('alt text and links: to a web page, to another slide', async () => {
  const { page, errors, close } = await launch();
  try {
    await typeTitle(page, 'One');
    await key(page, 'Mod+m'); await typeTitle(page, 'Two');
    const id = await drawShape(page, 'rect', [0.2, 0.5], [0.4, 0.8]);
    page.evaluate(() => { window.insys.run('alt-text'); });
    await page.waitForSelector('#dialogs .dlg');
    await field(page, 'descr', 'A blue box that stands for the plan');
    await ok(page);
    assert.equal((await raw(page, id)).descr, 'A blue box that stands for the plan');
    assert.equal(await page.evaluate((id) => document.querySelector(`#slide g.sl-sh[data-id="${id}"]`).getAttribute('aria-label'), id), 'A blue box that stands for the plan');
    page.evaluate(() => { window.insys.run('link'); });
    await page.waitForSelector('#dialogs .dlg');
    assert.equal(await dialogTitle(page), 'Link');
    await dlg(page).locator('input[type="text"]').first().fill('example.org/plan');
    await ok(page);
    assert.deepEqual((await raw(page, id)).link, { url: 'https://example.org/plan' }, 'an address without its start gets https://');
    page.evaluate(() => { window.insys.run('link'); });
    await page.waitForSelector('#dialogs .dlg');
    await dlg(page).locator('button', { hasText: 'A slide' }).click();
    await dlg(page).locator('.slidepick button[data-slide]').first().click();
    await ok(page);
    const link = (await raw(page, id)).link;
    assert.equal(link.slide, (await deckInfo(page)).order[0]);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
