// Saving must never depend on a font. Manu, 2026-12-14: typing in Calibri and saving gave
// "Could not save: Cannot decode glyph 0". Calibri, like many Windows fonts, carries small bitmaps
// beside its outlines, and the PDF library could not cut such a font down to the letters used.
// These tests give the app fonts of every awkward kind as if they were installed on the computer
// (built here from an included font, since the real ones cannot be shipped) and check that the
// document always saves: as real text where the font can go in, as a picture where it cannot.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, shutdown, open, fixture, output, writeOut, pdfText, pdfFonts, pixelAt, clickAt } from './helpers.mjs';

let s, page;
const errors = [];

/** Runs in the page before the app starts: the "installed" fonts the app will be told about. */
function fakeFonts() {
  const tag = (src, at) => String.fromCharCode(src[at], src[at + 1], src[at + 2], src[at + 3]);
  /** Write a font file again with tables added, dropped or changed. */
  const rebuild = (src, { add = {}, drop = [], change = {} } = {}) => {
    const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
    const tables = [];
    for (let i = 0; i < dv.getUint16(4); i++) {
      const at = 12 + 16 * i, name = tag(src, at);
      if (drop.includes(name)) continue;
      let data = src.slice(dv.getUint32(at + 8), dv.getUint32(at + 8) + dv.getUint32(at + 12));
      if (change[name]) data = change[name](data);
      tables.push({ name, data });
    }
    for (const [name, data] of Object.entries(add)) tables.push({ name, data: new Uint8Array(data) });
    tables.sort((a, b) => (a.name < b.name ? -1 : 1));
    const n = tables.length;
    let size = 12 + 16 * n;
    for (const t of tables) size += (t.data.length + 3) & ~3;
    const out = new Uint8Array(size), o = new DataView(out.buffer);
    o.setUint32(0, 0x00010000);
    const e = Math.floor(Math.log2(n));
    o.setUint16(4, n); o.setUint16(6, 2 ** e * 16); o.setUint16(8, e); o.setUint16(10, n * 16 - 2 ** e * 16);
    let pos = 12 + 16 * n;
    tables.forEach((t, i) => {
      const at = 12 + 16 * i;
      for (let c = 0; c < 4; c++) out[at + c] = t.name.charCodeAt(c);
      o.setUint32(at + 8, pos); o.setUint32(at + 12, t.data.length);
      out.set(t.data, pos);
      pos += (t.data.length + 3) & ~3;
    });
    return out;
  };
  const base = async (file = 'tinos-r.ttf') => new Uint8Array(await (await fetch(`vendor/fonts/${file}`)).arrayBuffer());
  const strikes = { EBLC: [0, 2, 0, 0, 0, 0, 0, 0], EBDT: [0, 2, 0, 0] }; // empty but well-formed bitmap tables
  const KINDS = {
    // outlines plus small bitmaps: Calibri, Cambria, Consolas and many more Windows fonts
    'Bitmap Strikes': async () => rebuild(await base(), { add: strikes }),
    'Bitmap Strikes Bold': null,
    // letters drawn in colour layers, as emoji fonts are
    'Colour Layers': async () => rebuild(await base(), { add: { COLR: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], CPAL: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] } }),
    // only bitmaps, no outlines at all
    'Picture Only': async () => rebuild(await base(), { add: strikes, drop: ['glyf', 'loca'] }),
    // the maker forbids putting the font into documents
    'No Embedding': async () => rebuild(await base(), { change: { 'OS/2': (d) => { d[8] = 0; d[9] = 2; return d; } } }),
    // not a font file at all
    'Broken File': async () => new Uint8Array(4000).map((_, i) => (i * 37) % 251),
  };
  const face = (family, style, make) => ({ family, fullName: `${family} ${style}`, postscriptName: `${family.replace(/\s/g, '')}-${style}`, style, blob: async () => new Blob([await make()]) });
  window.queryLocalFonts = async () => [
    face('Bitmap Strikes', 'Regular', KINDS['Bitmap Strikes']),
    face('Bitmap Strikes', 'Bold', async () => rebuild(await base('tinos-b.ttf'), { add: strikes })),
    face('Colour Layers', 'Regular', KINDS['Colour Layers']),
    face('Picture Only', 'Regular', KINDS['Picture Only']),
    face('No Embedding', 'Regular', KINDS['No Embedding']),
    face('Broken File', 'Regular', KINDS['Broken File']),
  ];
  // Ways for a test to break the PDF library's font work on purpose (see the tests at the end).
  window.fontFaults = { subset: false, layout: false, later: false, encodes: 0 };
  const arm = () => {
    const fk = globalThis.fontkit;
    if (!fk || fk.insysArmed) return !!fk;
    fk.insysArmed = true;
    const create = fk.create;
    fk.create = (...args) => {
      const font = create(...args);
      const f = window.fontFaults;
      if (font && font.createSubset && (f.subset || f.later)) {
        const make = font.createSubset.bind(font);
        font.createSubset = () => {
          const sub = make();
          const encode = sub.encode.bind(sub);
          sub.encode = (...a) => {
            f.encodes++;
            if (f.subset || (f.later && f.encodes > 1)) throw new Error('Cannot decode glyph 0');
            return encode(...a);
          };
          return sub;
        };
      }
      if (font && f.layout) font.layout = () => { throw new Error('This font cannot be laid out'); };
      return font;
    };
    return true;
  };
  const wait = setInterval(() => { if (arm()) clearInterval(wait); }, 5);
}

