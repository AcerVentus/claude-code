// PowerPoint files: what is read, what is written, and that what Slides does not touch is not lost.
// The files are checked three ways: read back by Slides, checked against the file format's schemas
// (validate.py), and opened by python-pptx, a reader that shares no code with this app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8, zipSync } from '../app/vendor/fflate.js';
import { readPptx, FileError } from '../app/js/core/pptx-read.js';
import { writePptx } from '../app/js/core/pptx-write.js';
import { newDeck, THEMES, applyTheme } from '../app/js/core/themes.js';
import * as O from '../app/js/core/ops.js';
import { newShape, newTextBox, newTable, newConnector, newPicture, plainText, textBody, para, walkShapes, titleOf } from '../app/js/core/model.js';
import { addMedia } from '../app/js/core/media.js';
import { rgb, scheme } from '../app/js/core/units.js';
import { keptNotice, keptCounts } from '../app/js/core/kept.js';
import { fixture, needsPython, tmpDir, validate, pyRead, save } from './helpers-core.mjs';

const IN = 914400;
const parts = (bytes) => unzipSync(bytes);
const same = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const text = (bytes, name) => strFromU8(parts(bytes)[name]);
/** A deck as plain data without what is only bookkeeping of the file it came from. */
const norm = (deck) => JSON.parse(JSON.stringify([deck.order.map((id) => deck.slides[id]), Object.values(deck.layouts), Object.values(deck.masters), Object.values(deck.themes), deck.meta.size, deck.meta.defaultText],
  (k, v) => (['src', 'notesSrc', 'layoutId', 'masterId', 'themeId', 'layoutIds', 'k', 'raw', 'fileId', 'insys', 'tok'].includes(k) || (k === 'id' && typeof v === 'string') ? undefined : typeof v === 'string' ? v.replace(/@@\w+\.\d+@@/g, '@@') : v)));
/** Forget where everything came from, so that every part is written anew. */
const forget = (deck) => {
  for (const group of [deck.slides, deck.layouts, deck.masters, deck.themes]) for (const o of Object.values(group)) { delete o.src; delete o.notesSrc; if (o.shapes) walkShapes(o.shapes, (s) => { delete s.src; }); }
  delete deck.meta.src;
};
/** Slides and layouts only. (A theme and a master gain a few names and empty lists the file format asks for when they are written.) */
const content = (deck) => norm(deck).slice(0, 2);
/** The deck as it is after one more save with every part written anew. */
const again = (deck) => { const copy = readPptx(writePptx(deck)).deck; forget(copy); return readPptx(writePptx(copy)).deck; };
/** Without the notes the reader takes for writing a part back as it was. */
const loose = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'x' || k === 'keep' ? undefined : x)));
// a 40 x 30 picture, as small as a PNG gets
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAKElEQVR4nO3NMQEAAAjDMMC/5yFjRxMBzSY5A6cQi8VisVgsFovF4m8PsmADOUvkflYAAAAASUVORK5CYII=', 'base64'));

test('a PowerPoint file is read: slides, layouts, text with levels and links, notes, shapes, a table, a chart', () => {
  const { deck, warnings } = readPptx(fixture('basic.pptx'));
  assert.deepEqual(warnings, []);
  assert.equal(deck.meta.title, 'Fixture deck');
  assert.equal(deck.meta.author, 'Tester');
  assert.deepEqual([deck.meta.size.w, deck.meta.size.h], [9144000, 6858000]);
  assert.equal(Object.keys(deck.layouts).length, 11);
  const slides = deck.order.map((id) => deck.slides[id]);
  assert.deepEqual(slides.map((s) => deck.layouts[s.layoutId].name), ['Title Slide', 'Title and Content', 'Title Only', 'Title Only', 'Blank']);
  assert.deepEqual(slides.map((s) => titleOf(s)), ['Quarterly review', 'Agenda', 'Shapes', 'Table and chart', '']);
  assert.deepEqual(slides.map((s) => !!s.hidden), [false, false, false, false, true]);
  const body = slides[1].shapes[1].text;
  assert.deepEqual(body.paras.map((p) => [p.pr.lvl || 0, p.runs.map((r) => r.text).join('')]), [[0, 'First point'], [1, 'Second level'], [0, 'Bold link']]);
  assert.deepEqual(body.paras[2].runs[0].rp, { b: true, link: { url: 'https://example.com/' } });
  assert.equal(plainText(slides[1].notes), 'Remember to smile.\nSecond note line.');
  const kinds = []; walkShapes(slides[2].shapes, (s) => kinds.push(`${s.kind}:${s.geom ? s.geom.prst : ''}`));
  assert.deepEqual(kinds, ['sp:', 'sp:roundRect', 'sp:ellipse', 'cxn:bentConnector3', 'pic:rect', 'grp:', 'sp:rect', 'sp:triangle', 'sp:rect']);
  const cxn = slides[2].shapes[3];
  assert.deepEqual([cxn.st, cxn.end], [{ id: 3, idx: 3 }, { id: 4, idx: 1 }]);
  const pic = slides[2].shapes[4];
  assert.equal(deck.media.get(pic.media).type, 'image/png');
  const table = slides[3].shapes[1];
  assert.deepEqual([table.rows.length, table.cols.length], [3, 3]);
  assert.equal(table.rows[1].cells[0].gridSpan, 2);
  assert.equal(table.rows[1].cells[1].hMerge, true);
  const chart = slides[3].shapes[2];
  assert.equal(chart.kind, 'kept');
  assert.equal(chart.what, 'chart');
  assert.deepEqual(chart.display.chart.plots[0].series.map((s) => [s.name, s.vals]), [['2025', [19.2, 21.4, 16.7]], ['2026', [22.3, 28.6, 15.2]]]);
});

