// Opens a PowerPoint file (.pptx, .potx, .ppsx and their macro kinds) as a deck.
//
// The rule this follows: what Slides does not understand is not lost. Every part of the file
// stays in `deck.pkg` as it was. Each slide, layout, master and theme remembers the part it
// came from and a signature of what was read from it (`src`), so that a part nobody changed
// is written back byte for byte; so does each shape. Pieces this app has no model for are
// kept as text in `x` fields. In that text a relationship id is replaced by a marker
// (@@12@@) that points into `deck.rels`, so the piece can be put into another part.
import { unzipSync } from '../../vendor/fflate.js';
import { NS, parseXml, normalizePrefixes, kids, kid, path, attr, intAttr, boolAttr, textOf, descendants, serialize, neededDeclarations, scopes } from './xml.js';
import { emptyDeck, newId, walkShapes, isEmptyText } from './model.js';
import { parseRels, relsPathOf, relKind, kindOfMainType, extOf } from './opc.js';
import { addMedia, typeOfExt } from './media.js';
import { readColor, readFill, readFillEl, isFillTag, readLine, readEffects, readXfrm, readGeom, readTextBody, readListStyle, readStyle } from './dml-read.js';
import { readChart } from './chart-read.js';

export class FileError extends Error {
  constructor(code, message) { super(message); this.code = code; this.name = 'FileError'; }
}
/** The signature of a piece of the deck: it changes when anything in the piece does. */
export const sigOf = (obj) => JSON.stringify(obj, (k, v) => (k === 'src' || k === 'notesSrc' || k === 'notes' ? undefined : v));
export const notesSig = (notes) => JSON.stringify(notes || null);

const decoder = new TextDecoder('utf-8');
export function partText(bytes) {
  if (!bytes) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return decoder.decode(bytes);
}
const TABLE_URI = 'http://schemas.openxmlformats.org/drawingml/2006/table';

