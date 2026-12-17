// What a user adds to a PDF must stay editable after the file is saved, closed and opened again,
// here or in another copy of the app. Manu, 2026-12-17: underlines and strikethroughs could be
// changed after a save, typed text could not ("locked away after one save"); everything except
// redaction must be editable in a different copy of InSys PDF Editor.
//
// Every test saves a file, opens it in a fresh copy of the app (its own browser context: nothing
// is shared with the copy that saved it) and works on what comes back. Files are checked with
// other PDF software (pypdf, pdfium, poppler), not with the app's own reader.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, shutdown, open, fixture, fixtures, output, writeOut, outDir, pdfText, pdfInfo, pdfFonts, pixelAt, drag, clickAt, objs, py } from './helpers.mjs';

const copies = [];
const errors = [];
/** A fresh copy of the app. `init` runs in the page before the app starts (to set which fonts the "computer" has). */
async function copy(init = null) {
  const c = await launch();
  let page = c.page;
  if (init) {
    await c.context.addInitScript(init);
    page = await c.context.newPage();
    page.on('pageerror', (e) => c.errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') c.errors.push(`console: ${m.text()}`); });
    await page.goto(c.page.url());
    await page.waitForFunction(() => document.body.dataset.ready === '1');
  }
  const it = {
    page, errors: c.errors,
    app: (fn, arg) => page.evaluate(fn, arg),
    open: async (buf, name = 'doc.pdf') => {
      await page.evaluate(() => { for (const d of window.insysApp.docs) d.dirty = false; });
      const ok = await open(page, buf, name);
      await page.selectOption('#zoomSelect', '1');
      await page.waitForTimeout(150);
      return ok;
    },
    save: async (name) => writeOut(name, await output(page)),
    objs: (i = 0) => objs(page, i),
    idle: () => page.waitForFunction(() => document.getElementById('busy').hidden && !document.querySelector('#dialogs .backdrop')),
    close: async () => { errors.push(...c.errors); await c.close(); },
  };
  copies.push(it);
  return it;
}
after(async () => { for (const c of copies) await c.close().catch(() => {}); await shutdown(); });

/** Add objects to a page as the tools would. */
const put = (c, pageIndex, list) => c.app(({ pageIndex, list }) => {
  const a = window.insysApp;
  a.commit('test', () => { a.doc.objs[pageIndex].push(...list); });
}, { pageIndex, list });
/** Change one object, as a move or an option change would. */
const change = (c, pageIndex, id, fields) => c.app(({ pageIndex, id, fields }) => {
  const a = window.insysApp;
  a.commit('test', () => { Object.assign(a.doc.objs[pageIndex].find((o) => o.id === id), fields); });
}, { pageIndex, id, fields });
const remove = (c, pageIndex, id) => c.app(({ pageIndex, id }) => {
  const a = window.insysApp;
  a.commit('test', () => { const l = a.doc.objs[pageIndex]; l.splice(l.findIndex((o) => o.id === id), 1); });
}, { pageIndex, id });
/** A picture in the document's store, as Add picture makes it. Returns its id. */
const addPicture = (c, bytes) => c.app(async (b64) => {
  const data = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const a = window.insysApp;
  const before = new Set(a.doc.assets.keys());
  await a.addImageBytes(data);
  a.overlay.pending = null;
  return [...a.doc.assets.keys()].find((k) => !before.has(k));
}, Buffer.from(bytes).toString('base64'));

/** What the file holds, read with pypdf: per page the content streams, the stored items and their drawings. */
const look = (file, password = '') => JSON.parse(py(`
import sys, json, hashlib, logging
logging.disable(logging.CRITICAL)
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
if r.is_encrypted: r.decrypt(sys.argv[2])
out = {"pages": [], "objects": 0, "images": 0, "size": 0}
for p in r.pages:
    c = p.get("/Contents")
    c = c.get_object() if c is not None else []
    res = p.get("/Resources")
    xo = (res.get_object().get("/XObject") if res else None)
    entry = {"contents": len(c) if isinstance(c, list) else 1, "layer": None, "names": sorted(xo.get_object().keys()) if xo else []}
    pi = p.get("/PieceInfo")
    mine = pi.get_object().get("/InSysPDFEditor") if pi else None
    if mine:
        pr = mine["/Private"]
        data = json.loads(pr["/Data"].get_object().get_data().decode("utf-8"))
        entry["layer"] = {"drawn": "/Layer" in pr, "objs": data["objs"], "sigs": data["sigs"], "assets": data["assets"],
            "forms": [{"sig": str(f.get_object()["/InSys_Sig"])[1:], "num": f.idnum, "md5": hashlib.md5(f.get_object().get_data()).hexdigest()} for f in pr["/Forms"]]}
    out["pages"].append(entry)
for i in range(1, int(r.trailer["/Size"])):
    try: o = r.get_object(i)
    except Exception: continue
    if o is None or type(o).__name__ == "NullObject": continue
    out["objects"] += 1
    if hasattr(o, "get") and o.get("/Subtype") == "/Image": out["images"] += 1
print(json.dumps(out))
`, file, password));

/**
 * In how many places a piece of text can still be found in a file: in any object's data, as plain
 * text or written out in hexadecimal (which is how the standard fonts' text is stored), and in
 * the raw bytes of the file.
 */
const traces = (file, needle, password = '') => Number(py(`
import sys, logging
logging.disable(logging.CRITICAL)
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
if r.is_encrypted: r.decrypt(sys.argv[3])
needle = sys.argv[2]
forms = [needle.encode("utf-8"), needle.encode("latin1", "ignore").hex().encode(), needle.encode("latin1", "ignore").hex().upper().encode(), needle.encode("utf-16-be")]
raw = open(sys.argv[1], "rb").read()
n = sum(1 for f in forms if f in raw)
for i in range(1, int(r.trailer["/Size"])):
    try: o = r.get_object(i)
    except Exception: continue
    data = b""
    try:
        if hasattr(o, "get_data"): data = o.get_data()
    except Exception: data = b""
    blob = data + repr(o).encode("utf-8", "ignore")
    if any(f in blob for f in forms): n += 1
print(n)
`, file, needle, password));

const count = (text, re) => (text.match(re) || []).length;
const isWhite = (c) => c[0] > 245 && c[1] > 245 && c[2] > 245;
const sigOf = (info, pageIndex, id) => { const l = info.pages[pageIndex].layer; const k = l.objs.findIndex((o) => o.id === id); return k < 0 ? null : l.forms[k]; };

const EVERYTHING = (png, jpg) => [
  { id: 'tx1', type: 'text', x: 320, y: 500, text: 'Kept editable 4711\nsecond line', size: 14, font: 'sans', bold: false, italic: false, color: '#112233' },
  { id: 'tx2', type: 'text', x: 320, y: 560, text: 'Roboto καλημέρα', size: 16, font: 'g:roboto', bold: true, italic: false, color: '#000000' },
  { id: 'tx3', type: 'text', x: 320, y: 600, text: 'turned text', size: 12, font: 'serif', bold: false, italic: true, color: '#aa0000', rot: 90 },
  { id: 're1', type: 'rect', x: 320, y: 100, w: 100, h: 40, stroke: '#d32f2f', width: 2, fill: null, opacity: 0.5 },
  { id: 'el1', type: 'ellipse', x: 440, y: 100, w: 100, h: 40, stroke: '#d32f2f', width: 2, fill: '#ffee00', opacity: 1 },
  { id: 'li1', type: 'line', x1: 320, y1: 170, x2: 420, y2: 190, stroke: '#000000', width: 2, opacity: 1 },
  { id: 'ar1', type: 'arrow', x1: 440, y1: 170, x2: 540, y2: 190, stroke: '#000000', width: 2, opacity: 1 },
  { id: 'in1', type: 'ink', points: [[320, 220], [330, 230], [340, 225], [360, 240], [380, 221]], stroke: '#1a4fd6', width: 2, opacity: 1 },
  { id: 'im1', type: 'image', asset: png, x: 320, y: 260, w: 80, h: 60, opacity: 1 },
  { id: 'im2', type: 'image', asset: jpg, x: 440, y: 260, w: 90, h: 60, opacity: 0.7, rot: 90 },
  { id: 'wh1', type: 'whiteout', x: 72, y: 30, w: 200, h: 30, fill: '#ffffff' },
];

let saved1; // the file the first test saves; later tests start from it

test('every kind of added item comes back as an editable object in another copy of the app', async () => {
  const a = await copy();
  await a.open(fixture('basic.pdf'));
  const png = await addPicture(a, fixture('stamp.png'));
  const jpg = await addPicture(a, fixture('photo.jpg'));
  await put(a, 0, EVERYTHING(png, jpg));
  // and one typed with the real Text tool and one drawn with the real Rectangle tool, on page 2
  await a.page.click('#toolbar [data-tool="text"]');
  await a.page.evaluate(() => { window.insysApp.viewer.currentPageNumber = 2; });
  await a.page.waitForTimeout(200);
  await clickAt(a.page, 2, 320, 520);
  await a.page.waitForSelector('textarea.textEditor');
  await a.page.keyboard.type('Typed by hand 0815');
  await a.page.keyboard.press('Escape');
  await a.page.click('#toolbar [data-tool="rect"]');
  await drag(a.page, 2, 320, 560, 420, 600);
  const before = [await a.objs(0), await a.objs(1)];
  assert.equal(before[0].length, 11);
  assert.equal(before[1].length, 2);
  saved1 = await a.save('reopen-1.pdf');

  // other software sees ordinary page content
  const t = pdfText(saved1, 0);
  assert.match(t, /Kept editable 4711/);
  assert.match(t, /second line/);
  assert.match(t, /καλημέρα/);
  assert.match(pdfText(saved1, 1), /Typed by hand 0815/);
  assert.match(execFileSync('pdftotext', [saved1, '-'], { encoding: 'utf8' }), /Kept editable 4711/);
  assert.ok(!isWhite(pixelAt(saved1, 0, 445, 105, 90, 30)), 'the filled ellipse is drawn');
  assert.ok(isWhite(pixelAt(saved1, 0, 80, 35, 180, 20)), 'the whiteout covers the heading');

  const b = await copy();
  assert.equal(await b.open(readFileSync(saved1), 'reopen-1.pdf'), true);
  assert.deepEqual([await b.objs(0), await b.objs(1)], before, 'the same objects, with every property');
  assert.equal(await b.app(() => window.insysApp.doc.dirty), false, 'opening changes nothing');
  assert.equal(await b.page.locator('.page[data-page-number="1"] .objLayer .obj').count(), 11, 'all shown as objects on the page');
  // and on the small picture of the page in the sidebar, which would otherwise show the page without them
  await b.page.waitForSelector('#thumbs .thumb:nth-child(1) svg.thumbObjs', { state: 'attached', timeout: 15000 });
  assert.equal(await b.page.locator('#thumbs .thumb:nth-child(1) svg.thumbObjs > *').count(), 11);
  assert.equal(await b.page.locator('#thumbs .thumb:nth-child(3) svg.thumbObjs').count(), 0);
  // the page under them no longer has them drawn in: nothing is shown twice
  const baseText = await b.app(async () => { const p = await window.insysApp.doc.pdf.getPage(1); return (await p.getTextContent()).items.map((i) => i.str).join(' '); });
  assert.doesNotMatch(baseText, /Kept editable/);
  assert.match(baseText, /Page 1 heading/);
  // pictures came back as pictures the app can show
  const pics = await b.app(async () => {
    const out = [];
    for (const x of window.insysApp.doc.assets.values()) { const bmp = await createImageBitmap(new Blob([x.bytes])); out.push([x.w, x.h, bmp.width, bmp.height, x.bytes[0]]); }
    return out;
  });
  assert.equal(pics.length, 2);
  for (const [w, h, bw, bh] of pics) assert.deepEqual([w, h], [bw, bh]);
  assert.ok(pics.some((x) => x[4] === 0x89) && pics.some((x) => x[4] === 0xff), 'the PNG is a PNG again and the JPEG a JPEG');

  // saving again without touching anything writes the same items with the very same drawings
  const again = await b.save('reopen-1-again.pdf');
  const i1 = look(saved1), i2 = look(again);
  assert.deepEqual(i2.pages[0].layer.forms.map((f) => [f.sig, f.md5]), i1.pages[0].layer.forms.map((f) => [f.sig, f.md5]));
  assert.deepEqual(i2.pages[0].layer.objs, i1.pages[0].layer.objs);
  assert.equal(i2.pages[0].contents, i1.pages[0].contents, 'the page did not gain content streams');
  assert.equal(i2.objects, i1.objects, 'the file did not gain objects');
  assert.equal(i2.images, i1.images);
  for (const [x, y, w, h] of [[320, 500, 150, 40], [320, 100, 220, 40], [320, 260, 210, 80], [72, 30, 200, 30]]) {
    assert.deepEqual(pixelAt(again, 0, x, y, w, h), pixelAt(saved1, 0, x, y, w, h), `looks the same at ${x},${y}`);
  }
  assert.equal(count(pdfText(again, 0), /Kept editable 4711/g), 1, 'the text is in the file once, not twice');
  await a.close();
  await b.close();
});

test('text saved earlier can be retyped in another copy, and the old words leave the file', async () => {
  const b = await copy();
  await b.open(readFileSync(saved1), 'reopen-1.pdf');
  const o = (await b.objs(0)).find((x) => x.id === 'tx1');
  // double-click the text and type, as a person would
  await b.page.click('#toolbar [data-tool="select"]');
  await clickAt(b.page, 1, o.x + 10, o.y + 6, { clickCount: 2 });
  await b.page.waitForSelector('textarea.textEditor');
  await b.page.keyboard.press('Control+A');
  await b.page.keyboard.type('Rewritten 9001');
  await b.page.keyboard.press('Escape');
  assert.equal((await b.objs(0)).find((x) => x.id === 'tx1').text, 'Rewritten 9001');
  const file = await b.save('reopen-2-retyped.pdf');
  const t = pdfText(file, 0);
  assert.match(t, /Rewritten 9001/);
  assert.doesNotMatch(t, /Kept editable/);
  assert.equal(traces(file, 'Kept editable 4711'), 0, 'the old words are nowhere in the file');
  assert.ok(traces(saved1, 'Kept editable 4711') > 0, 'the check itself finds them in the earlier file');
  assert.ok(isWhite(pixelAt(file, 0, o.x + 120, o.y + 18, 60, 12)), 'the second line is gone from the page');
  // everything that was not touched kept its drawing, byte for byte
  const i1 = look(saved1), i2 = look(file);
  for (const id of ['tx2', 'tx3', 're1', 'el1', 'li1', 'ar1', 'in1', 'im1', 'im2', 'wh1']) assert.deepEqual([sigOf(i2, 0, id).sig, sigOf(i2, 0, id).md5], [sigOf(i1, 0, id).sig, sigOf(i1, 0, id).md5], id);
  assert.notEqual(sigOf(i2, 0, 'tx1').sig, sigOf(i1, 0, 'tx1').sig);
  // one more object at most: the retyped text names its (standard) font afresh, the old name is still used on page 2
  assert.ok(i2.objects <= i1.objects + 1, `the old drawing was replaced, not added to: ${i1.objects} then ${i2.objects}`);

  // and a third copy sees the new text, and can change it again
  const c = await copy();
  await c.open(readFileSync(file), 'reopen-2-retyped.pdf');
  assert.equal((await c.objs(0)).find((x) => x.id === 'tx1').text, 'Rewritten 9001');
  await change(c, 0, 'tx1', { text: 'Third time 3003', color: '#0000ff', size: 20 });
  const file3 = await c.save('reopen-2-third.pdf');
  assert.match(pdfText(file3, 0), /Third time 3003/);
  assert.equal(traces(file3, 'Rewritten 9001'), 0);
  const px = pixelAt(file3, 0, o.x, o.y + 4, 120, 16);
  assert.ok(px[2] > px[0] + 5, `the new colour is used, got ${px}`);
  await b.close();
  await c.close();
});

test('shapes and pictures saved earlier can be moved, restyled and deleted with the mouse and keyboard', async () => {
  const b = await copy();
  await b.open(readFileSync(saved1), 'reopen-1.pdf');
  await b.page.click('#toolbar [data-tool="select"]');
  // drag the filled ellipse 100 points down
  await drag(b.page, 1, 490, 120, 490, 220);
  const el = (await b.objs(0)).find((x) => x.id === 'el1');
  assert.ok(Math.abs(el.y - 200) < 3, `moved to y ${el.y}`);
  // select the rectangle by its edge and delete it with the keyboard
  await clickAt(b.page, 1, 321, 120);
  assert.equal(await b.app(() => window.insysApp.sel && window.insysApp.sel.id), 're1');
  await b.page.keyboard.press('Delete');
  assert.ok(!(await b.objs(0)).some((x) => x.id === 're1'));
  // remove the photo
  await remove(b, 0, 'im2');
  const file = await b.save('reopen-3-moved.pdf');
  assert.ok(isWhite(pixelAt(file, 0, 450, 110, 80, 20)), 'the ellipse left its old place');
  assert.ok(!isWhite(pixelAt(file, 0, 450, 210, 80, 20)), 'and is drawn at its new place');
  assert.ok(!isWhite(pixelAt(saved1, 0, 350, 99, 40, 2)) && isWhite(pixelAt(file, 0, 350, 99, 40, 2)), 'the rectangle is gone');
  const i1 = look(saved1), i2 = look(file);
  assert.equal(i2.images, i1.images - 1, 'the photo itself left the file, not just its place on the page');
  assert.ok(readFileSync(file).length < readFileSync(saved1).length - 1000, 'and the file is smaller for it');
  assert.equal(i2.pages[0].layer.objs.length, 9);
  // undo in this copy brings the photo and the rectangle back, as they were
  await b.app(() => window.insysApp.run('undo'));
  await b.app(() => window.insysApp.run('undo'));
  const back = await b.save('reopen-3-undone.pdf');
  const i3 = look(back);
  assert.deepEqual([sigOf(i3, 0, 'im2').md5, sigOf(i3, 0, 're1').md5], [sigOf(i1, 0, 'im2').md5, sigOf(i1, 0, 're1').md5]);
  assert.equal(i3.images, i1.images);
  await b.close();
});

test('ten rounds of open, change and save keep one copy of everything and do not grow the file', async () => {
  let file = saved1;
  const first = look(saved1);
  const sizes = [readFileSync(saved1).length];
  const objects = [];
  for (let round = 1; round <= 10; round++) {
    const c = await copy();
    await c.open(readFileSync(file), `round-${round}.pdf`);
    assert.equal((await c.objs(0)).length, 11, `round ${round}: all eleven items came back`);
    await change(c, 0, 'tx1', { x: 320 + round, text: `Kept editable round ${round}` });
    await change(c, 0, 'el1', { y: 100 + round });
    file = await c.save(`reopen-4-round-${round}.pdf`);
    sizes.push(readFileSync(file).length);
    objects.push(look(file).objects);
    await c.close();
  }
  const last = look(file);
  assert.equal(last.pages[0].contents, first.pages[0].contents, 'still the same number of content streams on the page');
  assert.ok(objects[0] <= first.objects + 1 && objects.every((n) => n === objects[0]), `the number of objects in the file stays put: ${first.objects}, then ${objects.join(', ')}`);
  assert.equal(last.images, first.images);
  assert.ok(Math.abs(sizes.at(-1) - sizes[0]) < sizes[0] * 0.02, `file size stays put: ${sizes.join(', ')}`);
  const t = pdfText(file, 0);
  assert.equal(count(t, /Kept editable round 10/g), 1);
  assert.doesNotMatch(t, /round 9\b/);
  assert.equal(traces(file, 'Kept editable round 9'), 0);
  // what nobody touched in ten rounds is still the drawing from the very first save
  for (const id of ['tx2', 'tx3', 'im1', 'im2', 'in1']) assert.equal(sigOf(last, 0, id).md5, sigOf(first, 0, id).md5, id);
  assert.equal(pdfInfo(file).pages, 5);
});

test('items stay with their page, and editable, through moving, rotating, deleting and adding pages', async () => {
  const b = await copy();
  await b.open(readFileSync(saved1), 'reopen-1.pdf');
  const i1 = look(saved1);
  await b.app(() => window.insysApp.movePages([0], 3)); // page 1 becomes page 3
  await b.idle();
  await b.app(async () => { const a = window.insysApp; a.selPages = new Set([0]); await a.run('rotate-right'); }); // the old page 2 is turned
  await b.idle();
  await b.app(async () => { const a = window.insysApp; a.selPages = new Set([4]); a.viewer.currentPageNumber = 5; await a.run('insert-blank'); });
  await b.idle();
  assert.equal(await b.app(() => window.insysApp.doc.pdf.numPages), 6);
  assert.deepEqual(await b.app(() => window.insysApp.doc.objs.map((l) => l.length)), [2, 0, 11, 0, 0, 0]);
  const file = await b.save('reopen-5-pages.pdf');
  const info = look(file);
  assert.deepEqual(info.pages.map((p) => (p.layer ? p.layer.objs.length : 0)), [2, 0, 11, 0, 0, 0]);
  // the moved page kept its drawings; the turned page had to draw its items again
  assert.deepEqual(info.pages[2].layer.forms.map((f) => f.md5), i1.pages[0].layer.forms.map((f) => f.md5));
  assert.notDeepEqual(info.pages[0].layer.sigs, i1.pages[1].layer.sigs);
  assert.match(pdfText(file, 2), /Kept editable 4711/);
  assert.match(pdfText(file, 0), /Typed by hand 0815/);
  const c = await copy();
  await c.open(readFileSync(file), 'reopen-5-pages.pdf');
  assert.deepEqual(await c.app(() => window.insysApp.doc.objs.map((l) => l.length)), [2, 0, 11, 0, 0, 0]);
  assert.equal((await c.objs(0)).find((x) => x.type === 'text').rot, 90, 'the typed text turned with its page');
  // delete the page with eleven items: they, and their pictures, leave the file with it
  await c.app(() => { const a = window.insysApp; a.selPages = new Set([2]); });
  await c.app(() => window.insysApp.structural('Deleting…', async (bytes, pw) => {
    const ops = await import('./js/pdfops.js');
    const d = window.insysApp.doc;
    const order = [0, 1, 3, 4, 5];
    return { bytes: await ops.reorderPages(bytes, pw, order), objs: order.map((i) => d.objs[i]) };
  }));
  await c.idle();
  const smaller = await c.save('reopen-5-deleted.pdf');
  const i3 = look(smaller);
  assert.equal(i3.images, 0);
  assert.equal(traces(smaller, 'Kept editable 4711'), 0);
  assert.deepEqual(i3.pages.map((p) => (p.layer ? p.layer.objs.length : 0)), [2, 0, 0, 0, 0]);
  await b.close();
  await c.close();
});

test('pages extracted or split off into new files keep their items editable', async () => {
  const b = await copy();
  await b.open(readFileSync(saved1), 'reopen-1.pdf');
  const parts = await b.app(async () => {
    const ops = await import('./js/pdfops.js');
    const full = await window.insysApp.buildOutput({ security: null });
    const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
    const extracted = await ops.reorderPages(full, null, [1, 0]);       // what Extract pages does
    const split = await ops.splitDoc(full, null, [[0], [1, 2], [3, 4]]); // what Split does
    return [extracted, ...split].map(toB64);
  });
  const files = parts.map((b64, i) => writeOut(`reopen-6-part${i}.pdf`, Buffer.from(b64, 'base64')));
  const want = [[2, 11], [11], [2, 0], [0, 0]];
  for (let i = 0; i < files.length; i++) {
    const c = await copy();
    await c.open(readFileSync(files[i]), `part${i}.pdf`);
    assert.deepEqual(await c.app(() => window.insysApp.doc.objs.map((l) => l.length)), want[i], `part ${i}`);
    if (i === 1) {
      await change(c, 0, 'tx1', { text: 'Edited in the split file' });
      const out = await c.save('reopen-6-part1-edited.pdf');
      assert.match(pdfText(out, 0), /Edited in the split file/);
      assert.equal(traces(out, 'Kept editable 4711'), 0);
      assert.equal(look(out).images, look(saved1).images, 'both pictures came along');
    }
    await c.close();
  }
  await b.close();
});

test('pages inserted from a PDF this app saved bring their items along, editable, even from the same document', async () => {
  const b = await copy();
  await b.open(readFileSync(saved1), 'reopen-1.pdf');
  // insert the saved file into itself after page 1: every id in it is already in use here
  await b.app(async (b64) => {
    const ops = await import('./js/pdfops.js');
    const data = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    await window.insysApp.insertAt(1, (bytes, pw) => ops.insertSources(bytes, pw, 1, [{ name: 'again.pdf', data }]), 'Adding pages…');
  }, readFileSync(saved1).toString('base64'));
  await b.idle();
  const counts = await b.app(() => window.insysApp.doc.objs.map((l) => l.length));
  assert.deepEqual(counts, [11, 11, 2, 0, 0, 0, 2, 0, 0, 0]);
  const ids = await b.app(() => window.insysApp.doc.objs.flat().map((o) => o.id));
  assert.equal(new Set(ids).size, ids.length, 'every object has an id of its own');
  assert.equal(await b.app(() => window.insysApp.doc.assets.size), 2, 'the same two pictures are not stored twice');
  const file = await b.save('reopen-7-inserted.pdf');
  assert.equal(count(pdfText(file), /Kept editable 4711/g), 2, 'once on each of the two pages, not more');
  const c = await copy();
  await c.open(readFileSync(file), 'reopen-7-inserted.pdf');
  assert.deepEqual(await c.app(() => window.insysApp.doc.objs.map((l) => l.length)), counts);
  // undo of the insert takes the pages and their items away again
  await b.app(() => window.insysApp.run('undo'));
  await b.idle();
  assert.deepEqual(await b.app(() => window.insysApp.doc.objs.map((l) => l.length)), [11, 2, 0, 0, 0]);
  await b.close();
  await c.close();
});

test('comments and added items come back together, and neither is doubled', async () => {
  const a = await copy();
  await a.open(fixture('basic.pdf'));
  await put(a, 0, [
    { id: 'hl1', type: 'highlight', rects: [{ x: 72, y: 110, w: 200, h: 14 }], color: '#ffe066', note: 'look here', quote: '', author: 'Tester', date: '2026-12-17T10:00:00.000Z' },
    { id: 'st1', type: 'strikeout', rects: [{ x: 72, y: 128, w: 200, h: 14 }], color: '#d32f2f', note: '', quote: '', author: 'Tester', date: '2026-12-17T10:00:00.000Z' },
    { id: 'no1', type: 'note', x: 400, y: 400, note: 'a note', color: '#ffd54f', author: 'Tester', date: '2026-12-17T10:00:00.000Z' },
    { id: 'tx1', type: 'text', x: 320, y: 500, text: 'Beside the comments', size: 14, font: 'sans', color: '#000000' },
  ]);
  let file = await a.save('reopen-8-comments.pdf');
  for (let round = 0; round < 3; round++) {
    const c = await copy();
    await c.open(readFileSync(file), 'c.pdf');
    await c.page.waitForFunction(() => window.insysApp.doc.objs[0].length === 4, null, { timeout: 15000 });
    const types = (await c.objs(0)).map((o) => o.type).sort();
    assert.deepEqual(types, ['highlight', 'note', 'strikeout', 'text']);
    await change(c, 0, (await c.objs(0)).find((o) => o.type === 'text').id, { text: `Beside the comments ${round}` });
    await change(c, 0, (await c.objs(0)).find((o) => o.type === 'note').id, { note: `a note ${round}` });
    file = await c.save(`reopen-8-comments-${round}.pdf`);
    assert.deepEqual(pdfInfo(file).annots[0].sort(), ['/Highlight', '/StrikeOut', '/Text']);
    assert.equal(count(pdfText(file, 0), /Beside the comments/g), 1);
    await c.close();
  }
  assert.equal(look(file).pages[0].contents, look(writeOut('x.pdf', readFileSync(join(outDir, 'reopen-8-comments.pdf')))).pages[0].contents);
  await a.close();
});

test('a password-protected file keeps its items editable, and its password', async () => {
  const a = await copy();
  await a.open(fixture('basic.pdf'));
  const png = await addPicture(a, fixture('stamp.png'));
  const jpg = await addPicture(a, fixture('photo.jpg'));
  await put(a, 0, EVERYTHING(png, jpg));
  await a.app(() => { window.insysApp.doc.security = { userPassword: 'open sesame 1' }; });
  const file = await a.save('reopen-9-protected.pdf');
  assert.equal(pdfInfo(file, 'open sesame 1').encrypted, true);
  assert.ok(!readFileSync(file).includes('Kept editable'), 'nothing readable in the raw file');
  assert.equal(count(readFileSync(file).toString('latin1'), /Kept editable/g), 0);
  const b = await copy();
  const opening = b.open(readFileSync(file), 'protected.pdf');
  await b.page.waitForSelector('.dlg input[type="password"]');
  await b.page.fill('.dlg input[type="password"]', 'open sesame 1');
  await b.page.click('.dlg button.primary');
  assert.equal(await opening, true);
  assert.deepEqual(await b.objs(0), await a.objs(0));
  assert.equal(await b.app(() => window.insysApp.doc.assets.size), 2);
  await change(b, 0, 'tx1', { text: 'Still protected 77' });
  const again = await b.save('reopen-9-protected-2.pdf');
  assert.equal(pdfInfo(again, 'open sesame 1').encrypted, true);
  assert.throws(() => execFileSync('pdftotext', [again, '-'], { stdio: 'pipe' }), 'still needs its password');
  assert.match(execFileSync('pdftotext', ['-upw', 'open sesame 1', again, '-'], { encoding: 'utf8' }), /Still protected 77/);
  const i1 = look(file, 'open sesame 1'), i2 = look(again, 'open sesame 1');
  assert.equal(sigOf(i2, 0, 'im2').md5, sigOf(i1, 0, 'im2').md5);
  assert.ok(i2.objects <= i1.objects + 1);
  await a.close();
  await b.close();
});

test('after Compress the pictures are smaller and still come back, see-through parts included', async () => {
  const a = await copy();
  await a.open(fixture('basic.pdf'));
  // a large, noisy picture with a see-through half, and a large photo
  const big = await a.app(async () => {
    const mk = async (w, h, type, alpha) => {
      const c = new OffscreenCanvas(w, h), x = c.getContext('2d');
      const px = x.createImageData(w, h);
      let seed = 7;
      for (let i = 0; i < w * h; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const n = seed % 60, col = i % w;
        px.data[i * 4] = 200 - n; px.data[i * 4 + 1] = 40 + n; px.data[i * 4 + 2] = 40 + (col % 90);
        px.data[i * 4 + 3] = alpha && col > w / 2 ? 0 : 255;
      }
      x.putImageData(px, 0, 0);
      return new Uint8Array(await (await c.convertToBlob({ type, quality: 0.95 })).arrayBuffer());
    };
    const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
    return [toB64(await mk(1600, 1200, 'image/png', true)), toB64(await mk(1800, 1200, 'image/jpeg', false))];
  });
  const png = await addPicture(a, Buffer.from(big[0], 'base64'));
  const jpg = await addPicture(a, Buffer.from(big[1], 'base64'));
  await put(a, 0, [
    { id: 'pic', type: 'image', asset: png, x: 300, y: 420, w: 200, h: 150, opacity: 1 },
    { id: 'pho', type: 'image', asset: jpg, x: 300, y: 600, w: 210, h: 140, opacity: 1 },
    { id: 'cv', type: 'text', x: 72, y: 110, text: 'Replaced line', size: 12, font: 'serif', color: '#000000', cover: { x: 70, y: 108, w: 340, h: 16, color: '#ffffff' } },
  ]);
  const file = await a.save('reopen-19-big.pdf');
  const b = await copy();
  await b.open(readFileSync(file), 'big.pdf');
  assert.deepEqual(await b.objs(0), await a.objs(0), 'a text that covers the words it replaces comes back with its cover');
  // Compress, as the Tools menu does it
  await b.app(() => window.insysApp.structural('Compressing…', async (bytes, pw) => {
    const { compressImages } = await import('./js/compress.js');
    return { bytes: (await compressImages(bytes, pw, 'strong')).bytes };
  }));
  await b.idle();
  const small = await b.save('reopen-19-small.pdf');
  assert.ok(readFileSync(small).length < readFileSync(file).length * 0.6, `compressed: ${readFileSync(file).length} to ${readFileSync(small).length}`);
  assert.ok(pixelAt(small, 0, 310, 430, 80, 130)[0] > 120, 'the picture is still there, red side');
  assert.ok(isWhite(pixelAt(small, 0, 420, 430, 70, 130)), 'and its see-through side still lets the white page through');
  const c = await copy();
  await c.open(readFileSync(small), 'small.pdf');
  assert.equal((await c.objs(0)).length, 3, 'all three items came back from the compressed file');
  const sizes = await c.app(() => [...window.insysApp.doc.assets.values()].map((x) => Math.max(x.w, x.h)).sort((p, q) => p - q));
  assert.ok(sizes.every((v) => v <= 1100), `the pictures came back at their compressed size: ${sizes}`);
  // move the see-through picture: it is drawn again from what came back, and still lets the page through
  await change(c, 0, 'pic', { x: 320 });
  const moved = await c.save('reopen-19-moved.pdf');
  assert.ok(pixelAt(moved, 0, 330, 430, 80, 130)[0] > 120);
  assert.ok(isWhite(pixelAt(moved, 0, 440, 430, 70, 130)));
  assert.ok(readFileSync(moved).length < readFileSync(small).length * 1.1, 'moving it did not bring the large picture back');
  for (const x of [a, b, c]) await x.close();
});

/** How many leftover records of a password protection a file holds (there must be none in a file that is not protected). */
const protectionRecords = (file, password = '') => Number(py(`
import sys, logging
logging.disable(logging.CRITICAL)
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
enc = r.is_encrypted
if enc: r.decrypt(sys.argv[2])
n = 0
for i in range(1, int(r.trailer["/Size"])):
    try: o = r.get_object(i)
    except Exception: continue
    if hasattr(o, "get") and o.get("/Filter") == "/Standard" and "/O" in o: n += 1
print(n - (1 if enc else 0))
`, file, password));

test('a protected PDF can be saved after its pages were changed, and one whose password was removed can be edited again', async () => {
  // Found while building this: the PDF library left the record of a removed protection in the
  // file and took it for the real thing the next time it read the file, so saving failed.
  const a = await copy();
  await a.open(fixture('basic.pdf'));
  await put(a, 0, [{ id: 'tx', type: 'text', x: 320, y: 500, text: 'Behind a password', size: 14, font: 'sans', color: '#000000' }]);
  await a.app(() => { window.insysApp.doc.security = { userPassword: 'pass word 42' }; });
  const file = await a.save('reopen-18-protected.pdf');
  const b = await copy();
  const opening = b.open(readFileSync(file), 'protected.pdf');
  await b.page.waitForSelector('.dlg input[type="password"]');
  await b.page.fill('.dlg input[type="password"]', 'pass word 42');
  await b.page.click('.dlg button.primary');
  assert.equal(await opening, true);
  // change the pages (this rewrites the document inside the app), then save
  await b.app(async () => { const x = window.insysApp; x.selPages = new Set([1]); await x.run('rotate-right'); });
  await b.idle();
  await b.app(() => window.insysApp.movePages([4], 0));
  await b.idle();
  const out = await b.save('reopen-18-protected-2.pdf');
  const info = pdfInfo(out, 'pass word 42');
  assert.equal(info.encrypted, true);
  assert.equal(info.pages, 5);
  assert.equal(info.sizes[2][2], 90, 'the page that was turned');
  assert.equal(protectionRecords(out, 'pass word 42'), 0, 'only the one protection that is in force');
  // remove the password and save: nothing of the old protection stays in the file
  await b.app(() => { window.insysApp.doc.security = null; });
  const plain = await b.save('reopen-18-unprotected.pdf');
  assert.equal(pdfInfo(plain).encrypted, false);
  assert.equal(protectionRecords(plain), 0, 'no record of the old password is left behind');
  assert.match(pdfText(plain, 1), /Behind a password/);

  // A file as version 1.4.1 wrote it when a password was removed: not protected, but with the old record still inside.
  const legacy = writeOut('reopen-18-legacy.pdf', Buffer.from(await b.app(async (b64) => {
    const lib = await import('./vendor/pdf-lib.esm.min.js');
    const doc = await lib.PDFDocument.load(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), { password: 'pass word 42', updateMetadata: false });
    const u8 = await doc.save();
    let str = ''; for (let i = 0; i < u8.length; i += 0x8000) str += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(str);
  }, readFileSync(file).toString('base64')), 'base64'));
  assert.equal(pdfInfo(legacy).encrypted, false);
  assert.equal(protectionRecords(legacy), 1, 'the fixture has the leftover record');
  for (const streams of [true, false]) {
    const c = await copy();
    let bytes = readFileSync(legacy);
    if (!streams) { // the same file with a classic cross-reference table
      bytes = Buffer.from(await c.app(async (b64) => {
        const lib = await import('./vendor/pdf-lib.esm.min.js');
        const doc = await lib.PDFDocument.load(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), { ignoreEncryption: true, updateMetadata: false });
        delete doc.context.trailerInfo.Encrypt;
        const u8 = await doc.save({ useObjectStreams: false });
        let str = ''; for (let i = 0; i < u8.length; i += 0x8000) str += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(str);
      }, bytes.toString('base64')), 'base64');
      writeOut('reopen-18-legacy-table.pdf', bytes);
      assert.equal(protectionRecords(join(outDir, 'reopen-18-legacy-table.pdf')), 1);
    }
    assert.equal(await c.open(bytes, 'legacy.pdf'), true, 'opens without asking for a password');
    assert.equal((await c.objs(0)).length, 1, 'and what was added before is editable');
    await change(c, 0, 'tx', { text: 'Edited after the password went' });
    const fixed = await c.save(`reopen-18-legacy-out-${streams}.pdf`);
    assert.match(pdfText(fixed, 0), /Edited after the password went/);
    assert.equal(pdfInfo(fixed).encrypted, false);
    assert.equal(protectionRecords(fixed), 0, 'the leftover record is cleared out');
    assert.deepEqual(c.errors, []);
    await c.close();
  }
  await a.close();
  await b.close();
});

