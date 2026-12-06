// The picture on screen: keeps one canvas per layer in step with the layer's
// pixels, puts them together, and draws the result with zoom, the selection's
// "marching ants" and whatever the current tool wants to show on top.
import { hasEffects, renderEffects } from './core/effects.js';
import { compileAdjustment } from './core/adjust.js';
import { intersect, union } from './core/pixels.js';

export function bitmapToCanvas(bmp) {
  const c = document.createElement('canvas');
  c.width = bmp.w; c.height = bmp.h;
  c.getContext('2d').putImageData(new ImageData(bmp.data, bmp.w, bmp.h), 0, 0);
  return c;
}
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class View {
  constructor(host, canvas) {
    this.host = host; this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.doc = null;
    this.zoom = 1; this.ox = 0; this.oy = 0; // where the picture's top-left corner is, in CSS pixels from the canvas corner
    this.dpr = 1; this.cw = 0; this.ch = 0;
    this.cache = new Map(); // layer id -> { canvas, ctx, token, maskToken, maskOn, fxKey, under, over }
    this.comp = null; this.compCtx = null; this.compDirty = null; this.compAll = true; this.compReads = false;
    this.override = null; // { layerId, parts: [{ canvas, matrix, clipOut }] }: draw these instead of the layer
    this.overlay = null; // function (ctx, view): the current tool's drawing on top
    this.floating = null; // [{ canvas, matrix }]: drawn over the picture (text that is being typed, for example)
    this.edges = null; this.edgeKey = ''; this.antsPhase = 0; this.antsCanvas = null;
    this.frame = 0;
    this.onViewChange = null;
    this.checker = null;
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    setInterval(() => { if (this.doc && this.doc.selection && !document.hidden) { this.antsPhase = (this.antsPhase + 1) % 8; this.request(); } }, 120);
  }

  setDocument(doc) {
    this.doc = doc; this.cache.clear(); this.comp = null; this.override = null; this.floating = null; this.edges = null; this.edgeKey = '';
    this.compAll = true;
    if (doc) this.fit();
    this.request();
  }
  resize() {
    const r = this.host.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.cw = Math.max(1, Math.floor(r.width)); this.ch = Math.max(1, Math.floor(r.height));
    this.canvas.width = Math.round(this.cw * this.dpr); this.canvas.height = Math.round(this.ch * this.dpr);
    this.canvas.style.width = `${this.cw}px`; this.canvas.style.height = `${this.ch}px`;
    this.request();
  }
  request() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); }); }
  /** Everything must be put together again (a layer setting changed). */
  invalidate() { this.compAll = true; this.request(); }

  // ---- coordinates -------------------------------------------------------------
  toDoc(clientX, clientY) { const r = this.canvas.getBoundingClientRect(); return { x: (clientX - r.left - this.ox) / this.zoom, y: (clientY - r.top - this.oy) / this.zoom }; }
  toScreen(x, y) { return { x: this.ox + x * this.zoom, y: this.oy + y * this.zoom }; }
  /** The part of the picture that can be seen, in picture pixels. */
  visibleRect() {
    if (!this.doc) return null;
    const x0 = Math.max(0, Math.floor(-this.ox / this.zoom)), y0 = Math.max(0, Math.floor(-this.oy / this.zoom));
    const x1 = Math.min(this.doc.w, Math.ceil((this.cw - this.ox) / this.zoom)), y1 = Math.min(this.doc.h, Math.ceil((this.ch - this.oy) / this.zoom));
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  }
  center() { return { x: (this.cw / 2 - this.ox) / this.zoom, y: (this.ch / 2 - this.oy) / this.zoom }; }
  setZoom(zoom, anchor = null) {
    zoom = Math.max(0.01, Math.min(64, zoom));
    const a = anchor || { x: this.cw / 2, y: this.ch / 2 };
    const dx = (a.x - this.ox) / this.zoom, dy = (a.y - this.oy) / this.zoom;
    this.zoom = zoom;
    this.ox = a.x - dx * zoom; this.oy = a.y - dy * zoom;
    this.clampPan();
    this.changed();
  }
  panBy(dx, dy) { this.ox += dx; this.oy += dy; this.clampPan(); this.changed(); }
  clampPan() {
    if (!this.doc) return;
    const w = this.doc.w * this.zoom, h = this.doc.h * this.zoom, m = 60;
    // small pictures stay centred; large ones can be dragged until only a margin is left
    this.ox = w + 2 * m <= this.cw ? (this.cw - w) / 2 : Math.min(this.cw - m, Math.max(m - w, this.ox));
    this.oy = h + 2 * m <= this.ch ? (this.ch - h) / 2 : Math.min(this.ch - m, Math.max(m - h, this.oy));
  }
  /** Show the whole picture. Small pictures are not blown up unless `enlarge` is set. */
  fit(enlarge = false) {
    if (!this.doc) return;
    let z = Math.min((this.cw - 48) / this.doc.w, (this.ch - 48) / this.doc.h);
    if (!Number.isFinite(z) || z <= 0) z = 1;
    this.zoom = Math.max(0.01, Math.min(z, enlarge ? 32 : 1));
    this.ox = (this.cw - this.doc.w * this.zoom) / 2; this.oy = (this.ch - this.doc.h * this.zoom) / 2;
    this.changed();
  }
  changed() { this.request(); if (this.onViewChange) this.onViewChange(); }

  // ---- layer canvases --------------------------------------------------------------
  upload(entry, layer, rect) {
    const b = layer.bmp, mask = layer.mask && layer.maskOn ? layer.mask : null;
    const r = rect ? intersect(rect, { x: 0, y: 0, w: b.w, h: b.h }) : { x: 0, y: 0, w: b.w, h: b.h };
    if (!r) return;
    if (!mask) {
      if (entry.imageFor !== b) { entry.image = new ImageData(b.data, b.w, b.h); entry.imageFor = b; }
      entry.ctx.putImageData(entry.image, 0, 0, r.x, r.y, r.w, r.h);
      return;
    }
    const img = new ImageData(r.w, r.h), d = img.data, s = b.data, m = mask.data;
    for (let y = 0; y < r.h; y++) {
      const so = ((r.y + y) * b.w + r.x) * 4, mo = (r.y + y) * b.w + r.x, o = y * r.w * 4;
      d.set(s.subarray(so, so + r.w * 4), o);
      for (let x = 0; x < r.w; x++) { const mv = m[mo + x]; if (mv !== 255) d[o + x * 4 + 3] = (d[o + x * 4 + 3] * mv) / 255; }
    }
    entry.ctx.putImageData(img, r.x, r.y);
  }
  /** Bring the layer canvases up to date with the layers, and note what has to be put together again. */
  sync() {
    const doc = this.doc;
    const damage = doc.damage; doc.damage = [];
    const rects = new Map(); // id -> rect or null (all)
    for (const d of damage) {
      if (!rects.has(d.id)) rects.set(d.id, d.rect);
      else { const cur = rects.get(d.id); rects.set(d.id, cur === null || d.rect === null ? null : union(cur.w ? cur : d.rect, d.rect.w ? d.rect : cur)); }
    }
    const alive = new Set();
    for (const layer of doc.layers) {
      alive.add(layer.id);
      if (!layer.bmp) { if (rects.has(layer.id)) this.compAll = true; continue; }
      let entry = this.cache.get(layer.id);
      const b = layer.bmp, maskToken = layer.mask ? layer.mask.token : 0;
      const fresh = !entry || entry.canvas.width !== b.w || entry.canvas.height !== b.h || entry.token !== b.token || entry.maskToken !== maskToken || entry.maskOn !== layer.maskOn;
      if (fresh) {
        if (!entry || entry.canvas.width !== b.w || entry.canvas.height !== b.h) {
          const canvas = document.createElement('canvas');
          canvas.width = b.w; canvas.height = b.h;
          entry = { canvas, ctx: canvas.getContext('2d'), fxKey: '' };
          this.cache.set(layer.id, entry);
        }
        entry.token = b.token; entry.maskToken = maskToken; entry.maskOn = layer.maskOn;
        this.upload(entry, layer, null);
        this.compAll = true;
      } else if (rects.has(layer.id)) {
        const r = rects.get(layer.id);
        if (r === null) { this.upload(entry, layer, null); this.compAll = true; }
        else if (r.w === 0) this.compAll = true; // a setting changed, not pixels
        else {
          this.upload(entry, layer, r);
          if (hasEffects(layer)) this.compAll = true;
          else this.compDirty = union(this.compDirty, { x: r.x + layer.x, y: r.y + layer.y, w: r.w, h: r.h });
        }
      }
      if (entry.x !== layer.x || entry.y !== layer.y) { entry.x = layer.x; entry.y = layer.y; this.compAll = true; }
      // effects are redrawn when the layer has settled (not for every dab of a stroke)
      const fxKey = hasEffects(layer) ? `${layer.rev}:${JSON.stringify(layer.fx)}:${layer.x},${layer.y}` : '';
      if (fxKey !== entry.fxKey && !(doc.tx && entry.fxKey && fxKey)) {
        entry.fxKey = fxKey; entry.under = null; entry.over = null;
        if (fxKey) {
          const fx = renderEffects(layer);
          if (fx.under) entry.under = { canvas: bitmapToCanvas(fx.under.bmp), dx: fx.under.x - layer.x, dy: fx.under.y - layer.y };
          if (fx.over) entry.over = { canvas: bitmapToCanvas(fx.over.bmp), dx: fx.over.x - layer.x, dy: fx.over.y - layer.y };
        }
        this.compAll = true;
      }
    }
    for (const id of [...this.cache.keys()]) if (!alive.has(id)) { this.cache.delete(id); this.compAll = true; }
    for (const id of rects.keys()) if (!alive.has(id)) this.compAll = true;
  }

  /** Put the layers together into one canvas the size of the picture. */
  compose() {
    const doc = this.doc;
    const reads = doc.layers.some((l) => l.kind === 'adjust' && l.visible);
    if (!this.comp || this.comp.width !== doc.w || this.comp.height !== doc.h || this.compReads !== reads) {
      this.comp = document.createElement('canvas');
      this.comp.width = doc.w; this.comp.height = doc.h;
      this.compCtx = this.comp.getContext('2d', { willReadFrequently: reads });
      this.compReads = reads; this.compAll = true;
    }
    const whole = { x: 0, y: 0, w: doc.w, h: doc.h };
    let r = this.compAll ? whole : this.compDirty ? intersect({ x: Math.floor(this.compDirty.x), y: Math.floor(this.compDirty.y), w: Math.ceil(this.compDirty.w) + 1, h: Math.ceil(this.compDirty.h) + 1 }, whole) : null;
    this.compAll = false; this.compDirty = null;
    if (!r) return;
    const ctx = this.compCtx;
    ctx.save();
    ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();
    ctx.clearRect(r.x, r.y, r.w, r.h);
    for (const layer of doc.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      if (layer.kind === 'adjust') { this.composeAdjustment(ctx, layer, r); continue; }
      const entry = this.cache.get(layer.id);
      if (!entry) continue;
      ctx.globalAlpha = layer.opacity;
      if (entry.under) { ctx.globalCompositeOperation = 'source-over'; ctx.drawImage(entry.under.canvas, layer.x + entry.under.dx, layer.y + entry.under.dy); }
      ctx.globalCompositeOperation = layer.blend === 'normal' ? 'source-over' : layer.blend;
      const parts = this.override && this.override.layerId === layer.id ? this.override.parts : [{ canvas: entry.canvas, matrix: [1, 0, 0, 1, layer.x, layer.y] }];
      for (const part of parts) {
        ctx.save();
        if (part.clipOut) { ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.rect(part.clipOut.x, part.clipOut.y, part.clipOut.w, part.clipOut.h); ctx.clip('evenodd'); }
        ctx.transform(...part.matrix);
        ctx.imageSmoothingEnabled = part.smooth !== false;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(part.canvas, 0, 0);
        ctx.restore();
      }
      if (entry.over) { ctx.globalCompositeOperation = 'source-over'; ctx.drawImage(entry.over.canvas, layer.x + entry.over.dx, layer.y + entry.over.dy); }
    }
    ctx.restore();
  }
  composeAdjustment(ctx, layer, r) {
    const img = ctx.getImageData(r.x, r.y, r.w, r.h), d = img.data;
    const mask = layer.mask && layer.maskOn ? layer.mask : null, opacity = layer.opacity;
    const before = mask || opacity < 1 ? d.slice() : null;
    compileAdjustment(layer.adjust.type, layer.adjust.params)(d);
    if (before) {
      for (let y = 0; y < r.h; y++) {
        for (let x = 0; x < r.w; x++) {
          const a = opacity * (mask ? mask.data[(r.y + y) * mask.w + r.x + x] / 255 : 1);
          if (a >= 1) continue;
          const i = (y * r.w + x) * 4;
          d[i] = before[i] + (d[i] - before[i]) * a; d[i + 1] = before[i + 1] + (d[i + 1] - before[i + 1]) * a; d[i + 2] = before[i + 2] + (d[i + 2] - before[i + 2]) * a;
        }
      }
    }
    ctx.putImageData(img, r.x, r.y);
  }

  // ---- the screen --------------------------------------------------------------------
  draw() {
    const ctx = this.ctx, dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = cssVar('--sunken') || '#e6e5e0';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const doc = this.doc;
    if (!doc) return;
    this.sync();
    this.compose();
    const x = Math.round(this.ox * dpr), y = Math.round(this.oy * dpr), w = Math.max(1, Math.round(doc.w * this.zoom * dpr)), h = Math.max(1, Math.round(doc.h * this.zoom * dpr));
    // a soft edge so that a white picture can be told from the background
    ctx.fillStyle = 'rgba(0,0,0,.18)';
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    ctx.fillStyle = this.checkerPattern(ctx);
    ctx.fillRect(x, y, w, h);
    // zoomed in to a whole multiple, every pixel of the picture is drawn as a crisp square with its exact colour
    ctx.imageSmoothingEnabled = this.zoom < 1 || (this.zoom < 3 && !Number.isInteger(this.zoom));
    ctx.imageSmoothingQuality = this.zoom < 1 ? 'high' : 'low';
    ctx.drawImage(this.comp, x, y, w, h);
    if (this.floating) {
      ctx.save();
      ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      ctx.setTransform(this.zoom * dpr, 0, 0, this.zoom * dpr, this.ox * dpr, this.oy * dpr);
      for (const part of this.floating) { ctx.save(); ctx.transform(...part.matrix); ctx.drawImage(part.canvas, 0, 0); ctx.restore(); }
      ctx.restore();
    }
    if (this.zoom >= 16) this.drawPixelGrid(ctx, x, y, w, h);
    if (doc.selection) this.drawAnts(ctx);
    if (this.overlay) {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.overlay(ctx, this);
      ctx.restore();
    }
  }
  checkerPattern(ctx) {
    const dark = document.documentElement.dataset.theme === 'dark';
    if (!this.checker || this.checkerDark !== dark) {
      const c = document.createElement('canvas'), s = Math.round(8 * this.dpr);
      c.width = c.height = s * 2;
      const g = c.getContext('2d');
      g.fillStyle = dark ? '#3a3a38' : '#ffffff'; g.fillRect(0, 0, s * 2, s * 2);
      g.fillStyle = dark ? '#2b2b2a' : '#d9d9d6'; g.fillRect(0, 0, s, s); g.fillRect(s, s, s, s);
      this.checker = c; this.checkerDark = dark;
    }
    return ctx.createPattern(this.checker, 'repeat');
  }
  drawPixelGrid(ctx, x, y, w, h) {
    const step = this.zoom * this.dpr;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, this.canvas.width, this.canvas.height); ctx.clip();
    ctx.strokeStyle = 'rgba(128,128,128,.35)'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let px = Math.max(0, Math.ceil(-x / step)); px * step + x < Math.min(this.canvas.width, x + w); px++) { const sx = Math.round(x + px * step) + 0.5; ctx.moveTo(sx, Math.max(0, y)); ctx.lineTo(sx, Math.min(this.canvas.height, y + h)); }
    for (let py = Math.max(0, Math.ceil(-y / step)); py * step + y < Math.min(this.canvas.height, y + h); py++) { const sy = Math.round(y + py * step) + 0.5; ctx.moveTo(Math.max(0, x), sy); ctx.lineTo(Math.min(this.canvas.width, x + w), sy); }
    ctx.stroke();
    ctx.restore();
  }
  /** The outline of the selection as moving dashes. The outline is worked out at screen resolution. */
  drawAnts(ctx) {
    const sel = this.doc.selection, W = this.canvas.width, H = this.canvas.height, scale = this.zoom * this.dpr;
    const key = `${sel.token}:${W}:${H}:${scale}:${this.ox}:${this.oy}`;
    if (key !== this.edgeKey) {
      this.edgeKey = key;
      const img = new ImageData(W, H), d = new Uint32Array(img.data.buffer), s = sel.data, sw = sel.w, sh = sel.h;
      const xs = new Int32Array(W);
      const ox = this.ox * this.dpr, oy = this.oy * this.dpr;
      for (let x = 0; x < W; x++) { const v = Math.floor((x - ox) / scale); xs[x] = v >= 0 && v < sw ? v : -1; }
      let prevRow = new Uint8Array(W), row = new Uint8Array(W);
      for (let y = 0; y < H; y++) {
        const dy = Math.floor((y - oy) / scale), base = dy >= 0 && dy < sh ? dy * sw : -1;
        for (let x = 0; x < W; x++) row[x] = base >= 0 && xs[x] >= 0 && s[base + xs[x]] >= 128 ? 1 : 0;
        const o = y * W;
        for (let x = 0; x < W; x++) if (row[x] !== (x ? row[x - 1] : 0) || row[x] !== prevRow[x]) d[o + x] = 0xff000000;
        const t = prevRow; prevRow = row; row = t;
      }
      if (!this.edges) this.edges = document.createElement('canvas');
      this.edges.width = W; this.edges.height = H;
      this.edges.getContext('2d').putImageData(img, 0, 0);
    }
    if (!this.antsCanvas) this.antsCanvas = document.createElement('canvas');
    const a = this.antsCanvas;
    if (a.width !== W || a.height !== H) { a.width = W; a.height = H; }
    const g = a.getContext('2d');
    g.globalCompositeOperation = 'copy';
    g.drawImage(this.edges, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = this.antsPattern(g);
    g.fillRect(0, 0, W, H);
    ctx.drawImage(a, 0, 0);
  }
  antsPattern(g) {
    if (!this.antTiles) {
      this.antTiles = [];
      for (let phase = 0; phase < 8; phase++) {
        const c = document.createElement('canvas');
        c.width = c.height = 8;
        const t = c.getContext('2d'), img = t.createImageData(8, 8);
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const on = ((x + y + phase) & 7) < 4, i = (y * 8 + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = on ? 0 : 255; img.data[i + 3] = 255; }
        t.putImageData(img, 0, 0);
        this.antTiles.push(c);
      }
    }
    return g.createPattern(this.antTiles[this.antsPhase], 'repeat');
  }
}
