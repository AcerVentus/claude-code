// Files: the PNG reader and writer, the app's own project file, and Photoshop files.
// Every file we write is opened by another program's library (Pillow, psd-tools, Python's zipfile),
// and files written by those are opened by ours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmp, oracle, png, sha, picture, noise, flat, maxDiff, same, fingerprint, Bitmap, Mask, fs, path } from './helpers-core.mjs';
import { encodePng, decodePng, isPng, pngHasColorInfo } from '../app/js/core/png.js';
import { saveProject, loadProject, isProject } from '../app/js/core/project.js';
import { readPsdDocument, writePsdDocument, isPsd } from '../app/js/core/psd.js';
import { documentFromBitmap, newDocument, UserError } from '../app/js/core/document.js';
import { flatten } from '../app/js/core/render.js';
import * as ops from '../app/js/core/ops.js';
import * as S from '../app/js/core/selection.js';

const agPsd = createRequire(import.meta.url)('ag-psd');
const userError = (fn, re) => assert.throws(fn, (e) => e instanceof UserError && (!re || re.test(e.message)), String(re));
const rgbaOf = (bmp) => sha(bmp.data);

test('PNG files we write are read by Pillow as exactly the same pixels', () => {
  const cases = { opaque: picture(53, 31, 1), soft: picture(53, 31, 2, 'soft'), random: noise(40, 27, 3), one: flat(1, 1, [1, 2, 3, 4]), wide: noise(300, 2, 4), tall: noise(2, 300, 5), clear: new Bitmap(9, 9), big: picture(640, 480, 6, 'soft') };
  for (const [name, bmp] of Object.entries(cases)) {
    const file = png(bmp, `enc-${name}`), r = oracle('rgba-hash', file);
    assert.deepEqual(r.size, [bmp.w, bmp.h], name); assert.equal(r.format, 'PNG');
    assert.equal(r.sha, rgbaOf(bmp), `${name}: Pillow sees other pixels`);
    assert.equal(r.mode, name === 'opaque' ? 'RGB' : 'RGBA', `${name} is stored as ${r.mode}`);
    const back = decodePng(fs.readFileSync(file));
    assert.ok(back.w === bmp.w && back.h === bmp.h && sha(back.data) === rgbaOf(bmp), `${name}: our own reader gives other pixels`);
  }
  const m = S.ellipseMask(47, 33, 3, 4, 30, 20), file = png(m, 'enc-mask'), r = oracle('gray-hash', file);
  assert.equal(r.mode, 'L'); assert.equal(r.sha, sha(m.data));
  const mb = decodePng(fs.readFileSync(file), { asMask: true });
  assert.ok(mb instanceof Mask && sha(mb.data) === sha(m.data));
  assert.equal(isPng(fs.readFileSync(file)), true); assert.equal(isPng(new Uint8Array([1, 2, 3])), false);
  assert.equal(pngHasColorInfo(fs.readFileSync(file)), false);
});

test('PNG files of every kind written by Pillow are read correctly', () => {
  const dir = path.join(tmp, 'pngs'); fs.mkdirSync(dir);
  const want = oracle('makepngs', dir);
  assert.ok(Object.keys(want).length >= 10);
  for (const [name, hash] of Object.entries(want)) {
    const bmp = decodePng(fs.readFileSync(path.join(dir, `${name}.png`)));
    assert.equal(rgbaOf(bmp), hash, `${name}.png is read differently from Pillow`);
  }
});

test('damaged and unusual PNG files give a clear message, never a crash', () => {
  const good = encodePng(picture(40, 30, 7, 'soft'));
  userError(() => decodePng(new Uint8Array(20)), /not a PNG/);
  for (const cut of [9, 20, 33, 60, good.length - 13]) userError(() => decodePng(good.slice(0, cut)), /cut short|damaged|no size/);
  assert.equal(sha(decodePng(good.slice(0, good.length - 1)).data), sha(picture(40, 30, 7, 'soft').data), 'only the end marker is cut: the picture is all there');
  const flipped = good.slice(); flipped[good.length - 40] ^= 0xff; // inside the compressed data
  try { decodePng(flipped); } catch (e) { assert.ok(e instanceof UserError, `a damaged file should give a UserError, got ${e}`); }
  const huge = good.slice(); new DataView(huge.buffer).setUint32(16, 2000000000); // claims to be two thousand million pixels wide
  userError(() => decodePng(huge));
  let seed = 99; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 300; i++) {
    const b = good.slice(); for (let k = 0; k < 1 + (i % 4); k++) b[8 + Math.floor(rnd() * (b.length - 8))] = Math.floor(rnd() * 256);
    try { const r = decodePng(b); assert.ok(r.w === 40 && r.h === 30); } catch (e) { assert.ok(e instanceof UserError, `try ${i}: ${e && e.stack}`); }
  }
});