before(async () => {
  s = await launch();
  await s.context.addInitScript(fakeFonts);
  page = await s.context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(s.page.url());
  await page.waitForFunction(() => document.body.dataset.ready === '1');
  await page.waitForFunction(() => window.fontkit && window.fontkit.insysArmed);
});
after(async () => { await s.close(); await shutdown(); });

const app = (fn, arg) => page.evaluate(fn, arg);
const fresh = async () => {
  await app(() => { if (window.insysApp.doc) window.insysApp.doc.dirty = false; window.fontFaults.subset = window.fontFaults.layout = window.fontFaults.later = false; window.fontFaults.encodes = 0; });
  await open(page, fixture('basic.pdf'), 'basic.pdf');
  await page.selectOption('#zoomSelect', '1');
  await page.waitForTimeout(150);
};
const save = async (name) => writeOut(name, await output(page));
/** Put a line of text on page 1 in the given font, as the Text tool would. */
const put = (font, text, y, extra = {}) => app(({ font, text, y, extra }) => {
  const a = window.insysApp;
  a.commit('test', () => { a.doc.objs[0].push({ id: `t${y}`, type: 'text', x: 300, y, text, size: 14, font, color: '#000000', ...extra }); });
}, { font, text, y, extra });
const isWhite = (c) => c[0] > 250 && c[1] > 250 && c[2] > 250;
/** Something is drawn where the text was put (the right-hand part of the page is empty in the fixture). */
const inkAt = (file, y) => !isWhite(pixelAt(file, 0, 300, y, 200, 18));
const embedded = (file, re) => pdfFonts(file).filter((f) => re.test(f.name) && f.embedded);

test('the fonts the tests stand in for are on offer like any installed font', async () => {
  await fresh();
  await page.waitForFunction(() => window.insysApp.fontGroups && true).catch(() => {});
  await page.click('#toolbar [data-tool="text"]');
  await page.click('#propFont');
  await page.fill('.fontmenu input[type="search"]', 'bitmap');
  await page.waitForSelector('.fontmenu [data-font="sys:Bitmap Strikes"]');
  await page.keyboard.press('Escape');
  await page.click('#toolbar [data-tool="select"]');
});

test('this is the bug: the PDF library alone cannot save a font that carries small bitmaps', async () => {
  const msg = await app(async () => {
    const ops = await import('./js/pdfops.js');
    const face = (await window.queryLocalFonts()).find((f) => f.family === 'Bitmap Strikes' && f.style === 'Regular');
    const bytes = new Uint8Array(await (await face.blob()).arrayBuffer());
    const doc = await ops.PDFDocument.create();
    doc.registerFontkit(window.fontkit);
    const font = await doc.embedFont(bytes, { subset: true });
    doc.addPage().drawText('Hello', { font });
    try { await doc.save(); return 'saved'; } catch (e) { return String(e.message); }
  });
  assert.equal(msg, 'Cannot decode glyph 0', 'the test font fails in the library exactly as Calibri did');
});

test('typing in a font like Calibri (outlines plus small bitmaps) and saving works, as real text in that font', async () => {
  await fresh();
  // the way Manu did it: pick the font, size 10, type, save
  await page.click('#toolbar [data-tool="text"]');
  await page.click('#propFont');
  await page.fill('.fontmenu input[type="search"]', 'bitmap strikes');
  await page.click('.fontmenu [data-font="sys:Bitmap Strikes"]');
  await page.selectOption('#propSize', '10').catch(async () => { await page.fill('#propSize', '10'); });
  await clickAt(page, 1, 300, 420);
  await page.waitForSelector('textarea.textEditor');
  await page.keyboard.type('Typed like Calibri 123');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('textarea.textEditor'));
  await put('sys:Bitmap Strikes', 'And in bold too', 460, { bold: true });
  const file = await save('fontsafe-bitmap.pdf');
  const text = pdfText(file, 0);
  assert.match(text, /Typed like Calibri 123/, 'saved as real, searchable text');
  assert.match(text, /And in bold too/);
  const fonts = embedded(file, /Tinos/i);
  assert.ok(fonts.some((f) => !/bold/i.test(f.name)) && fonts.some((f) => /bold/i.test(f.name)), `both styles are inside the file: ${JSON.stringify(pdfFonts(file))}`);
  assert.ok(inkAt(file, 460));
  // only the letters used are stored, and the small bitmaps are left out
  const base = fixture('basic.pdf').length;
  assert.ok(file && (await output(page)).length - base < 60000, 'the file grew by a subset, not by whole fonts');
  assert.equal(await app(() => window.insysApp.doc.pictured.length), 0);
});

