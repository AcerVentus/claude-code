// Open documents: making, opening, saving, exporting and printing them, and the row of
// tabs that switches between them.
import { DOMParser as PMParser } from '../vendor/prosemirror.js';
import { app, saveSettings, emit, refresh, author, on } from './state.js';
import { Editor, tidyPastedHtml } from './editor/view.js';
import { editHeaderFooter, editNote } from './editor/mini.js';
import { printPageCss } from './editor/pages.js';
import { schema, clip } from './editor/schema.js';
import { importDocx } from './core/docx-import.js';
import { exportDocx } from './core/docx-export.js';
import { docToMarkdown, markdownToHtml } from './core/markdown.js';
import { buildStylesheet } from './core/css.js';
import { emptyDoc, defaultSection } from './core/model.js';
import { buildTemplate } from './templates.js';
import { ensureFonts, docFonts } from './fonts.js';
import { pickFiles, saveFile, native, decode } from './platform.js';
import { h, toast, busy, dialog, alertBox, formDialog } from './ui.js';
import { parseRanges, formatRanges } from '../vendor/suite/ranges.js';
import { icon } from './icons.js';

const stage = () => document.getElementById('docs');
let untitled = 0;
const baseName = (name) => String(name || 'Document').replace(/\.(docx|dotx|docm|md|markdown|txt|html?|pdf)$/i, '');
const extOf = (name) => (/\.([a-z0-9]+)$/i.exec(name || '') || [, ''])[1].toLowerCase();

// ---- one open document ----------------------------------------------------------------
export class Doc {
  constructor({ json, name, path = null, fresh = false }) {
    this.id = `doc${Date.now().toString(36)}${Math.floor(Math.random() * 1e5)}`;
    this.name = name;
    this.path = path;          // where it is saved as a Word file (desktop app), or null
    this.dirty = false;
    this.fresh = fresh;        // an untouched new document makes way for the first file opened
    this.view = { mode: 'markup', marks: false, paged: true, focus: false };
    this.el = h('div', { class: 'docscroll', hidden: true, dataset: { doc: this.id } });
    stage().append(this.el);
    const doc = this;
    this.ed = new Editor({
      mount: this.el, json, user: author, auto: app.settings.auto, zoom: app.settings.zoom || 1, fileName: name,
      hooks: {
        onChange: (ed, info) => doc.changed(info),
        onSelect: () => refresh(),
        onFocus: () => { if (app.session && !app.session.closed && app.session.host === doc.ed) app.session.close(); },
        onLayout: (info) => { if (app.doc === doc) { syncPrintCss(doc); emit('layout', info); } },
        editNote: (ed, pos) => openNote(doc, pos),
        editHF: (ed, sv, index, kind) => openHeaderFooter(doc, sv, index, kind),
        editImage: () => emit('action', 'picture'),
        editToc: () => emit('action', 'toc-options'),
        openLink: (href) => followLink(doc, href),
        onLocked: () => lockedNote(),
        onContextMenu: (ed, e) => emit('contextmenu', { ed, e }),
        onPainter: (fmt) => { app.painter = fmt; refresh(); },
        toast,
      },
    });
    this.ed.spell = app.settings.spell;
    this.el.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setZoom(doc.ed.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    }, { passive: false });
  }
  get base() { return baseName(this.name); }
  changed(info = {}) {
    if (!info.auto) { this.fresh = false; if (!this.dirty) { this.dirty = true; drawTabs(); syncWindow(); } }
    emit('change', { doc: this, auto: !!info.auto });
    refresh();
  }
  applyView() {
    const r = this.ed.root.classList;
    r.toggle('view-final', this.view.mode === 'final');
    r.toggle('view-original', this.view.mode === 'original');
    r.toggle('show-marks', !!this.view.marks);
    r.toggle('no-comments', this.view.comments === false);
    this.ed.setPaged(this.view.paged);
    document.body.classList.toggle('focus-mode', !!this.view.focus);
  }
}

