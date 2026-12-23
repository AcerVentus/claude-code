// What can be done to a deck: each function changes the deck in place. The window wraps every
// call in a step of the history (history.js), so each is undone as one.
import { newId, walkShapes, findShape, nextShapeId, renumber, boxOf, inheritance, layoutOf, masterOf, isEmptyText, isTitleType, para, textBody, plainPara, lookOf, bodyPropsOf, levelDefaults } from './model.js';
import { placed, bounds, apply, invert, frame, mul, boxFromMatrix, storeBox, parentMatrix, IDENTITY } from './transform.js';
import { connectionSites, isLinePreset } from './geometry.js';
import { slideFromLayout } from './themes.js';

// ---- slides -----------------------------------------------------------------------------------
export function addSlide(deck, layoutId, at = deck.order.length) {
  const slide = slideFromLayout(deck, layoutId);
  deck.slides[slide.id] = slide;
  deck.order.splice(Math.max(0, Math.min(at, deck.order.length)), 0, slide.id);
  return slide.id;
}
export function deleteSlides(deck, ids) {
  const gone = new Set(ids);
  deck.order = deck.order.filter((id) => !gone.has(id));
  for (const id of gone) delete deck.slides[id];
}
/** A copy of a slide that can be put in this deck: new ids, the same pictures. */
export function copyOfSlide(deck, slide) {
  const copy = structuredClone(slide);
  copy.id = newId(deck, 's');
  copy.fileId = deck.meta.nextFileId++;
  delete copy.src;        // a copy is written afresh, not as the bytes of the slide it came from
  delete copy.notesSrc;
  return copy;
}
export function duplicateSlides(deck, ids) {
  const inOrder = deck.order.filter((id) => ids.includes(id));
  if (!inOrder.length) return [];
  let at = deck.order.indexOf(inOrder[inOrder.length - 1]) + 1;
  const made = [];
  for (const id of inOrder) {
    const copy = copyOfSlide(deck, deck.slides[id]);
    deck.slides[copy.id] = copy;
    deck.order.splice(at++, 0, copy.id);
    made.push(copy.id);
  }
  return made;
}
/** Move slides so that they stand, in their order, before what is at `to` now (deck.order.length puts them last). */
export function moveSlides(deck, ids, to) {
  const moving = deck.order.filter((id) => ids.includes(id));
  if (!moving.length) return;
  const before = deck.order.slice(0, to).filter((id) => !ids.includes(id)).length;
  const rest = deck.order.filter((id) => !ids.includes(id));
  rest.splice(before, 0, ...moving);
  deck.order = rest;
}
const famOf = (t) => (isTitleType(t) ? 'title' : t === 'subTitle' ? 'sub' : ['dt', 'ftr', 'sldNum', 'hdr'].includes(t) ? t : t === 'pic' || t === 'clipArt' ? 'pic' : 'body');
/**
 * Put a slide on another layout. Each placeholder moves to the placeholder of its kind on the
 * new layout and follows it; one with content that finds no partner stays where it was; an
 * empty one goes; and the new layout's placeholders that got no partner are added, empty.
 */
export function setLayout(deck, slideId, layoutId) {
  const slide = deck.slides[slideId], layout = deck.layouts[layoutId];
  if (!slide || !layout) return;
  const was = new Map();
  for (const s of slide.shapes) if (s.ph) was.set(s, boxOf(deck, slide, s));
  const targets = layout.shapes.filter((s) => s.ph && !['dt', 'ftr', 'sldNum', 'hdr'].includes(s.ph.type));
  const used = new Set();
  const keep = [];
  for (const s of slide.shapes) {
    if (!s.ph || ['dt', 'ftr', 'sldNum', 'hdr'].includes(s.ph.type)) { keep.push(s); continue; }
    const type = s.ph.type || 'obj';
    const t = targets.find((x) => !used.has(x) && (x.ph.type || 'obj') === type) || targets.find((x) => !used.has(x) && famOf(x.ph.type || 'obj') === famOf(type))
      || (famOf(type) === 'sub' ? targets.find((x) => !used.has(x) && famOf(x.ph.type || 'obj') === 'body') : null);
    const empty = s.kind === 'sp' && isEmptyText(s.text);
    if (t) {
      used.add(t);
      s.ph = { ...t.ph };
      delete s.x; delete s.y; delete s.w; delete s.h; delete s.rot;
      keep.push(s);
    } else if (!empty) {
      const b = was.get(s);
      s.x = b.x; s.y = b.y; s.w = b.w; s.h = b.h;
      keep.push(s);
    }
  }
  slide.shapes = keep;
  slide.layoutId = layoutId;
  let id = nextShapeId(slide);
  for (const t of targets) {
    if (used.has(t)) continue;
    const s = { kind: 'sp', id: id++, name: `${t.name || 'Placeholder'}`, ph: { ...t.ph } };
    if ((t.ph.type || 'obj') !== 'pic') s.text = textBody([para()]);
    slide.shapes.push(s);
  }
}
/** Set the placeholders of a slide back to where its layout puts them. */
export function resetSlide(deck, slideId) {
  const slide = deck.slides[slideId];
  for (const s of slide.shapes) if (s.ph && inheritance(deck, slide, s).length) { delete s.x; delete s.y; delete s.w; delete s.h; delete s.rot; delete s.flipH; delete s.flipV; }
}
/**
 * Another slide size. Layouts and masters are stretched to the new shape, and so are the
 * placeholders, tables and lines of the slides, and whatever spans a slide from edge to edge.
 * Everything else on a slide (shapes, pictures, groups) keeps its proportions, so that a circle
 * stays a circle, and keeps its place relative to the slide.
 */