test('redaction is permanent; what does not touch it on the same page stays editable', async () => {
  const a = await copy();
  await a.open(fixture('basic.pdf'));
  await put(a, 0, [
    { id: 'far', type: 'text', x: 320, y: 600, text: 'Far from the black box', size: 14, font: 'sans', color: '#000000' },
    { id: 'under', type: 'text', x: 80, y: 122, text: 'Secret addition 5150', size: 12, font: 'sans', color: '#000000' },
    { id: 'box', type: 'redact', x: 60, y: 100, w: 480, h: 50, fill: '#000000' },
    { id: 'ring', type: 'ellipse', x: 400, y: 650, w: 80, h: 40, stroke: '#d32f2f', width: 2, fill: null, opacity: 1 },
    { id: 'hl', type: 'highlight', rects: [{ x: 72, y: 290, w: 200, h: 14 }], color: '#ffe066', note: 'kept comment', quote: '', author: 'T', date: '2026-12-17T10:00:00.000Z' },
  ]);
  await put(a, 1, [{ id: 'p2', type: 'text', x: 320, y: 600, text: 'Other page stays text', size: 14, font: 'sans', color: '#000000' }]);
  const file = await a.save('reopen-10-redacted.pdf');
  const t = pdfText(file, 0);
  assert.doesNotMatch(t, /Line 1 of page 1/, 'the redacted line is gone');
  assert.doesNotMatch(t, /Line 5 of page 1/, 'the page became a picture: its own text is gone');
  assert.match(t, /Far from the black box/, 'what was added away from the box is still real text');
  assert.equal(traces(file, 'Secret addition 5150'), 0, 'what the box covered is nowhere in the file, not as text and not as stored data');
  assert.equal(traces(file, 'Line 1 of page 1'), 0);
  assert.ok(pixelAt(file, 0, 100, 110, 300, 30).every((v) => v < 20), 'the box is black');
  assert.match(pdfText(file, 1), /Line 1 of page 2/, 'other pages are untouched');
  assert.deepEqual(pdfInfo(file).annots[0], ['/Highlight'], 'a comment away from the box is still a comment');
  const info = look(file);
  assert.deepEqual(info.pages[0].layer.objs.map((o) => o.id), ['far', 'ring']);
  const b = await copy();
  await b.open(readFileSync(file), 'redacted.pdf');
  await b.page.waitForFunction(() => window.insysApp.doc.objs[0].length === 3, null, { timeout: 15000 });
  assert.deepEqual((await b.objs(0)).map((o) => o.type).sort(), ['ellipse', 'highlight', 'text']);
  assert.deepEqual((await b.objs(1)).map((o) => o.id), ['p2']);
  await change(b, 0, 'far', { text: 'Edited after redaction' });
  const again = await b.save('reopen-10-redacted-2.pdf');
  assert.match(pdfText(again, 0), /Edited after redaction/);
  assert.equal(traces(again, 'Far from the black box'), 0);
  assert.ok(pixelAt(again, 0, 100, 110, 300, 30).every((v) => v < 20), 'the box is still black');
  assert.equal(traces(again, 'Line 1 of page 1'), 0);
  // An item saved in an earlier session is redacted in a later one: it must leave the file as well,
  // although the file held it as an editable item until now.
  const c = await copy();
  await c.open(readFileSync(again), 'redacted2.pdf');
  await c.page.waitForFunction(() => window.insysApp.doc.objs[0].length === 3, null, { timeout: 15000 });
  assert.ok(traces(again, 'Edited after redaction') > 0);
  await put(c, 0, [{ id: 'box2', type: 'redact', x: 300, y: 590, w: 250, h: 40, fill: '#000000' }]);
  await put(c, 1, [{ id: 'box3', type: 'redact', x: 300, y: 590, w: 250, h: 40, fill: '#000000' }]);
  const third = await c.save('reopen-10-redacted-3.pdf');
  assert.equal(traces(third, 'Edited after redaction'), 0, 'the item from the earlier session is nowhere in the file');
  assert.equal(traces(third, 'Other page stays text'), 0, 'and neither is the one on page 2');
  assert.doesNotMatch(pdfText(third), /Edited after redaction|Other page stays text/);
  assert.deepEqual(look(third).pages[0].layer.objs.map((o) => o.id), ['ring'], 'the ellipse away from both boxes is still editable');
  assert.equal(look(third).pages[1].layer, null);
  assert.ok(pixelAt(third, 0, 320, 600, 200, 20).every((v) => v < 20));
  for (const x of [a, b, c]) await x.close();
});

