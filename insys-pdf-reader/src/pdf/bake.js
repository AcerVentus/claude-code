// Writes editable objects into a PDF: comments become standard annotations
// (with appearance streams, so every viewer shows them the same way), while
// text, images and whiteout become page content.
import { StandardFonts, rgb, degrees, PDFDocument as Doc } from '@cantoo/pdf-lib';
import {
  PDFDict, PDFArray, PDFRef, PDFNumber, PDFString, PDFHexString, PDFName, N,
  pdfDate, textString, fmt, PdfError, loadDoc, saveDoc,
} from './lib.js';
import {
  ANNOT_TYPES, NOTE_SIZE, hexToRgb, objectBounds, boxAxes, boxCorners, arrowHead, smoothPath,
  textBaseline, sanitizeObject, TEXT_PAD,
} from '../model.js';

const PRIVATE_KEY = 'InSysObject'; // round-trip data so our own annotations stay editable
/** Comments and redaction marks are stored as annotations; everything else is drawn into the page. */
const isAnnotation = (o) => ANNOT_TYPES.has(o.type) || o.type === 'redact';
const K = 0.5522847498;

const FONT_KEYS = {
  Helvetica: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  Times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  Courier: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
};
export const fontKey = (o) => (FONT_KEYS[o.font] || FONT_KEYS.Helvetica)[(o.bold ? 1 : 0) + (o.italic ? 2 : 0)];

let metricsDoc = null;
const metricsFonts = new Map();
/** Standard-font metrics without touching a real document (used by the UI for layout). */
export async function standardFont(key) {
  if (!metricsFonts.has(key)) {
    if (!metricsDoc) metricsDoc = await Doc.create({ updateMetadata: false });
    const font = metricsDoc.embedStandardFont(StandardFonts[key]);
    metricsFonts.set(key, { font, chars: new Set(font.getCharacterSet()) });
  }
  return metricsFonts.get(key);
}

/** Load the metrics of every built-in font so the *Sync helpers below can be used. */
export async function warmFonts() {
  for (const keys of Object.values(FONT_KEYS)) for (const key of keys) await standardFont(key);
}

/** Synchronous layout of text in a built-in font (after warmFonts): { widths, encodable }. */
export function layoutSync(text, key, size) {
  const entry = metricsFonts.get(key);
  if (!entry) throw new Error('warmFonts() has not completed');
  let encodable = true;
  const widths = String(text).split('\n').map((line) => {
    const safe = Array.from(line.replace(/\t/g, '    ')).map((ch) => {
      if (entry.chars.has(ch.codePointAt(0))) return ch;
      encodable = false;
      return '?';
    }).join('');
    return entry.font.widthOfTextAtSize(safe, size);
  });
  return { widths, encodable };
}

/** True when every character can be written with the built-in PDF fonts. */
export async function isEncodable(text, key = 'Helvetica') {
  const { chars } = await standardFont(key);
  for (const ch of String(text).replace(/[\r\n\t]/g, '')) if (!chars.has(ch.codePointAt(0))) return false;
  return true;
}

/** Width in points of each line of `text` in a standard font. */
export async function measureLines(text, key, size) {
  const { font, chars } = await standardFont(key);
  return String(text).split('\n').map((line) => {
    const safe = Array.from(line.replace(/\t/g, '    ')).map((ch) => (chars.has(ch.codePointAt(0)) ? ch : '?')).join('');
    return font.widthOfTextAtSize(safe, size);
  });
}

const colorOps = (hex, stroke) => `${hexToRgb(hex).map(fmt).join(' ')} ${stroke ? 'RG' : 'rg'}`;
const pt = (p) => `${fmt(p[0])} ${fmt(p[1])}`;

function pathOps(flat) {
  let out = '';
  let cur = null;
  for (const s of smoothPath(flat)) {
    if (s.op === 'M') out += `${pt(s.p)} m\n`;
    else if (s.op === 'L') out += `${pt(s.p)} l\n`;
    else {
      const c1 = [cur[0] + (2 / 3) * (s.c[0] - cur[0]), cur[1] + (2 / 3) * (s.c[1] - cur[1])];
      const c2 = [s.p[0] + (2 / 3) * (s.c[0] - s.p[0]), s.p[1] + (2 / 3) * (s.c[1] - s.p[1])];
      out += `${pt(c1)} ${pt(c2)} ${pt(s.p)} c\n`;
    }
    cur = s.p;
  }
  return out;
}

