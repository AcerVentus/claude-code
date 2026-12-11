// Everything the window can be asked to do, by name. The tool tabs, the menus, the keyboard
// and the desktop app's menu bar all go through act('name').
import { app, run, target, mainEd, saveSettings, refresh, emit, author, initialsOf, newId } from './state.js';
import * as C from './editor/commands.js';
import { schema } from './editor/schema.js';
import { NodeSelection } from '../vendor/prosemirror.js';
import { listChanges, resolveChanges, changeNear } from './editor/track.js';
import { MARGIN_PRESETS, PAGE_SIZES, LIST_PRESETS, defaultParaStyle } from './core/model.js';
import * as D from './dialogs.js';
import * as docs from './docs.js';
import { toast } from './ui.js';
import { ensureFonts } from './fonts.js';

const N = schema.nodes;
const needDoc = (fn) => (...args) => (app.doc ? fn(...args) : undefined);
const inField = () => { const el = document.activeElement; return !!el && /^(INPUT|TEXTAREA)$/.test(el.tagName); };
const inBody = () => { const ed = target(); return !!ed && !ed.mini; };
const bodyOnly = (what) => { if (inBody()) return true; toast(`${what} goes in the text of the document. Press Esc to leave the ${app.session && app.session.kind === 'note' ? 'note' : 'header or footer'} first.`); return false; };

// ---- review ---------------------------------------------------------------------------------
function selectChange(ed, ch) {
  if (!ch) return;
  if (ch.para !== undefined) ed.goTo(ch.from); else ed.goTo(ch.from, ch.to);
}
function resolveOne(accept) {
  const ed = mainEd();
  if (!ed) return;
  docs.closeSession();
  const state = ed.state;
  let ch = changeNear(state, 0);
  if (!ch) { ch = changeNear(state, 1); if (!ch) { toast('There are no tracked changes in this document.'); return; } selectChange(ed, ch); return; }
  // a selection that covers several changes settles all of them
  const { from, to, empty } = state.selection;
  const span = empty ? [ch.from, ch.to] : [Math.min(from, ch.from), Math.max(to, ch.to)];
  const tr = resolveChanges(state, accept, span[0], span[1]);
  if (tr) ed.apply(tr);
  const next = changeNear(ed.state, 1);
  if (next && listChanges(ed.doc).length) selectChange(ed, next);
  ed.focus();
}
function resolveAll(accept) {
  const ed = mainEd();
  if (!ed) return;
  docs.closeSession();
  const n = listChanges(ed.doc).length;
  if (!n) { toast('There are no tracked changes in this document.'); return; }
  const tr = resolveChanges(ed.state, accept);
  if (tr) ed.apply(tr);
  toast(`${n} ${n === 1 ? 'change' : 'changes'} ${accept ? 'accepted' : 'rejected'}.`);
}
function stepChange(dir) {
  const ed = mainEd();
  if (!ed) return;
  docs.closeSession();
  const ch = changeNear(ed.state, dir);
  if (!ch) { toast('There are no tracked changes in this document.'); return; }
  selectChange(ed, ch);
}
export function newComment() {
  const ed = mainEd();
  if (!ed || !bodyOnly('A comment')) return;
  if (ed.state.selection.empty && !C.wordAt(ed.state, ed.state.selection.from)) { toast('Select the words the comment is about first.'); return; }
  emit('comment-draft');
}
export function addCommentNow(text, parent = null) {
  const ed = mainEd();
  if (!ed || !text.trim()) return null;
  const name = author();
  const c = { id: newId('c'), author: name, initials: initialsOf(name), date: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), text: text.trim(), done: false, parent };
  if (parent) ed.exec(C.updateComments((all) => ({ ...all, [c.id]: c })), false);
  else if (!ed.exec(C.addComment(c), false)) return null;
  return c;
}

// ---- reading aloud -----------------------------------------------------------------------------
export const speaking = () => typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking;
function readAloud() {
  if (typeof speechSynthesis === 'undefined') { toast('Reading aloud is not available on this computer.'); return; }
  if (speechSynthesis.speaking) { speechSynthesis.cancel(); refresh(); return; }
  const ed = target();
  if (!ed) return;
  const { doc, selection } = ed.state;
  const from = selection.empty ? selection.$from.start(Math.min(selection.$from.depth, 2)) - 1 : selection.from;
  const text = doc.textBetween(Math.max(0, from), selection.empty ? doc.content.size : selection.to, '\n', ' ').slice(0, 30000);
  if (!text.trim()) return;
  for (const part of text.split(/\n+/).filter((p) => p.trim())) {
    const u = new SpeechSynthesisUtterance(part);
    u.lang = doc.attrs.settings.lang || 'en-US';
    u.onend = () => refresh();
    speechSynthesis.speak(u);
  }
  refresh();
}

