// The editor: one document on screen. It ties the schema, the page layout, the plugins
// and the keyboard together, and is what the rest of the app talks to.
import {
  EditorState, EditorView, TextSelection, NodeSelection, DOMSerializer, Fragment, Slice,
  keymap, history, undo, redo, undoDepth, redoDepth, closeHistory, dropCursor, gapCursor,
  inputRules, InputRule, smartQuotes, emDash, ellipsis, undoInputRule, pmTables, pmCommands,
} from '../../vendor/prosemirror.js';
import { schema, clip, tableDomAttrs, imageDomAttrs } from './schema.js';
import { SectionView, Layout, PAGE_GAP } from './pages.js';
import { markersPlugin, markersKey, fixupsPlugin, searchPlugin, listKind } from './plugins.js';
import { trackPlugin } from './track.js';
import * as C from './commands.js';
import { buildStylesheet, plainDecls, css } from '../core/css.js';
import { effectivePara, headingLevel, countWords, ptToPx } from '../core/model.js';
import { paraNumbering } from '../core/numbering.js';

const N = schema.nodes, M = schema.marks;
let serial = 0;

// ---- tables and pictures on screen ------------------------------------------------------
class TableView {
  constructor(node, cellMinWidth) {
    this.node = node;
    this.cellMinWidth = cellMinWidth;
    this.dom = document.createElement('table');
    this.colgroup = this.dom.appendChild(document.createElement('colgroup'));
    this.contentDOM = this.dom.appendChild(document.createElement('tbody'));
    this.sync();
  }
  sync() {
    const a = tableDomAttrs(this.node);
    this.dom.className = a.class;
    this.dom.dataset.tbl = a['data-tbl'];
    this.dom.style.cssText = a.style || '';
    pmTables.updateColumnsOnResize(this.node, this.colgroup, this.dom, this.cellMinWidth);
    const w = this.node.attrs.width;
    if (w && w.type === 'pct') { this.dom.style.width = `${Math.max(5, Math.min(100, w.value))}%`; this.dom.style.minWidth = ''; }
  }
  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }
  ignoreMutation(m) { return m.type === 'attributes' && (m.target === this.dom || this.colgroup.contains(m.target)); }
}

class ImageView {
  constructor(node, view, getPos, ed) {
    this.node = node; this.view = view; this.getPos = getPos; this.ed = ed;
    this.dom = document.createElement('span');
    this.dom.contentEditable = 'false';
    this.img = document.createElement('img');
    this.dom.append(this.img);
    this.render();
  }
  render() {
    const a = imageDomAttrs(this.node.attrs);
    this.dom.className = `imgbox wrap-${this.node.attrs.wrap || 'inline'}${this.selected ? ' sel' : ''}`;
    this.img.src = a.src;
    this.img.alt = a.alt;
    if (a.title) this.img.title = a.title; else this.img.removeAttribute('title');
    this.img.className = 'img';
    this.img.style.cssText = a.style;
    this.img.draggable = false;
  }
  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }
  selectNode() {
    this.selected = true;
    this.dom.classList.add('sel');
    for (const corner of ['nw', 'ne', 'sw', 'se']) {
      const hd = document.createElement('span');
      hd.className = `imgh imgh-${corner}`;
      hd.addEventListener('pointerdown', (e) => this.startResize(e, corner));
      this.dom.append(hd);
    }
  }
  deselectNode() {
    this.selected = false;
    this.dom.classList.remove('sel');
    for (const hd of [...this.dom.querySelectorAll('.imgh')]) hd.remove();
  }
  startResize(e, corner) {
    e.preventDefault(); e.stopPropagation();
    const hd = e.currentTarget;
    hd.setPointerCapture(e.pointerId);
    const { w, h } = this.node.attrs;
    const zoom = this.ed.zoom || 1;
    const x0 = e.clientX, y0 = e.clientY;
    const sx = corner.includes('e') ? 1 : -1, sy = corner.includes('s') ? 1 : -1;
    const maxW = C.contentWidthPx(this.view.state) * 0.75;
    let nw = w, nh = h;
    const move = (ev) => {
      const dx = (ev.clientX - x0) * sx / zoom * 0.75, dy = (ev.clientY - y0) * sy / zoom * 0.75;
      // the corner follows the pointer along the picture's diagonal, so the shape is kept
      const scale = Math.max(8 / w, 8 / h, Math.max((w + dx) / w, (h + dy) / h));
      nw = Math.min(maxW, Math.round(w * scale * 100) / 100);
      nh = Math.round(nw * h / w * 100) / 100;
      this.img.style.width = `${nw}pt`; this.img.style.height = `${nh}pt`;
    };
    const up = () => {
      hd.removeEventListener('pointermove', move); hd.removeEventListener('pointerup', up); hd.removeEventListener('pointercancel', up);
      if (nw !== w || nh !== h) {
        const pos = this.getPos();
        const tr = this.view.state.tr.setNodeMarkup(pos, null, { ...this.node.attrs, w: nw, h: nh });
        this.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
      }
    };
    hd.addEventListener('pointermove', move); hd.addEventListener('pointerup', up); hd.addEventListener('pointercancel', up);
  }
  stopEvent(e) { return !!(e.target && e.target.classList && e.target.classList.contains('imgh')); }
  ignoreMutation() { return true; }
}

