// Pages. Each section of the document is drawn as a column of real pages: the browser
// breaks the text into page-high rows (wrapped CSS columns), and this file draws the
// sheets of paper behind them, with headers, footers and page numbers. The same layout
// is what gets printed and saved as PDF (see print.css and preparePrint below).
import { DOMSerializer, Fragment } from '../../vendor/prosemirror.js';
import { schema } from './schema.js';
import { ptToPx, effectivePara, resolveStyle } from '../core/model.js';
import { fieldText } from '../core/fields.js';
import { formatNumber } from '../core/numbering.js';

export const PAGE_GAP = 18; // px between sheets on screen
const serializer = DOMSerializer.fromSchema(schema);

export function sectionGeometry(a) {
  const pw = Math.round(ptToPx(a.page.w)), ph = Math.round(ptToPx(a.page.h));
  const m = a.margins;
  const g = { pw, ph, mt: Math.round(ptToPx(m.top)), mr: Math.round(ptToPx(m.right)), mb: Math.round(ptToPx(m.bottom)), ml: Math.round(ptToPx(m.left + (m.gutter || 0))), hd: Math.round(ptToPx(m.header ?? 36)), fd: Math.round(ptToPx(m.footer ?? 36)) };
  // margins can never swallow the whole page
  g.ml = Math.min(g.ml, pw - 96 - Math.min(g.mr, pw / 3)); g.mr = Math.min(g.mr, pw - g.ml - 96);
  g.mt = Math.min(g.mt, ph - 96 - Math.min(g.mb, ph / 3)); g.mb = Math.min(g.mb, ph - g.mt - 96);
  return g;
}

/** Draws one section: the sheets layer (not editable) and the flow of text on top of it. */
export class SectionView {
  constructor(node, view, getPos, ed) {
    this.node = node;
    this.ed = ed;
    this.getPos = getPos;
    this.dom = document.createElement('div');
    this.dom.className = 'sec';
    this.sheets = document.createElement('div');
    this.sheets.className = 'sheets';
    this.sheets.contentEditable = 'false';
    this.contentDOM = document.createElement('div');
    this.contentDOM.className = 'flow';
    this.dom.append(this.sheets, this.contentDOM);
    this.dom.sectionView = this;
    this.extra = { top: 0, bottom: 0 };  // room a tall header or footer needs beyond the margin
    this.pages = 1;
    this.start = 1;
    this.physical = 0;
    this.index = 0;
    this.sig = '';
    this.apply();
    if (ed.layout) ed.layout.watch(this);
  }
  apply() {
    const a = this.node.attrs;
    const g = this.geo = sectionGeometry(a);
    const st = this.dom.style;
    const mt = g.mt + this.extra.top, mb = g.mb + this.extra.bottom;
    st.setProperty('--pw', `${g.pw}px`); st.setProperty('--ph', `${g.ph}px`);
    st.setProperty('--mt', `${mt}px`); st.setProperty('--mr', `${g.mr}px`); st.setProperty('--mb', `${mb}px`); st.setProperty('--ml', `${g.ml}px`);
    st.setProperty('--hd', `${g.hd}px`); st.setProperty('--fd', `${g.fd}px`);
    const cols = Math.max(1, a.cols.count || 1);
    st.setProperty('--cols', String(cols));
    st.setProperty('--colgap', `${Math.round(ptToPx(a.cols.gap ?? 36))}px`);
    this.dom.classList.toggle('multi', cols > 1);
    this.dom.classList.toggle('colsep', cols > 1 && !!a.cols.sep);
    this.dom.dataset.valign = a.vAlign || 'top';
  }
  update(node) {
    if (node.type !== this.node.type) return false;
    const changed = node.attrs !== this.node.attrs;
    this.node = node;
    if (changed) { this.apply(); this.sig = ''; }
    if (this.ed.layout) this.ed.layout.schedule();
    return true;
  }
  ignoreMutation(m) { return !this.contentDOM.contains(m.target) || (m.target === this.contentDOM && m.type === 'attributes'); }
  destroy() { if (this.ed.layout) this.ed.layout.unwatch(this); }
}

