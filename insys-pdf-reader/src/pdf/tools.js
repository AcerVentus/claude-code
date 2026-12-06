// Document-level tools: watermark, header/footer & page numbers, metadata,
// flattening and removal of hidden data.
import {
  StandardFonts, rgb, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject,
} from '@cantoo/pdf-lib';
import {
  PDFDict, PDFArray, PDFRef, PDFNumber, PDFName, PDFStream, PDFString, PDFHexString, N, PdfError,
  loadDoc, saveDoc, pageBox, pageRotation, textString, decodeText, pdfDate,
} from './lib.js';
import { hexToRgb } from '../model.js';
import { walkTree } from './outline.js';

const FONTS = {
  Helvetica: StandardFonts.Helvetica, HelveticaBold: StandardFonts.HelveticaBold,
  Times: StandardFonts.TimesRoman, TimesBold: StandardFonts.TimesRomanBold,
  Courier: StandardFonts.Courier, CourierBold: StandardFonts.CourierBold,
};

/** Map a point on the page as displayed (origin top-left, y down) to user space. */
export function displayToUser(box, rot, dx, dy) {
  const [x1, y1, x2, y2] = box;
  switch (rot) {
    case 90: return [x1 + dy, y1 + dx];
    case 180: return [x2 - dx, y1 + dy];
    case 270: return [x2 - dy, y2 - dx];
    default: return [x1 + dx, y2 - dy];
  }
}

export function displaySize(box, rot) {
  const w = box[2] - box[0]; const h = box[3] - box[1];
  return rot % 180 === 0 ? [w, h] : [h, w];
}

const sanitizer = (font) => {
  const chars = new Set(font.getCharacterSet());
  return (s) => Array.from(String(s)).map((ch) => (chars.has(ch.codePointAt(0)) ? ch : '?')).join('');
};

const pick = (doc, pages) => {
  const all = doc.getPages();
  const idx = pages || all.map((_, i) => i);
  for (const i of idx) if (!all[i]) throw new PdfError(`Page ${i + 1} does not exist.`, 'range');
  return [...new Set(idx)].map((i) => [i, all[i]]);
};

function unshareContents(page) {
  const raw = page.node.get(N('Contents'));
  if (!(raw instanceof PDFRef)) return;
  const target = page.doc.context.lookup(raw);
  if (target instanceof PDFArray) page.node.set(N('Contents'), page.doc.context.obj(target.asArray().slice()));
}

/** Move the stream pdf-lib just appended to the front so it paints underneath. */
function sendToBack(page) {
  const contents = page.node.lookup(N('Contents'));
  if (!(contents instanceof PDFArray) || contents.size() < 2) return;
  const last = contents.get(contents.size() - 1);
  contents.remove(contents.size() - 1);
  contents.insert(0, last);
  // Later drawing on this page object must start a new stream on top.
  page.contentStream = undefined;
  page.contentStreamRef = undefined;
}

/**
 * Text or image watermark.
 *  { text, font, size: number|'auto', color, opacity, angle (degrees, counter-clockwise as seen),
 *    image: { bytes, mime }, scale (image width as a fraction of the page width),
 *    pages: number[] | null, behind: boolean }
 */
export async function addWatermark(bytes, opts) {
  const { text = '', font: fontName = 'HelveticaBold', size = 'auto', color = '#808080', opacity = 0.3, angle = 45, image = null, scale = 0.5, pages = null, behind = false } = opts;
  if (!image && !String(text).trim()) throw new PdfError('Enter the watermark text.', 'input');
  const doc = await loadDoc(bytes);
  const font = image ? null : await doc.embedFont(FONTS[fontName] || FONTS.HelveticaBold);
  let img = null;
  if (image) {
    try { img = image.mime === 'image/jpeg' ? await doc.embedJpg(image.bytes) : await doc.embedPng(image.bytes); } catch (e) { throw new PdfError(`The watermark image could not be read: ${e?.message || e}`, 'image'); }
  }
  const clean = font ? sanitizer(font)(text) : '';
  const [r, g, b] = hexToRgb(color);
  for (const [, page] of pick(doc, pages)) {
    unshareContents(page);
    const box = pageBox(page.node);
    const rot = pageRotation(page.node);
    const [dw, dh] = displaySize(box, rot);
    const [cx, cy] = displayToUser(box, rot, dw / 2, dh / 2);
    const theta = ((angle + rot) * Math.PI) / 180;
    const d = [Math.cos(theta), Math.sin(theta)];
    const n = [-d[1], d[0]];
    if (img) {
      const w = dw * Math.min(Math.max(scale, 0.02), 2);
      const h = (w * img.height) / img.width;
      page.drawImage(img, { x: cx - (w / 2) * d[0] - (h / 2) * n[0], y: cy - (w / 2) * d[1] - (h / 2) * n[1], width: w, height: h, rotate: degrees(angle + rot), opacity });
    } else {
      let sz = size;
      if (sz === 'auto' || !(sz > 0)) {
        // Fill about 70% of the line the text runs along.
        const a = (angle * Math.PI) / 180;
        const run = Math.min(Math.abs(Math.cos(a)) > 1e-6 ? dw / Math.abs(Math.cos(a)) : Infinity, Math.abs(Math.sin(a)) > 1e-6 ? dh / Math.abs(Math.sin(a)) : Infinity);
        sz = Math.max(6, Math.min(300, (0.7 * run) / Math.max(font.widthOfTextAtSize(clean, 1), 0.01)));
      }
      const w = font.widthOfTextAtSize(clean, sz);
      const lift = sz * 0.35; // half the x-height, so the text is centred on its own middle
      page.drawText(clean, { x: cx - (w / 2) * d[0] - lift * n[0], y: cy - (w / 2) * d[1] - lift * n[1], size: sz, font, color: rgb(r, g, b), opacity, rotate: degrees(angle + rot) });
    }
    if (behind) sendToBack(page);
  }
  return saveDoc(doc);
}