test('saving a file that was not changed writes every slide, layout, master and theme back byte for byte', () => {
  const src = fixture('basic.pptx');
  const out = writePptx(readPptx(src).deck);
  const a = parts(src), b = parts(out);
  for (const name of Object.keys(a)) assert.ok(name in b, `${name} is still in the file`);
  const changed = Object.keys(a).filter((n) => !same(a[n], b[n]));
  for (const name of Object.keys(a)) {
    if (/^ppt\/(slides|slideLayouts|slideMasters|theme|notesSlides|notesMasters|charts|media|embeddings)\//.test(name) && !/_rels\//.test(name)) assert.ok(!changed.includes(name), `${name} was written back as it was`);
  }
  assert.ok(!changed.includes('ppt/presentation.xml'));
  assert.deepEqual(norm(readPptx(out).deck), norm(readPptx(src).deck));
});

test('a change to one slide rewrites that slide only; the result is valid and another reader sees the change', { skip: needsPython }, () => {
  const src = fixture('basic.pptx');
  const { deck } = readPptx(src);
  const s1 = deck.slides[deck.order[0]];
  s1.shapes[0].text.paras[0].runs[0].text = 'A new title';
  const s3 = deck.slides[deck.order[2]];
  O.addShapes(s3, [newShape(20, 'star5', IN, IN, IN, IN)]);
  const out = writePptx(deck);
  const a = parts(src), b = parts(out);
  assert.ok(!same(a['ppt/slides/slide1.xml'], b['ppt/slides/slide1.xml']));
  for (const n of ['ppt/slides/slide2.xml', 'ppt/slides/slide4.xml', 'ppt/slides/slide5.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/theme/theme1.xml']) assert.ok(same(a[n], b[n]), `${n} is untouched`);
  // shapes of the changed slide that were not touched keep their own XML, word for word
  const cx = /<p:cxnSp>.*?<\/p:cxnSp>/s;
  assert.equal(cx.exec(strFromU8(b['ppt/slides/slide3.xml']))[0], cx.exec(strFromU8(a['ppt/slides/slide3.xml']))[0]);
  const dir = tmpDir();
  const file = save(dir, 'edited.pptx', out);
  assert.deepEqual(validate(file), []);
  const py = pyRead(file);
  assert.equal(py.slides[0].shapes[0].text, 'A new title');
  assert.equal(py.slides[2].shapes.length, 8);
  assert.equal(py.slides[2].shapes.at(-1).name, 'Star5 20');
  assert.equal(py.slides[1].notes, 'Remember to smile.\nSecond note line.');
  assert.deepEqual(py.slides[3].shapes[2].chart, { series: ['2025', '2026'], categories: ['East', 'West', 'North'] });
  assert.equal(py.slides[4].hidden, true);
});

test('what Slides cannot edit is kept through a change: an animation, another transition, a part it does not know', { skip: needsPython }, () => {
  const src = fixture('kept.pptx');
  const { deck, warnings } = readPptx(src);
  assert.deepEqual(warnings, []);
  const s = deck.slides[deck.order[0]];
  assert.equal(s.transition.type, 'other', 'a transition Slides does not have is remembered as another kind');
  assert.equal(s.transition.after, 4);
  assert.ok(s.keep.timing.includes('p:timing'));
  s.shapes[0].text.paras[0].runs[0].text = 'Changed title';
  O.addShapes(s, [newTextBox(9, IN, 5 * IN, 3 * IN, IN / 2, 'New box')]);
  const out = writePptx(deck);
  const xml = text(out, 'ppt/slides/slide1.xml');
  assert.match(xml, /<p:dissolve\/>/, 'the transition is the one the file had');
  assert.match(xml, /advTm="4000"/);
  assert.match(xml, /<p:timing>.*<p:spTgt spid="3"\/>.*<\/p:timing>/s, 'the animation is still on its shape');
  assert.ok(xml.indexOf('<p:transition') < xml.indexOf('<p:timing'), 'in the order the format asks for');
  assert.ok(same(parts(src)['customXml/item1.xml'], parts(out)['customXml/item1.xml']), 'a part Slides does not know is written back');
  const file = save(tmpDir(), 'kept-edited.pptx', out);
  assert.deepEqual(validate(file), []);
  const py = pyRead(file);
  assert.equal(py.slides[0].shapes[0].text, 'Changed title');
  assert.deepEqual([py.slides[0].transition, py.slides[0].timing], [true, true]);
  // when the animated shape is deleted its animation goes with it, and the file is still valid
  const again = readPptx(out).deck;
  O.deleteShapes(again.slides[again.order[0]], [3]);
  const out2 = writePptx(again);
  assert.doesNotMatch(text(out2, 'ppt/slides/slide1.xml'), /spid="3"/);
  assert.deepEqual(validate(save(tmpDir(), 'kept-deleted.pptx', out2)), []);
  // a transition the person picks replaces the kept one
  const third = readPptx(src).deck;
  third.slides[third.order[0]].transition = { type: 'push', speed: 'fast', click: true, dir: 'left' };
  const x3 = text(writePptx(third), 'ppt/slides/slide1.xml');
  assert.match(x3, /<p:transition><p:push dir="l"\/><\/p:transition>/);
  assert.doesNotMatch(x3, /dissolve/);
});

test('a file written from nothing reads back the same when every part is written anew', () => {
  for (const name of ['basic.pptx', 'kept.pptx']) {
    const { deck } = readPptx(fixture(name));
    const before = norm(deck);
    forget(deck);
    const back = readPptx(writePptx(deck));
    assert.deepEqual(back.warnings, [], name);
    assert.deepEqual(norm(back.deck), before, name);
  }
});

test('new presentations in all twelve themes, with every layout used, are valid and open in another reader', { skip: needsPython }, () => {
  const dir = tmpDir();
  const files = [];
  for (const t of THEMES) {
    const deck = newDeck({ theme: t.id, title: `Deck in ${t.name}`, author: 'Tester' });
    for (const l of Object.values(deck.layouts).slice(1)) O.addSlide(deck, l.id);
    deck.slides[deck.order[0]].shapes[0].text = textBody([para(t.name)]);
    const out = writePptx(deck, { now: new Date('2026-12-23T10:00:00Z') });
    const back = readPptx(out);
    assert.deepEqual(back.warnings, [], t.id);
    forget(deck);
    assert.deepEqual(content(back.deck), content(deck), `${t.id}: slides and layouts read back as they were written`);
    assert.deepEqual(norm(again(back.deck)), norm(back.deck), `${t.id}: and the whole file is the same after another save`);
    files.push(save(dir, `${t.id}.pptx`, out));
  }
  assert.deepEqual(validate(...files), []);
  for (const [i, file] of files.entries()) {
    if (i % 4) continue;        // python-pptx on a third of them: each start of Python takes its time
    const py = pyRead(file);
    assert.equal(py.slides.length, 11);
    assert.equal(py.layouts.length, 11);
    assert.equal(py.slides[0].shapes[0].text, THEMES[i].name);
    assert.deepEqual(py.size, [12192000, 6858000]);
  }
});

test('everything 1.0 can put on a slide survives a save: fills, outlines, effects, text settings, pictures, tables, links, transitions', { skip: needsPython }, () => {
  const deck = newDeck({ theme: 'harbour' });
  const blank = Object.values(deck.layouts).find((l) => l.name === 'Blank');
  const media = addMedia(deck, PNG, { name: 'dot.png' });
  const types = ['cut', 'fade', 'push', 'wipe', 'split', 'cover', 'uncover', 'zoom'];
  const ids = types.map(() => O.addSlide(deck, blank.id));
  const tr = {
    cut: { type: 'cut', speed: 'fast', click: true }, fade: { type: 'fade', speed: 'med', click: true, black: true, after: 2.5 },
    push: { type: 'push', speed: 'slow', click: false, after: 3, dir: 'up' }, wipe: { type: 'wipe', speed: 'fast', click: true, dir: 'right' },
    split: { type: 'split', speed: 'med', click: true, orient: 'vert', dir: 'out' }, cover: { type: 'cover', speed: 'med', click: true, dir: 'left-up' },
    uncover: { type: 'uncover', speed: 'slow', click: true, dir: 'right-down' }, zoom: { type: 'zoom', speed: 'med', click: true, dir: 'in' },
  };
  ids.forEach((id, i) => { deck.slides[id].transition = tr[types[i]]; });
  const s = deck.slides[ids[0]];
  const a = newShape(2, 'roundRect', IN, IN, 2 * IN, IN);
  a.geom.av = { adj: 30000 };
  a.fill = { t: 'grad', stops: [{ pos: 0, c: rgb('FF0000') }, { pos: 100000, c: scheme('accent2', [['lumMod', 75000]]) }], lin: { ang: 90, scaled: false } };
  a.line = { w: 38100, fill: { t: 'solid', c: rgb('00FF00', [['alpha', 50000]]) }, dash: 'dash', head: { type: 'oval', w: 'med', len: 'med' }, tail: { type: 'triangle', w: 'lg', len: 'sm' } };
  a.fx = { shadow: { blur: 50800, dist: 38100, dir: 45, c: rgb('000000', [['alpha', 40000]]), algn: 'tl', rotWithShape: false }, glow: { rad: 63500, c: scheme('accent1') }, soft: 12700, refl: { blurRad: 6350, stA: 50000, endPos: 35000, dist: 12700, dir: 5400000, sy: -100000, algn: 'bl', rotWithShape: false } };
  a.rot = 15; a.flipH = true;
  a.link = { slide: ids[2] };
  a.descr = 'A rounded box';
  a.text = textBody([
    { pr: { algn: 'ctr', lvl: 0, lnSpc: { pct: 120000 }, spcBef: { pts: 6 }, spcAft: { pts: 3 }, bu: { t: 'auto', scheme: 'arabicPeriod', startAt: 3 } }, runs: [
      { t: 'r', text: 'Bold ', rp: { b: true, sz: 20, font: 'Lato' } }, { t: 'r', text: 'italic ', rp: { i: true, u: 'sng', strike: 'sngStrike' } },
      { t: 'r', text: 'up', rp: { base: 30, fill: { t: 'solid', c: rgb('123456') }, hl: rgb('FFFF00'), spc: 3 } }, { t: 'br', rp: {} }, { t: 'r', text: 'link', rp: { link: { url: 'https://example.org/a?b=1&c=2' } } },
    ], end: { sz: 20 } },
    { pr: { lvl: 2, bu: { t: 'char', char: '–' }, buFont: { face: 'Arial' } }, runs: [{ t: 'r', text: 'Third level', rp: {} }], end: {} },
  ], { anchor: 'b', wrap: true, autofit: 'norm', fontScale: 0.8, lnSpcRed: 0.1, cols: 2, colGap: 91440, lIns: 45720, tIns: 45720, rIns: 45720, bIns: 45720 });
  const b = newShape(3, 'ellipse', 5 * IN, IN, IN, IN);
  b.fill = { t: 'patt', prst: 'dkUpDiag', fg: rgb('112233'), bg: rgb('FFFFFF') };
  const c = newShape(4, 'rect', 7 * IN, IN, IN, IN);
  c.fill = { t: 'pic', media, alpha: 0.5 };
  const cx = newConnector(5, 'bentConnector3', 3 * IN, 1.5 * IN, 2 * IN, 0);
  cx.st = { id: 2, idx: 3 }; cx.end = { id: 3, idx: 1 }; delete cx.flipH; delete cx.flipV;
  const pic = newPicture(6, media, IN, 3 * IN, 2 * IN, 1.5 * IN, 'dot.png');
  pic.crop = { l: 10000, t: 5000, r: 20000, b: 0 }; pic.geom = { prst: 'ellipse' }; pic.bright = 20; pic.contrast = -10; pic.descr = 'A dot'; pic.alpha = 0.8;
  const t = newTable(7, 5 * IN, 3 * IN, 4 * IN, 2 * IN, 3, 3);
  t.rows[0].cells[0].text = textBody([para('Head')]);
  t.rows[1].cells[1].fill = { t: 'solid', c: rgb('ABCDEF') };
  t.rows[1].cells[1].borders = { l: { w: 25400, fill: { t: 'solid', c: rgb('FF00FF') } } };
  O.mergeCells(t, 1, 0, 2, 0);
  const box = newTextBox(8, IN, 5.5 * IN, 3 * IN, IN / 2, 'To the file');
  box.link = { file: 'notes.docx' };
  O.addShapes(s, [a, b, c, cx, pic, t, box]);
  O.group(deck, s, [3, 4]);
  s.hidden = true;
  O.setNotes(s, 'One\nTwo');
  s.bg = { fill: { t: 'solid', c: scheme('bg2') } };
  O.resizeDeck(deck, 9144000, 6858000, 'screen4x3');

  const out = writePptx(deck);
  const back = readPptx(out);
  assert.deepEqual(back.warnings, []);
  forget(deck);
  assert.deepEqual(loose(content(back.deck)), loose(content(deck)));
  assert.deepEqual(norm(again(back.deck)), norm(back.deck));
  const file = save(tmpDir(), 'everything.pptx', out);
  assert.deepEqual(validate(file), []);
  const py = pyRead(file);
  assert.deepEqual(py.size, [9144000, 6858000]);
  assert.equal(py.slides.length, 9);
  assert.equal(py.slides[1].hidden, true);
  assert.equal(py.slides[1].notes, 'One\nTwo');
  assert.deepEqual(py.slides.slice(1).map((x) => x.transition), types.map(() => true));
  const names = py.slides[1].shapes.map((x) => x.type);
  assert.deepEqual(names, ['AUTO_SHAPE', 'GROUP', 'LINE', 'PICTURE', 'TABLE', 'TEXT_BOX']);
  assert.equal(py.slides[1].shapes[0].text, 'Bold italic up\x0blink\nThird level');
  assert.equal(py.slides[1].shapes[0].runs[0][3].link, 'https://example.org/a?b=1&c=2');
  assert.equal(Math.round(py.slides[1].shapes[0].rot), 15);
  assert.deepEqual(py.slides[1].shapes[4].spans, [[1, 1, 1], [1, 1, 1], [0, 1, 1]], 'the first cell of row two runs down over row three');
  // each transition as the standard writes it
  const xmlOf = (i) => text(out, `ppt/slides/slide${i + 2}.xml`);
  assert.match(xmlOf(0), /<p:transition><p:cut\/><\/p:transition>/);
  assert.match(xmlOf(1), /<p:transition spd="med" advTm="2500"><p:fade thruBlk="1"\/><\/p:transition>/);
  assert.match(xmlOf(2), /<p:transition spd="slow" advClick="0" advTm="3000"><p:push dir="u"\/><\/p:transition>/);
  assert.match(xmlOf(3), /<p:wipe dir="r"\/>/);
  assert.match(xmlOf(4), /<p:split orient="vert" dir="out"\/>/);
  assert.match(xmlOf(5), /<p:cover dir="lu"\/>/);
  assert.match(xmlOf(6), /<p:pull dir="rd"\/>/);
  assert.match(xmlOf(7), /<p:zoom dir="in"\/>/);
});

test('templates, shows and files with macros keep their kind; a template opens as a new presentation\'s start', () => {
  const kinds = { potx: 'presentationml.template.main+xml', ppsx: 'presentationml.slideshow.main+xml', pptx: 'presentationml.presentation.main+xml', pptm: 'ms-powerpoint.presentation.macroEnabled.main+xml' };
  for (const [kind, type] of Object.entries(kinds)) {
    const deck = newDeck();
    const out = writePptx(deck, { kind });
    assert.ok(text(out, '[Content_Types].xml').includes(type), kind);
    const back = readPptx(out).deck;
    assert.equal(back.meta.kind, kind);
    assert.equal(back.order.length, 1);
  }
  // a file saved as another kind keeps everything else
  const { deck } = readPptx(fixture('basic.pptx'));
  const show = readPptx(writePptx(deck, { kind: 'ppsx' })).deck;
  assert.equal(show.meta.kind, 'ppsx');
  assert.equal(show.order.length, 5);
});

test('a theme from any PowerPoint file can be taken into a presentation', () => {
  const deck = newDeck();
  const body = Object.values(deck.layouts)[1];
  O.addSlide(deck, body.id);
  deck.slides[deck.order[1]].shapes[0].text = textBody([para('Kept title')]);
  const other = readPptx(fixture('basic.pptx')).deck;
  O.adoptTheme(deck, other);
  assert.equal(Object.keys(deck.masters).length, 1);
  assert.equal(Object.keys(deck.layouts).length, 11);
  assert.deepEqual(deck.order.map((id) => deck.layouts[deck.slides[id].layoutId].name), ['Title Slide', 'Title and Content']);
  assert.equal(titleOf(deck.slides[deck.order[1]]), 'Kept title');
  const back = readPptx(writePptx(deck));
  assert.deepEqual(back.warnings, []);
  assert.equal(titleOf(back.deck.slides[back.deck.order[1]]), 'Kept title');
  assert.equal(Object.values(back.deck.themes)[0].name, Object.values(other.themes)[0].name);
  // and back to one of the app's own
  applyTheme(deck, 'meadow', 1);
  assert.equal(titleOf(deck.slides[deck.order[1]]), 'Kept title');
  assert.equal(readPptx(writePptx(deck)).deck.order.length, 2);
});

test('files that cannot be opened say why in plain words', () => {
  const why = (bytes) => { try { readPptx(bytes); } catch (e) { assert.ok(e instanceof FileError, String(e)); return [e.code, e.message]; } return null; };
  assert.deepEqual(why(new TextEncoder().encode('just some text'))[0], 'type');
  const ole = new Uint8Array(4096); ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  assert.equal(why(ole)[0], 'old');
  assert.match(why(ole)[1], /old PowerPoint file/);
  const locked = ole.slice(); locked.set([...'EncryptedPackage'].flatMap((ch) => [ch.charCodeAt(0), 0]), 1024);
  assert.equal(why(locked)[0], 'password');
  assert.match(why(locked)[1], /protected with a password/);
  const cut = fixture('basic.pptx').slice(0, 900);
  assert.equal(why(cut)[0], 'damaged');
  assert.equal(why(zipSync({ 'hello.txt': new TextEncoder().encode('hi') }))[0], 'damaged');
  // a Word file is a zip of the same family, and not a presentation
  const word = zipSync({ '[Content_Types].xml': new TextEncoder().encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'), '_rels/.rels': new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'), 'word/document.xml': new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>') });
  const w = why(word);
  assert.ok(w && /not a PowerPoint|not a presentation/i.test(w[1]), JSON.stringify(w));
  assert.equal(why(fixture('basic.pptx')), null);
});

test('slides deleted, added, copied and moved come out in the right order with their notes', { skip: needsPython }, () => {
  const { deck } = readPptx(fixture('basic.pptx'));
  const [a, b, c, d, e] = deck.order;
  O.deleteSlides(deck, [c]);
  const [copy] = O.duplicateSlides(deck, [b]);
  O.moveSlides(deck, [d], 0);
  const fresh = O.addSlide(deck, deck.slides[a].layoutId);
  deck.slides[fresh].shapes[0].text = textBody([para('Brand new')]);
  deck.slides[e].hidden = false;
  const out = writePptx(deck);
  const file = save(tmpDir(), 'reordered.pptx', out);
  assert.deepEqual(validate(file), []);
  const py = pyRead(file);
  assert.deepEqual(py.slides.map((s) => (s.shapes[0] ? s.shapes[0].text : '')), ['Table and chart', 'Quarterly review', 'Agenda', 'Agenda', '', 'Brand new']);
  assert.deepEqual(py.slides.map((s) => s.notes), [null, null, 'Remember to smile.\nSecond note line.', 'Remember to smile.\nSecond note line.', null, null]);
  assert.equal(py.slides[4].hidden, false);
  assert.deepEqual(py.slides[0].shapes[2].chart.series, ['2025', '2026'], 'the chart went with its slide');
  assert.ok(!Object.keys(parts(out)).some((n) => /slides\/slide\d+\.xml$/.test(n) && /Shapes/.test(strFromU8(parts(out)[n]))), 'the deleted slide is not in the file');
  void copy;
});

test('after opening, the person is told in words what the file holds that Slides keeps but cannot change', () => {
  const kept = readPptx(fixture('kept.pptx')).deck;
  assert.equal(keptNotice(kept), 'This file has things InSys Slides keeps but cannot change yet: animations on 1 slide (not played in the show), 1 transition of a kind that plays as a fade here. They stay in the file when you save.');
  const basic = readPptx(fixture('basic.pptx')).deck;
  assert.equal(keptNotice(basic), 'This file has things InSys Slides keeps but cannot change yet: 1 chart. They stay in the file when you save.');
  assert.equal(keptCounts(basic).chart, 1);
  assert.equal(keptNotice(newDeck()), '', 'a presentation made here has nothing of the kind');
  // a transition the person picked here is no longer "of another kind"
  kept.slides[kept.order[0]].transition = { type: 'fade', speed: 'med', click: true };
  assert.doesNotMatch(keptNotice(kept), /transition/);
});

test('a video, an embedded sheet, a diagram, an equation, an EMF picture and a comment are shown, moved and written back whole', { skip: needsPython }, async () => {
  const { slideSvg } = await import('../app/js/render/slide.js');
  const src = fixture('objects.pptx');
  const { deck, warnings } = readPptx(src);
  assert.deepEqual(warnings, []);
  const [film, sheet, mixed] = deck.order.map((id) => deck.slides[id]);
  const kinds = (s) => s.shapes.map((x) => (x.kind === 'kept' ? `kept:${x.what}` : x.av ? `pic:${x.av}` : x.kind));
  assert.deepEqual(kinds(film), ['sp', 'pic:video']);
  assert.deepEqual(kinds(sheet), ['sp', 'kept:object']);
  assert.deepEqual(kinds(mixed), ['sp', 'kept:diagram', 'pic', 'kept:equation']);
  // what each is shown as
  assert.equal(deck.media.get(film.shapes[1].media).type, 'image/png', 'a video is shown by its cover picture');
  assert.equal(sheet.shapes[1].display.shapes[0].kind, 'pic', 'an embedded object by the picture stored for it');
  assert.deepEqual(mixed.shapes[1].display.shapes.map((d) => plainText(d.text)), ['Plan', 'Do'], 'a diagram by the drawing PowerPoint stored of it');
  assert.equal(deck.media.get(mixed.shapes[2].media).type, 'image/x-emf');
  assert.equal(mixed.shapes[3].display.shapes.length, 1, 'an equation by its stand-in');
  // drawn without a fault, the diagram with its words
  const svgs = deck.order.map((id) => slideSvg(deck, deck.slides[id]));
  assert.match(svgs[2], />Plan</);
  assert.match(svgs[2], />Do</);
  assert.match(svgs[2], />Picture \(EMF\) kept in the file</, 'a picture of a kind that cannot be drawn says so');
  // the person is told
  assert.deepEqual(keptCounts(deck), { animated: 0, transitions: 0, chart: 0, diagram: 1, equation: 1, ink: 0, model: 0, object: 1, video: 1, audio: 0, comments: 1, macros: false });
  assert.equal(keptNotice(deck), 'This file has things InSys Slides keeps but cannot change yet: 1 video (shown as a still picture), 1 diagram, 1 equation, 1 embedded object, comments. They stay in the file when you save.');
  // a change on every slide: each title, and each kept thing moved and made larger
  for (const s of [film, sheet, mixed]) {
    s.shapes[0].text.paras[0].runs[0].text = `Changed: ${plainText(s.shapes[0].text)}`;
    for (const x of s.shapes.slice(1)) O.moveBy(deck, s, [x.id], IN / 2, IN / 4);
  }
  const moved = { film: { ...film.shapes[1] }, sheet: { ...sheet.shapes[1] }, diagram: { ...mixed.shapes[1] }, emf: { ...mixed.shapes[2] }, eq: { ...mixed.shapes[3] } };
  const out = writePptx(deck);
  const before = parts(src), after = parts(out);
  const carried = Object.keys(before).filter((n) => /^ppt\/(media|embeddings|diagrams|comments)\/|^ppt\/commentAuthors\.xml$/.test(n));
  assert.equal(carried.length, 13, `the film and its cover, the sheet and its picture, the equation's stand-in, the EMF, five diagram parts, the comments and their authors (${carried.join(', ')})`);
  for (const n of carried) assert.ok(after[n] && same(before[n], after[n]), `${n} is written back byte for byte`);
  // every slide still points at its parts
  const rels = (n) => [...text(out, n).matchAll(/Type="[^"]*\/([A-Za-z]+)"[^>]*Target="([^"]+)"/g)].map((m) => `${m[1]}:${m[2].replace(/^\.\.\//, '')}`).sort();
  assert.deepEqual(rels('ppt/slides/_rels/slide1.xml.rels').filter((r) => !/^slideLayout/.test(r)).map((r) => r.split(':')[0]).sort(), ['image', 'media', 'video']);
  assert.ok(rels('ppt/slides/_rels/slide2.xml.rels').some((r) => /^(oleObject|package):embeddings\//.test(r)));
  const r3 = rels('ppt/slides/_rels/slide3.xml.rels');
  for (const want of ['comments:comments/comment1.xml', 'diagramColors:diagrams/colors1.xml', 'diagramData:diagrams/data1.xml', 'diagramDrawing:diagrams/drawing1.xml', 'diagramLayout:diagrams/layout1.xml', 'diagramQuickStyle:diagrams/quickStyle1.xml', 'image:media/drawing1.emf']) assert.ok(r3.includes(want), `slide 3 still has ${want} (${r3.join(', ')})`);
  assert.match(text(out, 'ppt/_rels/presentation.xml.rels'), /commentAuthors\.xml/);
  assert.match(text(out, '[Content_Types].xml'), /Extension="emf"/);
  assert.match(text(out, '[Content_Types].xml'), /diagramDrawing\+xml/);
  const x1 = text(out, 'ppt/slides/slide1.xml'), x3 = text(out, 'ppt/slides/slide3.xml');
  assert.match(x1, /<a:videoFile r:link="rId\d+"\/>/);
  assert.match(x1, /<p:timing>.*<p:video>.*<\/p:timing>/s, 'the film still starts as it did');
  assert.match(x3, /<a14:m>.*E=mc\^2.*<\/a14:m>/s, 'the equation itself is in the file, not only its picture');
  assert.match(x3, /<dgm:relIds [^>]*r:dm="rId\d+"/);
  // the file is valid, and another reader finds the film and the sheet where they were moved to
  const file = save(tmpDir(), 'objects-edited.pptx', out);
  assert.deepEqual(validate(file), []);
  const py = pyRead(file);
  assert.deepEqual(py.slides.map((s) => s.shapes[0].text), ['Changed: A film', 'Changed: A sheet inside', 'Changed: A diagram, an equation, a drawing']);
  assert.match(py.slides[0].shapes[1].type, /MEDIA/);
  assert.match(py.slides[1].shapes[1].type, /OLE/);
  assert.deepEqual([py.slides[0].shapes[1].x, py.slides[0].shapes[1].y], [moved.film.x, moved.film.y]);
  assert.deepEqual([py.slides[1].shapes[1].x, py.slides[1].shapes[1].y], [moved.sheet.x, moved.sheet.y]);
  // read again by Slides: everything is where it was put, and shown as before
  const back = readPptx(out).deck;
  const [f2, s2, m2] = back.order.map((id) => back.slides[id]);
  assert.deepEqual(kinds(m2), ['sp', 'kept:diagram', 'pic', 'kept:equation']);
  const place = (x) => [x.x, x.y, x.w, x.h];
  assert.deepEqual(place(f2.shapes[1]), place(moved.film));
  assert.deepEqual(place(s2.shapes[1]), place(moved.sheet));
  assert.deepEqual(place(m2.shapes[1]), place(moved.diagram));
  assert.deepEqual(place(m2.shapes[2]), place(moved.emf));
  assert.deepEqual(place(m2.shapes[3]), place(moved.eq));
  assert.deepEqual(m2.shapes[1].display.shapes.map((d) => plainText(d.text)), ['Plan', 'Do']);
  assert.equal(f2.shapes[1].av, 'video');
  // a kept thing that is deleted takes its parts out of the slide, and the file stays valid
  O.deleteShapes(m2, [m2.shapes[1].id, m2.shapes[3].id]);
  O.deleteShapes(f2, [f2.shapes[1].id]);
  const out2 = writePptx(back);
  assert.doesNotMatch(text(out2, 'ppt/slides/slide3.xml'), /dgm:relIds|a14:m/);
  assert.doesNotMatch(text(out2, 'ppt/slides/slide1.xml'), /videoFile|<p:video>/);
  assert.deepEqual(validate(save(tmpDir(), 'objects-deleted.pptx', out2)), []);
  const py2 = pyRead(save(tmpDir(), 'objects-deleted-2.pptx', out2));
  assert.deepEqual(py2.slides.map((s) => s.shapes.length), [1, 2, 2]);
});
