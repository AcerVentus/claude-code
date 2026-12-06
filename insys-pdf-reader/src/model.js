// The editable-object model shared by the UI and the PDF writer.
//
// All coordinates are in PDF default user space (points, y up) of the page the
// object lives on, so objects stay glued to page content under any zoom or
// page rotation.
//
// "Box" objects (text, image, note) have an orientation: (x, y) is the
// top-left corner as the reader sees it upright, `rot` (0/90/180/270) is the
// counter-clockwise rotation in user space that makes them appear upright on
// a page whose /Rotate equals `rot`.

export const ANNOT_TYPES = new Set(['highlight', 'underline', 'strikeout', 'note', 'ink', 'rect', 'ellipse', 'line', 'arrow']);
export const CONTENT_TYPES = new Set(['text', 'image', 'whiteout']);
export const MARKUP_TYPES = new Set(['highlight', 'underline', 'strikeout']);
export const BOX_TYPES = new Set(['text', 'image', 'note']);
export const ALL_TYPES = new Set([...ANNOT_TYPES, ...CONTENT_TYPES, 'redact']);

export const NOTE_SIZE = 20;
export const TEXT_PAD = 2;
export const TEXT_ASCENT = 0.9;
export const TEXT_LINE = 1.2;

export const FONT_FAMILIES = {
  Helvetica: { label: 'Sans (Helvetica)', css: 'Helvetica, Arial, "Liberation Sans", sans-serif' },
  Times: { label: 'Serif (Times)', css: '"Times New Roman", Times, "Liberation Serif", serif' },
  Courier: { label: 'Mono (Courier)', css: '"Courier New", Courier, "Liberation Mono", monospace' },
};