function ellipseOps(x1, y1, x2, y2) {
  const cx = (x1 + x2) / 2; const cy = (y1 + y2) / 2;
  const rx = Math.abs(x2 - x1) / 2; const ry = Math.abs(y2 - y1) / 2;
  const ox = rx * K; const oy = ry * K;
  return `${fmt(cx + rx)} ${fmt(cy)} m\n`
    + `${fmt(cx + rx)} ${fmt(cy + oy)} ${fmt(cx + ox)} ${fmt(cy + ry)} ${fmt(cx)} ${fmt(cy + ry)} c\n`
    + `${fmt(cx - ox)} ${fmt(cy + ry)} ${fmt(cx - rx)} ${fmt(cy + oy)} ${fmt(cx - rx)} ${fmt(cy)} c\n`
    + `${fmt(cx - rx)} ${fmt(cy - oy)} ${fmt(cx - ox)} ${fmt(cy - ry)} ${fmt(cx)} ${fmt(cy - ry)} c\n`
    + `${fmt(cx + ox)} ${fmt(cy - ry)} ${fmt(cx + rx)} ${fmt(cy - oy)} ${fmt(cx + rx)} ${fmt(cy)} c\nh\n`;
}

/** Sticky-note icon drawn in a NOTE_SIZE square (y up). */
function noteIconOps(color) {
  const [r, g, b] = hexToRgb(color);
  const dark = [r, g, b].map((v) => fmt(v * 0.55)).join(' ');
  const s = NOTE_SIZE;
  return `0.8 w 1 j ${fmt(r)} ${fmt(g)} ${fmt(b)} rg ${dark} RG\n`
    + `1.5 ${s - 1.5} m ${s - 1.5} ${s - 1.5} l ${s - 1.5} 6 l 10 6 l 6 1.5 l 6 6 l 1.5 6 l h B\n`
    + `${dark} RG 1 w 5 ${s - 6} m ${s - 5} ${s - 6} l S 5 ${s - 10} m ${s - 5} ${s - 10} l S\n`;
}

