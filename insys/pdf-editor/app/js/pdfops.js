// Everything that changes PDF bytes: page operations, drawing the user's
// edits into pages, comments, watermarks, metadata. Built on pdf-lib.
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream, PDFInvalidObject, PDFString, PDFHexString, PDFNumber, PDFPageTree,
  StandardFonts, rgb, degrees,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, setGraphicsState,
  moveTo, lineTo, appendBezierCurve, closePath, stroke, fill, fillAndStroke, rectangle,
  setLineWidth, setLineCap, setLineJoin, setStrokingColor, setFillingColor,
  beginText, endText, setFontAndSize, setTextMatrix, showText, drawObject,
} from '../vendor/pdf-lib.esm.min.js';

import { LINE_HEIGHT, cssFont, baselineOf, textContext, isStandard, fontFile, screenReady, needsShaping } from './fonts.js';
import * as layer from './layer.js';

export { PDFDocument };

// ---- shared geometry and text metrics (also used by the on-screen layer) -----
export { LINE_HEIGHT, cssFont, baselineOf };
const STD = {
  sans: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  serif: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  mono: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
};

export function measureText(o) {
  const ctx = textContext();
  ctx.font = cssFont(o, 100);
  const lines = String(o.text || '').split('\n');
  let w = 0;
  for (const line of lines) w = Math.max(w, ctx.measureText(line).width * o.size / 100);
  return { w: Math.max(w, o.size * 0.3), h: lines.length * o.size * LINE_HEIGHT, lines };
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [0, 0, 0];
}
const color = (hex) => rgb(...hexToRgb(hex));

/** Smooth path through freehand points: a list of ['M',x,y] | ['L',x,y] | ['Q',cx,cy,x,y]. */
export function inkPath(pts) {
  if (!pts.length) return [];
  const out = [['M', pts[0][0], pts[0][1]]];
  if (pts.length === 1) { out.push(['L', pts[0][0] + 0.01, pts[0][1] + 0.01]); return out; }
  if (pts.length === 2) { out.push(['L', pts[1][0], pts[1][1]]); return out; }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    out.push(['Q', pts[i][0], pts[i][1], mx, my]);
  }
  const last = pts[pts.length - 1];
  out.push(['L', last[0], last[1]]);
  return out;
}

/** Arrow geometry shared by screen and PDF: where the shaft ends and the head's corners. */
export function arrowGeom(o) {
  const ang = Math.atan2(o.y2 - o.y1, o.x2 - o.x1);
  const len = Math.hypot(o.x2 - o.x1, o.y2 - o.y1);
  const s = Math.min(Math.max(8, o.width * 4), Math.max(len, 1));
  const a = 0.42;
  return {
    shaftEnd: [o.x2 - Math.cos(ang) * s * 0.8, o.y2 - Math.sin(ang) * s * 0.8],
    head: [[o.x2, o.y2], [o.x2 - s * Math.cos(ang - a), o.y2 - s * Math.sin(ang - a)], [o.x2 - s * Math.cos(ang + a), o.y2 - s * Math.sin(ang + a)]],
  };
}

/**
 * How a page is shown: the visible box, its rotation, and the matrix that
 * takes "view" coordinates (points, origin top-left, y down, as on screen at
 * 100%) to the PDF's own coordinates.
 */
export function viewGeom(page) {
  const norm = (b) => { const x0 = Math.min(b.x, b.x + b.width), x1 = Math.max(b.x, b.x + b.width), y0 = Math.min(b.y, b.y + b.height), y1 = Math.max(b.y, b.y + b.height); return [x0, y0, x1, y1]; };
  const media = norm(page.getMediaBox());
  let box = media;
  try {
    const crop = norm(page.getCropBox());
    const ix = [Math.max(crop[0], media[0]), Math.max(crop[1], media[1]), Math.min(crop[2], media[2]), Math.min(crop[3], media[3])];
    if (ix[2] - ix[0] > 0 && ix[3] - ix[1] > 0) box = ix;
  } catch { /* no usable crop box */ }
  const [x0, y0, x1, y1] = box;
  const R = ((Math.round(page.getRotation().angle / 90) * 90) % 360 + 360) % 360;
  const bw = x1 - x0, bh = y1 - y0;
  if (R === 90) return { M: [0, 1, 1, 0, x0, y0], W: bh, H: bw, R, box };
  if (R === 180) return { M: [-1, 0, 0, 1, x1, y0], W: bw, H: bh, R, box };
  if (R === 270) return { M: [0, -1, -1, 0, x1, y1], W: bh, H: bw, R, box };
  return { M: [1, 0, 0, -1, x0, y1], W: bw, H: bh, R, box };
}
const applyM = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];

// ---- loading and saving -------------------------------------------------------
const latin1 = (u8) => new TextDecoder('latin1').decode(u8);

/**
 * Does the file itself say it is protected? Read from the last trailer, the one place that
 * decides it. When that cannot be worked out the answer is yes, the careful one.
 */
function trailerNamesProtection(bytes) {
  try {
    const tail = latin1(bytes.subarray(Math.max(0, bytes.length - 2048)));
    const m = /startxref\s+(\d+)\s*%%EOF\s*$/.exec(tail);
    if (!m) return true;
    const at = Number(m[1]);
    if (!(at > 0 && at < bytes.length)) return true;
    const rest = latin1(bytes.subarray(at, Math.min(bytes.length, at + 65536)));
    let dict;
    if (/^\s*xref\b/.test(rest)) { // a classic table: its dictionary follows it
      const whole = latin1(bytes.subarray(at));
      const t = whole.lastIndexOf('trailer');
      if (t < 0) return true;
      dict = whole.slice(t, whole.indexOf('startxref', t));
    } else if (/^\s*\d+\s+\d+\s+obj\b/.test(rest)) { // a table kept in a stream: the stream's dictionary
      const e = rest.indexOf('stream');
      if (e < 0) return true;
      dict = rest.slice(0, e);
    } else return true;
    return /\/Encrypt\b/.test(dict);
  } catch { return true; }
}

