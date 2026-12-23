// Presenting: the show itself, its keys and tools, transitions, links, and the presenter view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, key, act, slide, deckInfo, boxOf, at, drag, raw, drawShape, typeTitle, titles, dialogTitle, ok, dlg, field } from './helpers-ui.mjs';

const show = (page) => page.evaluate(() => {
  const s = window.insys.app.show;
  if (!s || !s.doc) return null;
  const d = s.doc.deck;
  return { at: s.at ? d.order.indexOf(s.at) + 1 : 0, tool: s.tool, blank: s.blank, zoom: s.zoom ? s.zoom.k : 1, ink: [...s.ink.values()].reduce((n, l) => n + l.length, 0), paused: !!s.paused };
});
const wait = (page, ms) => page.waitForTimeout(ms);
const press = async (page, k, ms = 120) => { await page.keyboard.press(k); await wait(page, ms); };
async function deckOfFour(page) {
  await typeTitle(page, 'One');
  for (const t of ['Two', 'Three', 'Four']) { await key(page, 'Mod+m'); await typeTitle(page, t); }
  // slide 3 is hidden
  await page.locator('#thumbs .thumb').nth(2).click(); await drawn(page);
  await act(page, 'hide-slide');
}
const startShow = async (page, action = 'show-window') => { page.evaluate((a) => { window.insys.run(a); }, action); await page.waitForFunction(() => window.insys.app.show && window.insys.app.show.at); await wait(page, 200); };
const shown = (page) => page.evaluate(() => { const l = [...document.querySelectorAll('#showLayer .show-layer')].at(-1); return l ? l.textContent.trim() : null; });