// ---- typing helpers ---------------------------------------------------------------------
function buildInputRules(ed) {
  const on = (key) => ed.auto[key] !== false;
  const gate = (key, rule) => new InputRule(rule.match, (state, match, start, end) => (on(key) && !inCode(state) ? rule.handler(state, match, start, end) : null));
  const inCode = (state) => { const p = state.selection.$from.parent; return p.type === N.paragraph && p.attrs.style === 'Code'; };
  const list = (kind) => (state, match, start, end) => {
    if (!on('lists')) return null;
    const $s = state.doc.resolve(start);
    const para = $s.parent;
    if (para.type !== N.paragraph || $s.parentOffset !== 0 || paraNumbering(state.doc, para.attrs) || headingLevel(state.doc.attrs.styles, para.attrs.style) || inCode(state)) return null;
    const pPr = { ...para.attrs.pPr, listHint: { kind, level: 0, start: false } };
    return state.tr.delete(start, end).setNodeMarkup($s.before(), null, { ...para.attrs, pPr });
  };
  const swap = (re, out) => new InputRule(re, (state, match, start, end) => {
    if (!on('symbols') || inCode(state)) return null;
    const lead = match[1] !== undefined && match[0].startsWith(match[1]) && out.length < match[0].length ? match[1] : '';
    return state.tr.insertText(lead + out, start, end);
  });
  return inputRules({
    rules: [
      ...smartQuotes.map((r) => gate('quotes', r)), gate('symbols', emDash), gate('symbols', ellipsis),
      new InputRule(/^([-*•])\s$/, list('bullet')),
      new InputRule(/^(1|a|A|i|I)[.)]\s$/, list('number')),
      new InputRule(/^\[( |x|X)?\]\s$/, list('check')),
      swap(/\(c\)$/i, '©'), swap(/\(r\)$/i, '®'), swap(/\(tm\)$/i, '™'), swap(/->$/, '→'), swap(/<-$/, '←'),
      swap(/(^|\s)1\/2\s$/, '½ '), swap(/(^|\s)1\/4\s$/, '¼ '), swap(/(^|\s)3\/4\s$/, '¾ '),
      // a web address followed by a space becomes a link
      new InputRule(/(?:^|\s)((?:https?:\/\/|www\.)[^\s]+[^\s.,;:!?)])\s$/, (state, match, start, end) => {
        if (!on('links')) return null;
        const from = start + match[0].indexOf(match[1]);
        const to = from + match[1].length;
        if (state.doc.rangeHasMark(from, to, M.link)) return null;
        const href = /^www\./i.test(match[1]) ? `https://${match[1]}` : match[1];
        return state.tr.addMark(from, to, M.link.create({ href })).insertText(' ', end);
      }),
    ],
  });
}

function buildKeymap(ed) {
  const style = (id) => (s, d) => C.applyStyle(id)(s, d);
  const chain = pmCommands.chainCommands;
  const cases = ['lower', 'upper', 'title'];
  const keys = {
    'Mod-z': undo, 'Mod-y': redo, 'Mod-Shift-z': redo,
    'Mod-b': C.toggleBool('bold'), 'Mod-i': C.toggleBool('italic'), 'Mod-u': C.toggleMark('underline'),
    'Mod-Shift-x': C.toggleMark('strike'), 'Mod-Shift-d': C.toggleMark('underline', { style: 'double' }),
    'Mod-=': C.toggleVert('sub'), 'Mod-Shift-=': C.toggleVert('sup'), 'Mod-Shift-+': C.toggleVert('sup'),
    'Mod-]': C.stepSize(1), 'Mod-[': C.stepSize(-1), 'Mod-Shift-.': C.stepSize(1), 'Mod-Shift-,': C.stepSize(-1),
    'Mod-Shift-a': C.toggleMark('caps', { small: false }), 'Mod-Shift-k': C.toggleMark('caps', { small: true }),
    'Mod-Shift-h': C.toggleMark('highlight', { c: '#FFFF00' }),
    'Mod-\\': C.clearFormatting, 'Mod-Space': C.clearFormatting,
    'Mod-l': C.setAlign('left'), 'Mod-e': C.setAlign('center'), 'Mod-r': C.setAlign('right'), 'Mod-j': C.setAlign('justify'),
    'Mod-1': C.setPara({ line: 1, lineRule: 'auto' }), 'Mod-2': C.setPara({ line: 2, lineRule: 'auto' }), 'Mod-5': C.setPara({ line: 1.5, lineRule: 'auto' }),
    'Mod-m': C.indent(1), 'Mod-Shift-m': C.indent(-1),
    'Mod-Alt-1': style('Heading1'), 'Mod-Alt-2': style('Heading2'), 'Mod-Alt-3': style('Heading3'), 'Mod-Alt-4': style('Heading4'),
    'Mod-Shift-n': style('Normal'), 'Mod-Alt-0': style('Normal'),
    'Mod-Shift-l': C.toggleList('bullet'), 'Mod-Shift-7': C.toggleList('number'), 'Mod-Shift-8': C.toggleList('bullet'), 'Mod-Shift-9': C.toggleList('check'),
    Enter: chain(C.enter),
    'Shift-Enter': C.lineBreak,
    'Mod-Enter': (s, d) => (ed.mini ? false : C.insertBreak('page')(s, d)),
    'Mod-Shift-Enter': (s, d) => (ed.mini ? false : C.insertBreak('column')(s, d)),
    Backspace: chain(undoInputRule, C.backspace),
    Tab: C.insertTabOrIndent(1), 'Shift-Tab': C.insertTabOrIndent(-1),
    'Mod-a': C.selectAll,
    'Shift-F3': (s, d) => { ed.caseTurn = ((ed.caseTurn ?? -1) + 1) % cases.length; return C.changeCase(cases[ed.caseTurn])(s, d); },
    'Mod-Shift-c': (s) => { ed.painter = C.copyFormat(s); if (ed.hooks.onPainter) ed.hooks.onPainter(ed.painter); return true; },
    'Mod-Shift-v': (s, d) => (ed.painter ? C.pasteFormat(ed.painter)(s, d) : false),
    // Escape never selects the whole paragraph, which is what the editor library would do with it
    Escape: () => { if (ed.hooks.onEscape) ed.hooks.onEscape(ed); return true; },
  };
  for (const [key, fn] of Object.entries(ed.opts.keys || {})) keys[key] = () => { fn(ed); return true; };
  return keymap(keys);
}