const looksLikeProtection = (o) => o instanceof PDFDict && o.get(PDFName.of('Filter')) === PDFName.of('Standard') && o.has(PDFName.of('O')) && o.has(PDFName.of('U')) && o.has(PDFName.of('P'));
/** The old file's own table of contents, which the PDF library sometimes carries along as if it were content. */
const isOldTable = (o) => (o instanceof PDFInvalidObject && /\/Type\s*\/XRef\b/.test(latin1(o.data.subarray(0, 4096))))
  || (o instanceof PDFRawStream && o.dict.get(PDFName.of('Type')) === PDFName.of('XRef'));

/**
 * Clear out what must not travel from the file that was read into the file that will be written.
 *
 * When the PDF library opens a protected file with its password, it keeps two things from the old
 * file as if they were content: the record of the protection, and the old file's table of contents
 * (which names that record). Written out again, they make the next reader take the new file for a
 * protected one, or point it at a protection record that no longer exists: the file can then no
 * longer be changed here, and other software refuses it. The protection record also holds a check
 * value for the old password, which has no business staying in a file whose password was removed.
 */
function tidyAfterLoad(doc) {
  const ctx = doc.context;
  if (!doc.isEncrypted) delete ctx.trailerInfo.Encrypt;
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (isOldTable(o) || (!doc.isEncrypted && looksLikeProtection(o))) ctx.delete(ref);
  }
}

export async function load(bytes, password) {
  const opts = { updateMetadata: false, throwOnInvalidObject: false };
  let doc;
  if (password != null) doc = await PDFDocument.load(bytes, { ...opts, password });
  else {
    try {
      doc = await PDFDocument.load(bytes, opts);
    } catch (err) {
      if (!/encrypt|password/i.test(String(err && (err.name + err.message)))) throw err;
      if (!trailerNamesProtection(bytes)) {
        // Not protected at all: an earlier version of this app left an old protection record behind.
        doc = await PDFDocument.load(bytes, { ...opts, ignoreEncryption: true });
        doc.isEncrypted = false;
      } else {
        // Files with only an "owner" password open with an empty user password.
        doc = await PDFDocument.load(bytes, { ...opts, password: '' });
      }
    }
  }
  tidyAfterLoad(doc);
  return doc;
}

export async function save(doc, { security = null, objectStreams = true } = {}) {
  doc.setModificationDate(new Date());
  if (security && (security.userPassword || security.ownerPassword)) {
    doc.encrypt({
      userPassword: security.userPassword || '',
      ownerPassword: security.ownerPassword || security.userPassword,
      permissions: security.permissions || { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true },
    });
  }
  return doc.save({ useObjectStreams: objectStreams, updateFieldAppearances: false });
}

/** Load, change, save. The result is never encrypted; passwords are applied at the final save. */
async function edit(bytes, password, fn) {
  const doc = await load(bytes, password);
  await fn(doc);
  return save(doc);
}

/** Remove every object that can no longer be reached, so deleted pages really leave the file. */
export function collectGarbage(doc, blocked = new Set()) {
  const ctx = doc.context;
  const seen = layer.reach(ctx, ['Root', 'Info', 'Encrypt'].map((k) => ctx.trailerInfo[k]), blocked);
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.objectNumber)) { ctx.delete(ref); removed++; }
  }
  return removed;
}

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
function inlineInherited(page) {
  for (const k of INHERITED) {
    const key = PDFName.of(k);
    if (page.node.has(key)) continue;
    const v = page.node.getInheritableAttribute(key);
    if (v) page.node.set(key, v);
  }
}

/** Keep only the pages in `order` (indices into the current pages), in that order. */
export function reorderInPlace(doc, order) {
  const pages = doc.getPages();
  if (new Set(order).size !== order.length) throw new Error('A page cannot appear twice.');
  if (!order.length) throw new Error('A document needs at least one page.');
  pages.forEach(inlineInherited);
  const keep = order.map((i) => pages[i]);
  const dropped = new Set(pages.filter((_, i) => !order.includes(i)).map((p) => p.ref.objectNumber));
  // Build a new, flat page list. (Moving pages around inside an existing nested page tree is fragile.)
  const ctx = doc.context;
  const tree = PDFPageTree.withContext(ctx);
  const treeRef = ctx.register(tree);
  for (const p of keep) { tree.pushLeafNode(p.ref); p.node.setParent(treeRef); }
  doc.catalog.set(PDFName.of('Pages'), treeRef);
  collectGarbage(doc, dropped);
}

export const reorderPages = (bytes, pw, order) => edit(bytes, pw, (doc) => reorderInPlace(doc, order));

export const rotatePages = (bytes, pw, indices, delta) => edit(bytes, pw, (doc) => {
  for (const i of indices) {
    const page = doc.getPage(i);
    page.setRotation(degrees(((page.getRotation().angle + delta) % 360 + 360) % 360));
  }
});

export function imageKind(data) {
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpg';
  if (data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46) return 'pdf';
  return null;
}