test('the show: keys to move, hidden slides skipped, jump by number, black screen, the slide list, and the end', async () => {
  const { page, errors, close } = await launch();
  try {
    await deckOfFour(page);
    await page.locator('#thumbs .thumb').first().click(); await drawn(page);
    await startShow(page);
    assert.equal(await page.evaluate(() => document.getElementById('showLayer').hidden), false);
    assert.equal((await show(page)).at, 1);
    assert.match(await shown(page), /One/);
    await press(page, 'ArrowRight'); assert.equal((await show(page)).at, 2);
    await press(page, 'Space'); assert.equal((await show(page)).at, 4, 'the hidden slide is passed over');
    await press(page, 'ArrowLeft'); assert.equal((await show(page)).at, 2, 'and going back passes over it too');
    await press(page, 'h'); assert.equal((await show(page)).at, 3, 'H goes to the next slide even when it is hidden');
    await press(page, '1'); await press(page, 'Enter'); assert.equal((await show(page)).at, 1, 'a number and Enter jump to that slide');
    await press(page, 'End'); assert.equal((await show(page)).at, 4);
    await press(page, 'Home'); assert.equal((await show(page)).at, 1);
    await press(page, 'PageDown'); assert.equal((await show(page)).at, 2);
    await press(page, 'Backspace'); assert.equal((await show(page)).at, 1);
    await press(page, 'b'); assert.equal((await show(page)).blank, 'black');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#showLayer .show-blank')).backgroundColor), 'rgb(0, 0, 0)');
    await press(page, 'b'); assert.equal((await show(page)).blank, null);
    await press(page, 'w'); assert.equal((await show(page)).blank, 'white');
    await press(page, 'Space'); assert.equal((await show(page)).blank, null, 'any key brings the slide back');
    assert.equal((await show(page)).at, 1, 'without moving on');
    // a click moves on
    await page.mouse.click(600, 400); await wait(page, 250);
    assert.equal((await show(page)).at, 2);
    // the list of slides
    await press(page, 'g');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.show-list button')].map((b) => b.innerText.replace(/\s+/g, ' ').trim())), ['1 One', '2 Two', '3 Three (hidden)', '4 Four']);
    await page.locator('.show-list button').nth(3).click(); await wait(page, 250);
    assert.equal((await show(page)).at, 4);
    // the end
    await press(page, 'ArrowRight');
    assert.match(await page.evaluate(() => document.querySelector('#showLayer .show-end').textContent), /End of the show/);
    await press(page, 'ArrowRight');
    assert.equal(await show(page), null);
    assert.equal(await page.evaluate(() => document.getElementById('showLayer').hidden), true);
    assert.equal((await slide(page)).shapes[0].text, 'Four', 'the editor is on the slide the show ended on');
    assert.equal((await deckInfo(page)).dirty, true);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('show tools: pen, highlighter and eraser, the laser pointer, zooming in, and Escape stepping out', async () => {
  const { page, errors, close } = await launch();
  try {
    await deckOfFour(page);
    const before = (await deckInfo(page)).undo;
    await startShow(page, 'show-here');
    assert.equal((await show(page)).at, 3, 'From this slide starts on the slide being edited, even a hidden one');
    await press(page, 'Control+p'); assert.equal((await show(page)).tool, 'pen');
    await drag(page, { x: 400, y: 300 }, { x: 700, y: 420 });
    assert.equal((await show(page)).ink, 1);
    assert.ok(await page.locator('#showLayer .show-inkbox path, #showLayer .show-inkbox polyline').count() >= 1, 'the stroke is drawn');
    assert.equal((await show(page)).at, 3, 'drawing does not move the show on');
    await press(page, 'Control+i'); assert.equal((await show(page)).tool, 'hl');
    await drag(page, { x: 400, y: 500 }, { x: 800, y: 500 });
    assert.equal((await show(page)).ink, 2);
    await press(page, 'e'); assert.equal((await show(page)).ink, 0, 'E wipes the slide clean');
    await press(page, 'Control+l'); assert.equal((await show(page)).tool, 'laser');
    await page.mouse.move(640, 360); await wait(page, 80);
    assert.equal(await page.evaluate(() => { const l = document.querySelector('#showLayer .show-laser'); return !!l && getComputedStyle(l).display !== 'none'; }), true, 'the laser dot follows the mouse');
    await press(page, 'Escape'); assert.equal((await show(page)).tool, 'none', 'the first Escape puts the tool down');
    await press(page, '+'); assert.ok((await show(page)).zoom > 1);
    await press(page, 'Escape'); assert.equal((await show(page)).zoom, 1, 'the next takes the zoom off');
    await press(page, 'Escape'); assert.equal(await show(page), null, 'and the last ends the show');
    assert.equal((await deckInfo(page)).undo, before, 'pen marks belong to the show and change nothing in the presentation');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('transitions: all eight can be chosen with speed and direction, play in the show, and advance by themselves when set to', async () => {
  const { page, errors, close } = await launch();
  try {
    await deckOfFour(page);
    await page.locator('#thumbs .thumb').nth(1).click(); await drawn(page);
    page.evaluate(() => { window.insys.run('transition'); });
    await page.waitForSelector('#dialogs .dlg');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#dialogs [data-transition]')].map((b) => b.dataset.transition)), ['none', 'cut', 'fade', 'push', 'wipe', 'split', 'cover', 'uncover', 'zoom']);
    await page.click('#dialogs [data-transition="push"]'); await wait(page, 150);
    await dlg(page).locator('select[aria-label="Speed"]').selectOption('slow');
    await dlg(page).locator('select[aria-label="Direction"]').selectOption('up');
    await page.check('#trTimed');
    await dlg(page).locator('input[aria-label="Seconds"]').fill('0.6');
    await wait(page, 150);
    await ok(page);
    assert.deepEqual((await slide(page)).transition, { type: 'push', speed: 'slow', click: true, after: 0.6, dir: 'up' });
    // every kind has its own choices
    const choices = {};
    for (const kind of ['cut', 'fade', 'push', 'wipe', 'split', 'cover', 'uncover', 'zoom']) {
      page.evaluate(() => { window.insys.run('transition'); });
      await page.waitForSelector('#dialogs .dlg');
      await page.click(`#dialogs [data-transition="${kind}"]`); await wait(page, 60);
      choices[kind] = await page.evaluate(() => { const d = document.querySelector('#dialogs .dlg select[aria-label="Direction"]'); return d ? d.options.length : 0; });
      await key(page, 'Escape');
    }
    assert.deepEqual(choices, { cut: 0, fade: 2, push: 4, wipe: 4, split: 4, cover: 8, uncover: 8, zoom: 2 });
    assert.equal((await slide(page)).transition.type, 'push', 'Escape leaves the transition as it was');
    // the last slide gets a fade
    await page.locator('#thumbs .thumb').nth(3).click(); await drawn(page);
    page.evaluate(() => { window.insys.run('transition'); });
    await page.waitForSelector('#dialogs .dlg');
    await page.click('#dialogs [data-transition="fade"]'); await wait(page, 150);
    await ok(page);
    assert.equal((await slide(page)).transition.type, 'fade');
    await page.locator('#thumbs .thumb').first().click(); await drawn(page);
    await startShow(page);
    await page.keyboard.press('ArrowRight');
    // while the push plays, both pictures are there and the new one is moving
    await wait(page, 120);
    const mid = await page.evaluate(() => ({ layers: document.querySelectorAll('#showLayer .show-pics .show-layer').length, anims: document.getAnimations().filter((a) => a.playState === 'running').length }));
    assert.equal(mid.layers, 2, 'the old and the new slide are both drawn during the transition');
    assert.ok(mid.anims >= 1, 'and something is moving');
    await page.waitForFunction(() => document.querySelectorAll('#showLayer .show-pics .show-layer').length === 1, null, { timeout: 4000 });
    assert.equal((await show(page)).at, 2);
    // slide 2 moves on by itself (after 0.6 s) to slide 4, past the hidden one
    await page.waitForFunction(() => { const s = window.insys.app.show; return s && s.doc.deck.order.indexOf(s.at) === 3; }, null, { timeout: 5000 });
    await press(page, 'Escape');
    assert.equal(await show(page), null);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a link on a slide is followed in the show: to another slide, and "next slide"', async () => {
  const { page, errors, close } = await launch();
  try {
    await deckOfFour(page);
    await page.locator('#thumbs .thumb').first().click(); await drawn(page);
    const id = await drawShape(page, 'rect', [0.1, 0.7], [0.3, 0.9]);
    page.evaluate(() => { window.insys.run('link'); });
    await page.waitForSelector('#dialogs .dlg');
    await dlg(page).locator('button', { hasText: 'A slide' }).click();
    await dlg(page).locator('.slidepick button[data-slide]').nth(3).click();
    await ok(page);
    const b = await boxOf(page, id);
    const where = await page.evaluate(() => { const r = document.querySelector('#slide svg').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const fx = (b.cx - where.x) / where.w, fy = (b.cy - where.y) / where.h;
    await startShow(page);
    const pic = await page.evaluate(() => { const r = document.querySelector('#showLayer .show-layer svg, #showLayer .show-layer').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    await page.mouse.move(pic.x + pic.w * fx, pic.y + pic.h * fy); await wait(page, 60);
    assert.equal(await page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [pic.x + pic.w * fx, pic.y + pic.h * fy]), 'pointer', 'the mouse shows that this can be clicked');
    await page.mouse.click(pic.x + pic.w * fx, pic.y + pic.h * fy); await wait(page, 300);
    assert.equal((await show(page)).at, 4, 'the click on the linked shape went to slide 4, not to the next slide');
    await press(page, 'Escape');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('the presenter view: this slide, the next one, the notes, a clock and a timer, with the audience in its own window', async () => {
  const { page, context, errors, close } = await launch();
  try {
    await deckOfFour(page);
    await page.locator('#thumbs .thumb').first().click(); await drawn(page);
    await page.click('#btnNotes'); await page.click('#notesText'); await page.keyboard.type('Welcome everybody.'); await drawn(page);
    const [pop] = await Promise.all([context.waitForEvent('page'), act(page, 'show-presenter')]);
    await page.waitForFunction(() => window.insys.app.show && window.insys.app.show.at);
    await pop.waitForSelector('.show-layer');
    await wait(page, 300);
    const pv = () => page.evaluate(() => { const v = document.querySelector('.pv'); return v ? { text: v.innerText.replace(/\s+/g, ' '), pics: v.querySelectorAll('svg[viewBox]').length, clock: (v.querySelector('.clock') || {}).textContent || '', timer: (v.querySelector('.timer') || {}).textContent || '' } : null; });
    let v = await pv();
    assert.ok(v, 'the presenter view is in the main window');
    assert.match(v.text, /Welcome everybody\./, 'the notes of the slide are shown');
    assert.match(v.text, /slide 1 of 4/i);
    assert.match(v.text, /next Two/i, 'the slide that comes next');
    assert.ok(v.pics >= 2, 'this slide and the next one are drawn');
    assert.match(v.clock, /^\d{1,2}:\d{2}/, 'the time of day');
    assert.match(v.timer, /^\d{1,2}:\d{2}(:\d{2})?$/, 'time since the start');
    assert.match(await pop.evaluate(() => document.querySelector('.show-layer').textContent), /One/, 'the audience sees the slide');
    assert.equal(await pop.evaluate(() => !!document.querySelector('.pv, #notesText')), false, 'and nothing of the presenter view');
    await wait(page, 1100);
    assert.notEqual((await pv()).timer, v.timer, 'the timer runs');
    await page.keyboard.press('ArrowRight');
    await pop.waitForFunction(() => /Two/.test([...document.querySelectorAll('.show-layer')].at(-1).textContent));
    v = await pv();
    assert.match(v.text, /slide 2 of 4/i);
    assert.doesNotMatch(v.text, /Welcome everybody\./, 'the notes change with the slide');
    // the buttons work as the keys do
    await page.locator('.pv button', { hasText: 'Next' }).click();
    await pop.waitForFunction(() => /Four/.test([...document.querySelectorAll('.show-layer')].at(-1).textContent));
    await page.locator('.pv button', { hasText: 'Back' }).click();
    await pop.waitForFunction(() => /Two/.test([...document.querySelectorAll('.show-layer')].at(-1).textContent));
    // a pen stroke made on the presenter's picture is seen by the audience
    await page.keyboard.press('Control+p');
    const cur = await page.evaluate(() => { const r = document.querySelector('.pv .fit').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    await drag(page, { x: cur.x + cur.w * 0.3, y: cur.y + cur.h * 0.4 }, { x: cur.x + cur.w * 0.6, y: cur.y + cur.h * 0.6 });
    assert.equal((await show(page)).ink, 1);
    assert.ok(await pop.locator('.show-inkbox path, .show-inkbox polyline').count() >= 1, 'the audience window shows the stroke');
    await page.keyboard.press('Escape');
    // closing the audience window ends the show
    await pop.close();
    await page.waitForFunction(() => !window.insys.app.show || !window.insys.app.show.doc);
    assert.equal(await page.evaluate(() => !!document.querySelector('.pv')), false);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