function sessionApp(doc) {
  return {
    user: author, auto: app.settings.auto,
    hooks: {
      onSelect: () => refresh(),
      onChange: () => refresh(),
      openLink: (href) => followLink(doc, href),
      onPainter: (fmt) => { app.painter = fmt; refresh(); },
      toast,
    },
    onOpen: (s) => { app.session = s; emit('session'); refresh(); },
    onClose: (s) => {
      if (app.session === s) app.session = null;
      emit('session');
      refresh();
      if (document.activeElement === document.body || !document.activeElement) doc.ed.focus();
    },
  };
}
export function closeSession() { if (app.session && !app.session.closed) app.session.close(); }
let lockedAt = 0;
/** Say why nothing happened, but not on every key that is pressed. */
function lockedNote() {
  if (Date.now() - lockedAt < 4000) return;
  lockedAt = Date.now();
  toast('The document is locked. Unlock it under Review to change it.');
}
function openHeaderFooter(doc, sv, index, kind) {
  closeSession();
  if (doc.ed.readOnly) { lockedNote(); return null; }
  return editHeaderFooter(doc.ed, sv, index, kind, sessionApp(doc));
}
function openNote(doc, pos) {
  closeSession();
  if (doc.ed.readOnly) { lockedNote(); return null; }
  return editNote(doc.ed, pos, sessionApp(doc));
}
/** Open the header or footer of the page the cursor is on. */
export function editHF(kind) {
  const doc = app.doc;
  if (!doc) return;
  if (!doc.view.paged) { doc.view.paged = true; doc.applyView(); }
  doc.ed.layout.flush();
  const pg = doc.ed.layout.pageOfSelection();
  const sv = pg.sv || doc.ed.layout.sections()[0];
  if (sv) openHeaderFooter(doc, sv, pg.index || 0, kind);
}
/** Open the header or footer of a page again, after something about the headers changed. */
export function reopenHF(where) {
  const doc = app.doc;
  if (!doc || !where) return;
  doc.ed.layout.flush();
  const sv = doc.ed.layout.sections()[where.sec];
  if (sv) openHeaderFooter(doc, sv, Math.max(0, Math.min(where.page, (sv.pages || 1) - 1)), where.kind);
}
export function editNoteAt(pos) { if (app.doc) openNote(app.doc, pos); }

function followLink(doc, href) {
  if (!href) return;
  if (href.startsWith('#')) {
    // a link to a bookmark or a heading inside this document
    const name = decodeURIComponent(href.slice(1));
    let found = null;
    doc.ed.doc.descendants((node, pos) => {
      if (found !== null) return false;
      if (node.type.name === 'bookmark' && node.attrs.name === name) found = pos;
      else if (node.type.name === 'paragraph' && node.textContent.trim() === name) found = pos + 1;
      return true;
    });
    if (found !== null) doc.ed.goTo(found); else toast('That place in the document was not found.');
    return;
  }
  if (!/^(https?:|mailto:|tel:)/i.test(href)) return;
  if (native) native.openExternal(href); else window.open(href, '_blank', 'noopener,noreferrer');
}