let counter = 0;
export function newId() {
  counter += 1;
  return `o${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Unit vectors of a box object's own frame in user space: u = right, v = down. */
export function boxAxes(rot) {
  const r = (((rot || 0) % 360) + 360) % 360;
  const c = r === 0 ? 1 : r === 180 ? -1 : 0;
  const s = r === 90 ? 1 : r === 270 ? -1 : 0;
  return { u: [c, s], v: [s, -c] };
}

/** Corners of a box object in user space: [topLeft, topRight, bottomRight, bottomLeft]. */
export function boxCorners(o) {
  const { u, v } = boxAxes(o.rot);
  const p = (a, b) => [o.x + a * u[0] + b * v[0], o.y + a * u[1] + b * v[1]];
  return [p(0, 0), p(o.w, 0), p(o.w, o.h), p(0, o.h)];
}

const boundsOf = (pts) => {
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const [x, y] of pts) { if (x < x1) x1 = x; if (y < y1) y1 = y; if (x > x2) x2 = x; if (y > y2) y2 = y; }
  return [x1, y1, x2, y2];
};

/** Head strokes for an arrow ending at (x2, y2): [[ax, ay], [bx, by]]. */
export function arrowHead(o) {
  const dx = o.x2 - o.x1; const dy = o.y2 - o.y1;
  const len = Math.hypot(dx, dy) || 1;
  const size = Math.min(Math.max(8, o.width * 4), Math.max(len * 0.6, 2));
  const ang = Math.atan2(dy, dx);
  const spread = Math.PI / 7;
  return [
    [o.x2 - size * Math.cos(ang - spread), o.y2 - size * Math.sin(ang - spread)],
    [o.x2 - size * Math.cos(ang + spread), o.y2 - size * Math.sin(ang + spread)],
  ];
}

/** Axis-aligned bounds in user space, including stroke width: [x1, y1, x2, y2]. */
export function objectBounds(o) {
  switch (o.type) {
    case 'highlight': case 'underline': case 'strikeout': {
      const pts = [];
      for (const q of o.quads) for (let i = 0; i < 8; i += 2) pts.push([q[i], q[i + 1]]);
      return boundsOf(pts);
    }
    case 'ink': {
      const pts = [];
      for (const path of o.paths) for (let i = 0; i < path.length; i += 2) pts.push([path[i], path[i + 1]]);
      const b = boundsOf(pts);
      const m = o.width / 2 + 1;
      return [b[0] - m, b[1] - m, b[2] + m, b[3] + m];
    }
    case 'rect': case 'ellipse': {
      const m = (o.width || 0) / 2;
      return [Math.min(o.x1, o.x2) - m, Math.min(o.y1, o.y2) - m, Math.max(o.x1, o.x2) + m, Math.max(o.y1, o.y2) + m];
    }
    case 'whiteout': case 'redact':
      return [Math.min(o.x1, o.x2), Math.min(o.y1, o.y2), Math.max(o.x1, o.x2), Math.max(o.y1, o.y2)];
    case 'line': case 'arrow': {
      const pts = [[o.x1, o.y1], [o.x2, o.y2]];
      if (o.type === 'arrow') pts.push(...arrowHead(o));
      const b = boundsOf(pts);
      const m = o.width / 2 + 1;
      return [b[0] - m, b[1] - m, b[2] + m, b[3] + m];
    }
    case 'text': case 'image': case 'note':
      return boundsOf(boxCorners(o));
    default:
      return [0, 0, 0, 0];
  }
}

/** Move an object by (dx, dy) in user space. Returns a new object. */
export function translateObject(o, dx, dy) {
  const n = structuredClone(o);
  switch (o.type) {
    case 'highlight': case 'underline': case 'strikeout':
      n.quads = o.quads.map((q) => q.map((val, i) => val + (i % 2 ? dy : dx)));
      break;
    case 'ink':
      n.paths = o.paths.map((p) => p.map((val, i) => val + (i % 2 ? dy : dx)));
      break;
    case 'rect': case 'ellipse': case 'line': case 'arrow': case 'whiteout': case 'redact':
      n.x1 += dx; n.x2 += dx; n.y1 += dy; n.y2 += dy;
      break;
    default:
      n.x += dx; n.y += dy;
  }
  return n;
}

/** Size (in points) of a text object's box for the given line widths. */
export function textBoxSize(lineWidths, size) {
  const w = Math.max(size * 0.5, ...lineWidths) + 2 * TEXT_PAD;
  const h = Math.max(1, lineWidths.length) * size * TEXT_LINE + 2 * TEXT_PAD;
  return { w, h };
}

/** Baseline offset (down from the box top) of line `i`. */
export const textBaseline = (i, size) => TEXT_PAD + size * TEXT_ASCENT + i * size * TEXT_LINE;

/** Midpoint-smoothed path through points: list of segments usable for SVG and PDF alike. */
export function smoothPath(flat) {
  const pts = [];
  for (let i = 0; i + 1 < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
  if (!pts.length) return [];
  const segs = [{ op: 'M', p: pts[0] }];
  if (pts.length === 1) { segs.push({ op: 'L', p: pts[0] }); return segs; }
  if (pts.length === 2) { segs.push({ op: 'L', p: pts[1] }); return segs; }
  for (let i = 1; i < pts.length - 1; i++) {
    const mid = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2];
    segs.push({ op: 'Q', c: pts[i], p: mid });
  }
  segs.push({ op: 'L', p: pts[pts.length - 1] });
  return segs;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isColor = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

/** Validate an object read back from a file. Returns a clean copy or null. */
export function sanitizeObject(raw) {
  if (!raw || typeof raw !== 'object' || !ALL_TYPES.has(raw.type)) return null;
  const o = { type: raw.type, id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 64) : newId() };
  for (const k of ['author', 'comment', 'created', 'modified']) if (typeof raw[k] === 'string') o[k] = raw[k].slice(0, 20000);
  if (isColor(raw.color)) o.color = raw.color;
  if (isNum(raw.opacity)) o.opacity = Math.min(1, Math.max(0.05, raw.opacity));
  if (isNum(raw.width)) o.width = Math.min(60, Math.max(0.1, raw.width));
  switch (raw.type) {
    case 'highlight': case 'underline': case 'strikeout':
      if (!Array.isArray(raw.quads) || !raw.quads.length || raw.quads.length > 5000) return null;
      if (!raw.quads.every((q) => Array.isArray(q) && q.length === 8 && q.every(isNum))) return null;
      o.quads = raw.quads.map((q) => q.slice());
      if (!o.color) o.color = '#ffe14d';
      break;
    case 'ink':
      if (!Array.isArray(raw.paths) || !raw.paths.length || raw.paths.length > 5000) return null;
      if (!raw.paths.every((p) => Array.isArray(p) && p.length >= 2 && p.length % 2 === 0 && p.length <= 100000 && p.every(isNum))) return null;
      o.paths = raw.paths.map((p) => p.slice());
      if (!o.color) o.color = '#e02020';
      if (!o.width) o.width = 2;
      break;
    case 'rect': case 'ellipse': case 'line': case 'arrow': case 'whiteout': case 'redact':
      if (![raw.x1, raw.y1, raw.x2, raw.y2].every(isNum)) return null;
      Object.assign(o, { x1: raw.x1, y1: raw.y1, x2: raw.x2, y2: raw.y2 });
      if (raw.type === 'whiteout') { if (!o.color) o.color = '#ffffff'; } else if (raw.type !== 'redact') {
        if (!o.color) o.color = '#e02020';
        if (!o.width) o.width = 2;
        if (isColor(raw.fill)) o.fill = raw.fill;
      }
      break;
    case 'note':
      if (![raw.x, raw.y].every(isNum)) return null;
      Object.assign(o, { x: raw.x, y: raw.y, w: NOTE_SIZE, h: NOTE_SIZE, rot: [0, 90, 180, 270].includes(raw.rot) ? raw.rot : 0 });
      if (!o.color) o.color = '#ffd24d';
      break;
    case 'text':
      if (![raw.x, raw.y, raw.w, raw.h, raw.size].every(isNum) || typeof raw.text !== 'string') return null;
      Object.assign(o, {
        x: raw.x, y: raw.y, w: raw.w, h: raw.h, rot: [0, 90, 180, 270].includes(raw.rot) ? raw.rot : 0,
        text: raw.text.slice(0, 20000), size: Math.min(400, Math.max(2, raw.size)),
        font: FONT_FAMILIES[raw.font] ? raw.font : 'Helvetica', bold: !!raw.bold, italic: !!raw.italic,
      });
      if (!o.color) o.color = '#000000';
      break;
    case 'image':
      if (![raw.x, raw.y, raw.w, raw.h].every(isNum) || typeof raw.asset !== 'string') return null;
      Object.assign(o, { x: raw.x, y: raw.y, w: raw.w, h: raw.h, rot: [0, 90, 180, 270].includes(raw.rot) ? raw.rot : 0, asset: raw.asset });
      if (typeof raw.role === 'string') o.role = raw.role.slice(0, 32);
      break;
    default:
      return null;
  }
  return o;
}
