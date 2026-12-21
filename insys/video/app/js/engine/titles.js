// A title as a picture: its text drawn on a clear sheet the size of the project frame.
// The renderer then places that sheet like any other picture, so a title can be moved, scaled,
// turned, faded and blended with the same settings as a clip.
import { TITLE_DEFAULTS } from '../core/model.js';

const FAMILIES = /^[\w \-,'"]+$/;

/** The CSS font of a title. */
export function titleFont(title) {
  const family = FAMILIES.test(title.font || '') ? title.font : TITLE_DEFAULTS.font;
  return `${title.italic ? 'italic ' : ''}${Number(title.weight) || 400} ${Math.max(4, Number(title.size) || 96)}px ${family}`;
}

/** Draw a title for a frame of width by height. Returns premultiplied RGBA bytes. */
export function drawTitle(input, width, height) {
  const title = { ...TITLE_DEFAULTS, ...input };
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const size = Math.max(4, Number(title.size) || 96);
  const lines = String(title.text ?? '').replace(/\r\n?/g, '\n').split('\n').slice(0, 40);
  const step = size * (Number(title.lineHeight) || 1.2);
  ctx.font = titleFont(title);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = title.align === 'left' ? 'left' : title.align === 'right' ? 'right' : 'center';
  const margin = Math.round(width * 0.06);
  const x = ctx.textAlign === 'left' ? margin : ctx.textAlign === 'right' ? width - margin : width / 2;
  // the block of lines is centred on the frame; the clip's position then moves it from there
  const blockH = step * (lines.length - 1) + size;
  const top = (height - blockH) / 2;
  const widths = lines.map((line) => ctx.measureText(line).width);
  const widest = Math.max(0, ...widths);
  if (title.boxOpacity > 0 && widest > 0) {
    const pad = size * 0.35;
    const left = ctx.textAlign === 'left' ? x : ctx.textAlign === 'right' ? x - widest : x - widest / 2;
    ctx.globalAlpha = Math.min(1, title.boxOpacity / 100);
    ctx.fillStyle = title.boxColor;
    ctx.fillRect(left - pad, top - pad * 0.6, widest + pad * 2, blockH + pad * 1.4);
    ctx.globalAlpha = 1;
  }
  ctx.lineJoin = 'round';
  lines.forEach((line, i) => {
    const y = top + size * 0.8 + i * step;
    if (title.outlineWidth > 0) { ctx.strokeStyle = title.outlineColor; ctx.lineWidth = title.outlineWidth * 2; ctx.strokeText(line, x, y); }
    ctx.fillStyle = title.color;
    ctx.fillText(line, x, y);
  });
  return premultiply(ctx.getImageData(0, 0, width, height).data);
}

/** Straight RGBA to premultiplied RGBA, in place. */
export function premultiply(data) {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 255) continue;
    if (a === 0) { data[i] = 0; data[i + 1] = 0; data[i + 2] = 0; continue; }
    data[i] = Math.round((data[i] * a) / 255); data[i + 1] = Math.round((data[i + 1] * a) / 255); data[i + 2] = Math.round((data[i + 2] * a) / 255);
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