function layered() {
  const d = documentFromBitmap(picture(64, 48, 21));
  ops.addImageLayer(d, picture(30, 26, 22, 'soft'), 'Soft piece', -6, 30); ops.setLayerProps(d, d.activeId, { blend: 'overlay', opacity: 0.63 });
  ops.addMask(d, d.activeId, 'reveal'); const s = ops.beginStroke(d, 5, 40, { tool: 'brush', color: [0, 0, 0, 255], size: 9 }); s.to(15, 44); s.finish();
  ops.addImageLayer(d, noise(12, 12, 23), 'Hidden "noise" ü 日本', 40, 4); ops.setLayerProps(d, d.activeId, { visible: false, locked: true });
  const t = ops.addTextLayer(d, { text: 'Hello\nworld', font: 'Georgia', size: 14, color: '#102030', bold: true, x: 4, y: 5 }, { bmp: picture(40, 20, 24, 'soft'), x: 4, y: 5 });
  ops.setLayerEffects(d, t.id, { ...ops.defaultEffects(), shadow: { ...ops.defaultEffects().shadow, on: true, distance: 3, size: 2 }, stroke: { ...ops.defaultEffects().stroke, on: true, size: 2, color: '#ff8800' } });
  ops.setSelection(d, S.rectMask(64, 48, 20, 0, 44, 48)); ops.addAdjustmentLayer(d, 'curves', { points: [[0, 0], [100, 140], [255, 255]] });
  ops.addAdjustmentLayer(d, 'hue-saturation', { hue: -30, saturation: 20 });
  ops.setSelection(d, S.ellipseMask(64, 48, 10, 10, 30, 20)); ops.featherSelection(d, 2);
  d.setActive(t.id);
  return d;
}

test('a project file keeps everything, exactly', () => {
  const d = layered(), bytes = saveProject(d);
  assert.equal(isProject(bytes), true); assert.equal(isProject(encodePng(flat(2, 2, [1, 1, 1, 255]))), false);
  const back = loadProject(bytes);
  assert.equal(fingerprint(back), fingerprint(d)); assert.equal(back.activeId, d.activeId);
  assert.ok(same(flatten(back), flatten(d)));
  assert.equal(back.dirty, false); assert.equal(back.canUndo, false);
  // the copy can be worked on: ids do not clash, undo works
  const l = ops.addLayer(back, 'New'); assert.ok(!d.layer(l.id)); back.undo(); assert.equal(fingerprint(back), fingerprint(d));
  // save, load, save again: the same bytes
  assert.equal(sha(saveProject(loadProject(bytes))), sha(bytes));
  // another program can open the archive, and finds the same pixels in it
  const file = path.join(tmp, 'project.insysphoto'); fs.writeFileSync(file, bytes);
  const z = oracle('zipinfo', file);
  assert.equal(z.bad, null); assert.equal(z.manifest.app, 'InSys Photo'); assert.equal(z.manifest.width, 64); assert.equal(z.manifest.layers.length, 6);
  assert.ok(z.names.includes('preview.png') && z.names.includes('selection.png') && z.names.includes('manifest.json'));
  for (const l2 of d.layers) {
    if (l2.bmp) { const im = z.images[`layers/${l2.id}.png`]; assert.deepEqual(im.size, [l2.bmp.w, l2.bmp.h]); assert.equal(im.sha, rgbaOf(l2.bmp), l2.name); }
    if (l2.mask) assert.equal(z.images[`layers/${l2.id}-mask.png`].sha, sha(l2.mask.data));
  }
  assert.equal(z.images['preview.png'].sha, rgbaOf(flatten(d)), 'the preview is the finished picture');
  assert.equal(z.manifest.layers[3].text.text, 'Hello\nworld'); assert.equal(z.manifest.layers[2].name, 'Hidden "noise" ü 日本');
  // a big picture gets a smaller preview
  const big = newDocument(3000, 500); const zb = path.join(tmp, 'big.insysphoto'); fs.writeFileSync(zb, saveProject(big));
  assert.deepEqual(oracle('zipinfo', zb).images['preview.png'].size, [1024, 171]);
});

