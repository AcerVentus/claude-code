import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument } from '@cantoo/pdf-lib';
import { makePdf, richPdf, facts, pdftotext, qpdfCheck, py, tmpFile, testImage, render, near } from './helpers.js';
import { bakeObjects, importEditable, removeAnnotations, measureLines, isEncodable, fontKey } from '../../src/pdf/bake.js';
import { loadDoc, saveDoc } from '../../src/pdf/lib.js';
import { rotatePages, duplicatePages } from '../../src/pdf/pages.js';
import { objectBounds, textBoxSize, sanitizeObject, translateObject } from '../../src/model.js';

const bake = async (bytes, pageObjects, opts) => {
  const doc = await loadDoc(bytes);
  await bakeObjects(doc, pageObjects, opts);
  return saveDoc(doc);
};
const annotInfo = (bytes) => JSON.parse(py(`
import sys, json, pikepdf
pdf = pikepdf.open(sys.argv[1]); out = []
for i, p in enumerate(pdf.pages):
    for a in p.get('/Annots', []):
        out.append({'page': i, 'subtype': str(a.Subtype), 'rect': [round(float(x), 2) for x in a.Rect],
                    'contents': str(a.get('/Contents', '')), 'author': str(a.get('/T', '')), 'hasAP': '/AP' in a and '/N' in a.AP,
                    'quads': [round(float(x), 2) for x in a.get('/QuadPoints', [])], 'nm': str(a.get('/NM', '')),
                    'c': [round(float(x), 3) for x in a.get('/C', [])], 'p_ok': ('/P' not in a) or a.P.objgen == p.objgen})
print(json.dumps(out))`, [tmpFile('a.pdf', bytes)]));

const WHITE = [255, 255, 255];
const meta = { author: 'Zoë Tester', created: '2026-01-02T03:04:05.000Z', modified: '2026-01-02T03:04:05.000Z' };
const OBJECTS = [
  { type: 'highlight', id: 'h1', quads: [[100, 620, 300, 620, 100, 600, 300, 600]], color: '#ffe14d', opacity: 1, comment: 'Look here ü', ...meta },
  { type: 'underline', id: 'u1', quads: [[100, 560, 300, 560, 100, 540, 300, 540]], color: '#00aa00', opacity: 1, ...meta },
  { type: 'strikeout', id: 's1', quads: [[100, 520, 300, 520, 100, 500, 300, 500]], color: '#ff0000', opacity: 1, ...meta },
  { type: 'note', id: 'n1', x: 400, y: 700, w: 20, h: 20, rot: 0, color: '#ffd24d', comment: 'A sticky note\nwith two lines', ...meta },
  { type: 'ink', id: 'i1', paths: [[350, 400, 400, 450, 450, 400, 500, 450], [520, 420, 520, 420]], color: '#0000ff', width: 4, opacity: 1, ...meta },
  { type: 'rect', id: 'r1', x1: 100, y1: 300, x2: 200, y2: 380, color: '#ff0000', fill: '#00ff00', width: 3, opacity: 1, ...meta },
  { type: 'ellipse', id: 'e1', x1: 250, y1: 300, x2: 350, y2: 380, color: '#800080', width: 2, opacity: 0.5, ...meta },
  { type: 'line', id: 'l1', x1: 100, y1: 250, x2: 300, y2: 250, color: '#000000', width: 2, opacity: 1, ...meta },
  { type: 'arrow', id: 'a1', x1: 100, y1: 200, x2: 300, y2: 220, color: '#ff8800', width: 2, opacity: 1, comment: 'points', ...meta },
];