/**
 * Headers, footers and page numbers.
 *  header/footer: { left, center, right } templates with {page} {total} {date} {file} {bates}
 *  bates: { prefix, digits, start }
 */
export async function addHeaderFooter(bytes, opts) {
  const { header = {}, footer = {}, font: fontName = 'Helvetica', size = 10, color = '#000000', margin = 36, pages = null, startNumber = 1, fileName = '', bates = null, date = new Date() } = opts;
  const slots = [['header', header], ['footer', footer]].flatMap(([where, t]) => ['left', 'center', 'right'].map((align) => ({ where, align, template: String(t?.[align] || '') }))).filter((s) => s.template.trim());
  if (!slots.length) throw new PdfError('Enter text for at least one header or footer position.', 'input');
  if (!(size >= 4 && size <= 72)) throw new PdfError('Font size must be between 4 and 72.', 'input');
  const doc = await loadDoc(bytes);
  const font = await doc.embedFont(FONTS[fontName] || FONTS.Helvetica);
  const clean = sanitizer(font);
  const [r, g, b] = hexToRgb(color);
  const targets = pick(doc, pages);
  const total = doc.getPageCount();
  const dateText = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  targets.forEach(([index, page], k) => {
    unshareContents(page);
    const box = pageBox(page.node);
    const rot = pageRotation(page.node);
    const [dw, dh] = displaySize(box, rot);
    const values = {
      page: String(index + startNumber), total: String(total + startNumber - 1), date: dateText, file: fileName,
      bates: bates ? `${bates.prefix || ''}${String((bates.start ?? 1) + k).padStart(bates.digits || 6, '0')}` : '',
    };
    for (const s of slots) {
      const str = clean(s.template.replace(/\{(page|total|date|file|bates)\}/g, (_, key) => values[key]));
      if (!str.trim()) continue;
      const w = font.widthOfTextAtSize(str, size);
      const dx = s.align === 'left' ? margin : s.align === 'right' ? dw - margin - w : (dw - w) / 2;
      const dy = s.where === 'header' ? margin + size * 0.75 : dh - margin; // baseline, measured from the displayed top
      const [x, y] = displayToUser(box, rot, dx, dy);
      page.drawText(str, { x, y, size, font, color: rgb(r, g, b), rotate: degrees(rot) });
    }
  });
  return saveDoc(doc);
}

/* ---------- metadata ---------- */

const INFO_KEYS = { title: 'Title', author: 'Author', subject: 'Subject', keywords: 'Keywords', creator: 'Creator', producer: 'Producer' };

export async function getMetadata(bytes) {
  const doc = await loadDoc(bytes);
  const info = doc.context.lookup(doc.context.trailerInfo.Info);
  const out = { pageCount: doc.getPageCount(), pdfVersion: doc.context.header.getVersionString() };
  for (const [k, key] of Object.entries(INFO_KEYS)) out[k] = info instanceof PDFDict ? decodeText(info.lookup(N(key))) || '' : '';
  for (const [k, key] of [['created', 'CreationDate'], ['modified', 'ModDate']]) out[k] = info instanceof PDFDict ? decodeText(info.lookup(N(key))) || '' : '';
  return out;
}

/** Set title/author/subject/keywords. Empty strings remove the entry. */
export async function setMetadata(bytes, values) {
  const doc = await loadDoc(bytes);
  const ctx = doc.context;
  let info = ctx.lookup(ctx.trailerInfo.Info);
  if (!(info instanceof PDFDict)) {
    info = ctx.obj({});
    ctx.trailerInfo.Info = ctx.register(info);
  }
  for (const [k, key] of Object.entries(INFO_KEYS)) {
    if (!(k in values)) continue;
    const v = String(values[k] ?? '').trim();
    if (v) info.set(N(key), textString(v)); else info.delete(N(key));
  }
  info.set(N('ModDate'), PDFString.of(pdfDate()));
  // An XMP packet would now contradict the Info dictionary (and many viewers
  // prefer it), so drop it; Info is the single source of truth afterwards.
  doc.catalog.delete(N('Metadata'));
  return saveDoc(doc, { touch: false });
}