async function addSource(doc, at, src) {
  const kind = imageKind(src.data);
  if (kind === 'pdf') {
    let other;
    try { other = await load(src.data, src.password); } catch (err) {
      throw new Error(/encrypt|password/i.test(String(err.message)) ? `"${src.name}" is protected with a password. Open it, remove the password, save it, and then insert it.` : `"${src.name}" could not be read as a PDF.`);
    }
    const pages = await doc.copyPages(other, other.getPageIndices());
    pages.forEach((p, i) => doc.insertPage(at + i, p));
    return pages.length;
  }
  if (kind === 'png' || kind === 'jpg') {
    const img = kind === 'png' ? await doc.embedPng(src.data) : await doc.embedJpg(src.data);
    // Treat image pixels as 96 per inch, and keep within what PDF viewers accept.
    let w = img.width * 0.75, h = img.height * 0.75;
    const k = Math.min(1, 3600 / Math.max(w, h));
    w *= k; h *= k;
    const page = doc.insertPage(at, [w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
    return 1;
  }
  throw new Error(`"${src.name}" is not a PDF, PNG or JPEG file.`);
}

/** Insert pages from other PDFs or images, before page index `at`. Returns { bytes, added }. */
export async function insertSources(bytes, pw, at, sources) {
  let added = 0;
  const out = await edit(bytes, pw, async (doc) => {
    for (const src of sources) added += await addSource(doc, at + added, src);
  });
  return { bytes: out, added };
}

export async function createFromSources(sources) {
  const doc = await PDFDocument.create();
  let at = 0;
  for (const src of sources) at += await addSource(doc, at, src);
  doc.setProducer('InSys PDF Editor');
  doc.setCreator('InSys PDF Editor');
  return save(doc);
}

export const insertBlank = (bytes, pw, at, size) => edit(bytes, pw, (doc) => { doc.insertPage(at, size); });

/** Turn filled-in form fields into ordinary page content. Returns null when there are no fields. */
export async function flattenForms(bytes, pw) {
  const doc = await load(bytes, pw);
  const form = doc.getForm();
  if (!form.getFields().length) return null;
  form.flatten({ updateFieldAppearances: false });
  return save(doc);
}

export const setMetadata = (bytes, pw, meta) => edit(bytes, pw, (doc) => {
  if (meta.title != null) doc.setTitle(meta.title);
  if (meta.author != null) doc.setAuthor(meta.author);
  if (meta.subject != null) doc.setSubject(meta.subject);
  if (meta.keywords != null) doc.setKeywords(meta.keywords.split(/[,;]/).map((s) => s.trim()).filter(Boolean));
});

// ---- drawing helpers ------------------------------------------------------------
// Joined letters and pair spacing are off, to match the screen.
const FONT_FEATURES = { liga: false, clig: false, kern: false };
/** A font that cannot be cut down to the letters used goes in whole, unless it is bigger than this. */
const WHOLE_FONT_LIMIT = 4 * 1024 * 1024;

/**
 * Can this font file be written into a PDF with this text? pdf-lib only finds out when the whole
 * document is saved, and one font it cannot write then stops the save. So the same work is done
 * here first, in a scratch document, where a failure costs nothing.
 */
async function fontWrites(bytes, subset, text) {
  try {
    const scratch = await PDFDocument.create();
    scratch.registerFontkit(globalThis.fontkit);
    const font = await scratch.embedFont(bytes, { subset, features: FONT_FEATURES });
    font.encodeText(text || ' ');
    await font.embed();
    return true;
  } catch (err) {
    console.warn('A font could not be stored in the PDF; trying another way.', err);
    return false;
  }
}

class Painter {
  /** `plain`: store no font files at all; text in any font but the three standard ones becomes a picture. */
  constructor(doc, { plain = false } = {}) { this.doc = doc; this.plain = plain; this.fonts = new Map(); this.images = new Map(); this.pictured = new Set(); this.kept = new Map(); }

  /**
   * Get every font file the objects need ready before anything is drawn, each proven to write with
   * the letters it will be used for. A font that cannot be cut down to those letters goes in whole;
   * one that cannot go in at all is left out, and its text is saved as a picture.
   */
  async prepare(objsByPage) {
    if (this.plain) return;
    const need = new Map(); // font file key -> { file, text }
    for (const objs of objsByPage) {
      for (const o of objs || []) {
        if (o.type !== 'text' || isStandard(o.font)) continue;
        const file = await fontFile(o).catch(() => null);
        if (!file) continue;
        if (!need.has(file.key)) need.set(file.key, { file, text: '' });
        need.get(file.key).text += String(o.text || '').replace(/[\t\r\n]/g, ' ');
      }
    }
    for (const [key, { file, text }] of need) {
      let font = null;
      const ways = [...(file.subset ? [true] : []), ...(file.bytes.length <= WHOLE_FONT_LIMIT ? [false] : [])];
      for (const subset of ways) {
        if (!(await fontWrites(file.bytes, subset, text))) continue;
        try {
          this.doc.registerFontkit(globalThis.fontkit);
          font = await this.doc.embedFont(file.bytes, { subset, features: FONT_FEATURES });
          font.insysChars = new Set(font.getCharacterSet());
        } catch { font = null; }
        if (font) break;
      }
      this.fonts.set(key, font);
    }
  }

  /** The PDF font for a piece of text, or null when its font cannot go into a PDF (it is then saved as a picture). */
  async font(o) {
    if (isStandard(o.font)) {
      const name = (STD[o.font] || STD.sans)[(o.bold ? 1 : 0) + (o.italic ? 2 : 0)];
      if (!this.fonts.has(name)) this.fonts.set(name, await this.doc.embedFont(StandardFonts[name]));
      return this.fonts.get(name);
    }
    if (this.plain) return null;
    const file = await fontFile(o).catch(() => null);
    return (file && this.fonts.get(file.key)) || null;
  }

  /** The image object for a picture. One the file already holds from an earlier save is used as it is. */
  async image(asset) {
    if (!this.images.has(asset.id) && this.kept.has(asset.id)) this.images.set(asset.id, { ref: this.kept.get(asset.id) });
    if (!this.images.has(asset.id)) {
      let img;
      try {
        img = imageKind(asset.bytes) === 'jpg' ? await this.doc.embedJpg(asset.bytes) : await this.doc.embedPng(asset.bytes);
      } catch (err) {
        // A picture the screen can show but the PDF writer cannot read as it is: draw it again and store that.
        console.warn('A picture could not be stored as it is; storing a redrawn copy.', err);
        const bmp = await createImageBitmap(new Blob([asset.bytes]));
        const canvas = new OffscreenCanvas(bmp.width, bmp.height);
        canvas.getContext('2d').drawImage(bmp, 0, 0);
        bmp.close();
        img = await this.doc.embedPng(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()));
      }
      this.images.set(asset.id, img);
    }
    return this.images.get(asset.id);
  }

  gs(res, opacity, extra = {}) {
    return res.newExtGState('GS', this.doc.context.obj({ Type: 'ExtGState', ca: opacity, CA: opacity, ...extra }));
  }
}

function pathOps(cmds) {
  const ops = [];
  let cx = 0, cy = 0;
  for (const c of cmds) {
    if (c[0] === 'M') { ops.push(moveTo(c[1], c[2])); cx = c[1]; cy = c[2]; }
    else if (c[0] === 'L') { ops.push(lineTo(c[1], c[2])); cx = c[1]; cy = c[2]; }
    else if (c[0] === 'Q') {
      const [, qx, qy, x, y] = c;
      ops.push(appendBezierCurve(cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y));
      cx = x; cy = y;
    }
  }
  return ops;
}

function ellipseOps(x, y, w, h) {
  const k = 0.5522847498, rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry;
  return [
    moveTo(cx + rx, cy),
    appendBezierCurve(cx + rx, cy + k * ry, cx + k * rx, cy + ry, cx, cy + ry),
    appendBezierCurve(cx - k * rx, cy + ry, cx - rx, cy + k * ry, cx - rx, cy),
    appendBezierCurve(cx - rx, cy - k * ry, cx - k * rx, cy - ry, cx, cy - ry),
    appendBezierCurve(cx + k * rx, cy - ry, cx + rx, cy - k * ry, cx + rx, cy),
    closePath(),
  ];
}

/** Matrix for a clockwise turn of `deg` about (cx, cy), in view (y down) coordinates. */
function rotAbout(deg, cx, cy) {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return [c, s, -s, c, cx - cx * c + cy * s, cy - cx * s - cy * c];
}

/** Text that the built-in PDF fonts cannot show is drawn as a sharp picture instead. */
async function rasterText(o, m) {
  const pad = o.size * 0.25;
  // Four times the size for sharpness, less for a very large block of text: a canvas has a largest size.
  const scale = Math.max(0.25, Math.min(4, 8000 / Math.max(m.w + pad * 2, m.h + pad * 2, 1)));
  const canvas = new OffscreenCanvas(Math.max(1, Math.ceil((m.w + pad * 2) * scale)), Math.max(1, Math.ceil((m.h + pad * 2) * scale)));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.font = cssFont(o);
  try { ctx.fontKerning = 'none'; } catch { /* older engines */ }
  ctx.fillStyle = o.color || '#000000';
  ctx.textBaseline = 'alphabetic';
  m.lines.forEach((line, i) => ctx.fillText(line, pad, pad + i * o.size * LINE_HEIGHT + o.size * baselineOf(o)));
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), pad };
}

