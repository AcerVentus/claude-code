// The editable layer: how the things a user adds to a page (text, shapes, pictures, whiteout,
// signatures) are written into a PDF so that this app can pick them up again later, on this
// computer or another one.
//
// What is written, per page:
//   - every added item is its own small drawing (a Form XObject), marked with a random token;
//   - one last content stream, marked /InSys_Layer, that does nothing but place those drawings.
//     Any PDF viewer shows and prints them as ordinary page content;
//   - under the page's /PieceInfo (the place the PDF standard gives an application for its own
//     data), the list of items as data, and references to their drawings and pictures.
//
// On opening, a page whose layer is still exactly as it was written is "taken": the placing stream
// is removed from the page and the items come back as objects that can be moved and changed. The
// drawings themselves stay in the file, reachable from /PieceInfo, so an item nobody touched is
// written back exactly as it was, even on a computer that lacks its font.
//
// A page whose layer does not check out (another program rewrote the page) is left alone: what was
// added stays visible as page content, and is simply not offered for editing.
import {
  PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream, PDFNumber, PDFString, PDFContentStream, decodePDFRawStream,
} from '../vendor/pdf-lib.esm.min.js';

const N = (s) => PDFName.of(s);
export const APP_KEY = 'InSysPDFEditor';
export const LAYER_MARK = 'InSys_Layer';
/** On the stream that holds a page's items as data. It is what a quick look at a file's bytes searches for. */
export const DATA_MARK = 'InSys_Data';
export const SIG_KEY = 'InSys_Sig';
export const VERSION = 1;
/** The kinds of item that are kept editable. Comments are real PDF annotations; redactions are permanent. */
export const LAYER_TYPES = new Set(['text', 'rect', 'ellipse', 'line', 'arrow', 'ink', 'image', 'whiteout']);

const nameOf = (o) => (o instanceof PDFName ? o.decodeText() : null);
const numOf = (o) => (o instanceof PDFNumber ? o.asNumber() : null);
const sameRef = (a, b) => a instanceof PDFRef && b instanceof PDFRef && a.objectNumber === b.objectNumber && a.generationNumber === b.generationNumber;
const near = (a, b) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-3;

export const newSig = () => {
  const a = new Uint32Array(3);
  crypto.getRandomValues(a);
  return `s${[...a].map((v) => v.toString(36)).join('')}`;
};

/** The bytes of a stream with its filters undone. */
export function streamBytes(stream) {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  if (stream && typeof stream.getUnencodedContents === 'function') return stream.getUnencodedContents();
  throw new Error('not a stream');
}

// ---- the items as data ------------------------------------------------------------------------------
const KEY = /^[a-zA-Z][a-zA-Z0-9]{0,31}$/;
const BAD_KEYS = new Set(['constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'then']);
const ID = /^[A-Za-z0-9_-]{1,48}$/;
const COLOUR = /^[#a-zA-Z0-9(),.% ]{0,40}$/;
const MAX_ITEMS = 20000, MAX_TEXT = 500000, MAX_DATA = 64 * 1024 * 1024;

/** Copy a value read from a file as plain data only: numbers, strings, true/false, lists and simple records. */
function plain(v, depth = 0) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('not a number'); return v; }
  if (typeof v === 'string') { if (v.length > MAX_TEXT) throw new Error('text too long'); return v; }
  if (depth > 4 || typeof v !== 'object') throw new Error('not plain data');
  if (Array.isArray(v)) { if (v.length > 400000) throw new Error('list too long'); return v.map((x) => plain(x, depth + 1)); }
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (!KEY.test(k) || BAD_KEYS.has(k)) throw new Error('unexpected field');
    out[k] = plain(x, depth + 1);
  }
  return out;
}

/**
 * One stored item, as an object the app can work with, or an error. Field order is kept, so that
 * an item nobody changed turns back into exactly the text it was stored as.
 */
