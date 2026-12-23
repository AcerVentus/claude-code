// Files in the window: open, save, other kinds, several presentations as tabs, what is asked
// before changes are lost, and what the person is told about a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from '../app/vendor/fflate.js';
import { launch, drawn, key, act, slide, deckInfo, boxOf, raw, drawShape, typeTitle, titles, dialogTitle, ok, dlg, openFiles, download, choose, toastText } from './helpers-ui.mjs';
import { fixture, needsPython, tmpDir, validate, pyRead, save, here } from './helpers-core.mjs';

const F = (name) => { fixture(name); return path.join(here, 'fixtures', name); };
const notice = (page) => page.evaluate(() => (document.getElementById('notice').hidden ? null : document.getElementById('noticeText').textContent));
const docs = (page) => page.evaluate(() => window.insys.app.docs.map((d) => ({ name: d.name, kind: d.kind, dirty: d.history.dirty || !!d.forced, slides: d.deck.order.length })));

test('the first screen opens a file; a notice says what the file holds that cannot be changed, and its x puts it away', async () => {
  const { page, errors, close } = await launch({ deck: null });
  try {
    assert.equal(await page.evaluate(() => document.getElementById('welcome').hidden), false);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#welcome [data-action]')].map((b) => b.dataset.action)), ['new', 'open']);
    await choose(page, () => page.click('#welcome [data-action="open"]'), [F('kept.pptx')]);
    await page.waitForFunction(() => window.insys.app.doc);
    await drawn(page);
    assert.equal(await page.evaluate(() => document.getElementById('welcome').hidden), true);
    assert.equal(await page.title(), 'kept.pptx - InSys Slides');
    assert.match(await notice(page), /animations on 1 slide \(not played in the show\), 1 transition of a kind that plays as a fade here/);
    await page.click('#noticeClose');
    assert.equal(await notice(page), null, 'the x dismisses the notice');
    assert.deepEqual(await titles(page), ['Kept as it was', 'A plain slide']);
    assert.equal((await deckInfo(page)).dirty, false, 'opening a file changes nothing');
    assert.match(await page.textContent('#statusSlide'), /Slide 1 of 2/);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a chart from PowerPoint is drawn and can be moved, and the app says it cannot be changed', async () => {
  const { page, errors, close } = await launch({ deck: null });
  try {
    await openFiles(page, [F('basic.pptx')]);
    assert.match(await notice(page), /1 chart/);
    assert.deepEqual(await titles(page), ['Quarterly review', 'Agenda', 'Shapes', 'Table and chart', ' (hidden)']);
    await page.locator('#thumbs .thumb').nth(3).click(); await drawn(page);
    const kept = page.locator('#slide .sl-kept');
    assert.equal(await kept.count(), 1);
    assert.match(await kept.textContent(), /East.*West.*North/, 'the chart is drawn with its categories');
    const b = await kept.boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await drawn(page);
    const s = await slide(page);
    assert.equal(s.sel.length, 1);
    assert.match(await page.evaluate(() => document.getElementById('props').innerText), /kept as it is in the file/);
    const before = await raw(page, s.sel[0]);
    await key(page, 'ArrowRight');
    assert.ok((await raw(page, s.sel[0])).x > before.x, 'it moves like any item');
    // the hidden slide is marked, the picture is drawn, the table has its joined cell
    await page.locator('#thumbs .thumb').nth(2).click(); await drawn(page);
    assert.equal(await page.locator('#slide g.sl-sh image').count(), 1);
    assert.equal(await page.locator('#thumbs .thumb').nth(4).evaluate((el) => el.classList.contains('hiddenslide')), true);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('Save writes a PowerPoint file that is valid, opens in another reader, and carries a small picture of the first slide', { skip: needsPython }, async () => {
  const { page, errors, close } = await launch();
  try {
    await typeTitle(page, 'Saved from the window');
    await key(page, 'Mod+m'); await typeTitle(page, 'Second slide');
    await drawShape(page, 'star5', [0.6, 0.5], [0.8, 0.85]);
    await page.click('#btnNotes'); await page.click('#notesText'); await page.keyboard.type('Remember the star.'); await drawn(page);
    assert.equal((await deckInfo(page)).dirty, true);
    assert.equal(await page.locator('#doctabList .ix-doctab.active.dirty, #doctabList .ix-doctab.active[data-dirty="1"]').count(), 1, 'the tab shows that there are unsaved changes');
    const file = await download(page, () => key(page, 'Mod+s'));
    assert.equal(file.name, 'Presentation 1.pptx');
    assert.equal((await deckInfo(page)).dirty, false);
    assert.equal(await page.locator('#doctabList .ix-doctab.active.dirty, #doctabList .ix-doctab.active[data-dirty="1"]').count(), 0);
    const saved = save(tmpDir(), 'from-window.pptx', file.data);
    assert.deepEqual(validate(saved), []);
    const py = pyRead(saved);
    assert.deepEqual(py.slides.map((s) => s.shapes[0].text), ['Saved from the window', 'Second slide']);
    assert.equal(py.slides[1].notes, 'Remember the star.');
    assert.equal(py.slides[1].shapes.at(-1).type, 'AUTO_SHAPE');
    assert.equal(py.author, 'Test Presenter');
    const parts = unzipSync(new Uint8Array(file.data));
    const thumb = parts['docProps/thumbnail.jpeg'];
    assert.ok(thumb && thumb[0] === 0xff && thumb[1] === 0xd8, 'the thumbnail is a JPEG');
    assert.match(strFromU8(parts['docProps/app.xml']), /<Application>InSys Slides<\/Application>/);
    // open the saved file again: a second tab with the same content
    await openFiles(page, [{ name: 'again.pptx', data: file.data }]);
    assert.deepEqual((await docs(page)).map((d) => [d.name, d.slides, d.dirty]), [['Presentation 1.pptx', 2, false], ['again.pptx', 2, false]]);
    assert.deepEqual(await titles(page), ['Saved from the window', 'Second slide']);
    assert.equal(await notice(page), null, 'a file made here has nothing to warn about');
    await page.locator('#doctabList .ix-doctab').first().click(); await drawn(page);
    assert.equal((await deckInfo(page)).name, 'Presentation 1.pptx');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a change to a PowerPoint file keeps its animation and its transition through Save', async () => {
  const { page, errors, close } = await launch({ deck: null });
  try {
    await openFiles(page, [F('kept.pptx')]);
    const tb = await boxOf(page, 2);
    await page.mouse.click(tb.cx, tb.cy); await drawn(page);
    await page.keyboard.press('Control+End'); await page.keyboard.type(' and changed');
    await key(page, 'Escape'); await key(page, 'Escape');
    assert.equal((await slide(page)).shapes[0].text, 'Kept as it was and changed');
    const file = await download(page, () => key(page, 'Mod+s'));
    assert.equal(file.name, 'kept.pptx');
    const parts = unzipSync(new Uint8Array(file.data));
    const xml = strFromU8(parts['ppt/slides/slide1.xml']);
    assert.match(xml, /Kept as it was and changed/);
    assert.match(xml, /<p:dissolve\/>/);
    assert.match(xml, /<p:timing>.*spid="3".*<\/p:timing>/s);
    assert.ok(parts['customXml/item1.xml']);
    assert.ok(Buffer.from(parts['ppt/slides/slide2.xml']).equals(Buffer.from(unzipSync(fixture('kept.pptx'))['ppt/slides/slide2.xml'])), 'the slide that was not touched is byte for byte as it was');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('Save as a template and as a show write those kinds; a template opens as a new presentation made from it', async () => {
  const { page, errors, close } = await launch();
  try {
    await typeTitle(page, 'House style');
    const potx = await download(page, () => act(page, 'save-template'));
    assert.equal(potx.name, 'Presentation 1.potx');
    assert.match(strFromU8(unzipSync(new Uint8Array(potx.data))['[Content_Types].xml']), /presentationml\.template\.main\+xml/);
    const ppsx = await download(page, () => act(page, 'save-show'));
    assert.equal(ppsx.name, 'Presentation 1.ppsx');
    assert.match(strFromU8(unzipSync(new Uint8Array(ppsx.data))['[Content_Types].xml']), /presentationml\.slideshow\.main\+xml/);
    let d = (await docs(page))[0];
    assert.deepEqual([d.name, d.kind, d.dirty], ['Presentation 1.pptx', 'pptx', true], 'the presentation itself is still the one being worked on, and still unsaved');
    await openFiles(page, [{ name: 'House.potx', data: potx.data }]);
    d = (await docs(page)).at(-1);
    assert.deepEqual([d.name, d.kind, d.slides], ['House.pptx', 'pptx', 1], 'opening a template starts a presentation, so the template is not overwritten');
    assert.equal(d.dirty, true, 'and it asks to be saved');
    assert.deepEqual(await titles(page), ['House style']);
    await openFiles(page, [{ name: 'Talk.ppsx', data: ppsx.data }]);
    d = (await docs(page)).at(-1);
    assert.deepEqual([d.name, d.kind], ['Talk.ppsx', 'ppsx']);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a file that is not a presentation is refused in plain words and nothing else changes', async () => {
  const { page, errors, close } = await launch();
  try {
    for (const [name, data, words] of [
      ['notes.pptx', Buffer.from('hello there'), /notes\.pptx: This is not a PowerPoint file\./],
      ['old.ppt', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(2000)]), /old PowerPoint file \(\.ppt\)/],
      ['cut.pptx', Buffer.from(fixture('basic.pptx').slice(0, 1200)), /damaged/],
    ]) {
      await choose(page, () => page.evaluate(() => { window.insys.run('open'); }), [{ name, data }]);
      await page.waitForSelector('#dialogs .dlg');
      assert.equal(await dialogTitle(page), 'This file could not be opened');
      assert.match(await dlg(page).locator('.content').innerText(), words);
      await ok(page);
    }
    assert.equal((await docs(page)).length, 1);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('closing a presentation with changes asks first: Escape and Cancel keep it, Save saves it, Don\'t save lets it go', async () => {
  const { page, errors, close } = await launch();
  try {
    await typeTitle(page, 'Not saved yet');
    await act(page, 'new');
    assert.equal((await docs(page)).length, 2);
    await page.locator('#doctabList .ix-doctab').first().click(); await drawn(page);
    const ask = async () => { page.evaluate(() => { window.insys.run('close-tab'); }); await page.waitForSelector('#dialogs .dlg'); assert.equal(await dialogTitle(page), 'Save the changes?'); };
    await ask();
    await key(page, 'Escape');
    assert.equal((await docs(page)).length, 2, 'Escape changes nothing');
    await ask();
    await dlg(page).locator('button', { hasText: 'Cancel' }).click(); await drawn(page);
    assert.equal((await docs(page)).length, 2);
    assert.equal((await slide(page)).shapes[0].text, 'Not saved yet');
    await ask();
    const file = await download(page, () => dlg(page).locator('button', { hasText: /^Save$/ }).click());
    await page.waitForFunction(() => window.insys.app.docs.length === 1);
    assert.match(strFromU8(unzipSync(new Uint8Array(file.data))['ppt/slides/slide1.xml']), /Not saved yet/);
    // the other one has no changes and goes without a question; the first screen is back
    await act(page, 'close-tab');
    assert.equal((await docs(page)).length, 0);
    assert.equal(await page.evaluate(() => document.getElementById('welcome').hidden), false);
    // Don't save
    await page.click('#welcome [data-action="new"]'); await page.waitForFunction(() => window.insys.app.doc); await drawn(page);
    await typeTitle(page, 'Thrown away');
    await ask();
    await dlg(page).locator('button', { hasText: "Don't save" }).click(); await drawn(page);
    assert.equal((await docs(page)).length, 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a PowerPoint file dropped on the window opens; its theme can be given to another presentation', async () => {
  const { page, errors, close } = await launch();
  try {
    await typeTitle(page, 'Mine');
    const data = [...fixture('basic.pptx')];
    const dt = await page.evaluateHandle((bytes) => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(bytes)], 'dropped.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })); return d; }, data);
    await page.dispatchEvent('#stage', 'dragover', { dataTransfer: dt });
    await page.dispatchEvent('#stage', 'drop', { dataTransfer: dt });
    await page.waitForFunction(() => window.insys.app.docs.length === 2);
    await drawn(page);
    assert.equal((await deckInfo(page)).name, 'dropped.pptx');
    // back to the first presentation: take the theme of the file
    await page.locator('#doctabList .ix-doctab').first().click(); await drawn(page);
    await page.click('#btnTheme'); await drawn(page);
    await choose(page, () => page.click('#menus [data-id="theme-file"]'), [F('basic.pptx')]);
    await page.waitForFunction(() => /theme of basic\.pptx/.test(document.getElementById('toasts').innerText));
    await drawn(page);
    const t = await page.evaluate(() => { const d = window.insys.app.doc.deck; return { theme: Object.values(d.themes)[0].name, layouts: Object.values(d.layouts).map((l) => l.name) }; });
    assert.equal(t.theme, 'Office Theme');
    assert.equal(t.layouts.length, 11);
    assert.deepEqual(await titles(page), ['Mine']);
    await key(page, 'Mod+z');
    assert.match(await page.evaluate(() => Object.values(window.insys.app.doc.deck.themes)[0].name), /^Paper/, 'one undo takes the whole theme change back');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
