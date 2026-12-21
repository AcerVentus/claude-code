// The parts of the document engine that need no window: list numbering, fields, themes,
// the style sheet, counting, and Markdown in and out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, para, text, mark, LIST_PRESETS, applyTheme, THEMES, defaultStyles, defaultDefaults, resolveStyle, headingLevel, countWords, pageSizeName, PAGE_SIZES, plainText, newStyleId, normColor, rPrToMarks, marksToRPr } from '../app/js/core/model.js';
import { computeMarkers, formatNumber, toRoman, toLetters } from '../app/js/core/numbering.js';
import { formatDate, fieldText, fieldInstruction, parseInstruction } from '../app/js/core/fields.js';
import { buildStylesheet, plainDecls } from '../app/js/core/css.js';
import { docToMarkdown, markdownToHtml } from '../app/js/core/markdown.js';
import { parseXml, escapeText, escapeAttr } from '../app/js/core/xml.js';
import { sampleDoc } from './sample.mjs';

const listDoc = (numbering, items) => {
  const doc = emptyDoc();
  doc.attrs.numbering = numbering;
  doc.content[0].content = items.map(([t, numId, level, extra]) => para(t, 'ListParagraph', { numbering: { numId, level }, ...(extra || {}) }));
  return doc;
};
const labels = (doc) => { const m = computeMarkers(doc); return doc.content[0].content.map((b) => (m.get(b) || {}).text ?? null); };

test('numbers count up, start again under a new parent, and carry on after a deeper level', () => {
  const doc = listDoc({ 1: LIST_PRESETS.number() }, [['a', '1', 0], ['b', '1', 0], ['b1', '1', 1], ['b2', '1', 1], ['c', '1', 0], ['c1', '1', 1]]);
  assert.deepEqual(labels(doc), ['1.', '2.', 'a.', 'b.', '3.', 'a.']);
});

test('an outline list shows the whole path, and two lists count on their own', () => {
  const doc = listDoc({ 1: LIST_PRESETS.outline(), 2: LIST_PRESETS.number() }, [['a', '1', 0], ['a1', '1', 1], ['a2', '1', 1], ['x', '2', 0], ['a2i', '1', 2], ['b', '1', 0], ['y', '2', 0]]);
  assert.deepEqual(labels(doc), ['1.', '1.1', '1.2', '1.', '1.2.1', '2.', '2.']);
});

test('letters, roman numbers and other number looks', () => {
  assert.equal(toRoman(1994), 'MCMXCIV');
  assert.equal(toLetters(1), 'A');
  assert.equal(toLetters(27), 'AA');
  assert.equal(formatNumber(4, 'lowerRoman'), 'iv');
  assert.equal(formatNumber(3, 'upperLetter'), 'C');
  assert.equal(formatNumber(12, 'decimal'), '12');
  const doc = listDoc({ 1: LIST_PRESETS.roman() }, [['a', '1', 0], ['b', '1', 0], ['c', '1', 1]]);
  assert.deepEqual(labels(doc), ['I.', 'II.', 'A.']);
});

test('bullets, check lists and paragraphs outside any list', () => {
  const doc = listDoc({ 1: LIST_PRESETS.bullet(), 3: LIST_PRESETS.check() }, [['a', '1', 0], ['todo', '3', 0], ['done', '3', 0, { checked: true }]]);
  doc.content[0].content.push(para('plain'));
  const got = labels(doc);
  assert.equal(got[0], '•');
  assert.equal(got[1], '☐');
  assert.equal(got[2], '☐', 'the tick is drawn by the editor from the paragraph, not by the list');
  assert.equal(got[3], null);
});

test('dates follow Word date pictures', () => {
  const d = new Date(2026, 11, 7, 9, 5, 3);
  assert.equal(formatDate(d, 'd MMMM yyyy'), '7 December 2026');
  assert.equal(formatDate(d, 'dddd, d MMMM yyyy'), 'Monday, 7 December 2026');
  assert.equal(formatDate(d, 'MM/dd/yy'), '12/07/26');
  assert.equal(formatDate(d, 'HH:mm:ss'), '09:05:03');
  assert.equal(formatDate(d, "h:mm am/pm 'on' d MMM"), '9:05 am on 7 Dec');
});