// ---- the clipboard ----------------------------------------------------------------------
function clipboardSerializer(ed) {
  const base = DOMSerializer.fromSchema(schema);
  const nodes = { ...base.nodes };
  nodes.paragraph = (node) => {
    const state = ed.view.state;
    const doc = state.doc;
    const eff = effectivePara(doc, node.attrs.style, node.attrs.pPr);
    const lvl = headingLevel(doc.attrs.styles, node.attrs.style);
    const a = { 'data-style': node.attrs.style, 'data-doc': ed.uid, style: css(plainDecls(eff)) };
    if (node.attrs.pPr && Object.keys(node.attrs.pPr).length) a['data-ppr'] = JSON.stringify(node.attrs.pPr);
    const kind = listKind(doc, node);
    if (kind) a['data-list-kind'] = kind;
    const marker = markersKey.getState(state).byNode.get(node);
    const tag = lvl >= 1 && lvl <= 6 ? `h${lvl}` : 'p';
    return marker ? [tag, a, ['span', { 'data-marker': '1' }, `${marker} `], ['span', 0]] : [tag, a, 0];
  };
  nodes.table = (node) => ['table', { ...tableDomAttrs(node), border: node.attrs.style === 'TableNormal' ? null : '1', cellspacing: '0', cellpadding: '4', style: 'border-collapse: collapse' }, ['tbody', 0]];
  nodes.table_cell = (node) => {
    const spec = base.nodes.table_cell(node);
    const w = node.attrs.colwidth ? node.attrs.colwidth.reduce((x, y) => x + y, 0) : 0;
    if (w) spec[1].style = `${spec[1].style ? `${spec[1].style}; ` : ''}width: ${w}px`;
    return spec;
  };
  const marks = { ...base.marks };
  marks.comment = (m) => ['span', { 'data-comment': m.attrs.id, 'data-doc': ed.uid }, 0];
  return new DOMSerializer(nodes, marks);
}