/* ---------- flatten ---------- */

const HIDDEN = 2; const NO_VIEW = 32;

/**
 * Burn annotations and/or form fields into the page so they can no longer be
 * edited. Returns { bytes, flattened, skipped } (skipped = had no appearance).
 */
export async function flattenPdf(bytes, { forms = true, comments = true } = {}) {
  const doc = await loadDoc(bytes);
  const ctx = doc.context;
  let flattened = 0; let skipped = 0;
  const flatWidgets = new Set();
  if (forms) {
    // Fields whose appearance the viewer is expected to build need one first.
    const acro = doc.catalog.lookup(N('AcroForm'));
    if (acro instanceof PDFDict && acro.lookup(N('NeedAppearances')) && String(acro.lookup(N('NeedAppearances'))) === 'true') {
      try { doc.getForm().updateFieldAppearances(); } catch { /* fall back to whatever appearances exist */ }
    }
  }
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    const keep = [];
    const ops = [];
    for (const a of annots.asArray()) {
      const d = ctx.lookup(a);
      if (!(d instanceof PDFDict)) continue;
      const sub = d.lookup(N('Subtype'));
      const isWidget = sub === N('Widget');
      if (sub === N('Link') || (isWidget ? !forms : !comments)) { keep.push(a); continue; }
      if (sub === N('Popup')) continue; // popups only exist to show a comment's text
      const flagsObj = d.lookup(N('F'));
      const flags = flagsObj instanceof PDFNumber ? flagsObj.asNumber() : 0;
      if (flags & (HIDDEN | NO_VIEW)) { if (isWidget) flatWidgets.add(a); continue; }
      // Normal appearance; checkboxes and radios pick the state named by /AS.
      const apDict = d.lookup(N('AP'));
      let ap = apDict instanceof PDFDict ? apDict.get(N('N')) : undefined;
      let apObj = ctx.lookup(ap);
      if (apObj instanceof PDFDict && !(apObj instanceof PDFStream)) {
        const as = d.lookup(N('AS'));
        ap = as instanceof PDFName ? apObj.get(as) : undefined;
        apObj = ctx.lookup(ap);
        if (!apObj && isWidget) { flatWidgets.add(a); continue; } // unchecked box without an "Off" drawing
      }
      const rectObj = d.lookup(N('Rect'));
      const rect = rectObj instanceof PDFArray && rectObj.size() === 4 ? rectObj.asArray().map((n) => (ctx.lookup(n) instanceof PDFNumber ? ctx.lookup(n).asNumber() : NaN)) : null;
      if (!(apObj instanceof PDFStream) || !(ap instanceof PDFRef) || !rect || rect.some(Number.isNaN)) {
        if (isWidget && rect && (rect[0] === rect[2] || rect[1] === rect[3])) { flatWidgets.add(a); continue; } // invisible field
        skipped++; keep.push(a); continue;
      }
      const num = (o, i, def) => { const v = o instanceof PDFArray ? o.lookup(i) : null; return v instanceof PDFNumber ? v.asNumber() : def; };
      const bboxObj = apObj.dict.lookup(N('BBox'));
      const bb = [0, 1, 2, 3].map((i) => num(bboxObj, i, NaN));
      if (bb.some(Number.isNaN)) { skipped++; keep.push(a); continue; }
      const mObj = apObj.dict.lookup(N('Matrix'));
      const m = [1, 0, 0, 1, 0, 0].map((def, i) => num(mObj, i, def));
      // ISO 32000-1 12.5.5, algorithm 8.1: map the transformed BBox onto /Rect.
      const xs = []; const ys = [];
      for (const [x, y] of [[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]]]) {
        xs.push(m[0] * x + m[2] * y + m[4]); ys.push(m[1] * x + m[3] * y + m[5]);
      }
      const tx1 = Math.min(...xs); const tx2 = Math.max(...xs); const ty1 = Math.min(...ys); const ty2 = Math.max(...ys);
      const rx1 = Math.min(rect[0], rect[2]); const rx2 = Math.max(rect[0], rect[2]);
      const ry1 = Math.min(rect[1], rect[3]); const ry2 = Math.max(rect[1], rect[3]);
      if (tx2 - tx1 < 1e-6 || ty2 - ty1 < 1e-6) { if (isWidget) flatWidgets.add(a); continue; } // nothing to draw
      const sx = (rx2 - rx1) / (tx2 - tx1); const sy = (ry2 - ry1) / (ty2 - ty1);
      const name = page.node.newXObject('InSysFlat', ap);
      ops.push(pushGraphicsState(), concatTransformationMatrix(sx, 0, 0, sy, rx1 - tx1 * sx, ry1 - ty1 * sy), drawObject(name), popGraphicsState());
      if (isWidget) flatWidgets.add(a);
      flattened++;
    }
    if (ops.length) {
      unshareContents(page);
      page.pushOperators(...ops);
    }
    if (keep.length) page.node.set(N('Annots'), ctx.obj(keep)); else page.node.delete(N('Annots'));
  }
  if (forms) {
    // With every widget burned in, the interactive form is gone. If some could
    // not be flattened (kept above), leave the form definition in place.
    const remaining = doc.getPages().some((p) => {
      const an = p.node.lookup(N('Annots'));
      return an instanceof PDFArray && an.asArray().some((a) => { const d = ctx.lookup(a); return d instanceof PDFDict && d.lookup(N('Subtype')) === N('Widget'); });
    });
    if (!remaining) doc.catalog.delete(N('AcroForm'));
  }
  return { bytes: await saveDoc(doc), flattened, skipped };
}