test('comments become standard annotations that render where expected', async () => {
  const src = await makePdf({ pages: 2 });
  const out = await bake(src, [OBJECTS, []]);
  assert.equal(qpdfCheck(out), '');
  const a = annotInfo(out);
  assert.deepEqual(a.map((x) => x.subtype), ['/Highlight', '/Underline', '/StrikeOut', '/Text', '/Ink', '/Square', '/Circle', '/Line', '/Line']);
  assert.ok(a.every((x) => x.hasAP && x.p_ok && x.page === 0 && x.author === 'Zoë Tester'));
  assert.deepEqual(a[0].rect, [100, 600, 300, 620]);
  assert.deepEqual(a[0].quads, [100, 620, 300, 620, 100, 600, 300, 600]);
  assert.equal(a[0].contents, 'Look here ü');
  assert.equal(a[3].contents, 'A sticky note\nwith two lines');
  assert.deepEqual(a[3].rect, [400, 680, 420, 700]);
  assert.deepEqual(a[5].rect, [98.5, 298.5, 201.5, 381.5]);
  // Rendered by an independent renderer (poppler), 72 dpi so 1px = 1pt, y flipped.
  const r = render(out, 0);
  const at = (x, y) => r.px(x, 792 - y);
  assert.ok(near(at(200, 610), [255, 225, 77]), `highlight ${at(200, 610)}`);
  assert.ok(near(at(200, 630), WHITE));
  assert.ok(near(at(200, 541.6), [0, 170, 0], 60), `underline ${at(200, 541.6)}`);
  assert.ok(near(at(200, 508), [255, 0, 0], 60), `strikeout ${at(200, 508)}`);
  assert.ok(near(at(150, 340), [0, 255, 0]), 'rect fill');
  assert.ok(near(at(100, 340), [255, 0, 0], 60), 'rect border');
  assert.ok(near(at(300, 340), WHITE), 'ellipse is not filled');
  assert.ok(near(at(350, 340), [192, 128, 192], 50), `ellipse border at 50% ${at(350, 340)}`);
  assert.ok(near(at(200, 250), [0, 0, 0]), 'line');
  assert.ok(near(at(200, 210), [255, 136, 0], 60), 'arrow shaft');
  assert.ok(near(at(520, 420), [0, 0, 255], 60), 'ink dot');
  assert.ok(near(at(410, 692), [255, 210, 77], 60), `note icon ${at(410, 692)}`);
  assert.match(pdftotext(out), /UNIQUE1/);
});

test('round trip: our annotations come back as the same editable objects', async () => {
  const src = await makePdf({ pages: 2 });
  const second = { ...OBJECTS[3], id: 'n2' };
  const out = await bake(src, [OBJECTS, [second]]);
  const { bytes, pageObjects } = await importEditable(out);
  assert.deepEqual(pageObjects, [OBJECTS, [second]]);
  assert.deepEqual(annotInfo(bytes), []);
  assert.equal(qpdfCheck(bytes), '');
  // Baking again gives the same annotations (no duplication over save/open cycles).
  const again = await bake(bytes, pageObjects);
  assert.deepEqual(annotInfo(again), annotInfo(out));
  // A file without our annotations is returned untouched.
  const plain = await importEditable(src);
  assert.equal(plain.bytes, src);
  assert.deepEqual(plain.pageObjects, [[], []]);
});

test('annotations changed by another program are not misread', async () => {
  const src = await makePdf({ pages: 1 });
  const out = await bake(src, [[OBJECTS[0], OBJECTS[3]]]);
  const f = tmpFile('m.pdf', out); const g = tmpFile('m2.pdf');
  py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1])