test('fields show page numbers, counts and document details, and keep their Word instruction', () => {
  const ctx = { page: 3, pages: 12, sectionPages: 5, meta: { title: 'Plan', author: 'Sam' }, fileName: 'plan.docx', now: new Date(2026, 0, 2), pageFmt: (n) => formatNumber(n, 'lowerRoman') };
  assert.equal(fieldText({ kind: 'page' }, ctx), 'iii');
  assert.equal(fieldText({ kind: 'numpages' }, ctx), '12');
  assert.equal(fieldText({ kind: 'title' }, ctx), 'Plan');
  assert.equal(fieldText({ kind: 'author' }, ctx), 'Sam');
  assert.equal(fieldText({ kind: 'filename' }, ctx), 'plan.docx');
  assert.equal(fieldText({ kind: 'date', fmt: 'yyyy-MM-dd' }, ctx), '2026-01-02');
  for (const a of [{ kind: 'page' }, { kind: 'numpages' }, { kind: 'date', fmt: 'd MMMM yyyy' }, { kind: 'title' }]) {
    const back = parseInstruction(fieldInstruction(a), 'x');
    assert.equal(back.kind, a.kind);
    assert.equal(back.fmt || null, a.fmt || null);
  }
  // a field this app does not know keeps its instruction and what it last showed
  const other = parseInstruction(' MERGEFIELD FirstName ', 'Dear reader');
  assert.equal(other.kind, 'other');
  assert.equal(other.instr, 'MERGEFIELD FirstName');
  assert.equal(other.text, 'Dear reader');
  assert.equal(fieldText(other, ctx), null, 'it is left showing what it showed');
  assert.equal(fieldInstruction(other), 'MERGEFIELD FirstName');
});

test('styles inherit, headings know their level, and a theme changes fonts and colours', () => {
  const styles = defaultStyles();
  assert.equal(resolveStyle(styles, 'Heading2').rPr.bold, true);
  assert.equal(headingLevel(styles, 'Heading3'), 3);
  assert.equal(headingLevel(styles, 'Normal'), 0);
  const themed = applyTheme(styles, defaultDefaults(), 'editorial');
  assert.equal(themed.defaults.rPr.font, THEMES.editorial.body);
  assert.equal(resolveStyle(themed.styles, 'Heading1').rPr.font, THEMES.editorial.head);
  assert.equal(resolveStyle(themed.styles, 'Heading1').rPr.color, THEMES.editorial.accent);
  assert.equal(defaultStyles().Heading1.rPr.font, undefined, 'the built-in styles are not changed in place');
  assert.equal(newStyleId(styles, 'Heading 1'), 'Heading12');
  assert.equal(newStyleId(styles, 'Pull quote!'), 'Pullquote');
});

