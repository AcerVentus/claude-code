// Canvas work: page images, text that the built-in PDF fonts cannot encode,
// stamps, signatures and image re-encoding for compression.
import { TEXT_PAD, textBaseline, FONT_FAMILIES } from '../model.js';
import { pdfjsLib, AnnotationMode } from './pdfjs.js';
import { layoutText, cssFont } from './overlay.js';

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

export function canvasToBytes(canvas, mime = 'image/png', quality = undefined) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) { reject(new Error('The image could not be encoded.')); return; }
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, mime, quality);
  });
}

/** Free a canvas's backing store right away (large ones add up quickly). */
export function releaseCanvas(c) { c.width = 0; c.height = 0; }

/**
 * Render a pdf.js page to a canvas.
 *  dpi: resolution; rotation: null = as displayed, 0 = unrotated page box;
 *  forms: draw form fields and annotations (as when printing).
 */
export async function renderPageToCanvas(page, { dpi = 150, rotation = null, annotations = true, maxPixels = 40e6, background = '#ffffff', intent = 'print' } = {}) {
  let scale = dpi / 72;
  let viewport = page.getViewport(rotation === null ? { scale } : { scale, rotation });
  if (viewport.width * viewport.height > maxPixels) {
    scale *= Math.sqrt(maxPixels / (viewport.width * viewport.height));
    viewport = page.getViewport(rotation === null ? { scale } : { scale, rotation });
  }
  const canvas = makeCanvas(viewport.width, viewport.height);
  const fit = page.getViewport(rotation === null ? { scale: canvas.width / (viewport.width / scale) } : { scale: canvas.width / (viewport.width / scale), rotation });
  await page.render({
    canvas, viewport: fit, background,
    annotationMode: annotations ? AnnotationMode.ENABLE : AnnotationMode.DISABLE,
    intent,
  }).promise;
  return { canvas, viewport: fit, scale: fit.scale };
}

/** PNG of a text object for characters outside the built-in fonts; maps exactly onto the object's box. */
export async function rasterizeText(o) {
  const k = Math.min(6, Math.max(2, 2400 / Math.max(o.w, o.h)));
  const { lines } = layoutText(o);
  const canvas = makeCanvas(o.w * k, o.h * k);
  const ctx = canvas.getContext('2d');
  ctx.scale(canvas.width / o.w, canvas.height / o.h);
  ctx.font = cssFont(o, o.size);
  ctx.fillStyle = o.color || '#000000';
  ctx.textBaseline = 'alphabetic';
  lines.forEach((line, i) => { if (line.trim()) ctx.fillText(line, TEXT_PAD, textBaseline(i, o.size)); });
  const bytes = await canvasToBytes(canvas);
  releaseCanvas(canvas);
  return { bytes };
}

/** Decode image bytes (PNG/JPEG/WebP/GIF/BMP…) into an ImageBitmap honouring EXIF orientation. */
export async function decodeImage(bytes, mime) {
  const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* fall through to <img> */ }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error('This image format is not supported.');
  } finally { URL.revokeObjectURL(url); }
}

/**
 * Normalise a user-supplied image for embedding: PNG and upright baseline JPEG
 * pass through untouched, everything else is converted.
 * Returns { bytes, mime, width, height }.
 */
export async function prepareImage(bytes, mime, { maxSide = 6000 } = {}) {
  const bmp = await decodeImage(bytes, mime);
  const width = bmp.width || bmp.naturalWidth; const height = bmp.height || bmp.naturalHeight;
  if (!width || !height) throw new Error('This image is empty.');
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const k = Math.min(1, maxSide / Math.max(width, height));
  // Re-encode through a canvas unless the file is a plain PNG, or a JPEG that needs no rotation or conversion.
  if (k === 1 && isPng && !isInterlacedOr16BitPng(bytes)) { bmp.close?.(); return { bytes, mime: 'image/png', width, height }; }
  if (k === 1 && isJpeg && jpegIsPlain(bytes)) { bmp.close?.(); return { bytes, mime: 'image/jpeg', width, height }; }
  const canvas = makeCanvas(width * k, height * k);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  const opaque = isJpeg;
  const out = opaque ? await canvasToBytes(canvas, 'image/jpeg', 0.92) : await canvasToBytes(canvas, 'image/png');
  const result = { bytes: out, mime: opaque ? 'image/jpeg' : 'image/png', width: canvas.width, height: canvas.height };
  releaseCanvas(canvas);
  return result;
}

function isInterlacedOr16BitPng(b) {
  // IHDR: bit depth at byte 24, interlace at byte 28.
  return b.length < 29 || b[24] === 16 || b[28] !== 0;
}

/** Baseline/progressive 1- or 3-component JPEG without an EXIF rotation. */
function jpegIsPlain(b) {
  let i = 2; let components = 0; let orientation = 1;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78) {
      const t = i + 10; const le = b[t] === 0x49;
      const u16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const u32 = (o) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
      const ifd = t + u32(t + 4);
      if (ifd + 2 <= b.length) {
        const n = u16(ifd);
        for (let k = 0; k < n && ifd + 14 + k * 12 <= b.length; k++) if (u16(ifd + 2 + k * 12) === 0x0112) orientation = u16(ifd + 10 + k * 12);
      }
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) { components = b[i + 9]; break; }
    if (marker === 0xda) break;
    i += 2 + len;
  }
  return orientation === 1 && (components === 1 || components === 3);
}

