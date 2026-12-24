// The outline of a shape: works out a preset shape (or a custom one) for a given width and
// height, the way the PowerPoint file format defines it: a list of adjust values, a list of
// guide formulas, and paths whose points are guides.
import { PRESETS } from './presets.data.js';

const ANGLE = 60000;                 // file angles are 60000ths of a degree
const rad = (a) => (a / ANGLE) * (Math.PI / 180);
const fileAngle = (r) => (r * 180 / Math.PI) * ANGLE;

export const presetNames = () => Object.keys(PRESETS);
export const hasPreset = (name) => Object.hasOwn(PRESETS, name);
export const presetDef = (name) => PRESETS[name] || PRESETS.rect;

/** The definition a shape's geometry stands for: a preset's, or the shape's own. */
export const defOf = (geom) => (geom && geom.cust ? geom.cust : presetDef(geom && geom.prst));

function builtins(w, h) {
  const ss = Math.min(w, h), ls = Math.max(w, h);
  return {
    '3cd4': 16200000, '3cd8': 8100000, '5cd8': 13500000, '7cd8': 18900000, cd2: 10800000, cd4: 5400000, cd8: 2700000,
    t: 0, l: 0, b: h, r: w, h, w, hc: w / 2, vc: h / 2,
    hd2: h / 2, hd3: h / 3, hd4: h / 4, hd5: h / 5, hd6: h / 6, hd8: h / 8, hd10: h / 10, hd12: h / 12, hd32: h / 32,
    wd2: w / 2, wd3: w / 3, wd4: w / 4, wd5: w / 5, wd6: w / 6, wd8: w / 8, wd10: w / 10, wd12: w / 12, wd32: w / 32,
    ls, ss, ssd2: ss / 2, ssd4: ss / 4, ssd6: ss / 6, ssd8: ss / 8, ssd16: ss / 16, ssd32: ss / 32,
  };
}
function formula(fmla, get) {
  const p = fmla.trim().split(/\s+/);
  const a = () => get(p[1]), b = () => get(p[2]), c = () => get(p[3]);
  switch (p[0]) {
    case '*/': { const z = c(); return z === 0 ? 0 : (a() * b()) / z; }
    case '+-': return a() + b() - c();
    case '+/': { const z = c(); return z === 0 ? 0 : (a() + b()) / z; }
    case '?:': return a() > 0 ? b() : c();
    case 'abs': return Math.abs(a());
    case 'at2': return fileAngle(Math.atan2(b(), a()));
    case 'cat2': return a() * Math.cos(Math.atan2(c(), b()));
    case 'cos': return a() * Math.cos(rad(b()));
    case 'max': return Math.max(a(), b());
    case 'min': return Math.min(a(), b());
    case 'mod': return Math.sqrt(a() ** 2 + b() ** 2 + c() ** 2);
    case 'pin': { const lo = a(), v = b(), hi = c(); return v < lo ? lo : v > hi ? hi : v; }
    case 'sat2': return a() * Math.sin(Math.atan2(c(), b()));
    case 'sin': return a() * Math.sin(rad(b()));
    case 'sqrt': return Math.sqrt(Math.max(0, a()));
    case 'tan': return a() * Math.tan(rad(b()));
    case 'val': return a();
    default: return 0;
  }
}
/** Every guide of a definition, for a size and a set of adjust values. Returns a lookup function. */
export function guides(def, w, h, av = {}) {
  const vals = builtins(w, h);
  const get = (name) => {
    if (typeof name === 'number') return name;
    if (Object.hasOwn(vals, name)) return vals[name];
    const n = Number(name);
    return Number.isFinite(n) ? n : 0;
  };
  for (const [name, fmla] of def.av || []) vals[name] = Object.hasOwn(av, name) ? Number(av[name]) : formula(fmla, get);
  for (const [name, fmla] of def.gd || []) vals[name] = formula(fmla, get);
  return get;
}

