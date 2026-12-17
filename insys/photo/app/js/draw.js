// Text and simple shapes, drawn with the browser's own canvas and handed to the
// engine as bitmaps.
import { Bitmap, contentBounds, crop } from './core/pixels.js';

export const FONTS = ['Arial', 'Helvetica', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Segoe UI', 'Georgia', 'Times New Roman', 'Palatino', 'Garamond', 'Courier New', 'Consolas', 'Impact', 'Comic Sans MS', 'Brush Script MT', 'system-ui', 'serif', 'sans-serif', 'monospace'];

function canvasBitmap(canvas) {
  const img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return new Bitmap(canvas.width, canvas.height, img.data);
}
const cssFont = (t) => `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${Math.max(1, t.size)}px "${String(t.font).replace(/["\\]/g, '')}", sans-serif`;

/**
 * Draw text. `anchor` is the point of the picture the text hangs from: its top-left corner, the
 * middle of its top edge, or its top-right corner, depending on the alignment.
 * Returns { bmp, x, y, padX, padY } where (x + padX, y + padY) is the anchor again.
 */
export function renderText(t, anchor) {
  const lines = String(t.text || '').replace(/\r/g, '').split('\n');
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = cssFont(t);
  const widths = lines.map((l) => probe.measureText(l).width);
  const lineH = t.size * (t.lineHeight || 1.2), maxW = Math.max(1, ...widths);
  const pad = Math.ceil(t.size * 0.35) + 2;
  const w = Math.min(16000, Math.ceil(maxW) + pad * 2), hgt = Math.min(16000, Math.ceil(lineH * lines.length) + pad * 2);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = hgt;
  const ctx = canvas.getContext('2d');
  ctx.font = cssFont(t);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = `rgb(${t.color[0]},${t.color[1]},${t.color[2]})`;
  const align = t.align || 'left';
  ctx.textAlign = align;
  const ax = align === 'center' ? pad + maxW / 2 : align === 'right' ? pad + maxW : pad;
  // the first baseline sits where a line of this height would have it
  const ascent = t.size * 0.8 + (lineH - t.size) / 2;
  lines.forEach((l, i) => ctx.fillText(l, ax, pad + ascent + i * lineH));
  const padX = Math.round(ax), padY = pad;
  return { bmp: canvasBitmap(canvas), x: Math.round(anchor.x) - padX, y: Math.round(anchor.y) - padY, padX, padY };
}

/** Draw a rectangle, an ellipse or a line between two points of the picture. Returns { bmp, x, y } or null. */
export function renderShape(kind, a, b, { color, style = 'fill', width = 6, radius = 0 }) {
  const lw = Math.max(1, width), margin = Math.ceil(lw / 2) + 2;
  const x0 = Math.floor(Math.min(a.x, b.x)) - margin, y0 = Math.floor(Math.min(a.y, b.y)) - margin;
  const w = Math.ceil(Math.max(a.x, b.x)) + margin - x0, hgt = Math.ceil(Math.max(a.y, b.y)) + margin - y0;
  if (w < 1 || hgt < 1 || w > 16000 || hgt > 16000) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = hgt;
  const ctx = canvas.getContext('2d'), col = `rgb(${color[0]},${color[1]},${color[2]})`;
  ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = radius ? 'round' : 'miter';
  ctx.translate(-x0, -y0);
  ctx.beginPath();
  if (kind === 'line') { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
  else {
    const rx = Math.min(a.x, b.x), ry = Math.min(a.y, b.y), rw = Math.abs(b.x - a.x), rh = Math.abs(b.y - a.y);
    if (kind === 'ellipse') ctx.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
    else if (radius > 0) ctx.roundRect(rx, ry, rw, rh, Math.min(radius, rw / 2, rh / 2));
    else ctx.rect(rx, ry, rw, rh);
    if (style === 'fill') ctx.fill(); else ctx.stroke();
  }
  const whole = canvasBitmap(canvas), r = contentBounds(whole);
  if (!r) return null;
  return { bmp: crop(whole, r.x, r.y, r.w, r.h), x: x0 + r.x, y: y0 + r.y };
}
