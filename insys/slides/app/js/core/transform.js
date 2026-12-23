// Where shapes are on the slide. A shape has a box (x, y, w, h), a turn about the middle of the
// box and maybe a flip. Inside a group, positions are in the group's own space, which the
// group's box stretches; turning and flipping never stretch a shape's own drawing.
//
// A matrix here is [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f.
import { boxOf } from './model.js';

export const IDENTITY = [1, 0, 0, 1, 0, 0];
export const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
export const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
export function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
/** The linear part only: for turning a movement, not a place. */
export const applyVec = (m, x, y) => ({ x: m[0] * x + m[2] * y, y: m[1] * x + m[3] * y });
/** From a shape's own drawing space (0..w, 0..h) to the space its box is in. */
export function frame(box) {
  const r = ((box.rot || 0) * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
  const fx = box.flipH ? -1 : 1, fy = box.flipV ? -1 : 1;
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  // translate(cx, cy) * rotate * flip * translate(-w/2, -h/2)
  const a = cos * fx, b = sin * fx, c = -sin * fy, d = cos * fy;
  return [a, b, c, d, cx - (a * box.w) / 2 - (c * box.h) / 2, cy - (b * box.w) / 2 - (d * box.h) / 2];
}
export const matrixCss = (m, scale = 1) => `matrix(${[m[0], m[1], m[2], m[3], m[4] * scale, m[5] * scale].map((v) => Math.round(v * 1e5) / 1e5).join(' ')})`;

/**
 * Every shape of a slide (or layout, or master) with where it really is:
 * [{ shape, box, m, parent, sx, sy, depth, top }] in drawing order. `box` is the shape's box
 * in its parent's stretched space, `m` goes from the shape's own drawing space to the slide,
 * `parent` is the entry of the group it is in (or null), sx and sy are how much that group
 * stretches its inside, and `top` is the outermost group (or the shape itself).
 */
export function placed(deck, container) {
  const out = [];
  const walk = (shapes, parent, pm, ox, oy, sx, sy, depth, top) => {
    for (const shape of shapes) {
      const raw = parent ? { x: shape.x || 0, y: shape.y || 0, w: shape.w || 0, h: shape.h || 0, rot: shape.rot || 0, flipH: !!shape.flipH, flipV: !!shape.flipV } : boxOf(deck, container, shape);
      const box = { ...raw, x: (raw.x - ox) * sx, y: (raw.y - oy) * sy, w: raw.w * sx, h: raw.h * sy };
      const entry = { shape, box, m: mul(pm, frame(box)), parent, sx, sy, ox, oy, depth, top: null };
      entry.top = top || entry;
      out.push(entry);
      if (shape.kind === 'grp') {
        const cw = shape.chW || shape.w || 1, ch = shape.chH || shape.h || 1;
        walk(shape.children, entry, entry.m, shape.chX || 0, shape.chY || 0, box.w / cw, box.h / ch, depth + 1, entry.top);
      }
    }
  };
  walk(container.shapes, null, IDENTITY, 0, 0, 1, 1, 0, null);
  return out;
}
/** The four corners of a placed shape on the slide. */
export const corners = (e) => [apply(e.m, 0, 0), apply(e.m, e.box.w, 0), apply(e.m, e.box.w, e.box.h), apply(e.m, 0, e.box.h)];
/** The upright rectangle on the slide that holds a placed shape: { x, y, w, h }. */
export function bounds(entries) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const e of [].concat(entries)) for (const p of corners(e)) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return x0 === Infinity ? { x: 0, y: 0, w: 0, h: 0 } : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
/** The turn of a placed shape as seen on the slide, in degrees, with the turns of the groups it is in. */
export function totalRotation(e) { let r = 0; for (let p = e; p; p = p.parent) r += p.box.rot || 0; return r; }
/** The matrix of the space a placed shape's box is in (the slide, or its group's inside). */
export const parentMatrix = (e) => (e.parent ? e.parent.m : IDENTITY);
/** Put a box given in the parent's stretched space back into what the shape stores. */
export function storeBox(e, box) {
  const s = e.shape;
  s.x = Math.round(box.x / e.sx + e.ox); s.y = Math.round(box.y / e.sy + e.oy);
  s.w = Math.max(0, Math.round(box.w / e.sx)); s.h = Math.max(0, Math.round(box.h / e.sy));
  if (box.rot !== undefined) { const r = ((box.rot % 360) + 360) % 360; if (r) s.rot = Math.round(r * 100) / 100; else delete s.rot; }
  if (box.flipH !== undefined) { if (box.flipH) s.flipH = true; else delete s.flipH; }
  if (box.flipV !== undefined) { if (box.flipV) s.flipV = true; else delete s.flipV; }
}
/** A box (in the space `m` maps into) for a shape of size w x h whose own drawing space `m` places. */
export function boxFromMatrix(m, w, h) {
  const c = apply(m, w / 2, h / 2);
  const det = m[0] * m[3] - m[1] * m[2];
  const flipH = det < 0;
  const rot = (Math.atan2(flipH ? -m[1] : m[1], flipH ? -m[0] : m[0]) * 180) / Math.PI;
  return { x: c.x - w / 2, y: c.y - h / 2, w, h, rot: ((Math.round(rot * 100) / 100) % 360 + 360) % 360, flipH, flipV: false };
}