test('"Make edits permanent" ends editing on purpose, and can be undone until the document is closed', async () => {
  const b = await copy();
  await b.open(readFileSync(saved1), 'reopen-1.pdf');
  const done = b.app(() => window.insysApp.run('flatten-edits'));
  await b.page.waitForSelector('.dlg');
  assert.match(await b.page.locator('.dlg').textContent(), /13 items/);
  await b.page.click('.dlg button.primary');
  await done;
  await b.idle();
  assert.deepEqual(await b.app(() => window.insysApp.doc.objs.map((l) => l.length)), [0, 0, 0, 0, 0]);
  const file = await b.save('reopen-11-permanent.pdf');
  assert.match(pdfText(file, 0), /Kept editable 4711/);
  assert.equal(count(pdfText(file, 0), /Kept editable 4711/g), 1);
  assert.equal(look(file).pages[0].layer, null, 'nothing is stored for editing any more');
  assert.ok(!readFileSync(file).includes('InSys_Layer') && !readFileSync(file).includes('InSys_Data'));
  for (const [x, y, w, h] of [[320, 500, 150, 40], [320, 100, 220, 40], [320, 260, 210, 80], [72, 30, 200, 30]]) assert.deepEqual(pixelAt(file, 0, x, y, w, h), pixelAt(saved1, 0, x, y, w, h), `looks the same at ${x},${y}`);
  const c = await copy();
  await c.open(readFileSync(file), 'permanent.pdf');
  assert.deepEqual(await c.app(() => window.insysApp.doc.objs.map((l) => l.length)), [0, 0, 0, 0, 0], 'another copy offers nothing to edit');
  // undo, in the copy that did it
  await b.app(() => window.insysApp.run('undo'));
  await b.idle();
  assert.deepEqual(await b.app(() => window.insysApp.doc.objs.map((l) => l.length)), [11, 2, 0, 0, 0]);
  assert.deepEqual(look(await b.save('reopen-11-undone.pdf')).pages[0].layer.forms.map((f) => f.md5), look(saved1).pages[0].layer.forms.map((f) => f.md5));
  // with nothing added there is nothing to do
  await c.app(() => window.insysApp.run('flatten-edits'));
  assert.match(await c.page.locator('.toast').last().textContent(), /nothing to make permanent/);
  await b.close();
  await c.close();
});

