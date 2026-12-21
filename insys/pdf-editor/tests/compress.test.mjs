// Compress: the size the file is expected to have is shown as soon as a setting is chosen, and
// the settings are fine-grained. Manu, 2026-12-21: "I want it to tell me the predicted / expected
// size of the compression once the user has selected any of the options. Make the compression
// options more granular if possible."
//
// The expected size is checked against the file that is then really saved, and the picture
// sizes inside saved files are read with pypdf, not with the app's own reader.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import { launch, shutdown, open, fixture, fixtures, output, writeOut, outDir, pdfText, pdfInfo, py } from './helpers.mjs';

let s;
before(async () => { s = await launch(); });
after(async () => { await s.close(); await shutdown(); });
const app = (fn, arg) => s.page.evaluate(fn, arg);
const fresh = async (name, buf = null) => {
  // a dialog left open by a test that failed must not spoil the next one
  while (await s.page.$('#dialogs .backdrop')) { await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(100); }
  await app(() => { for (const d of window.insysApp.docs) d.dirty = false; });
  const ok = await open(s.page, buf || fixture(name), name);
  await s.page.selectOption('#zoomSelect', '1');
  await s.page.waitForTimeout(150);
  return ok;
};
const idle = () => s.page.waitForFunction(() => document.getElementById('busy').hidden && !document.querySelector('#dialogs .backdrop'), null, { timeout: 120000 });
const save = async (name) => writeOut(name, await output(s.page));
const dialog = async () => { await app(() => { window.insysApp.run('compress'); }); await s.page.waitForSelector('.dlg .estimate'); };
/** Wait until the expected size has been worked out, and return it. */
const expected = async () => {
  await s.page.waitForSelector('.dlg .estimate:not([data-state="working"])', { timeout: 120000 });
  return s.page.evaluate(() => {
    const e = document.querySelector('.dlg .estimate');
    return { state: e.dataset.state, bytes: Number(e.dataset.bytes), size: e.querySelector('b').textContent, note: e.querySelector('small').textContent };
  });
};
const level = () => s.page.locator('.dlg input[name="level"]:checked').inputValue();
const setQuality = (v) => s.page.fill('.dlg input[name="quality"]', String(v));
const setDpi = (v) => s.page.selectOption('.dlg select[name="dpi"]', String(v));
const compress = async () => { await s.page.click('.dlg button.primary'); await idle(); };
const cancel = async () => { await s.page.keyboard.press('Escape'); await s.page.waitForSelector('.dlg', { state: 'detached' }); };
const lastToast = () => s.page.evaluate(() => { const t = [...document.querySelectorAll('.toast')]; return t.length ? t[t.length - 1].textContent : ''; });
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= Math.max(600, b * tol);
/** Pixel sizes of the pictures a file holds, page by page, read with pypdf. */
const pictures = (file, password = '') => JSON.parse(py(`
import sys, json
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
if r.is_encrypted: r.decrypt(sys.argv[2])
out = []
def walk(res, acc, seen):
    xo = res.get('/XObject') if res else None
    if not xo: return
    for k, v in xo.get_object().items():
        o = v.get_object()
        if v.idnum in seen: continue
        seen.add(v.idnum)
        if o.get('/Subtype') == '/Image': acc.append([int(o['/Width']), int(o['/Height']), len(o._data)])
        elif o.get('/Subtype') == '/Form': walk(o.get('/Resources'), acc, seen)
for pg in r.pages:
    acc = []
    walk(pg.get('/Resources'), acc, set())
    out.append(sorted(acc, reverse=True))
print(json.dumps(out))`, file, password));

test('the expected size shows as soon as the dialog opens, and the file then has that size', async () => {
  await fresh('images.pdf');
  const before = fixture('images.pdf').length;
  await dialog();
  assert.equal(await level(), 'balanced');
  assert.equal(await s.page.evaluate(() => document.activeElement.value), 'balanced', 'the keyboard starts on the chosen level');
  const e = await expected();
  assert.equal(e.state, 'done');
  assert.match(await s.page.textContent('.dlg .compress p'), /The document is 6\.9 MB now/);
  assert.ok(e.bytes > 10000 && e.bytes < before * 0.5, `expected size ${e.bytes} of ${before}`);
  assert.match(e.size, /^\d+(\.\d)? (KB|MB)$/);
  assert.match(e.note, /^\d+% smaller than now$/);
  await compress();
  const file = await save('compress-expected.pdf');
  const got = readFileSync(file).length;
  assert.ok(near(got, e.bytes, 0.002), `saved ${got}, expected ${e.bytes}`);
  assert.match(await lastToast(), new RegExp(`6\\.9 MB down to ${e.size.replace('.', '\\.')}\\.`));
  assert.match(pdfText(file, 0), /Photo page 1 searchable caption/);
});

