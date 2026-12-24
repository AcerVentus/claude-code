// Printing and export: a PDF of the slides, of notes pages or of handouts (2, 3, 4, 6 or 9
// slides a page), the same on paper, and a PNG or JPEG picture of each slide.
//
// The pages are laid out in #printArea in millimetres, one .pp element a page, and the browser's
// own print engine turns them into paper or a PDF, so text stays text and shapes stay sharp.
import { app, saveSettings } from './state.js';
import { native, download } from './platform.js';
import { mediaUrl, stem } from './docs.js';
import { h, toast, busy, formDialog } from './ui.js';
import { slideSvg } from './render/slide.js';
import { lineRatio, ensureFonts, deckFonts, embeddedFontCss } from './fonts.js';
import { plainText, slideNo } from './core/model.js';
import { EMU_PX } from './core/units.js';
import { parseRanges, formatRanges } from '../vendor/suite/ranges.js';
import { zipSync } from '../vendor/fflate.js';
import { stopEdit } from './stage.js';

const $ = (id) => document.getElementById(id);
const EMU_MM = 36000;
const PAPER = { A4: { w: 210, h: 297, label: 'A4' }, Letter: { w: 215.9, h: 279.4, label: 'Letter' } };
const mm = (v) => `${Math.round(v * 100) / 100}mm`;
let uid = 0;

// ---- which slides -----------------------------------------------------------------------------------------
/** The slides a choice in a dialog means, in the presentation's order. Returns ids, or a message when the choice cannot be used. */
function chosenSlides(doc, { which, range, hidden }) {
  const deck = doc.deck;
  let ids;
  if (which === 'current') ids = deck.slides[doc.view.slideId] ? [doc.view.slideId] : [];
  else if (which === 'picked') ids = deck.order.filter((id) => doc.selSlides.has(id));
  else if (which === 'range') {
    const list = parseRanges(range || '', deck.order.length);
    if (!list) return `Type slide numbers like 2-5, 8. This presentation has ${deck.order.length} slide${deck.order.length === 1 ? '' : 's'}.`;
    ids = list.map((i) => deck.order[i]);
  } else ids = [...deck.order];
  // a slide asked for by itself is given even when it is hidden; from a longer choice the hidden ones are left out unless wanted
  if (!hidden && which !== 'current') ids = ids.filter((id) => !deck.slides[id].hidden);
  if (!ids.length) return which === 'range' || which === 'picked' ? 'Those slides are all hidden. Tick "Include hidden slides" to have them.' : 'There are no slides to use: every slide is hidden.';
  return ids;
}
function whichFields(doc) {
  const picked = doc.deck.order.filter((id) => doc.selSlides.has(id));
  const hiddenCount = doc.deck.order.filter((id) => doc.deck.slides[id].hidden).length;
  return [
    { type: 'select', name: 'which', label: 'Which slides', value: 'all', options: [
      { value: 'all', label: `All ${doc.deck.order.length}` }, { value: 'current', label: `This slide (${doc.deck.order.indexOf(doc.view.slideId) + 1})` },
      ...(picked.length > 1 ? [{ value: 'picked', label: `The ${picked.length} picked in the list (${formatRanges(picked.map((id) => doc.deck.order.indexOf(id)))})` }] : []),
      { value: 'range', label: 'These numbers:' }] },
    { type: 'text', name: 'range', label: 'Slide numbers', placeholder: 'For example 2-5, 8' },
    hiddenCount ? { type: 'checkbox', name: 'hidden', label: `Include hidden slides (${hiddenCount})`, value: false } : null,
  ];
}

// ---- the pages ----------------------------------------------------------------------------------------------
function picture(doc, id) {
  const box = h('div', { class: 'slidebox' });
  box.innerHTML = slideSvg(doc.deck, doc.deck.slides[id], { url: (m) => mediaUrl(doc, m), id: `pr${++uid}`, ratio: lineRatio, number: slideNo(doc.deck, id), now: new Date() });
  return box;
}
const place = (el, x, y, w, hh) => { Object.assign(el.style, { left: mm(x), top: mm(y), width: mm(w), height: mm(hh) }); return el; };
const sheet = (page) => h('div', { class: 'pp', style: { width: mm(page.w), height: mm(page.h) } });
/** The largest box of the slide's shape inside an area: [x, y, w, h]. */
function fitted(aspect, x, y, w, hh, alignLeft = false) {
  let bw = w, bh = w / aspect;
  if (bh > hh) { bh = hh; bw = hh * aspect; }
  return [alignLeft ? x : x + (w - bw) / 2, y + (hh - bh) / 2, bw, bh];
}