test('a page another program rewrote keeps the edits as page content and never shows them twice', async () => {
  // 1: all content streams of page 1 merged into one, our data left in place (what an optimiser does)
  const merged = join(outDir, 'reopen-12-merged.pdf');
  // 2: the stored data damaged; 3: the page turned by another program; 4: one drawing swapped for another
  const damaged = join(outDir, 'reopen-12-damaged.pdf'), turned = join(outDir, 'reopen-12-turned.pdf'), swapped = join(outDir, 'reopen-12-swapped.pdf');
  py(`
import sys
from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject, NumberObject, StreamObject, ArrayObject
src = sys.argv[1]
def writer():
    w = PdfWriter(clone_from=src)
    return w, w.pages[0]
w, p = writer()
data = b"\\n".join(c.get_object().get_data() for c in p["/Contents"])
s = StreamObject(); s._data = data
p[NameObject("/Contents")] = w._add_object(s)
w.write(sys.argv[2])
w, p = writer()
pr = p["/PieceInfo"]["/InSysPDFEditor"]["/Private"]
d = pr["/Data"].get_object(); raw = d.get_data().replace(b'"objs"', b'"objz"')
s = StreamObject(); s._data = raw
pr[NameObject("/Data")] = w._add_object(s)
w.write(sys.argv[3])
w, p = writer()
p[NameObject("/Rotate")] = NumberObject(90)
w.write(sys.argv[4])
w, p = writer()
pr = p["/PieceInfo"]["/InSysPDFEditor"]["/Private"]
f = pr["/Forms"]; f[0], f[1] = f[1], f[0]
w.write(sys.argv[5])
`, saved1, merged, damaged, turned, swapped);
  for (const file of [merged, damaged, turned, swapped]) {
    assert.match(pdfText(file, 0), /Kept editable 4711/, `${file}: the fixture still shows the text`);
    const c = await copy();
    assert.equal(await c.open(readFileSync(file), 'other.pdf'), true, file);
    assert.deepEqual(await c.app(() => window.insysApp.doc.objs.map((l) => l.length)), [0, 2, 0, 0, 0], `${file}: page 1 offers nothing, page 2 still does`);
    const shown = await c.app(async () => { const p = await window.insysApp.doc.pdf.getPage(1); return (await p.getTextContent()).items.map((i) => i.str).join(' '); });
    assert.match(shown, /Kept editable 4711/, `${file}: the text is still on the page`);
    // add something and save: the old edits are there once, the new one is editable
    await put(c, 0, [{ id: 'new1', type: 'text', x: 320, y: 700, text: 'Added afterwards', size: 12, font: 'sans', color: '#000000' }]);
    const out = await c.save(`reopen-12-out-${file.slice(-10)}`);
    const t = pdfText(out, 0);
    assert.equal(count(t, /Kept editable 4711/g), 1, `${file}: once`);
    assert.match(t, /Added afterwards/);
    const d = await copy();
    await d.open(readFileSync(out), 'other2.pdf');
    assert.deepEqual((await d.objs(0)).map((o) => o.id), ['new1'], `${file}: only the new item is offered`);
    assert.equal(count(pdfText(await d.save(`reopen-12-out2-${file.slice(-10)}`), 0), /Kept editable 4711/g), 1);
    assert.deepEqual([...c.errors, ...d.errors], []);
    await c.close();
    await d.close();
  }
});