export function resizeDeck(deck, w, h, type = null) {
  const old = deck.meta.size;
  const fx = w / old.w, fy = h / old.h;
  const even = Math.min(fx, fy);
  const stretch = (s) => {
    if (s.x != null) { s.x = Math.round(s.x * fx); s.y = Math.round(s.y * fy); s.w = Math.round(s.w * fx); s.h = Math.round(s.h * fy); }
    if (s.kind === 'tbl') { s.cols = s.cols.map((c) => Math.round(c * fx)); for (const r of s.rows) r.h = Math.round(r.h * fy); }
    // the members of a group live in the group's own space, which is stretched with it
  };
  const keep = (s) => {
    const cx = (s.x + s.w / 2) * fx, cy = (s.y + s.h / 2) * fy;
    s.w = Math.round(s.w * even); s.h = Math.round(s.h * even); s.x = Math.round(cx - s.w / 2); s.y = Math.round(cy - s.h / 2);
  };
  const spans = (s) => !s.rot && ((s.x <= old.w * 0.02 && s.x + s.w >= old.w * 0.98) || (s.y <= old.h * 0.02 && s.y + s.h >= old.h * 0.98));
  for (const c of [...Object.values(deck.layouts), ...Object.values(deck.masters)]) for (const s of c.shapes) stretch(s);
  for (const c of Object.values(deck.slides)) {
    for (const s of c.shapes) {
      const free = !s.ph && s.x != null && (s.kind === 'pic' || s.kind === 'grp' || (s.kind === 'sp' && !isLinePreset(s.geom && s.geom.prst)));
      if (free && !spans(s)) keep(s); else stretch(s);
    }
  }
  deck.meta.size = { w, h, type };
  for (const c of Object.values(deck.slides)) reroute(deck, c);
}

// ---- shapes -----------------------------------------------------------------------------------
/** Give a shape its own position and size if it only had its placeholder's. */
export function ownBox(deck, container, shape) {
  if (shape.x == null || shape.w == null) { const b = boxOf(deck, container, shape); shape.x = b.x; shape.y = b.y; shape.w = b.w; shape.h = b.h; }
}
export function addShapes(container, shapes, at = null) {
  if (at == null) container.shapes.push(...shapes); else container.shapes.splice(at, 0, ...shapes);
}
export function deleteShapes(container, ids) {
  const gone = new Set(ids);
  const strip = (list) => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (gone.has(list[i].id)) list.splice(i, 1);
      else if (list[i].kind === 'grp') { strip(list[i].children); if (!list[i].children.length) list.splice(i, 1); }
    }
  };
  strip(container.shapes);
  // a connector lets go of a shape that is gone
  walkShapes(container.shapes, (s) => { if (s.kind === 'cxn') for (const end of ['st', 'end']) if (s[end] && gone.has(s[end].id)) delete s[end]; });
}
/**
 * Make a placeholder a shape of its own that looks the same: its place, its fill and outline
 * and the look of its text at every level are written into it, and it stops taking after the
 * layout. Used for copies, which must not turn into a second title of the slide.
 */