test('every level and every fine setting moves the expected size the right way', async () => {
  await fresh('images.pdf');
  await dialog();
  const sizes = {};
  for (const name of ['light', 'balanced', 'strong']) {
    await s.page.check(`.dlg input[value="${name}"]`);
    sizes[name] = (await expected()).bytes;
  }
  assert.ok(sizes.light > sizes.balanced && sizes.balanced > sizes.strong, JSON.stringify(sizes));
  // the fine settings show what a level stands for
  assert.equal(await s.page.inputValue('.dlg input[name="quality"]'), '42');
  assert.equal(await s.page.inputValue('.dlg select[name="dpi"]'), '96');
  assert.equal(await s.page.textContent('.dlg .tune output'), '42%');
  // changing one makes it Custom, and one step of quality is enough to change the size
  await setQuality(41);
  assert.equal(await level(), 'custom');
  const q41 = (await expected()).bytes;
  assert.ok(q41 < sizes.strong, `quality 41 (${q41}) under quality 42 (${sizes.strong})`);
  await setQuality(90);
  const q90 = (await expected()).bytes;
  assert.ok(q90 > sizes.strong * 2, `quality 90 at 96 dpi: ${q90}`);
  await setDpi(300);
  const d300 = (await expected()).bytes;
  await setDpi(72);
  const d72 = (await expected()).bytes;
  assert.ok(d300 > q90 && q90 > d72, `300 dpi ${d300}, 96 dpi ${q90}, 72 dpi ${d72}`);
  await s.page.check('.dlg input[name="grey"]');
  const grey = (await expected()).bytes;
  assert.ok(grey < d72, `grey ${grey} under colour ${d72}`);
  // a size that was worked out before comes back at once
  await s.page.uncheck('.dlg input[name="grey"]');
  assert.equal((await expected()).bytes, d72);
  // settings that are exactly a level show as that level again
  await setQuality(62);
  await setDpi(150);
  assert.equal(await level(), 'balanced');
  assert.equal((await expected()).bytes, sizes.balanced);
  // "keep every picture at its size" changes quality only
  await setDpi(0);
  assert.equal(await level(), 'custom');
  const kept = await expected();
  assert.ok(kept.bytes > sizes.balanced, `no resizing ${kept.bytes} over ${sizes.balanced}`);
  await compress();
  const file = await save('compress-keep-size.pdf');
  assert.deepEqual(pictures(file).map((pg) => pg.map((p) => p.slice(0, 2))), [[[1800, 1300], [700, 500]], [[1800, 1300], [700, 500]], [[1800, 1300], [700, 500]]]);
  assert.ok(near(readFileSync(file).length, kept.bytes, 0.002));
});

test('pictures keep the dots per inch that was chosen, measured where they are shown', async () => {
  // In the test file a 1800 x 1300 picture is shown 475 points (6.6 inches) wide and a
  // 700 x 500 one 280 points (3.9 inches) wide.
  for (const [dpi, big, small] of [[220, [1451, 1048], [700, 500]], [150, [990, 715], [583, 417]], [72, [475, 343], [280, 200]]]) {
    await fresh('images.pdf');
    await dialog();
    await setDpi(dpi);
    const e = await expected();
    await compress();
    const file = await save(`compress-${dpi}dpi.pdf`);
    assert.deepEqual(pictures(file)[0].map((p) => p.slice(0, 2)), [big, small], `${dpi} dpi`);
    assert.ok(near(readFileSync(file).length, e.bytes, 0.002), `${dpi} dpi: saved ${readFileSync(file).length}, expected ${e.bytes}`);
  }
});

