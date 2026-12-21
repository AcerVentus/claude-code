// Ready-made documents to start from. Each one is built with the same styles a blank
// document has, so changing the theme or a style changes the whole template with it.
import { emptyDoc, para, text, mark, LIST_PRESETS, applyTheme, defaultSection, TABLE_LOOK } from './core/model.js';

const b = (s) => text(s, [mark('bold', { on: true })]);
const field = (kind, fmt = null) => ({ type: 'field', attrs: { kind, fmt, name: null, instr: null, text: '' } });
const tab = () => ({ type: 'tab' });
const li = (s, numId, level = 0, extra = {}) => para(s, 'ListParagraph', { numbering: { numId, level }, ...extra });
const cell = (content, w) => ({ type: 'table_cell', attrs: { colspan: 1, rowspan: 1, colwidth: [w], bg: null, borders: null, valign: 'top' }, content: Array.isArray(content) ? content : [para(content)] });
const row = (cells) => ({ type: 'table_row', attrs: { height: null, heightRule: 'atLeast', header: false, cantSplit: false }, content: cells });
const table = (rows, style = 'TableAccent') => ({ type: 'table', attrs: { style, align: null, width: null, indent: 0, borders: null, look: { ...TABLE_LOOK } }, content: rows });

function base({ paper, author, theme }) {
  const doc = emptyDoc({ paper, author });
  if (theme && theme !== 'insys') {
    const t = applyTheme(doc.attrs.styles, doc.attrs.defaults, theme);
    doc.attrs.styles = t.styles; doc.attrs.defaults = t.defaults; doc.attrs.settings.theme = theme;
  }
  return doc;
}
const textWidthPx = (paper) => { const s = defaultSection(paper); return Math.floor((s.page.w - s.margins.left - s.margins.right) * 96 / 72); };
const today = () => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