export function standalone(deck, container, shape) {
  if (shape.kind === 'grp') { for (const c of shape.children) standalone(deck, container, c); return shape; }
  if (!shape.ph) return shape;
  ownBox(deck, container, shape);
  if (shape.kind === 'sp') {
    const look = lookOf(deck, container, shape);
    if (shape.geom === undefined && look.geom) shape.geom = structuredClone(look.geom);
    if (shape.fill === undefined && look.fill && !look.fillPh) shape.fill = structuredClone(look.fill);
    if (look.line && !look.linePh) shape.line = structuredClone(look.line);
    const props = bodyPropsOf(deck, container, shape);
    const lst = {};
    for (let lvl = 0; lvl < 9; lvl++) lst[lvl + 1] = structuredClone(levelDefaults(deck, container, shape, lvl));
    if (!shape.text) shape.text = textBody([para()]);
    shape.text.props = { ...props };
    shape.text.lst = lst;
  }
  delete shape.ph;
  delete shape.src;
  return shape;
}
/** Copies of shapes, set a little off from the originals. Returns the new ids. */
export function duplicateShapes(deck, container, ids, dx = 228600, dy = 228600) {
  const made = [];
  const byList = new Map();
  for (const id of ids) { const f = findShape(container, id); if (f) { if (!byList.has(f.list)) byList.set(f.list, []); byList.get(f.list).push(f.shape); } }
  for (const [list, shapes] of byList) {
    const copies = shapes.map((s) => { const c = structuredClone(s); delete c.src; if (list === container.shapes) standalone(deck, container, c); else delete c.ph; return c; });
    renumber(copies, container);
    for (const c of copies) { c.x += dx; c.y += dy; made.push(c.id); }
    list.push(...copies);
  }
  return made;
}
/** Bring to the front, send to the back, or one step either way, among the shapes they stand with. */
export function reorder(container, ids, how) {
  const lists = new Set();
  for (const id of ids) { const f = findShape(container, id); if (f) lists.add(f.list); }
  for (const list of lists) {
    const sel = list.filter((s) => ids.includes(s.id)), rest = list.filter((s) => !ids.includes(s.id));
    if (how === 'front') list.splice(0, list.length, ...rest, ...sel);
    else if (how === 'back') list.splice(0, list.length, ...sel, ...rest);
    else if (how === 'forward') { for (let i = list.length - 2; i >= 0; i--) if (ids.includes(list[i].id) && !ids.includes(list[i + 1].id)) [list[i], list[i + 1]] = [list[i + 1], list[i]]; }
    else if (how === 'backward') { for (let i = 1; i < list.length; i++) if (ids.includes(list[i].id) && !ids.includes(list[i - 1].id)) [list[i], list[i - 1]] = [list[i - 1], list[i]]; }
  }
}
const entryOf = (entries, id) => entries.find((e) => e.shape.id === id);
/** Move shapes by an amount on the slide, whatever groups they are in. */
export function moveBy(deck, container, ids, dx, dy) {
  const entries = placed(deck, container);
  for (const id of ids) {
    const e = entryOf(entries, id);
    if (!e) continue;
    const pm = parentMatrix(e), inv = invert(pm);
    const d = { x: inv[0] * dx + inv[2] * dy, y: inv[1] * dx + inv[3] * dy };
    ownBox(deck, container, e.shape);
    storeBox(e, { ...e.box, x: e.box.x + d.x, y: e.box.y + d.y, rot: undefined, flipH: undefined, flipV: undefined });
  }
  reroute(deck, container);
}
/** Make one group of shapes that stand together at the top of a slide. Returns its id, or null. */
export function group(deck, container, ids) {
  const list = container.shapes;
  const members = list.filter((s) => ids.includes(s.id));
  if (members.length < 2 || members.some((s) => s.ph)) return null;
  const entries = placed(deck, container).filter((e) => !e.parent && ids.includes(e.shape.id));
  const b = bounds(entries);
  const at = list.indexOf(members[members.length - 1]);
  const id = nextShapeId(container);
  const g = { kind: 'grp', id, name: `Group ${id}`, x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h), chX: Math.round(b.x), chY: Math.round(b.y), chW: Math.round(b.w), chH: Math.round(b.h), children: members };
  list.splice(at, 1, g);
  for (const m of members) { const i = list.indexOf(m); if (i >= 0) list.splice(i, 1); }
  return id;
}
/** Take a group apart. Its shapes stay where they are seen. Returns their ids. */
export function ungroup(deck, container, id) {
  const f = findShape(container, id);
  if (!f || f.shape.kind !== 'grp') return [];
  const entries = placed(deck, container);
  const ge = entryOf(entries, id);
  const pinv = invert(parentMatrix(ge));
  const kidsOf = entries.filter((e) => e.parent === ge);
  const out = [];
  for (const e of kidsOf) {
    const b = boxFromMatrix(mul(pinv, e.m), e.box.w, e.box.h);
    const s = e.shape;
    // the group's own parent may stretch too: store through the group's place in it
    storeBox({ shape: s, sx: ge.sx, sy: ge.sy, ox: ge.ox, oy: ge.oy }, b);
    out.push(s);
  }
  f.list.splice(f.index, 1, ...out);
  return out.map((s) => s.id);
}
/** Line shapes up: how is left, center, right, top, middle or bottom. One shape alone, or `toSlide`, lines up with the slide. */
export function alignShapes(deck, container, ids, how, toSlide = false) {
  const entries = placed(deck, container).filter((e) => ids.includes(e.shape.id));
  if (!entries.length) return;
  const each = entries.map((e) => ({ e, b: bounds(e) }));
  const all = toSlide || entries.length === 1 ? { x: 0, y: 0, w: deck.meta.size.w, h: deck.meta.size.h } : bounds(entries);
  for (const { e, b } of each) {
    let dx = 0, dy = 0;
    if (how === 'left') dx = all.x - b.x; else if (how === 'center') dx = all.x + all.w / 2 - (b.x + b.w / 2); else if (how === 'right') dx = all.x + all.w - (b.x + b.w);
    else if (how === 'top') dy = all.y - b.y; else if (how === 'middle') dy = all.y + all.h / 2 - (b.y + b.h / 2); else if (how === 'bottom') dy = all.y + all.h - (b.y + b.h);
    if (dx || dy) moveBy(deck, container, [e.shape.id], dx, dy);
  }
}
/** Space shapes evenly across ('h') or down ('v'), between the outermost two (or across the slide). */
export function distribute(deck, container, ids, axis, toSlide = false) {
  const entries = placed(deck, container).filter((e) => ids.includes(e.shape.id));
  if (entries.length < (toSlide ? 1 : 3)) return;
  const k = axis === 'h' ? 'x' : 'y', sz = axis === 'h' ? 'w' : 'h';
  const each = entries.map((e) => ({ e, b: bounds(e) })).sort((p, q) => p.b[k] + p.b[sz] / 2 - (q.b[k] + q.b[sz] / 2));
  const total = each.reduce((s, p) => s + p.b[sz], 0);
  const start = toSlide ? 0 : each[0].b[k];
  const end = toSlide ? deck.meta.size[sz] : each[each.length - 1].b[k] + each[each.length - 1].b[sz];
  const gap = toSlide ? (end - start - total) / (each.length + 1) : (end - start - total) / (each.length - 1);
  let pos = toSlide ? start + gap : start;
  for (const p of each) {
    const d = pos - p.b[k];
    if (Math.abs(d) > 0.5) moveBy(deck, container, [p.e.shape.id], axis === 'h' ? d : 0, axis === 'h' ? 0 : d);
    pos += p.b[sz] + gap;
  }
}
/** Mirror shapes, each about its own middle. */
export function flipShapes(deck, container, ids, axis) {
  for (const id of ids) {
    const f = findShape(container, id);
    if (!f) continue;
    ownBox(deck, container, f.shape);
    const key = axis === 'h' ? 'flipH' : 'flipV';
    if (f.shape[key]) delete f.shape[key]; else f.shape[key] = true;
    if (f.shape.rot) f.shape.rot = (360 - f.shape.rot) % 360;
  }
  reroute(deck, container);
}
export function rotateShapes(deck, container, ids, by) {
  for (const id of ids) {
    const f = findShape(container, id);
    if (!f) continue;
    ownBox(deck, container, f.shape);
    const r = ((((f.shape.rot || 0) + by) % 360) + 360) % 360;
    if (r) f.shape.rot = r; else delete f.shape.rot;
  }
  reroute(deck, container);
}