test('Save itself goes through for such a font and says nothing alarming', async () => {
  await fresh();
  await put('sys:Bitmap Strikes', 'Saved through the Save button', 420);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="save"]')]);
  assert.match(download.suggestedFilename(), /\.pdf$/);
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /^Saved\./.test(t.textContent)));
  assert.equal(await page.locator('.toast.error').count(), 0);
  assert.equal(await app(() => window.insysApp.doc.dirty), false);
});

test('fonts that cannot go into a PDF at all are saved as pictures of the text, and the save says so', async () => {
  await fresh();
  const kinds = ['Colour Layers', 'Picture Only', 'No Embedding', 'Broken File'];
  for (let i = 0; i < kinds.length; i++) await put(`sys:${kinds[i]}`, `PICTURE-${i} ${kinds[i]}`, 420 + i * 40);
  await put('sys:Bitmap Strikes', 'REAL-TEXT beside them', 600);
  const file = await save('fontsafe-pictures.pdf');
  const text = pdfText(file, 0);
  for (let i = 0; i < kinds.length; i++) {
    assert.doesNotMatch(text, new RegExp(`PICTURE-${i}`), `${kinds[i]} is not stored as text`);
    assert.ok(inkAt(file, 420 + i * 40), `${kinds[i]} is drawn where it was typed`);
  }
  assert.match(text, /REAL-TEXT beside them/, 'a good font beside them is still real text');
  assert.deepEqual(await app(() => [...window.insysApp.doc.pictured].sort()), [...kinds].sort());
  // Save tells the user which text became a picture
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="save"]')]);
  assert.ok(download);
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /^Saved\..*saved as a picture/.test(t.textContent)));
  const note = await page.locator('.toast', { hasText: 'saved as a picture' }).first().textContent();
  for (const k of kinds) assert.ok(note.includes(k), `${k} is named in: ${note}`);
  assert.equal(await page.locator('.toast.error').count(), 0);
});

test('when a font cannot be cut down to the letters used, it goes in whole and the text stays real text', async () => {
  await fresh();
  await put('g:tinos', 'WHOLE-FONT text', 420);
  const small = (await output(page)).length;
  await app(() => { window.fontFaults.subset = true; });
  const file = await save('fontsafe-whole.pdf');
  assert.match(pdfText(file, 0), /WHOLE-FONT text/);
  assert.ok(embedded(file, /Tinos/i).length >= 1);
  assert.ok((await output(page)).length > small + 100000, 'the whole font file is inside');
  assert.equal(await app(() => window.insysApp.doc.pictured.length), 0);
});

test('when a font cannot be written in any way, its text is saved as a picture instead of stopping the save', async () => {
  await fresh();
  await put('g:arimo', 'NO-WAY text', 420);
  await put('serif', 'Standard font text', 460);
  await app(() => { window.fontFaults.subset = true; window.fontFaults.layout = true; });
  const file = await save('fontsafe-noway.pdf');
  const text = pdfText(file, 0);
  assert.doesNotMatch(text, /NO-WAY/);
  assert.ok(inkAt(file, 420), 'the text is still on the page, as a picture');
  assert.match(text, /Standard font text/, 'text in a standard font is untouched');
  assert.deepEqual(await app(() => window.insysApp.doc.pictured), ['Arimo']);
});

test('last line of defence: a font that passes its check and then fails while the file is written does not stop the save', async () => {
  await fresh();
  await put('g:caladea', 'LATE-FAILURE text', 420);
  await put('sans', 'Other text on the page', 460);
  await app(() => { const a = window.insysApp; a.commit('test', () => { a.doc.objs[1].push({ id: 'box', type: 'rect', x: 50, y: 60, w: 100, h: 40, stroke: '#0000ff', fill: '#0000ff', width: 1, opacity: 1 }); }); });
  await app(() => { window.fontFaults.later = true; window.fontFaults.encodes = 0; });
  const file = await save('fontsafe-late.pdf');
  assert.ok(await app(() => window.fontFaults.encodes) >= 2, 'the fault was really met while writing the file');
  const text = pdfText(file, 0);
  assert.doesNotMatch(text, /LATE-FAILURE/);
  assert.ok(inkAt(file, 420), 'the text is on the page as a picture');
  assert.match(text, /Other text on the page/);
  const c = pixelAt(file, 1, 60, 70, 20, 20);
  assert.ok(c[2] > 240 && c[0] < 15, `everything else that was added is saved too, got ${c}`);
  assert.deepEqual(await app(() => window.insysApp.doc.pictured), ['Caladea']);
});