test('data that pretends to be ours is read as plain data, or not at all', async () => {
  const bad = join(outDir, 'reopen-13-hostile.pdf');
  py(`
import sys, json
from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject, StreamObject
w = PdfWriter(clone_from=sys.argv[1])
for n, p in enumerate(w.pages[:2]):
    pr = p["/PieceInfo"]["/InSysPDFEditor"]["/Private"]
    data = json.loads(pr["/Data"].get_object().get_data())
    if n == 0:
        data["objs"][0]["__proto__"] = {"polluted": True}
        data["objs"][0]["constructor"] = {"prototype": {"polluted": True}}
    else:
        data["objs"][0]["type"] = "redact"
        data["objs"][1]["x"] = "1e999"
    s = StreamObject(); s._data = json.dumps(data).encode()
    pr[NameObject("/Data")] = w._add_object(s)
w.write(sys.argv[2])
`, saved1, bad);
  const c = await copy();
  assert.equal(await c.open(readFileSync(bad), 'hostile.pdf'), true);
  assert.deepEqual(await c.app(() => window.insysApp.doc.objs.map((l) => l.length)), [0, 0, 0, 0, 0]);
  assert.equal(await c.app(() => ({}).polluted), undefined);
  assert.equal(count(pdfText(await c.save('reopen-13-hostile-out.pdf'), 0), /Kept editable 4711/g), 1);
  assert.deepEqual(c.errors, []);
  await c.close();
});

