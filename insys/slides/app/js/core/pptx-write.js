// Saves a deck as a PowerPoint file.
//
// A deck that was opened from a file keeps that file's parts (deck.pkg). A slide, layout,
// master or theme that is as it was when read is written back from those bytes; one that
// changed is written afresh, and within it every shape that did not change is written from
// its own kept text. Parts nobody here understands (charts, embedded files, fonts, tags...)
// travel along because the parts that point at them are followed and copied.
import { zipSync, strToU8 } from '../../vendor/fflate.js';
import { NS, x, t as esc, XML_HEAD, parseXml, normalizePrefixes, serialize, kids, kid, path as xpath, attr, descendants } from './xml.js';
import { walkShapes, isEmptyText, DEFAULT_TABLE_STYLE } from './model.js';
import { REL, CT, MAIN_TYPES, isMacroKind, relKind, relsPathOf, parseRels, writeRels, extOf } from './opc.js';
import { typeOfExt } from './media.js';
import { sigOf, notesSig, presSig, partText } from './pptx-read.js';
import { writeColor, writeFill, writeLine, writeEffects, writeXfrm, writeGeom, writeTextBody, writeLevels, writeStyle } from './dml-write.js';
import { tableStyle, writeTableStyle } from './tablestyles.js';

const ROOT_NS = { 'xmlns:a': NS.a, 'xmlns:r': NS.r, 'xmlns:p': NS.p };
const TABLE_URI = 'http://schemas.openxmlformats.org/drawingml/2006/table';
const SHARED_OK = new Set(['image', 'slide', 'slideLayout', 'slideMaster', 'theme', 'notesMaster', 'hdphoto', 'audio', 'video', 'media', 'font', 'hyperlink', 'tags']);

/** Write a deck. Returns the bytes of the file. */
export function writePptx(deck, { kind = deck.meta.kind || 'pptx', thumbnail = null, now = new Date(), level = 6 } = {}) {
  const W = newWriter(deck, kind);
  const order = deck.order.map((id) => deck.slides[id]);

  // 1. where everything goes
  for (const t of Object.values(deck.themes)) W.place(t, 'ppt/theme/theme', 'xml');
  for (const m of Object.values(deck.masters)) W.place(m, 'ppt/slideMasters/slideMaster', 'xml');
  for (const l of Object.values(deck.layouts)) W.place(l, 'ppt/slideLayouts/slideLayout', 'xml');
  for (const s of order) W.place(s, 'ppt/slides/slide', 'xml');
  for (const s of order) W.slidePath.set(s.id, W.pathOf.get(s));
  fixFileIds(deck);

  // 2. which slides go back as they were; they keep what they point at for themselves
  const same = new Map();
  for (const s of order) {
    let ok = !!(s.src && W.orig(s.src.path) && sigOf(s) === s.src.sig);
    if (ok) for (const r of Object.values(W.origRels(s.src.path))) if (r.mode !== 'External' && relKind(r.type) === 'slide' && ![...W.slidePath.values()].includes(W.actual(r.target))) ok = false;
    same.set(s, ok);
    if (ok) for (const r of Object.values(W.origRels(s.src.path))) if (r.mode !== 'External') W.claims.set(W.actual(r.target) || r.target, s.src.path);
  }

  // 3. themes, masters, layouts
  for (const t of Object.values(deck.themes)) {
    const p = W.pathOf.get(t);
    if (t.src && W.orig(t.src.path) && sigOf(t) === t.src.sig) W.copy(p);
    else { const P = W.part(p, CT.theme); P.done(writeTheme(t, P)); }
  }
  for (const m of Object.values(deck.masters)) {
    const p = W.pathOf.get(m);
    if (m.src && W.orig(m.src.path) && sigOf(m) === m.src.sig) { W.copy(p); continue; }
    const P = W.part(p, CT.master);
    P.rel(REL.theme, W.pathOf.get(deck.themes[m.themeId]));
    const xml = writeMaster(W, m, P);
    carryUnnamed(W, m, P);
    P.done(xml);
  }
  for (const l of Object.values(deck.layouts)) {
    const p = W.pathOf.get(l);
    if (l.src && W.orig(l.src.path) && sigOf(l) === l.src.sig) { W.copy(p); continue; }
    const P = W.part(p, CT.layout);
    P.rel(REL.master, W.pathOf.get(deck.masters[l.masterId]));
    const xml = writeContainer(W, l, P, 'p:sldLayout', { type: l.type && l.type !== 'cust' ? l.type : null, matchingName: l.matchingName || null, preserve: l.preserve ? 1 : null, userDrawn: l.userDrawn ? 1 : null, showMasterSp: l.showMasterSp === false ? 0 : null });
    carryUnnamed(W, l, P);
    P.done(xml);
  }

  // 4. slides and their notes
  for (const s of order) {
    const p = W.pathOf.get(s);
    const notes = notesPlan(W, s);
    if (same.get(s)) {
      const rels = Object.entries(W.origRels(s.src.path)).map(([id, r]) => ({ id, ...r })).filter((r) => relKind(r.type) !== 'notesSlide' || notes.path);
      if (notes.path && !rels.some((r) => relKind(r.type) === 'notesSlide')) rels.push({ id: freeId(rels), type: REL.notes, target: notes.path, mode: 'Internal' });
      W.out.set(p, W.orig(s.src.path));
      W.types.set(p, W.origType(s.src.path) || CT.slide);
      W.out.set(relsPathOf(p), writeRels(rels.map((r) => ({ ...r, target: r.mode === 'External' ? r.target : W.actual(r.target) || r.target })), p));
    } else {
      const P = W.part(p, CT.slide);
      P.rel(REL.layout, W.pathOf.get(deck.layouts[s.layoutId]));
      if (notes.path) P.rel(REL.notes, notes.path);
      const xml = writeContainer(W, s, P, 'p:sld', { showMasterSp: s.showMasterSp === false ? 0 : null, showMasterPhAnim: s.phAnim === undefined ? null : s.phAnim ? 1 : 0, show: s.hidden ? 0 : null });
      carryUnnamed(W, s, P);
      P.done(xml);
    }
    if (notes.write) notes.write(p);
  }

  // 5. the presentation itself and the parts around it
  writePresentation(W, order);
  writeRoot(W, { thumbnail, now });
  W.follow();
  return W.zip(level, now);
}

/** Kinds of pointer a slide, layout or master gets from the writer itself. */
const OWN_KINDS = new Set(['slideLayout', 'slideMaster', 'notesSlide', 'theme', 'notesMaster']);
/**
 * A part can point at others without naming them anywhere in its own text: a slide's comments,
 * a colour override, the drawings of embedded objects from older files. When the part is
 * written afresh nothing in its text would bring these pointers back, so they are carried over
 * from the part it was read from. (A pointer the text does name comes back with the piece of
 * text that names it, and goes when that piece is deleted.)
 */