// ---- the row of tabs ------------------------------------------------------------------
export function drawTabs() {
  const bar = document.getElementById('doctabs');
  const list = bar.querySelector('.list');
  bar.hidden = app.docs.length === 0;
  list.replaceChildren(...app.docs.map((d) => {
    const tab = h('div', { class: `ix-doctab${d === app.doc ? ' active' : ''}${d.dirty ? ' dirty' : ''}`, role: 'tab', tabindex: '0', 'aria-selected': String(d === app.doc), title: d.path || d.name, dataset: { doc: d.id },
      onclick: (e) => { if (!e.target.closest('.x')) switchTo(d); },
      onauxclick: (e) => { if (e.button === 1) closeDoc(d); },
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchTo(d); } } },
    h('span', { class: 'nm' }, d.base), h('span', { class: 'dot' }),
    h('button', { class: 'x', title: 'Close', 'aria-label': `Close ${d.base}`, onclick: () => closeDoc(d) }));
    tab.querySelector('.x').innerHTML = icon('close');
    return tab;
  }));
}
export function syncWindow() {
  const d = app.doc;
  document.title = d ? `${d.base}${d.dirty ? ' •' : ''} - InSys Writer` : 'InSys Writer';
  if (native) native.setState({ dirty: app.docs.some((x) => x.dirty), title: d ? d.base : '', path: d ? d.path : null, edited: !!(d && d.dirty) });
  document.getElementById('welcome').hidden = app.docs.length > 0;
  document.body.classList.toggle('no-doc', app.docs.length === 0);
}
export function switchTo(doc) {
  if (app.doc === doc) return;
  closeSession();
  app.doc = doc;
  for (const d of app.docs) d.el.hidden = d !== doc;
  if (doc) { doc.applyView(); doc.ed.layout.schedule(); syncPrintCss(doc); setTimeout(() => doc.ed.focus(), 0); } else document.body.classList.remove('focus-mode');
  drawTabs();
  syncWindow();
  emit('doc');
  refresh();
}
function addDoc(doc) {
  // a blank document nobody typed in gives its place to the first real one
  const spare = app.docs.length === 1 && app.docs[0].fresh && !app.docs[0].dirty ? app.docs[0] : null;
  app.docs.push(doc);
  switchTo(doc);
  if (spare && !doc.fresh) removeDoc(spare);
  return doc;
}
function removeDoc(doc) {
  const i = app.docs.indexOf(doc);
  if (i < 0) return;
  if (app.session && app.session.host === doc.ed) app.session.close(false);
  app.docs.splice(i, 1);
  if (native && native.clearRecovery) native.clearRecovery(doc.id);
  doc.ed.destroy();
  doc.el.remove();
  if (app.doc === doc) { app.doc = null; switchTo(app.docs[Math.min(i, app.docs.length - 1)] || null); } else drawTabs();
  syncWindow();
}
/** Ask what to do with a document's unsaved changes: 'save', 'discard' or 'cancel'. */
async function askSave(doc) {
  switchTo(doc);
  const answer = await dialog({
    title: 'Save your changes?',
    content: h('p', {}, `“${doc.base}” has changes that are not saved.`),
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: "Don't save", value: 'discard' }, { label: 'Save', value: 'save', primary: true }],
  });
  return answer === 'save' || answer === 'discard' ? answer : 'cancel';
}
/** Close a document, asking first when it has changes that are not saved. Returns false when the user backs out. */
export async function closeDoc(doc = app.doc) {
  if (!doc) return true;
  if (doc.dirty) {
    const answer = await askSave(doc);
    if (answer === 'cancel') return false;
    if (answer === 'save' && !(await saveDoc(doc))) return false;
  }
  removeDoc(doc);
  return true;
}
/**
 * Close every document (the window is closing). Returns false when the user backs out.
 * Nothing is closed until every question has its answer, so Cancel leaves the window as it was.
 */
export async function closeAll() {
  for (const doc of [...app.docs]) {
    if (!doc.dirty) continue;
    const answer = await askSave(doc);
    if (answer === 'cancel') return false;
    if (answer === 'save' && !(await saveDoc(doc))) return false;
  }
  for (const doc of [...app.docs]) removeDoc(doc);
  return true;
}