test('pages that share their resources, and pages whose content shifts the coordinate system, are handled', async () => {
  // Every page uses one shared resources object, and each page's content begins by halving and
  // shifting the coordinate system without putting it back: both are common in real files.
  const src = join(outDir, 'reopen-14-source.pdf');
  py(`
import sys
from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject, StreamObject, ArrayObject, DictionaryObject
w = PdfWriter(clone_from=sys.argv[1])
shared = w._add_object(DictionaryObject(w.pages[0]["/Resources"]))
for p in w.pages:
    data = b"0.5 0 0 0.5 100 200 cm\\n" + p.get_contents().get_data()
    s = StreamObject(); s._data = data
    p[NameObject("/Contents")] = w._add_object(s)
    p[NameObject("/Resources")] = shared
w.write(sys.argv[2])
`, join(fixtures, 'basic.pdf'), src);
  const a = await copy();
  await a.open(readFileSync(src), 'shared.pdf');
  await put(a, 0, [
    { id: 'sq', type: 'rect', x: 400, y: 100, w: 60, h: 60, stroke: '#000000', width: 2, fill: '#000000', opacity: 1 },
    { id: 'tx', type: 'text', x: 320, y: 300, text: 'Shared resources 2468', size: 14, font: 'sans', color: '#000000' },
  ]);
  let file = await a.save('reopen-14-a.pdf');
  assert.ok(pixelAt(file, 0, 410, 110, 40, 40).every((v) => v < 30), 'the square is where it was put, not shifted or halved');
  let info = look(file);
  const streams = info.pages[0].contents;
  assert.equal(info.pages[1].names.filter((n) => /InSysFm/.test(n)).length, 0, 'other pages do not get to know the drawings');
  for (let round = 0; round < 3; round++) {
    const c = await copy();
    await c.open(readFileSync(file), 'shared.pdf');
    assert.equal((await c.objs(0)).length, 2);
    await change(c, 0, 'sq', { x: 400 + round });
    file = await c.save(`reopen-14-round-${round}.pdf`);
    await c.close();
  }
  info = look(file);
  assert.equal(info.pages[0].contents, streams, 'the page did not gain content streams');
  assert.ok(pixelAt(file, 0, 415, 110, 40, 40).every((v) => v < 30));
  // delete the text: it must leave the file although the pages share their resources
  const d = await copy();
  await d.open(readFileSync(file), 'shared.pdf');
  await remove(d, 0, 'tx');
  const out = await d.save('reopen-14-deleted.pdf');
  assert.equal(traces(out, 'Shared resources 2468'), 0);
  assert.doesNotMatch(pdfText(out), /Shared resources/);
  await a.close();
  await d.close();
});

