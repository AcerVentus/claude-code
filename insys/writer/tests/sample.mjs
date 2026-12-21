// A document that uses a bit of everything, for the tests of the Word reader and writer.
import { para, text, mark, section, defaultSection, LIST_PRESETS, docAttrs } from '../app/js/core/model.js';

export const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC';
/** Keys in a fixed order and no undefined values, so that two documents can be compared as text. */
export const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, canon(v[k])])) : v);

export function sampleDoc() {
  const png = PNG;
  const attrs = docAttrs();
  attrs.numbering = { 1: LIST_PRESETS.bullet(), 2: LIST_PRESETS.number(), 3: LIST_PRESETS.check() };
  attrs.comments = { c0: { id: 'c0', author: 'Sam', initials: 'S', date: '2026-12-07T10:00:00Z', text: 'Check this', done: false, parent: null }, c1: { id: 'c1', author: 'Ana', initials: 'A', date: '2026-12-07T11:00:00Z', text: 'Done', done: false, parent: 'c0' } };
  attrs.meta.title = 'Sample'; attrs.meta.author = 'Sam';
  attrs.settings.watermark = { text: 'DRAFT', color: '#C0C0C0', diagonal: true };
  const cell = (t, a = {}) => ({ type: 'table_cell', attrs: { colspan: 1, rowspan: 1, colwidth: null, bg: null, borders: null, valign: 'top', ...a }, content: [para(t)] });
  const row = (...cells) => ({ type: 'table_row', attrs: { height: null, heightRule: 'atLeast', header: false, cantSplit: false }, content: cells });
  const s1 = defaultSection();
  s1.headers.default = [para([text('Header '), { type: 'field', attrs: { kind: 'title', fmt: null, name: null, instr: null, text: 'Sample' } }], 'Header')];
  s1.footers.default = [para([text('Page '), { type: 'field', attrs: { kind: 'page', fmt: null, name: null, instr: null, text: '1' } }, text(' of '), { type: 'field', attrs: { kind: 'numpages', fmt: null, name: null, instr: null, text: '2' } }], 'Footer', { align: 'center' })];
  const s2 = defaultSection(); s2.page = { w: 841.9, h: 595.3 }; s2.cols = { count: 2, gap: 36, sep: true };
  const doc = { type: 'doc', attrs, content: [
    section([
      para('The Title', 'Title'),
      { type: 'toc', attrs: { min: 1, max: 3, title: 'Contents', entries: [{ level: 1, text: 'First heading', page: 1 }, { level: 2, text: 'After the break', page: 2 }] } },
      para('First heading', 'Heading1'),
      para([text('Plain, '), text('bold', [mark('bold', { on: true })]), text(' and '), text('italic red', [mark('italic', { on: true }), mark('color', { c: '#FF0000' })]), text(' with a '), text('link', [mark('link', { href: 'https://example.com/', title: null })]), text(' and a note'), { type: 'note', attrs: { kind: 'footnote', content: [para('The footnote text.', 'FootnoteText')] } }, text('.')]),
      para([text('Commented text', [mark('comment', { id: 'c0' })]), text(' then '), text('inserted', [mark('ins', { author: 'Sam', date: '2026-12-07T10:00:00Z' })]), text('deleted', [mark('del', { author: 'Sam', date: '2026-12-07T10:00:00Z' })])]),
      para('Bullet one', 'ListParagraph', { numbering: { numId: '1', level: 0 } }),
      para('Bullet two', 'ListParagraph', { numbering: { numId: '1', level: 1 } }),
      para('Number one', 'ListParagraph', { numbering: { numId: '2', level: 0 } }),
      para('Done item', 'ListParagraph', { numbering: { numId: '3', level: 0 }, checked: true }),
      para('Open item', 'ListParagraph', { numbering: { numId: '3', level: 0 } }),
      para([{ type: 'image', attrs: { src: png, w: 60, h: 60, alt: 'dot', title: '', name: 'Pic', wrap: 'inline', rot: 0, border: null } }, { type: 'tab' }, text('after tab'), { type: 'hard_break', attrs: { kind: 'line' } }, text('next line')], 'Normal', { align: 'center', spaceBefore: 6, indentLeft: 18, indentFirst: -18 }),
      { type: 'table', attrs: { style: 'TableGrid', align: null, width: null, indent: 0, borders: null, look: { firstRow: true, lastRow: false, firstCol: false, lastCol: false, bandRow: true, bandCol: false } }, content: [
        row(cell('A1', { colspan: 2, colwidth: [120, 120] }), cell('C1', { rowspan: 2, bg: '#EEF4FC', colwidth: [100] })),
        row(cell('A2', { colwidth: [120] }), cell('B2', { colwidth: [120] })) ] },
      { type: 'page_break', attrs: { kind: 'page' } },
      para('After the break', 'Heading2'),
    ], s1),
    section([para('Landscape, two columns')], s2),
  ] };
  return doc;
}