/** Trim transparent margins. Returns a new canvas, or null when nothing is drawn. */
export function trimCanvas(canvas, pad = 4) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { width: w, height: h } = canvas;
  const data = ctx.getImageData(0, 0, w, h).data;
  let x1 = w; let y1 = h; let x2 = -1; let y2 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 8) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
    }
  }
  if (x2 < 0) return null;
  x1 = Math.max(0, x1 - pad); y1 = Math.max(0, y1 - pad); x2 = Math.min(w - 1, x2 + pad); y2 = Math.min(h - 1, y2 + pad);
  const out = makeCanvas(x2 - x1 + 1, y2 - y1 + 1);
  out.getContext('2d').drawImage(canvas, x1, y1, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/** Make near-white pixels transparent (for photographed or scanned signatures). */
export function removeWhiteBackground(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (lum > 235) d[i + 3] = 0;
    else if (lum > 170) d[i + 3] = Math.round(d[i + 3] * ((235 - lum) / 65));
  }
  ctx.putImageData(img, 0, 0);
}

const SCRIPT_FONT = '"Segoe Script", "Brush Script MT", "Snell Roundhand", "Lucida Handwriting", "Apple Chancery", cursive';

/** A typed signature rendered in a handwriting font. */
export function typedSignature(text, color = '#10206b') {
  const size = 96;
  const probe = makeCanvas(10, 10).getContext('2d');
  probe.font = `italic ${size}px ${SCRIPT_FONT}`;
  const w = Math.ceil(probe.measureText(text).width) + size;
  const canvas = makeCanvas(w, size * 2);
  const ctx = canvas.getContext('2d');
  ctx.font = probe.font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, size / 2, size);
  return trimCanvas(canvas, 6);
}

/** A rubber-stamp style image: bordered, upper-case label with an optional second line. */
export function stampImage(label, { color = '#c62828', sub = '' } = {}) {
  const size = 64;
  const probe = makeCanvas(10, 10).getContext('2d');
  const main = `bold ${size}px ${FONT_FAMILIES.Helvetica.css}`;
  const small = `${size * 0.34}px ${FONT_FAMILIES.Helvetica.css}`;
  probe.font = main;
  let w = probe.measureText(label).width;
  if (sub) { probe.font = small; w = Math.max(w, probe.measureText(sub).width); }
  const padX = size * 0.5; const padY = size * 0.28;
  const hgt = size + (sub ? size * 0.46 : 0) + 2 * padY;
  const canvas = makeCanvas(w + 2 * padX, hgt);
  const ctx = canvas.getContext('2d');
  const bw = size * 0.09;
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = bw;
  ctx.globalAlpha = 0.92;
  const r = size * 0.22;
  ctx.beginPath();
  ctx.roundRect(bw / 2, bw / 2, canvas.width - bw, canvas.height - bw, r);
  ctx.stroke();
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.font = main;
  ctx.fillText(label, canvas.width / 2, padY + size * 0.86);
  if (sub) { ctx.font = small; ctx.fillText(sub, canvas.width / 2, padY + size + size * 0.36); }
  return canvas;
}

/** Image re-encoder handed to the compressor. */
export async function recodeImage(source, target) {
  let src;
  if (source.kind === 'jpeg') {
    src = await createImageBitmap(new Blob([source.bytes], { type: 'image/jpeg' }), { imageOrientation: 'none' });
    if (src.width !== source.width || src.height !== source.height) { src.close(); return null; }
  } else {
    const { pixels, width, height, channels } = source;
    const rgba = new Uint8ClampedArray(width * height * 4);
    if (channels === 3) for (let i = 0, j = 0; i < width * height; i++, j += 3) { rgba[i * 4] = pixels[j]; rgba[i * 4 + 1] = pixels[j + 1]; rgba[i * 4 + 2] = pixels[j + 2]; rgba[i * 4 + 3] = 255; }
    else for (let i = 0; i < width * height; i++) { rgba[i * 4] = pixels[i]; rgba[i * 4 + 1] = pixels[i]; rgba[i * 4 + 2] = pixels[i]; rgba[i * 4 + 3] = 255; }
    src = await createImageBitmap(new ImageData(rgba, width, height));
  }
  const canvas = makeCanvas(target.width, target.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  // Step down in halves for clean results on large reductions.
  let cur = src; let cw = src.width; let ch = src.height;
  while (cw / 2 >= target.width && ch / 2 >= target.height) {
    const step = makeCanvas(Math.ceil(cw / 2), Math.ceil(ch / 2));
    const sctx = step.getContext('2d', { alpha: false });
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(cur, 0, 0, step.width, step.height);
    if (cur !== src) releaseCanvas(cur);
    cur = step; cw = step.width; ch = step.height;
  }
  ctx.drawImage(cur, 0, 0, canvas.width, canvas.height);
  if (cur !== src) releaseCanvas(cur);
  src.close?.();
  const bytes = await canvasToBytes(canvas, 'image/jpeg', target.quality);
  const out = { bytes, width: canvas.width, height: canvas.height };
  releaseCanvas(canvas);
  return out;
}

export { pdfjsLib };