test('turning pages into pictures: the level sets it, the size is predicted, the text is gone', async () => {
  await fresh('images.pdf');
  await dialog();
  await s.page.check('.dlg input[value="maximum"]');
  assert.equal(await s.page.isChecked('.dlg input[name="pages"]'), true);
  assert.equal(await s.page.inputValue('.dlg select[name="dpi"]'), '110');
  assert.equal(await s.page.locator('.dlg select[name="dpi"] option[value="0"]').isDisabled(), true, 'a page has no size of its own to keep');
  const max = await expected();
  // a finer page resolution, chosen by hand
  await setDpi(200);
  assert.equal(await level(), 'custom');
  const fine = await expected();
  assert.ok(fine.bytes > max.bytes, `200 dpi pages ${fine.bytes} over 110 dpi ${max.bytes}`);
  await compress();
  const file = await save('compress-pages-200.pdf');
  assert.ok(near(readFileSync(file).length, fine.bytes, 0.002), `saved ${readFileSync(file).length}, expected ${fine.bytes}`);
  assert.equal(pdfText(file).replace(/\s/g, ''), '');
  // A4 at 200 dpi
  assert.deepEqual(pictures(file).map((pg) => pg.map((p) => p.slice(0, 2))), [[[1654, 2339]], [[1654, 2339]], [[1654, 2339]]]);
  // unticking it in the dialog brings "keep the size" back
  await fresh('images.pdf');
  await dialog();
  await s.page.check('.dlg input[value="maximum"]');
  await s.page.uncheck('.dlg input[name="pages"]');
  assert.equal(await s.page.locator('.dlg select[name="dpi"] option[value="0"]').isDisabled(), false);
  assert.equal(await level(), 'custom');
  await expected();
  await cancel();
});

test('grey pictures really are grey', async () => {
  await fresh('images.pdf');
  await dialog();
  await s.page.check('.dlg input[name="grey"]');
  await expected();
  await compress();
  const file = await save('compress-grey.pdf');
  const spread = JSON.parse(py(`
import sys, json
import pypdfium2 as pdfium
im = pdfium.PdfDocument(sys.argv[1])[0].render(scale=1).to_pil().convert("RGB")
worst = 0
for x in range(70, 520, 30):
    for y in range(220, 520, 30):
        r, g, b = im.getpixel((x, y))
        worst = max(worst, max(r, g, b) - min(r, g, b))
print(json.dumps(worst))`, file));
  assert.ok(spread <= 6, `colour left in the picture: ${spread}`);
});

test('a document that cannot get smaller says so, and nothing is changed', async () => {
  // a text-only document is tidied once (a little smaller); after that there is nothing left to gain
  await fresh('basic.pdf');
  await dialog();
  const first = await expected();
  assert.ok(first.bytes <= fixture('basic.pdf').length, 'never larger than now');
  await compress();
  const size = (await output(s.page)).length;
  assert.ok(near(size, first.bytes, 0.002));
  await app(() => { window.insysApp.doc.dirty = false; window.insysApp.doc.savedBytes = window.insysApp.doc.bytes; });
  await dialog();
  const e = await expected();
  assert.equal(e.state, 'same');
  assert.match(e.note, /No smaller than now/);
  assert.equal(e.bytes, size);
  assert.equal(e.size, await s.page.evaluate(() => /The document is (.*?) now/.exec(document.querySelector('.dlg .compress p').textContent)[1]));
  await compress();
  assert.match(await lastToast(), /Nothing was changed/);
  assert.equal(await app(() => window.insysApp.doc.dirty), false);
  assert.equal((await output(s.page)).length, size);
});

test('with typed text, a picture of this session and a password, the expected size is still the saved size', async () => {
  await fresh('images.pdf');
  await app(async (b64) => {
    const a = window.insysApp;
    const data = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const had = new Set(a.doc.assets.keys());
    await a.addImageBytes(data);
    a.overlay.pending = null;
    const asset = [...a.doc.assets.keys()].find((k) => !had.has(k));
    a.commit('test', () => {
      a.doc.objs[0].push({ id: 'tx1', type: 'text', x: 80, y: 700, text: 'Typed before compressing', size: 14, font: 'sans', bold: false, italic: false, color: '#000000' });
      a.doc.objs[1].push({ id: 'im1', type: 'image', asset, x: 300, y: 60, w: 160, h: 105, opacity: 1 });
    });
    a.doc.security = { userPassword: 'size test 1' };
  }, fixture('photo.jpg').toString('base64'));
  const uncompressed = (await output(s.page)).length;
  await dialog();
  // "now" is what Save would write now, items and password included
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  await s.page.waitForFunction(() => /The document is/.test(document.querySelector('.dlg .compress p').textContent));
  assert.match(await s.page.textContent('.dlg .compress p'), new RegExp(`The document is ${mb(uncompressed).replace('.', '\\.')} now`));
  const e = await expected();
  assert.equal(e.state, 'done');
  await compress();
  const file = await save('compress-with-items.pdf');
  const got = readFileSync(file).length;
  assert.ok(near(got, e.bytes, 0.002), `saved ${got}, expected ${e.bytes}`);
  assert.ok(got < uncompressed * 0.5);
  assert.equal(pdfInfo(file, 'size test 1').pages, 3);
  assert.match(execFileSync('pdftotext', ['-upw', 'size test 1', file, '-'], { encoding: 'utf8' }), /Typed before compressing/);
  assert.deepEqual(await app(() => window.insysApp.doc.objs.map((l) => l.map((o) => o.id))), [['tx1'], ['im1'], []], 'the items are still items');
  // Undo brings the document back as it was
  await s.page.click('[data-action="undo"]');
  await idle();
  assert.ok(near((await output(s.page)).length, uncompressed, 0.002));
  await save('compress-with-items-before.pdf');
});