test('a very large block of text that has to become a picture still saves', async () => {
  await fresh();
  // far wider than any canvas the browser allows at full sharpness
  await put('sys:Picture Only', 'WIDE '.repeat(1500), 420, { size: 48 });
  await put('sans', 'Beside the wide one', 520);
  const file = await save('fontsafe-wide.pdf');
  assert.ok(inkAt(file, 430), 'the wide text is on the page');
  assert.match(pdfText(file, 0), /Beside the wide one/);
});

test('a picture the PDF writer cannot read as it is gets stored as a redrawn copy', async () => {
  await fresh();
  await app(async () => {
    const a = window.insysApp;
    const c = new OffscreenCanvas(60, 40);
    const g = c.getContext('2d'); g.fillStyle = '#00a000'; g.fillRect(0, 0, 60, 40);
    // WebP: the screen shows it, the PDF library has no reader for it
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality: 1 })).arrayBuffer());
    a.doc.assets.set('odd', { id: 'odd', bytes, url: '', w: 60, h: 40 });
    a.commit('test', () => { a.doc.objs[0].push({ id: 'pic', type: 'image', asset: 'odd', x: 300, y: 420, w: 120, h: 80, opacity: 1 }); });
  });
  const file = await save('fontsafe-picture.pdf');
  const c = pixelAt(file, 0, 320, 440, 60, 40);
  assert.ok(c[1] > 140 && c[0] < 40 && c[2] < 40, `the picture is in the saved file, got ${c}`);
  assert.deepEqual(await app(() => window.insysApp.doc.skipped), []);
});

test('one item that cannot be written is left out and named; everything else is saved', async () => {
  await fresh();
  await put('sans', 'KEPT-ONE', 420);
  await app(() => {
    const a = window.insysApp;
    a.commit('test', () => {
      a.doc.objs[0].push({ id: 'bad1', type: 'rect', x: NaN, y: 60, w: 100, h: 40, stroke: '#ff0000', fill: null, width: 1, opacity: 1 });
      a.doc.objs[0].push({ id: 'bad2', type: 'image', asset: 'missing-bytes', x: 10, y: 10, w: 50, h: 50, opacity: 1 });
      a.doc.objs[1].push({ id: 'bad3', type: 'ink', points: [[10, 10], [20, undefined]], stroke: '#000000', width: 2, opacity: 1 });
      a.doc.objs[1].push({ id: 'good', type: 'rect', x: 50, y: 60, w: 100, h: 40, stroke: '#0000ff', fill: '#0000ff', width: 1, opacity: 1 });
    });
    a.doc.assets.set('missing-bytes', { id: 'missing-bytes', bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), url: '', w: 5, h: 5 });
  });
  const file = await save('fontsafe-skipped.pdf');
  assert.match(pdfText(file, 0), /KEPT-ONE/);
  const c = pixelAt(file, 1, 60, 70, 20, 20);
  assert.ok(c[2] > 240 && c[0] < 15, `the good box on page 2 is saved, got ${c}`);
  assert.deepEqual(await app(() => window.insysApp.doc.skipped), [{ page: 1, type: 'rect' }, { page: 1, type: 'image' }, { page: 2, type: 'ink' }]);
  // the saved file holds no broken numbers
  const raw = await app(async () => { const out = await window.insysApp.buildOutput(); const ops = await import('./js/pdfops.js'); const doc = await ops.load(out); return doc.getPages().length; });
  assert.equal(raw, 5);
  // Save goes through and names what was left out, with its pages
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="save"]')]);
  assert.ok(download);
  await page.waitForFunction(() => [...document.querySelectorAll('.toast.error')].some((t) => /3 items on page 1, 2 could not be written/.test(t.textContent)));
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /^Saved\./.test(t.textContent)));
});

test('nothing went wrong behind the scenes', () => {
  // the faults put in on purpose are reported to the console by design, and the screen complains about the broken items
  assert.deepEqual(errors.filter((e) => !/Saving with font files failed|could not be written into the PDF and was left out|attribute (x|d): Expected (length|number)/.test(e)), []);
});
