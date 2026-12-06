// Shared low-level helpers on top of pdf-lib. Everything in src/pdf is
// environment-neutral (browser and Node) so it can be unit-tested headless.
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream,
  PDFNumber, PDFString, PDFHexString, PDFNull, PDFBool, PDFPageLeaf,
  decodePDFRawStream,
} from '@cantoo/pdf-lib';

export {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream,
  PDFNumber, PDFString, PDFHexString, PDFNull, PDFBool, PDFPageLeaf,
  decodePDFRawStream,
};

export const N = (s) => PDFName.of(s);

export class PdfError extends Error {
  constructor(message, code = 'pdf') {
    super(message);
    this.name = 'PdfError';
    this.code = code;
  }
}

/** Load an unencrypted PDF for editing. Throws PdfError('encrypted') if a password is needed. */
export async function loadDoc(bytes) {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (e && /encrypted/i.test(String(e.message))) {
      throw new PdfError('This PDF is password-protected.', 'encrypted');
    }
    throw new PdfError(`This PDF could not be parsed for editing: ${e?.message || e}`, 'parse');
  }
}

/** Serialize a document. Always garbage-collects so removed content never lingers in the file. */
export async function saveDoc(doc, { objectStreams = true, dead = null, touch = true } = {}) {
  collectGarbage(doc, dead);
  if (touch) {
    try { doc.setModificationDate(new Date()); } catch { /* no usable Info dict */ }
  }
  return doc.save({
    useObjectStreams: objectStreams,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });
}

/** Direct children of a PDF object (does not resolve references). */
export function childrenOf(obj) {
  if (obj instanceof PDFDict) return obj.values();
  if (obj instanceof PDFArray) return obj.asArray();
  if (obj instanceof PDFStream) return obj.dict.values();
  return [];
}

/**
 * Delete every indirect object that is not reachable from the trailer.
 * `dead` is an optional Set<PDFRef> of objects (removed pages) that must not be
 * kept alive even though stale references (links, bookmarks, tags) may still
 * point at them. Dangling references are legal PDF and read as null.
 */
export function collectGarbage(doc, dead = null) {
  const ctx = doc.context;
  const seen = new Set();
  const stack = [];
  const visit = (o) => {
    if (o instanceof PDFRef) {
      if (seen.has(o) || (dead && dead.has(o))) return;
      seen.add(o);
      const target = ctx.lookup(o);
      if (target) stack.push(target);
    } else if (o instanceof PDFDict || o instanceof PDFArray || o instanceof PDFStream) {
      stack.push(o);
    }
  };
  const t = ctx.trailerInfo;
  for (const root of [t.Root, t.Info, t.Encrypt, t.ID]) if (root) visit(root);
  while (stack.length) {
    const o = stack.pop();
    for (const c of childrenOf(o)) visit(c);
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref)) { ctx.delete(ref); removed++; }
  }
  return removed;
}

/** Look up a possibly-inherited page attribute (Resources, MediaBox, CropBox, Rotate). */
export function inherited(leaf, key) {
  let node = leaf;
  const guard = new Set();
  while (node instanceof PDFDict && !guard.has(node)) {
    guard.add(node);
    const v = node.get(N(key));
    if (v !== undefined && v !== PDFNull) return v;
    node = node.context.lookup(node.get(N('Parent')));
  }
  return undefined;
}

/** Copy inherited attributes onto each page leaf so the page tree can be rebuilt freely. */
export function materializeInherited(doc) {
  for (const page of doc.getPages()) {
    for (const key of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
      if (page.node.get(N(key)) === undefined) {
        const v = inherited(page.node, key);
        if (v !== undefined) page.node.set(N(key), v);
      }
    }
  }
}

/** Replace the page tree by a single flat node listing `pageRefs` in order. */
export function setPageOrder(doc, pageRefs) {
  const ctx = doc.context;
  const pagesRef = doc.catalog.get(N('Pages'));
  const root = ctx.lookup(pagesRef);
  root.set(N('Kids'), ctx.obj(pageRefs));
  root.set(N('Count'), PDFNumber.of(pageRefs.length));
  root.delete(N('Parent'));
  for (const ref of pageRefs) ctx.lookup(ref).set(N('Parent'), pagesRef);
  // pdf-lib caches its page list; drop the cache so getPages() reflects the new tree.
  doc.pageCache.invalidate();
  doc.pageCount = undefined;
}

export function pageRotation(pageNode) {
  const r = inherited(pageNode, 'Rotate');
  const ctx = pageNode.context;
  const v = r instanceof PDFRef ? ctx.lookup(r) : r;
  const n = v instanceof PDFNumber ? v.asNumber() : 0;
  return (((Math.round(n / 90) * 90) % 360) + 360) % 360;
}

/** The visible box of a page in default user space: [x1, y1, x2, y2] (normalized). */
export function pageBox(pageNode) {
  const ctx = pageNode.context;
  const read = (key) => {
    let v = inherited(pageNode, key);
    if (v instanceof PDFRef) v = ctx.lookup(v);
    if (!(v instanceof PDFArray) || v.size() !== 4) return null;
    const n = [0, 1, 2, 3].map((i) => {
      const e = v.lookup(i);
      return e instanceof PDFNumber ? e.asNumber() : NaN;
    });
    if (n.some(Number.isNaN)) return null;
    return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
  };
  const media = read('MediaBox') || [0, 0, 612, 792];
  const crop = read('CropBox');
  if (!crop) return media;
  // The crop box is clipped to the media box, as viewers do.
  const b = [Math.max(crop[0], media[0]), Math.max(crop[1], media[1]), Math.min(crop[2], media[2]), Math.min(crop[3], media[3])];
  return b[2] > b[0] && b[3] > b[1] ? b : media;
}

export function pdfDate(d = new Date()) {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

/** Text string usable anywhere in a PDF (UTF-16BE with BOM when needed). */
export function textString(s) {
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(s) && !/[()\\]/.test(s) ? PDFString.of(s) : PDFHexString.fromText(s);
}

/** Decode a PDF text string object to JS. */
export function decodeText(obj) {
  if (obj instanceof PDFString || obj instanceof PDFHexString) return obj.decodeText();
  return undefined;
}

export const fmt = (n) => {
  const s = (Math.round(n * 1000) / 1000).toFixed(3).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};

export function concatBytes(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Parse "1-3, 5, 8-" style page ranges into sorted unique zero-based indices. */
export function parsePageRanges(text, pageCount) {
  const out = new Set();
  const s = String(text || '').trim();
  if (!s) throw new PdfError('Enter at least one page number.', 'range');
  for (const part of s.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new PdfError(`"${part}" is not a valid page or range.`, 'range');
    let a = m[1] ? parseInt(m[1], 10) : 1;
    let b = m[2] ? (m[3] ? parseInt(m[3], 10) : pageCount) : a;
    if (!m[1] && m[2]) a = 1;
    if (a > b) [a, b] = [b, a];
    if (a < 1 || b > pageCount) throw new PdfError(`Pages must be between 1 and ${pageCount}.`, 'range');
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}