test('a protected file with items from an earlier session: same promise, and the items stay items', async () => {
  // the file the last test left: three pages of pictures, typed text, an added picture, a password
  const src = readFileSync(join(outDir, 'compress-with-items-before.pdf'));
  await app(() => { for (const d of window.insysApp.docs) d.dirty = false; });
  const opening = open(s.page, src, 'protected.pdf');
  await s.page.waitForSelector('.dlg input[type="password"]');
  await s.page.fill('.dlg input[type="password"]', 'size test 1');
  await s.page.click('.dlg button.primary');
  assert.equal(await opening, true);
  assert.deepEqual(await app(() => window.insysApp.doc.objs.map((l) => l.map((o) => o.id))), [['tx1'], ['im1'], []]);
  await dialog();
  await s.page.waitForFunction(() => /The document is/.test(document.querySelector('.dlg .compress p').textContent));
  assert.match(await s.page.textContent('.dlg .compress p'), new RegExp(`The document is ${(src.length / 1048576).toFixed(1).replace('.', '\\.')} MB now`));
  await s.page.check('.dlg input[value="strong"]');
  const e = await expected();
  assert.equal(e.state, 'done');
  await compress();
  const file = await save('compress-protected.pdf');
  assert.ok(near(readFileSync(file).length, e.bytes, 0.002), `saved ${readFileSync(file).length}, expected ${e.bytes}`);
  assert.equal(pdfInfo(file, 'size test 1').encrypted, true);
  // 96 dots per inch: the page's own pictures, and the added one (640 x 420, shown 160 points wide)
  assert.deepEqual(pictures(file, 'size test 1')[1].map((p) => p.slice(0, 2)), [[633, 457], [373, 267], [213, 140]]);
  assert.deepEqual(await app(() => window.insysApp.doc.objs.map((l) => l.map((o) => o.id))), [['tx1'], ['im1'], []]);
  assert.match(execFileSync('pdftotext', ['-upw', 'size test 1', file, '-'], { encoding: 'utf8' }), /Typed before compressing/);
});