/**
 * Connectors follow the shapes they are attached to: each end goes to its connection point,
 * and the connector's box, flips and turn are set so that it runs between the two.
 */
export function reroute(deck, container) {
  let entries = null;
  for (const c of container.shapes) {
    if (c.kind !== 'cxn' || (!c.st && !c.end)) continue;
    entries = entries || placed(deck, container);
    const me = entryOf(entries, c.id);
    const point = (end, own) => {
      if (!end) return own;
      const e = entryOf(entries, end.id);
      if (!e || e.shape.kind === 'grp') return own;
      const look = e.shape.geom || (inheritance(deck, container, e.shape).find((s) => s.geom) || {}).geom || { prst: 'rect' };
      const sites = connectionSites(look, e.box.w, e.box.h);
      const s = sites[end.idx] || sites[0];
      return { ...apply(e.m, s.x, s.y), ang: s.ang + (e.box.rot || 0) };
    };
    const p1 = point(c.st, apply(me.m, 0, 0)), p2 = point(c.end, apply(me.m, me.box.w, me.box.h));
    setConnector(c, p1, p2);
  }
}
/** Lay a connector (or a line) from p1 to p2 on the slide. */
export function setConnector(c, p1, p2) {
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const prst = (c.geom && c.geom.prst) || 'line';
  // an elbow or curved connector leaves a shape's top or bottom going down or up: it is laid turned a quarter
  const upright = /^(bent|curved)Connector3$/.test(prst) && p1.ang != null && [90, 270].includes(((Math.round(p1.ang / 90) * 90) % 360 + 360) % 360);
  if (!upright) {
    c.x = Math.round(Math.min(p1.x, p2.x)); c.y = Math.round(Math.min(p1.y, p2.y)); c.w = Math.round(Math.abs(dx)); c.h = Math.round(Math.abs(dy));
    if (dx < 0) c.flipH = true; else delete c.flipH;
    if (dy < 0) c.flipV = true; else delete c.flipV;
    delete c.rot;
    return;
  }
  const w = Math.abs(dy), h = Math.abs(dx), cx = (p1.x + p2.x) / 2, cy = (p1.y + p2.y) / 2;
  const base = { x: cx - w / 2, y: cy - h / 2, w, h, rot: 90 };
  let best = null;
  for (const flipH of [false, true]) for (const flipV of [false, true]) {
    const m = frame({ ...base, flipH, flipV });
    const a = apply(m, 0, 0), b = apply(m, w, h);
    const err = Math.hypot(a.x - p1.x, a.y - p1.y) + Math.hypot(b.x - p2.x, b.y - p2.y);
    if (!best || err < best.err) best = { err, flipH, flipV };
  }
  c.x = Math.round(base.x); c.y = Math.round(base.y); c.w = Math.round(w); c.h = Math.round(h); c.rot = 90;
  if (best.flipH) c.flipH = true; else delete c.flipH;
  if (best.flipV) c.flipV = true; else delete c.flipV;
}
/** The connection point of a shape nearest to a place on the slide: { id, idx, x, y, d } or null. */
export function nearestSite(deck, container, x, y, within, skipId = null) {
  // A point inside a shape attaches to that shape's nearest point, however far the point is;
  // outside every shape, a point within reach is taken.
  let best = null;
  for (const e of placed(deck, container)) {
    if (e.shape.id === skipId || e.shape.kind === 'grp' || e.shape.kind === 'cxn' || e.parent) continue;
    const look = e.shape.geom || (inheritance(deck, container, e.shape).find((s) => s.geom) || {}).geom || { prst: 'rect' };
    const local = apply(invert(e.m), x, y);
    const inside = local.x >= 0 && local.y >= 0 && local.x <= e.box.w && local.y <= e.box.h;
    connectionSites(look, e.box.w, e.box.h).forEach((s, idx) => {
      const p = apply(e.m, s.x, s.y), d = Math.hypot(p.x - x, p.y - y);
      if (!inside && d > within) return;
      // a shape drawn later lies on top, so among shapes the point is inside of, the later one wins
      if (!best || (inside && !best.inside) || (inside === best.inside && (inside ? e.shape.id !== best.id || d < best.d : d < best.d))) best = { id: e.shape.id, idx, x: p.x, y: p.y, d, inside, ang: s.ang + (e.box.rot || 0) };
    });
  }
  return best;
}