/** Can this PDF font show every character of the text as real text? */
function canEncode(font, text) {
  if (!font) return false;
  if (font.insysChars) { // an embedded font: every character must be in it, and none may need joining or reordering
    if (needsShaping(text)) return false;
    for (const ch of text) if (!font.insysChars.has(ch.codePointAt(0))) return false;
    return true;
  }
  try { font.encodeText(text); return true; } catch { return false; }
}

/** The numbers each kind of object is drawn from. One that is not a real number would spoil the page it is written to. */
const NUMBERS = {
  whiteout: ['x', 'y', 'w', 'h'], redact: ['x', 'y', 'w', 'h'], rect: ['x', 'y', 'w', 'h', 'width'], ellipse: ['x', 'y', 'w', 'h', 'width'],
  line: ['x1', 'y1', 'x2', 'y2', 'width'], arrow: ['x1', 'y1', 'x2', 'y2', 'width'], ink: ['width'], image: ['x', 'y', 'w', 'h'], text: ['x', 'y', 'size'], note: ['x', 'y'],
};
/** Refuse an object that cannot be drawn, before any of it is written. */
export function checkObject(o) {
  const bad = (v) => typeof v !== 'number' || !Number.isFinite(v);
  for (const k of NUMBERS[o.type] || []) if (bad(o[k])) throw new Error(`${o.type}: ${k} is not a number`);
  for (const k of ['opacity', 'rot']) if (o[k] != null && bad(o[k])) throw new Error(`${o.type}: ${k} is not a number`);
  if (o.type === 'text' && !(o.size > 0)) throw new Error('text: no size');
  if (o.type === 'ink' && (!Array.isArray(o.points) || o.points.some((p) => !p || bad(p[0]) || bad(p[1])))) throw new Error('ink: a point is not a number');
  if (isMarkup(o.type) && (!Array.isArray(o.rects) || o.rects.some((r) => !r || [r.x, r.y, r.w, r.h].some(bad)))) throw new Error(`${o.type}: an area is not a number`);
  if (o.cover && [o.cover.x, o.cover.y, o.cover.w, o.cover.h].some(bad)) throw new Error('text: its cover is not a number');
}

/**
 * The drawing operators for one object, in view coordinates (the caller sets the matrix).
 * `res` is where the fonts and pictures it uses are named: a page, or one drawing of its own.
 */