test('changing the settings quickly shows the size for the last choice only', async () => {
  await fresh('images.pdf');
  await dialog();
  await expected();
  const want = {};
  for (const name of ['light', 'strong']) { await s.page.check(`.dlg input[value="${name}"]`); want[name] = (await expected()).bytes; }
  await cancel();
  await fresh('images.pdf');
  await dialog();
  // no waiting between the choices
  await app(() => {
    const pick = (v) => { const r = document.querySelector(`.dlg input[value="${v}"]`); r.checked = true; r.dispatchEvent(new Event('input', { bubbles: true })); };
    pick('strong'); pick('maximum'); pick('light');
    const q = document.querySelector('.dlg input[name="quality"]');
    for (const v of [30, 55, 70, 42]) { q.value = String(v); q.dispatchEvent(new Event('input', { bubbles: true })); }
    const d = document.querySelector('.dlg select[name="dpi"]');
    d.value = '96'; d.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await level(), 'strong');
  // Not compared to the byte: this size was worked out a second time, and a saved file carries
  // the time it was written, whose digits pack to a byte or two more or less (measured over 400
  // different times: 31277 to 31281 bytes for this file). The other choices are far away.
  const shown = (await expected()).bytes;
  assert.ok(Math.abs(shown - want.strong) <= 16, `shown ${shown}, strong is ${want.strong}, light is ${want.light}`);
  assert.ok(Math.abs(want.light - want.strong) > 100000);
  // pressing Compress before the size is worked out does the work once and gives the same file
  await s.page.check('.dlg input[value="light"]');
  await s.page.click('.dlg button.primary');
  await idle();
  assert.ok(near((await output(s.page)).length, want.light, 0.002));
});

test('while it is being worked out, the size shown is a guess that ends close to the truth', async () => {
  await fresh('images.pdf');
  const r = await app(async () => {
    const { Compressor } = await import('./js/compress.js');
    const out = {};
    for (const level of ['balanced', 'maximum']) {
      const job = new Compressor(window.insysApp.doc.bytes, null);
      const steps = [];
      const res = await job.result(level, { onProgress: (p) => steps.push(p) });
      // asking again does not do the work again
      const again = await job.result(level);
      // and stopping gives nothing
      const stopped = await new Compressor(window.insysApp.doc.bytes, null).result(level, { alive: () => false });
      job.close();
      out[level] = { steps: steps.map((p) => [p.done, p.total, p.expected, p.text]), size: res.bytes.length, same: again === res, stopped };
    }
    return out;
  });
  for (const level of ['balanced', 'maximum']) {
    const { steps, size, same, stopped } = r[level];
    assert.equal(steps.length, level === 'maximum' ? 3 : 6);
    assert.deepEqual(steps.map((p) => p[0]), steps.map((_, i) => i + 1));
    assert.ok(steps.every((p) => p[1] === steps.length && /… \d+ of \d+$/.test(p[3])));
    const last = steps[steps.length - 1][2];
    assert.ok(Math.abs(last - size) < size * 0.05, `${level}: last guess ${last}, real ${size}`);
    assert.equal(same, true);
    assert.equal(stopped, null);
  }
});

test('how large a picture is shown is read correctly from the page', async () => {
  const r = await app(async () => {
    const { PDFDocument, PDFName } = await import('./vendor/pdf-lib.esm.min.js');
    const { pictureSizes, keepScale, scan } = await import('./js/placement.js');
    const jpg = await (async () => { const c = new OffscreenCanvas(8, 8); c.getContext('2d').fillRect(0, 0, 8, 8); return new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer()); })();
    /** A one-page document whose page and groups are written by hand. `forms` maps a name to { text, matrix, inside }. */
    const make = async (content, { forms = {}, unit = null, extraImage = false, split = null } = {}) => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([600, 800]);
      const im = await doc.embedJpg(jpg);
      await doc.flush();
      const ctx = doc.context;
      const xo = ctx.obj({ Im: im.ref });
      if (extraImage) { const other = await doc.embedJpg(jpg); await doc.flush(); xo.set(PDFName.of('Unused'), other.ref); }
      const made = {};
      for (const [name, f] of Object.entries(forms)) {
        const dict = { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 600, 800] };
        if (f.matrix) dict.Matrix = f.matrix;
        const stream = ctx.stream(f.text, dict);
        const ref = ctx.register(stream);
        made[name] = { ref, stream, f };
      }
      for (const [name, m] of Object.entries(made)) {
        const inner = ctx.obj({ Im: im.ref });
        for (const [n2, m2] of Object.entries(made)) inner.set(PDFName.of(n2), m2.ref);
        if (!m.f.noResources) m.stream.dict.set(PDFName.of('Resources'), ctx.obj({ XObject: inner }));
        xo.set(PDFName.of(name), m.ref);
      }
      page.node.set(PDFName.of('Resources'), ctx.obj({ XObject: xo }));
      const parts = split || [content];
      const refs = parts.map((t) => ctx.register(ctx.stream(t)));
      page.node.set(PDFName.of('Contents'), refs.length === 1 ? refs[0] : ctx.obj(refs));
      if (unit) page.node.set(PDFName.of('UserUnit'), ctx.obj(unit));
      const placed = pictureSizes(doc);
      const size = placed.sizes.get(im.ref.tag);
      return { size: size ? [Math.round(size.w * 100) / 100, Math.round(size.h * 100) / 100] : null, unsure: placed.unsure.has(im.ref.tag), known: placed.sizes.size, pageSide: placed.pageSide };
    };
    const out = {};
    out.plain = await make('q 200 0 0 100 50 50 cm /Im Do Q');
    out.nested = await make('q 2 0 0 2 0 0 cm q 100 0 0 50 10 10 cm /Im Do Q Q');
    out.turned = await make('q 0 150 -75 0 300 100 cm /Im Do Q');
    out.twice = await make('q 100 0 0 300 0 0 cm /Im Do Q q 250 0 0 40 0 400 cm /Im Do Q');
    out.restored = await make('q 10 0 0 10 0 0 cm Q q 100 0 0 80 0 0 cm /Im Do Q');
    out.unbalanced = await make('Q Q q 100 0 0 80 0 0 cm /Im Do Q');
    out.decoys = await make('BT /F1 12 Tf (a \\) 5 0 0 5 0 0 cm /Im Do \\\\) Tj <4142> Tj [(x) -20 (y)] TJ ET % 9 0 0 9 0 0 cm /Im Do\n/Span << /MCID 0 /X (cm) >> BDC EMC q 120.5 0 0 -60 0 .5 cm /Im Do Q');
    out.numbers = await make('q 1e3 0 0 1 0 0 cm /Im Do Q');
    out.signs = await make('q +100. 0 0 -.5 0 0 cm /Im Do Q');
    out.group = await make('q 2 0 0 2 0 0 cm /Fm Do Q', { forms: { Fm: { text: 'q 300 0 0 300 0 0 cm /Im Do Q', matrix: [0.5, 0, 0, 0.5, 20, 20] } } });
    out.groupInGroup = await make('q 3 0 0 3 0 0 cm /Outer Do Q', { forms: { Outer: { text: '0.5 0 0 0.5 0 0 cm /Inner Do' }, Inner: { text: 'q 100 0 0 40 0 0 cm /Im Do Q', matrix: [2, 0, 0, 2, 0, 0] } } });
    out.inherits = await make('q 2 0 0 2 0 0 cm /Fm Do Q', { forms: { Fm: { text: 'q 50 0 0 60 0 0 cm /Im Do Q', noResources: true } } });
    out.loop = await make('/A Do', { forms: { A: { text: 'q 70 0 0 70 0 0 cm /Im Do Q /B Do' }, B: { text: '/A Do' } } });
    out.inline = await make('BI /W 2 /H 2 /BPC 8 /CS /G ID \u0000EI\u0001 q 9 0 0 9 0 0 cm \nEI q 100 0 0 100 0 0 cm /Im Do Q');
    out.never = await make('q 100 0 0 100 0 0 cm Q', { extraImage: true });
    out.unit = await make('q 100 0 0 50 0 0 cm /Im Do Q', { unit: 2 });
    out.split = await make('', { split: ['q 100 0 0', '50 0 0 cm /Im', 'Do Q'] });
    out.badNumbers = await make('q 100 0 0 (x) 0 0 cm /Im Do Q');
    const placed = { sizes: new Map([['1 0 R', { w: 200, h: 100 }]]), unsure: new Set(), pageSide: 800 };
    out.scale = [keepScale(placed, '1 0 R', 1000, 500, 72), keepScale(placed, '1 0 R', 1000, 250, 72), keepScale(placed, '1 0 R', 100, 50, 300), keepScale(placed, '1 0 R', 1000, 500, 0), keepScale(placed, '2 0 R', 1600, 400, 72)];
    placed.unsure.add('1 0 R');
    out.scaleUnsure = keepScale(placed, '1 0 R', 1000, 500, 72);
    out.scan = scan(new TextEncoder().encode('q 1 0 0 1 5 5 cm /A#20B Do Q'));
    return out;
  });
  assert.deepEqual(r.plain, { size: [200, 100], unsure: false, known: 1, pageSide: 800 });
  assert.deepEqual(r.nested.size, [200, 100]);
  assert.deepEqual(r.turned.size, [150, 75]);
  assert.deepEqual(r.twice.size, [250, 300], 'the largest width and the largest height it is shown at');
  assert.deepEqual(r.restored.size, [100, 80]);
  assert.deepEqual(r.unbalanced.size, [100, 80]);
  assert.deepEqual([r.decoys.size, r.decoys.unsure], [[120.5, 60], false], 'text, comments and tags that look like instructions are not followed');
  assert.equal(r.numbers.unsure, true, '"1e3" is not a PDF number, so the instruction with it is not trusted');
  assert.deepEqual([r.signs.size, r.signs.unsure], [[100, 0.5], false]);
  assert.deepEqual(r.group.size, [300, 300]);
  assert.deepEqual(r.groupInGroup.size, [300, 120]);
  assert.deepEqual(r.inherits.size, [100, 120]);
  assert.deepEqual(r.loop.size, [70, 70], 'a group that draws itself ends');
  assert.equal(r.inline.unsure, true, 'after a picture written among the instructions, sizes are not trusted');
  assert.deepEqual([r.never.size, r.never.known], [null, 0]);
  assert.deepEqual([r.unit.size, r.unit.pageSide], [[200, 100], 1600]);
  assert.deepEqual(r.split.size, [100, 50]);
  assert.equal(r.badNumbers.unsure, true);
  // 1000 x 500 pixels shown at 200 x 100 points (2.8 x 1.4 inches)
  assert.deepEqual(r.scale.map((v) => Math.round(v * 1000) / 1000), [0.2, 0.4, 1, 1, 0.5]);
  assert.equal(r.scaleUnsure, 0.8, 'a picture whose size is not certain is taken to fill the page');
  assert.deepEqual(r.scan, { ops: [['q'], ['cm', 1, 0, 0, 1, 5, 5], ['Do', 'A#20B'], ['Q']], unsure: false });
});