// ---- text -------------------------------------------------------------------------------------
const patch = (target, props) => { for (const [k, v] of Object.entries(props)) { if (v === null || v === undefined) delete target[k]; else target[k] = v; } };
/** Every text of a shape: its own, or the cells of a table. */
export function bodiesOf(shape) {
  if (shape.kind === 'tbl') return shape.rows.flatMap((r) => r.cells.map((c) => c.text)).filter(Boolean);
  return shape.text ? [shape.text] : [];
}
/** Set character settings on the whole of a text. A value of null takes the setting off again. */
export function applyRunProps(body, props) {
  for (const p of body.paras) { for (const r of p.runs) { r.rp = r.rp || {}; patch(r.rp, props); } p.end = p.end || {}; patch(p.end, props); }
}
export function applyParaProps(body, props, only = null) {
  body.paras.forEach((p, i) => { if (!only || only.includes(i)) patch(p.pr, props); });
}
/** Replace the characters start..end of a paragraph's text by `insert`, which takes the settings of the text it follows. */
export function spliceText(p, start, end, insert) {
  let pos = 0, placedAt = false;
  const runs = [];
  for (const r of p.runs) {
    const len = r.t === 'br' ? 1 : (r.text || '').length;
    const a = pos, b = pos + len;
    pos = b;
    if (b <= start || a >= end) {
      if (!placedAt && a >= end && insert) { runs.push({ t: 'r', text: insert, rp: { ...(runs.length ? runs[runs.length - 1].rp : r.rp) } }); placedAt = true; }
      // text wholly outside the range stays, except that an empty range inside this run is handled below
      if (!(start === end && a < start && b > start)) { runs.push(r); continue; }
    }
    if (r.t !== 'r') { if (!placedAt && insert) { runs.push({ t: 'r', text: insert, rp: { ...(r.rp || {}) } }); placedAt = true; } continue; }
    const head = r.text.slice(0, Math.max(0, start - a)), tail = r.text.slice(Math.max(0, Math.min(len, end - a)));
    const text = head + (!placedAt ? insert : '') + tail;
    placedAt = true;
    if (text) runs.push({ ...r, text });
  }
  if (!placedAt && insert) runs.push({ t: 'r', text: insert, rp: { ...(runs.length ? runs[runs.length - 1].rp : p.end || {}) } });
  // runs with the same settings that now touch become one
  p.runs = runs.reduce((out, r) => {
    const last = out[out.length - 1];
    if (last && last.t === 'r' && r.t === 'r' && JSON.stringify(last.rp || {}) === JSON.stringify(r.rp || {})) last.text += r.text; else out.push(r);
    return out;
  }, []);
}
/**
 * Every place a text occurs in the deck, in slide order:
 * [{ slideId, shapeId, cell: [row, col] | null, notes, para, start, end }].
 */
export function findAll(deck, query, { matchCase = false, wholeWord = false, notes = true } = {}) {
  if (!query) return [];
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(wholeWord ? `(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])` : esc, matchCase ? 'gu' : 'giu');
  const out = [];
  const scan = (body, where) => {
    body.paras.forEach((p, i) => { for (const m of plainPara(p).matchAll(re)) out.push({ ...where, para: i, start: m.index, end: m.index + m[0].length }); });
  };
  for (const slideId of deck.order) {
    const slide = deck.slides[slideId];
    walkShapes(slide.shapes, (s) => {
      if (s.kind === 'tbl') s.rows.forEach((r, ri) => r.cells.forEach((c, ci) => { if (c.text) scan(c.text, { slideId, shapeId: s.id, cell: [ri, ci], notes: false }); }));
      else if (s.text) scan(s.text, { slideId, shapeId: s.id, cell: null, notes: false });
    });
    if (notes && slide.notes) scan(slide.notes, { slideId, shapeId: null, cell: null, notes: true });
  }
  return out;
}
/** The text a match of findAll is in. */
export function bodyAt(deck, hit) {
  const slide = deck.slides[hit.slideId];
  if (!slide) return null;
  if (hit.notes) return slide.notes || null;
  const f = findShape(slide, hit.shapeId);
  if (!f) return null;
  return hit.cell ? (f.shape.rows[hit.cell[0]] || { cells: [] }).cells[hit.cell[1]]?.text || null : f.shape.text || null;
}
export function replaceAt(deck, hit, text) {
  const body = bodyAt(deck, hit);
  if (body && body.paras[hit.para]) spliceText(body.paras[hit.para], hit.start, hit.end, text);
}
/** Replace every occurrence. Returns how many, and the ids of the slides that changed. */
export function replaceAll(deck, query, text, opts) {
  const hits = findAll(deck, query, opts);
  for (let i = hits.length - 1; i >= 0; i--) replaceAt(deck, hits[i], text); // from the end, so earlier places stay right
  return { count: hits.length, slides: [...new Set(hits.map((h) => h.slideId))] };
}
/** Set the notes of a slide from plain text, one paragraph a line. Notes that are not changed keep their formatting. */
export function setNotes(slide, text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const old = slide.notes ? slide.notes.paras : [];
  slide.notes = textBody(lines.map((line, i) => (old[i] && plainPara(old[i]) === line ? old[i] : para(line, old[i] ? { ...old[i].pr } : {}))));
  if (lines.length === 1 && !lines[0]) delete slide.notes;
}