async function objectOps(painter, res, o, assets) {
  const ops = [];
  const withAlpha = (inner) => {
    const a = o.opacity == null ? 1 : o.opacity;
    return a < 1 ? [pushGraphicsState(), setGraphicsState(painter.gs(res, a)), ...inner, popGraphicsState()] : inner;
  };
  switch (o.type) {
    case 'whiteout':
    case 'redact':
      ops.push(setFillingColor(color(o.fill || (o.type === 'redact' ? '#000000' : '#ffffff'))), rectangle(o.x, o.y, o.w, o.h), fill());
      break;
    case 'rect':
    case 'ellipse': {
      const shape = o.type === 'rect' ? [rectangle(o.x, o.y, o.w, o.h)] : ellipseOps(o.x, o.y, o.w, o.h);
      const inner = [setLineWidth(o.width), setStrokingColor(color(o.stroke))];
      if (o.fill) inner.push(setFillingColor(color(o.fill)), ...shape, fillAndStroke()); else inner.push(...shape, stroke());
      ops.push(...withAlpha(inner));
      break;
    }
    case 'line':
      ops.push(...withAlpha([setLineWidth(o.width), setLineCap(1), setStrokingColor(color(o.stroke)), moveTo(o.x1, o.y1), lineTo(o.x2, o.y2), stroke()]));
      break;
    case 'arrow': {
      const g = arrowGeom(o);
      ops.push(...withAlpha([
        setLineWidth(o.width), setLineCap(0), setStrokingColor(color(o.stroke)), setFillingColor(color(o.stroke)),
        moveTo(o.x1, o.y1), lineTo(g.shaftEnd[0], g.shaftEnd[1]), stroke(),
        moveTo(g.head[0][0], g.head[0][1]), lineTo(g.head[1][0], g.head[1][1]), lineTo(g.head[2][0], g.head[2][1]), closePath(), fill(),
      ]));
      break;
    }
    case 'ink':
      ops.push(...withAlpha([setLineWidth(o.width), setLineCap(1), setLineJoin(1), setStrokingColor(color(o.stroke)), ...pathOps(inkPath(o.points)), stroke()]));
      break;
    case 'image': {
      const asset = assets.get(o.asset);
      if (!asset) break;
      const img = await painter.image(asset);
      const key = res.newXObject('Im', img.ref);
      const inner = [];
      if (o.rot) inner.push(concatTransformationMatrix(...rotAbout(o.rot, o.x + o.w / 2, o.y + o.h / 2)));
      inner.push(concatTransformationMatrix(o.w, 0, 0, -o.h, o.x, o.y + o.h), drawObject(key));
      const a = o.opacity == null ? 1 : o.opacity;
      ops.push(pushGraphicsState(), ...(a < 1 ? [setGraphicsState(painter.gs(res, a))] : []), ...inner, popGraphicsState());
      break;
    }
    case 'text': {
      const text = String(o.text || '').replace(/\t/g, '    ');
      await screenReady(o); // its measurements below must come from the real font
      const m = measureText({ ...o, text });
      ops.push(pushGraphicsState());
      if (o.rot) ops.push(concatTransformationMatrix(...rotAbout(o.rot, o.x + m.w / 2, o.y + m.h / 2)));
      if (o.cover) ops.push(setFillingColor(color(o.cover.color || '#ffffff')), rectangle(o.cover.x, o.cover.y, o.cover.w, o.cover.h), fill());
      const font = await painter.font(o);
      if (m.lines.every((l) => canEncode(font, l))) {
        const key = res.newFontDictionary(font.name, font.ref);
        ops.push(beginText(), setFillingColor(color(o.color)), setFontAndSize(key, o.size));
        m.lines.forEach((line, i) => {
          if (!line) return;
          ops.push(setTextMatrix(1, 0, 0, -1, o.x, o.y + i * o.size * LINE_HEIGHT + o.size * baselineOf(o)), showText(font.encodeText(line)));
        });
        ops.push(endText());
      } else if (text.trim()) {
        if (!font) painter.pictured.add(o.font);
        const r = await rasterText({ ...o, text }, m);
        const img = await painter.doc.embedPng(r.bytes);
        const key = res.newXObject('Im', img.ref);
        const w = m.w + r.pad * 2, hh = m.h + r.pad * 2;
        ops.push(concatTransformationMatrix(w, 0, 0, -hh, o.x - r.pad, o.y - r.pad + hh), drawObject(key));
      }
      ops.push(popGraphicsState());
      break;
    }
    default:
  }
  return ops;
}

// ---- comments (real PDF annotations) ---------------------------------------------
const MARKUP = { highlight: 'Highlight', underline: 'Underline', strikeout: 'StrikeOut' };
export const isMarkup = (t) => t in MARKUP;
export const isComment = (t) => t in MARKUP || t === 'note';

const num = (n) => (Math.round(n * 1000) / 1000).toString();