// ---- new and open -----------------------------------------------------------------------
async function show(json, opts) {
  await ensureFonts(docFonts(json));
  return addDoc(new Doc({ json, ...opts }));
}
export async function newDoc(template = 'blank') {
  const json = buildTemplate(template, { paper: app.settings.paper, author: app.settings.author, theme: app.settings.docTheme });
  untitled += 1;
  return show(json, { name: `Document ${untitled}`, fresh: template === 'blank' });
}
/** Turn HTML into a document: an empty one is made, and the HTML is put in it the way a paste is. */
async function fromHtml(html, name) {
  const json = emptyDoc({ paper: app.settings.paper, author: app.settings.author });
  const doc = await show(json, { name });
  const ed = doc.ed;
  clip.docUid = ed.uid;
  const dom = new window.DOMParser().parseFromString(tidyPastedHtml(html), 'text/html');
  const titleMatch = /<title[^>]*>([^<]*)<\/title>/i.exec(html);
  const title = titleMatch ? { textContent: new window.DOMParser().parseFromString(`<p>${titleMatch[1]}</p>`, 'text/html').body.textContent } : null;
  const parsed = PMParser.fromSchema(schema).parse(dom.body);
  const blocks = [];
  parsed.forEach((sec) => sec.forEach((b) => blocks.push(b)));
  if (blocks.length) {
    const tr = ed.state.tr.replaceWith(1, ed.doc.content.size - 1, blocks);
    if (title && title.textContent.trim()) tr.setDocAttribute('meta', { ...ed.doc.attrs.meta, title: title.textContent.trim().slice(0, 200) });
    ed.apply(tr.setMeta('skipTrack', true));
  }
  // start with a clean slate: nothing to undo, nothing to save yet
  ed.setJSON(ed.getJSON());
  doc.dirty = false;
  drawTabs(); syncWindow();
  return doc;
}
function fromText(text, name) {
  const json = emptyDoc({ paper: app.settings.paper, author: app.settings.author });
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  json.content[0].content = lines.map((line) => {
    const parts = [];
    line.split('\t').forEach((piece, i) => { if (i) parts.push({ type: 'tab' }); if (piece) parts.push({ type: 'text', text: piece }); });
    return { type: 'paragraph', attrs: { style: 'Normal', pPr: {}, track: null }, ...(parts.length ? { content: parts } : {}) };
  });
  return show(json, { name });
}
/** Open a file that was read into memory: { name, path, data }. */
export async function openFile(file) {
  const ext = extOf(file.name);
  const already = file.path && app.docs.find((d) => d.path === file.path);
  if (already) { switchTo(already); return already; }
  try {
    if (['docx', 'dotx', 'docm'].includes(ext) || (file.data[0] === 0x50 && file.data[1] === 0x4b)) {
      const { doc: json, warnings } = await busy(`Opening ${file.name}…`, async () => importDocx(file.data));
      // a template opens as a new document, so the template itself is not written over
      const isTemplate = ext === 'dotx';
      const doc = await show(json, { name: isTemplate ? `${baseName(file.name)} copy` : file.name, path: isTemplate || ext === 'docm' ? null : file.path });
      if (warnings && warnings.length) toast(warnings.length === 1 ? warnings[0] : `${warnings[0]} (and ${warnings.length - 1} more: see File, Document details)`, { ms: 9000 });
      doc.warnings = warnings || [];
      return doc;
    }
    if (ext === 'md' || ext === 'markdown') return await fromHtml(markdownToHtml(decode(file.data)), file.name);
    if (ext === 'html' || ext === 'htm') return await fromHtml(decode(file.data), file.name);
    if (ext === 'txt' || ext === '') return await fromText(decode(file.data), file.name);
    await alertBox('This kind of file cannot be opened', `InSys Writer opens Word documents (.docx), Markdown, web pages (.html) and plain text. “${file.name}” is none of these.`);
  } catch (err) {
    console.error(err);
    await alertBox('The file could not be opened', `${file.name}: ${err && err.message ? err.message : 'it does not look like a file this app can read.'}`);
  }
  return null;
}
export async function openDialog() {
  const files = await pickFiles({ kind: 'document', title: 'Open', multiple: true });
  for (const f of files) await openFile(f);
}