/** Read a file. Returns { deck, warnings } or throws a FileError whose message can be shown as it is. */
export function readPptx(bytes, { limit = 1.5e9 } = {}) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    // The old binary container: either a password-protected file or a .ppt from before 2007.
    const name = [...'EncryptedPackage'].flatMap((c) => [c.charCodeAt(0), 0]);
    let locked = false;
    outer: for (let i = 0; i + name.length <= bytes.length; i++) { for (let j = 0; j < name.length; j++) if (bytes[i + j] !== name[j]) continue outer; locked = true; break; }
    if (locked) throw new FileError('password', 'This file is protected with a password, and InSys Slides cannot open protected files yet. Open it in PowerPoint, remove the password (File, Info, Protect Presentation), save, and open that copy here.');
    throw new FileError('old', 'This is an old PowerPoint file (.ppt), which InSys Slides cannot open yet. Open it in PowerPoint or LibreOffice and save it as .pptx, then open that copy here.');
  }
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new FileError('type', 'This is not a PowerPoint file.');
  let files, total = 0;
  try {
    files = unzipSync(bytes, { filter: (f) => { total += f.originalSize; if (total > limit) throw new FileError('big', 'This file is too large to open.'); return !f.name.endsWith('/'); } });
  } catch (e) {
    if (e instanceof FileError) throw e;
    throw new FileError('damaged', 'This file is damaged and cannot be opened.');
  }
  const deck = emptyDeck();
  for (const [name, data] of Object.entries(files)) deck.pkg.set(name, data);
  const lower = new Map([...deck.pkg.keys()].map((k) => [k.toLowerCase(), k]));
  const st = {
    deck, warnings: [], relKeys: new Map(), mediaByPath: new Map(), themeByPath: new Map(), slideIdByPath: new Map(), layoutIdByPath: new Map(),
    name: (p) => (deck.pkg.has(p) ? p : lower.get(String(p).toLowerCase()) || null),
    file: (p) => { const n = st.name(p); return n ? deck.pkg.get(n) : null; },
    xml: (p) => { const b = st.file(p); if (!b) return null; try { return normalizePrefixes(parseXml(partText(b))); } catch { st.warnings.push(`A part of the file could not be read: ${p}`); return null; } },
    rels: (p) => parseRels(partText(st.file(p === '' ? '_rels/.rels' : relsPathOf(p))), p),
  };

  // what kind of thing each part is
  const types = st.xml('[Content_Types].xml');
  if (!types) throw new FileError('damaged', 'This file is damaged and cannot be opened.');
  for (const el of kids(types)) {
    if (/Default$/.test(el.name)) deck.ctypes.defaults[String(attr(el, 'Extension', '')).toLowerCase()] = attr(el, 'ContentType', '');
    else if (/Override$/.test(el.name)) deck.ctypes.overrides[String(attr(el, 'PartName', '')).replace(/^\//, '')] = attr(el, 'ContentType', '');
  }
  st.typeOf = (p) => deck.ctypes.overrides[p] || deck.ctypes.defaults[extOf(p)] || '';

  const rootRels = st.rels('');
  const docRel = Object.values(rootRels).find((r) => relKind(r.type) === 'officeDocument');
  const main = docRel ? st.name(docRel.target) : null;
  const pres = main ? st.xml(main) : null;
  const kind = main ? kindOfMainType(st.typeOf(main)) || 'pptx' : null;
  if (!pres || pres.name !== 'p:presentation') throw new FileError('type', 'This is not a PowerPoint file.');
  deck.meta.kind = kind;
  deck.meta.main = main;
  const presRels = st.rels(main);
  const pctx = partCtx(st, main, pres, presRels);

  // presentation.xml: sizes, the order of the slides, and everything else kept as it is
  const sz = kid(pres, 'p:sldSz');
  if (sz) deck.meta.size = { w: intAttr(sz, 'cx', 12192000), h: intAttr(sz, 'cy', 6858000), type: attr(sz, 'type') };
  const nsz = kid(pres, 'p:notesSz');
  if (nsz) deck.meta.notesSize = { w: intAttr(nsz, 'cx', 6858000), h: intAttr(nsz, 'cy', 9144000) };
  deck.meta.firstSlideNum = intAttr(pres, 'firstSlideNum', 1);
  deck.meta.rtl = boolAttr(pres, 'rtl', false);
  deck.meta.presAttrs = Object.fromEntries(Object.entries(pres.attrs).filter(([k]) => !k.startsWith('xmlns') && k !== 'mc:Ignorable'));
  deck.meta.defaultText = readListStyle(kid(pres, 'p:defaultTextStyle'), pctx);
  deck.meta.x = {};
  for (const el of kids(pres)) if (!['p:sldMasterIdLst', 'p:sldIdLst', 'p:sldSz', 'p:notesSz', 'p:defaultTextStyle'].includes(el.name)) deck.meta.x[el.name] = pctx.raw(el);
  if (kid(pres, 'p:defaultTextStyle')) deck.meta.dts = { raw: pctx.raw(kid(pres, 'p:defaultTextStyle')), sig: JSON.stringify(deck.meta.defaultText) };
  // other parts the presentation points at (its properties, the notes master, fonts...), kept by their relationship
  deck.meta.rels = Object.entries(presRels).filter(([, r]) => !['slide', 'slideMaster'].includes(relKind(r.type))).map(([id, r]) => ({ id, ...r }));
  deck.meta.rootRels = Object.entries(rootRels).map(([id, r]) => ({ id, ...r }));

  const tableStyles = Object.values(presRels).find((r) => relKind(r.type) === 'tableStyles');
  if (tableStyles) readTableStyles(st, tableStyles.target);

  for (const el of kids(kid(pres, 'p:sldMasterIdLst'), 'p:sldMasterId')) {
    const rel = presRels[attr(el, 'r:id')];
    if (rel && st.name(rel.target)) readMaster(st, st.name(rel.target), intAttr(el, 'id', 0), attr(el, 'r:id'));
  }
  if (!Object.keys(deck.masters).length) throw new FileError('damaged', 'This file is damaged: it has no slide master.');

  const slideEls = [];
  for (const el of kids(kid(pres, 'p:sldIdLst'), 'p:sldId')) {
    const rel = presRels[attr(el, 'r:id')];
    const p = rel ? st.name(rel.target) : null;
    if (!p || st.slideIdByPath.has(p)) continue;
    const id = newId(deck, 's');
    st.slideIdByPath.set(p, id);
    slideEls.push({ id, path: p, fileId: intAttr(el, 'id', 0), rid: attr(el, 'r:id') });
  }
  let maxFileId = 255;
  for (const s of slideEls) {
    const slide = readSlide(st, s);
    if (!slide) continue;
    deck.slides[s.id] = slide;
    deck.order.push(s.id);
    maxFileId = Math.max(maxFileId, s.fileId);
  }
  deck.meta.nextFileId = maxFileId + 1;

  // title and author
  const coreRel = Object.values(rootRels).find((r) => relKind(r.type) === 'core-properties');
  const core = coreRel ? st.xml(coreRel.target) : null;
  if (core) { deck.meta.title = textOf(kid(core, 'dc:title')); deck.meta.author = textOf(kid(core, 'dc:creator')); deck.meta.created = textOf(kid(core, 'dcterms:created')); }
  deck.meta.src = { sig: presSig(deck) };
  return { deck, warnings: st.warnings };
}
/** What presentation.xml says that this app can change: when this is as it was, the part is written back as it was. */
export function presSig(deck) {
  const m = deck.meta;
  return JSON.stringify([m.size, m.notesSize, m.firstSlideNum, m.rtl, m.defaultText, deck.order.map((id) => deck.slides[id].fileId), Object.values(deck.masters).map((x) => [x.fileId, x.layoutIds.map((l) => deck.layouts[l].fileId)]), m.x]);
}

// ---- one part ---------------------------------------------------------------------------------
// Every part this app writes declares these three itself, so kept pieces need not carry them.
const STANDARD = { 'xmlns:a': NS.a, 'xmlns:p': NS.p, 'xmlns:r': NS.r };
function needed(el, scope) {
  const out = neededDeclarations(el, scope);
  for (const [k, v] of Object.entries(STANDARD)) if (out[k] === v) delete out[k];
  return out;
}
function keepRel(st, rel) {
  const key = `${rel.type}\n${rel.target}\n${rel.mode}`;
  let n = st.relKeys.get(key);
  if (n === undefined) { n = st.deck.rels.length; st.deck.rels.push({ type: rel.type, target: rel.target, mode: rel.mode }); st.relKeys.set(key, n); }
  return n;
}
const keepRaw = (st, xml) => { const k = `r${st.deck.raw.size + 1}`; st.deck.raw.set(k, xml); return k; };
function partCtx(st, partPath, root, rels = st.rels(partPath)) {
  const sc = scopes(root);
  const mark = (rel) => `@@${st.deck.meta.tok}.${keepRel(st, rel)}@@`;
  const tok = (name, value) => (name.startsWith('r:') && rels[value] ? mark(rels[value]) : value);
  const ctx = {
    st, path: partPath, rels,
    raw: (el) => serialize(el, tok, needed(el, sc.get(el) || {})),
    relTok: (id) => (rels[id] ? mark(rels[id]) : null),
    media(id) {
      const rel = rels[id];
      if (!rel || rel.mode === 'External') return null;
      const name = st.name(rel.target);
      if (!name) return null;
      if (!st.mediaByPath.has(name)) st.mediaByPath.set(name, addMedia(st.deck, st.file(name), { path: name, name: name.slice(name.lastIndexOf('/') + 1), type: st.typeOf(name) || typeOfExt(extOf(name)) }));
      return st.mediaByPath.get(name);
    },
    link(el) {
      const id = attr(el, 'r:id'), action = attr(el, 'action', '');
      const rel = id ? rels[id] : null;
      const l = {};
      if (action.startsWith('ppaction://hlinksldjump') && rel && st.slideIdByPath.has(st.name(rel.target))) l.slide = st.slideIdByPath.get(st.name(rel.target));
      else if (action.startsWith('ppaction://hlinkshowjump')) l.action = (/jump=(\w+)/.exec(action) || [])[1] || 'nextslide';
      else if (!action && rel && rel.mode === 'External') l.url = rel.target;
      else if (action === 'ppaction://hlinkfile' && rel && rel.mode === 'External') l.file = rel.target;
      else if (!action && !rel) return null;
      else l.other = { action, rel: rel ? mark(rel) : null };
      if (attr(el, 'tooltip')) l.tip = attr(el, 'tooltip');
      for (const k of ['history', 'highlightClick', 'endSnd', 'tgtFrame', 'invalidUrl']) if (attr(el, k) !== null) (l.xa ||= {})[k] = attr(el, k);
      for (const c of kids(el)) (l.x ||= []).push(ctx.raw(c));
      return l;
    },
  };
  return ctx;
}

function readTheme(st, p) {
  if (st.themeByPath.has(p)) return st.themeByPath.get(p);
  const root = st.xml(p);
  const id = newId(st.deck, 't');
  const theme = { id, name: root ? attr(root, 'name', '') : '', colors: {}, fonts: { major: { latin: 'Arial', ea: '', cs: '' }, minor: { latin: 'Arial', ea: '', cs: '' } }, fmt: { fills: [], lines: [], effects: [], bgFills: [] } };
  if (root) {
    const ctx = partCtx(st, p, root);
    const te = kid(root, 'a:themeElements');
    const clr = kid(te, 'a:clrScheme');
    theme.colorsName = attr(clr, 'name', '');
    for (const c of kids(clr)) {
      const col = kid(c, 'a:srgbClr'), sys = kid(c, 'a:sysClr');
      theme.colors[c.name.slice(2)] = String(col ? attr(col, 'val', '000000') : sys ? attr(sys, 'lastClr', attr(sys, 'val') === 'window' ? 'FFFFFF' : '000000') : '000000').toUpperCase();
    }
    const fs = kid(te, 'a:fontScheme');
    theme.fontsName = attr(fs, 'name', '');
    for (const which of ['major', 'minor']) {
      const f = kid(fs, `a:${which}Font`);
      if (!f) continue;
      theme.fonts[which] = { latin: attr(kid(f, 'a:latin'), 'typeface', 'Arial') || 'Arial', ea: attr(kid(f, 'a:ea'), 'typeface', ''), cs: attr(kid(f, 'a:cs'), 'typeface', '') };
      const more = kids(f).filter((c) => !['a:latin', 'a:ea', 'a:cs'].includes(c.name)).map((c) => ctx.raw(c)).join('');
      if (more) theme.fonts[which].x = more;
    }
    const fmt = kid(te, 'a:fmtScheme');
    theme.fmtName = attr(fmt, 'name', '');
    theme.fmt.fills = kids(kid(fmt, 'a:fillStyleLst')).filter((c) => isFillTag(c.name)).map((c) => readFillEl(c, ctx));
    theme.fmt.lines = kids(kid(fmt, 'a:lnStyleLst'), 'a:ln').map((c) => readLine(c, ctx) || {});
    theme.fmt.effects = kids(kid(fmt, 'a:effectStyleLst'), 'a:effectStyle').map((c) => readEffects(c, ctx) || {});
    theme.fmt.bgFills = kids(kid(fmt, 'a:bgFillStyleLst')).filter((c) => isFillTag(c.name)).map((c) => readFillEl(c, ctx));
    for (const c of kids(root)) if (c.name !== 'a:themeElements') (theme.x ||= {})[c.name] = ctx.raw(c);
  } else st.warnings.push('The theme of this file could not be read; default colours are used.');
  for (const [k, v] of Object.entries({ dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72' })) if (!theme.colors[k]) theme.colors[k] = v;
  if (root) theme.src = { path: p, sig: sigOf(theme) };
  st.deck.themes[id] = theme;
  st.themeByPath.set(p, theme);
  return theme;
}
const mapAttrs = (el) => Object.fromEntries(Object.entries(el.attrs).filter(([k]) => !k.startsWith('xmlns')));

/** What a slide, a layout and a master share: background, shapes and the pieces kept as they are. */
function readCommon(c, root, ctx, known) {
  const cSld = kid(root, 'p:cSld');
  if (attr(cSld, 'name')) c.name = attr(cSld, 'name');
  const bgEl = kid(cSld, 'p:bg');
  if (bgEl) {
    const pr = kid(bgEl, 'p:bgPr'), ref = kid(bgEl, 'p:bgRef');
    if (pr) {
      c.bg = { fill: readFill(pr, ctx) || { t: 'none' } };
      if (attr(pr, 'shadeToTitle')) c.bg.shade = attr(pr, 'shadeToTitle');
      for (const k of kids(pr)) if (!isFillTag(k.name)) (c.bg.x ||= {})[k.name] = ctx.raw(k);
    } else if (ref) c.bg = { ref: { idx: intAttr(ref, 'idx', 1001), ...(readColor(ref) ? { color: readColor(ref) } : {}) } };
    if (c.bg && attr(bgEl, 'bwMode')) c.bg.bw = attr(bgEl, 'bwMode');
  }
  const tree = kid(cSld, 'p:spTree');
  c.shapes = tree ? readShapes(tree, ctx) : [];
  const xs = {};
  const treeExt = tree ? kid(tree, 'p:extLst') : null;
  if (treeExt) xs.treeExt = ctx.raw(treeExt);
  for (const k of kids(cSld)) if (k.name !== 'p:bg' && k.name !== 'p:spTree') (xs.cSld ||= {})[k.name] = ctx.raw(k);
  for (const k of kids(root)) {
    if (known.includes(k.name) || k.name === 'p:cSld' || k.name === 'p:clrMapOvr') continue;
    if (k.name === 'mc:AlternateContent') {
      const what = descendants(k, 'p:transition').length ? 'transition' : descendants(k, 'p:timing').length ? 'timing' : null;
      if (what === 'transition') { c.transition = readTransition(descendants(k, 'p:transition'), ctx.raw(k)); continue; }
      if (what === 'timing') { xs.timing = ctx.raw(k); continue; }
    }
    if (k.name === 'p:transition') c.transition = readTransition([k], ctx.raw(k));
    else if (k.name === 'p:timing') xs.timing = ctx.raw(k);
    else if (k.name === 'p:hf') xs.hf = ctx.raw(k);
    else if (k.name === 'p:extLst') xs.ext = ctx.raw(k);
    else (xs.more ||= []).push(ctx.raw(k));
  }
  if (Object.keys(xs).length) c.keep = xs;
  const ovr = path(root, 'p:clrMapOvr', 'a:overrideClrMapping');
  if (ovr) c.clrMapOvr = mapAttrs(ovr);
}
const DIRS = { l: 'left', r: 'right', u: 'up', d: 'down', lu: 'left-up', ru: 'right-up', ld: 'left-down', rd: 'right-down' };
const KNOWN_TRANSITIONS = { 'p:cut': 'cut', 'p:fade': 'fade', 'p:push': 'push', 'p:wipe': 'wipe', 'p:split': 'split', 'p:cover': 'cover', 'p:pull': 'uncover', 'p:zoom': 'zoom' };
/**
 * A slide's transition. `els` are the <p:transition> elements found (PowerPoint writes one for
 * itself and a simpler one for older programs); `raw` is the piece of the file, kept so that
 * a transition nobody changes is written back as it was.
 */
function readTransition(els, raw) {
  const el = els[0];
  const t = { type: 'other', speed: attr(el, 'spd', 'fast'), click: boolAttr(el, 'advClick', true), raw };
  if (attr(el, 'advTm') !== null) t.after = intAttr(el, 'advTm', 0) / 1000;
  if (attr(el, 'p14:dur') !== null) t.dur = intAttr(el, 'p14:dur', 700) / 1000;
  // the first element that says a kind this app can play wins; the simpler copy is usually one of them
  for (const cand of els) {
    const k = kids(cand).find((c) => KNOWN_TRANSITIONS[c.name]);
    if (!k) continue;
    t.type = KNOWN_TRANSITIONS[k.name];
    if (t.type === 'split') { t.orient = attr(k, 'orient', 'horz'); t.dir = attr(k, 'dir', 'out'); }
    else if (t.type === 'zoom') t.dir = attr(k, 'dir', 'out');
    else if (t.type === 'push' || t.type === 'wipe') t.dir = DIRS[attr(k, 'dir', 'l')] || 'left';
    else if (t.type === 'cover' || t.type === 'uncover') t.dir = DIRS[attr(k, 'dir', 'l')] || 'left';
    else if (t.type === 'fade' && boolAttr(k, 'thruBlk')) t.black = true;
    if (cand !== el || kids(el).some((c) => !KNOWN_TRANSITIONS[c.name])) t.approx = true;   // PowerPoint itself plays something richer
    break;
  }
  if (t.type === 'other' && !kids(el).length) t.type = attr(el, 'advTm') !== null || attr(el, 'advClick') !== null ? 'none' : 'other';
  return t;
}

function readMaster(st, p, fileId, rid) {
  const root = st.xml(p);
  if (!root) return;
  const deck = st.deck;
  const ctx = partCtx(st, p, root);
  const themeRel = Object.values(ctx.rels).find((r) => relKind(r.type) === 'theme');
  const theme = themeRel && st.name(themeRel.target) ? readTheme(st, st.name(themeRel.target)) : readTheme(st, `${p}#no-theme`);
  const id = newId(deck, 'm');
  const master = { id, themeId: theme.id, name: theme.name || 'Master', fileId, layoutIds: [] };
  readCommon(master, root, ctx, ['p:clrMap', 'p:sldLayoutIdLst', 'p:txStyles']);
  const map = kid(root, 'p:clrMap');
  master.clrMap = map ? mapAttrs(map) : { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink' };
  if (boolAttr(root, 'preserve')) master.preserve = true;
  const tx = kid(root, 'p:txStyles');
  master.txStyles = { title: readListStyle(kid(tx, 'p:titleStyle'), ctx), body: readListStyle(kid(tx, 'p:bodyStyle'), ctx), other: readListStyle(kid(tx, 'p:otherStyle'), ctx) };
  const txExt = kid(tx, 'p:extLst');
  if (txExt) (master.keep ||= {}).txExt = ctx.raw(txExt);
  deck.masters[id] = master;
  for (const el of kids(kid(root, 'p:sldLayoutIdLst'), 'p:sldLayoutId')) {
    const rel = ctx.rels[attr(el, 'r:id')];
    const lp = rel ? st.name(rel.target) : null;
    if (!lp || st.layoutIdByPath.has(lp)) continue;
    const lroot = st.xml(lp);
    if (!lroot) continue;
    const lctx = partCtx(st, lp, lroot);
    const layout = { id: newId(deck, 'l'), masterId: id, name: '', type: attr(lroot, 'type', 'cust'), showMasterSp: boolAttr(lroot, 'showMasterSp', true), fileId: intAttr(el, 'id', 0) };
    for (const k of ['preserve', 'userDrawn']) if (boolAttr(lroot, k)) layout[k] = true;
    if (attr(lroot, 'matchingName')) layout.matchingName = attr(lroot, 'matchingName');
    readCommon(layout, lroot, lctx, []);
    layout.name = layout.name || 'Layout';
    layout.src = { path: lp, sig: sigOf(layout) };
    deck.layouts[layout.id] = layout;
    master.layoutIds.push(layout.id);
    st.layoutIdByPath.set(lp, layout.id);
  }
  master.src = { path: p, rid, sig: sigOf(master) };
}

function readSlide(st, { id, path: p, fileId, rid }) {
  const root = st.xml(p);
  if (!root) return null;
  const deck = st.deck;
  const ctx = partCtx(st, p, root);
  const layoutRel = Object.values(ctx.rels).find((r) => relKind(r.type) === 'slideLayout');
  let layoutId = layoutRel ? st.layoutIdByPath.get(st.name(layoutRel.target)) : null;
  if (!layoutId) { layoutId = Object.keys(deck.layouts)[0]; st.warnings.push('A slide did not say which layout it uses; the first layout was used.'); }
  if (!layoutId) return null;
  const slide = { id, layoutId, fileId };
  readCommon(slide, root, ctx, []);
  delete slide.name;
  if (boolAttr(root, 'show', true) === false) slide.hidden = true;
  if (boolAttr(root, 'showMasterSp', true) === false) slide.showMasterSp = false;
  if (attr(root, 'showMasterPhAnim') !== null) slide.phAnim = boolAttr(root, 'showMasterPhAnim');
  // speaker notes
  const notesRel = Object.values(ctx.rels).find((r) => relKind(r.type) === 'notesSlide');
  const np = notesRel ? st.name(notesRel.target) : null;
  const nroot = np ? st.xml(np) : null;
  if (nroot) {
    const nctx = partCtx(st, np, nroot);
    const sps = descendants(nroot, 'p:sp');
    const body = sps.find((sp) => attr(path(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph'), 'type') === 'body') || sps.find((sp) => { const ph = path(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph'); return ph && !['sldImg', 'sldNum', 'dt', 'ftr', 'hdr'].includes(attr(ph, 'type', 'body')); });
    const text = body ? readTextBody(kid(body, 'p:txBody'), nctx) : null;
    if (text && !isEmptyText(text)) slide.notes = text;
    slide.notesSrc = { path: np, sig: notesSig(slide.notes) };
  }
  slide.src = { path: p, rid, sig: sigOf(slide) };
  return slide;
}

// ---- shapes -----------------------------------------------------------------------------------
function readShapes(tree, ctx) {
  const out = [];
  const used = new Set();
  for (const el of kids(tree)) {
    let s = null;
    if (el.name === 'p:sp') s = readSp(el, ctx);
    else if (el.name === 'p:pic') s = readPic(el, ctx);
    else if (el.name === 'p:cxnSp') s = readCxn(el, ctx);
    else if (el.name === 'p:grpSp') s = readGrp(el, ctx);
    else if (el.name === 'p:graphicFrame') s = readFrame(el, ctx);
    else if (el.name === 'mc:AlternateContent' || el.name === 'p:contentPart') s = readAlt(el, ctx);
    if (!s) continue;
    s.src = { k: keepRaw(ctx.st, ctx.raw(el)) };
    out.push(s);
  }
  // ids must be whole numbers and differ; a file that breaks this gets fresh ones (and is then written afresh)
  walkShapes(out, (s) => { if (!Number.isInteger(s.id) || s.id < 1 || used.has(s.id)) s.id = 0; else used.add(s.id); });
  let next = Math.max(1, ...used) + 1, fixed = false;
  walkShapes(out, (s) => { if (!s.id) { s.id = next++; fixed = true; } });
  if (fixed) walkShapes(out, (s) => { delete s.src; });
  for (const s of out) if (s.src) s.src.sig = sigOf(s);
  return out;
}
/** <p:nvSpPr> and its like: id, name, alt text, link, placeholder; the rest is kept. */
function readNv(s, nv, ctx) {
  const all = kids(nv);
  const c = all[0], d = all[1], nvPr = kid(nv, 'p:nvPr');
  const xs = {};
  s.id = intAttr(c, 'id', 0);
  s.name = attr(c, 'name', '');
  if (attr(c, 'descr')) s.descr = attr(c, 'descr');
  if (attr(c, 'title')) s.title = attr(c, 'title');
  if (boolAttr(c, 'hidden')) s.hidden = true;
  for (const k of kids(c)) {
    const l = k.name === 'a:hlinkClick' ? ctx.link(k) : null;
    if (l) s.link = l; else (xs.c ||= []).push(ctx.raw(k));
  }
  if (d && d !== nvPr) {
    if (d.name === 'p:cNvCxnSpPr') {
      const st = kid(d, 'a:stCxn'), en = kid(d, 'a:endCxn');
      if (st) s.st = { id: intAttr(st, 'id', 0), idx: intAttr(st, 'idx', 0) };
      if (en) s.end = { id: intAttr(en, 'id', 0), idx: intAttr(en, 'idx', 0) };
      const rest = kids(d).filter((k) => k.name !== 'a:stCxn' && k.name !== 'a:endCxn').map((k) => ctx.raw(k)).join('');
      if (rest) xs.dk = rest;
    } else if (kids(d).length || Object.keys(d.attrs).some((k) => k !== 'txBox')) xs.d = ctx.raw(d);
    if (boolAttr(d, 'txBox')) s.txBox = true;
  }
  if (nvPr) {
    const ph = kid(nvPr, 'p:ph');
    if (ph) {
      s.ph = {};
      if (attr(ph, 'type')) s.ph.type = attr(ph, 'type');
      if (attr(ph, 'idx') !== null) s.ph.idx = intAttr(ph, 'idx', 0);
      for (const k of ['orient', 'sz']) if (attr(ph, k)) s.ph[k] = attr(ph, k);
      if (boolAttr(ph, 'hasCustomPrompt')) s.ph.prompt = true;
      if (kids(ph).length) xs.ph = kids(ph).map((k) => ctx.raw(k)).join('');
    }
    const pa = mapAttrs(nvPr);
    if (Object.keys(pa).length) xs.pa = pa;
    const rest = kids(nvPr).filter((k) => k.name !== 'p:ph');
    if (rest.length) xs.p = rest.map((k) => ctx.raw(k)).join('');
    if (rest.some((k) => /^a:(videoFile|quickTimeFile)$/.test(k.name))) s.av = 'video';
    else if (rest.some((k) => /^a:(audioFile|wavAudioFile|audioCd)$/.test(k.name))) s.av = 'audio';
  }
  if (Object.keys(xs).length) (s.keep ||= {}).nv = xs;
}
function readSpPr(s, spPr, ctx) {
  if (!spPr) return;
  const xf = readXfrm(kid(spPr, 'a:xfrm'));
  if (xf) Object.assign(s, xf);
  const geom = readGeom(spPr);
  if (geom) s.geom = geom;
  const fill = readFill(spPr, ctx);
  if (fill) s.fill = fill;
  const ln = readLine(kid(spPr, 'a:ln'), ctx);
  if (ln) s.line = ln;
  const fx = readEffects(spPr, ctx);
  if (fx) s.fx = fx;
  const xs = {};
  for (const k of kids(spPr)) if (['a:scene3d', 'a:sp3d', 'a:extLst'].includes(k.name)) xs[k.name] = ctx.raw(k);
  if (attr(spPr, 'bwMode')) xs.bwMode = attr(spPr, 'bwMode');
  if (Object.keys(xs).length) (s.keep ||= {}).sp = xs;
}
function readTail(s, el, ctx) {
  const style = readStyle(kid(el, 'p:style'));
  if (style) s.style = style;
  const ext = kid(el, 'p:extLst');
  if (ext) (s.keep ||= {}).ext = ctx.raw(ext);
  const a = mapAttrs(el);
  if (Object.keys(a).length) (s.keep ||= {}).attrs = a;
}
function readSp(el, ctx) {
  const s = { kind: 'sp' };
  readNv(s, kid(el, 'p:nvSpPr'), ctx);
  readSpPr(s, kid(el, 'p:spPr'), ctx);
  readTail(s, el, ctx);
  const text = readTextBody(kid(el, 'p:txBody'), ctx);
  if (text) s.text = text;
  return s;
}
function readPic(el, ctx) {
  const s = { kind: 'pic' };
  readNv(s, kid(el, 'p:nvPicPr'), ctx);
  const bf = kid(el, 'p:blipFill'), blip = kid(bf, 'a:blip');
  s.media = blip ? ctx.media(attr(blip, 'r:embed')) : null;
  const bx = {};
  if (blip) {
    for (const [k, v] of Object.entries(blip.attrs)) if (k !== 'r:embed' && !k.startsWith('xmlns')) (bx.attrs ||= {})[k] = k.startsWith('r:') ? ctx.relTok(v) || v : v;
    for (const c of kids(blip)) {
      if (c.name === 'a:lum') { if (attr(c, 'bright') !== null) s.bright = intAttr(c, 'bright', 0) / 1000; if (attr(c, 'contrast') !== null) s.contrast = intAttr(c, 'contrast', 0) / 1000; }
      else if (c.name === 'a:alphaModFix') s.alpha = intAttr(c, 'amt', 100000) / 100000;
      else if (c.name === 'a:extLst') {
        for (const e of kids(c, 'a:ext')) {
          const svg = descendants(e, 'asvg:svgBlip')[0];
          if (svg) { const m = ctx.media(attr(svg, 'r:embed')); if (m) { s.svg = m; continue; } }
          (bx.exts ||= []).push(ctx.raw(e));
        }
      } else (bx.kids ||= []).push(ctx.raw(c));
    }
  }
  if (bf) {
    const a = mapAttrs(bf);
    if (Object.keys(a).length) bx.bf = a;
    const src = kid(bf, 'a:srcRect');
    if (src) { const r = { l: intAttr(src, 'l', 0), t: intAttr(src, 't', 0), r: intAttr(src, 'r', 0), b: intAttr(src, 'b', 0) }; if (r.l || r.t || r.r || r.b) s.crop = r; }
    for (const c of kids(bf)) if (!['a:blip', 'a:srcRect'].includes(c.name) && !(c.name === 'a:stretch' && serialize(c) === '<a:stretch><a:fillRect/></a:stretch>')) (bx.more ||= []).push(ctx.raw(c));
  }
  if (Object.keys(bx).length) (s.keep ||= {}).blip = bx;
  readSpPr(s, kid(el, 'p:spPr'), ctx);
  readTail(s, el, ctx);
  return s;
}
function readCxn(el, ctx) {
  const s = { kind: 'cxn' };
  readNv(s, kid(el, 'p:nvCxnSpPr'), ctx);
  readSpPr(s, kid(el, 'p:spPr'), ctx);
  readTail(s, el, ctx);
  return s;
}
function readGrp(el, ctx) {
  const s = { kind: 'grp' };
  readNv(s, kid(el, 'p:nvGrpSpPr'), ctx);
  readSpPr(s, kid(el, 'p:grpSpPr'), ctx);
  delete s.geom;
  const ext = kid(el, 'p:extLst');
  if (ext) (s.keep ||= {}).ext = ctx.raw(ext);
  s.children = readShapes(el, ctx);
  if (s.chW == null) { s.chX = s.x || 0; s.chY = s.y || 0; s.chW = s.w || 0; s.chH = s.h || 0; }
  return s;
}
function frameBox(s, el) {
  const xf = readXfrm(kid(el, 'p:xfrm'));
  if (xf) Object.assign(s, xf);
}
function readFrame(el, ctx) {
  const gd = path(el, 'a:graphic', 'a:graphicData');
  const uri = attr(gd, 'uri', '');
  const tbl = uri === TABLE_URI ? kid(gd, 'a:tbl') : null;
  if (tbl) return readTable(el, tbl, ctx);
  const st = ctx.st;
  const s = { kind: 'kept', what: /chart/.test(uri) ? 'chart' : /diagram/.test(uri) ? 'diagram' : /ole/.test(uri) ? 'object' : 'object' };
  readNv(s, kid(el, 'p:nvGraphicFramePr'), ctx);
  delete s.keep;                                 // a kept object is written from its own text, nothing is rebuilt
  frameBox(s, el);
  s.k = keepRaw(st, ctx.raw(el));
  try {
    if (s.what === 'chart') {
      const c = descendants(gd, 'c:chart')[0];
      const rel = c ? ctx.rels[attr(c, 'r:id')] : null;
      const root = rel ? st.xml(rel.target) : null;
      if (root) s.display = { chart: readChart(root) };
    } else if (s.what === 'diagram') {
      // the drawing PowerPoint made of the diagram is a part of its own, named by the diagram's data
      const ids = descendants(gd, 'dgm:relIds')[0];
      const dataRel = ids ? ctx.rels[attr(ids, 'r:dm')] : null;
      const data = dataRel ? st.xml(dataRel.target) : null;
      const extId = data ? attr(descendants(data, 'dsp:dataModelExt')[0], 'relId') : null;
      const drawRel = (extId && ctx.rels[extId]) || Object.values(ctx.rels).find((r) => relKind(r.type) === 'diagramDrawing');
      const drawing = drawRel ? st.file(drawRel.target) : null;
      if (drawing) {
        // the drawing uses the same shapes as a slide under another prefix
        const root = normalizePrefixes(parseXml(partText(drawing).replace(/(<\/?)dsp:/g, '$1p:')));
        const tree = descendants(root, 'p:spTree')[0];
        if (tree) s.display = { shapes: stripSrc(readShapes(tree, partCtx(st, drawRel.target, root))), box: { x: 0, y: 0, w: s.w || 0, h: s.h || 0 } };
      }
    } else {
      const pic = descendants(gd, 'p:pic')[0];
      if (pic) { const p = readPic(pic, ctx); s.display = { shapes: stripSrc([{ ...p, x: 0, y: 0, w: s.w, h: s.h }]), box: { x: 0, y: 0, w: s.w || 0, h: s.h || 0 } }; }
    }
  } catch { /* shown as a labelled box */ }
  return s;
}
const stripSrc = (shapes) => { walkShapes(shapes, (s) => { delete s.src; delete s.keep; }); return shapes; };
const ALT_NAMES = { a14: 'equation', am3d: '3D model', p14: 'object', cx1: 'chart', cx2: 'chart', cx4: 'chart', cx: 'chart', aink: 'ink', p159: 'object' };
/** A piece PowerPoint wrote twice: once for itself, once as a simpler copy for other programs. Slides shows the simpler copy and keeps both. */
function readAlt(el, ctx) {
  const st = ctx.st;
  const fallback = kid(el, 'mc:Fallback'), choice = kid(el, 'mc:Choice');
  const req = attr(choice, 'Requires', '').split(/\s+/)[0];
  const s = { kind: 'kept', what: el.name === 'p:contentPart' ? 'ink' : ALT_NAMES[req] || 'object' };
  if (choice && descendants(choice, 'p:contentPart').length) s.what = 'ink';
  if (choice && descendants(choice, 'a14:m').length) s.what = 'equation';
  const shapes = fallback ? readShapes(fallback, ctx) : [];
  const from = shapes[0] || (choice ? readShapes(choice, ctx)[0] : null);
  s.id = from ? from.id : 0;
  s.name = from ? from.name : '';
  if (from && from.descr) s.descr = from.descr;
  if (from) for (const k of ['x', 'y', 'w', 'h', 'rot', 'flipH', 'flipV']) if (from[k] != null) s[k] = from[k];
  if (!from || s.w == null) {
    // an object with no simpler copy: take its place from the first frame inside
    const xf = descendants(el, 'p:xfrm')[0] || descendants(el, 'a:xfrm')[0];
    const b = xf ? readXfrm(xf) : null;
    if (b) Object.assign(s, { x: b.x || 0, y: b.y || 0, w: b.w || 0, h: b.h || 0 });
    const c = descendants(el, 'p:cNvPr')[0];
    if (c && !s.id) { s.id = intAttr(c, 'id', 0); s.name = attr(c, 'name', ''); }
  }
  if (shapes.length) s.display = { shapes: stripSrc(shapes), box: { x: s.x || 0, y: s.y || 0, w: s.w || 0, h: s.h || 0 } };
  s.k = keepRaw(st, ctx.raw(el));
  return s;
}

function readTable(el, tbl, ctx) {
  const s = { kind: 'tbl' };
  readNv(s, kid(el, 'p:nvGraphicFramePr'), ctx);
  frameBox(s, el);
  const ext = kid(el, 'p:extLst');
  if (ext) (s.keep ||= {}).ext = ctx.raw(ext);
  const pr = kid(tbl, 'a:tblPr');
  s.look = {};
  for (const k of ['firstRow', 'firstCol', 'lastRow', 'lastCol', 'bandRow', 'bandCol']) s.look[k] = boolAttr(pr, k, false);
  if (boolAttr(pr, 'rtl')) s.look.rtl = true;
  const sid = kid(pr, 'a:tableStyleId');
  if (sid) s.look.styleId = textOf(sid).trim();
  const fill = pr ? readFill(pr, ctx) : undefined;
  if (fill) s.look.fill = fill;
  for (const k of kids(pr)) if (k.name !== 'a:tableStyleId' && !isFillTag(k.name)) (s.look.x ||= {})[k.name] = ctx.raw(k);
  s.cols = kids(kid(tbl, 'a:tblGrid'), 'a:gridCol').map((c) => intAttr(c, 'w', 0));
  s.rows = kids(tbl, 'a:tr').map((tr) => ({
    h: intAttr(tr, 'h', 0),
    cells: kids(tr, 'a:tc').map((tc) => {
      const cell = { text: readTextBody(kid(tc, 'a:txBody'), ctx) || { props: {}, lst: {}, paras: [{ pr: {}, runs: [], end: {} }] } };
      if (intAttr(tc, 'gridSpan', 1) > 1) cell.gridSpan = intAttr(tc, 'gridSpan', 1);
      if (intAttr(tc, 'rowSpan', 1) > 1) cell.rowSpan = intAttr(tc, 'rowSpan', 1);
      if (boolAttr(tc, 'hMerge')) cell.hMerge = true;
      if (boolAttr(tc, 'vMerge')) cell.vMerge = true;
      const tcPr = kid(tc, 'a:tcPr');
      if (tcPr) {
        for (const k of ['marL', 'marR', 'marT', 'marB']) if (attr(tcPr, k) !== null) (cell.props ||= {})[k] = intAttr(tcPr, k, 0);
        for (const k of ['anchor', 'vert', 'horzOverflow']) if (attr(tcPr, k) !== null) (cell.props ||= {})[k] = attr(tcPr, k);
        if (attr(tcPr, 'anchorCtr') !== null) (cell.props ||= {}).anchorCtr = boolAttr(tcPr, 'anchorCtr');
        const f = readFill(tcPr, ctx);
        if (f) cell.fill = f;
        for (const [name, key] of [['a:lnL', 'l'], ['a:lnR', 'r'], ['a:lnT', 't'], ['a:lnB', 'b'], ['a:lnTlToBr', 'tl'], ['a:lnBlToTr', 'bl']]) {
          const ln = readLine(kid(tcPr, name), ctx);
          if (ln) (cell.borders ||= {})[key] = ln;
        }
        for (const k of kids(tcPr)) if (!/^a:ln[A-Z]/.test(k.name) && !isFillTag(k.name)) (cell.x ||= {})[k.name] = ctx.raw(k);
      }
      const cext = kid(tc, 'a:extLst');
      if (cext) (cell.x ||= {})['tc:extLst'] = ctx.raw(cext);
      return cell;
    }),
  }));
  // every row has as many cells as there are columns
  for (const row of s.rows) while (row.cells.length < s.cols.length) row.cells.push({ text: { props: {}, lst: {}, paras: [{ pr: {}, runs: [], end: {} }] } });
  return s;
}

// ---- table styles -----------------------------------------------------------------------------
const STYLE_PARTS = ['wholeTbl', 'band1H', 'band2H', 'band1V', 'band2V', 'lastCol', 'firstCol', 'lastRow', 'seCell', 'swCell', 'firstRow', 'neCell', 'nwCell'];
/** One <a:tblStyle> to { id, name, parts: { wholeTbl: { text, fill, borders }, ... } }. */
export function readTableStyle(el, ctx) {
  const style = { id: attr(el, 'styleId', ''), name: attr(el, 'styleName', ''), parts: {} };
  for (const name of STYLE_PARTS) {
    const p = kid(el, `a:${name}`);
    if (!p) continue;
    const out = {};
    const tx = kid(p, 'a:tcTxStyle');
    if (tx) {
      const t = {};
      if (attr(tx, 'b')) t.b = attr(tx, 'b') === 'on';
      if (attr(tx, 'i')) t.i = attr(tx, 'i') === 'on';
      const c = readColor(tx) || readColor(kid(tx, 'a:fontRef'));
      if (c) t.color = c;
      const fr = kid(tx, 'a:fontRef');
      if (fr) t.font = attr(fr, 'idx', 'minor');
      if (Object.keys(t).length) out.text = t;
    }
    const tc = kid(p, 'a:tcStyle');
    if (tc) {
      const fillEl = kid(tc, 'a:fill'), fillRef = kid(tc, 'a:fillRef');
      if (fillEl) { const f = readFill(fillEl, ctx); if (f) out.fill = f; } else if (fillRef) out.fillRef = { idx: intAttr(fillRef, 'idx', 0), ...(readColor(fillRef) ? { color: readColor(fillRef) } : {}) };
      const bdr = kid(tc, 'a:tcBdr');
      for (const b of kids(bdr)) {
        const ln = kid(b, 'a:ln'), ref = kid(b, 'a:lnRef');
        const key = b.name.slice(2);
        if (ln) (out.borders ||= {})[key] = readLine(ln, ctx) || {};
        else if (ref) (out.borders ||= {})[key] = { ref: { idx: intAttr(ref, 'idx', 0), ...(readColor(ref) ? { color: readColor(ref) } : {}) } };
      }
    }
    style.parts[name] = out;
  }
  const bg = kid(el, 'a:tblBg');
  if (bg) { const f = readFill(bg, ctx); if (f) style.bg = f; }
  return style;
}
function readTableStyles(st, p) {
  const root = st.xml(p);
  if (!root) return;
  const ctx = partCtx(st, p, root);
  st.deck.meta.tableStylesPath = st.name(p);
  if (attr(root, 'def')) st.deck.meta.defaultTableStyle = attr(root, 'def');
  for (const el of kids(root, 'a:tblStyle')) { const s = readTableStyle(el, ctx); if (s.id) st.deck.tableStyles[s.id] = { ...s, raw: ctx.raw(el) }; }
}