// ---- pages ---------------------------------------------------------------------------------------
function pageNumber(where, kind) {
  const ed = mainEd();
  if (!ed) return;
  docs.closeSession();
  const field = (k) => ({ type: 'field', attrs: { kind: k, fmt: null, name: null, instr: null, text: '' } });
  const style = where === 'headers' ? 'Header' : 'Footer';
  const content = kind === 'xofy' ? [{ type: 'text', text: 'Page ' }, field('page'), { type: 'text', text: ' of ' }, field('numpages')] : [field('page')];
  const para = { type: 'paragraph', attrs: { style: ed.doc.attrs.styles[style] ? style : defaultParaStyle(ed.doc.attrs.styles), pPr: { align: where === 'headers' ? 'right' : 'center' }, track: null }, content };
  // the header or footer that pages of this section show: this section's own, or the first section's
  const cur = C.currentSection(ed.state);
  const own = cur.node.attrs[where] && cur.node.attrs[where].default;
  const pos = own ? cur.pos : 0;
  const node = ed.doc.nodeAt(pos);
  const had = node.attrs[where].default;
  const blank = !had || !had.length || (had.length === 1 && !(had[0].content && had[0].content.length));
  const blocks = blank ? [para] : [...had, para];
  ed.apply(ed.state.tr.setNodeMarkup(pos, null, { ...node.attrs, [where]: { ...node.attrs[where], default: blocks } }).setMeta('skipTrack', true));
  toast(`Page numbers added to the ${where === 'headers' ? 'top' : 'bottom'} of every page. Double-click one to change it.`);
}
const setMargins = (id) => { const m = MARGIN_PRESETS[id]; run(C.setSection((a) => ({ margins: { ...a.margins, top: m.top, bottom: m.bottom, left: m.left, right: m.right } }), false)); };
function setOrientation(landscape) {
  run(C.setSection((a) => { const wide = a.page.w > a.page.h; return wide === landscape ? {} : { page: { w: a.page.h, h: a.page.w } }; }));
}
function setPaper(id) {
  const s = PAGE_SIZES[id];
  if (!s) return;
  run(C.setSection((a) => ({ page: a.page.w > a.page.h ? { w: s.h, h: s.w } : { w: s.w, h: s.h } })));
}
const setColumns = (count) => run(C.setSection((a) => ({ cols: { ...a.cols, count } })));

async function applyFont(name) {
  await ensureFonts([name]);
  run(C.setMark('font', { family: name }));
}