function addMarkupAnnot(doc, page, g, o) {
  const ctx = doc.context;
  const [r, gg, b] = hexToRgb(o.color);
  const quads = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let content = '';
  for (const q of o.rects) {
    // Corners in the order PDF viewers expect: top-left, top-right, bottom-left, bottom-right.
    const pts = [[q.x, q.y], [q.x + q.w, q.y], [q.x, q.y + q.h], [q.x + q.w, q.y + q.h]].map(([x, y]) => applyM(g.M, x, y));
    for (const [x, y] of pts) { quads.push(x, y); minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    const [tl, tr, bl, br] = pts;
    const mid = (a, c, t) => [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
    if (o.type === 'highlight') {
      content += `${num(tl[0])} ${num(tl[1])} m ${num(tr[0])} ${num(tr[1])} l ${num(br[0])} ${num(br[1])} l ${num(bl[0])} ${num(bl[1])} l h f\n`;
    } else {
      const t = o.type === 'underline' ? 0.92 : 0.55;
      const a = mid(tl, bl, t), c = mid(tr, br, t);
      const lw = Math.max(0.6, Math.min(q.h, q.w) * 0.07);
      content += `${num(lw)} w ${num(a[0])} ${num(a[1])} m ${num(c[0])} ${num(c[1])} l S\n`;
    }
  }
  if (!quads.length) return;
  const pad = 1;
  const rect = [minX - pad, minY - pad, maxX + pad, maxY + pad];
  const opacity = o.opacity == null ? 1 : o.opacity;
  const head = o.type === 'highlight' ? `/G0 gs ${num(r)} ${num(gg)} ${num(b)} rg\n` : `/G0 gs ${num(r)} ${num(gg)} ${num(b)} RG\n`;
  const ap = ctx.register(ctx.flateStream(head + content, {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: rect,
    Resources: { ExtGState: { G0: o.type === 'highlight' ? { Type: 'ExtGState', BM: 'Multiply', ca: opacity, CA: opacity } : { Type: 'ExtGState', ca: opacity, CA: opacity } } },
    ...(o.type === 'highlight' ? { Group: { S: 'Transparency' } } : {}),
  }));
  const annot = ctx.obj({
    Type: 'Annot', Subtype: MARKUP[o.type], Rect: rect, QuadPoints: quads, C: [r, gg, b], CA: opacity, F: 4,
    P: page.ref, AP: { N: ap },
  });
  commonAnnotFields(annot, o);
  page.node.addAnnot(ctx.register(annot));
}

function commonAnnotFields(annot, o) {
  annot.set(PDFName.of('Contents'), PDFHexString.fromText(o.note || ''));
  if (o.author) annot.set(PDFName.of('T'), PDFHexString.fromText(o.author));
  const when = o.date ? new Date(o.date) : new Date();
  annot.set(PDFName.of('M'), PDFString.fromDate(Number.isNaN(when.getTime()) ? new Date() : when));
  annot.set(PDFName.of('NM'), PDFString.of(`insys-${o.id}`));
}

function addNoteAnnot(doc, page, g, o) {
  const ctx = doc.context;
  const [r, gg, b] = hexToRgb(o.color || '#ffd54f');
  const s = NOTE_SIZE;
  const pts = [[o.x, o.y], [o.x + s, o.y + s]].map(([x, y]) => applyM(g.M, x, y));
  const rect = [Math.min(pts[0][0], pts[1][0]), Math.min(pts[0][1], pts[1][1]), Math.max(pts[0][0], pts[1][0]), Math.max(pts[0][1], pts[1][1])];
  const icon = `${num(r)} ${num(gg)} ${num(b)} rg 0.2 0.2 0.2 RG 1 w 1 5 18 14 re B 5 5 m 2 1 l 10 5 l h B 0.8 w 5 15 m 15 15 l S 5 11.5 m 15 11.5 l S 5 8 m 11 8 l S`;
  const ap = ctx.register(ctx.flateStream(icon, { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 20, 20] }));
  const annot = ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: rect, C: [r, gg, b], F: 4, Name: 'Comment', Open: false, P: page.ref, AP: { N: ap } });
  commonAnnotFields(annot, o);
  page.node.addAnnot(ctx.register(annot));
}
export const NOTE_SIZE = 20;

/**
 * Write the user's objects into the document. `objsByPage[i]` is the list for page i; a page with
 * no list at all is left exactly as it is.
 *
 * Comments become real PDF annotations. Everything else is drawn as page content and, unless it is
 * a redaction or `flatten` is set, also kept as an editable item (see layer.js): this app gives it
 * back as an object when the file is opened again. An item that has not changed since the file was
 * opened keeps the drawing it already has in the file, untouched.
 *
 * With `plain`, no font file is stored: text in any but the standard fonts becomes a picture.
 * With `flatten`, everything is drawn for good and nothing is kept editable.
 */