/** Blocks of JSON (a header, a footer, a note) as DOM. */
export function renderBlocks(json) {
  let frag;
  try { frag = serializer.serializeFragment(Fragment.fromJSON(schema, json || [])); } catch { return document.createDocumentFragment(); }
  // a table drawn outside the editor has no column list, so each cell carries its own width
  for (const td of frag.querySelectorAll('td[data-colwidth]')) {
    const w = td.dataset.colwidth.split(',').reduce((a, b) => a + (Number(b) || 0), 0);
    if (w > 0) td.style.width = `${w}px`;
  }
  for (const table of frag.querySelectorAll('table')) {
    const first = table.querySelector('tr');
    const cells = first ? [...first.children] : [];
    if (cells.length && cells.every((c) => c.style.width)) table.style.width = `${cells.reduce((a, c) => a + parseFloat(c.style.width), 0)}px`;
  }
  return frag;
}

/**
 * Tab stops. Default stops are the browser's own (CSS tab-size). A paragraph with stops of
 * its own (a right-aligned page number, dot leaders ...) gets each tab's width set here.
 */
export function layoutTabs(root, docAttrs, scale = 1) {
  const tabs = root.querySelectorAll('span.tab');
  if (!tabs.length) return;
  const byPara = new Map();
  for (const tb of tabs) {
    const p = tb.closest('p');
    if (!p) continue;
    if (!byPara.has(p)) byPara.set(p, []);
    byPara.get(p).push(tb);
  }
  const dflt = (docAttrs.settings && docAttrs.settings.defaultTab) || 36;
  for (const [p, list] of byPara) {
    let pPr = {};
    try { pPr = JSON.parse(p.dataset.ppr || '{}') || {}; } catch { pPr = {}; }
    const eff = effectivePara({ attrs: docAttrs }, p.dataset.style || 'Normal', pPr).pPr;
    const stops = (eff.tabs || []).filter((s) => s.align !== 'clear').sort((a, b) => a.pos - b.pos);
    if (!stops.length) {
      for (const tb of list) if (tb.dataset.w) { tb.style.cssText = ''; delete tb.dataset.w; tb.className = 'tab'; }
      continue;
    }
    const cs = getComputedStyle(p);
    const origin = p.getBoundingClientRect().left - (parseFloat(cs.marginLeft) || 0) * scale;
    list.forEach((tb, i) => {
      tb.style.cssText = 'display: inline-block; width: 0';
      const x = (tb.getBoundingClientRect().left - origin) / scale * 0.75; // pt from the left margin
      const stop = stops.find((s) => s.pos > x + 0.5) || { pos: (Math.floor((x + 0.5) / dflt) + 1) * dflt, align: 'left' };
      let w = stop.pos - x;
      if (stop.align === 'right' || stop.align === 'center' || stop.align === 'decimal') {
        const range = document.createRange();
        range.setStartAfter(tb);
        const next = list[i + 1];
        if (next) range.setEndBefore(next); else range.setEnd(p, p.childNodes.length);
        // the text after the tab, measured on its first line
        const rects = range.getClientRects();
        let tw = 0;
        if (rects.length) { const top = rects[0].top; let l = Infinity, r = -Infinity; for (const rc of rects) { if (Math.abs(rc.top - top) < rc.height) { l = Math.min(l, rc.left); r = Math.max(r, rc.right); } } tw = Math.max(0, (r - l) / scale * 0.75); }
        w = stop.align === 'center' ? w - tw / 2 : w - tw;
      }
      w = Math.max(0, Math.round(w * 100) / 100);
      tb.style.cssText = `display: inline-block; width: ${w}pt`;
      tb.dataset.w = '1';
      tb.className = `tab${stop.leader && stop.leader !== 'none' ? ` ld ld-${stop.leader}` : ''}`;
    });
  }
}