// ---- tables -----------------------------------------------------------------------------------
const newCell = (like) => ({ text: textBody([para('', like ? { ...(like.text.paras[0] || {}).pr } : {}, like ? { ...((like.text.paras[0] || {}).end || {}) } : {})]), ...(like && like.fill ? { fill: structuredClone(like.fill) } : {}) });
export const tableSize = (t) => { t.w = t.cols.reduce((a, b) => a + b, 0); t.h = t.rows.reduce((a, r) => a + r.h, 0); };
/** The cell that really holds the place (row, col): a joined cell's first one. */
export function originOf(t, row, col) {
  let r = row, c = col;
  while (r > 0 && t.rows[r].cells[c].vMerge) r--;
  while (c > 0 && t.rows[r].cells[c].hMerge) c--;
  return [r, c];
}
export function insertRow(t, at, below = true) {
  const src = t.rows[Math.max(0, Math.min(t.rows.length - 1, at))];
  const row = { h: src.h, cells: src.cells.map((c) => newCell(c)) };
  const pos = below ? at + 1 : at;
  // a new row inside a cell joined downwards becomes part of it
  row.cells.forEach((cell, ci) => {
    const above = t.rows[pos - 1], under = t.rows[pos];
    if (above && under && under.cells[ci].vMerge) { cell.vMerge = true; if (under.cells[ci].hMerge) cell.hMerge = true; const [r0, c0] = originOf(t, pos, ci); if (c0 === ci) t.rows[r0].cells[c0].rowSpan = (t.rows[r0].cells[c0].rowSpan || 1) + 1; }
  });
  t.rows.splice(pos, 0, row);
  tableSize(t);
}
export function insertCol(t, at, right = true) {
  const pos = right ? at + 1 : at;
  const w = t.cols[Math.max(0, Math.min(t.cols.length - 1, at))];
  t.rows.forEach((row, ri) => {
    const cell = newCell(row.cells[Math.max(0, Math.min(row.cells.length - 1, at))]);
    const next = row.cells[pos];
    if (next && next.hMerge && pos > 0) { cell.hMerge = true; if (next.vMerge) cell.vMerge = true; const [r0, c0] = originOf(t, ri, pos); if (r0 === ri) t.rows[r0].cells[c0].gridSpan = (t.rows[r0].cells[c0].gridSpan || 1) + 1; }
    row.cells.splice(pos, 0, cell);
  });
  t.cols.splice(pos, 0, w);
  tableSize(t);
}
/** Take every joined cell that reaches into rows r0..r1 and columns c0..c1 apart first: simple and never wrong. */
function unmergeTouching(t, r0, r1, c0, c1) {
  t.rows.forEach((row, ri) => row.cells.forEach((cell, ci) => {
    const rs = cell.rowSpan || 1, gs = cell.gridSpan || 1;
    if ((rs > 1 || gs > 1) && ri <= r1 && ri + rs - 1 >= r0 && ci <= c1 && ci + gs - 1 >= c0) splitCell(t, ri, ci);
  }));
}
export function deleteRows(t, r0, r1) {
  if (r1 - r0 + 1 >= t.rows.length) return false;
  unmergeTouching(t, r0, r1, 0, t.cols.length - 1);
  t.rows.splice(r0, r1 - r0 + 1);
  tableSize(t);
  return true;
}
export function deleteCols(t, c0, c1) {
  if (c1 - c0 + 1 >= t.cols.length) return false;
  unmergeTouching(t, 0, t.rows.length - 1, c0, c1);
  for (const row of t.rows) row.cells.splice(c0, c1 - c0 + 1);
  t.cols.splice(c0, c1 - c0 + 1);
  tableSize(t);
  return true;
}
/** Join the cells of a block into one. The texts of all of them are kept, in order. */
export function mergeCells(t, r0, c0, r1, c1) {
  unmergeTouching(t, r0, r1, c0, c1);
  const first = t.rows[r0].cells[c0];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    if (r === r0 && c === c0) continue;
    const cell = t.rows[r].cells[c];
    if (!isEmptyText(cell.text)) first.text.paras.push(...cell.text.paras);
    cell.text = textBody([para()]);
    if (c > c0) cell.hMerge = true;
    if (r > r0) cell.vMerge = true;
  }
  if (isEmptyText({ paras: [first.text.paras[0]] }) && first.text.paras.length > 1) first.text.paras.shift();
  if (c1 > c0) first.gridSpan = c1 - c0 + 1;
  if (r1 > r0) first.rowSpan = r1 - r0 + 1;
}
export function splitCell(t, r, c) {
  const cell = t.rows[r].cells[c];
  const rs = cell.rowSpan || 1, gs = cell.gridSpan || 1;
  for (let i = r; i < r + rs; i++) for (let j = c; j < c + gs; j++) { const x = t.rows[i].cells[j]; delete x.hMerge; delete x.vMerge; }
  delete cell.rowSpan; delete cell.gridSpan;
}