test('on turned, cropped and odd-sized pages the items land exactly where drawing them straight into the page puts them', async () => {
  const a = await copy();
  await a.open(fixture('mixed.pdf'));
  const n = await a.app(() => window.insysApp.doc.pdf.numPages);
  const png = await addPicture(a, fixture('stamp.png'));
  for (let i = 0; i < n; i++) {
    const [W, H] = await a.app(async (i) => { const v = (await window.insysApp.doc.pdf.getPage(i + 1)).getViewport({ scale: 1 }); return [v.width, v.height]; }, i);
    await put(a, i, [
      { id: `t${i}`, type: 'text', x: W * 0.5, y: H * 0.6, text: `Page ${i + 1} item`, size: 14, font: 'sans', color: '#000000' },
      { id: `r${i}`, type: 'rect', x: W * 0.1, y: H * 0.7, w: W * 0.2, h: H * 0.1, stroke: '#d32f2f', width: 3, fill: '#00aa00', opacity: 1 },
      { id: `a${i}`, type: 'arrow', x1: W * 0.5, y1: H * 0.75, x2: W * 0.8, y2: H * 0.85, stroke: '#0000aa', width: 2, opacity: 0.6 },
      { id: `i${i}`, type: 'image', asset: png, x: W * 0.6, y: H * 0.2, w: 80, h: 60, opacity: 1, rot: 90 },
      { id: `k${i}`, type: 'ink', points: [[W * 0.1, H * 0.9], [W * 0.2, H * 0.95], [W * 0.3, H * 0.9]], stroke: '#000000', width: 2, opacity: 1 },
      { id: `x${i}`, type: 'text', x: W * 0.9, y: H * 0.5, text: 'over the edge of the page', size: 12, font: 'serif', color: '#000000' },
    ]);
  }
  const layered = await a.save('reopen-20-layered.pdf');
  const direct = writeOut('reopen-20-direct.pdf', Buffer.from(await a.app(async () => {
    const ops = await import('./js/pdfops.js');
    const d = window.insysApp.doc;
    const doc = await ops.load(d.bytes, d.password);
    await ops.applyObjects(doc, d.objs, d.assets, { flatten: true });
    const u8 = await ops.save(doc);
    let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s);
  }), 'base64'));
  // every page of both files, drawn by pdfium and by poppler: no pixel may differ
  const diff = JSON.parse(py(`
import sys, json, subprocess, tempfile, os, glob
import pypdfium2 as pdfium
from PIL import Image, ImageChops
a, b = pdfium.PdfDocument(sys.argv[1]), pdfium.PdfDocument(sys.argv[2])
out = {"pages": len(a), "pdfium": [], "poppler": []}
for i in range(len(a)):
    x = a[i].render(scale=1.5).to_pil().convert("RGB"); y = b[i].render(scale=1.5).to_pil().convert("RGB")
    out["pdfium"].append(max(max(band.getextrema()) for band in ImageChops.difference(x, y).split()) if x.size == y.size else 999)
with tempfile.TemporaryDirectory() as tmp:
    for name, f in (("a", sys.argv[1]), ("b", sys.argv[2])):
        subprocess.run(["pdftoppm", "-r", "72", "-png", f, os.path.join(tmp, name)], check=True)
    for fa in sorted(glob.glob(os.path.join(tmp, "a-*.png"))):
        x = Image.open(fa).convert("RGB"); y = Image.open(fa.replace(os.sep + "a-", os.sep + "b-")).convert("RGB")
        out["poppler"].append(max(max(band.getextrema()) for band in ImageChops.difference(x, y).split()) if x.size == y.size else 999)
print(json.dumps(out))
`, layered, direct));
  assert.equal(diff.pages, n);
  assert.deepEqual(diff.pdfium, Array(n).fill(0), 'pdfium draws both files the same');
  assert.deepEqual(diff.poppler, Array(n).fill(0), 'poppler draws both files the same');
  // and they come back on every page, and go round once more without moving
  const b = await copy();
  await b.open(readFileSync(layered), 'mixed.pdf');
  assert.deepEqual(await b.app(() => window.insysApp.doc.objs.map((l) => l.length)), Array(n).fill(6));
  for (let i = 0; i < n; i++) await change(b, i, `r${i}`, { fill: '#00aa00' }); // touched, but the same
  for (let i = 0; i < n; i++) await change(b, i, `t${i}`, { size: 14.5 });
  for (let i = 0; i < n; i++) await change(b, i, `t${i}`, { size: 14 });
  const again = await b.save('reopen-20-again.pdf');
  const diff2 = JSON.parse(py(`
import sys, json
import pypdfium2 as pdfium
from PIL import ImageChops
a, b = pdfium.PdfDocument(sys.argv[1]), pdfium.PdfDocument(sys.argv[2])
print(json.dumps([max(max(band.getextrema()) for band in ImageChops.difference(a[i].render(scale=1.5).to_pil().convert("RGB"), b[i].render(scale=1.5).to_pil().convert("RGB")).split()) for i in range(len(a))]))
`, layered, again));
  assert.deepEqual(diff2, Array(n).fill(0));
  await a.close();
  await b.close();
});