test('a picture shown small shrinks more than the same picture shown large, and one whose size is unknown is kept safe', async () => {
  const made = await app(async () => {
    const { PDFDocument, PDFName } = await import('./vendor/pdf-lib.esm.min.js');
    const photo = async (seed) => {
      const c = new OffscreenCanvas(2000, 1500);
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, 2000, 1500);
      grad.addColorStop(0, `hsl(${seed * 70}, 70%, 55%)`); grad.addColorStop(1, `hsl(${seed * 70 + 150}, 70%, 35%)`);
      g.fillStyle = grad; g.fillRect(0, 0, 2000, 1500);
      let x = seed + 1;
      for (let i = 0; i < 6000; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; g.fillStyle = `rgba(${x & 255},${(x >> 8) & 255},${(x >> 16) & 255},0.5)`; g.fillRect(x % 2000, (x >> 11) % 1500, 14, 14); }
      return new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 })).arrayBuffer());
    };
    const doc = await PDFDocument.create();
    const [small, large, both, hidden] = [await doc.embedJpg(await photo(0)), await doc.embedJpg(await photo(1)), await doc.embedJpg(await photo(2)), await doc.embedJpg(await photo(3))];
    const p1 = doc.addPage([595, 842]);
    p1.drawImage(small, { x: 50, y: 700, width: 72, height: 54 });      // one inch wide
    p1.drawImage(large, { x: 0, y: 100, width: 595, height: 446 });     // the full width of the page
    p1.drawImage(both, { x: 200, y: 700, width: 72, height: 54 });
    const p2 = doc.addPage([595, 842]);
    p2.drawImage(both, { x: 50, y: 300, width: 432, height: 324 });     // the same picture again, six inches wide
    // a picture that only an annotation's appearance uses: no page instruction places it
    await doc.flush();
    const ctx = doc.context;
    const ap = ctx.register(ctx.stream('q 300 0 0 225 0 0 cm /Im Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 225], Resources: { XObject: { Im: hidden.ref } } }));
    const annot = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [50, 20, 350, 245], AP: { N: ap }, F: 4 }));
    p2.node.set(PDFName.of('Annots'), ctx.obj([annot]));
    const bytes = await doc.save({ useObjectStreams: false });
    let str = '';
    for (let i = 0; i < bytes.length; i += 0x8000) str += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(str);
  });
  const src = Buffer.from(made, 'base64');
  writeOut('compress-placed-source.pdf', src);
  await fresh('placed.pdf', src);
  await dialog();
  await setDpi(150);
  const e = await expected();
  await compress();
  const file = await save('compress-placed.pdf');
  assert.ok(near(readFileSync(file).length, e.bytes, 0.002), `saved ${readFileSync(file).length}, expected ${e.bytes}`);
  const got = pictures(file).map((pg) => pg.map((p) => p.slice(0, 2)));
  // page 1: full width (8.26 in) keeps 1240 px; one inch keeps 150 px; the one also shown six inches wide keeps 900
  assert.deepEqual(got[0], [[1240, 930], [900, 675], [150, 113]]);
  // page 2 holds the shared picture; the annotation's picture, placed by no page, is treated as filling a page (11.7 in)
  assert.deepEqual(got[1], [[900, 675]]);
  const hidden = JSON.parse(py(`
import sys, json
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
im = r.pages[1]['/Annots'][0].get_object()['/AP']['/N']['/Resources']['/XObject']['/Im'].get_object()
print(json.dumps([int(im['/Width']), int(im['/Height'])]))`, file));
  assert.deepEqual(hidden, [1754, 1316]);
  // and the pages still look as they did
  const diff = JSON.parse(py(`
import sys, json
import pypdfium2 as pdfium
from PIL import ImageChops, ImageStat
A, B = pdfium.PdfDocument(sys.argv[1]), pdfium.PdfDocument(sys.argv[2])
out = []
for i in range(len(A)):
    x = A[i].render(scale=1).to_pil().convert("RGB"); y = B[i].render(scale=1).to_pil().convert("RGB")
    out.append(round(sum(ImageStat.Stat(ImageChops.difference(x, y)).mean) / 3, 2))
print(json.dumps(out))`, writeOut('compress-placed-source.pdf', src), file));
  assert.ok(Math.max(...diff) < 6, `pages look the same: ${diff}`);
});

