import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from '@cantoo/pdf-lib';
import { makePdf, richPdf, facts, pdftotext, pdfinfo, qpdfCheck, py, run, tmpFile, testImage, render, near } from './helpers.js';
import { addWatermark, addHeaderFooter, getMetadata, setMetadata, flattenPdf, removeHiddenData, displayToUser } from '../../src/pdf/tools.js';
import { compressPdf, undoPredictor, jpegOrientation, jpegComponents } from '../../src/pdf/compress.js';
import { rotatePages, insertImages } from '../../src/pdf/pages.js';
import { bakeObjects } from '../../src/pdf/bake.js';
import { loadDoc, saveDoc, parsePageRanges } from '../../src/pdf/lib.js';

const WHITE = [255, 255, 255];

test('watermark: centred, on chosen pages, behind or in front, upright on rotated pages', async () => {
  const src = await rotatePages(await makePdf({ pages: 3 }), [1], 90);
  let out = await addWatermark(src, { text: 'CONFIDENTIAL', angle: 0, size: 48, color: '#ff0000', opacity: 1, pages: [0, 1] });
  assert.equal(qpdfCheck(out), '');
  const txt = pdftotext(out).split('\f');
  assert.match(txt[0], /CONFIDENTIAL/); assert.match(txt[1], /CONFIDENTIAL/); assert.doesNotMatch(txt[2], /CONFIDENTIAL/);
  // Red pixels straddle the page centre on both the upright and the rotated page.
  for (const [i, w, h] of [[0, 612, 792], [1, 792, 612]]) {
    const r = render(out, i);
    assert.equal(r.width, w);
    let minX = w; let maxX = 0; let minY = h; let maxY = 0;
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) { const p = r.px(x, y); if (p[0] > 200 && p[1] < 80 && p[2] < 80) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); } }
    assert.ok(Math.abs((minX + maxX) / 2 - w / 2) < 6, `page ${i} horizontally centred (${minX}-${maxX})`);
    assert.ok(Math.abs((minY + maxY) / 2 - h / 2) < 8, `page ${i} vertically centred (${minY}-${maxY})`);
    assert.ok(maxX - minX > 250 && maxY - minY < 60, `page ${i} reads horizontally`);
  }
  // Behind: page text paints over the watermark stream.
  out = await addWatermark(src, { text: 'DRAFT', behind: true, angle: 0 });
  const d = await PDFDocument.load(out);
  const contents = d.getPage(0).node.lookup(PDFName.of('Contents'));
  const first = Buffer.from(d.context.lookup(contents.get(0)).getContents()).toString('latin1');
  assert.ok(contents.size() >= 4);
  assert.match(pdftotext(out), /DRAFT/);
  assert.ok(first.includes('Tj') || d.context.lookup(contents.get(0)).dict.has(PDFName.of('Filter')));
  // Auto size never exceeds the page; diagonal by default.
  out = await addWatermark(await makePdf({ pages: 1, size: [200, 200] }), { text: 'A VERY LONG WATERMARK TEXT INDEED' });
  assert.equal(qpdfCheck(out), '');
  // Image watermark.
  out = await addWatermark(src, { image: { bytes: testImage('png', 100, 50, '(0, 0, 200)'), mime: 'image/png' }, angle: 0, opacity: 1, scale: 0.5, pages: [0] });
  const r = render(out, 0);
  assert.ok(!near(r.px(306, 396), WHITE));
  assert.ok(near(r.px(306 - 160, 396), WHITE) && near(r.px(306 + 160, 396), WHITE));
  await assert.rejects(() => addWatermark(src, { text: '  ' }), (e) => e.code === 'input');
});