/** Lists from web pages and from Word arrive as nested lists; here each item becomes a paragraph that says which list it is in. */
export function tidyPastedHtml(html, ownUid = null) {
  let doc;
  // nothing in pasted text may run: the page's own rules already stop it, and it is taken out here as well
  const quiet = String(html).replace(/<[^>]+>/g, (tag) => tag.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ''));
  try { doc = new window.DOMParser().parseFromString(quiet, 'text/html'); } catch { return ''; }
  const body = doc.body;
  if (!body) return '';
  for (const el of [...body.querySelectorAll('script, style, meta, link, title, xml, o\\:p, iframe, object, embed, form, base')]) el.remove();
  for (const el of [...body.querySelectorAll('*')]) for (const a of [...el.attributes]) if (/^on/i.test(a.name) || (/^(href|src)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
  // text copied in this same document: the paragraph's style says how it looks, so the look that was
  // written out for other programs must not come back as formatting of its own
  if (ownUid) for (const el of [...body.querySelectorAll('[data-style][data-doc]')]) if (el.dataset.doc === String(ownUid)) el.removeAttribute('style');
  // Word: list items are paragraphs with "mso-list" in their style, the bullet typed out in a span
  for (const p of [...body.querySelectorAll('p[style*="mso-list"], p[class^="MsoList"]')]) {
    const st = p.getAttribute('style') || '';
    if (!/mso-list:/i.test(st) || /mso-list:\s*none/i.test(st)) continue;
    const level = Number((/level(\d+)/i.exec(st) || [])[1] || 1) - 1;
    let label = '';
    for (const span of [...p.querySelectorAll('span[style*="mso-list"]')]) { if (/mso-list:\s*ignore/i.test(span.getAttribute('style') || '')) { label += span.textContent; span.remove(); } }
    // the "if !supportLists" comments around the bullet
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_COMMENT);
    const gone = [];
    while (walker.nextNode()) gone.push(walker.currentNode);
    for (const c of gone) c.remove();
    label = label.trim();
    p.dataset.list = /^(\d+|[a-z]{1,3}|[ivxlc]+)[.)]$/i.test(label) || /^\(?\d+\)$/.test(label) ? 'number' : 'bullet';
    p.dataset.level = String(Math.max(0, level));
    p.style.marginLeft = ''; p.style.textIndent = '';
  }
  // HTML lists, innermost first, so each item only has to look at its own text
  const depthOf = (el) => { let d = 0; for (let x = el.parentElement; x; x = x.parentElement) if (x.tagName === 'UL' || x.tagName === 'OL') d++; return d; };
  const lists = [...body.querySelectorAll('ul, ol')].sort((a, b) => depthOf(b) - depthOf(a));
  for (const listEl of lists) {
    const depth = depthOf(listEl);
    const out = doc.createDocumentFragment();
    let first = true;
    for (const li of [...listEl.children]) {
      if (li.tagName !== 'LI') { out.append(li); continue; }
      const box = li.querySelector(':scope > input[type=checkbox], :scope > label > input[type=checkbox], :scope > p > input[type=checkbox]');
      const kind = box || listEl.dataset.type === 'taskList' || li.dataset.type === 'taskItem' ? 'check' : listEl.tagName === 'OL' ? 'number' : 'bullet';
      const ticked = !!(box && (box.checked || box.hasAttribute('checked'))) || li.dataset.checked === 'true';
      if (box) box.remove();
      const p = doc.createElement('p');
      p.dataset.list = kind;
      if (kind === 'check' && ticked) p.dataset.checked = '1';
      p.dataset.level = String(depth);
      if (first && depth === 0) p.dataset.start = '1';
      first = false;
      const after = [];
      for (const child of [...li.childNodes]) {
        // paragraphs that were already made from a nested list, and other blocks, follow the item
        if (child.nodeType === 1 && (/^(P|DIV|TABLE|PRE|BLOCKQUOTE|H[1-6])$/.test(child.tagName))) {
          if (child.tagName === 'P' && !child.dataset.list && !p.childNodes.length) { while (child.firstChild) p.append(child.firstChild); } else after.push(child);
        } else if (after.length && child.nodeType === 3 && !child.textContent.trim()) { /* white space between blocks */ } else if (after.length) after.push(child); else p.append(child);
      }
      if (li.style.textAlign) p.style.textAlign = li.style.textAlign;
      out.append(p, ...after);
    }
    listEl.replaceWith(out);
  }
  return body.innerHTML;
}

function clipboardText(ed, slice) {
  const state = ed.view.state;
  const byNode = markersKey.getState(state).byNode;
  const lines = [];
  const inline = (node) => {
    let s = '';
    node.forEach((c) => {
      if (c.isText) s += c.text;
      else if (c.type === N.tab) s += '\t';
      else if (c.type === N.hard_break) s += '\n';
      else if (c.type === N.field) s += c.attrs.text || '';
    });
    return s;
  };
  const block = (node) => {
    if (node.isTextblock) { const m = byNode.get(node); lines.push((m ? `${m}\t` : '') + inline(node)); return; }
    if (node.type === N.table) {
      node.forEach((row) => { const cells = []; row.forEach((cell) => { const parts = []; cell.forEach((b) => parts.push(b.isTextblock ? inline(b) : b.textContent)); cells.push(parts.join(' ')); }); lines.push(cells.join('\t')); });
      return;
    }
    if (node.type === N.toc) { for (const e of node.attrs.entries) lines.push(`${e.text}\t${e.page ?? ''}`); return; }
    if (node.isInline) { lines.push(node.isText ? node.text : ''); return; }
    node.forEach(block);
  };
  // a selection inside one paragraph is a run of inline nodes
  let run = '';
  slice.content.forEach((n) => {
    if (n.isInline) run += n.isText ? n.text : n.type === N.tab ? '\t' : n.type === N.hard_break ? '\n' : '';
    else { if (run) { lines.push(run); run = ''; } block(n); }
  });
  if (run) lines.push(run);
  return lines.join('\n');
}

