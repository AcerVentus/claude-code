// Pictures and other bytes a deck carries. The same bytes always get the same id, so a picture
// used on ten slides, or copied from one deck to another, is kept once.

/** A quick, well-spread number for some bytes (cyrb53); not for security, only to tell files apart. */
export function hashBytes(bytes) {
  let h1 = 0xdeadbeef ^ bytes.length, h2 = 0x41c6ce57 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    const ch = bytes[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
export const mediaId = (bytes) => `m${hashBytes(bytes).toString(36)}${bytes.length.toString(36)}`;

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
  tif: 'image/tiff', tiff: 'image/tiff', emf: 'image/x-emf', wmf: 'image/x-wmf', wdp: 'image/vnd.ms-photo', jxr: 'image/vnd.ms-photo',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', wmv: 'video/x-ms-wmv', avi: 'video/x-msvideo', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', wma: 'audio/x-ms-wma',
};
export const typeOfExt = (ext) => TYPES[String(ext || '').toLowerCase()] || 'application/octet-stream';
const ascii = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));
/** What some bytes are, from their first bytes: { type, ext } or null when not a kind of picture this app knows. */
export function sniff(b) {
  if (!b || b.length < 4) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: 'image/png', ext: 'png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpeg' };
  if (ascii(b, 0, 4) === 'GIF8') return { type: 'image/gif', ext: 'gif' };
  if (ascii(b, 0, 4) === 'RIFF' && b.length > 12 && ascii(b, 8, 4) === 'WEBP') return { type: 'image/webp', ext: 'webp' };
  if (b[0] === 0x42 && b[1] === 0x4d) return { type: 'image/bmp', ext: 'bmp' };
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a)) return { type: 'image/tiff', ext: 'tiff' };
  if (b[0] === 1 && b[1] === 0 && b[2] === 0 && b[3] === 0 && b.length > 44 && ascii(b, 40, 4) === ' EMF') return { type: 'image/x-emf', ext: 'emf' };
  if ((b[0] === 0xd7 && b[1] === 0xcd && b[2] === 0xc6 && b[3] === 0x9a) || (b[0] === 1 && b[1] === 0 && b[2] === 9 && b[3] === 0)) return { type: 'image/x-wmf', ext: 'wmf' };
  const head = new TextDecoder().decode(b.subarray(0, Math.min(b.length, 1024))).replace(/^\ufeff/, '').trimStart();
  if (/^<svg[\s>]/i.test(head) || (/^<\?xml|^<!--|^<!DOCTYPE svg/i.test(head) && /<svg[\s>]/i.test(new TextDecoder().decode(b.subarray(0, Math.min(b.length, 65536)))))) return { type: 'image/svg+xml', ext: 'svg' };
  return null;
}
/** Pictures the app can draw itself. The rest (EMF, WMF, TIFF) are kept in the file and shown as a labelled box. */
export const canDraw = (type) => /^image\/(png|jpeg|gif|webp|svg\+xml|bmp)$/.test(type || '');

/** Width and height in pixels of a PNG, JPEG, GIF, BMP or WebP, or of an SVG that says its size; null when unknown. */
export function imageSize(b) {
  const kind = sniff(b);
  if (!kind) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    if (kind.ext === 'png') return { w: dv.getUint32(16), h: dv.getUint32(20) };
    if (kind.ext === 'gif') return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
    if (kind.ext === 'bmp') return { w: dv.getInt32(18, true), h: Math.abs(dv.getInt32(22, true)) };
    if (kind.ext === 'jpeg') {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: dv.getUint16(i + 7), h: dv.getUint16(i + 5) };
        if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01 || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
        i += 2 + dv.getUint16(i + 2);
      }
      return null;
    }
    if (kind.ext === 'webp') {
      const fmt = ascii(b, 12, 4);
      if (fmt === 'VP8X') return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
      if (fmt === 'VP8 ') return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
      if (fmt === 'VP8L') { const v = dv.getUint32(21, true); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
      return null;
    }
    if (kind.ext === 'svg') {
      const text = new TextDecoder().decode(b.subarray(0, Math.min(b.length, 65536)));
      const tag = /<svg\b[^>]*>/i.exec(text);
      if (!tag) return null;
      const num = (name) => { const m = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9.]+)(px|pt|mm|cm|in)?\\s*["']`, 'i').exec(tag[0]); if (!m) return null; const f = { pt: 96 / 72, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 }[m[2]] || 1; return parseFloat(m[1]) * f; };
      const w = num('width'), h = num('height');
      if (w && h) return { w, h };
      const vb = /\sviewBox\s*=\s*["']\s*([-0-9.eE]+)[\s,]+([-0-9.eE]+)[\s,]+([0-9.eE]+)[\s,]+([0-9.eE]+)/i.exec(tag[0]);
      return vb ? { w: parseFloat(vb[3]), h: parseFloat(vb[4]) } : null;
    }
  } catch { return null; }
  return null;
}
/** Put some bytes in a deck's store of pictures and give their id. `path` is the part of the file they came from. */
export function addMedia(deck, bytes, { name = '', type = null, path = null } = {}) {
  const id = mediaId(bytes);
  const had = deck.media.get(id);
  if (had) { if (path && !had.path) had.path = path; return id; }
  const kind = sniff(bytes);
  const ext = kind ? kind.ext : (/\.([A-Za-z0-9]+)$/.exec(path || name) || [])[1] || 'bin';
  deck.media.set(id, { bytes, type: kind ? kind.type : type || typeOfExt(ext), ext: ext.toLowerCase(), name, ...(path ? { path } : {}) });
  return id;
}