a = pdf.pages[0].Annots
a[0].Rect = pikepdf.Array([10, 10, 50, 30])           # moved elsewhere
a[1].Contents = pikepdf.String('edited elsewhere')      # comment text edited
pdf.save(sys.argv[2])`, [f, g]);
  const { default: fs } = await import('node:fs');
  const { bytes, pageObjects } = await importEditable(new Uint8Array(fs.readFileSync(g)));
  assert.equal(pageObjects[0].length, 1);
  assert.equal(pageObjects[0][0].type, 'note');
  assert.equal(pageObjects[0][0].comment, 'edited elsewhere');
  assert.deepEqual(annotInfo(bytes).map((x) => x.subtype), ['/Highlight']);
});

test('text, images and whiteout become page content, upright on rotated pages', async () => {
  const png = testImage('png', 60, 30, '(0, 160, 0)');
  const assets = new Map([['img1', { bytes: png, mime: 'image/png' }]]);
  const lines = await measureLines('Added text ÄÖ€\nsecond line', 'Helvetica', 20);
  const size = textBoxSize(lines, 20);
  const mk = (rot, x, y) => [
    { type: 'whiteout', id: 'w', x1: 60, y1: 680, x2: 360, y2: 720, color: '#ffffff' },
    { type: 'text', id: 't', x, y, ...size, rot, text: 'Added text ÄÖ€\nsecond line', size: 20, font: 'Helvetica', bold: false, italic: false, color: '#cc0000' },
    { type: 'image', id: 'im', x: 300, y: 300, w: 120, h: 60, rot, asset: 'img1' },
  ];
  const src = await makePdf({ pages: 1 });
  // Unrotated page.
  let out = await bake(src, [mk(0, 100, 500)], { assets });
  assert.equal(qpdfCheck(out), '');
  let txt = pdftotext(out);
  assert.match(txt, /Added text ÄÖ€/);
  assert.match(txt, /second line/);
  let r = render(out, 0);
  assert.ok(near(r.px(100, 792 - 700), WHITE), 'whiteout covers the original heading');
  assert.ok(near(r.px(360, 792 - 270), [0, 160, 0], 60) || near(r.px(360, 792 - 270), [0, 0, 255], 60), 'image drawn');
  assert.ok(near(r.px(295, 792 - 270), WHITE) && near(r.px(425, 792 - 270), WHITE) && near(r.px(360, 792 - 305), WHITE) && near(r.px(360, 792 - 235), WHITE), 'image bounds');
  // The original (whited-out) text is still in the file: whiteout is cosmetic, not redaction.
  assert.match(txt, /UNIQUE1/);

  // Page rotated 90 clockwise: objects created with rot=90 must read upright.
  const rot = await rotatePages(src, [0], 90);
  out = await bake(rot, [mk(90, 300, 100)], { assets });
  txt = pdftotext(out);
  assert.match(txt, /Added text ÄÖ€\s*\n\s*second line/);
  r = render(out, 0);
  assert.equal(r.width, 792);
  // user (x, y) on a 90-rotated letter page shows at display (y, x).
  const img = { x: 300, y: 300, w: 120, h: 60, rot: 90 };
  const b = objectBounds({ type: 'image', ...img });
  assert.deepEqual(b, [300, 300, 360, 420]);
  const inside = r.px((b[1] + b[3]) / 2, (b[0] + b[2]) / 2);
  assert.ok(!near(inside, WHITE), 'image visible on rotated page');
  assert.ok(near(r.px(b[1] - 5, 330), WHITE) && near(r.px(b[3] + 5, 330), WHITE) && near(r.px(360, b[0] - 5), WHITE) && near(r.px(360, b[2] + 5), WHITE));
});

test('text that the built-in fonts cannot encode is drawn from a supplied raster, never dropped', async () => {
  assert.equal(await isEncodable('Grüße €5'), true);
  assert.equal(await isEncodable('日本語'), false);
  const src = await makePdf({ pages: 1 });
  const t = { type: 'text', id: 'tj', x: 100, y: 400, w: 120, h: 30, rot: 0, text: '日本語', size: 20, font: 'Helvetica', bold: false, italic: false, color: '#000000' };
  const raster = testImage('png', 240, 60, '(10, 10, 10)');
  let out = await bake(src, [[t]], { rasters: new Map([['tj', { bytes: raster }]]) });
  const r = render(out, 0);
  assert.ok(!near(r.px(160, 792 - 385), WHITE), 'raster drawn in the text box');
  // Without a raster the text is still written (with placeholders) rather than failing the save.
  out = await bake(src, [[t]]);
  assert.match(pdftotext(out), /\?\?\?/);
  assert.equal(fontKey({ font: 'Times', bold: true, italic: true }), 'TimesRomanBoldItalic');
  assert.equal(fontKey({ font: 'Nope' }), 'Helvetica');
});

test('drawing on a duplicated page does not bleed onto its twin', async () => {
  const dup = await duplicatePages(await makePdf({ pages: 1 }), [0]);
  const t = { type: 'text', id: 't', x: 100, y: 300, w: 100, h: 30, rot: 0, text: 'ONLYHERE', size: 20, font: 'Helvetica', color: '#000000' };
  const out = await bake(dup, [[], [t]]);
  const pagesText = pdftotext(out).split('\f');
  assert.ok(!pagesText[0].includes('ONLYHERE'));
  assert.ok(pagesText[1].includes('ONLYHERE'));
  // Even when a (foreign) file shares one /Contents array object between two pages.
  const d = await PDFDocument.load(await makePdf({ pages: 2 }));
  const [p0, p1] = d.getPages();
  const { PDFName } = await import('@cantoo/pdf-lib');
  const own = p0.node.lookup(PDFName.of('Contents'));
  const shared = d.context.register(d.context.obj(own.asArray ? own.asArray().slice() : [p0.node.get(PDFName.of('Contents'))]));
  p0.node.set(PDFName.of('Contents'), shared); p1.node.set(PDFName.of('Contents'), shared);
  const out2 = await bake(await d.save(), [[t], []]);
  const t2 = pdftotext(out2).split('\f');
  assert.ok(t2[0].includes('ONLYHERE') && !t2[1].includes('ONLYHERE'));
});

test('existing annotations survive; removing by object number takes replies and popups along', async () => {
  const rich = richPdf();
  const out = await bake(rich, [[OBJECTS[0]], [], [], []]);
  const f = facts(out);
  assert.deepEqual(f.annots[0], ['/Link', '/Widget', '/Widget', '/Highlight']);
  const src = tmpFile('rp.pdf', await makePdf({ pages: 1 })); const dst = tmpFile('rp2.pdf');
  const nums = JSON.parse(py(`