export const ACTIONS = {
  // file
  new: () => docs.newDoc('blank'),
  'new-template': async () => { const id = await D.templateDialog(); if (id) docs.newDoc(id); },
  open: () => docs.openDialog(),
  save: needDoc(() => docs.saveDoc(app.doc)),
  'save-as': needDoc(() => docs.saveDoc(app.doc, { as: true })),
  'save-template': needDoc(() => docs.saveDoc(app.doc, { template: true })),
  'export-pdf': needDoc(() => docs.printDoc({ pdf: true })),
  'export-pdf-pages': needDoc(() => docs.exportPdfPages()),
  'export-html': needDoc(() => docs.exportAs('html')),
  'export-md': needDoc(() => docs.exportAs('md')),
  'export-txt': needDoc(() => docs.exportAs('txt')),
  print: needDoc(() => docs.printDoc()),
  'close-doc': needDoc(() => docs.closeDoc(app.doc)),
  properties: needDoc(() => D.propertiesDialog()),
  options: () => D.optionsDialog(),
  shortcuts: () => D.shortcutsDialog(),
  about: () => D.aboutDialog(),
  // edit
  // while the typing cursor is in a text box (find, a comment, a dialog) undo belongs to that box
  undo: () => { if (inField()) document.execCommand('undo'); else { const ed = target(); if (ed) ed.undo(); } },
  redo: () => { if (inField()) document.execCommand('redo'); else { const ed = target(); if (ed) ed.redo(); } },
  find: needDoc(() => emit('find', { replace: false })),
  replace: needDoc(() => emit('find', { replace: true })),
  'select-all': () => run(C.selectAll),
  goto: needDoc(() => D.goToDialog()),
  // text
  bold: () => run(C.toggleBool('bold')), italic: () => run(C.toggleBool('italic')), underline: () => run(C.toggleMark('underline')),
  strike: () => run(C.toggleMark('strike')), sup: () => run(C.toggleVert('sup')), sub: () => run(C.toggleVert('sub')),
  grow: () => run(C.stepSize(1)), shrink: () => run(C.stepSize(-1)), clear: () => run(C.clearFormatting),
  font: () => D.fontDialog(), paragraph: () => D.paragraphDialog(), tabs: () => D.tabsDialog(), borders: () => D.bordersDialog(),
  'align-left': () => run(C.setAlign('left')), 'align-center': () => run(C.setAlign('center')), 'align-right': () => run(C.setAlign('right')), 'align-justify': () => run(C.setAlign('justify')),
  bullets: () => run(C.toggleList('bullet')), numbers: () => run(C.toggleList('number')), checklist: () => run(C.toggleList('check')),
  indent: () => run(C.indent(1)), outdent: () => run(C.indent(-1)),
  'restart-list': () => run(C.restartList),
  painter: () => {
    const ed = target();
    if (!ed) return;
    if (app.painterArmed) { app.painterArmed = false; refresh(); return; }
    app.painter = C.copyFormat(ed.state);
    app.painterArmed = true;
    toast('Now select the text that should look the same.');
    refresh();
  },
  // insert
  table: () => D.insertTableDialog(),
  picture: () => (C.formatAt(target().state).image ? D.pictureDialog() : D.insertPicture()),
  'insert-picture': () => D.insertPicture(),
  link: () => D.linkDialog(),
  bookmark: () => D.bookmarkDialog(),
  comment: () => newComment(),
  header: needDoc(() => docs.editHF('headers')),
  footer: needDoc(() => docs.editHF('footers')),
  'pagenum-top': () => pageNumber('headers', 'n'), 'pagenum-bottom': () => pageNumber('footers', 'n'), 'pagenum-xofy': () => pageNumber('footers', 'xofy'),
  'pagenum-here': () => run(C.insertField({ kind: 'page', text: '' })),
  'pagecount-here': () => run(C.insertField({ kind: 'numpages', text: '' })),
  date: () => D.dateDialog(),
  symbol: () => D.symbolDialog(),
  rule: () => run(C.insertRule),
  footnote: () => { if (bodyOnly('A footnote') && run(C.insertNote('footnote'), false)) docs.editNoteAt(mainEd().state.selection.from - 1); },
  endnote: () => { if (bodyOnly('An endnote') && run(C.insertNote('endnote'), false)) docs.editNoteAt(mainEd().state.selection.from - 1); },
  'page-break': () => { if (bodyOnly('A page break') && !run(C.insertBreak('page'))) toast('A page break cannot go inside a table.'); },
  'column-break': () => { if (bodyOnly('A column break') && !run(C.insertBreak('column'))) toast('A column break cannot go inside a table.'); },
  'section-break': () => { if (bodyOnly('A section break') && !run(C.insertSectionBreak('nextPage'))) toast('A section break cannot go inside a table.'); },
  toc: () => { if (bodyOnly('A contents list')) D.tocDialog(); },
  'toc-options': () => D.tocDialog(),
  'toc-update': () => { const ed = mainEd(); if (!ed) return; ed.tocTurns = 0; ed.layout.flush(); toast(ed.tocNodes().length ? (ed.refreshToc() ? 'The contents list is up to date.' : 'The contents list was already up to date.') : 'This document has no contents list.'); },
  caption: () => D.captionDialog(),
  // layout
  'page-setup': needDoc(() => D.pageSetup()),
  'margins-normal': () => setMargins('normal'), 'margins-narrow': () => setMargins('narrow'), 'margins-moderate': () => setMargins('moderate'), 'margins-wide': () => setMargins('wide'),
  portrait: () => setOrientation(false), landscape: () => setOrientation(true),
  'cols-1': () => setColumns(1), 'cols-2': () => setColumns(2), 'cols-3': () => setColumns(3),
  hyphenate: () => { const ed = mainEd(); if (ed) ed.exec(C.patchSettings({ hyphenate: !ed.doc.attrs.settings.hyphenate })); },
  watermark: needDoc(() => D.watermarkDialog()),
  'page-background': needDoc(() => D.pageBackgroundDialog()),
  // table
  'row-above': () => run(C.tableCmd('addRowBefore')), 'row-below': () => run(C.tableCmd('addRowAfter')),
  'col-left': () => run(C.tableCmd('addColumnBefore')), 'col-right': () => run(C.tableCmd('addColumnAfter')),
  'delete-row': () => run(C.tableCmd('deleteRow')), 'delete-col': () => run(C.tableCmd('deleteColumn')), 'delete-table': () => run(C.tableCmd('deleteTable')),
  'merge-cells': () => { if (!run(C.tableCmd('mergeCells'))) toast('Drag across the cells to join first.'); },
  'split-cell': () => { if (!run(C.tableCmd('splitCell'))) toast('Only a cell that was joined from several can be split.'); },
  'distribute-cols': () => run(C.distributeColumns),
  'select-table': () => run(C.selectTable),
  'table-props': () => D.tableDialog(),
  'heading-row': () => { const ed = target(); const t = ed && C.formatAt(ed.state).table; if (t) ed.exec(C.setTable({ look: { ...t.attrs.look, firstRow: !t.attrs.look.firstRow } })); },
  // picture
  'wrap-inline': () => setImage({ wrap: 'inline' }), 'wrap-left': () => setImage({ wrap: 'left' }), 'wrap-right': () => setImage({ wrap: 'right' }),
  'picture-fit': () => { const ed = target(); const img = ed && C.formatAt(ed.state).image; if (!img) return; const w = ed.contentWidthPt(); setImage({ w: Math.round(w * 100) / 100, h: Math.round(w * img.attrs.h / img.attrs.w * 100) / 100 }); },
  'picture-props': () => D.pictureDialog(),
  // review
  track: () => { const ed = mainEd(); if (!ed) return; docs.closeSession(); const on = !ed.doc.attrs.settings.track; ed.exec(C.patchSettings({ track: on })); toast(on ? 'Changes are now tracked.' : 'Changes are no longer tracked.'); },
  accept: () => resolveOne(true), reject: () => resolveOne(false),
  'accept-all': () => resolveAll(true), 'reject-all': () => resolveAll(false),
  'next-change': () => stepChange(1), 'prev-change': () => stepChange(-1),
  'view-markup': () => setView({ mode: 'markup' }), 'view-final': () => setView({ mode: 'final' }), 'view-original': () => setView({ mode: 'original' }),
  'show-comments': () => setView({ comments: app.doc.view.comments === false }),
  'word-count': needDoc(() => D.wordCountDialog()),
  language: needDoc(() => D.languageDialog()),
  spelling: () => { saveSettings({ spell: app.settings.spell === false }); for (const d of app.docs) { d.ed.spell = app.settings.spell; d.ed.view.setProps({}); } toast(app.settings.spell ? 'Spelling is checked as you type.' : 'Spelling is no longer checked.'); refresh(); },
  'read-aloud': () => readAloud(),
  'read-only': () => { const ed = mainEd(); if (!ed) return; ed.readOnly = !ed.readOnly; ed.view.setProps({}); toast(ed.readOnly ? 'The document is locked: it can be read but not changed.' : 'The document can be changed again.'); refresh(); },
  // view
  'view-pages': () => setView({ paged: true }), 'view-web': () => setView({ paged: false }),
  focus: () => setView({ focus: !app.doc.view.focus }),
  marks: () => setView({ marks: !app.doc.view.marks }),
  'toggle-sidebar': () => { saveSettings({ side: !app.settings.side }); emit('side'); },
  'zoom-in': () => app.doc && docs.setZoom(app.doc.ed.zoom + 0.1), 'zoom-out': () => app.doc && docs.setZoom(app.doc.ed.zoom - 0.1), 'zoom-100': () => docs.setZoom(1), 'zoom-fit': () => docs.zoomToWidth(),
  'theme-system': () => { saveSettings({ theme: 'system' }); D.applyWindowTheme(); }, 'theme-light': () => { saveSettings({ theme: 'light' }); D.applyWindowTheme(); }, 'theme-dark': () => { saveSettings({ theme: 'dark' }); D.applyWindowTheme(); },
  // from the desktop app
  'close-window': async () => { if (await docs.closeAll()) { if (app.native) app.native.closeNow(); } else if (app.native && app.native.cancelClose) app.native.cancelClose(); },
};
function setImage(patch) {
  const ed = target();
  if (!ed) return;
  const sel = ed.state.selection;
  if (!sel.node || sel.node.type !== N.image) return;
  const tr = ed.state.tr.setNodeMarkup(sel.from, null, { ...sel.node.attrs, ...patch });
  ed.apply(tr.setSelection(NodeSelection.create(tr.doc, sel.from))); // the picture stays selected
  ed.focus();
}
function setView(patch) {
  const doc = app.doc;
  if (!doc) return;
  docs.closeSession();
  Object.assign(doc.view, patch);
  doc.applyView();
  doc.ed.layout.flush();
  emit('layout', { total: doc.ed.layout.total });
  refresh();
  if (!inField()) doc.ed.focus(); // carry on typing after a change of view
}
export function act(name, ...args) {
  const fn = ACTIONS[name];
  if (!fn) { console.warn('No such action:', name); return undefined; }
  try { return fn(...args); } catch (err) { console.error(err); toast(err && err.message ? err.message : 'That did not work.', { error: true }); return undefined; }
}
export { applyFont, setPaper, setColumns, LIST_PRESETS, pageNumber };