test('the style sheet has a rule for every style, scoped to its document', () => {
  const doc = emptyDoc();
  const css = buildStylesheet(doc.attrs, '.d-test');
  assert.match(css, /:where\(\.d-test\) p\.s-Heading1\b[^{]*\{[^}]*font-weight: ?(bold|700)/);
  assert.match(css, /\.s-Title\b/);
  assert.ok(!/undefined|NaN/.test(css), 'no broken values');
  const plain = plainDecls({ pPr: { align: 'center', spaceAfter: 8 }, rPr: { bold: true, size: 14, font: 'Arial', color: '#FF0000' } }).join('; ');
  assert.match(plain, /text-align: center/);
  assert.match(plain, /font-size: 14pt/);
  assert.ok(!plain.includes('var('), 'text that leaves the app carries no variables');
});

test('marks and run properties convert both ways', () => {
  const rPr = { bold: true, italic: true, underline: 'single', strike: true, color: '#112233', highlight: '#FFFF00', size: 13.5, font: 'Lato', vert: 'sup', smallCaps: true };
  assert.deepEqual(marksToRPr(rPrToMarks(rPr)), rPr);
  assert.equal(normColor('ff0000'), '#FF0000');
  assert.equal(normColor('auto'), null);
});

test('words, characters and paper sizes', () => {
  assert.deepEqual(countWords('It’s a well-known fact: 3.5 kg, e.g. “heavy”.'), { words: 8, chars: 45, charsNoSpaces: 38 });
  assert.equal(countWords('').words, 0);
  assert.equal(countWords('日本語 text').words, 2);
  assert.equal(pageSizeName(PAGE_SIZES.A4), 'A4');
  assert.equal(pageSizeName({ w: PAGE_SIZES.Letter.h, h: PAGE_SIZES.Letter.w }), 'Letter');
  assert.equal(pageSizeName({ w: 500, h: 500 }), null);
});

test('a document becomes Markdown: headings, emphasis, lists, table, link, footnote', () => {
  const doc = sampleDoc();
  const s = doc.content[0].content;
  s.push(para([text('See the note'), { type: 'note', attrs: { kind: 'footnote', content: [para('The small print.', 'FootnoteText')] } }]));
  s.push(para('const a = 1;', 'Code'), para('const b = 2;', 'Code'), para('Wise words', 'Quote'));
  const md = docToMarkdown(doc);
  assert.match(md, /^# The Title$/m);
  assert.match(md, /^## First heading$/m);
  assert.match(md, /^### After the break$/m);
  assert.match(md, /\*\*bold\*\*/);
  assert.match(md, /\*italic red\*/);
  assert.match(md, /\[link\]\(https:\/\/example\.com/);
  assert.match(md, /^- Bullet one$/m);
  assert.match(md, /^ {4}- Bullet two$/m);
  assert.match(md, /^1\. Number one$/m);
  assert.match(md, /^- \[x\] Done item$/m);
  assert.match(md, /^- \[ \] Open item$/m);
  assert.match(md, /^\| A2 \| B2 \|/m);
  assert.match(md, /See the note\[\^2\]/);
  assert.match(md, /^\[\^2\]: The small print\.$/m);
  assert.match(md, /```\nconst a = 1;\nconst b = 2;\n```/);
  assert.match(md, /^> Wise words$/m);
  assert.ok(md.includes('inserted') && !md.includes('deleted'), 'text that is tracked as deleted is left out');
});

test('Markdown becomes HTML the editor can read', () => {
  const html = markdownToHtml('# Title\n\nSome **bold** and *italic* and `code` and [a link](https://example.com).\n\n- one\n- two\n    - deeper\n\n1. first\n2. second\n\n- [x] done\n- [ ] open\n\n> quoted\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```\nlet x = 1 < 2;\n```\n');
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<(strong|b)>bold<\/(strong|b)>/);
  assert.match(html, /<(em|i)>italic<\/(em|i)>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com">a link<\/a>/);
  assert.match(html, /<ul>[\s\S]*<li>[\s\S]*one[\s\S]*<ul>[\s\S]*deeper/);
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html, /<ul><li><input type="checkbox" checked>done<\/li><li><input type="checkbox">open<\/li><\/ul>/);
  assert.match(html, /<blockquote>[\s\S]*quoted/);
  assert.match(html, /<table>[\s\S]*<td><p>1<\/p><\/td>/);
  assert.match(html, /let x = 1 &lt; 2;/);
  assert.ok(!/<script/i.test(markdownToHtml('<script>alert(1)</script>')), 'markup in the text is shown as text, not run');
});

test('the XML reader and writer escape what they must', () => {
  const root = parseXml('<?xml version="1.0"?><a xmlns:w="urn:w"><w:b w:x="1 &amp; 2">t &lt; u<!-- c --><![CDATA[<raw>]]></w:b></a>');
  const b = root.children.find((c) => typeof c !== 'string');
  assert.equal(b.name, 'w:b');
  assert.equal(b.attrs['w:x'], '1 & 2');
  assert.equal(b.children.filter((c) => typeof c === 'string').join(''), 't < u<raw>');
  assert.equal(escapeText('a<b>&\u0001'), 'a&lt;b&gt;&amp;');
  assert.equal(escapeAttr('"q"\n'), '&quot;q&quot;&#10;');
  assert.equal(plainText(para([text('x', [mark('bold', { on: true })]), { type: 'tab' }, text('y')])), 'x\ty');
});