import sys, json, pikepdf
from pikepdf import Dictionary, Name, Array, String
pdf = pikepdf.open(sys.argv[1]); p = pdf.pages[0]
note = pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Text, Rect=Array([10, 10, 30, 30]), Contents=String('parent')))
popup = pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Popup, Rect=Array([40, 10, 140, 60]), Parent=note))
note.Popup = popup
reply = pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Text, Rect=Array([10, 10, 30, 30]), Contents=String('reply'), IRT=note))
other = pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Text, Rect=Array([200, 10, 230, 30]), Contents=String('unrelated')))
p.obj.Annots = Array([note, popup, reply, other])
pdf.save(sys.argv[2], object_stream_mode=pikepdf.ObjectStreamMode.disable)
pdf2 = pikepdf.open(sys.argv[2])
print(json.dumps([a.objgen[0] for a in pdf2.pages[0].Annots]))`, [src, dst]));
  const { default: fs } = await import('node:fs');
  const cleaned = await removeAnnotations(new Uint8Array(fs.readFileSync(dst)), [{ page: 0, num: nums[0] }]);
  assert.deepEqual(annotInfo(cleaned).map((x) => x.contents), ['unrelated']);
  assert.ok(!facts(cleaned, { dump: true }).raw.includes('reply'));
});

test('model helpers', () => {
  const moved = translateObject(OBJECTS[0], 10, -5);
  assert.deepEqual(moved.quads[0], [110, 615, 310, 615, 110, 595, 310, 595]);
  assert.deepEqual(OBJECTS[0].quads[0][0], 100);
  assert.equal(sanitizeObject({ type: 'evil', x: 1 }), null);
  assert.equal(sanitizeObject({ type: 'ink', paths: [[1, 'a']] }), null);
  assert.equal(sanitizeObject({ type: 'rect', x1: 0, y1: 0, x2: NaN, y2: 5 }), null);
  const s = sanitizeObject({ type: 'rect', id: 'x', x1: 0, y1: 0, x2: 5, y2: 5, color: 'javascript:alert(1)', width: 9999, junk: { a: 1 } });
  assert.deepEqual(s, { type: 'rect', id: 'x', width: 60, x1: 0, y1: 0, x2: 5, y2: 5, color: '#e02020' });
  for (const o of OBJECTS) assert.deepEqual(sanitizeObject(o), o);
});

test('redaction marks are saved as redaction annotations and come back as marks', async () => {
  const base = await makePdf();
  const marks = [[{ type: 'redact', id: 'r1', x1: 60, y1: 690, x2: 400, y2: 730 }, { type: 'rect', id: 'q1', x1: 50, y1: 50, x2: 90, y2: 90, color: '#e02020', width: 2, opacity: 1 }], [], [{ type: 'redact', id: 'r2', x1: 300, y1: 100, x2: 200, y2: 50 }]];
  const out = await bake(base, marks);
  assert.equal(qpdfCheck(out), '');
  const info = annotInfo(out);
  assert.deepEqual(info.map((a) => [a.page, a.subtype, a.hasAP, a.p_ok]), [[0, '/Redact', true, true], [0, '/Square', true, true], [2, '/Redact', true, true]]);
  assert.deepEqual(info[0].rect, [60, 690, 400, 730]);
  assert.deepEqual(info[2].rect, [200, 50, 300, 100]);
  // A mark removes nothing: the text under it is still in the file.
  assert.match(pdftotext(out), /UNIQUE1/);
  // The mark shows on the page (darkened area) in an independent renderer.
  const img = render(out, 0, 72);
  assert.ok(near(img.px(200, 792 - 705), [166, 166, 166], 30), `mark is drawn: ${img.px(200, 792 - 705)}`);
  const back = await importEditable(out);
  assert.deepEqual(back.pageObjects.map((l) => l.map((o) => [o.type, o.id])), [[['redact', 'r1'], ['rect', 'q1']], [], [['redact', 'r2']]]);
  assert.deepEqual([back.pageObjects[0][0].x1, back.pageObjects[0][0].y2], [60, 730]);
  assert.equal(annotInfo(back.bytes).length, 0);
  // A payload that claims to be a mark on a different kind of annotation is not trusted.
  const forgedPath = tmpFile('forged.pdf');
  py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1]); a = pdf.pages[0].Annots[0]; a.Subtype = pikepdf.Name('/Square'); pdf.save(sys.argv[2])
`, [tmpFile('rin.pdf', out), forgedPath]);
  const again = await importEditable(new Uint8Array(fs.readFileSync(forgedPath)));
  assert.deepEqual(again.pageObjects[0].map((o) => o.type), ['rect']);
});