function buildAnnotation(ctx, pageRef, o) {
  const bounds = objectBounds(o);
  const opacity = o.opacity ?? 1;
  const gs = {};
  let ops = '';
  let subtype;
  let matrix = null;
  let bbox = bounds;
  const extra = {};
  let color = o.color || '#000000';
  switch (o.type) {
    case 'highlight': {
      subtype = 'Highlight';
      gs.GS = { Type: 'ExtGState', BM: 'Multiply', ca: opacity, CA: opacity };
      ops = `/GS gs ${colorOps(color, false)}\n`;
      // Quad corner order: top-left, top-right, bottom-left, bottom-right.
      for (const q of o.quads) ops += `${fmt(q[0])} ${fmt(q[1])} m ${fmt(q[2])} ${fmt(q[3])} l ${fmt(q[6])} ${fmt(q[7])} l ${fmt(q[4])} ${fmt(q[5])} l h f\n`;
      break;
    }
    case 'underline': case 'strikeout': {
      subtype = o.type === 'underline' ? 'Underline' : 'StrikeOut';
      const t = o.type === 'underline' ? 0.08 : 0.4; // distance from the bottom edge, relative to line height
      if (opacity < 1) { gs.GS = { Type: 'ExtGState', ca: opacity, CA: opacity }; ops += '/GS gs\n'; }
      ops += `${colorOps(color, true)}\n`;
      for (const q of o.quads) {
        const hgt = Math.hypot(q[0] - q[4], q[1] - q[5]);
        const a = [q[4] + t * (q[0] - q[4]), q[5] + t * (q[1] - q[5])];
        const b = [q[6] + t * (q[2] - q[6]), q[7] + t * (q[3] - q[7])];
        ops += `${fmt(Math.max(0.5, hgt * 0.07))} w ${pt(a)} m ${pt(b)} l S\n`;
      }
      break;
    }
    case 'ink': {
      subtype = 'Ink';
      if (opacity < 1) { gs.GS = { Type: 'ExtGState', ca: opacity, CA: opacity }; ops += '/GS gs\n'; }
      ops += `${fmt(o.width)} w 1 J 1 j ${colorOps(color, true)}\n`;
      for (const p of o.paths) ops += `${pathOps(p)}S\n`;
      extra.InkList = o.paths.map((p) => p.slice());
      extra.BS = { W: o.width, S: 'S' };
      break;
    }
    case 'rect': case 'ellipse': {
      subtype = o.type === 'rect' ? 'Square' : 'Circle';
      const x1 = Math.min(o.x1, o.x2); const y1 = Math.min(o.y1, o.y2);
      const x2 = Math.max(o.x1, o.x2); const y2 = Math.max(o.y1, o.y2);
      if (opacity < 1) { gs.GS = { Type: 'ExtGState', ca: opacity, CA: opacity }; ops += '/GS gs\n'; }
      ops += `${fmt(o.width)} w ${colorOps(color, true)}\n`;
      if (o.fill) ops += `${colorOps(o.fill, false)}\n`;
      ops += o.type === 'rect' ? `${fmt(x1)} ${fmt(y1)} ${fmt(x2 - x1)} ${fmt(y2 - y1)} re\n` : ellipseOps(x1, y1, x2, y2);
      ops += o.fill ? 'B\n' : 'S\n';
      extra.BS = { W: o.width, S: 'S' };
      const rd = o.width / 2;
      extra.RD = [rd, rd, rd, rd];
      if (o.fill) extra.IC = hexToRgb(o.fill);
      break;
    }
    case 'line': case 'arrow': {
      subtype = 'Line';
      if (opacity < 1) { gs.GS = { Type: 'ExtGState', ca: opacity, CA: opacity }; ops += '/GS gs\n'; }
      ops += `${fmt(o.width)} w 1 J 1 j ${colorOps(color, true)}\n${fmt(o.x1)} ${fmt(o.y1)} m ${fmt(o.x2)} ${fmt(o.y2)} l S\n`;
      if (o.type === 'arrow') {
        const [a, b] = arrowHead(o);
        ops += `${pt(a)} m ${fmt(o.x2)} ${fmt(o.y2)} l ${pt(b)} l S\n`;
      }
      extra.L = [o.x1, o.y1, o.x2, o.y2];
      extra.LE = ['None', o.type === 'arrow' ? 'OpenArrow' : 'None'];
      extra.BS = { W: o.width, S: 'S' };
      break;
    }
    case 'note': {
      subtype = 'Text';
      ops = noteIconOps(color);
      bbox = [0, 0, NOTE_SIZE, NOTE_SIZE];
      const { u } = boxAxes(o.rot);
      matrix = [u[0], u[1], -u[1], u[0], 0, 0];
      extra.Name = 'Comment';
      extra.Open = false;
      break;
    }
    case 'redact': {
      // A standard redaction annotation: a mark that says what is to be removed.
      // Nothing is removed until the redactions are applied.
      subtype = 'Redact';
      color = '#d00000';
      const [x1, y1, x2, y2] = bounds;
      gs.GS = { Type: 'ExtGState', ca: 0.35 };
      ops = `q /GS gs 0 g ${fmt(x1)} ${fmt(y1)} ${fmt(x2 - x1)} ${fmt(y2 - y1)} re f Q\n`
        + `1.2 w ${colorOps(color, true)}\n${fmt(x1 + 0.6)} ${fmt(y1 + 0.6)} ${fmt(Math.max(0, x2 - x1 - 1.2))} ${fmt(Math.max(0, y2 - y1 - 1.2))} re S\n`;
      extra.IC = [0, 0, 0];
      extra.QuadPoints = [x1, y2, x2, y2, x1, y1, x2, y1];
      break;
    }
    default:
      throw new PdfError(`Unknown annotation type "${o.type}".`, 'bake');
  }

  const resources = Object.keys(gs).length ? { ExtGState: gs } : {};
  const apDict = { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: bbox, Resources: resources };
  if (matrix) apDict.Matrix = matrix;
  const ap = ctx.register(ctx.flateStream(ops, apDict));

  const now = pdfDate(new Date());
  const dict = ctx.obj({
    Type: 'Annot', Subtype: subtype, Rect: bounds, F: 4, P: pageRef,
    C: hexToRgb(color), AP: { N: ap }, ...extra,
  });
  if (opacity < 1 || o.type === 'highlight') dict.set(N('CA'), PDFNumber.of(opacity));
  dict.set(N('NM'), PDFString.of(o.id));
  dict.set(N('M'), PDFString.of(o.modified ? pdfDate(new Date(o.modified)) : now));
  dict.set(N('CreationDate'), PDFString.of(o.created ? pdfDate(new Date(o.created)) : now));
  if (o.author) dict.set(N('T'), textString(o.author));
  if (o.comment) dict.set(N('Contents'), textString(o.comment));
  if (o.quads) {
    dict.set(N('QuadPoints'), ctx.obj(o.quads.flat()));
  }
  dict.set(N(PRIVATE_KEY), PDFHexString.fromText(JSON.stringify(o)));
  return ctx.register(dict);
}

