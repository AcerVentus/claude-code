// The Word reader and writer, checked three ways: against themselves (what is written
// reads back the same), against independent tools (the Office schemas, python-docx,
// LibreOffice), and against a file another program wrote.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, zipSync, strFromU8, strToU8 } from '../app/vendor/fflate.js';
import { exportDocx } from '../app/js/core/docx-export.js';
import { importDocx } from '../app/js/core/docx-import.js';
import { computeMarkers } from '../app/js/core/numbering.js';
import { emptyDoc, para, text, mark, plainText } from '../app/js/core/model.js';
import { sampleDoc, canon } from './sample.mjs';
import { tmp, cleanup, python, noPython, schemas, noOffice, convert, noPdfText, pdfText } from './helpers-core.mjs';

after(cleanup);
const NOW = '2026-12-07T12:00:00Z';
const write = (name, bytes) => { const f = path.join(tmp, name); fs.writeFileSync(f, bytes); return f; };
const blocks = (doc) => doc.content.flatMap((s) => s.content);

test('a document with a bit of everything is written and read back unchanged', () => {
  const doc = sampleDoc();
  const bytes = exportDocx(doc, { now: NOW });
  const back = importDocx(bytes);
  assert.deepEqual(back.warnings, []);
  assert.equal(JSON.stringify(canon(back.doc.content)), JSON.stringify(canon(doc.content)));
  for (const key of ['numbering', 'comments', 'settings']) assert.deepEqual(canon(back.doc.attrs[key]), canon(doc.attrs[key]), key);
  assert.equal(back.doc.attrs.meta.title, 'Sample');
  assert.equal(back.doc.attrs.meta.author, 'Sam');
  // every style comes back with the same look (the reader also notes where Word lists it, which is not part of the look)
  const look = (st) => canon(JSON.parse(JSON.stringify(st, (k, v) => (k === 'uiPriority' || (k === 'space' && v === 0) || ((k === 'pPr' || k === 'rPr') && v && !Object.keys(v).length) ? undefined : v))));
  for (const [id, st] of Object.entries(doc.attrs.styles)) assert.deepEqual(look(back.doc.attrs.styles[id]), look(st), `style ${id}`);
});

test('writing the same document twice gives the same bytes, and a second trip changes nothing', () => {
  const doc = sampleDoc();
  const a = exportDocx(doc, { now: NOW }), b = exportDocx(doc, { now: NOW });
  assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0);
  const once = importDocx(a).doc;
  const twice = importDocx(exportDocx(once, { now: NOW })).doc;
  assert.equal(JSON.stringify(canon(twice)), JSON.stringify(canon(once)));
});

test('the file is a well-formed Word package', () => {
  const files = unzipSync(exportDocx(sampleDoc(), { now: NOW }));
  const names = Object.keys(files);
  assert.equal(names[0], '[Content_Types].xml');
  for (const part of ['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/settings.xml', 'word/comments.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml', 'docProps/app.xml', '_rels/.rels']) assert.ok(names.includes(part), part);
  assert.ok(names.some((n) => /^word\/header\d+\.xml$/.test(n)) && names.some((n) => /^word\/footer\d+\.xml$/.test(n)));
  assert.ok(names.some((n) => /^word\/media\/.+\.png$/.test(n)), 'the picture is stored as a file, not as text');
  const body = strFromU8(files['word/document.xml']);
  assert.match(body, /<w:ins [^>]*w:author="Sam"/);
  assert.match(body, /<w:del [^>]*w:author="Sam"/);
  assert.match(body, /<w:commentRangeStart /);
  assert.match(body, /w:orient="landscape"/);
  assert.match(body, /<w:cols [^>]*w:num="2"/);
  assert.match(strFromU8(files['docProps/core.xml']), /<dc:title>Sample<\/dc:title>/);
});

test('a template is written with the template content type', () => {
  const files = unzipSync(exportDocx(sampleDoc(), { now: NOW, template: true }));
  assert.match(strFromU8(files['[Content_Types].xml']), /wordprocessingml\.template\.main\+xml/);
});

test('the Office schemas and python-docx accept the file', { skip: noPython }, () => {
  const file = write('sample.docx', exportDocx(sampleDoc(), { now: NOW }));
  const empty = write('empty.docx', exportDocx(emptyDoc(), { now: NOW }));
  const r = python('validate_docx.py', schemas || '-', file, empty);
  assert.ok(r.ok, r.out);
});

test('the schema check notices a file that is wrong', { skip: noPython || (schemas ? false : 'the Office schemas are not on this machine (set INSYS_OOXML_SCHEMAS)') }, () => {
  const files = unzipSync(exportDocx(sampleDoc(), { now: NOW }));
  const order = Object.keys(files);
  files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace('<w:body>', '<w:body><w:notAThing/>'));
  const bad = write('bad.docx', zipSync(Object.fromEntries(order.map((n) => [n, files[n]]))));
  const r = python('validate_docx.py', schemas, bad);
  assert.equal(r.ok, false);
  assert.match(r.out, /notAThing/);
});