test('poppler agrees about how large every picture is shown', async () => {
  // an added picture, turned and stretched, saved by the app itself (it lives in the editable layer)
  await fresh('mixed.pdf');
  await app(async (b64) => {
    const a = window.insysApp;
    const data = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const had = new Set(a.doc.assets.keys());
    await a.addImageBytes(data);
    a.overlay.pending = null;
    const asset = [...a.doc.assets.keys()].find((k) => !had.has(k));
    a.commit('test', () => {
      a.doc.objs[0].push({ id: 'im1', type: 'image', asset, x: 100, y: 100, w: 200, h: 90, opacity: 1, rot: 90 });
      a.doc.objs[0].push({ id: 'im2', type: 'image', asset, x: 320, y: 400, w: 64, h: 42, opacity: 0.8 });
    });
  }, fixture('photo.jpg').toString('base64'));
  const own = await save('compress-layer-pictures.pdf');
  const files = [...readdirSync(fixtures).filter((f) => f.endsWith('.pdf')).map((f) => join(fixtures, f)), own,
    ...['compress-placed-source.pdf', 'compress-placed.pdf', 'compress-expected.pdf', 'compress-150dpi.pdf', 'compress-pages-200.pdf'].map((f) => join(outDir, f))];
  let compared = 0;
  const missing = [];
  for (const file of files) {
    let list;
    try { list = execFileSync('pdfimages', ['-list', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { continue; } // protected files
    // per picture object: its pixels, and the lowest dots per inch poppler saw it shown at
    const theirs = new Map();
    for (const c of list.split('\n').slice(2).filter(Boolean).map((l) => l.trim().split(/\s+/))) {
      if (c[2] !== 'image' || !Number(c[10])) continue;
      const was = theirs.get(Number(c[10])) || { x: Infinity, y: Infinity, w: Number(c[3]), h: Number(c[4]) };
      theirs.set(Number(c[10]), { ...was, x: Math.min(was.x, Number(c[12])), y: Math.min(was.y, Number(c[13])) });
    }
    if (!theirs.size) continue;
    const ours = new Map(await app(async (b64) => {
      const { load } = await import('./js/pdfops.js');
      const { pictureSizes } = await import('./js/placement.js');
      const placed = pictureSizes(await load(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), null));
      return [...placed.sizes].map(([tag, v]) => [Number(tag.split(' ')[0]), v]);
    }, readFileSync(file).toString('base64')));
    for (const [obj, t] of theirs) {
      const o = ours.get(obj);
      if (!o) { missing.push(`${basename(file)}:${obj}`); continue; }
      const x = t.w / (o.w / 72), y = t.h / (o.h / 72);
      assert.ok(Math.abs(x - t.x) <= Math.max(1.5, t.x * 0.02) && Math.abs(y - t.y) <= Math.max(1.5, t.y * 0.02), `${basename(file)} object ${obj}: poppler ${t.x} x ${t.y} dpi, the app ${Math.round(x)} x ${Math.round(y)}`);
      compared++;
    }
  }
  assert.ok(compared >= 25, `pictures compared: ${compared}`);
  // the one picture only an annotation shows: poppler follows annotations, the app plays safe there
  assert.deepEqual(missing.map((m) => m.split(':')[0]), ['compress-placed-source.pdf', 'compress-placed.pdf']);
});

test('cancelling leaves the document alone, and the dialog can be opened again', async () => {
  await fresh('images.pdf');
  await dialog();
  await s.page.check('.dlg input[value="strong"]');
  await cancel();
  assert.equal(await app(() => window.insysApp.doc.dirty), false);
  assert.equal((await output(s.page)).length, fixture('images.pdf').length);
  await dialog();
  assert.equal(await level(), 'balanced');
  assert.equal((await expected()).state, 'done');
  await cancel();
});

test('the expected size stays in view in a short window, in both themes', async () => {
  await fresh('images.pdf');
  const size = s.page.viewportSize();
  try {
    await s.page.setViewportSize({ width: 1000, height: 520 });
    for (const theme of ['theme-light', 'theme-dark']) {
      await app((t) => window.insysApp.run(t), theme);
      await dialog();
      await expected();
      const box = await s.page.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
        const est = document.querySelector('.dlg .estimate');
        const cs = getComputedStyle(est);
        return { est: r(est), buttons: r(document.querySelector('.dlg .buttons')), content: r(document.querySelector('.dlg .content')), bg: cs.backgroundColor, h: innerHeight, scrolls: document.querySelector('.dlg .content').scrollHeight > document.querySelector('.dlg .content').clientHeight };
      });
      assert.equal(box.scrolls, true, 'the window is short enough for the choices to scroll');
      assert.ok(box.est.bottom <= box.buttons.top + 1 && box.est.top >= box.content.top && box.buttons.bottom <= box.h, JSON.stringify(box));
      assert.notEqual(box.bg, 'rgba(0, 0, 0, 0)', 'the choices do not show through it');
      await cancel();
    }
  } finally {
    await app(() => window.insysApp.run('theme-light'));
    await s.page.setViewportSize(size);
  }
});

test('no errors were logged', () => { assert.deepEqual(s.errors, []); });