// The angle on an ellipse as files give it (the direction seen from the centre) to the angle
// that runs evenly round it, keeping whole turns.
function onEllipse(angle, rx, ry) {
  if (rx === ry || rx === 0 || ry === 0) return angle;
  const turned = Math.atan2(rx * Math.sin(angle), ry * Math.cos(angle));
  const plain = Math.atan2(Math.sin(angle), Math.cos(angle));
  return angle + (turned - plain);
}
const n2 = (v) => { const r = Math.round(v * 100) / 100; return Object.is(r, -0) ? 0 : r; };

/**
 * The paths of a shape, in the units of w and h, as SVG path data.
 * Returns { paths: [{ d, fill, stroke }], rect: { l, t, r, b }, get } where `fill` is 'norm',
 * 'none', 'lighten', 'lightenLess', 'darken' or 'darkenLess' and `get` looks a guide up.
 */
/**
 * The outlines of a shape of size w x h: { paths: [{ d, fill, stroke }], rect (where its text goes), get }.
 * `k` scales what comes out (paths and rect), so that a shape measured in the file's units can be drawn in pixels.
 */
export function shapePaths(geom, w, h, k = 1) {
  const def = defOf(geom);
  const get = guides(def, w, h, (geom && geom.av) || {});
  const paths = [];
  for (const p of def.paths || []) {
    const sx = (p.w ? w / p.w : 1) * k, sy = (p.h ? h / p.h : 1) * k;
    let d = '', cx = 0, cy = 0, startX = 0, startY = 0;
    for (const c of p.c) {
      const op = c[0];
      if (op === 'M' || op === 'L') {
        cx = get(c[1]) * sx; cy = get(c[2]) * sy;
        if (op === 'M') { startX = cx; startY = cy; }
        d += `${op}${n2(cx)} ${n2(cy)}`;
      } else if (op === 'Q') {
        const x1 = get(c[1]) * sx, y1 = get(c[2]) * sy;
        cx = get(c[3]) * sx; cy = get(c[4]) * sy;
        d += `Q${n2(x1)} ${n2(y1)} ${n2(cx)} ${n2(cy)}`;
      } else if (op === 'C') {
        const x1 = get(c[1]) * sx, y1 = get(c[2]) * sy, x2 = get(c[3]) * sx, y2 = get(c[4]) * sy;
        cx = get(c[5]) * sx; cy = get(c[6]) * sy;
        d += `C${n2(x1)} ${n2(y1)} ${n2(x2)} ${n2(y2)} ${n2(cx)} ${n2(cy)}`;
      } else if (op === 'A') {
        const rx = get(c[1]) * sx, ry = get(c[2]) * sy;
        const st = rad(get(c[3])), sw = rad(get(c[4]));
        if (rx <= 0 || ry <= 0 || sw === 0) continue;
        const t0 = onEllipse(st, rx, ry), t1 = onEllipse(st + sw, rx, ry);
        const ox = cx - rx * Math.cos(t0), oy = cy - ry * Math.sin(t0);
        // an arc of half a turn or more is drawn in pieces, which SVG needs for a whole turn
        const pieces = Math.max(1, Math.ceil(Math.abs(t1 - t0) / (Math.PI * 0.75) - 1e-9));
        for (let k = 1; k <= pieces; k++) {
          const t = t0 + ((t1 - t0) * k) / pieces;
          cx = ox + rx * Math.cos(t); cy = oy + ry * Math.sin(t);
          d += `A${n2(rx)} ${n2(ry)} 0 0 ${sw > 0 ? 1 : 0} ${n2(cx)} ${n2(cy)}`;
        }
      } else if (op === 'Z') { d += 'Z'; cx = startX; cy = startY; }
    }
    if (d) paths.push({ d, fill: p.fill || 'norm', stroke: p.stroke !== false });
  }
  const rc = def.rect;
  const rect = rc ? { l: get(rc[0]) * k, t: get(rc[1]) * k, r: get(rc[2]) * k, b: get(rc[3]) * k } : { l: 0, t: 0, r: w * k, b: h * k };
  if (!(rect.r > rect.l) || !(rect.b > rect.t)) { rect.l = 0; rect.t = 0; rect.r = w * k; rect.b = h * k; }
  return { paths, rect, get };
}