/** Give the page its own /Contents list so drawing on it can never show up on another page. */
function unshareContents(page) {
  const raw = page.node.get(N('Contents'));
  if (!(raw instanceof PDFRef)) return;
  const target = page.doc.context.lookup(raw);
  if (target instanceof PDFArray) page.node.set(N('Contents'), page.doc.context.obj(target.asArray().slice()));
}

/**
 * Write objects into `doc`.
 *   pageObjects: array (one entry per page) of object lists
 *   assets: Map id -> { bytes: Uint8Array, mime }
 *   rasters: Map objectId -> { bytes (PNG), w, h } for text the built-in fonts cannot encode
 */
export async function bakeObjects(doc, pageObjects, { assets = new Map(), rasters = new Map() } = {}) {
  const ctx = doc.context;
  const pages = doc.getPages();
  const fonts = new Map();
  const images = new Map();
  const getFont = async (key) => {
    if (!fonts.has(key)) fonts.set(key, await doc.embedFont(StandardFonts[key]));
    return fonts.get(key);
  };
  const getImage = async (id, src) => {
    if (!images.has(id)) {
      if (!src) throw new PdfError('An image used on a page is missing.', 'bake');
      try {
        images.set(id, src.mime === 'image/jpeg' ? await doc.embedJpg(src.bytes) : await doc.embedPng(src.bytes));
      } catch (e) {
        throw new PdfError(`An image could not be embedded: ${e?.message || e}`, 'bake');
      }
    }
    return images.get(id);
  };
  const drawBoxImage = (page, img, o) => {
    const c = boxCorners(o);
    page.drawImage(img, { x: c[3][0], y: c[3][1], width: o.w, height: o.h, rotate: degrees(o.rot || 0), opacity: o.opacity ?? 1 });
  };

  for (let i = 0; i < pageObjects.length; i++) {
    const list = pageObjects[i] || [];
    if (!list.length) continue;
    const page = pages[i];
    if (!page) throw new PdfError(`Page ${i + 1} no longer exists.`, 'bake');
    const content = list.filter((o) => !isAnnotation(o));
    if (content.length) unshareContents(page);
    for (const o of content) {
      if (o.type === 'whiteout') {
        const [x1, y1, x2, y2] = objectBounds(o);
        const [r, g, b] = hexToRgb(o.color || '#ffffff');
        page.drawRectangle({ x: x1, y: y1, width: x2 - x1, height: y2 - y1, color: rgb(r, g, b), borderWidth: 0 });
      } else if (o.type === 'image') {
        drawBoxImage(page, await getImage(o.asset, assets.get(o.asset)), o);
      } else if (o.type === 'text') {
        const raster = rasters.get(o.id);
        if (raster) {
          drawBoxImage(page, await getImage(`raster:${o.id}`, { bytes: raster.bytes, mime: 'image/png' }), o);
          continue;
        }
        const font = await getFont(fontKey(o));
        const chars = new Set(font.getCharacterSet());
        const { u, v } = boxAxes(o.rot);
        const [r, g, b] = hexToRgb(o.color || '#000000');
        o.text.split('\n').forEach((line, n) => {
          const safe = Array.from(line.replace(/\t/g, '    ')).map((ch) => (chars.has(ch.codePointAt(0)) ? ch : '?')).join('');
          if (!safe.trim()) return;
          const a = TEXT_PAD; const d = textBaseline(n, o.size);
          page.drawText(safe, {
            x: o.x + a * u[0] + d * v[0], y: o.y + a * u[1] + d * v[1],
            size: o.size, font, color: rgb(r, g, b), rotate: degrees(o.rot || 0), opacity: o.opacity ?? 1,
          });
        });
      }
    }
    const annots = list.filter(isAnnotation);
    if (annots.length) {
      const existing = page.node.lookup(N('Annots'));
      const refs = existing instanceof PDFArray ? existing.asArray().slice() : [];
      for (const o of annots) refs.push(buildAnnotation(ctx, page.ref, o));
      page.node.set(N('Annots'), ctx.obj(refs));
    }
  }
}