function slidePages(doc, ids, page, { exact, frame }) {
  const size = doc.deck.meta.size, aspect = size.w / size.h;
  return ids.map((id) => {
    const pp = sheet(page);
    const pic = picture(doc, id);
    if (frame && !exact) pic.classList.add('framed');
    pp.append(place(pic, ...(exact ? [0, 0, page.w, page.h] : fitted(aspect, 8, 8, page.w - 16, page.h - 16))));
    return pp;
  });
}

/** Cut a text into the pieces that fit boxes of `first` and then `rest` millimetres high, at the width given. */
function splitText(text, width, first, rest) {
  const probe = h('div', { class: 'pp', style: { position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', width: mm(width) } });
  const box = h('div', { class: 'ntext', style: { position: 'static', width: mm(width), height: 'auto', overflow: 'visible' } });
  probe.append(box);
  document.body.append(probe);
  const px = (v) => (v * 96) / 25.4;
  const out = [];
  let left = text;
  try {
    while (left.length && out.length < 60) {
      const limit = px(out.length ? rest : first) + 1;
      box.textContent = left;
      if (box.offsetHeight <= limit) { out.push(left); left = ''; break; }
      let lo = 0, hi = left.length;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; box.textContent = left.slice(0, mid); if (box.offsetHeight <= limit) lo = mid; else hi = mid; }
      let cut = Math.max(1, lo);
      const edge = Math.max(left.lastIndexOf(' ', cut), left.lastIndexOf('\n', cut));
      if (edge > cut * 0.5) cut = edge + 1;            // between words, when a word boundary is near
      out.push(left.slice(0, cut).replace(/\s+$/, ''));
      left = left.slice(cut).replace(/^\s+/, '');
    }
  } finally { probe.remove(); }
  return out.length ? out : [''];
}

function notesPages(doc, ids, page, { frame }) {
  const deck = doc.deck, size = deck.meta.size, aspect = size.w / size.h;
  const pages = [];
  const side = 20, top = 15, foot = 18;
  for (const id of ids) {
    const [x, y, w, hh] = fitted(aspect, side + 5, top, page.w - 2 * side - 10, page.h * 0.42);
    const textTop = y + hh + 10, textW = page.w - 2 * side;
    const pieces = splitText(plainText(deck.slides[id].notes).trim(), textW, page.h - textTop - foot, page.h - top - foot);
    pieces.forEach((piece, i) => {
      const pp = sheet(page);
      if (i === 0) { const pic = picture(doc, id); if (frame) pic.classList.add('framed'); pp.append(place(pic, x, y, w, hh)); }
      const t = h('div', { class: 'ntext' }, piece);
      pp.append(i === 0 ? place(t, side, textTop, textW, page.h - textTop - foot) : place(t, side, top, textW, page.h - top - foot));
      pp.append(place(h('div', { class: 'pno', style: { textAlign: 'right' } }, pieces.length > 1 ? `${deck.order.indexOf(id) + 1} (${i + 1} of ${pieces.length})` : String(deck.order.indexOf(id) + 1)), page.w - side - 60, page.h - 12, 60, 5));
      pages.push(pp);
    });
  }
  return pages;
}

const GRID = { 2: [1, 2], 3: [1, 3], 4: [2, 2], 6: [2, 3], 9: [3, 3] };
function handoutPages(doc, ids, page, { per, frame }) {
  const size = doc.deck.meta.size, aspect = size.w / size.h;
  const [cols, rows] = GRID[per] || GRID[6];
  const m = 12, head = 9, gap = per === 9 ? 6 : 8;
  const x0 = m, y0 = m + head, cw = page.w - 2 * m, ch = page.h - 2 * m - 2 * head;
  const cellW = per === 3 ? cw * 0.48 : (cw - gap * (cols - 1)) / cols, cellH = (ch - gap * (rows - 1)) / rows;
  const pages = [];
  const total = Math.ceil(ids.length / per);
  for (let p = 0; p < total; p++) {
    const pp = sheet(page);
    pp.append(place(h('div', { class: 'head' }, doc.deck.meta.title || stem(doc.name)), m, m, cw, 5));
    ids.slice(p * per, (p + 1) * per).forEach((id, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const [x, y, w, hh] = fitted(aspect, x0 + c * (cellW + gap), y0 + r * (cellH + gap), cellW, cellH, per === 3);
      const pic = picture(doc, id);
      if (frame) pic.classList.add('framed');
      pp.append(place(pic, x, y, w, hh));
      if (per === 3) {
        const lines = Math.max(3, Math.min(8, Math.floor(hh / 7)));
        pp.append(place(h('div', { class: 'lines' }, Array.from({ length: lines }, () => h('i'))), x0 + cw * 0.54, y, cw * 0.46, hh));
      }
    });
    pp.append(place(h('div', { class: 'pno', style: { textAlign: 'right' } }, total > 1 ? `${p + 1} of ${total}` : '1'), page.w - m - 40, page.h - m - 5, 40, 5));
    pages.push(pp);
  }
  return pages;
}

/** Lay the pages out. Returns { pages, page } with the paper in millimetres. */
function layOut(doc, ids, { what, per, paper, frame, exact }) {
  const size = doc.deck.meta.size;
  const base = PAPER[paper] || PAPER.A4;
  if (what === 'notes') { const page = { w: base.w, h: base.h }; return { page, pages: notesPages(doc, ids, page, { frame }) }; }
  if (what === 'handouts') { const page = { w: base.w, h: base.h }; return { page, pages: handoutPages(doc, ids, page, { per, frame }) }; }
  // one slide a page: a PDF page is the slide itself; on paper the slide is fitted to the sheet, turned the way the slide lies
  const page = exact ? { w: size.w / EMU_MM, h: size.h / EMU_MM } : size.w >= size.h ? { w: base.h, h: base.w } : { w: base.w, h: base.h };
  return { page, pages: slidePages(doc, ids, page, { exact, frame }) };
}

let pageRule = null;
async function fillPrintArea(pages, page) {
  const area = $('printArea');
  area.replaceChildren(...pages);
  if (!pageRule) { pageRule = document.createElement('style'); document.head.append(pageRule); }
  pageRule.textContent = `@page { size: ${mm(page.w)} ${mm(page.h)}; margin: 0; }`;
  // the pictures the pages use must be ready before the page is handed to the printer
  const urls = new Set([...area.querySelectorAll('image')].map((im) => im.getAttribute('href') || im.getAttribute('xlink:href')).filter(Boolean));
  await Promise.all([...urls].map((u) => { const im = new Image(); im.src = u; return im.decode().catch(() => {}); }));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}
function clearPrintArea() { $('printArea').replaceChildren(); if (pageRule) pageRule.textContent = ''; }

/** For tests and for the dialog: the pages a choice makes, without printing. */
export function pagesFor(doc, opts) {
  const ids = chosenSlides(doc, opts);
  if (typeof ids === 'string') return { error: ids };
  return { ids, ...layOut(doc, ids, opts) };
}

/** The dialog for Print (`mode` "print") and for Export a PDF (`mode` "pdf"). */
export async function printDialog(mode = 'print') {
  const doc = app.doc;
  if (!doc) return;
  if (!doc.deck.order.length) { toast('There are no slides yet.'); return; }
  stopEdit();
  const s = app.settings;
  const pdf = mode === 'pdf';
  const res = await formDialog({
    title: pdf ? 'Export a PDF' : 'Print', okLabel: pdf ? 'Export' : 'Print',
    fields: [
      { type: 'radio', name: 'what', label: pdf ? 'What goes in the PDF' : 'What to print', value: s.printWhat || 'slides', options: [
        { value: 'slides', label: 'Slides', desc: pdf ? 'One slide fills each page' : 'One slide on each sheet' },
        { value: 'notes', label: 'Notes pages', desc: 'Each slide with its notes under it' },
        { value: 'handouts', label: 'Handouts', desc: 'Several slides on a page' }] },
      { type: 'select', name: 'per', label: 'Slides on a handout page', value: String(s.printPer || 3), options: [2, 3, 4, 6, 9].map((n) => ({ value: String(n), label: n === 3 ? '3, with lines for notes' : String(n) })) },
      ...whichFields(doc),
      { type: 'select', name: 'paper', label: pdf ? 'Paper (notes pages and handouts)' : 'Paper', value: s.paper || 'A4', options: Object.entries(PAPER).map(([value, p]) => ({ value, label: p.label })) },
      { type: 'checkbox', name: 'frame', label: 'A thin frame around each slide (notes pages, handouts and slides on paper)', value: s.printFrame !== false },
    ],
    onChange: (name, values, set) => { if (name === 'range' && values.range.trim()) set('which', 'range'); },
    validate: (v) => { const ids = chosenSlides(doc, v); return typeof ids === 'string' ? ids : null; },
  });
  if (!res) return;
  saveSettings({ printWhat: res.what, printPer: Number(res.per), paper: res.paper, printFrame: !!res.frame });
  const ids = chosenSlides(doc, res);
  if (typeof ids === 'string') return;
  const opts = { what: res.what, per: Number(res.per), paper: res.paper, frame: !!res.frame, exact: pdf && res.what === 'slides' };
  let out = null, failed = null;
  await busy(pdf ? 'Making the PDF…' : 'Getting the pages ready…', async () => {
    try {
      await ensureFonts([...deckFonts(doc.deck)]);
      const { pages, page } = layOut(doc, ids, opts);
      await fillPrintArea(pages, page);
      const paper = { page: { width: Math.round(page.w * 1000), height: Math.round(page.h * 1000) } };     // microns
      const suffix = res.what === 'notes' ? ' notes' : res.what === 'handouts' ? ' handouts' : '';
      if (pdf && native) out = await native.savePdf({ ...paper, defaultPath: `${stem(doc.name)}${suffix}.pdf` });
      else if (native) out = await native.print(paper);
      else { window.print(); out = { ok: true, web: true }; }
    } catch (err) { console.error(err); failed = err; }
    finally { clearPrintArea(); }
  });
  if (failed) { toast(pdf ? 'The PDF could not be made.' : 'Printing did not work.', { error: true }); return; }
  if (pdf && native && out) toast(`Saved ${out.name}.`, { action: out.path ? { label: 'Show in folder', fn: () => native.showInFolder(out.path) } : null });
  else if (!pdf && native && out && out.ok === false && out.reason && !/cancel/i.test(out.reason)) toast(`Printing did not work: ${out.reason}`, { error: true });
}

// ---- pictures of slides ---------------------------------------------------------------------------------------
const b64 = (bytes) => { let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const fontCssCache = new Map();
async function fontCssFor(name) {
  if (!fontCssCache.has(name)) fontCssCache.set(name, await embeddedFontCss([name]));
  return fontCssCache.get(name);
}
/**
 * One slide as PNG or JPEG bytes, `width` pixels wide. The slide is drawn as a picture that stands
 * alone (its fonts and pictures inside it), which the browser then paints on a canvas.
 */
export async function slideImage(doc, id, { width = 1920, type = 'image/png', quality = 0.92 } = {}) {
  const deck = doc.deck, slide = deck.slides[id];
  const W = deck.meta.size.w / EMU_PX, H = deck.meta.size.h / EMU_PX;
  const w = Math.max(16, Math.round(width)), hh = Math.max(16, Math.round((w * H) / W));
  const dataUrls = new Map();
  const urlOf = (m) => {
    if (!dataUrls.has(m)) { const item = deck.media.get(m); dataUrls.set(m, item ? `data:${item.type};base64,${b64(item.bytes)}` : null); }
    return dataUrls.get(m);
  };
  const opts = { url: urlOf, id: `im${++uid}`, ratio: lineRatio, number: slideNo(deck, id), now: new Date(), standalone: true, attrs: { width: String(w), height: String(hh) } };
  // only the fonts this slide names go inside its picture
  const plain = slideSvg(deck, slide, opts);
  let fontCss = '';
  for (const name of deckFonts(deck)) if (plain.includes(name)) fontCss += await fontCssFor(name);
  const svg = fontCss ? slideSvg(deck, slide, { ...opts, fontCss }) : plain;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = hh;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, hh);
  ctx.drawImage(img, 0, 0, w, hh);
  const blob = await new Promise((resolve, reject) => { try { canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made.'))), type, quality); } catch (err) { reject(err); } });
  return new Uint8Array(await blob.arrayBuffer());
}

export async function imagesDialog() {
  const doc = app.doc;
  if (!doc) return;
  if (!doc.deck.order.length) { toast('There are no slides yet.'); return; }
  stopEdit();
  const s = app.settings;
  const size = doc.deck.meta.size;
  const res = await formDialog({
    title: 'Export pictures of the slides', okLabel: 'Export',
    fields: [
      { type: 'select', name: 'format', label: 'Kind of picture', value: s.imageFormat || 'png', options: [{ value: 'png', label: 'PNG (sharp text and shapes)' }, { value: 'jpeg', label: 'JPEG (smaller files, good for photos)' }] },
      { type: 'select', name: 'width', label: 'Width', value: String(s.imageWidth || 1920), options: [1280, 1920, 2560, 3840].map((w) => ({ value: String(w), label: `${w} × ${Math.round((w * size.h) / size.w)} pixels` })) },
      ...whichFields(doc),
    ],
    onChange: (name, values, set) => { if (name === 'range' && values.range.trim()) set('which', 'range'); },
    validate: (v) => { const ids = chosenSlides(doc, v); return typeof ids === 'string' ? ids : null; },
  });
  if (!res) return;
  const ids = chosenSlides(doc, res);
  if (typeof ids === 'string') return;
  saveSettings({ imageFormat: res.format, imageWidth: Number(res.width) });
  const ext = res.format === 'jpeg' ? 'jpg' : 'png', type = res.format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const digits = String(doc.deck.order.length).length;
  const nameOf = (id) => `${stem(doc.name)} - Slide ${String(doc.deck.order.indexOf(id) + 1).padStart(Math.max(2, digits), '0')}.${ext}`;
  let folder = null;
  if (native && ids.length > 1) { folder = await native.chooseFolder({ title: 'Choose the folder for the pictures' }); if (!folder) return; }
  let target = null;
  if (native && ids.length === 1) { target = await native.saveDialog({ defaultPath: nameOf(ids[0]), kind: ext === 'jpg' ? 'jpeg' : 'png', title: 'Export a picture of the slide' }); if (!target) return; }
  let failed = null, first = null;
  await busy('Making the pictures…', async (say) => {
    try {
      await ensureFonts([...deckFonts(doc.deck)]);
      const files = {};
      for (let i = 0; i < ids.length; i++) {
        if (ids.length > 1) say(`Making picture ${i + 1} of ${ids.length}…`);
        const bytes = await slideImage(doc, ids[i], { width: Number(res.width), type });
        if (target) { await native.writeFile(target.path, bytes, {}); first = target.path; }
        else if (folder) { const p = await native.writeInFolder(folder, nameOf(ids[i]), bytes); first = first || p; }
        else files[nameOf(ids[i])] = bytes;
      }
      if (!native) {
        const names = Object.keys(files);
        if (names.length === 1) download(names[0], files[names[0]], type);
        else download(`${stem(doc.name)} slides.zip`, zipSync(Object.fromEntries(names.map((n) => [n, [files[n], { level: 0 }]]))), 'application/zip');
      }
    } catch (err) { console.error(err); failed = err; }
  });
  if (failed) { toast('The pictures could not be made.', { error: true }); return; }
  toast(ids.length === 1 ? 'Saved the picture.' : `Saved ${ids.length} pictures.`, { action: native && first ? { label: 'Show in folder', fn: () => native.showInFolder(first) } : null });
}