test('a damaged or foreign project file gives a clear message', async () => {
  const { zipSync, unzipSync, strToU8, strFromU8 } = await import('../app/vendor/fflate.js');
  const bytes = saveProject(layered()), files = unzipSync(bytes);
  const variant = (change) => { const f = { ...files }, m = JSON.parse(strFromU8(f['manifest.json'])); change(m, f); if (f['manifest.json'] === files['manifest.json']) f['manifest.json'] = strToU8(JSON.stringify(m)); return zipSync(f); };
  userError(() => loadProject(bytes.slice(0, 500)), /damaged|not an InSys/);
  userError(() => loadProject(new Uint8Array(100)), /not an InSys Photo project/);
  userError(() => loadProject(zipSync({ 'hello.txt': strToU8('hi') })), /not an InSys Photo project/);
  userError(() => loadProject(variant((m, f) => { f['manifest.json'] = strToU8('{oops'); })), /damaged/);
  userError(() => loadProject(variant((m) => { m.app = 'Other'; })), /not an InSys Photo project/);
  userError(() => loadProject(variant((m) => { m.format = 99; })), /newer version/);
  userError(() => loadProject(variant((m) => { m.width = 1e9; })), /size/);
  userError(() => loadProject(variant((m, f) => { delete f['layers/1.png']; })), /missing/);
  userError(() => loadProject(variant((m) => { m.layers[0].bitmap = '../../etc/passwd'; })), /damaged/);
  userError(() => loadProject(variant((m) => { m.layers = []; })), /no layers/);
  userError(() => loadProject(variant((m, f) => { f['layers/1.png'] = f['layers/1.png'].slice(0, 50); })));
  // things a newer or sloppier writer might do are put right, not refused
  const odd = loadProject(variant((m) => { m.layers[0].opacity = 7; m.layers[0].blend = 'sparkle'; m.layers[1].id = m.layers[0].id; m.layers[4].adjust.type = 'from-the-future'; m.activeId = 12345; m.layers[3].fx = 'x'; delete m.layers[2].name; }));
  assert.equal(odd.layers.length, 5); assert.equal(odd.layers[0].opacity, 1); assert.equal(odd.layers[0].blend, 'normal'); assert.equal(new Set(odd.layers.map((l) => l.id)).size, 5);
  assert.equal(odd.active, odd.layers[4]); assert.equal(odd.layers[3].fx, null); assert.equal(odd.layers[2].name, 'Layer');
  ops.addLayer(odd); assert.equal(new Set(odd.layers.map((l) => l.id)).size, 6);
});