/* ---------- hidden data ---------- */

/**
 * Remove information that is not visible on the pages.
 *  { metadata, attachments, scripts, thumbnails, privateData, comments }
 * Returns { bytes, removed: { ... counts } }.
 */
export async function removeHiddenData(bytes, opts = {}) {
  const { metadata = true, attachments = true, scripts = true, thumbnails = true, privateData = true } = opts;
  const doc = await loadDoc(bytes);
  const ctx = doc.context;
  const cat = doc.catalog;
  const removed = { metadata: 0, attachments: 0, scripts: 0, thumbnails: 0, privateData: 0 };
  if (metadata) {
    const info = ctx.lookup(ctx.trailerInfo.Info);
    if (info instanceof PDFDict) { removed.metadata += info.entries().length; delete ctx.trailerInfo.Info; }
    if (cat.get(N('Metadata')) !== undefined) { cat.delete(N('Metadata')); removed.metadata++; }
  }
  const names = cat.lookup(N('Names'));
  if (attachments) {
    if (names instanceof PDFDict && names.lookup(N('EmbeddedFiles')) instanceof PDFDict) {
      walkTree(ctx, names.lookup(N('EmbeddedFiles')), 'Names', () => { removed.attachments++; });
      names.delete(N('EmbeddedFiles'));
    }
    if (cat.get(N('Collection')) !== undefined) cat.delete(N('Collection'));
    if (cat.get(N('AF')) !== undefined) cat.delete(N('AF')); // associated-files list points at the same attachments
  }
  if (scripts) {
    if (names instanceof PDFDict && names.lookup(N('JavaScript')) instanceof PDFDict) {
      walkTree(ctx, names.lookup(N('JavaScript')), 'Names', () => { removed.scripts++; });
      names.delete(N('JavaScript'));
    }
    const open = cat.lookup(N('OpenAction'));
    if (open instanceof PDFDict && open.lookup(N('S')) === N('JavaScript')) { cat.delete(N('OpenAction')); removed.scripts++; }
    if (cat.get(N('AA')) !== undefined) { cat.delete(N('AA')); removed.scripts++; }
  }
  for (const page of doc.getPages()) {
    if (thumbnails && page.node.get(N('Thumb')) !== undefined) { page.node.delete(N('Thumb')); removed.thumbnails++; }
    if (privateData && page.node.get(N('PieceInfo')) !== undefined) { page.node.delete(N('PieceInfo')); removed.privateData++; }
    if (scripts && page.node.get(N('AA')) !== undefined) { page.node.delete(N('AA')); removed.scripts++; }
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    const keep = annots.asArray().filter((a) => {
      const d = ctx.lookup(a);
      if (!(d instanceof PDFDict)) return false;
      if (attachments && d.lookup(N('Subtype')) === N('FileAttachment')) { removed.attachments++; return false; }
      if (scripts) {
        const act = d.lookup(N('A'));
        if (act instanceof PDFDict && act.lookup(N('S')) === N('JavaScript')) { d.delete(N('A')); removed.scripts++; }
        if (d.get(N('AA')) !== undefined) { d.delete(N('AA')); removed.scripts++; }
      }
      return true;
    });
    if (keep.length !== annots.size()) { if (keep.length) page.node.set(N('Annots'), ctx.obj(keep)); else page.node.delete(N('Annots')); }
  }
  if (privateData && cat.get(N('PieceInfo')) !== undefined) { cat.delete(N('PieceInfo')); removed.privateData++; }
  if (names instanceof PDFDict && names.entries().length === 0) cat.delete(N('Names'));
  return { bytes: await saveDoc(doc, { touch: !metadata }), removed };
}