function textToSlice(text, $context) {
  const parent = $context.parent;
  const marks = $context.marks().filter((m) => m.type !== M.ins && m.type !== M.del && m.type !== M.comment);
  const attrs = parent.type === N.paragraph ? { style: parent.attrs.style, pPr: { ...parent.attrs.pPr }, track: null } : { style: 'Normal', pPr: {}, track: null };
  delete attrs.pPr.checked;
  const paras = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map((line) => {
    const parts = [];
    line.split('\t').forEach((piece, i) => { if (i) parts.push(N.tab.create(null, null, marks)); if (piece) parts.push(schema.text(piece, marks)); });
    return N.paragraph.create(attrs, parts);
  });
  return new Slice(Fragment.from(paras), 1, 1);
}

/** Read picture files into what the document stores: a data address and a size in points. */
export async function readImageFile(file, maxW, maxH) {
  const url = await new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = () => reject(fr.error); fr.readAsDataURL(file); });
  return fitImage(String(url), maxW, maxH, file.name || '');
}
export async function fitImage(src, maxW, maxH, name = '') {
  const img = new Image();
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('That file could not be read as a picture.')); img.src = src; });
  let nw = img.naturalWidth || 300, nh = img.naturalHeight || 150;
  // Word files hold PNG, JPEG and GIF pictures; anything else is redrawn as PNG
  if (!/^data:image\/(png|jpeg|gif);/i.test(src)) {
    const canvas = document.createElement('canvas');
    const k = Math.min(1, 4000 / Math.max(nw, nh));
    canvas.width = Math.max(1, Math.round(nw * k)); canvas.height = Math.max(1, Math.round(nh * k));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    src = canvas.toDataURL('image/png');
  }
  let w = nw * 0.75, h = nh * 0.75; // 96 dots to the inch
  const k = Math.min(1, maxW / w, maxH / h);
  w = Math.round(w * k * 100) / 100; h = Math.round(h * k * 100) / 100;
  return { src, w, h, alt: '', title: '', name: name.replace(/\.[^.]+$/, ''), wrap: 'inline', rot: 0, border: null };
}

// ---- the editor -------------------------------------------------------------------------
export class Editor {
  /**
   * opts: mount (element), json (document), user (function giving the author's name),
   * hooks { onChange, onSelect, onFocus, onBlur, onEscape, onLayout, editNote, editHF, openLink, onPainter, toast },
   * keys { 'Mod-s': fn(ed) ... }, mini (a small editor for a header, footer or note),
   * scope + uid (a mini editor uses its document's), fieldCtx, auto (auto-format switches), zoom, fileName.
   */
  constructor(opts) {
    this.opts = opts;
    this.hooks = opts.hooks || {};
    this.mini = !!opts.mini;
    this.user = opts.user || (() => '');
    this.auto = opts.auto || {};
    this.uid = opts.uid || `d${Date.now().toString(36)}${(serial++).toString(36)}`;
    this.scope = opts.scope || `.d-${this.uid}`;
    this.zoom = opts.zoom || 1;
    this.paged = !this.mini;
    this.fileName = opts.fileName || '';
    this.fieldCtx = opts.fieldCtx || null;
    this.hfLive = null;
    this.sigs = new WeakMap();
    this.sigN = 0;
    this.painter = null;
    this.root = document.createElement('div');
    this.root.className = `pmdoc ${this.mini ? 'mini' : 'pages'} ${this.scope.slice(1)}`;
    this.root.style.setProperty('--zoom', opts.nested ? '1' : String(this.zoom));
    opts.mount.append(this.root);
    if (!opts.scope) { this.styleEl = document.createElement('style'); this.root.append(this.styleEl); }
    this.layout = new Layout(this);
    this.layout.listeners.add((info) => { if (this.hooks.onLayout) this.hooks.onLayout(info); if (!this.mini) this.queueToc(); });
    const ed = this;
    const nodeViews = {
      section: (node, view, getPos) => new SectionView(node, view, getPos, ed),
      image: (node, view, getPos) => new ImageView(node, view, getPos, ed),
    };
    this.nodeViews = nodeViews;
    const state = this.makeState(opts.json);
    this.refreshStyles(state.doc.attrs);
    this.view = new EditorView(this.root, {
      state,
      nodeViews,
      dispatchTransaction: (tr) => this.dispatch(tr),
      attributes: (st) => ({ spellcheck: ed.spell === false ? 'false' : 'true', lang: st.doc.attrs.settings.lang || 'en-US', 'aria-label': ed.mini ? 'Text' : 'Document', role: 'textbox', 'aria-multiline': 'true' }),
      editable: () => !ed.readOnly,
      clipboardSerializer: clipboardSerializer(this),
      clipboardTextSerializer: (slice) => clipboardText(ed, slice),
      clipboardTextParser: (text, $context) => textToSlice(text, $context),
      transformPastedHTML: (html) => { clip.docUid = ed.uid; return tidyPastedHtml(html, ed.uid); },
      transformPasted: (slice) => ed.cleanPasted(slice),
      handlePaste: (view, event) => ed.pasteFiles(event.clipboardData, null, event),
      handleDrop: (view, event) => {
        if (!event.dataTransfer || !event.dataTransfer.files || !event.dataTransfer.files.length) return false;
        const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
        return ed.pasteFiles(event.dataTransfer, hit ? hit.pos : null, event);
      },
      handleDOMEvents: {
        mousedown: (view, e) => ed.onMouseDown(e),
        // clicks are read from the browser's own events, so they do not depend on how the
        // editing library deals with the mouse
        dblclick: (view, e) => ed.onDoubleClick(e),
        click: (view, e) => ed.onClick(e),
        focus: () => { if (ed.hooks.onFocus) ed.hooks.onFocus(ed); return false; },
        blur: () => { if (ed.hooks.onBlur) ed.hooks.onBlur(ed); return false; },
      },
    });
    this.root.addEventListener('contextmenu', (e) => { if (this.hooks.onContextMenu) this.hooks.onContextMenu(this, e); });
    this.layout.schedule();
  }