test('python-docx reads the text, styles, table, sections and details the app wrote', { skip: noPython }, () => {
  const file = write('read.docx', exportDocx(sampleDoc(), { now: NOW }));
  const r = python('read_docx.py', file);
  assert.ok(r.ok, r.out);
  const got = JSON.parse(r.out);
  assert.equal(got.title, 'Sample');
  assert.equal(got.author, 'Sam');
  const byText = Object.fromEntries(got.paragraphs.map((p) => [p.text, p]));
  assert.equal(byText['The Title'].style, 'Title');
  assert.equal(byText['First heading'].style, 'Heading 1');
  assert.equal(byText['After the break'].style, 'Heading 2');
  assert.equal(byText['Bullet one'].style, 'List Paragraph');
  const mixed = got.paragraphs.find((p) => p.text.startsWith('Plain, bold'));
  assert.deepEqual(mixed.bold, ['bold']);
  assert.deepEqual(mixed.italic, ['italic red']);
  assert.deepEqual(got.tables[0][1].slice(0, 2), ['A2', 'B2']);
  assert.equal(got.sections.length, 2);
  assert.ok(got.sections[1].w > got.sections[1].h, 'the second section is landscape');
  assert.match(got.sections[0].header.join(' '), /Header/);
  assert.equal(got.pictures, 1);
});

test('a file written by python-docx is read: headings, runs, lists, table, picture, break, header, sections', { skip: noPython }, () => {
  const file = path.join(tmp, 'fixture.docx');
  const made = python('make_fixture.py', file);
  assert.ok(made.ok, made.out);
  const { doc, warnings } = importDocx(new Uint8Array(fs.readFileSync(file)));
  assert.deepEqual(warnings, []);
  assert.equal(doc.attrs.meta.title, 'Fixture title');
  assert.equal(doc.content.length, 2);
  const all = blocks(doc);
  const find = (t) => all.find((b) => b.type === 'paragraph' && plainText(b) === t);
  assert.equal(find('Made by python-docx').attrs.style, 'Title');
  assert.equal(find('First part').attrs.style, 'Heading1');
  assert.equal(find('A table').attrs.style, 'Heading2');
  assert.equal(find('Centred line').attrs.pPr.align, 'center');
  const runs = all.find((b) => b.type === 'paragraph' && plainText(b).startsWith('Plain then')).content;
  const marksOf = (t) => runs.find((r) => r.text === t).marks.map((m) => m.type).sort();
  assert.deepEqual(marksOf('bold'), ['bold']);
  assert.deepEqual(marksOf('italic green'), ['color', 'italic', 'size']);
  assert.equal(runs.find((r) => r.text === 'italic green').marks.find((m) => m.type === 'color').attrs.c, '#008000');
  assert.deepEqual(marksOf('underlined'), ['underline']);
  // the lists get their bullets and numbers from the styles python-docx uses
  const markers = computeMarkers(doc);
  const label = (t) => { for (const [node, m] of markers) if (plainText(node) === t) return m.text; return null; };
  assert.ok(label('Apples'), 'a bulleted paragraph has a marker');
  assert.equal(label('Step one'), '1.');
  assert.equal(label('Step two'), '2.');
  const table = all.find((b) => b.type === 'table');
  assert.deepEqual(table.content.map((row) => row.content.map((c) => plainText(c))), [['r1c1', 'r1c2', 'r1c3'], ['r2c1', 'r2c2', 'r2c3']]);
  assert.ok(all.some((b) => (b.content || []).some((n) => n.type === 'image' && n.attrs.src.startsWith('data:image/png;base64,'))), 'the picture came through');
  assert.ok(all.some((b) => b.type === 'page_break') || all.some((b) => (b.content || []).some((n) => n.type === 'hard_break' && n.attrs.kind === 'page')), 'the page break came through');
  assert.equal(plainText({ content: doc.content[0].attrs.headers.default }), 'Fixture header');
  assert.equal(plainText({ content: doc.content[0].attrs.footers.default }), 'Fixture footer');
  assert.ok(doc.content[1].attrs.page.w > doc.content[1].attrs.page.h, 'the last section is landscape');
  // and what was read can be written again as a valid file
  const again = write('fixture-again.docx', exportDocx(doc, { now: NOW }));
  const r = python('validate_docx.py', schemas || '-', again);
  assert.ok(r.ok, r.out);
});

test('LibreOffice opens the file and shows the same words', { skip: noOffice || noPdfText }, () => {
  const file = write('office.docx', exportDocx(sampleDoc(), { now: NOW }));
  const words = pdfText(convert(file, 'pdf'));
  for (const s of ['The Title', 'First heading', 'bold', 'italic red', 'Bullet one', 'Number one', 'A2', 'After the break', 'Landscape, two columns', 'Page 1 of']) assert.ok(words.includes(s), `the PDF has “${s}”`);
  assert.ok(!words.includes('deleted') || words.includes('inserted'), 'tracked changes are shown as marked');
  // and saved again by LibreOffice as a Word file, it still reads
  const back = importDocx(new Uint8Array(fs.readFileSync(convert(file, 'docx:MS Word 2007 XML'))));
  const texts = blocks(back.doc).filter((b) => b.type === 'paragraph').map((b) => plainText(b));
  assert.ok(texts.includes('First heading') && texts.includes('After the break'));
});

test('odd input is handled: not a zip, a zip that is not a Word file, characters XML cannot hold', () => {
  assert.throws(() => importDocx(new Uint8Array([1, 2, 3, 4])), /not a Word document|could not be read|zip/i);
  assert.throws(() => importDocx(zipSync({ 'hello.txt': strToU8('hi') })), /not a Word document|document\.xml/i);
  const doc = emptyDoc();
  doc.content[0].content = [para([text('bell\u0007 and <tag> & "quotes" \u{1F600}', [mark('bold', { on: true })])])];
  const back = importDocx(exportDocx(doc, { now: NOW })).doc;
  assert.equal(plainText(back.content[0].content[0]), 'bell and <tag> & "quotes" \u{1F600}');
});