export function cleanItem(raw) {
  const o = plain(raw);
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('not an item');
  if (!LAYER_TYPES.has(o.type)) throw new Error('unknown kind of item');
  if (typeof o.id !== 'string' || !ID.test(o.id)) throw new Error('bad id');
  for (const k of ['color', 'stroke', 'fill']) if (o[k] != null && (typeof o[k] !== 'string' || !COLOUR.test(o[k]))) throw new Error('bad colour');
  if (o.type === 'text') {
    if (typeof o.text !== 'string') throw new Error('text without text');
    if (o.font != null && (typeof o.font !== 'string' || o.font.length > 200)) throw new Error('bad font');
    if (o.cover != null && (typeof o.cover !== 'object' || Array.isArray(o.cover) || (o.cover.color != null && (typeof o.cover.color !== 'string' || !COLOUR.test(o.cover.color))))) throw new Error('bad cover');
  }
  if (o.type === 'image' && (typeof o.asset !== 'string' || !ID.test(o.asset))) throw new Error('picture without a picture');
  return o;
}

/** The text an item is stored and compared as. */
export const itemText = (o) => JSON.stringify(o);

// ---- reading what a page holds ------------------------------------------------------------------------
function privateOf(ctx, node) {
  try {
    const piece = node.lookupMaybe(N('PieceInfo'), PDFDict);
    const mine = piece && piece.lookupMaybe(N(APP_KEY), PDFDict);
    const priv = mine && mine.lookupMaybe(N('Private'), PDFDict);
    return priv ? { piece, priv } : null;
  } catch { return null; }
}

/** The page's content streams as a list of references (it may be stored as one stream or as a list). */
function contentRefs(ctx, node) {
  const raw = node.get(N('Contents'));
  const val = raw instanceof PDFRef ? ctx.lookup(raw) : raw;
  if (val instanceof PDFArray) return val.asArray();
  if (val instanceof PDFStream && raw instanceof PDFRef) return [raw];
  return [];
}

/** Give the page a content list of its own (not one another page might share) and return it. */
function ownContents(ctx, node) {
  const arr = ctx.obj(contentRefs(ctx, node));
  node.set(N('Contents'), arr);
  return arr;
}

function xobjectsOf(ctx, node) {
  try {
    const res = ctx.lookupMaybe(node.getInheritableAttribute(N('Resources')), PDFDict);
    return res ? res.lookupMaybe(N('XObject'), PDFDict) : null;
  } catch { return null; }
}

/**
 * What this app left on a page, checked. Returns null when there is nothing of ours.
 *   state:  'drawn'    the layer is in the page's content, as in a saved file;
 *           'taken'    the layer has been removed for editing (the state a document is in while open)
 *   valid:  the data, the drawings and (when drawn) the placing stream all agree, and the page is
 *           still the size and way up it was. Only then are items given back or drawings reused.
 */