function carryUnnamed(W, obj, P) {
  const from = obj.src && W.actual(obj.src.path);
  if (!from) return;
  const text = partText(W.orig(from));
  for (const [id, r] of Object.entries(W.origRels(from))) {
    const kind = relKind(r.type);
    if (OWN_KINDS.has(kind) || text.includes(`"${id}"`) || text.includes(`'${id}'`)) continue;
    if (r.mode === 'External') { P.rel(r.type, r.target, 'External', id); continue; }
    const target = W.actual(r.target);
    if (!target) continue;
    if (kind === 'slide') { if ([...W.slidePath.values()].includes(target)) P.rel(r.type, target, 'Internal', id); continue; }
    P.rel(r.type, SHARED_OK.has(kind) ? target : W.claim(target, P.path), 'Internal', id);
  }
}

// ---- the writer's bookkeeping -----------------------------------------------------------------
function newWriter(deck, kind) {
  const lower = new Map([...deck.pkg.keys()].map((k) => [k.toLowerCase(), k]));
  const taken = new Set(lower.keys());
  const tokRe = new RegExp(`@@${deck.meta.tok}\\.(\\d+)@@`, 'g');
  const W = {
    deck, kind, out: new Map(), types: new Map(), pathOf: new Map(), placed: new Set(), slidePath: new Map(), claims: new Map(), mediaPaths: new Map(), counters: {},
    usedTableStyles: new Set(), notesTaken: new Set(), notesMaster: null, notesMasterNew: null,
    actual: (p) => (deck.pkg.has(p) ? p : lower.get(String(p).toLowerCase()) || null),
    orig: (p) => { const n = W.actual(p); return n ? deck.pkg.get(n) : null; },
    origType: (p) => { const n = W.actual(p) || p; return deck.ctypes.overrides[n] || deck.ctypes.defaults[extOf(n)] || ''; },
    origRels: (p) => parseRels(partText(W.orig(relsPathOf(p))), p),
    /** A name for a new part that no part has or had: prefix + number + extension. */
    fresh(prefix, ext) {
      let n = W.counters[prefix] || 1, name;
      do { name = `${prefix}${n++}.${ext}`; } while (taken.has(name.toLowerCase()));
      W.counters[prefix] = n;
      taken.add(name.toLowerCase());
      return name;
    },
    /** Decide the part a slide, layout, master or theme is written to: the one it came from, or a new one. */
    place(obj, prefix, ext) {
      const from = obj.src && W.actual(obj.src.path);
      const to = from && !W.placed.has(from) ? from : W.fresh(prefix, ext);
      W.placed.add(to);
      W.pathOf.set(obj, to);
    },
    /** Write a part back as it was, with its relationships. */
    copy(p) {
      if (W.out.has(p)) return;
      W.out.set(p, W.orig(p));
      W.types.set(p, W.origType(p));
      const rp = W.actual(relsPathOf(p));
      if (rp) W.out.set(rp, deck.pkg.get(rp));
    },
    mediaPath(id) {
      if (W.mediaPaths.has(id)) return W.mediaPaths.get(id);
      const m = deck.media.get(id);
      if (!m) return null;
      let p = m.path && W.actual(m.path);
      if (!p || (W.out.has(p) && W.out.get(p) !== m.bytes)) p = W.fresh(/^(audio|video)/.test(m.type) ? 'ppt/media/media' : 'ppt/media/image', m.ext || 'bin');
      W.out.set(p, m.bytes);
      W.types.set(p, m.type || typeOfExt(m.ext));
      W.mediaPaths.set(id, p);
      return p;
    },
    /** A part two slides would share (a chart, an embedded file) is copied, with what hangs off it, so each has its own. */
    claim(target, forPart) {
      const owner = W.claims.get(target);
      if (!owner || owner === forPart) { W.claims.set(target, forPart); return target; }
      return W.clone(target, new Map());
    },
    clone(from, memo) {
      if (memo.has(from)) return memo.get(from);
      const bytes = W.orig(from);
      if (!bytes) return from;
      const dot = from.lastIndexOf('.');
      const to = W.fresh(`${from.slice(0, dot)}_`, from.slice(dot + 1));
      memo.set(from, to);
      W.out.set(to, bytes);
      W.types.set(to, W.origType(from));
      const rels = Object.entries(W.origRels(from)).map(([id, r]) => ({ id, type: r.type, mode: r.mode, target: r.mode === 'External' || SHARED_OK.has(relKind(r.type)) ? (r.mode === 'External' ? r.target : W.actual(r.target) || r.target) : W.clone(W.actual(r.target) || r.target, memo) }));
      if (rels.length) W.out.set(relsPathOf(to), writeRels(rels, to));
      return to;
    },
    /** Start a part that is written afresh. */
    part(p, type, startRels = null) {
      const list = [], byKey = new Map(), ids = new Set();
      let n = 1;
      const push = (id, t, target, mode) => { list.push({ id, type: t, target, mode }); byKey.set(`${t}\n${target}\n${mode}`, id); ids.add(id); return id; };
      for (const r of startRels || []) push(r.id, r.type, r.mode === 'External' ? r.target : W.actual(r.target) || r.target, r.mode);
      const P = {
        path: p, list,
        rel(t, target, mode = 'Internal', prefer = null) {
          const k = `${t}\n${target}\n${mode}`;
          if (byKey.has(k)) return byKey.get(k);
          let id = prefer && !ids.has(prefer) ? prefer : null;
          if (!id) { while (ids.has(`rId${n}`)) n++; id = `rId${n}`; }
          return push(id, t, target, mode);
        },
        /** A kept piece of a file with its relationship markers turned into ids of this part. */
        raw(text) {
          if (!text) return '';
          return text.replace(tokRe, (m, i) => {
            const r = deck.rels[Number(i)];
            if (!r) return '';
            if (r.mode === 'External') return P.rel(r.type, r.target, 'External');
            let target = W.actual(r.target) || r.target;
            if (relKind(r.type) === 'slide') { if (![...W.slidePath.values()].includes(target)) return ''; } else if (!SHARED_OK.has(relKind(r.type))) target = W.claim(target, p);
            return P.rel(r.type, target);
          });
        },
        media(id) { const mp = W.mediaPath(id); return mp ? P.rel(REL.image, mp) : null; },
        link(l) {
          if (!l) return '';
          const a = {};
          if (l.url != null) a['r:id'] = P.rel(REL.link, l.url, 'External');
          else if (l.slide) { const sp = W.slidePath.get(l.slide); if (!sp) return ''; a['r:id'] = P.rel(REL.slide, sp); a.action = 'ppaction://hlinksldjump'; }
          else if (l.action) { a['r:id'] = ''; a.action = `ppaction://hlinkshowjump?jump=${l.action}`; }
          else if (l.file != null) { a['r:id'] = P.rel(REL.link, l.file, 'External'); a.action = 'ppaction://hlinkfile'; }
          else if (l.other) { a['r:id'] = l.other.rel ? P.raw(l.other.rel) : ''; if (l.other.action) a.action = l.other.action; }
          else return '';
          if (l.tip) a.tooltip = l.tip;
          Object.assign(a, l.xa || {});
          return x('a:hlinkClick', a, (l.x || []).map((r) => P.raw(r)));
        },
        done(xml) {
          W.out.set(p, XML_HEAD + xml);
          W.types.set(p, type);
          if (list.length) W.out.set(relsPathOf(p), writeRels(list, p)); else W.out.delete(relsPathOf(p));
        },
      };
      return P;
    },
    /** Copy every part of the old file that a written part points at and that is not written yet. */
    follow() {
      const seen = new Set();
      let again = true;
      while (again) {
        again = false;
        for (const [name, data] of [...W.out]) {
          if (!name.endsWith('.rels') || seen.has(name)) continue;
          seen.add(name);
          const i = name.lastIndexOf('_rels/');
          const base = name === '_rels/.rels' ? '' : name.slice(0, i) + name.slice(i + 6, -5);
          for (const r of Object.values(parseRels(typeof data === 'string' ? data : partText(data), base))) {
            if (r.mode === 'External') continue;
            const target = W.actual(r.target);
            if (!target || W.out.has(target)) continue;
            W.out.set(target, deck.pkg.get(target));
            W.types.set(target, W.origType(target));
            const rp = W.actual(relsPathOf(target));
            if (rp && !W.out.has(rp)) { W.out.set(rp, deck.pkg.get(rp)); again = true; }
          }
        }
      }
    },
    zip(level, now) {
      const defaults = new Map([['rels', CT.rels], ['xml', CT.xml]]);
      const overrides = [];
      for (const [name] of W.out) {
        if (name.endsWith('.rels') || name === '[Content_Types].xml') continue;
        const ext = extOf(name);
        const type = W.types.get(name) || (ext === 'xml' ? CT.xml : typeOfExt(ext));
        if (ext !== 'xml' && ext && !defaults.has(ext)) defaults.set(ext, type);
        if (defaults.get(ext) !== type) overrides.push([name, type]);
      }
      const types = XML_HEAD + x('Types', { xmlns: 'http://schemas.openxmlformats.org/package/2006/content-types' },
        [...defaults].map(([e, ty]) => x('Default', { Extension: e, ContentType: ty })), overrides.map(([n, ty]) => x('Override', { PartName: `/${n}`, ContentType: ty })));
      const files = { '[Content_Types].xml': [strToU8(types), { level }] };
      const names = [...W.out.keys()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
      for (const name of names) {
        const data = W.out.get(name);
        const bytes = typeof data === 'string' ? strToU8(data) : data;
        files[name] = [bytes, { level: /\.(png|jpe?g|gif|webp|mp4|m4v|mov|mp3|m4a|wdp|xlsx|docx|pptx|zip)$/i.test(name) ? 0 : level }];
      }
      return zipSync(files, { mtime: now });
    },
  };
  return W;
}
const rank = (name) => (name === '_rels/.rels' ? 0 : name.startsWith('docProps/') ? 1 : name.startsWith('ppt/presentation') || name.startsWith('ppt/_rels/') ? 2 : 3);
const freeId = (rels) => { const ids = new Set(rels.map((r) => r.id)); let n = 1; while (ids.has(`rId${n}`)) n++; return `rId${n}`; };
/** Slides, layouts and masters need numbers of their own in the file; new ones get theirs here. */
function fixFileIds(deck) {
  const used = new Set();
  let next = 256;
  for (const id of deck.order) { const s = deck.slides[id]; if (!Number.isInteger(s.fileId) || s.fileId < 256 || used.has(s.fileId)) s.fileId = 0; else used.add(s.fileId); }
  for (const id of deck.order) { const s = deck.slides[id]; if (!s.fileId) { while (used.has(next)) next++; s.fileId = next; used.add(next); } }
  const big = new Set();
  let nb = 2147483648;
  const all = [...Object.values(deck.masters), ...Object.values(deck.layouts)];
  for (const o of all) { if (!Number.isInteger(o.fileId) || o.fileId < 2147483648 || big.has(o.fileId)) o.fileId = 0; else big.add(o.fileId); }
  for (const o of all) if (!o.fileId) { while (big.has(nb)) nb++; o.fileId = nb; big.add(nb); }
  deck.meta.nextFileId = Math.max(deck.meta.nextFileId || 256, ...used) + 1;
}

// ---- slides, layouts, masters -----------------------------------------------------------------
const NV_GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
function writeBackground(bg, P) {
  if (!bg) return '';
  if (bg.ref) return x('p:bg', { bwMode: bg.bw || null }, x('p:bgRef', { idx: bg.ref.idx }, writeColor(bg.ref.color || { t: 'scheme', v: 'bg1' })));
  const xs = bg.x || {};
  return x('p:bg', { bwMode: bg.bw || null }, x('p:bgPr', { shadeToTitle: bg.shade || null }, writeFill(bg.fill || { t: 'none' }, P), xs['a:effectDag'] ? P.raw(xs['a:effectDag']) : xs['a:effectLst'] ? P.raw(xs['a:effectLst']) : '<a:effectLst/>', xs['a:extLst'] ? P.raw(xs['a:extLst']) : ''));
}
function writeCSld(W, c, P, name) {
  const keep = c.keep || {};
  const ck = keep.cSld || {};
  const live = new Set();
  walkShapes(c.shapes, (s) => { live.add(s.id); });
  return x('p:cSld', { name: name || null }, writeBackground(c.bg, P),
    x('p:spTree', null, NV_GROUP, c.shapes.map((s) => writeShape(W, s, P, live)), keep.treeExt ? P.raw(keep.treeExt) : ''),
    ['p:custDataLst', 'p:controls', 'p:extLst'].map((k) => (ck[k] ? P.raw(ck[k]) : '')));
}
const UNDIR = { left: 'l', right: 'r', up: 'u', down: 'd', 'left-up': 'lu', 'right-up': 'ru', 'left-down': 'ld', 'right-down': 'rd' };
export function writeTransition(t, P) {
  if (!t) return '';
  if (t.raw) return P.raw(t.raw);
  const d = UNDIR[t.dir] || 'l';
  const inner = {
    none: '', cut: '<p:cut/>', fade: t.black ? '<p:fade thruBlk="1"/>' : '<p:fade/>', other: '<p:fade/>',
    push: `<p:push dir="${d.length === 1 ? d : 'l'}"/>`, wipe: `<p:wipe dir="${d.length === 1 ? d : 'l'}"/>`, cover: `<p:cover dir="${d}"/>`, uncover: `<p:pull dir="${d}"/>`,
    split: `<p:split orient="${t.orient === 'vert' ? 'vert' : 'horz'}" dir="${t.dir === 'in' ? 'in' : 'out'}"/>`, zoom: `<p:zoom dir="${t.dir === 'in' ? 'in' : 'out'}"/>`,
  }[t.type] ?? '';
  const attrs = { spd: t.speed && t.speed !== 'fast' ? t.speed : null, advClick: t.click === false ? 0 : null, advTm: t.after != null ? Math.round(t.after * 1000) : null };
  if (!inner && attrs.advClick === null && attrs.advTm === null) return '';
  const plain = x('p:transition', attrs, inner);
  if (t.dur == null) return plain;
  return x('mc:AlternateContent', { 'xmlns:mc': NS.mc }, x('mc:Choice', { 'xmlns:p14': NS.p14, Requires: 'p14' }, x('p:transition', { ...attrs, 'p14:dur': Math.round(t.dur * 1000) }, inner)), x('mc:Fallback', null, plain));
}
/** Animations are kept as they are; steps that play on a shape that no longer exists are taken out. */
export function pruneTiming(xml, live) {
  if (!xml) return '';
  let root;
  try { root = parseXml(xml); } catch { return ''; }
  const gone = (el) => descendants(el, 'p:spTgt').some((t) => !live.has(Number(attr(t, 'spid'))));
  if (!gone(root)) return xml;
  const NODES = new Set(['p:par', 'p:seq', 'p:excl']);
  const clean = (el) => {            // false when the node itself must go
    if (!NODES.has(el.name)) return !gone(el);
    const ctn = kid(el, 'p:cTn');
    const list = ctn ? kid(ctn, 'p:childTnLst') : null;
    if (!list || attr(ctn, 'presetID') !== null) return !gone(el);      // one effect goes as a whole
    list.children = list.children.filter((c) => typeof c === 'string' || clean(c));
    if (!kids(list).length) return false;
    return !gone(el);                                                      // a trigger on a deleted shape, for one
  };
  const timings = root.name === 'p:timing' ? [root] : descendants(root, 'p:timing');
  if (!timings.length) return '';
  for (const timing of timings) {
    const tn = kid(timing, 'p:tnLst');
    if (!tn) return '';
    tn.children = tn.children.filter((c) => typeof c === 'string' || clean(c));
    if (!kids(tn).length) return '';
    const bld = kid(timing, 'p:bldLst');
    if (bld) {
      bld.children = bld.children.filter((c) => typeof c === 'string' || live.has(Number(attr(c, 'spid'))));
      if (!kids(bld).length) timing.children = timing.children.filter((c) => c !== bld);
    }
  }
  return gone(root) ? '' : serialize(root);
}
/** A slide or a layout as its whole part. */
function writeContainer(W, c, P, rootName, attrs) {
  const keep = c.keep || {};
  const live = new Set();
  walkShapes(c.shapes, (s) => { live.add(s.id); });
  const map = c.clrMapOvr ? x('p:clrMapOvr', null, x('a:overrideClrMapping', c.clrMapOvr)) : '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
  return x(rootName, { ...ROOT_NS, ...attrs }, writeCSld(W, c, P, rootName === 'p:sldLayout' ? c.name : null), map,
    writeTransition(c.transition, P), keep.timing ? pruneTiming(P.raw(keep.timing), live) : '', keep.hf ? P.raw(keep.hf) : '', (keep.more || []).map((r) => P.raw(r)), keep.ext ? P.raw(keep.ext) : '');
}
function writeMaster(W, m, P) {
  const deck = W.deck, keep = m.keep || {};
  const live = new Set();
  walkShapes(m.shapes, (s) => { live.add(s.id); });
  const layouts = m.layoutIds.map((id) => deck.layouts[id]).filter(Boolean);
  const tx = m.txStyles || {};
  return x('p:sldMaster', { ...ROOT_NS, preserve: m.preserve ? 1 : null }, writeCSld(W, m, P, null), x('p:clrMap', m.clrMap),
    layouts.length ? x('p:sldLayoutIdLst', null, layouts.map((l) => x('p:sldLayoutId', { id: l.fileId, 'r:id': P.rel(REL.layout, W.pathOf.get(l)) }))) : '',
    writeTransition(m.transition, P), keep.timing ? pruneTiming(P.raw(keep.timing), live) : '', keep.hf ? P.raw(keep.hf) : '',
    x('p:txStyles', null, x('p:titleStyle', null, writeLevels(tx.title, P)), x('p:bodyStyle', null, writeLevels(tx.body, P)), x('p:otherStyle', null, writeLevels(tx.other, P)), keep.txExt ? P.raw(keep.txExt) : ''),
    (keep.more || []).map((r) => P.raw(r)), keep.ext ? P.raw(keep.ext) : '');
}
const COLOR_ORDER = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
function writeTheme(t, P) {
  const three = (list, make, dflt) => { const out = (list || []).map(make); while (out.length < 3) out.push(out[out.length - 1] || dflt); return out; };
  const font = (f) => [x('a:latin', { typeface: (f && f.latin) || 'Arial' }), x('a:ea', { typeface: (f && f.ea) || '' }), x('a:cs', { typeface: (f && f.cs) || '' }), f && f.x ? P.raw(f.x) : ''];
  const fmt = t.fmt || {};
  const xs = t.x || {};
  return x('a:theme', { ...ROOT_NS, name: t.name || 'Theme' },
    x('a:themeElements', null,
      x('a:clrScheme', { name: t.colorsName || t.name || 'Colours' }, COLOR_ORDER.map((k) => x(`a:${k}`, null, x('a:srgbClr', { val: t.colors[k] || '000000' })))),
      x('a:fontScheme', { name: t.fontsName || t.name || 'Fonts' }, x('a:majorFont', null, font(t.fonts && t.fonts.major)), x('a:minorFont', null, font(t.fonts && t.fonts.minor))),
      x('a:fmtScheme', { name: t.fmtName || t.name || 'Format' },
        x('a:fillStyleLst', null, three(fmt.fills, (f) => writeFill(f, P), '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>')),
        x('a:lnStyleLst', null, three(fmt.lines, (l) => writeLine(l, P) || '<a:ln/>', '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>')),
        x('a:effectStyleLst', null, three(fmt.effects, (e) => x('a:effectStyle', null, writeEffects(e || {}, P) || '<a:effectLst/>'), '<a:effectStyle><a:effectLst/></a:effectStyle>')),
        x('a:bgFillStyleLst', null, three(fmt.bgFills, (f) => writeFill(f, P), '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>')))),
    xs['a:objectDefaults'] ? P.raw(xs['a:objectDefaults']) : '<a:objectDefaults/>', xs['a:extraClrSchemeLst'] ? P.raw(xs['a:extraClrSchemeLst']) : '<a:extraClrSchemeLst/>',
    xs['a:custClrLst'] ? P.raw(xs['a:custClrLst']) : '', xs['a:extLst'] ? P.raw(xs['a:extLst']) : '');
}

// ---- shapes -----------------------------------------------------------------------------------
function writeShape(W, s, P, live) {
  const deck = W.deck;
  if (s.src && deck.raw.has(s.src.k) && sigOf(s) === s.src.sig) return P.raw(deck.raw.get(s.src.k));
  switch (s.kind) {
    case 'sp': return x('p:sp', (s.keep && s.keep.attrs) || null, writeNv(s, P, 'p:nvSpPr', s.txBox ? '<p:cNvSpPr txBox="1"/>' : '<p:cNvSpPr/>'), writeSpPr(s, P), writeStyle(s.style), s.text ? writeTextBody(s.text, P) : '', keepExt(s, P));
    case 'pic': return x('p:pic', (s.keep && s.keep.attrs) || null, writeNv(s, P, 'p:nvPicPr', '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>'), writeBlip(s, P), writeSpPr(s, P, { prst: 'rect' }), writeStyle(s.style), keepExt(s, P));
    case 'cxn': {
      const nv = (s.keep && s.keep.nv) || {};
      const ends = (nv.dk ? P.raw(nv.dk) : '') + (s.st && live.has(s.st.id) ? x('a:stCxn', { id: s.st.id, idx: s.st.idx || 0 }) : '') + (s.end && live.has(s.end.id) ? x('a:endCxn', { id: s.end.id, idx: s.end.idx || 0 }) : '');
      return x('p:cxnSp', (s.keep && s.keep.attrs) || null, writeNv(s, P, 'p:nvCxnSpPr', x('p:cNvCxnSpPr', null, ends), true), writeSpPr(s, P, { prst: 'line' }), writeStyle(s.style), keepExt(s, P));
    }
    case 'grp': {
      const sp = (s.keep && s.keep.sp) || {};
      return x('p:grpSp', null, writeNv(s, P, 'p:nvGrpSpPr', '<p:cNvGrpSpPr/>'),
        x('p:grpSpPr', { bwMode: sp.bwMode || null }, writeXfrm(s), writeFill(s.fill, P), writeEffects(s.fx, P), sp['a:scene3d'] ? P.raw(sp['a:scene3d']) : '', sp['a:extLst'] ? P.raw(sp['a:extLst']) : ''),
        (s.children || []).map((c) => writeShape(W, c, P, live)), keepExt(s, P));
    }
    case 'tbl': return writeTable(W, s, P);
    case 'kept': return P.raw(patchKept(deck.raw.get(s.k) || '', s));
    default: return '';
  }
}
const keepExt = (s, P) => (s.keep && s.keep.ext ? P.raw(s.keep.ext) : '');
function writeNv(s, P, name, second, forceSecond = false) {
  const nv = (s.keep && s.keep.nv) || {};
  const ph = s.ph ? x('p:ph', { type: s.ph.type || null, orient: s.ph.orient || null, sz: s.ph.sz || null, idx: s.ph.idx ?? null, hasCustomPrompt: s.ph.prompt ? 1 : null }, nv.ph ? P.raw(nv.ph) : '') : '';
  return x(name, null,
    x('p:cNvPr', { id: s.id, name: s.name || '', descr: s.descr || null, hidden: s.hidden ? 1 : null, title: s.title || null }, s.link ? P.link(s.link) : '', (nv.c || []).map((r) => P.raw(r))),
    !forceSecond && nv.d ? P.raw(nv.d) : second,
    x('p:nvPr', nv.pa || null, ph, nv.p ? P.raw(nv.p) : ''));
}
function writeSpPr(s, P, dfltGeom = null) {
  const sp = (s.keep && s.keep.sp) || {};
  return x('p:spPr', { bwMode: sp.bwMode || null }, writeXfrm(s), writeGeom(s.geom || (s.w != null ? dfltGeom : null)), writeFill(s.fill, P), writeLine(s.line, P), writeEffects(s.fx, P),
    sp['a:scene3d'] ? P.raw(sp['a:scene3d']) : '', sp['a:sp3d'] ? P.raw(sp['a:sp3d']) : '', sp['a:extLst'] ? P.raw(sp['a:extLst']) : '');
}
const SVG_EXT = '{96DAC541-7B7A-43D3-8B79-37D633B846F1}';
function writeBlip(s, P) {
  const b = (s.keep && s.keep.blip) || {};
  const attrs = { 'r:embed': s.media ? P.media(s.media) : null };
  for (const [k, v] of Object.entries(b.attrs || {})) attrs[k] = k.startsWith('r:') ? P.raw(v) : v;
  const svg = s.svg ? P.media(s.svg) : null;
  const exts = [...(b.exts || []).map((r) => P.raw(r)), svg ? x('a:ext', { uri: SVG_EXT }, x('asvg:svgBlip', { 'xmlns:asvg': NS.asvg, 'r:embed': svg })) : ''].join('');
  const lum = s.bright || s.contrast ? x('a:lum', { bright: s.bright ? Math.round(s.bright * 1000) : null, contrast: s.contrast ? Math.round(s.contrast * 1000) : null }) : '';
  const c = s.crop;
  return x('p:blipFill', b.bf || null,
    x('a:blip', attrs, (b.kids || []).map((r) => P.raw(r)), s.alpha != null && s.alpha < 1 ? x('a:alphaModFix', { amt: Math.round(s.alpha * 100000) }) : '', lum, exts ? x('a:extLst', null, exts) : ''),
    c && (c.l || c.t || c.r || c.b) ? x('a:srcRect', { l: c.l || null, t: c.t || null, r: c.r || null, b: c.b || null }) : '',
    b.more ? b.more.map((r) => P.raw(r)) : '<a:stretch><a:fillRect/></a:stretch>');
}
const emptyText = { props: {}, lst: {}, paras: [{ pr: {}, runs: [], end: {} }] };
function writeTable(W, s, P) {
  const look = s.look || {};
  const lx = look.x || {};
  const border = (name, ln) => (ln ? writeLine(ln, P, name) : '');
  const rows = s.rows.map((row) => x('a:tr', { h: Math.max(0, Math.round(row.h || 0)) }, row.cells.slice(0, s.cols.length).map((cell) => {
    const p = cell.props || {}, b = cell.borders || {}, cx = cell.x || {};
    const tcPr = x('a:tcPr', { marL: p.marL ?? null, marR: p.marR ?? null, marT: p.marT ?? null, marB: p.marB ?? null, vert: p.vert || null, anchor: p.anchor || null, anchorCtr: p.anchorCtr === undefined ? null : p.anchorCtr ? 1 : 0, horzOverflow: p.horzOverflow || null },
      border('a:lnL', b.l), border('a:lnR', b.r), border('a:lnT', b.t), border('a:lnB', b.b), border('a:lnTlToBr', b.tl), border('a:lnBlToTr', b.bl), writeFill(cell.fill, P),
      cx['a:cell3D'] ? P.raw(cx['a:cell3D']) : '', cx['a:headers'] ? P.raw(cx['a:headers']) : '', cx['a:extLst'] ? P.raw(cx['a:extLst']) : '');
    return x('a:tc', { rowSpan: cell.rowSpan > 1 ? cell.rowSpan : null, gridSpan: cell.gridSpan > 1 ? cell.gridSpan : null, hMerge: cell.hMerge ? 1 : null, vMerge: cell.vMerge ? 1 : null },
      writeTextBody(cell.text || emptyText, P, 'a:txBody'), tcPr, cx['tc:extLst'] ? P.raw(cx['tc:extLst']) : '');
  })));
  if (look.styleId) W.usedTableStyles.add(look.styleId);
  const tbl = x('a:tbl', null,
    x('a:tblPr', { rtl: look.rtl ? 1 : null, firstRow: look.firstRow ? 1 : null, firstCol: look.firstCol ? 1 : null, lastRow: look.lastRow ? 1 : null, lastCol: look.lastCol ? 1 : null, bandRow: look.bandRow ? 1 : null, bandCol: look.bandCol ? 1 : null },
      writeFill(look.fill, P), lx['a:effectLst'] ? P.raw(lx['a:effectLst']) : lx['a:effectDag'] ? P.raw(lx['a:effectDag']) : '',
      lx['a:tableStyle'] ? P.raw(lx['a:tableStyle']) : look.styleId ? x('a:tableStyleId', null, esc(look.styleId)) : '', lx['a:extLst'] ? P.raw(lx['a:extLst']) : ''),
    x('a:tblGrid', null, s.cols.map((w) => x('a:gridCol', { w: Math.max(0, Math.round(w)) }))), rows);
  const h = s.rows.reduce((sum, r) => sum + (r.h || 0), 0);
  return x('p:graphicFrame', null, writeNv(s, P, 'p:nvGraphicFramePr', '<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>'),
    x('p:xfrm', null, x('a:off', { x: Math.round(s.x || 0), y: Math.round(s.y || 0) }), x('a:ext', { cx: Math.round(s.w || 0), cy: Math.round(s.h || h) })),
    x('a:graphic', null, x('a:graphicData', { uri: TABLE_URI }, tbl)), keepExt(s, P));
}
/** An object this app only keeps (a chart, a diagram, an equation...) with its new place, number and name. */
export function patchKept(xml, s) {
  if (!xml) return '';
  let root;
  try { root = parseXml(xml); } catch { return xml; }
  const tops = root.name === 'mc:AlternateContent' ? [kid(root, 'mc:Choice'), kid(root, 'mc:Fallback')].filter(Boolean).flatMap((e) => kids(e)) : [root];
  for (const el of tops) {
    const xf = el.name === 'p:graphicFrame' ? kid(el, 'p:xfrm') : xpath(el, 'p:spPr', 'a:xfrm') || xpath(el, 'p:grpSpPr', 'a:xfrm');
    if (xf && s.w != null) {
      const off = kid(xf, 'a:off'), ext = kid(xf, 'a:ext');
      if (off) { off.attrs.x = String(Math.round(s.x || 0)); off.attrs.y = String(Math.round(s.y || 0)); }
      if (ext) { ext.attrs.cx = String(Math.round(s.w)); ext.attrs.cy = String(Math.round(s.h)); }
      if (s.rot) xf.attrs.rot = String(Math.round(s.rot * 60000)); else delete xf.attrs.rot;
    }
    const c = descendants(el, 'p:cNvPr')[0];
    if (c) { c.attrs.id = String(s.id); if (s.name) c.attrs.name = s.name; if (s.descr) c.attrs.descr = s.descr; }
  }
  return serialize(root);
}

// ---- notes ------------------------------------------------------------------------------------
/** What happens to a slide's notes: { path } of the notes part (or none), and `write` when the part must be made or changed. */
function notesPlan(W, s) {
  const deck = W.deck;
  const has = s.notes && !isEmptyText(s.notes);
  const from = s.notesSrc && W.orig(s.notesSrc.path) ? W.actual(s.notesSrc.path) : null;
  const taken = from && W.notesTaken.has(from);
  if (from && !taken && notesSig(s.notes) === s.notesSrc.sig) { W.notesTaken.add(from); return { path: from }; }   // as it was: copied when followed
  if (from && !taken) {
    W.notesTaken.add(from);
    return {
      path: from,
      write() {
        // put the new text into the old notes page, leaving the rest of it alone
        let root;
        try { root = normalizePrefixes(parseXml(partText(W.orig(from)))); } catch { root = null; }
        const tree = root ? descendants(root, 'p:spTree')[0] : null;
        if (!tree) { W.copy(from); return; }
        for (const [k, v] of Object.entries(ROOT_NS)) if (!Object.hasOwn(root.attrs, k)) root.attrs[k] = v;
        const P = W.part(from, W.origType(from) || CT.notes, Object.entries(W.origRels(from)).map(([id, r]) => ({ id, ...r })));
        const piece = (xml) => parseXml(`<w>${xml}</w>`).children[0];
        const text = piece(writeTextBody(has ? s.notes : emptyText, P));
        let body = descendants(tree, 'p:sp').find((sp) => attr(xpath(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph'), 'type') === 'body');
        if (!body) {
          // a notes page that had no box for text gets one
          let id = 1;
          for (const c of descendants(tree, 'p:cNvPr')) id = Math.max(id, Number(attr(c, 'id', '0')) || 0);
          body = piece(x('p:sp', null, x('p:nvSpPr', null, x('p:cNvPr', { id: id + 1, name: 'Notes Placeholder' }), '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>', '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr>'), '<p:spPr/>'));
          tree.children.push(body);
        }
        const at = body.children.findIndex((c) => typeof c !== 'string' && c.name === 'p:txBody');
        if (at >= 0) body.children[at] = text; else body.children.push(text);
        P.done(serialize(root));
      },
    };
  }
  if (!has) return { path: null };
  const p = W.fresh('ppt/notesSlides/notesSlide', 'xml');
  return {
    path: p,
    write(slidePath) {
      const master = notesMaster(W);
      const P = W.part(p, CT.notes);
      P.rel(REL.notesMaster, master.path);
      P.rel(REL.slide, slidePath);
      const sp = (id, name, locks, ph, rest) => x('p:sp', null, x('p:nvSpPr', null, x('p:cNvPr', { id, name }), x('p:cNvSpPr', null, locks), x('p:nvPr', null, ph)), '<p:spPr/>', rest);
      P.done(x('p:notes', ROOT_NS, x('p:cSld', null, x('p:spTree', null, NV_GROUP,
        sp(2, 'Slide Image Placeholder 1', '<a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/>', x('p:ph', { type: 'sldImg', idx: master.img ?? null }), ''),
        sp(3, 'Notes Placeholder 2', '<a:spLocks noGrp="1"/>', x('p:ph', { type: 'body', idx: master.body ?? 1 }), writeTextBody(s.notes, P)))),
      '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>'));
    },
  };
}
/** The notes master of the file, made when the file has none: { path, body, img } (the numbers of its placeholders). */
function notesMaster(W) {
  if (W.notesMaster) return W.notesMaster;
  const deck = W.deck;
  const rel = (deck.meta.rels || []).find((r) => relKind(r.type) === 'notesMaster');
  const from = rel ? W.actual(rel.target) : null;
  if (from) {
    let body = 1, img = null;
    try {
      for (const ph of descendants(parseXml(partText(W.orig(from))), 'p:ph')) { if (attr(ph, 'type') === 'body' && attr(ph, 'idx') !== null) body = Number(attr(ph, 'idx')); if (attr(ph, 'type') === 'sldImg' && attr(ph, 'idx') !== null) img = Number(attr(ph, 'idx')); }
    } catch { /* the usual numbers */ }
    return (W.notesMaster = { path: from, body, img });
  }
  const path = W.fresh('ppt/notesMasters/notesMaster', 'xml');
  const themePath = W.fresh('ppt/theme/theme', 'xml');
  const theme = Object.values(deck.themes)[0];
  const TP = W.part(themePath, CT.theme);
  TP.done(writeTheme({ ...theme, x: null, src: null }, TP));
  const P = W.part(path, CT.notesMaster);
  P.rel(REL.theme, themePath);
  const { w, h } = deck.meta.notesSize;
  const imgH = Math.round(h * 0.375), imgW = Math.min(w - 2 * 685800, Math.round(imgH * deck.meta.size.w / deck.meta.size.h));
  const sp = (id, name, locks, ph, box, rest) => x('p:sp', null, x('p:nvSpPr', null, x('p:cNvPr', { id, name }), x('p:cNvSpPr', null, locks), x('p:nvPr', null, ph)),
    x('p:spPr', null, x('a:xfrm', null, x('a:off', { x: box[0], y: box[1] }), x('a:ext', { cx: box[2], cy: box[3] })), '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', box[4] || ''), rest);
  const levels = Array.from({ length: 9 }, (_, i) => x(`a:lvl${i + 1}pPr`, { marL: 457200 * i, algn: 'l', defTabSz: 914400, rtl: 0, eaLnBrk: 1, latinLnBrk: 0, hangingPunct: 1 },
    '<a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr>')).join('');
  P.done(x('p:notesMaster', ROOT_NS, x('p:cSld', null, '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>', x('p:spTree', null, NV_GROUP,
    sp(2, 'Slide Image Placeholder 1', '<a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/>', '<p:ph type="sldImg" idx="2"/>', [Math.round((w - imgW) / 2), Math.round(h * 0.125), imgW, imgH, '<a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln>'], ''),
    sp(3, 'Notes Placeholder 2', '<a:spLocks noGrp="1"/>', '<p:ph type="body" sz="quarter" idx="3"/>', [685800, Math.round(h * 0.525), w - 2 * 685800, Math.round(h * 0.39375)], '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr lvl="0"/><a:r><a:rPr lang="en-GB"/><a:t>Click to edit the notes</a:t></a:r></a:p></p:txBody>'))),
  '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>',
  x('p:notesStyle', null, levels)));
  W.notesMasterNew = path;
  return (W.notesMaster = { path, body: 3, img: 2 });
}

// ---- presentation.xml and the file's own parts --------------------------------------------------
function writePresentation(W, order) {
  const deck = W.deck, m = deck.meta;
  const main = (m.main && W.actual(m.main)) || 'ppt/presentation.xml';
  let start = (m.rels || []).map((r) => ({ ...r }));
  if (!isMacroKind(W.kind)) start = start.filter((r) => !/vbaProject/i.test(relKind(r.type)));
  const P = W.part(main, MAIN_TYPES[W.kind] || MAIN_TYPES.pptx, start);
  const masters = Object.values(deck.masters);
  const masterIds = masters.map((ma) => [ma, P.rel(REL.master, W.pathOf.get(ma), 'Internal', ma.src && ma.src.rid)]);
  const slideIds = order.map((s) => [s, P.rel(REL.slide, W.pathOf.get(s), 'Internal', s.src && s.src.rid)]);
  const fresh = !m.main;
  if (fresh) {
    // a deck made here: the small parts PowerPoint expects beside the presentation
    const add = (p, type, relType, xml) => { W.out.set(p, XML_HEAD + xml); W.types.set(p, type); P.rel(relType, p); };
    add('ppt/presProps.xml', CT.presProps, REL.presProps, x('p:presentationPr', ROOT_NS));
    add('ppt/viewProps.xml', CT.viewProps, REL.viewProps, x('p:viewPr', ROOT_NS, '<p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:slideViewPr><p:cSldViewPr><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr><p:notesTextViewPr><p:cViewPr><p:scale><a:sx n="1" d="1"/><a:sy n="1" d="1"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:notesTextViewPr><p:gridSpacing cx="72008" cy="72008"/>'));
    P.rel(REL.theme, W.pathOf.get(deck.themes[masters[0].themeId]));
  }
  writeTableStyles(W, P);
  const xs = { ...(m.x || {}) };
  if (W.notesMasterNew) xs['p:notesMasterIdLst'] = x('p:notesMasterIdLst', null, x('p:notesMasterId', { 'r:id': P.rel(REL.notesMaster, W.notesMasterNew) }));
  const unchanged = !fresh && m.src && presSig(deck) === m.src.sig && !W.notesMasterNew && W.orig(main);
  if (unchanged) {
    W.out.set(main, W.orig(main));
    W.types.set(main, MAIN_TYPES[W.kind] || MAIN_TYPES.pptx);
    for (const k of Object.keys(xs)) P.raw(xs[k]);                      // so that what they point at keeps its relationship
    W.out.set(relsPathOf(main), writeRels(P.list, main));
    return;
  }
  const live = new Set(order.map((s) => s.fileId));
  const raw = (k) => (xs[k] ? P.raw(xs[k]) : '');
  const size = m.size;
  const dts = m.dts && JSON.stringify(m.defaultText) === m.dts.sig ? P.raw(m.dts.raw) : x('p:defaultTextStyle', null, writeLevels(m.defaultText, P));
  const attrs = { ...ROOT_NS, ...(m.presAttrs || { saveSubsetFonts: 1 }) };
  if (m.firstSlideNum && m.firstSlideNum !== 1) attrs.firstSlideNum = m.firstSlideNum; else delete attrs.firstSlideNum;
  if (m.rtl) attrs.rtl = 1; else delete attrs.rtl;
  P.done(x('p:presentation', attrs,
    x('p:sldMasterIdLst', null, masterIds.map(([ma, id]) => x('p:sldMasterId', { id: ma.fileId, 'r:id': id }))),
    raw('p:notesMasterIdLst'), raw('p:handoutMasterIdLst'),
    slideIds.length ? x('p:sldIdLst', null, slideIds.map(([s, id]) => x('p:sldId', { id: s.fileId, 'r:id': id }))) : '',
    x('p:sldSz', { cx: Math.round(size.w), cy: Math.round(size.h), type: size.type || null }), x('p:notesSz', { cx: m.notesSize.w, cy: m.notesSize.h }),
    raw('p:smartTags'), raw('p:embeddedFontLst'), pruneCustomShows(xs['p:custShowLst'], P, W), raw('p:photoAlbum'), raw('p:custDataLst'), raw('p:kinsoku'),
    dts, raw('p:modifyVerifier'), fixSections(raw('p:extLst'), order, live)));
}
/** Custom shows name slides by relationship; the slides that are gone are taken out of them. */
function pruneCustomShows(xml, P, W) {
  if (!xml) return '';
  const out = P.raw(xml);       // a marker for a slide that is gone becomes an empty id
  let root;
  try { root = parseXml(out); } catch { return ''; }
  for (const lst of descendants(root, 'p:sldLst')) lst.children = lst.children.filter((c) => typeof c === 'string' || attr(c, 'r:id', '') !== '');
  return serialize(root);
}
/** Sections list the slides they hold by number: slides that are gone leave, new ones join the section of the slide before them. */
export function fixSections(xml, order, live) {
  if (!xml || !/sectionLst/.test(xml)) return xml;
  let root;
  try { root = parseXml(xml); } catch { return xml; }
  const lists = descendants(root, 'p14:sldIdLst');
  if (!lists.length) return xml;
  const member = new Map();
  lists.forEach((l, i) => { for (const c of kids(l)) member.set(Number(attr(c, 'id')), i); });
  const next = lists.map(() => []);
  let cur = 0;
  for (const s of order) { if (member.has(s.fileId)) cur = Math.max(cur, member.get(s.fileId)); next[cur].push(s.fileId); }
  lists.forEach((l, i) => { l.children = next[i].map((id) => ({ name: 'p14:sldId', attrs: { id: String(id) }, children: [] })); });
  return serialize(root);
}
function writeTableStyles(W, P) {
  const deck = W.deck;
  const p = deck.meta.tableStylesPath && W.actual(deck.meta.tableStylesPath);
  // styles made here that tables use and the file does not define yet
  const missing = [...W.usedTableStyles].filter((id) => !(deck.tableStyles && deck.tableStyles[id]) && tableStyle(deck, id));
  if (p && !missing.length) return;                                        // as it was: copied when followed
  const target = p || 'ppt/tableStyles.xml';
  const TP = W.part(target, CT.tableStyles);
  const had = Object.values(deck.tableStyles || {}).map((s) => (s.raw ? TP.raw(s.raw) : writeTableStyle(s, TP)));
  TP.done(x('a:tblStyleLst', { ...ROOT_NS, def: deck.meta.defaultTableStyle || DEFAULT_TABLE_STYLE }, had, missing.map((id) => writeTableStyle(tableStyle(deck, id), TP))));
  if (!p) P.rel(REL.tableStyles, target);
}
function writeRoot(W, { thumbnail, now }) {
  const deck = W.deck, m = deck.meta;
  const main = (m.main && W.actual(m.main)) || 'ppt/presentation.xml';
  const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z');
  let rels = (m.rootRels || []).map((r) => ({ ...r, target: r.mode === 'External' ? r.target : W.actual(r.target) || r.target }));
  // the small picture of the first slide that file managers show: a new one replaces the file's, and without a new one the file's stays
  if (thumbnail) rels = rels.filter((r) => relKind(r.type) !== 'thumbnail');
  if (!rels.some((r) => relKind(r.type) === 'officeDocument')) rels.push({ id: freeId(rels), type: REL.doc, target: main, mode: 'Internal' });
  // title, author and dates
  let coreRel = rels.find((r) => relKind(r.type) === 'core-properties');
  if (!coreRel) { coreRel = { id: freeId(rels), type: REL.core, target: 'docProps/core.xml', mode: 'Internal' }; rels.push(coreRel); }
  const old = W.orig(coreRel.target);
  let core = null;
  if (old) { try { core = normalizePrefixes(parseXml(partText(old))); } catch { core = null; } }
  if (!core) core = parseXml(`<cp:coreProperties xmlns:cp="${NS.cp}" xmlns:dc="${NS.dc}" xmlns:dcterms="${NS.dcterms}" xmlns:dcmitype="${NS.dcmitype}" xmlns:xsi="${NS.xsi}"><dc:creator></dc:creator><cp:revision>0</cp:revision><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created></cp:coreProperties>`);
  for (const k of ['cp', 'dc', 'dcterms', 'xsi']) if (!Object.hasOwn(core.attrs, `xmlns:${k}`)) core.attrs[`xmlns:${k}`] = NS[k];
  const find = (local) => kids(core).find((c) => c.name.split(':').pop() === local);
  const set = (name, value, attrs = {}) => { let el = find(name.split(':').pop()); if (!el) { el = { name, attrs, children: [] }; core.children.push(el); } el.children = value ? [String(value)] : []; };
  set('dc:title', m.title || '');
  if (m.author || !find('creator')) set('dc:creator', m.author || '');
  set('dcterms:modified', stamp, { 'xsi:type': 'dcterms:W3CDTF' });
  const rev = find('revision');
  if (rev) rev.children = [String((parseInt(rev.children.join(''), 10) || 0) + 1)];
  W.out.set(coreRel.target, XML_HEAD + serialize(core));
  W.types.set(coreRel.target, CT.core);
  // what made the file, for a deck made here
  if (!rels.some((r) => relKind(r.type) === 'extended-properties')) {
    const p = 'docProps/app.xml';
    W.out.set(p, XML_HEAD + x('Properties', { xmlns: 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties', 'xmlns:vt': NS.vt }, x('TotalTime', null, '0'), x('Application', null, 'InSys Slides'), x('Slides', null, String(deck.order.length)), x('AppVersion', null, '1.0000')));
    W.types.set(p, CT.app);
    rels.push({ id: freeId(rels), type: REL.app, target: p, mode: 'Internal' });
  }
  if (thumbnail) {
    const p = 'docProps/thumbnail.jpeg';
    W.out.set(p, thumbnail);
    W.types.set(p, 'image/jpeg');
    rels.push({ id: freeId(rels), type: REL.thumb, target: p, mode: 'Internal' });
  }
  W.out.set('_rels/.rels', writeRels(rels, ''));
}