// ---- save -------------------------------------------------------------------------------
function stamp(doc) {
  const ed = doc.ed;
  ed.refreshToc();
  const meta = ed.doc.attrs.meta;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const next = { ...meta, modified: now, created: meta.created || now, author: meta.author || app.settings.author || '', revision: (Number(meta.revision) || 0) + 1 };
  ed.apply(ed.state.tr.setDocAttribute('meta', next).setMeta('addToHistory', false).setMeta('auto', true).setMeta('skipTrack', true));
}
export function docxBytes(doc, opts = {}) {
  const ed = doc.ed;
  return exportDocx(ed.getJSON(), { user: app.settings.author || '', stats: ed.stats(), template: !!opts.template });
}
export async function saveDoc(doc = app.doc, { as = false, template = false } = {}) {
  if (!doc) return false;
  closeSession();
  try {
    stamp(doc);
    const data = docxBytes(doc, { template });
    const path = !as && !template && doc.path ? doc.path : null;
    const res = await saveFile({ data, path, defaultName: `${doc.base}.${template ? 'dotx' : 'docx'}`, kind: template ? 'dotx' : 'docx', title: template ? 'Save as a template' : 'Save', recent: !template });
    if (!res) return false;
    if (!template) {
      if (res.path) doc.path = res.path;
      doc.name = res.name || doc.name;
      doc.ed.fileName = doc.name;
      doc.dirty = false;
      doc.fresh = false;
      if (native && native.clearRecovery) native.clearRecovery(doc.id);
      doc.ed.layout.schedule();
    }
    drawTabs(); syncWindow();
    toast(native ? `Saved ${res.name}` : `Saved as ${res.name} (in your downloads)`);
    return true;
  } catch (err) {
    console.error(err);
    await alertBox('The document could not be saved', err && err.message ? err.message : 'Something went wrong while writing the file.');
    return false;
  }
}