export function readLayer(ctx, node, g) {
  const found = privateOf(ctx, node);
  if (!found) return null;
  const { priv } = found;
  const layerRef = priv.get(N('Layer'));
  const info = { state: layerRef instanceof PDFRef ? 'drawn' : 'taken', priv, layerRef: layerRef instanceof PDFRef ? layerRef : null, valid: false, why: '', items: [], assets: new Map(), wrap: null, names: [] };
  try {
    const q = priv.lookupMaybe(N('Q'), PDFArray);
    if (q && q.size() === 2 && q.get(0) instanceof PDFRef && q.get(1) instanceof PDFRef) info.wrap = [q.get(0), q.get(1)];
  } catch { /* no record of the wrapping */ }
  try {
    if (numOf(priv.get(N('V'))) !== VERSION) throw new Error('written by another version');
    const dataStream = ctx.lookup(priv.get(N('Data')));
    if (!(dataStream instanceof PDFStream)) throw new Error('no data');
    const bytes = streamBytes(dataStream);
    if (bytes.length > MAX_DATA) throw new Error('data too large');
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!data || data.v !== VERSION || !Array.isArray(data.objs) || !Array.isArray(data.sigs) || !Array.isArray(data.assets)) throw new Error('data not understood');
    if (data.objs.length > MAX_ITEMS || data.objs.length !== data.sigs.length) throw new Error('data not understood');
    if (!Array.isArray(data.M) || data.M.length !== 6 || !data.M.every((v, i) => near(v, g.M[i])) || !near(data.W, g.W) || !near(data.H, g.H)) throw new Error('the page was turned or resized');
    const forms = priv.lookup(N('Forms'), PDFArray);
    if (forms.size() !== data.objs.length) throw new Error('drawings and data disagree');
    const assetRefs = priv.lookup(N('Assets'), PDFArray);
    if (assetRefs.size() !== data.assets.length) throw new Error('pictures and data disagree');
    for (let k = 0; k < data.assets.length; k++) {
      const id = data.assets[k], ref = assetRefs.get(k);
      if (typeof id !== 'string' || !ID.test(id) || !(ref instanceof PDFRef)) throw new Error('bad picture entry');
      const img = ctx.lookup(ref);
      if (!(img instanceof PDFStream) || nameOf(img.dict.get(N('Subtype'))) !== 'Image') throw new Error('a picture is missing');
      info.assets.set(id, ref);
    }
    const ids = new Set();
    for (let k = 0; k < data.objs.length; k++) {
      const o = cleanItem(data.objs[k]);
      const sig = data.sigs[k], ref = forms.get(k);
      if (typeof sig !== 'string' || !ID.test(sig) || !(ref instanceof PDFRef)) throw new Error('bad drawing entry');
      const form = ctx.lookup(ref);
      if (!(form instanceof PDFStream) || nameOf(form.dict.get(N('Subtype'))) !== 'Form' || nameOf(form.dict.get(N(SIG_KEY))) !== sig) throw new Error('a drawing is missing or is not ours');
      if (ids.has(o.id)) throw new Error('two items with one id');
      ids.add(o.id);
      if (o.type === 'image' && !info.assets.has(o.asset)) throw new Error('an item names a picture that is not stored');
      info.items.push({ o, sig, ref, text: itemText(o) });
    }
    if (info.state === 'drawn') {
      // The placing stream must still be one of the page's content streams, still be ours, and
      // still place exactly these drawings, in this order, through the page's resources.
      if (!contentRefs(ctx, node).some((r) => sameRef(r, info.layerRef))) throw new Error('the layer is no longer part of the page');
      const stream = ctx.lookup(info.layerRef);
      if (!(stream instanceof PDFStream) || !stream.dict.has(N(LAYER_MARK))) throw new Error('the layer is not ours');
      const text = new TextDecoder('latin1').decode(streamBytes(stream));
      if (!/^\s*(?:q\s+\/[^\s/<>()[\]{}%]+\s+Do\s+Q\s*)*$/.test(text)) throw new Error('the layer was changed');
      const names = [...text.matchAll(/\/([^\s/<>()[\]{}%]+)\s+Do/g)].map((m) => m[1]);
      if (names.length !== info.items.length) throw new Error('the layer was changed');
      const xo = xobjectsOf(ctx, node);
      names.forEach((nm, k) => {
        if (/#/.test(nm)) throw new Error('the layer was changed');
        const key = N(nm);
        const placed = xo ? xo.get(key) : null;
        // What the page places must be the drawing recorded for this item. A program that copied
        // the file may have made two copies of it; the one that is placed carries the same token.
        if (!sameRef(placed, info.items[k].ref)) {
          const form = placed instanceof PDFRef ? ctx.lookup(placed) : null;
          if (!(form instanceof PDFStream) || nameOf(form.dict.get(N('Subtype'))) !== 'Form' || nameOf(form.dict.get(N(SIG_KEY))) !== info.items[k].sig) throw new Error('the layer no longer points at its drawings');
          info.items[k].placed = placed;
        }
        info.names.push(key);
      });
    }
    info.valid = true;
  } catch (err) {
    info.why = String((err && err.message) || err);
    info.items = [];
    info.assets = new Map();
    info.names = [];
  }
  return info;
}

/** Take a checked, drawn layer off the page, so the items can be shown and edited as objects instead. */
export function takeLayer(ctx, node, info) {
  // Where the file holds two copies of a drawing, keep the one the page really shows.
  const relinked = info.items.filter((it) => it.placed);
  const old = relinked.length ? reach(ctx, [info.priv]) : null;
  if (relinked.length) {
    const forms = info.priv.lookup(N('Forms'), PDFArray);
    info.items.forEach((it, k) => { if (it.placed) { forms.set(k, it.placed); it.ref = it.placed; delete it.placed; } });
  }
  const arr = ownContents(ctx, node);
  for (let k = arr.size() - 1; k >= 0; k--) if (sameRef(arr.get(k), info.layerRef)) arr.remove(k);
  const xo = xobjectsOf(ctx, node);
  if (xo) for (const key of info.names) xo.delete(key);
  ctx.delete(info.layerRef);
  info.priv.delete(N('Layer'));
  info.state = 'taken';
  info.layerRef = null;
  if (old) sweep(ctx, old);
}