/** The places a connector can attach to: [{ x, y, ang }] in the shape's own box, ang in degrees. */
export function connectionSites(geom, w, h) {
  const def = defOf(geom);
  if (!def.cxn || !def.cxn.length) {
    return [{ x: w / 2, y: 0, ang: 270 }, { x: 0, y: h / 2, ang: 180 }, { x: w / 2, y: h, ang: 90 }, { x: w, y: h / 2, ang: 0 }];
  }
  const get = guides(def, w, h, (geom && geom.av) || {});
  return def.cxn.map(([ang, x, y]) => ({ x: get(x), y: get(y), ang: get(ang) / ANGLE }));
}

/** The yellow handles of a shape: [{ x, y, index }] in the shape's own box. */
export function adjustHandles(geom, w, h) {
  const def = defOf(geom);
  if (!def.ah) return [];
  const get = guides(def, w, h, (geom && geom.av) || {});
  return def.ah.map((a, index) => ({ x: get(a.x), y: get(a.y), index }));
}
/**
 * Move a yellow handle to (x, y) in the shape's own box. Returns the new adjust values
 * ({ name: value }), kept inside what the shape allows.
 */
export function dragHandle(geom, w, h, index, x, y) {
  const def = defOf(geom);
  const a = def.ah && def.ah[index];
  const av = { ...((geom && geom.av) || {}) };
  if (!a) return av;
  const at = (trial) => { const get = guides(def, w, h, trial); return { x: get(a.x), y: get(a.y), get }; };
  // one adjust value at a time: the value in its range that puts the handle nearest the pointer
  const solve = (name, lo, hi, dist) => {
    if (!name) return;
    const base = at(av).get;
    let min = base(lo), max = base(hi);
    if (!Number.isFinite(min)) min = -100000;
    if (!Number.isFinite(max)) max = 100000;
    if (min > max) [min, max] = [max, min];
    min = Math.max(min, -1e7); max = Math.min(max, 1e7);
    let best = Number(av[name] ?? base(name)), bestD = Infinity;
    const steps = 48;
    let a0 = min, a1 = max;
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i <= steps; i++) {
        const v = a0 + ((a1 - a0) * i) / steps;
        const d = dist(at({ ...av, [name]: v }));
        if (d < bestD) { bestD = d; best = v; }
      }
      const span = (a1 - a0) / steps;
      a0 = Math.max(min, best - span); a1 = Math.min(max, best + span);
    }
    av[name] = Math.round(best);
  };
  if (a.t === 'xy') {
    solve(a.gdRefX, a.minX, a.maxX, (p) => Math.abs(p.x - x));
    solve(a.gdRefY, a.minY, a.maxY, (p) => Math.abs(p.y - y));
  } else {
    if (a.gdRefAng) {
      const get = at(av).get;
      let ang = fileAngle(Math.atan2(y - h / 2, x - w / 2));
      if (ang < 0) ang += 360 * ANGLE;
      const lo = get(a.minAng), hi = get(a.maxAng);
      av[a.gdRefAng] = Math.round(Math.min(Math.max(ang, Math.min(lo, hi)), Math.max(lo, hi)));
    }
    solve(a.gdRefR, a.minR, a.maxR, (p) => Math.hypot(p.x - x, p.y - y));
  }
  return av;
}

/** The adjust values a preset starts with: { name: value }. */
export function defaultAdjusts(name) {
  const def = presetDef(name);
  const get = guides(def, 100000, 100000, {});
  return Object.fromEntries((def.av || []).map(([n]) => [n, get(n)]));
}
/** True for the presets that are lines: they have no inside to fill. */
export const isLinePreset = (name) => /^(line|lineInv|straightConnector1|bentConnector[2-5]|curvedConnector[2-5]|arc|leftBracket|rightBracket|leftBrace|rightBrace|bracketPair|bracePair)$/.test(name || '');
export const isConnectorPreset = (name) => /^(line|straightConnector1|bentConnector[2-5]|curvedConnector[2-5])$/.test(name || '');