/** Stands in for a computer that has a font called "Office Sans" (built from an included font). */
function withOfficeSans() {
  const file = async (name) => new Blob([await (await fetch(`vendor/fonts/${name}`)).arrayBuffer()]);
  window.queryLocalFonts = async () => [
    { family: 'Office Sans', fullName: 'Office Sans Regular', postscriptName: 'OfficeSans-Regular', style: 'Regular', blob: () => file('tinos-r.ttf') },
  ];
}
/** Stands in for a computer with no such font. */
function withoutFonts() { window.queryLocalFonts = async () => []; }

test('on a computer that lacks the font, untouched text stays exactly as it was, and the user is told', async () => {
  const a = await copy(withOfficeSans);
  await a.open(fixture('basic.pdf'));
  await a.app(async () => { const f = await import('./js/fonts.js'); await f.loadSystemFonts(); });
  await put(a, 0, [
    { id: 'os', type: 'text', x: 320, y: 500, text: 'Typed in Office Sans', size: 16, font: 'sys:Office Sans', bold: false, italic: false, color: '#000000' },
    { id: 'sq', type: 'rect', x: 320, y: 100, w: 60, h: 60, stroke: '#000000', width: 2, fill: null, opacity: 1 },
  ]);
  const file = await a.save('reopen-15-font-a.pdf');
  assert.ok(pdfFonts(file, 0).some((f) => /Tinos/i.test(f.name) && f.embedded), 'the font went into the file');
  assert.match(pdfText(file, 0), /Typed in Office Sans/);

  const b = await copy(withoutFonts);
  await b.open(readFileSync(file), 'font.pdf');
  assert.equal((await b.objs(0)).find((o) => o.id === 'os').font, 'sys:Office Sans', 'the text still knows its font');
  await b.page.waitForFunction(() => /Office Sans/.test(document.getElementById('noticeText').textContent), null, { timeout: 15000 });
  assert.match(await b.page.locator('#noticeText').textContent(), /this computer does not have \(Office Sans\)/);
  // move the square, leave the text alone, save
  await change(b, 0, 'sq', { x: 420 });
  const out = await b.save('reopen-15-font-b.pdf');
  const i1 = look(file), i2 = look(out);
  assert.deepEqual([sigOf(i2, 0, 'os').sig, sigOf(i2, 0, 'os').md5], [sigOf(i1, 0, 'os').sig, sigOf(i1, 0, 'os').md5], 'the text kept its drawing');
  assert.ok(pdfFonts(out, 0).some((f) => /Tinos/i.test(f.name) && f.embedded), 'and its font is still in the file');
  assert.match(pdfText(out, 0), /Typed in Office Sans/);
  assert.deepEqual(pixelAt(out, 0, 320, 500, 200, 20), pixelAt(file, 0, 320, 500, 200, 20), 'it looks exactly the same');
  assert.equal(await b.app(() => (window.insysApp.doc.pictured || []).length), 0, 'nothing was turned into a picture');
  // and back on the computer that has the font it is still editable, in that font
  const c = await copy(withOfficeSans);
  await c.open(readFileSync(out), 'font.pdf');
  await c.app(async () => { const f = await import('./js/fonts.js'); await f.loadSystemFonts(); });
  await change(c, 0, 'os', { text: 'Retyped in Office Sans' });
  const back = await c.save('reopen-15-font-c.pdf');
  assert.match(pdfText(back, 0), /Retyped in Office Sans/);
  assert.ok(pdfFonts(back, 0).some((f) => /Tinos/i.test(f.name) && f.embedded));
  // changing that text where the font is missing still saves: as a picture, and says so
  await change(b, 0, 'os', { text: 'Changed without the font' });
  const pic = await b.save('reopen-15-font-d.pdf');
  assert.deepEqual(await b.app(() => window.insysApp.doc.pictured), ['Office Sans']);
  assert.ok(!isWhite(pixelAt(pic, 0, 320, 500, 200, 20)), 'the changed text is on the page');
  const e = await copy(withOfficeSans);
  await e.open(readFileSync(pic), 'font.pdf');
  assert.equal((await e.objs(0)).find((o) => o.id === 'os').text, 'Changed without the font', 'and is still an editable text object');
  for (const x of [a, b, c, e]) await x.close();
});

test('a document moved to another window keeps what it brought back from the file', async () => {
  const b = await copy();
  await b.open(readFileSync(saved1), 'reopen-1.pdf');
  await change(b, 0, 'tx1', { text: 'Changed before moving' });
  // what a window sends when a tab is dragged out, and what the other window does with it
  const moved = await b.app(async () => {
    const a = window.insysApp;
    if (!a.packDoc || !a.adoptDoc) return null;
    const packed = await a.packDoc(a.doc);
    const first = a.doc;
    await a.adoptDoc(structuredClone(packed));
    return { same: a.doc !== first, layered: a.doc.layered, counts: a.doc.objs.map((l) => l.length), assets: a.doc.assets.size };
  });
  assert.ok(moved, 'the app offers its tab hand-over to tests');
  assert.deepEqual(moved, { same: true, layered: true, counts: [11, 2, 0, 0, 0], assets: 2 });
  const file = await b.save('reopen-16-moved-tab.pdf');
  const i1 = look(saved1), i2 = look(file);
  assert.match(pdfText(file, 0), /Changed before moving/);
  assert.equal(sigOf(i2, 0, 'im1').md5, sigOf(i1, 0, 'im1').md5);
  assert.ok(i2.objects <= i1.objects + 1);
  await b.close();
});

test('a file that was written without its layer in place still gives its items back, and nothing is lost', async () => {
  // The state a document is in while it is open (layer taken off, items held as data). Should such
  // bytes ever reach a disk, the items are not drawn anywhere, so they must come back as objects.
  const b = await copy();
  await b.open(readFileSync(saved1), 'reopen-1.pdf');
  const raw = writeOut('reopen-17-taken.pdf', Buffer.from(await b.app(() => { let s = ''; const u8 = window.insysApp.doc.bytes; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }), 'base64'));
  assert.doesNotMatch(pdfText(raw, 0), /Kept editable/);
  assert.equal(look(raw).pages[0].layer.drawn, false);
  const c = await copy();
  await c.open(readFileSync(raw), 'taken.pdf');
  assert.deepEqual(await c.app(() => window.insysApp.doc.objs.map((l) => l.length)), [11, 2, 0, 0, 0]);
  const out = await c.save('reopen-17-taken-saved.pdf');
  assert.equal(look(out).pages[0].layer.drawn, true);
  assert.equal(count(pdfText(out, 0), /Kept editable 4711/g), 1);
  assert.deepEqual(look(out).pages[0].layer.forms.map((f) => f.md5), look(saved1).pages[0].layer.forms.map((f) => f.md5));
  await b.close();
  await c.close();
});

test('files saved by earlier versions, and files with nothing added, open exactly as before', async () => {
  const c = await copy();
  for (const name of ['basic.pdf', 'annotated.pdf', 'form.pdf', 'images.pdf', 'mixed.pdf']) {
    assert.equal(await c.open(fixture(name), name), true);
    assert.equal(await c.app(() => window.insysApp.doc.layered), false, name);
    const out = await c.app(async () => { const a = window.insysApp; const o = await a.buildOutput(); return o === a.doc.bytes; });
    if (name !== 'annotated.pdf') assert.equal(out, true, `${name}: saved as it is`);
  }
  await c.close();
});

test('nothing went wrong on the way', () => { assert.deepEqual(errors, []); });