/** Keeps the sheets, headers, footers, page numbers and fields of an editor up to date. */
export class Layout {
  constructor(ed) {
    this.ed = ed;
    this.views = new Set();
    this.pending = 0;
    this.total = 1;
    this.listeners = new Set();
    this.ro = new ResizeObserver(() => this.schedule());
    this.passes = 0;
  }
  watch(sv) { this.views.add(sv); this.ro.observe(sv.contentDOM); this.schedule(); }
  unwatch(sv) { this.views.delete(sv); this.ro.unobserve(sv.contentDOM); this.schedule(); }
  schedule() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => { this.pending = 0; this.run(); });
  }
  /** Lay out now (used before printing and by tests). */
  flush() { if (this.pending) { cancelAnimationFrame(this.pending); this.pending = 0; } this.run(); this.run(); }
  destroy() { this.ro.disconnect(); if (this.pending) cancelAnimationFrame(this.pending); }

  sections() {
    return [...this.ed.root.querySelectorAll(':scope > .ProseMirror > .sec, :scope > .sec')].map((el) => el.sectionView).filter(Boolean);
  }
  get scale() { return this.ed.zoom || 1; }

  run() {
    const ed = this.ed;
    if (!ed.view || ed.view.isDestroyed) return;
    if (!ed.root.isConnected || !ed.root.getClientRects().length) return; // a document that is not on screen
    const docAttrs = ed.view.state.doc.attrs;
    const paged = ed.paged;
    const secs = this.sections();
    layoutTabs(ed.view.dom, docAttrs, this.scale);
    // 1. how many pages each section has, and what number its first page carries
    let next = 1, physical = 0;
    for (const sv of secs) {
      const g = sv.geo;
      const h = sv.contentDOM.getBoundingClientRect().height / this.scale;
      sv.pages = paged ? Math.max(1, Math.round((h + PAGE_GAP) / (g.ph + PAGE_GAP))) : 1;
      const startAttr = sv.node.attrs.pageNum && sv.node.attrs.pageNum.start;
      sv.start = startAttr !== null && startAttr !== undefined ? startAttr : next;
      sv.physical = physical;
      next = sv.start + sv.pages;
      physical += sv.pages;
    }
    const total = Math.max(1, physical);
    const totalChanged = total !== this.total;
    this.total = total;
    // 2. sheets with headers and footers
    let inherited = { headers: { default: null, first: null, even: null }, footers: { default: null, first: null, even: null } };
    let again = false;
    secs.forEach((sv, index) => {
      let a = sv.node.attrs;
      // a header or footer that is being edited right now is shown as typed, before it is saved
      const live = ed.hfLive;
      if (live && live.index === index) a = { ...a, [live.kind]: { ...a[live.kind], [live.type]: live.json } };
      const eff = { headers: {}, footers: {} };
      for (const kind of ['headers', 'footers']) for (const type of ['default', 'first', 'even']) eff[kind][type] = (a[kind] && a[kind][type]) || inherited[kind][type];
      inherited = eff;
      sv.effective = eff;
      sv.index = index;
      sv.dom.dataset.i = String(index);
      if (!paged) { if (sv.sheets.childElementCount) sv.sheets.replaceChildren(); sv.sig = ''; return; }
      const s = docAttrs.settings || {};
      const sig = [sv.pages, sv.start, total, a.titlePage, s.evenOdd, JSON.stringify(s.watermark), s.pageColor, JSON.stringify(s.pageBorder), ed.hfSig(eff), JSON.stringify(docAttrs.meta), ed.fileName || '', sv.physical].join('|');
      if (sig === sv.sig) return;
      sv.sig = sig;
      if (this.drawSheets(sv, docAttrs)) again = true;
    });
    // 3. fields in the text
    this.fillFields(secs, docAttrs, total);
    if (again && this.passes < 4) { this.passes++; this.schedule(); } else this.passes = 0;
    for (const fn of this.listeners) { try { fn({ total, totalChanged }); } catch { /* a listener must not stop the layout */ } }
  }

  hfType(sv, i, settings) {
    if (sv.node.attrs.titlePage && i === 0) return 'first';
    if (settings.evenOdd && (sv.start + i) % 2 === 0) return 'even';
    return 'default';
  }

  /** Redraw one section's sheets. Returns true when the body had to make room for a tall header or footer. */
  drawSheets(sv, docAttrs) {
    const settings = docAttrs.settings || {};
    const fmt = (sv.node.attrs.pageNum && sv.node.attrs.pageNum.fmt) || 'decimal';
    const frag = document.createDocumentFragment();
    const tallest = { top: 0, bottom: 0 };
    const made = [];
    for (let i = 0; i < sv.pages; i++) {
      const sheet = document.createElement('div');
      sheet.className = 'sheet';
      sheet.style.setProperty('--i', String(i));
      sheet.dataset.page = String(sv.physical + i + 1);
      if (settings.pageColor) sheet.style.backgroundColor = settings.pageColor;
      if (settings.pageBorder) {
        const b = document.createElement('div');
        b.className = 'pgborder';
        const pb = settings.pageBorder;
        b.style.border = `${pb.width || 0.5}pt ${pb.style === 'double' ? 'double' : pb.style === 'dotted' ? 'dotted' : pb.style === 'dashed' ? 'dashed' : 'solid'} ${pb.color || '#000'}`;
        if (pb.style === 'double') b.style.borderWidth = `${Math.max(2.25, (pb.width || 0.75) * 3)}pt`;
        sheet.append(b);
      }
      if (settings.watermark && settings.watermark.text) {
        const wm = document.createElement('div');
        wm.className = `watermark${settings.watermark.diagonal === false ? '' : ' diag'}`;
        wm.textContent = settings.watermark.text;
        wm.style.color = settings.watermark.color || '#C0C0C0';
        wm.style.fontSize = `${Math.max(36, Math.min(144, Math.round(sv.geo.pw * 1.15 / Math.max(3, settings.watermark.text.length))))}px`;
        sheet.append(wm);
      }
      const type = this.hfType(sv, i, settings);
      const ctx = { page: sv.start + i, pages: this.total, sectionPages: sv.pages, pageFmt: (n) => formatNumber(n, fmt), meta: docAttrs.meta, fileName: this.ed.fileName || '' };
      for (const [kind, cls] of [['headers', 'hdr'], ['footers', 'ftr']]) {
        const box = document.createElement('div');
        box.className = `${cls} hf`;
        box.dataset.type = type;
        const json = sv.effective[kind][type];
        if (json && json.length) {
          box.append(renderBlocks(json));
          for (const f of box.querySelectorAll('span.field')) {
            const txt = fieldText({ kind: f.dataset.kind, fmt: f.dataset.fmt, name: f.dataset.name }, ctx);
            if (txt !== null) f.textContent = txt;
          }
        } else box.classList.add('empty');
        sheet.append(box);
        made.push([box, kind]);
      }
      frag.append(sheet);
    }
    sv.sheets.replaceChildren(frag);
    layoutTabs(sv.sheets, docAttrs, this.scale);
    // a header taller than the top margin pushes the text down, as it does in Word
    for (const [box, kind] of made) {
      if (box.classList.contains('empty')) continue;
      const h = box.getBoundingClientRect().height / this.scale;
      if (kind === 'headers') tallest.top = Math.max(tallest.top, sv.geo.hd + h + 4 - sv.geo.mt);
      else tallest.bottom = Math.max(tallest.bottom, sv.geo.fd + h + 4 - sv.geo.mb);
    }
    const limit = Math.round(sv.geo.ph / 3);
    const top = Math.max(0, Math.min(limit, Math.ceil(tallest.top))), bottom = Math.max(0, Math.min(limit, Math.ceil(tallest.bottom)));
    if (top !== sv.extra.top || bottom !== sv.extra.bottom) { sv.extra = { top, bottom }; sv.apply(); sv.sig = ''; return true; }
    return false;
  }

  /** Which page (1-based, counted through the whole document) an element or screen point is on. */
  pageOf(el) {
    const secEl = el.closest ? el.closest('.sec') : null;
    const sv = secEl && secEl.sectionView;
    if (!sv || !this.ed.paged) return { sv: sv || null, index: 0, number: sv ? sv.start : 1, physical: sv ? sv.physical + 1 : 1 };
    const flow = sv.contentDOM.getBoundingClientRect();
    const r = el.getClientRects()[0] || el.getBoundingClientRect();
    return this.pageAt(sv, r.top + Math.min(r.height / 2, 4) - flow.top);
  }
  pageAt(sv, yInFlow) {
    const pitch = (sv.geo.ph + PAGE_GAP) * this.scale;
    const index = Math.max(0, Math.min(sv.pages - 1, Math.floor(yInFlow / pitch)));
    return { sv, index, number: sv.start + index, physical: sv.physical + index + 1 };
  }
  /** The page the text cursor is on. */
  pageOfSelection() {
    const view = this.ed.view;
    try {
      const head = view.state.selection.head;
      const c = view.coordsAtPos(head);
      const dom = view.domAtPos(head).node;
      const el = dom.nodeType === 1 ? dom : dom.parentElement;
      const secEl = el && el.closest('.sec');
      const sv = secEl && secEl.sectionView;
      if (!sv) return { number: 1, physical: 1, index: 0, sv: null };
      if (!this.ed.paged) return { sv, index: 0, number: sv.start, physical: sv.physical + 1 };
      return this.pageAt(sv, (c.top + c.bottom) / 2 - sv.contentDOM.getBoundingClientRect().top);
    } catch { return { number: 1, physical: 1, index: 0, sv: null }; }
  }

  fillFields(secs, docAttrs, total) {
    const root = this.ed.view.dom;
    const fields = root.querySelectorAll('.flow span.field');
    const now = new Date();
    for (const f of fields) {
      const kind = f.dataset.kind;
      if (kind === 'other' || kind === 'ref' || kind === 'pageref') continue;
      const ctx = { pages: total, meta: docAttrs.meta, fileName: this.ed.fileName || '', now };
      if (kind === 'page' || kind === 'sectionpages') {
        const pg = this.pageOf(f);
        const fmt = (pg.sv && pg.sv.node.attrs.pageNum && pg.sv.node.attrs.pageNum.fmt) || 'decimal';
        ctx.page = pg.number; ctx.pageFmt = (n) => formatNumber(n, fmt); ctx.sectionPages = pg.sv ? pg.sv.pages : 1;
      }
      if (kind === 'seq') ctx.seq = f.dataset.seq !== undefined ? Number(f.dataset.seq) : undefined;
      if (this.ed.fieldCtx) Object.assign(ctx, this.ed.fieldCtx);
      const txt = fieldText({ kind, fmt: f.dataset.fmt, name: f.dataset.name }, ctx);
      if (txt !== null && f.textContent !== txt) f.textContent = txt;
    }
  }

  /** The headings of the document with the page each is on: what a contents list shows. */
  headings(min = 1, max = 9) {
    const view = this.ed.view;
    const styles = view.state.doc.attrs.styles;
    const out = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'table' || node.type.name === 'toc') return false;
      if (node.type.name !== 'paragraph') return true;
      const lvl = levelOf(styles, node.attrs.style);
      const label = node.textContent.trim();
      if (!lvl || lvl < min || lvl > max || !label) return false;
      let page = 1;
      const dom = view.nodeDOM(pos);
      if (dom && dom.nodeType === 1) page = this.pageOf(dom).number;
      out.push({ level: lvl, text: label, page, pos });
      return false;
    });
    return out;
  }
}
function levelOf(styles, id) {
  const st = resolveStyle(styles, styles[id] ? id : 'Normal');
  const ol = st.pPr.outlineLevel;
  return ol !== undefined && ol >= 0 && ol <= 8 ? ol + 1 : 0;
}

/**
 * The @page rules for printing: one named page per section, sized to that section's paper.
 * Returns CSS text; the caller puts it in a <style> element before printing.
 */
export function printPageCss(ed) {
  const secs = ed.layout.sections();
  const rules = ['@page { margin: 0; }'];
  secs.forEach((sv, i) => {
    rules.push(`@page sec${i} { size: ${sv.geo.pw}px ${sv.geo.ph}px; margin: 0; }`);
    rules.push(`@media print { .sec[data-i="${i}"] { page: sec${i}; } }`);
  });
  if (secs[0]) rules[0] = `@page { size: ${secs[0].geo.pw}px ${secs[0].geo.ph}px; margin: 0; }`;
  return rules.join('\n');
}