/** Forget that a page has anything of ours. What is drawn on it stays, as ordinary page content. */
export function forgetLayer(ctx, node, info = null) {
  if (info && info.layerRef) {
    const stream = ctx.lookup(info.layerRef);
    if (stream instanceof PDFStream) stream.dict.delete(N(LAYER_MARK));
  }
  const found = privateOf(ctx, node);
  if (!found) return;
  found.piece.delete(N(APP_KEY));
  if (!found.piece.keys().length) node.delete(N('PieceInfo'));
}

// ---- writing ---------------------------------------------------------------------------------------------
/** The resources of one drawing: its own fonts, pictures and transparency settings. */
export class Scope {
  constructor(ctx) { this.ctx = ctx; this.kinds = { Font: [], XObject: [], ExtGState: [] }; }

  add(kind, tag, value) {
    const key = N(`${tag}${this.kinds[kind].length}`);
    this.kinds[kind].push([key, value]);
    return key;
  }

  newFontDictionary(_tag, ref) { return this.add('Font', 'F', ref); }

  newXObject(_tag, ref) { return this.add('XObject', 'X', ref); }

  newExtGState(_tag, dict) { return this.add('ExtGState', 'G', dict); }

  dict() {
    const res = this.ctx.obj({});
    for (const [kind, list] of Object.entries(this.kinds)) {
      if (!list.length) continue;
      const d = this.ctx.obj({});
      for (const [key, value] of list) d.set(key, value);
      res.set(N(kind), d);
    }
    return res;
  }
}

/** One item's drawing, as an object of its own. `g` is the page's view geometry; `ops` draw in view coordinates. */
export function makeForm(ctx, g, sig, ops, scope) {
  const dict = ctx.obj({
    Type: 'XObject', Subtype: 'Form', FormType: 1,
    // Generous on purpose: an item may hang over the edge of the page, and nothing here should clip it.
    BBox: [-g.W, -g.H, 2 * g.W, 2 * g.H],
    Matrix: g.M,
  });
  dict.set(N('Resources'), scope.dict());
  dict.set(N(SIG_KEY), N(sig));
  return ctx.register(PDFContentStream.of(dict, ops, true));
}

/** A copy of the page's resources that belongs to this page alone, so names added here reach no other page. */
function ownXObjects(ctx, node) {
  let res = null;
  try { res = ctx.lookupMaybe(node.getInheritableAttribute(N('Resources')), PDFDict); } catch { res = null; }
  const own = res ? res.clone(ctx) : ctx.obj({});
  node.set(N('Resources'), own);
  let xo = null;
  try { xo = own.lookupMaybe(N('XObject'), PDFDict); } catch { xo = null; }
  const mine = xo ? xo.clone(ctx) : ctx.obj({});
  own.set(N('XObject'), mine);
  return mine;
}

/**
 * Write a page's added content. `permanent` is a list of drawing operators (in view coordinates)
 * that become ordinary page content for good; `entries` are the editable items, each
 * { o, sig, ref } with `ref` its drawing; `assets` maps picture ids to their image objects.
 * `was` is what readLayer found before (in the 'taken' state), or null.
 */