// ---- other formats ------------------------------------------------------------------------
const EXPORT_CSS = `
body { margin: 0; background: #fff; }
.doc p { margin: 0; white-space: pre-wrap; overflow-wrap: break-word; }
.doc table { border-collapse: collapse; }
.doc td { vertical-align: top; }
.doc img { max-width: 100%; height: auto; }
.doc .wrap-left { float: left; margin: 2pt 10pt 4pt 0; } .doc .wrap-right { float: right; margin: 2pt 0 4pt 10pt; }
.doc .toc-line { display: flex; align-items: baseline; } .doc .toc-dots { flex: 1; margin: 0 4px; border-bottom: 1.3px dotted currentColor; }
.doc .pb { break-after: page; } .doc .pb span { display: none; }
.doc .sec + .sec { break-before: page; margin-top: 2em; }
.doc ins { color: #18794e; } .doc del { color: #c22f2f; }
.doc sup.note { font-size: .7em; }
.doc .notes { margin-top: 2em; border-top: 1px solid #999; padding-top: .5em; font-size: .9em; }
.doc .notes p { display: inline; }
`;
export function docHtml(doc) {
  const ed = doc.ed;
  const state = ed.state;
  const box = document.createElement('div');
  box.append(ed.view.someProp('clipboardSerializer').serializeFragment(state.doc.content));
  // what the live page shows for fields and note numbers
  const liveFields = [...ed.view.dom.querySelectorAll('.flow span.field')];
  [...box.querySelectorAll('span.field')].forEach((f, i) => { if (liveFields[i]) f.textContent = liveFields[i].textContent; });
  const notes = [];
  for (const ref of box.querySelectorAll('sup.note')) {
    let content = [];
    try { content = JSON.parse(ref.dataset.content || '[]'); } catch { content = []; }
    notes.push(content);
    ref.textContent = String(notes.length);
    ref.id = `ref${notes.length}`;
  }
  if (notes.length) {
    const list = h('div', { class: 'notes' });
    notes.forEach((content, i) => {
      const item = h('div', {}, h('sup', {}, String(i + 1)), ' ');
      const holder = document.createElement('span');
      try { holder.append(ed.view.someProp('clipboardSerializer').serializeFragment(schema.nodeFromJSON({ type: 'section', content: content.length ? content : [{ type: 'paragraph' }] }).content)); } catch { /* a note that cannot be drawn is left empty */ }
      item.append(holder);
      list.append(item);
    });
    box.append(list);
  }
  for (const el of box.querySelectorAll('*')) for (const a of ['data-ppr', 'data-doc', 'data-tbl', 'data-sec', 'data-list-kind', 'data-style', 'data-content', 'data-colwidth', 'data-borders', 'data-toc', 'data-marker', 'contenteditable', 'draggable', 'data-w', 'data-h', 'data-wrap', 'data-rot', 'data-border', 'data-instr', 'data-fmt', 'data-name', 'data-author', 'data-date', 'data-u', 'data-uc']) el.removeAttribute(a);
  const attrs = state.doc.attrs;
  const sec = state.doc.firstChild.attrs;
  const width = Math.round((sec.page.w - sec.margins.left - sec.margins.right) * 96 / 72);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const title = attrs.meta.title || doc.base;
  return `<!DOCTYPE html>\n<html lang="${esc(attrs.settings.lang || 'en')}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="generator" content="InSys Writer">\n${attrs.meta.author ? `<meta name="author" content="${esc(attrs.meta.author).replace(/"/g, '&quot;')}">\n` : ''}<title>${esc(title)}</title>\n<style>\n${buildStylesheet(attrs, '.doc')}\n${EXPORT_CSS}</style>\n</head>\n<body>\n<div class="doc" style="max-width: ${width}px; margin: 0 auto; padding: 48px 24px;">\n${box.innerHTML}\n</div>\n</body>\n</html>\n`;
}
export function docText(doc) {
  const ed = doc.ed;
  return `${ed.view.someProp('clipboardTextSerializer')(ed.state.doc.slice(0))}\n`;
}
export async function exportAs(kind) {
  const doc = app.doc;
  if (!doc) return;
  closeSession();
  doc.ed.refreshToc();
  try {
    let data, label;
    if (kind === 'html') { data = docHtml(doc); label = 'web page'; } else if (kind === 'md') { data = docToMarkdown(doc.ed.getJSON()); label = 'Markdown file'; } else { data = docText(doc); label = 'text file'; kind = 'txt'; }
    const res = await saveFile({ data, defaultName: `${doc.base}.${kind}`, kind, title: `Export as a ${label}` });
    if (res) toast(`Exported ${res.name}`);
  } catch (err) {
    console.error(err);
    await alertBox('The export did not work', err && err.message ? err.message : 'Something went wrong while writing the file.');
  }
}

// ---- paper and PDF --------------------------------------------------------------------------
/** The page sizes for printing are kept in step with the document on screen. */
function syncPrintCss(doc) {
  const el = document.getElementById('printcss');
  if (!el || !doc) return;
  const css = doc.view.paged ? printPageCss(doc.ed) : '@page { margin: 18mm; }';
  if (el.textContent !== css) el.textContent = css;
}
/** Print, or export a PDF. `pages` is a list of pages such as "2-5, 8" for a PDF of those pages only. */
export async function printDoc({ pdf = false, pages = '' } = {}) {
  const doc = app.doc;
  if (!doc) return;
  closeSession();
  doc.ed.layout.flush();
  if (doc.ed.refreshToc()) doc.ed.layout.flush();
  syncPrintCss(doc);
  try {
    if (pdf && native) {
      const name = pages ? `${doc.base}-pages-${pages.replace(/[^\d-]+/g, '_')}.pdf` : `${doc.base}.pdf`;
      const res = await busy('Making the PDF…', () => native.savePdf({ defaultPath: name, pageRanges: pages }));
      if (res) toast(`Saved ${res.name}`);
    } else if (native) await native.print();
    else window.print();
  } catch (err) {
    console.error(err);
    await alertBox(pdf ? 'The PDF could not be made' : 'Printing did not work', err && err.message ? err.message : 'Something went wrong.');
  }
}