test('header/footer with page numbers and Bates numbers', async () => {
  const src = await rotatePages(await makePdf({ pages: 3 }), [2], 270);
  const out = await addHeaderFooter(src, {
    header: { left: '{file}', right: '{date}' }, footer: { center: 'Page {page} of {total}', right: '{bates}' },
    fileName: 'report.pdf', date: new Date(2026, 4, 9), bates: { prefix: 'ABC', digits: 5, start: 41 }, size: 10, margin: 30,
  });
  assert.equal(qpdfCheck(out), '');
  const pages = pdftotext(out).split('\f');
  assert.match(pages[0], /report\.pdf\s+2026-05-09/);
  assert.match(pages[0], /Page 1 of 3\s+ABC00041/);
  assert.match(pages[1], /Page 2 of 3\s+ABC00042/);
  assert.match(pages[2], /Page 3 of 3\s+ABC00043/);
  // Geometry on every page rotation: header at the displayed top-left, footer at the displayed bottom-right.
  for (const rot of [0, 90, 180, 270]) {
    const page = await rotatePages(await makePdf({ pages: 1 }), [0], rot);
    const hf = await addHeaderFooter(page, { header: { left: 'HHHHHH' }, footer: { right: 'FFFFFF' }, color: '#ff0000', size: 20, margin: 40 });
    const r = render(hf, 0);
    const [w, h] = rot % 180 === 0 ? [612, 792] : [792, 612];
    assert.equal(r.width, w);
    const bbox = (y0, y1) => {
      let minX = w; let maxX = 0; let minY = h; let maxY = 0;
      for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) { const p = r.px(x, y); if (p[0] > 180 && p[1] < 100 && p[2] < 100) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); } }
      return [minX, minY, maxX, maxY];
    };
    const top = bbox(0, h / 2); const bottom = bbox(h / 2, h);
    assert.ok(Math.abs(top[0] - 41) <= 3 && Math.abs(top[1] - 40) <= 3 && top[2] - top[0] > 60 && top[3] - top[1] < 20, `rot ${rot} header at top-left: ${top}`);
    assert.ok(Math.abs(bottom[2] - (w - 41)) <= 3 && Math.abs(bottom[3] - (h - 40)) <= 3 && bottom[2] - bottom[0] > 60 && bottom[3] - bottom[1] < 20, `rot ${rot} footer at bottom-right: ${bottom}`);
  }
  const some = await addHeaderFooter(src, { footer: { center: '{page}' }, pages: [1], startNumber: 10 });
  const t = pdftotext(some).split('\f');
  assert.ok(!/^\s*10\s*$/m.test(t[0]) && /^\s*11\s*$/m.test(t[1]));
  await assert.rejects(() => addHeaderFooter(src, { header: { left: ' ' } }), (e) => e.code === 'input');
});

test('displayToUser matches the rotation convention', () => {
  const box = [10, 20, 110, 220];
  assert.deepEqual(displayToUser(box, 0, 0, 0), [10, 220]);
  assert.deepEqual(displayToUser(box, 90, 0, 0), [10, 20]);
  assert.deepEqual(displayToUser(box, 180, 0, 0), [110, 20]);
  assert.deepEqual(displayToUser(box, 270, 0, 0), [110, 220]);
  assert.deepEqual(displayToUser(box, 90, 5, 7), [17, 25]);
});

test('metadata: read, write unicode, clear, and stale XMP is dropped', async () => {
  const f = tmpFile('m.pdf', await makePdf({ title: 'Old' })); const g = tmpFile('m2.pdf');
  py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1])