  makeState(json) {
    const ed = this;
    const plugins = [
      buildInputRules(this),
      buildKeymap(this),
      keymap(pmCommands.baseKeymap),
      history({ newGroupDelay: 600 }),
      pmTables.columnResizing({ View: TableView, cellMinWidth: 24, defaultCellMinWidth: 60, handleWidth: 5 }),
      pmTables.tableEditing({ allowTableNodeSelection: true }),
      dropCursor({ color: '#1f5fb4', width: 2 }),
      gapCursor(),
      markersPlugin(),
      fixupsPlugin(),
      trackPlugin(() => ed.user()),
      searchPlugin(),
    ];
    return EditorState.create({ doc: schema.nodeFromJSON(json), plugins });
  }

  // ---- changes --------------------------------------------------------------------------
  dispatch(tr) {
    if (this.view.isDestroyed) return;
    // a locked document can be read, searched and selected in, but nothing changes it
    if (this.readOnly && tr.docChanged && !tr.getMeta('auto')) { if (this.hooks.onLocked) this.hooks.onLocked(this); return; }
    const old = this.view.state;
    const { state, transactions } = old.applyTransaction(tr);
    this.view.updateState(state);
    const a = old.doc.attrs, b = state.doc.attrs;
    if (a.styles !== b.styles || a.defaults !== b.defaults || a.settings !== b.settings) this.refreshStyles(b);
    const changed = transactions.some((t) => t.docChanged);
    if (changed) {
      this.layout.schedule();
      if (!transactions.every((t) => t.getMeta('auto'))) this.tocTurns = 0;
      if (this.hooks.onChange) this.hooks.onChange(this, { auto: transactions.every((t) => t.getMeta('auto')) });
    }
    if (this.hooks.onSelect) this.hooks.onSelect(this);
  }
  /**
   * Make a change that a tool, a dialog or a panel asked for. Each one is its own step for Undo,
   * however quickly it follows the one before (typing is grouped by the pauses in it).
   */
  apply(tr) {
    this.view.dispatch(tr.docChanged && tr.getMeta('addToHistory') !== false ? closeHistory(tr) : tr);
  }
  /** Run a command on this document. Returns whether it applied. */
  exec(cmd, focus = true) {
    const ok = cmd(this.view.state, (tr) => this.apply(tr), this.view);
    if (focus) this.view.focus();
    return ok;
  }
  can(cmd) { try { return !!cmd(this.view.state, undefined, this.view); } catch { return false; } }
  get state() { return this.view.state; }
  get doc() { return this.view.state.doc; }
  getJSON() { return this.view.state.doc.toJSON(); }
  setJSON(json) {
    const state = this.makeState(json);
    this.refreshStyles(state.doc.attrs);
    this.view.updateState(state);
    this.layout.schedule();
  }
  undo() { const ok = undo(this.view.state, this.view.dispatch.bind(this.view)); this.view.focus(); return ok; }
  redo() { const ok = redo(this.view.state, this.view.dispatch.bind(this.view)); this.view.focus(); return ok; }
  canUndo() { return undoDepth(this.view.state) > 0; }
  canRedo() { return redoDepth(this.view.state) > 0; }
  focus() { this.view.focus(); }

  refreshStyles(attrs = this.view.state.doc.attrs) {
    if (this.styleEl) this.styleEl.textContent = buildStylesheet(attrs, this.scope);
    if (this.layout) this.layout.schedule();
  }
  /** Draw everything again (after fonts arrive, say). */
  redraw() {
    this.refreshStyles();
    this.view.setProps({ nodeViews: { ...this.nodeViews } });
    this.layout.schedule();
  }
  setZoom(z) {
    this.zoom = Math.max(0.25, Math.min(5, z));
    this.root.style.setProperty('--zoom', this.opts.nested ? '1' : String(this.zoom));
    this.layout.schedule();
  }
  setPaged(on) {
    this.paged = !!on && !this.mini;
    this.root.classList.toggle('pages', this.paged);
    this.root.classList.toggle('web', !this.paged && !this.mini);
    this.layout.schedule();
  }
  hfSig(eff) {
    const one = (json) => { if (!json) return '-'; let s = this.sigs.get(json); if (!s) { s = String(++this.sigN); this.sigs.set(json, s); } return s; };
    return ['headers', 'footers'].map((k) => ['default', 'first', 'even'].map((t) => one(eff[k][t])).join(',')).join(';');
  }
  destroy() {
    clearTimeout(this.tocTimer);
    this.layout.destroy();
    this.view.destroy();
    this.root.remove();
  }