export async function applyObjects(doc, objsByPage, assets, { plain = false, flatten = false } = {}) {
  const ctx = doc.context;
  const painter = new Painter(doc, { plain });
  const skipped = [];
  const pages = doc.getPages();
  const wrapOps = { open: (M) => [pushGraphicsState(), concatTransformationMatrix(...M)], close: () => [popGraphicsState()] };

  // First decide, page by page, what has to be drawn and what can stay as it is in the file.
  const plans = [];
  const oldRoots = [];
  for (let i = 0; i < pages.length; i++) {
    const objs = objsByPage[i];
    if (!objs) continue;
    const page = pages[i];
    // pdf-lib would otherwise put another save/restore pair around the page's content on every save.
    page.node.autoNormalizeCTM = false;
    const g = viewGeom(page);
    let was = layer.readLayer(ctx, page.node, g);
    if (was && was.state === 'drawn') {
      // A layer that was never taken off this page for editing: what it draws stays, as ordinary content.
      layer.forgetLayer(ctx, page.node, was);
      was = null;
    }
    if (was) {
      oldRoots.push(was.priv);
      if (was.valid) for (const [id, ref] of was.assets) if (!painter.kept.has(id)) painter.kept.set(id, ref);
    }
    const plan = { i, page, g, was, comments: [], permanent: [], layered: [] };
    const before = new Map(was && was.valid ? was.items.map((it) => [it.o.id, it]) : []);
    const ids = new Set();
    for (const o of objs) {
      if (isComment(o.type)) { plan.comments.push(o); continue; }
      let storable = !flatten && layer.LAYER_TYPES.has(o.type) && !ids.has(o.id);
      if (storable) {
        // Only what can certainly be read back is kept editable; anything else is still drawn.
        try { layer.cleanItem(JSON.parse(layer.itemText(o))); } catch { storable = false; }
      }
      if (!storable) { plan.permanent.push(o); continue; }
      ids.add(o.id);
      const it = before.get(o.id);
      const keep = it && !it.used && it.text === layer.itemText(o) && (o.type !== 'image' || was.assets.has(o.asset)) ? it : null;
      if (keep) keep.used = true;
      plan.layered.push({ o, keep });
    }
    plans.push(plan);
  }
  const old = layer.reach(ctx, oldRoots);

  await painter.prepare(plans.map((p) => [...p.permanent, ...p.layered.filter((x) => !x.keep).map((x) => x.o)]));

  for (const plan of plans) {
    const { page, g } = plan;
    // Each item on its own: one that cannot be written is left out and reported, and the rest is saved.
    const attempt = async (o, fn) => {
      try { checkObject(o); await fn(); } catch (err) {
        console.error(`An item on page ${plan.i + 1} could not be written into the PDF and was left out.`, err);
        skipped.push({ page: plan.i + 1, type: o.type });
      }
    };
    for (const o of plan.comments) await attempt(o, () => (isMarkup(o.type) ? addMarkupAnnot(doc, page, g, o) : addNoteAnnot(doc, page, g, o)));
    const permanent = [];
    for (const o of plan.permanent) await attempt(o, async () => { permanent.push(...await objectOps(painter, page.node, o, assets)); });
    const entries = [];
    for (const { o, keep } of plan.layered) {
      await attempt(o, async () => {
        if (keep) { entries.push({ o, sig: keep.sig, ref: keep.ref }); return; }
        const scope = new layer.Scope(ctx);
        const ops = await objectOps(painter, scope, o, assets);
        if (o.type === 'image' && !painter.images.has(o.asset)) throw new Error('image: its picture is missing');
        const sig = layer.newSig();
        entries.push({ o, sig, ref: layer.makeForm(ctx, g, sig, ops, scope) });
      });
    }
    const assetRefs = new Map();
    for (const e of entries) if (e.o.type === 'image') assetRefs.set(e.o.asset, painter.images.has(e.o.asset) ? painter.images.get(e.o.asset).ref : plan.was.assets.get(e.o.asset));
    layer.writeLayer(ctx, page.node, g, { was: plan.was, permanent, entries, assets: assetRefs, wrapOps });
  }
  // What the old layers held and nothing uses now (a deleted item's drawing, a removed picture) leaves the file.
  layer.sweep(ctx, old);
  // `pictured`: the fonts whose text went in as a picture because no font file could be stored for them.
  // `skipped`: items that could not be written at all.
  return { pictured: [...painter.pictured], skipped };
}

/** Remove annotations (by pdf.js id such as "12R") from pages; used when comments are taken over for editing. */
export function removeAnnots(doc, idsByPage) {
  const pages = doc.getPages();
  const key = PDFName.of('Annots');
  for (const [i, ids] of Object.entries(idsByPage)) {
    const page = pages[Number(i)];
    if (!page) continue;
    const annots = page.node.lookupMaybe(key, PDFArray);
    if (!annots) continue;
    const wanted = new Set(ids.map((id) => parseInt(id, 10)));
    const popups = new Set();
    for (let k = 0; k < annots.size(); k++) {
      const ref = annots.get(k);
      if (ref instanceof PDFRef && wanted.has(ref.objectNumber)) {
        const d = doc.context.lookupMaybe(ref, PDFDict);
        const pop = d && d.get(PDFName.of('Popup'));
        if (pop instanceof PDFRef) popups.add(pop.objectNumber);
      }
    }
    const kept = [];
    for (let k = 0; k < annots.size(); k++) {
      const ref = annots.get(k);
      if (ref instanceof PDFRef && (wanted.has(ref.objectNumber) || popups.has(ref.objectNumber))) { doc.context.delete(ref); continue; }
      kept.push(ref);
    }
    page.node.set(key, doc.context.obj(kept));
  }
}
export const stripAnnots = (bytes, pw, idsByPage) => edit(bytes, pw, (doc) => removeAnnots(doc, idsByPage));

// ---- watermark and page numbers ---------------------------------------------------
async function stampText(doc, page, font, text, { x, y, size, hex, opacity = 1, angle = 0, align = 'left' }) {
  const g = viewGeom(page);
  const w = font.widthOfTextAtSize(text, size);
  const t = (angle * Math.PI) / 180;
  const xa = [Math.cos(t), -Math.sin(t)], ya = [-Math.sin(t), -Math.cos(t)]; // glyph axes in view space
  const shift = align === 'center' ? w / 2 : align === 'right' ? w : 0;
  const drop = align === 'center' && angle ? size * 0.35 : 0;
  const e = x - shift * xa[0] - drop * ya[0], f = y - shift * xa[1] - drop * ya[1];
  const key = page.node.newFontDictionary(font.name, font.ref);
  const ops = [pushGraphicsState(), concatTransformationMatrix(...g.M)];
  if (opacity < 1) ops.push(setGraphicsState(page.node.newExtGState('GS', doc.context.obj({ Type: 'ExtGState', ca: opacity, CA: opacity }))));
  ops.push(beginText(), setFillingColor(color(hex)), setFontAndSize(key, size), setTextMatrix(xa[0], xa[1], ya[0], ya[1], e, f), showText(font.encodeText(text)), endText(), popGraphicsState());
  page.pushOperators(...ops);
}

const winAnsiOnly = (font, text) => { if (!canEncode(font, text)) throw new Error('This text has characters the built-in fonts cannot show. Use plain Latin letters, digits and punctuation.'); };