/** A PDF of some pages only, typed as a range such as 2-5, 8. */
export async function exportPdfPages() {
  const doc = app.doc;
  if (!doc) return;
  closeSession();
  if (!doc.view.paged) { toast('Page ranges go by the pages of the Pages view. Choose View, Pages first.'); return; }
  doc.ed.layout.flush();
  if (doc.ed.refreshToc()) doc.ed.layout.flush();
  const n = doc.ed.layout.total;
  const at = doc.ed.layout.pageOfSelection();
  const example = n >= 8 ? '2-5, 8' : n >= 3 ? `1-2, ${n}` : n === 2 ? '1-2' : '1';
  const v = await formDialog({
    title: 'Export a range of pages as a PDF',
    fields: [
      { name: 'pages', label: n === 1 ? 'Pages to export (this document has 1 page)' : `Pages to export (1 to ${n}), for example ${example}`, value: String(at && at.physical ? at.physical : 1) },
      { type: 'info', text: 'Pages are counted from the first page of the document, whatever number is printed on them. The document is not changed.' },
    ],
    okLabel: 'Export…',
    validate: (x) => (parseRanges(x.pages, n) ? null : n === 1 ? 'This document has one page: type 1.' : `Type page numbers between 1 and ${n}, such as ${example}.`),
  });
  if (!v) return;
  const pages = formatRanges(parseRanges(v.pages, n));
  if (!native) { toast(`In the browser, choose pages ${pages} in the print window that opens.`); }
  await printDoc({ pdf: true, pages });
}

// ---- zoom -------------------------------------------------------------------------------------
export function setZoom(z, remember = true) {
  const doc = app.doc;
  if (!doc) return;
  closeSession();
  const scroller = doc.el;
  const before = scroller.scrollHeight > 0 ? scroller.scrollTop / scroller.scrollHeight : 0;
  doc.ed.setZoom(Math.round(Math.max(0.25, Math.min(4, z)) * 100) / 100);
  if (remember) saveSettings({ zoom: doc.ed.zoom });
  doc.ed.layout.flush();
  scroller.scrollTop = before * scroller.scrollHeight;
  emit('zoom');
}
export function zoomToWidth() {
  const doc = app.doc;
  if (!doc) return;
  const sv = doc.ed.layout.sections()[0];
  if (!sv) return;
  setZoom((doc.el.clientWidth - 60) / sv.geo.pw);
}

// ---- recovery copies (desktop app) --------------------------------------------------------------
let recoveryTimer = 0;
on('change', ({ doc, auto }) => {
  if (!native || !native.saveRecovery || auto) return;
  clearTimeout(recoveryTimer);
  recoveryTimer = setTimeout(() => {
    for (const d of app.docs) {
      if (!d.dirty || d.recoveredAt === d.ed.state) continue;
      d.recoveredAt = d.ed.state;
      try { native.saveRecovery(d.id, d.name, docxBytes(d)); } catch (err) { console.error(err); }
    }
  }, 8000);
  void doc;
});
export async function openRecovered(list) {
  for (const item of list || []) {
    try {
      const { doc: json } = importDocx(new Uint8Array(item.data));
      const doc = await show(json, { name: baseName(item.name) });
      doc.dirty = true;
      doc.id = item.id || doc.id;
    } catch (err) { console.error(err); }
  }
  if (list && list.length) { drawTabs(); syncWindow(); toast(list.length === 1 ? 'A document that was not saved last time has been brought back.' : `${list.length} documents that were not saved last time have been brought back.`, { ms: 8000 }); }
}
export { defaultSection, baseName };
