// How large every picture is shown on the pages that use it, so that Compress can keep exactly
// as many pixels as a given resolution (dots per inch) needs, and no fewer.
//
// The pages' drawing instructions are read for the four things that decide it: saving and
// restoring the drawing state, changing the scale, and drawing a picture or a group. Wherever
// the reading is not certain, a picture is taken to fill a whole page, which never asks for
// fewer pixels than it should.
import { PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream, PDFNumber, decodePDFRawStream } from '../vendor/pdf-lib.esm.min.js';

const N = (s) => PDFName.of(s);
const nameOf = (o) => (o instanceof PDFName ? o.asString().replace(/^\//, '') : null);
const isWs = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/**
 * Read drawing instructions and keep the ones that matter here, as
 * ['q'] | ['Q'] | ['cm', a, b, c, d, e, f] | ['Do', name].
 * `unsure` is set when something in them could not be read with certainty.
 */
export function scan(b) {
  const ops = [];
  let unsure = false;
  let st = [];
  const n = b.length;
  let i = 0;
  while (i < n) {
    const c = b[i];
    if (isWs(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; } // % comment
    if (c === 40) { // (text)
      let depth = 1;
      i++;
      while (i < n && depth) {
        const ch = b[i];
        if (ch === 92) { i += 2; continue; }
        if (ch === 40) depth++; else if (ch === 41) depth--;
        i++;
      }
      st.push(null);
      continue;
    }
    if (c === 60) { // <hex> or <<
      if (b[i + 1] === 60) i += 2;
      else { while (i < n && b[i] !== 62) i++; i++; }
      st.push(null);
      continue;
    }
    if (c === 62) { i += b[i + 1] === 62 ? 2 : 1; st.push(null); continue; }
    if (c === 91 || c === 93 || c === 123 || c === 125 || c === 41) { i++; st.push(null); continue; }
    let j = c === 47 ? i + 1 : i;
    while (j < n && !isWs(b[j]) && !isDelim(b[j])) j++;
    let word = '';
    for (let k = i; k < j; k++) word += String.fromCharCode(b[k]);
    i = j;
    if (c === 47) { st.push(word); continue; } // /Name, kept with its slash
    if (NUMBER.test(word)) { st.push(Number(word)); continue; }
    // anything else is an instruction; what came before it are its values
    if (word === 'q') ops.push(['q']);
    else if (word === 'Q') ops.push(['Q']);
    else if (word === 'cm') {
      const m = st.slice(-6);
      if (m.length === 6 && m.every((v) => typeof v === 'number' && Number.isFinite(v))) ops.push(['cm', ...m]);
      else unsure = true;
    } else if (word === 'Do') {
      const name = st[st.length - 1];
      if (typeof name === 'string' && name[0] === '/') ops.push(['Do', name.slice(1)]);
      else unsure = true;
    } else if (word === 'ID') {
      // A small picture written among the instructions: its data runs to "EI" on its own.
      // That data can hold anything, so what follows is read, but no longer trusted.
      unsure = true;
      let p = i + 1;
      for (; p < n - 1; p++) {
        if (b[p] === 69 && b[p + 1] === 73 && isWs(b[p - 1]) && (p + 2 >= n || isWs(b[p + 2]))) break;
      }
      i = Math.min(n, p + 2);
    }
    st = [];
  }
  return { ops, unsure };
}

const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];

function streamData(stream) {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  if (stream && typeof stream.getUnencodedContents === 'function') return stream.getUnencodedContents();
  throw new Error('not a stream');
}

/**
 * For every picture in the document: the largest width and height, in points, at which a page
 * shows it. Returns { sizes: Map(ref.tag -> { w, h }), unsure: Set(ref.tag), pageSide }.
 * A picture missing from `sizes`, or named in `unsure`, should be taken to fill a page whose
 * longer side is `pageSide` points.
 */
export function pictureSizes(doc) {
  const ctx = doc.context;
  const sizes = new Map();
  const unsure = new Set();
  const parsed = new Map();
  let pageSide = 0;
  let budget = 2e7; // instructions followed; past this, the rest is left to the safe assumption
  let gaveUp = false;

  const dictOf = (o) => { const v = o instanceof PDFRef ? ctx.lookup(o) : o; return v instanceof PDFDict ? v : null; };
  const xobjects = (res) => (res ? dictOf(res.get(N('XObject'))) : null);

  /** Everything a set of resources can draw is marked as "size not known". */
  const doubt = (res, seen = new Set()) => {
    const xo = xobjects(res);
    if (!xo) return;
    for (const [, v] of xo.entries()) {
      if (!(v instanceof PDFRef) || seen.has(v.tag)) continue;
      seen.add(v.tag);
      const o = ctx.lookup(v);
      if (!(o instanceof PDFStream)) continue;
      const kind = nameOf(o.dict.get(N('Subtype')));
      if (kind === 'Image') unsure.add(v.tag);
      else if (kind === 'Form') doubt(dictOf(o.dict.get(N('Resources'))) || res, seen);
    }
  };

  const note = (ref, m) => {
    const w = Math.hypot(m[0], m[1]), h = Math.hypot(m[2], m[3]);
    if (!Number.isFinite(w) || !Number.isFinite(h)) { unsure.add(ref.tag); return; }
    const was = sizes.get(ref.tag);
    if (was) { was.w = Math.max(was.w, w); was.h = Math.max(was.h, h); } else sizes.set(ref.tag, { w, h });
  };

  const form = (ref, stream, res, m, depth, active) => {
    if (active.includes(ref.tag)) return;
    const own = dictOf(stream.dict.get(N('Resources'))) || res;
    if (depth > 24) { doubt(own); return; }
    let p = parsed.get(ref.tag);
    if (!p) {
      try { p = scan(streamData(stream)); } catch { p = { ops: [], unsure: true }; }
      parsed.set(ref.tag, p);
    }
    if (p.unsure) doubt(own);
    let mat = [1, 0, 0, 1, 0, 0];
    const mx = stream.dict.lookup(N('Matrix'));
    if (mx instanceof PDFArray && mx.size() === 6) {
      const v = Array.from({ length: 6 }, (_, k) => { const x = mx.lookup(k); return x instanceof PDFNumber ? x.asNumber() : NaN; });
      if (v.every(Number.isFinite)) mat = v; else doubt(own);
    }
    run(p.ops, own, mul(mat, m), depth + 1, [...active, ref.tag]);
  };

  function run(ops, res, start, depth, active) {
    const xo = xobjects(res);
    const stack = [];
    let m = start;
    for (const op of ops) {
      if (--budget < 0) { gaveUp = true; return; }
      const k = op[0];
      if (k === 'q') stack.push(m);
      else if (k === 'Q') { if (stack.length) m = stack.pop(); }
      else if (k === 'cm') m = mul(op.slice(1), m);
      else if (xo) {
        const ref = xo.get(N(op[1]));
        if (!(ref instanceof PDFRef)) continue;
        const o = ctx.lookup(ref);
        if (!(o instanceof PDFStream)) continue;
        const kind = nameOf(o.dict.get(N('Subtype')));
        if (kind === 'Image') note(ref, m);
        else if (kind === 'Form') form(ref, o, res, m, depth, active);
      }
    }
  }

  for (const page of doc.getPages()) {
    const node = page.node;
    let res = null;
    try { res = node.Resources() || null; } catch { res = null; }
    let unit = 1;
    const uu = node.get(N('UserUnit'));
    if (uu instanceof PDFNumber && uu.asNumber() > 0) unit = uu.asNumber();
    try {
      const box = page.getMediaBox();
      pageSide = Math.max(pageSide, Math.abs(box.width) * unit, Math.abs(box.height) * unit);
    } catch { /* a page without a usable size adds nothing */ }
    const base = [unit, 0, 0, unit, 0, 0];
    try {
      let contents = node.get(N('Contents'));
      if (contents instanceof PDFRef) contents = ctx.lookup(contents);
      const streams = contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, k) => contents.lookup(k))
        : contents ? [contents] : [];
      const parts = streams.map(streamData);
      const all = new Uint8Array(parts.reduce((s, p) => s + p.length + 1, 0));
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.length; all[at++] = 10; }
      const p = scan(all);
      if (p.unsure) doubt(res);
      run(p.ops, res, base, 0, []);
    } catch {
      doubt(res);
    }
    // What an app keeps beside the page for later editing (this app's own editable items are
    // kept this way while a document is open): drawn as if placed straight on the page.
    try {
      const piece = dictOf(node.get(N('PieceInfo')));
      for (const [, appData] of piece ? piece.entries() : []) {
        const priv = dictOf(dictOf(appData)?.get(N('Private')));
        const forms = priv ? priv.lookup(N('Forms')) : null;
        if (!(forms instanceof PDFArray)) continue;
        for (let k = 0; k < forms.size(); k++) {
          const ref = forms.get(k);
          const o = ref instanceof PDFRef ? ctx.lookup(ref) : null;
          if (o instanceof PDFStream && nameOf(o.dict.get(N('Subtype'))) === 'Form') form(ref, o, res, base, 0, []);
        }
      }
    } catch { /* such pictures then count as filling a page */ }
  }
  if (gaveUp) { sizes.clear(); }
  return { sizes, unsure, pageSide: pageSide || 842 };
}

/**
 * How far a picture of `width` x `height` pixels may be scaled down (1 = not at all) and still
 * have `dpi` dots per inch wherever it is shown. `dpi` of 0 means "leave the size alone".
 */
export function keepScale(placed, tag, width, height, dpi) {
  if (!dpi) return 1;
  const size = placed.sizes.get(tag);
  let k = 0;
  if (size) k = Math.max((dpi * size.w) / 72 / width, (dpi * size.h) / 72 / height);
  if (!size || placed.unsure.has(tag)) k = Math.max(k, (dpi * placed.pageSide) / 72 / Math.max(width, height));
  return Math.min(1, k);
}