/**
 * Pull this app's own annotations back out of a document as editable objects.
 * Returns { pageObjects, changed }. Annotations another program has moved or
 * resized since are left alone (they stay regular, non-editable comments).
 */
export function extractObjects(doc) {
  const ctx = doc.context;
  const pageObjects = [];
  let changed = false;
  const ids = new Set();
  for (const page of doc.getPages()) {
    const out = [];
    pageObjects.push(out);
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    const keep = [];
    for (const a of annots.asArray()) {
      const d = ctx.lookup(a);
      const payload = d instanceof PDFDict ? d.lookup(N(PRIVATE_KEY)) : null;
      let obj = null;
      if (payload instanceof PDFHexString || payload instanceof PDFString) {
        try { obj = sanitizeObject(JSON.parse(payload.decodeText())); } catch { obj = null; }
      }
      if (obj && !isAnnotation(obj)) obj = null;
      if (obj && (obj.type === 'redact') !== (d.lookup(N('Subtype')) === N('Redact'))) obj = null;
      if (obj) {
        const rect = d.lookup(N('Rect'));
        const want = objectBounds(obj);
        const have = rect instanceof PDFArray && rect.size() === 4 ? rect.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN)) : null;
        const norm = have && [Math.min(have[0], have[2]), Math.min(have[1], have[3]), Math.max(have[0], have[2]), Math.max(have[1], have[3])];
        if (!norm || norm.some((n, k) => !(Math.abs(n - want[k]) < 0.5))) obj = null;
      }
      if (!obj) { keep.push(a); continue; }
      // The comment text may have been edited elsewhere; the file wins.
      const contents = d.lookup(N('Contents'));
      if (contents instanceof PDFString || contents instanceof PDFHexString) obj.comment = contents.decodeText();
      else delete obj.comment;
      if (ids.has(obj.id)) obj.id = `${obj.id}-${ids.size}`;
      ids.add(obj.id);
      out.push(obj);
      changed = true;
    }
    if (keep.length !== annots.size()) {
      if (keep.length) page.node.set(N('Annots'), ctx.obj(keep)); else page.node.delete(N('Annots'));
    }
  }
  return { pageObjects, changed };
}

/** Split a file into base bytes (without our annotations) plus editable objects. */
export async function importEditable(bytes) {
  const doc = await loadDoc(bytes);
  const { pageObjects, changed } = extractObjects(doc);
  if (!changed) return { bytes, pageObjects };
  return { bytes: await saveDoc(doc, { touch: false }), pageObjects };
}

/** Remove annotations by object number: targets = [{ page, num }]. */
export async function removeAnnotations(bytes, targets) {
  const doc = await loadDoc(bytes);
  const ctx = doc.context;
  const pages = doc.getPages();
  for (const page of pages) {
    const idx = pages.indexOf(page);
    const nums = new Set(targets.filter((t) => t.page === idx).map((t) => t.num));
    if (!nums.size) continue;
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    const gone = new Set();
    for (const a of annots.asArray()) {
      if (a instanceof PDFRef && nums.has(a.objectNumber)) {
        gone.add(a);
        const d = ctx.lookup(a);
        const popup = d instanceof PDFDict ? d.get(N('Popup')) : null;
        if (popup instanceof PDFRef) gone.add(popup);
      }
    }
    // Replies to a removed comment go with it.
    let grew = true;
    while (grew) {
      grew = false;
      for (const a of annots.asArray()) {
        if (!(a instanceof PDFRef) || gone.has(a)) continue;
        const d = ctx.lookup(a);
        if (!(d instanceof PDFDict)) continue;
        const irt = d.get(N('IRT')); const parent = d.get(N('Parent'));
        if ((irt instanceof PDFRef && gone.has(irt)) || (d.lookup(N('Subtype')) === N('Popup') && parent instanceof PDFRef && gone.has(parent))) { gone.add(a); grew = true; }
      }
    }
    const keep = annots.asArray().filter((a) => !gone.has(a));
    if (keep.length) page.node.set(N('Annots'), ctx.obj(keep)); else page.node.delete(N('Annots'));
  }
  return saveDoc(doc);
}