test('Photoshop files we write are understood by psd-tools', () => {
  const d = documentFromBitmap(picture(64, 48, 31));
  ops.addImageLayer(d, picture(30, 26, 32, 'soft'), 'Soft piece', 10, 12); ops.setLayerProps(d, d.activeId, { blend: 'multiply', opacity: 0.5 });
  ops.addImageLayer(d, noise(12, 12, 33, false), 'Hidden', 40, 4); ops.setLayerProps(d, d.activeId, { visible: false });
  ops.addImageLayer(d, picture(20, 20, 34), 'Masked', 30, 20); ops.setSelection(d, S.rectMask(64, 48, 30, 20, 10, 20)); ops.addMask(d, d.activeId, 'selection');
  const { bytes, notes } = writePsdDocument(d, agPsd);
  assert.equal(isPsd(bytes), true); assert.deepEqual(notes, []);
  const file = path.join(tmp, 'out.psd'); fs.writeFileSync(file, bytes);
  const info = oracle('psdinfo', file, png(flatten(d), 'psd-flat'));
  assert.deepEqual(info.size, [64, 48]);
  assert.deepEqual(info.layers.map((l) => [l.name, l.left, l.top, l.width, l.height, l.blend, l.visible, l.mask, l.kind]), [
    ['Background', 0, 0, 64, 48, 'normal', true, false, 'pixel'], ['Soft piece', 10, 12, 30, 26, 'multiply', true, false, 'pixel'],
    ['Hidden', 40, 4, 12, 12, 'normal', false, false, 'pixel'], ['Masked', 30, 20, 20, 20, 'normal', true, true, 'pixel']]);
  assert.ok(Math.abs(info.layers[1].opacity - 128) <= 1, `opacity ${info.layers[1].opacity}`);
  assert.ok(info.composite.max <= 3, `psd-tools puts the layers together differently: ${JSON.stringify(info.composite)}`);
  if (info.preview) assert.ok(info.preview.max <= 1, `the flat picture inside the file: ${JSON.stringify(info.preview)}`);
  // and back through our own reader: the same layers and the same picture
  const { doc: back, notes: n2 } = readPsdDocument(bytes, agPsd);
  assert.deepEqual(n2, []);
  assert.deepEqual(back.layers.map((l) => [l.name, l.x, l.y, l.bmp.w, l.bmp.h, l.blend, l.visible, !!l.mask]), d.layers.map((l) => [l.name, l.x, l.y, l.bmp.w, l.bmp.h, l.blend, l.visible, !!l.mask]));
  assert.ok(Math.abs(back.layers[1].opacity - 0.5) < 0.01);
  for (let i = 0; i < 4; i++) assert.ok(same(back.layers[i].bmp, d.layers[i].bmp), `pixels of layer ${i}`);
  assert.equal(sha(back.layers[3].mask.data), sha(d.layers[3].mask.data));
  assert.ok(maxDiff(flatten(back), flatten(d)) <= 1);
});

test('what a Photoshop file cannot hold is said, and the look is kept where possible', () => {
  const d = layered(), { bytes, notes } = writePsdDocument(d, agPsd);
  assert.equal(notes.length, 3); assert.match(notes.join(' '), /2 adjustment layers are not in the Photoshop file/); assert.match(notes.join(' '), /effects were drawn into the pixels/); assert.match(notes.join(' '), /Text was saved as pixels/);
  const { doc: back } = readPsdDocument(bytes, agPsd);
  assert.equal(back.layers.length, 4); assert.ok(back.layers.every((l) => l.kind === 'raster'));
  // without the adjustment layers the picture is the same, effects included
  const plain = layered(); plain.layers = plain.layers.filter((l) => l.kind !== 'adjust');
  assert.ok(maxDiff(flatten(back), flatten(plain)) <= 2, `differs by ${maxDiff(flatten(back), flatten(plain))}`);
  const only = newDocument(10, 10); only.layers = []; ops.addAdjustmentLayer(only, 'invert');
  userError(() => writePsdDocument(only, agPsd), /no layer with pixels/);
});

test('Photoshop files written by psd-tools are read correctly', () => {
  const file = path.join(tmp, 'made.psd'), want = oracle('makepsd', file);
  const { doc, notes } = readPsdDocument(fs.readFileSync(file), agPsd);
  assert.deepEqual([doc.w, doc.h], want.size); assert.deepEqual(notes, []);
  assert.deepEqual(doc.layers.map((l) => [l.name, l.x, l.y]), want.layers.map((l) => [l.name, l.left, l.top]));
  assert.ok(Math.abs(doc.layers[1].opacity - 128 / 255) < 0.005);
  assert.deepEqual(doc.layers.map((l) => !!l.mask), want.layers.map((l) => l.mask));
  assert.equal(rgbaOf(doc.layers[0].bmp), oracle('rgba-hash', `${file}.bottom.png`).sha);
  assert.equal(rgbaOf(doc.layers[1].bmp), oracle('rgba-hash', `${file}.top.png`).sha);
  userError(() => readPsdDocument(fs.readFileSync(file).slice(0, 200), agPsd), /could not be read/);
  userError(() => readPsdDocument(new Uint8Array(64), agPsd), /could not be read/);
  assert.equal(isPsd(new Uint8Array(64)), false);
});