export function writeLayer(ctx, node, g, { was = null, permanent = [], entries = [], assets = new Map(), wrapOps }) {
  const arr = ownContents(ctx, node);
  let wrap = was && was.state === 'taken' ? was.wrap : null;
  forgetLayer(ctx, node);
  if (!permanent.length && !entries.length) return;
  // What is added must not inherit whatever the page's own content left behind (a shifted or
  // scaled coordinate system, a clip): the existing content is put between "save" and "restore".
  // That is done once; the two little streams are remembered so later saves do not add more.
  const n = arr.size();
  const wrapped = !!wrap && n >= 2 && sameRef(arr.get(0), wrap[0]) && sameRef(arr.get(n - 1), wrap[1]);
  if (!wrapped) {
    wrap = null;
    if (n) {
      wrap = [ctx.register(ctx.stream('q\n')), ctx.register(ctx.stream('\nQ\n'))];
      arr.insert(0, wrap[0]);
      arr.push(wrap[1]);
    }
  }
  if (permanent.length) {
    arr.push(ctx.register(ctx.contentStream([...wrapOps.open(g.M), ...permanent, ...wrapOps.close()])));
    wrap = null; // the page now ends with new content, which a later layer must be shielded from as well
  }
  if (!entries.length) return;
  const xo = ownXObjects(ctx, node);
  const names = entries.map((e) => { const key = xo.uniqueKey('InSysFm'); xo.set(key, e.ref); return key; });
  const layerDict = {};
  layerDict[LAYER_MARK] = true;
  const layerRef = ctx.register(ctx.stream(`${names.map((key) => `q ${key.toString()} Do Q`).join('\n')}\n`, layerDict));
  arr.push(layerRef);

  const ids = [...new Set(entries.filter((e) => e.o.type === 'image').map((e) => e.o.asset))];
  const data = { v: VERSION, app: 'InSys PDF Editor', M: g.M, W: g.W, H: g.H, objs: entries.map((e) => e.o), sigs: entries.map((e) => e.sig), assets: ids };
  const dataDict = {};
  dataDict[DATA_MARK] = true;
  const dataRef = ctx.register(ctx.flateStream(new TextEncoder().encode(JSON.stringify(data)), dataDict));
  const priv = ctx.obj({ V: VERSION, Layer: layerRef, Data: dataRef, Forms: entries.map((e) => e.ref), Assets: ids.map((id) => assets.get(id)) });
  if (wrap) priv.set(N('Q'), ctx.obj(wrap));
  const now = PDFString.fromDate(new Date());
  const mine = ctx.obj({});
  mine.set(N('LastModified'), now);
  mine.set(N('Private'), priv);
  let piece = null;
  try { piece = node.lookupMaybe(N('PieceInfo'), PDFDict); } catch { piece = null; }
  if (!piece) { piece = ctx.obj({}); node.set(N('PieceInfo'), piece); }
  piece.set(N(APP_KEY), mine);
  node.set(N('LastModified'), now);
}

// ---- cleaning out what is no longer used ---------------------------------------------------------------
/** Every object that can be reached from `roots`, as a map from object number to its reference. */
export function reach(ctx, roots, blocked = new Set()) {
  const seen = new Map();
  const stack = [];
  const push = (o) => { if (o) stack.push(o); };
  for (const r of roots) push(r);
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFRef) {
      if (seen.has(o.objectNumber) || blocked.has(o.objectNumber)) continue;
      seen.set(o.objectNumber, o);
      push(ctx.lookup(o));
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) push(v);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) push(o.get(i));
    } else if (o instanceof PDFStream) {
      push(o.dict);
    }
  }
  return seen;
}

/**
 * Remove what the old layers held and nothing uses any more: the drawing of an item that was
 * deleted or changed, a picture that was taken off the page, a font no text needs now. So that
 * what the user deleted really leaves the file. `old` is the map reach() gave for the old layers.
 */
export function sweep(ctx, old) {
  if (!old.size) return 0;
  const live = reach(ctx, ['Root', 'Info', 'Encrypt'].map((k) => ctx.trailerInfo[k]));
  let removed = 0;
  for (const [number, ref] of old) if (!live.has(number)) { ctx.delete(ref); removed++; }
  return removed;
}

// ---- a quick look, without reading the file as a PDF --------------------------------------------------------
const NEEDLE = new TextEncoder().encode(`/${DATA_MARK}`);
/**
 * Does this file hold items written by this app? The mark sits in the dictionary of a stream, and
 * those are always stored in the clear, also in a protected file. It is there whether the layer is
 * drawn into the page (a saved file) or taken off it (the state of a document while it is open).
 */
export function hasLayerMark(bytes) {
  const first = NEEDLE[0], n = NEEDLE.length;
  let at = bytes.indexOf(first);
  while (at !== -1 && at + n <= bytes.length) {
    let k = 1;
    while (k < n && bytes[at + k] === NEEDLE[k]) k++;
    if (k === n) return true;
    at = bytes.indexOf(first, at + 1);
  }
  return false;
}