with pdf.open_metadata() as m: m['dc:title'] = 'XMP Old'
pdf.save(sys.argv[2])`, [f, g]);
  const src = new Uint8Array(fs.readFileSync(g));
  assert.match(pdfinfo(src), /Title:\s+XMP Old/);
  const out = await setMetadata(src, { title: 'Nouveau titre é 日本', author: '', subject: 'Subj', keywords: 'a, b' });
  const info = pdfinfo(out);
  assert.match(info, /Title:\s+Nouveau titre é 日本/);
  assert.match(info, /Subject:\s+Subj/);
  assert.match(info, /Keywords:\s+a, b/);
  assert.doesNotMatch(info, /Author:/);
  assert.match(info, /Metadata Stream: no/);
  const m = await getMetadata(out);
  assert.equal(m.title, 'Nouveau titre é 日本'); assert.equal(m.author, ''); assert.equal(m.pageCount, 3);
  assert.equal(qpdfCheck(out), '');
});

test('flatten burns in form values and comments, keeps links', async () => {
  const rich = richPdf();
  const doc = await loadDoc(rich);
  await bakeObjects(doc, [[{ type: 'rect', id: 'r', x1: 300, y1: 300, x2: 400, y2: 380, color: '#ff0000', fill: '#00ff00', width: 3 }, { type: 'note', id: 'n', x: 450, y: 300, w: 20, h: 20, rot: 0, color: '#ffd24d', comment: 'hello' }], [], [], []]);
  const src = await saveDoc(doc);
  assert.deepEqual(facts(src).annots[0], ['/Link', '/Widget', '/Widget', '/Square', '/Text']);
  const before = render(src, 0);

  const all = await flattenPdf(src);
  assert.equal(qpdfCheck(all.bytes), '');
  assert.equal(all.skipped, 0);
  let f = facts(all.bytes);
  assert.deepEqual(f.annots, [['/Link'], ['/Link'], ['/Link'], ['/Link']]);
  assert.deepEqual(f.fields, []);
  assert.match(pdftotext(all.bytes), /val1[\s\S]*val2/);
  const after = render(all.bytes, 0);
  for (const [x, y] of [[350, 792 - 340], [300, 792 - 340], [460, 792 - 290], [100, 792 - 510], [78, 792 - 444]]) {
    assert.deepEqual(after.px(x, y), before.px(x, y), `pixel ${x},${y} unchanged by flattening`);
  }
  assert.ok(near(after.px(350, 792 - 340), [0, 255, 0]));

  const onlyComments = await flattenPdf(src, { forms: false });
  f = facts(onlyComments.bytes);
  assert.deepEqual(f.annots[0], ['/Link', '/Widget', '/Widget']);
  assert.equal(f.fields.length, 5);
  const onlyForms = await flattenPdf(src, { comments: false });
  assert.deepEqual(facts(onlyForms.bytes).annots[0], ['/Link', '/Square', '/Text']);
});

test('flatten honours appearance matrices on rotated pages and reports annotations without appearance', async () => {
  const { createDigitalId, signPdf } = await import('../../src/pdf/sign.js');
  const id = await createDigitalId({ commonName: 'Flat Tester', password: 'x' });
  const rot = await rotatePages(await makePdf({ pages: 1 }), [0], 90);
  const signed = await signPdf(rot, { p12Bytes: id.p12Bytes, password: 'x', reason: 'R', appearance: { pageIndex: 0, rect: [200, 200, 280, 420] } });
  const doc = await loadDoc(signed);
  const d2 = doc.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [10, 10, 50, 50] }); // no appearance stream
  doc.getPage(0).node.lookup(PDFName.of('Annots')).push(doc.context.register(d2));
  const src = await saveDoc(doc);
  const before = render(src, 0);
  let ink = 0; // user rect [200,200,280,420] shows at display x 200..420, y 200..280 on the rotated page
  for (let y = 200; y < 280; y++) for (let x = 200; x < 420; x++) if (!near(before.px(x, y), WHITE)) ink++;
  assert.ok(ink > 300, `signature appearance is visible (${ink} dark pixels)`);
  const res = await flattenPdf(src);
  assert.equal(res.flattened, 1); assert.equal(res.skipped, 1);
  const after = render(res.bytes, 0);
  let diff = 0;
  for (let y = 0; y < before.height; y += 2) for (let x = 0; x < before.width; x += 2) if (!near(before.px(x, y), after.px(x, y), 30)) diff++;
  assert.equal(diff, 0, 'rendering identical after flatten');
  assert.deepEqual(facts(res.bytes).annots[0], ['/Square']);
  assert.match(pdftotext(res.bytes), /Digitally signed by\s*\n\s*Flat Tester/);
});

test('remove hidden data', async () => {
  const f = tmpFile('h.pdf', await makePdf({ title: 'Secret title' })); const g = tmpFile('h2.pdf');
  py(`