export const addWatermark = (bytes, pw, opt) => edit(bytes, pw, async (doc) => {
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  winAnsiOnly(font, opt.text);
  for (const page of doc.getPages()) {
    const g = viewGeom(page);
    const angle = opt.diagonal ? (Math.atan2(g.H, g.W) * 180) / Math.PI : 0;
    const span = opt.diagonal ? Math.hypot(g.W, g.H) : g.W;
    const size = opt.size || Math.max(12, Math.min(160, (span * 0.72) / Math.max(1, font.widthOfTextAtSize(opt.text, 1))));
    await stampText(doc, page, font, opt.text, { x: g.W / 2, y: g.H / 2 + (opt.diagonal ? 0 : size * 0.35), size, hex: opt.color || '#c00000', opacity: opt.opacity ?? 0.25, angle, align: 'center' });
  }
});

export const addPageNumbers = (bytes, pw, opt) => edit(bytes, pw, async (doc) => {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const size = opt.size || 10, margin = opt.margin ?? 28;
  const first = opt.skipFirst ? 1 : 0;
  const total = pages.length - first + (opt.start || 1) - 1;
  for (let i = first; i < pages.length; i++) {
    const g = viewGeom(pages[i]);
    const n = i - first + (opt.start || 1);
    const text = String(opt.format || '{n}').replace(/\{n\}/g, n).replace(/\{total\}/g, total);
    winAnsiOnly(font, text);
    const [v, hpos] = String(opt.position || 'bottom-center').split('-');
    const x = hpos === 'left' ? margin : hpos === 'right' ? g.W - margin : g.W / 2;
    const y = v === 'top' ? margin + size * 0.75 : g.H - margin;
    await stampText(doc, pages[i], font, text, { x, y, size, hex: opt.color || '#000000', align: hpos });
  }
});

/** Replace pages with pictures of themselves. `images[i]` is { index, jpg|png bytes }. Used by Redact and by the strongest compression. */
export async function replacePagesWithImages(doc, images) {
  const pages = doc.getPages();
  for (const im of images) {
    const page = pages[im.index];
    const g = viewGeom(page);
    const img = imageKind(im.bytes) === 'jpg' ? await doc.embedJpg(im.bytes) : await doc.embedPng(im.bytes);
    const node = page.node;
    for (const k of ['Contents', 'Annots', 'Resources', 'Group', 'StructParents', 'Thumb', 'B', 'PieceInfo', 'Metadata', 'AA']) node.delete(PDFName.of(k));
    node.set(PDFName.of('Resources'), doc.context.obj({}));
    node.set(PDFName.of('MediaBox'), doc.context.obj([0, 0, g.W, g.H]));
    node.delete(PDFName.of('CropBox'));
    for (const k of ['BleedBox', 'TrimBox', 'ArtBox']) node.delete(PDFName.of(k));
    node.set(PDFName.of('Rotate'), PDFNumber.of(0));
    page.drawImage(img, { x: 0, y: 0, width: g.W, height: g.H });
  }
}

/** Apply (or change) password protection to finished bytes. */
export const protect = async (bytes, security, password = null) => save(await load(bytes, password), { security });

/** Split into several PDFs. `groups` is a list of lists of page indices. */
export async function splitDoc(bytes, pw, groups) {
  const src = await load(bytes, pw);
  const out = [];
  for (const group of groups) {
    const doc = await PDFDocument.create();
    const pages = await doc.copyPages(src, group);
    pages.forEach((p) => doc.addPage(p));
    for (const [get, set] of [['getTitle', 'setTitle'], ['getAuthor', 'setAuthor'], ['getSubject', 'setSubject']]) {
      try { const v = src[get](); if (v) doc[set](v); } catch { /* unreadable metadata */ }
    }
    out.push(await save(doc));
  }
  return out;
}

/** One "3", "1-3", "8-" or "-4" to its zero-based pages in order, or null when it is not valid. */
function parseRange(part, count) {
  const m = /^(\d+)?(?:(-)(\d+)?)?$/.exec(part);
  if (!m || (!m[1] && !m[3])) return null;
  const a = m[1] ? Number(m[1]) : 1;
  const b = m[2] ? (m[3] ? Number(m[3]) : count) : a;
  if (a < 1 || b > count || a > b) return null;
  return Array.from({ length: b - a + 1 }, (_, k) => a - 1 + k);
}
/** Typed any which way ("1 - 3", "1–3", "1 to 3"), a range is brought to the plain "1-3". */
const tidyRanges = (text) => String(text).replace(/\s*(?:[-\u2010-\u2015]|\bto\b)\s*/gi, '-');

/** "1-3, 5, 8-" style page lists to sorted zero-based indices. Returns null when the text is not valid. */
export function parseRanges(text, count) {
  const set = new Set();
  for (const part of tidyRanges(text).split(/[,;\s]+/).filter(Boolean)) {
    const pages = parseRange(part, count);
    if (!pages) return null;
    for (const i of pages) set.add(i);
  }
  return set.size ? [...set].sort((x, y) => x - y) : null;
}

/** "1-3, 4-10, 11-" to one list of zero-based pages for each range, in the order typed.
 *  Returns null when the text is not valid. */
export function parseGroups(text, count) {
  const groups = [];
  for (const part of tidyRanges(text).split(/[,;\s]+/).filter(Boolean)) {
    const pages = parseRange(part, count);
    if (!pages) return null;
    groups.push(pages);
  }
  return groups.length ? groups : null;
}

/** Zero-based indices to a compact "1-3, 5" list. */
export function formatRanges(indices) {
  const out = [];
  for (let i = 0; i < indices.length; i++) {
    let j = i;
    while (j + 1 < indices.length && indices[j + 1] === indices[j] + 1) j++;
    out.push(j > i ? `${indices[i] + 1}-${indices[j] + 1}` : `${indices[i] + 1}`);
    i = j;
  }
  return out.join(', ');
}