  // ---- the mouse ------------------------------------------------------------------------
  onMouseDown(e) {
    const t = e.target instanceof Element ? e.target : null;
    if (!t || e.button !== 0) return false;
    // the box of a checklist item hangs in front of its paragraph
    const p = t.closest('p.li-check');
    if (p && t === p && e.clientX < p.getBoundingClientRect().left) {
      let pos;
      try { pos = this.view.posAtDOM(p, 0) - 1; } catch { return false; }
      this.exec(C.toggleChecked(pos), false);
      e.preventDefault();
      return true;
    }
    return false;
  }
  /** Which part of a page a point is in: { sv, index, zone: 'header' | 'footer' | 'body' }. */
  zoneAt(e) {
    const t = e.target instanceof Element ? e.target : null;
    const secEl = t && t.closest('.sec');
    const sv = secEl && secEl.sectionView;
    if (!sv || !this.paged) return null;
    const flow = sv.contentDOM.getBoundingClientRect();
    const z = this.zoom;
    const g = sv.geo;
    const pitch = (g.ph + PAGE_GAP) * z;
    const y = e.clientY - flow.top;
    const index = Math.max(0, Math.min(sv.pages - 1, Math.floor(y / pitch)));
    const inPage = (y - index * pitch) / z;
    const zone = inPage < g.mt + sv.extra.top ? 'header' : inPage > g.ph - g.mb - sv.extra.bottom ? 'footer' : 'body';
    return { sv, index, zone };
  }
  /** The position of the node a piece of the page was drawn for, when it is of this type. */
  nodePosOf(el, type) {
    let pos;
    try { pos = this.view.posAtDOM(el, 0); } catch { return null; }
    const doc = this.view.state.doc;
    for (const at of [pos, pos - 1]) { if (at >= 0 && at <= doc.content.size) { const node = doc.nodeAt(at); if (node && node.type === type) return at; } }
    return null;
  }
  onClick(e) {
    const t = e.target instanceof Element ? e.target : null;
    if (!t || e.button !== 0) return false;
    // a note in the list at the end, or its number in the text: open the note
    const item = t.closest('.note-item');
    if (item && this.hooks.editNote) { this.hooks.editNote(this, Number(item.dataset.pos)); return true; }
    const mark = t.closest('sup.note');
    if (mark && this.hooks.editNote && !e.shiftKey) {
      const pos = this.nodePosOf(mark, N.note);
      if (pos !== null) { this.hooks.editNote(this, pos); return true; }
    }
    if (e.ctrlKey || e.metaKey) {
      const line = t.closest('.toc-line');
      if (line) { this.goToTocLine(line); return true; }
      const a = t.closest('a[href]');
      if (a && this.hooks.openLink) { e.preventDefault(); this.hooks.openLink(a.getAttribute('href')); return true; }
    }
    return false;
  }
  onDoubleClick(e) {
    const t = e.target instanceof Element ? e.target : null;
    if (t && !this.readOnly) {
      const box = t.closest('.imgbox');
      if (box && !t.classList.contains('imgh') && this.hooks.editImage) {
        const pos = this.nodePosOf(box, N.image);
        if (pos !== null) { e.preventDefault(); this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos))); this.hooks.editImage(this, pos); return true; }
      }
      const toc = t.closest('.toc');
      if (toc && this.hooks.editToc) {
        const pos = this.nodePosOf(toc, N.toc);
        if (pos !== null) { e.preventDefault(); this.hooks.editToc(this, pos); return true; }
      }
    }
    if (this.mini || !this.hooks.editHF) return false;
    if (!t || !(t.classList.contains('flow') || t.closest('.sheets'))) return false;
    const hit = this.zoneAt(e);
    if (!hit || hit.zone === 'body') return false;
    e.preventDefault();
    this.hooks.editHF(this, hit.sv, hit.index, hit.zone === 'header' ? 'headers' : 'footers');
    return true;
  }

  // ---- paste ----------------------------------------------------------------------------
  cleanPasted(slice) {
    // a note, a comment or a page break has no place in a header, a footer or a note
    if (!this.mini) return slice;
    const strip = (frag) => {
      const out = [];
      frag.forEach((node) => {
        if (node.type === N.page_break || node.type === N.toc || node.type === N.note) return;
        if (node.isText) { out.push(node.mark(node.marks.filter((m) => m.type !== M.comment))); return; }
        out.push(node.copy(strip(node.content)));
      });
      return Fragment.fromArray(out);
    };
    try { return new Slice(strip(slice.content), slice.openStart, slice.openEnd); } catch { return slice; }
  }
  pasteFiles(data, pos, event) {
    if (!data) return false;
    const files = [...(data.files || [])].filter((f) => /^image\//.test(f.type));
    if (!files.length) return false;
    // text copied from a program that also offers a picture of it: the text wins
    if (data.getData && (data.getData('text/html') || data.getData('text/plain')) && !(event && event.type === 'drop')) return false;
    if (event) event.preventDefault();
    this.insertImages(files, pos);
    return true;
  }
  async insertImages(files, pos = null) {
    const state = this.view.state;
    const maxW = C.contentWidthPx(state) * 0.75;
    const sec = C.currentSection(state).node.attrs;
    const maxH = Math.max(72, sec.page.h - sec.margins.top - sec.margins.bottom - 24);
    for (const file of files) {
      let attrs;
      try { attrs = await readImageFile(file, maxW, maxH); } catch (err) { if (this.hooks.toast) this.hooks.toast(err.message || 'That picture could not be read.', { error: true }); continue; }
      if (pos !== null) {
        try { const tr = this.view.state.tr; this.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size))))); } catch { /* keep the cursor where it is */ }
        pos = null;
      }
      this.exec(C.insertImage(attrs));
    }
  }

  // ---- contents lists -------------------------------------------------------------------
  tocNodes() {
    const out = [];
    this.view.state.doc.forEach((sec, secPos) => { sec.forEach((node, off) => { if (node.type === N.toc) out.push({ node, pos: secPos + 1 + off }); }); });
    return out;
  }
  queueToc() {
    clearTimeout(this.tocTimer);
    this.tocTimer = setTimeout(() => this.refreshToc(), 350);
  }
  /** Bring every contents list up to date with the headings and the pages they are on. */
  refreshToc() {
    if (this.view.isDestroyed || !this.root.getClientRects().length) return false;
    const tocs = this.tocNodes();
    if (!tocs.length) return false;
    if ((this.tocTurns || 0) > 6) return false; // page numbers that will not settle are left alone
    const tr = this.view.state.tr;
    let changed = false;
    for (const { node, pos } of tocs) {
      const entries = this.layout.headings(node.attrs.min, node.attrs.max).map(({ level, text, page }) => ({ level, text, page }));
      if (JSON.stringify(entries) !== JSON.stringify(node.attrs.entries)) { tr.setNodeMarkup(pos, null, { ...node.attrs, entries }); changed = true; }
    }
    if (!changed) return false;
    this.tocTurns = (this.tocTurns || 0) + 1;
    this.view.dispatch(tr.setMeta('addToHistory', false).setMeta('skipTrack', true).setMeta('auto', true));
    return true;
  }
  goToTocLine(line) {
    const box = line.closest('.toc');
    if (!box) return;
    const index = [...box.querySelectorAll('.toc-line')].indexOf(line);
    let attrs = {};
    try { attrs = JSON.parse(box.dataset.toc || '{}'); } catch { attrs = {}; }
    const heads = this.layout.headings(attrs.min || 1, attrs.max || 3);
    if (heads[index]) this.goTo(heads[index].pos + 1);
  }
  /** Put the cursor at a position and bring it into view. */
  goTo(pos, to = null) {
    const doc = this.view.state.doc;
    const at = Math.max(0, Math.min(doc.content.size, pos));
    const sel = to !== null ? TextSelection.between(doc.resolve(at), doc.resolve(Math.max(0, Math.min(doc.content.size, to)))) : TextSelection.near(doc.resolve(at), 1);
    this.view.dispatch(this.view.state.tr.setSelection(sel).scrollIntoView());
    this.view.focus();
    try {
      const dom = this.view.domAtPos(sel.from).node;
      const el = dom.nodeType === 1 ? dom : dom.parentElement;
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
    } catch { /* the selection is still set */ }
  }

  // ---- facts about the document --------------------------------------------------------
  stats(selectionOnly = false) {
    const { doc, selection } = this.view.state;
    const text = selectionOnly && !selection.empty ? doc.textBetween(selection.from, selection.to, '\n', ' ') : doc.textBetween(0, doc.content.size, '\n', ' ');
    let paragraphs = 0;
    doc.descendants((node) => { if (node.type === N.paragraph) { if (node.content.size) paragraphs++; return false; } return node.type !== N.toc; });
    const lines = text.split('\n').filter((l) => l.trim());
    return { words: countWords(text).words, chars: text.replace(/\n/g, '').length, charsNoSpaces: text.replace(/\s/g, '').length, paragraphs: selectionOnly && !selection.empty ? lines.length : paragraphs, pages: this.layout.total };
  }
  /** The width of the text area at the cursor, in points. */
  contentWidthPt() { return C.contentWidthPx(this.view.state) * 0.75; }
}

export { C as commands, ptToPx };