export const TEMPLATES = [
  {
    id: 'blank', name: 'Blank document', about: 'An empty page.',
    build: (o) => base(o),
  },
  {
    id: 'letter', name: 'Letter', about: 'A formal letter with your address, the date and a sign-off.',
    build(o) {
      const doc = base(o);
      const me = o.author || 'Your Name';
      doc.attrs.meta.title = 'Letter';
      doc.content[0].content = [
        para([b(me)], 'NoSpacing'), para('Street address', 'NoSpacing'), para('Town, postcode', 'NoSpacing'), para('Phone · e-mail', 'NoSpacing'),
        para('', 'Normal'), para(today()), para('', 'Normal'),
        para('Recipient name', 'NoSpacing'), para('Their role', 'NoSpacing'), para('Organisation', 'NoSpacing'), para('Street address', 'NoSpacing'), para('Town, postcode', 'NoSpacing'),
        para('', 'Normal'), para('Dear Recipient name,'),
        para([b('Subject of the letter')]),
        para('Open with the reason you are writing. One or two sentences is enough to set out what the letter is about and what you would like to happen.'),
        para('Use the middle of the letter for the detail: the facts, dates and references the reader needs. Keep each paragraph to one point.'),
        para('Close by saying what you will do next, or what you would like the reader to do, and by when.'),
        para('Yours sincerely,'), para(''), para(''), para([b(me)]),
      ];
      return doc;
    },
  },
  {
    id: 'resume', name: 'Résumé', about: 'One page: profile, experience, education and skills.',
    build(o) {
      const doc = base(o);
      const me = o.author || 'Your Name';
      doc.attrs.numbering = { 1: LIST_PRESETS.bullet() };
      doc.attrs.meta.title = `${me}: résumé`;
      const sec = doc.content[0];
      sec.attrs.margins = { ...sec.attrs.margins, top: 54, bottom: 54, left: 60, right: 60 };
      const rightTab = { tabs: [{ pos: sec.attrs.page.w - 120, align: 'right' }] };
      const job = (title, where, when, points) => [para([b(title), text(` · ${where}`), tab(), text(when)], 'Normal', { ...rightTab, spaceAfter: 2, keepNext: true }), ...points.map((p) => li(p, '1'))];
      sec.content = [
        para(me, 'Title'),
        para('Role or headline · Town · phone · e-mail · website', 'Subtitle'),
        para('Profile', 'Heading2'),
        para('Two or three lines on who you are, what you are good at and what you are looking for. Write it last, once the rest of the page is done.'),
        para('Experience', 'Heading2'),
        ...job('Job title', 'Employer', '2023 to now', ['What you were responsible for, starting with a verb.', 'A result you can put a number on.', 'Something you improved, built or led.']),
        ...job('Job title', 'Employer', '2020 to 2023', ['What you were responsible for.', 'A result you can put a number on.']),
        para('Education', 'Heading2'),
        para([b('Qualification'), text(' · School or university'), tab(), text('2016 to 2020')], 'Normal', rightTab),
        para('Skills', 'Heading2'),
        para('Skill one · Skill two · Skill three · Language (level) · Tools you use every day'),
      ];
      return doc;
    },
  },
  {
    id: 'report', name: 'Report', about: 'A title page, a list of contents, numbered pages and sample sections.',
    build(o) {
      const doc = base(o);
      const me = o.author || 'Author';
      doc.attrs.numbering = { 1: LIST_PRESETS.bullet(), 2: LIST_PRESETS.number() };
      doc.attrs.meta.title = 'Report title';
      const sec = doc.content[0];
      sec.attrs.titlePage = true;
      sec.attrs.headers = { default: [para([field('title'), tab(), tab(), text(me)], 'Header')], first: null, even: null };
      sec.attrs.footers = { default: [para([text('Page '), field('page'), text(' of '), field('numpages')], 'Footer', { align: 'center' })], first: null, even: null };
      const w = Math.floor(textWidthPx(o.paper) / 3);
      sec.content = [
        para('', 'Normal', { spaceBefore: 150 }),
        para('Report title', 'Title'),
        para('A short line that says what the report covers', 'Subtitle'),
        para([text(`${me} · ${today()}`)], 'Normal'),
        { type: 'page_break', attrs: { kind: 'page' } },
        { type: 'toc', attrs: { min: 1, max: 3, title: 'Contents', entries: [] } },
        { type: 'page_break', attrs: { kind: 'page' } },
        para('Summary', 'Heading1'),
        para('Say in one paragraph what was looked at, what was found and what you recommend. Many readers will only read this part.'),
        para('Background', 'Heading1'),
        para('Explain why the work was done and what the reader needs to know before the findings make sense.'),
        para('Scope', 'Heading2'),
        li('What was included.', '1'), li('What was left out, and why.', '1'),
        para('Findings', 'Heading1'),
        para('Set out what you found, one point per section, with the evidence for each.'),
        table([
          row([cell([para([b('Measure')])], w), cell([para([b('Before')])], w), cell([para([b('After')])], w)]),
          row([cell('First measure', w), cell('0', w), cell('0', w)]),
          row([cell('Second measure', w), cell('0', w), cell('0', w)]),
        ]),
        para([text('Table '), { type: 'field', attrs: { kind: 'seq', fmt: null, name: 'Table', instr: null, text: '1' } }, text(': what the table shows')], 'Caption', { spaceBefore: 4 }),
        para('Recommendations', 'Heading1'),
        li('The first thing to do, who should do it, and by when.', '2'), li('The second thing to do.', '2'), li('The third thing to do.', '2'),
        para('Next steps', 'Heading1'),
        para('Close with what happens now.'),
      ];
      return doc;
    },
  },
  {
    id: 'meeting', name: 'Meeting notes', about: 'Who was there, what was decided and who does what by when.',
    build(o) {
      const doc = base(o);
      doc.attrs.numbering = { 1: LIST_PRESETS.bullet(), 2: LIST_PRESETS.check(), 3: LIST_PRESETS.number() };
      doc.attrs.meta.title = 'Meeting notes';
      const full = textWidthPx(o.paper);
      const w1 = Math.floor(full * 0.5), w2 = Math.floor(full * 0.25), w3 = full - w1 - w2;
      doc.content[0].content = [
        para('Meeting notes', 'Title'),
        para(`${today()} · place or call link`, 'Subtitle'),
        para([b('Present: '), text('names')], 'NoSpacing'), para([b('Apologies: '), text('names')], 'NoSpacing'), para([b('Notes by: '), text(o.author || 'name')]),
        para('Agenda', 'Heading2'),
        li('First item', '3'), li('Second item', '3'), li('Any other business', '3'),
        para('Notes', 'Heading2'),
        li('What was discussed under the first item.', '1'), li('What was decided.', '1'),
        para('Actions', 'Heading2'),
        table([
          row([cell([para([b('Action')])], w1), cell([para([b('Who')])], w2), cell([para([b('By when')])], w3)]),
          row([cell('', w1), cell('', w2), cell('', w3)]),
          row([cell('', w1), cell('', w2), cell('', w3)]),
          row([cell('', w1), cell('', w2), cell('', w3)]),
        ]),
        para('', 'Normal'),
        para('Before next time', 'Heading2'),
        li('Send these notes round', '2'), li('Book the next meeting', '2'),
      ];
      return doc;
    },
  },
  {
    id: 'essay', name: 'Essay', about: 'Double spacing, indented paragraphs, your name and page numbers at the top.',
    build(o) {
      const doc = base({ ...o, theme: 'classic' });
      const me = o.author || 'Your Name';
      doc.attrs.defaults.rPr.size = 12;
      doc.attrs.defaults.pPr = { spaceAfter: 0, line: 2, lineRule: 'auto' };
      doc.attrs.meta.title = 'Essay title';
      const sec = doc.content[0];
      sec.attrs.margins = { ...sec.attrs.margins, top: 72, bottom: 72, left: 72, right: 72 };
      sec.attrs.headers = { default: [para([text(`${me.split(' ').pop()} `), field('page')], 'Header', { align: 'right' })], first: null, even: null };
      const body = { indentFirst: 36 };
      sec.content = [
        para(me), para('Tutor or course'), para(today()),
        para('Essay title', 'Normal', { align: 'center' }),
        para('Start with the question you are answering and the line you will take. A reader should know by the end of this paragraph what you are going to argue.', 'Normal', body),
        para('Give each paragraph in the middle one point, the evidence for it, and a sentence that ties it back to your argument.', 'Normal', body),
        para('End by drawing the points together. Do not bring in anything new here.', 'Normal', body),
      ];
      return doc;
    },
  },
];
export const buildTemplate = (id, opts) => (TEMPLATES.find((t) => t.id === id) || TEMPLATES[0]).build(opts);