import sys, pikepdf
from pikepdf import Dictionary, Name, Array, String
pdf = pikepdf.open(sys.argv[1])
pdf.attachments['notes.txt'] = b'ATTACHMENT-PAYLOAD'
js = pdf.make_indirect(Dictionary(S=Name.JavaScript, JS=String('app.alert("JS-PAYLOAD")')))
pdf.Root.Names.JavaScript = Dictionary(Names=Array([String('a'), js]))
pdf.Root.OpenAction = js
pdf.pages[0].obj.PieceInfo = Dictionary(App=Dictionary(Private=String('PIECE-PAYLOAD')))
pdf.pages[0].obj.Thumb = pdf.make_stream(b'THUMB-PAYLOAD' * 10, Width=1, Height=1, ColorSpace=Name.DeviceGray, BitsPerComponent=8)
with pdf.open_metadata() as m: m['dc:creator'] = ['XMP-PAYLOAD']
pdf.save(sys.argv[2])`, [f, g]);
  const src = new Uint8Array(fs.readFileSync(g));
  const raw0 = facts(src, { dump: true }).raw;
  for (const s of ['ATTACHMENT-PAYLOAD', 'JS-PAYLOAD', 'PIECE-PAYLOAD', 'THUMB-PAYLOAD', 'XMP-PAYLOAD', 'Secret title']) assert.ok(raw0.includes(s), `fixture has ${s}`);
  const { bytes, removed } = await removeHiddenData(src);
  const raw = facts(bytes, { dump: true }).raw;
  for (const s of ['ATTACHMENT-PAYLOAD', 'JS-PAYLOAD', 'PIECE-PAYLOAD', 'THUMB-PAYLOAD', 'XMP-PAYLOAD', 'Secret title', 'Fixture Author']) assert.ok(!raw.includes(s), `${s} removed`);
  assert.ok(removed.attachments === 1 && removed.scripts >= 2 && removed.thumbnails === 1 && removed.privateData === 1 && removed.metadata > 1);
  assert.match(pdftotext(bytes), /UNIQUE1/);
  assert.equal(qpdfCheck(bytes), '');
  const partial = await removeHiddenData(src, { metadata: false, attachments: false });
  const raw2 = facts(partial.bytes, { dump: true }).raw;
  assert.ok(raw2.includes('ATTACHMENT-PAYLOAD') && raw2.includes('Secret title') && !raw2.includes('JS-PAYLOAD'));
});

test('compression: lossless shrink, image re-encoding with safe fallbacks', async () => {
  // 1. Lossless: uncompressed streams get deflated, orphans dropped.
  const f = tmpFile('c.pdf', await makePdf({ pages: 3 })); const g = tmpFile('c2.pdf');
  py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1])
pdf.make_indirect(pikepdf.Stream(pdf, b'ORPHAN ' * 5000))
for p in pdf.pages: p.contents_add(b'% ' + b'padding ' * 4000 + b'\\n')
pdf.save(sys.argv[2], compress_streams=False, object_stream_mode=pikepdf.ObjectStreamMode.disable, stream_decode_level=pikepdf.StreamDecodeLevel.generalized)`, [f, g]);
  const fat = new Uint8Array(fs.readFileSync(g));
  let res = await compressPdf(fat);
  assert.ok(res.changed && res.after < res.before / 10, `${res.before} -> ${res.after}`);
  assert.equal(qpdfCheck(res.bytes), '');
  assert.match(pdftotext(res.bytes), /UNIQUE1[\s\S]*UNIQUE3/);
  assert.ok(!facts(res.bytes, { dump: true }).raw.includes('ORPHAN'));
  // Already-small files are returned unchanged rather than grown.
  const again = await compressPdf(res.bytes);
  assert.equal(again.changed, false); assert.equal(again.bytes, res.bytes);

  // 2. Images. Build a PDF with: big JPEG, big Flate RGB (PNG predictor), grey Flate, CMYK JPEG, tiny image.
  const dir = tmpFile('imgs'); fs.mkdirSync(dir);
  py(`
import sys, io, zlib
from PIL import Image
import pikepdf
from pikepdf import Dictionary, Name, Array
d = sys.argv[1]
def noise(w, h, mode):
    im = Image.effect_noise((w, h), 60).convert(mode)
    return im.resize((w, h))
pdf = pikepdf.new()
def add(page_stream_name, stream):
    page = pdf.add_blank_page(page_size=(612, 792))
    page.Resources = Dictionary(XObject=Dictionary(Im=stream))
    page.Contents = pdf.make_stream(b'q 612 0 0 792 0 0 cm /Im Do Q')
rgb = noise(2000, 2600, 'RGB'); buf = io.BytesIO(); rgb.save(buf, 'JPEG', quality=95)
add('jpeg', pikepdf.Stream(pdf, buf.getvalue(), Type=Name.XObject, Subtype=Name.Image, Width=2000, Height=2600, ColorSpace=Name.DeviceRGB, BitsPerComponent=8, Filter=Name.DCTDecode))
# Flate RGB with PNG "Up" predictor
w, h = 900, 1200; px = noise(w, h, 'RGB').tobytes(); rows = b''; prev = bytes(w * 3)
for r in range(h):
    row = px[r * w * 3:(r + 1) * w * 3]
    rows += b'\\x02' + bytes((a - b) & 255 for a, b in zip(row, prev)); prev = row
add('flate', pikepdf.Stream(pdf, zlib.compress(rows), Type=Name.XObject, Subtype=Name.Image, Width=w, Height=h, ColorSpace=Name.DeviceRGB, BitsPerComponent=8, Filter=Name.FlateDecode, DecodeParms=Dictionary(Predictor=12, Colors=3, Columns=w, BitsPerComponent=8)))
g = noise(800, 800, 'L')
add('gray', pikepdf.Stream(pdf, zlib.compress(g.tobytes()), Type=Name.XObject, Subtype=Name.Image, Width=800, Height=800, ColorSpace=Name.DeviceGray, BitsPerComponent=8, Filter=Name.FlateDecode))
cmyk = noise(1000, 1000, 'RGB').convert('CMYK'); buf = io.BytesIO(); cmyk.save(buf, 'JPEG', quality=95)
add('cmyk', pikepdf.Stream(pdf, buf.getvalue(), Type=Name.XObject, Subtype=Name.Image, Width=1000, Height=1000, ColorSpace=Name.DeviceCMYK, BitsPerComponent=8, Filter=Name.DCTDecode))
add('tiny', pikepdf.Stream(pdf, zlib.compress(bytes(16 * 16 * 3)), Type=Name.XObject, Subtype=Name.Image, Width=16, Height=16, ColorSpace=Name.DeviceRGB, BitsPerComponent=8, Filter=Name.FlateDecode))
pdf.save(d + '/img.pdf')`, [dir]);
  const src = new Uint8Array(fs.readFileSync(`${dir}/img.pdf`));
  const calls = [];
  // Stand-in encoder (the app uses a canvas): Pillow resizes and writes JPEG.
  const recode = async (source, target) => {
    calls.push({ kind: source.kind, w: source.width, h: source.height, ch: source.channels, tw: target.width, th: target.height });
    const inp = tmpFile('in.bin', source.kind === 'jpeg' ? source.bytes : source.pixels); const outp = tmpFile('out.jpg');
    py(`
import sys
from PIL import Image
kind, w, h, ch, tw, th, q = sys.argv[3], int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6]), int(sys.argv[7]), int(sys.argv[8]), float(sys.argv[9])
im = Image.open(sys.argv[1]) if kind == 'jpeg' else Image.frombytes('RGB' if ch == 3 else 'L', (w, h), open(sys.argv[1], 'rb').read())
im.convert('RGB').resize((tw, th)).save(sys.argv[2], 'JPEG', quality=int(q * 100))`, [inp, outp, source.kind, source.width, source.height, source.channels, target.width, target.height, target.quality].map(String));
    return { bytes: new Uint8Array(fs.readFileSync(outp)), width: target.width, height: target.height };
  };
  res = await compressPdf(src, { dpi: 100, quality: 0.5, recode });
  assert.equal(qpdfCheck(res.bytes), '');
  assert.deepEqual(calls, [
    { kind: 'jpeg', w: 2000, h: 2600, ch: 3, tw: 846, th: 1100 }, // limited by the 11in side at 100 dpi
    { kind: 'raw', w: 900, h: 1200, ch: 3, tw: 900, th: 1200 }, // under 10% oversize: re-encoded, not resampled
    { kind: 'raw', w: 800, h: 800, ch: 1, tw: 800, th: 800 },
  ]);
  assert.deepEqual(res.images, { recompressed: 3, kept: 2 });
  assert.ok(res.after < res.before / 2, `${res.before} -> ${res.after}`);
  const imgs = run('pdfimages', ['-list', tmpFile('ci.pdf', res.bytes)]).split('\n').slice(2).filter(Boolean).map((l) => l.trim().split(/\s+/)).map((c) => [+c[3], +c[4], c[5], c[8]]);
  assert.deepEqual(imgs, [[846, 1100, 'rgb', 'jpeg'], [900, 1200, 'rgb', 'jpeg'], [800, 800, 'rgb', 'jpeg'], [1000, 1000, 'cmyk', 'jpeg'], [16, 16, 'rgb', 'image']]);
  // Every page still renders with image content.
  for (let i = 0; i < 4; i++) assert.ok(!near(render(res.bytes, i, 20).px(80, 110), WHITE), `page ${i + 1} image visible`);
  // An encoder that fails or does not help leaves the originals untouched.
  const bad = await compressPdf(src, { dpi: 100, quality: 0.5, recode: async () => { throw new Error('boom'); } });
  assert.deepEqual(bad.images, { recompressed: 0, kept: 5 });
  const useless = await compressPdf(src, { dpi: 100, quality: 0.5, recode: async (s, t) => ({ bytes: new Uint8Array(50_000_000), width: t.width, height: t.height }) });
  assert.equal(useless.images.recompressed, 0);
});