// ---- from one deck to another -----------------------------------------------------------------
/** Bring the pictures a set of shapes uses from another deck. Media that is already here under the same name is shared. */
export function adoptMedia(deck, shapes, mediaFrom) {
  const need = new Set();
  const note = (fill) => { if (fill && fill.t === 'pic' && fill.media) need.add(fill.media); };
  walkShapes(shapes, (s) => {
    if (s.media) need.add(s.media);
    if (s.svg) need.add(s.svg);
    if (s.preview) need.add(s.preview);
    note(s.fill);
    if (s.kind === 'tbl') for (const row of s.rows) for (const c of row.cells) note(c.fill);
  });
  for (const id of need) { if (!deck.media.has(id) && mediaFrom.has(id)) deck.media.set(id, mediaFrom.get(id)); }
}
/**
 * Cut what a copied thing still holds of the file it came from, so that it can live in another
 * deck: kept pieces of the old file (they point into that file), and objects that are only kept
 * (a chart, a diagram) become the shapes they are drawn with, or a labelled box.
 */
export function detach(value) {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const v = value[i];
      if (v && typeof v === 'object' && v.t === 'x' && typeof v.raw === 'string') { value.splice(i--, 1); continue; }   // an equation inside a line of text
      if (v && typeof v === 'object' && v.kind === 'kept') value[i] = standIn(v);
      detach(value[i]);
    }
    return value;
  }
  if (!value || typeof value !== 'object') return value;
  delete value.src; delete value.notesSrc; delete value.keep; delete value.raw;
  if (value.x && typeof value.x === 'object') delete value.x;
  if (value.blip && typeof value.blip === 'string') delete value.blip;
  for (const v of Object.values(value)) if (v && typeof v === 'object') detach(v);
  return value;
}
function standIn(s) {
  const box = { x: s.x || 0, y: s.y || 0, w: s.w || 0, h: s.h || 0 };
  if (s.display && s.display.shapes && s.display.shapes.length) {
    const b = s.display.box || box;
    return { kind: 'grp', id: s.id, name: s.name || 'Group', ...box, ...(s.rot ? { rot: s.rot } : {}), chX: b.x || 0, chY: b.y || 0, chW: b.w || box.w || 1, chH: b.h || box.h || 1, children: structuredClone(s.display.shapes) };
  }
  const label = `${(s.what || 'object')[0].toUpperCase()}${(s.what || 'object').slice(1)} (not copied)`;
  return {
    kind: 'sp', id: s.id, name: s.name || 'Object', ...box, geom: { prst: 'rect' }, fill: { t: 'solid', c: { t: 'rgb', v: 'E9E9EC' } }, line: { fill: { t: 'solid', c: { t: 'rgb', v: 'B9B9C0' } }, w: 9525, dash: 'dash' },
    text: { props: { anchor: 'ctr' }, lst: {}, paras: [{ pr: { algn: 'ctr' }, runs: [{ t: 'r', text: label, rp: { sz: 12, fill: { t: 'solid', c: { t: 'rgb', v: '6B6B76' } } } }], end: {} }] },
  };
}
/** After shapes inside a group moved or changed size: the group's box becomes the box around them, and nothing moves on the slide. */
export function refitGroups(deck, container) {
  const fit = (g) => {
    for (const c of g.children) if (c.kind === 'grp') fit(c);
    if (!g.children.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of g.children) {
      const m = frame({ x: c.x || 0, y: c.y || 0, w: c.w || 0, h: c.h || 0, rot: c.rot || 0, flipH: !!c.flipH, flipV: !!c.flipV });
      for (const [px, py] of [[0, 0], [c.w || 0, 0], [c.w || 0, c.h || 0], [0, c.h || 0]]) { const p = apply(m, px, py); x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    }
    const chW = g.chW || g.w || 1, chH = g.chH || g.h || 1, chX = g.chX || 0, chY = g.chY || 0;
    if (Math.abs(x0 - chX) < 1 && Math.abs(y0 - chY) < 1 && Math.abs(x1 - x0 - chW) < 1 && Math.abs(y1 - y0 - chH) < 1) return;
    const sx = (g.w || 0) / chW, sy = (g.h || 0) / chH;
    // the middle of the new inside, seen through the group as it is now, is the middle of the new box
    const gm = frame({ x: g.x || 0, y: g.y || 0, w: g.w || 0, h: g.h || 0, rot: g.rot || 0, flipH: !!g.flipH, flipV: !!g.flipV });
    const c = apply(gm, ((x0 + x1) / 2 - chX) * sx, ((y0 + y1) / 2 - chY) * sy);
    const w = (x1 - x0) * sx, h = (y1 - y0) * sy;
    g.x = Math.round(c.x - w / 2); g.y = Math.round(c.y - h / 2); g.w = Math.round(w); g.h = Math.round(h);
    g.chX = Math.round(x0); g.chY = Math.round(y0); g.chW = Math.max(1, Math.round(x1 - x0)); g.chH = Math.max(1, Math.round(y1 - y0));
  };
  for (const s of container.shapes) if (s.kind === 'grp') fit(s);
}
/**
 * Take the look of another deck (a template, or any presentation): its themes, masters and
 * layouts replace this deck's, and every slide moves to the layout of the same kind.
 */
export function adoptTheme(deck, other) {
  const masters = Object.values(other.masters);
  if (!masters.length) return false;
  const tmp = { meta: { size: { ...other.meta.size } }, slides: {}, layouts: {}, masters: {}, themes: {} };
  const themeIds = new Map(), layoutIds = new Map();
  const media = [];
  for (const m of masters) {
    const theme = other.themes[m.themeId];
    if (theme && !themeIds.has(theme.id)) { const t = detach(structuredClone(theme)); t.id = newId(deck, 't'); themeIds.set(theme.id, t.id); tmp.themes[t.id] = t; }
    const copy = detach(structuredClone(m));
    copy.id = newId(deck, 'm');
    copy.themeId = themeIds.get(m.themeId);
    delete copy.fileId;
    copy.layoutIds = [];
    for (const lid of m.layoutIds) {
      const l = other.layouts[lid];
      if (!l) continue;
      const lc = detach(structuredClone(l));
      lc.id = newId(deck, 'l'); lc.masterId = copy.id;
      delete lc.fileId;
      layoutIds.set(lid, lc.id);
      copy.layoutIds.push(lc.id);
      tmp.layouts[lc.id] = lc;
      media.push(lc);
    }
    tmp.masters[copy.id] = copy;
    media.push(copy);
  }
  if (tmp.meta.size.w !== deck.meta.size.w || tmp.meta.size.h !== deck.meta.size.h) resizeDeck(tmp, deck.meta.size.w, deck.meta.size.h);
  for (const c of media) {
    adoptMedia(deck, c.shapes, other.media);
    if (c.bg && c.bg.fill && c.bg.fill.t === 'pic' && c.bg.fill.media && !deck.media.has(c.bg.fill.media) && other.media.has(c.bg.fill.media)) deck.media.set(c.bg.fill.media, other.media.get(c.bg.fill.media));
  }
  for (const t of Object.values(tmp.themes)) for (const list of [t.fmt && t.fmt.fills, t.fmt && t.fmt.bgFills]) for (const f of list || []) if (f && f.t === 'pic' && f.media && other.media.has(f.media)) deck.media.set(f.media, other.media.get(f.media));
  const oldLayouts = deck.layouts, oldMasters = deck.masters;
  const first = Object.values(tmp.masters)[0];
  deck.themes = tmp.themes; deck.masters = tmp.masters; deck.layouts = tmp.layouts;
  const firstList = first.layoutIds.map((id) => deck.layouts[id]);
  for (const id of deck.order) {
    const slide = deck.slides[id];
    const old = oldLayouts[slide.layoutId];
    const pick = (old && firstList.find((l) => l.type === old.type && l.name === old.name)) || (old && firstList.find((l) => l.type && l.type !== 'cust' && l.type === old.type)) || (old && firstList.find((l) => l.name === old.name)) || firstList[1] || firstList[0];
    if (pick) setLayoutKeepingText(deck, slide, pick.id, oldLayouts, oldMasters);
    delete slide.clrMapOvr;
  }
  for (const [k, v] of Object.entries(other.tableStyles || {})) if (!deck.tableStyles[k]) deck.tableStyles[k] = v;
  if (other.meta.defaultText && Object.keys(other.meta.defaultText).length) deck.meta.defaultText = detach(structuredClone(other.meta.defaultText));
  return true;
}
/** Point a slide at a layout of new masters. Its placeholders find their partners by kind, as in setLayout. */
function setLayoutKeepingText(deck, slide, layoutId) {
  const layout = deck.layouts[layoutId];
  const targets = layout.shapes.filter((s) => s.ph);
  const used = new Set();
  for (const s of slide.shapes) {
    if (!s.ph) continue;
    const type = s.ph.type || 'obj';
    const t = targets.find((x) => !used.has(x) && (x.ph.type || 'obj') === type && (x.ph.idx ?? null) === (s.ph.idx ?? null)) || targets.find((x) => !used.has(x) && (x.ph.type || 'obj') === type)
      || targets.find((x) => !used.has(x) && famOf(x.ph.type || 'obj') === famOf(type));
    if (t) { used.add(t); s.ph = { ...t.ph }; }
  }
  slide.layoutId = layoutId;
}
export { masterOf, layoutOf, IDENTITY };