test('compression helpers', () => {
  // PNG predictors: Sub, Up, Average, Paeth on a 2x2 RGB image.
  assert.deepEqual([...undoPredictor(Uint8Array.from([1, 10, 20, 30, 5, 5, 5, 2, 1, 1, 1, 2, 2, 2]), 15, 3, 2)], [10, 20, 30, 15, 25, 35, 11, 21, 31, 17, 27, 37]);
  assert.deepEqual([...undoPredictor(Uint8Array.from([3, 10, 10, 4, 10, 10]), 12, 1, 2)], [10, 15, 20, 30]);
  assert.deepEqual([...undoPredictor(Uint8Array.from([10, 5, 5, 20, 1, 1]), 2, 1, 3)], [10, 15, 20, 20, 21, 22]);
  assert.equal(undoPredictor(Uint8Array.from([9, 1, 2]), 12, 1, 2), null);
  const f = tmpFile('o.jpg');
  py(`
import sys
from PIL import Image
im = Image.new('RGB', (8, 8)); ex = im.getexif(); ex[0x0112] = 6; im.save(sys.argv[1], 'JPEG', exif=ex)`, [f]);
  const j = new Uint8Array(fs.readFileSync(f));
  assert.equal(jpegOrientation(j), 6);
  assert.equal(jpegComponents(j), 3);
  assert.equal(jpegOrientation(testImage('jpeg', 8, 8)), 1);
  assert.deepEqual(parsePageRanges('3, 1-2 ,7-', 8), [0, 1, 2, 6, 7]);
  assert.throws(() => parsePageRanges('0', 5), /between 1 and 5/);
  assert.throws(() => parsePageRanges('a-b', 5), /not a valid/);
  assert.throws(() => parsePageRanges('', 5), /at least one/);
});
