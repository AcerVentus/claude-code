// Tiny DOM helpers and the icon set.

/** h('div.cls#id', { onclick, title, ... }, ...children) */
export function h(spec, attrs, ...children) {
  const [, tag = 'div', id, cls] = /^([a-z0-9]+)?(?:#([\w-]+))?((?:\.[\w-]+)*)$/i.exec(spec) || [];
  const el = document.createElement(tag || 'div');
  if (id) el.id = id;
  if (cls) el.className = cls.split('.').filter(Boolean).join(' ');
  if (attrs && (attrs instanceof Node || typeof attrs !== 'object' || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'class') el.className = `${el.className} ${v}`.trim();
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k in el && k !== 'list' && k !== 'type' && k !== 'form') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

const SVG = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v);
  for (const c of children.flat()) if (c) el.append(c);
  return el;
}

// 24x24 stroke icons (path data).
const ICONS = {
  open: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3zM3 10h18l-2 9H5z',
  save: 'M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7 3v6h8V3M7 21v-7h10v7',
  print: 'M7 8V3h10v5M6 17H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2M7 14h10v7H7z',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'm15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M8 11h6M11 8v6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5M8 11h6',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5',
  select: 'M5 3l14 8-6 2-2 6z',
  hand: 'M8 13V5a1.5 1.5 0 0 1 3 0v6V4a1.5 1.5 0 0 1 3 0v7V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-3l-2-4a1.5 1.5 0 0 1 2.5-1.5z',
  highlight: 'M4 20h16M7 16l-2-2 9-9 4 4-9 9H7zM13 6l4 4',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4M5 20h14',
  strikeout: 'M4 12h16M8 7a4 3 0 0 1 8 0M16 17a4 3 0 0 1-8 0',
  note: 'M4 4h16v12H10l-4 4v-4H4zM8 8h8M8 12h6',
  draw: 'M3 21l3-1L19 7l-2-2L4 18zM14 6l3 3',
  rect: 'M4 6h16v12H4z',
  ellipse: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7z',
  line: 'M5 19 19 5',
  arrow: 'M5 19 19 5M10 5h9v9',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9a1 1 0 1 0 0 .01',
  sign: 'M3 17c3-6 5-9 6-8s-2 8 0 8 3-5 5-5 1 4 3 4 2-2 4-2M3 21h18',
  whiteout: 'M4 15l8-8 6 6-5 5H8zM10 9l6 6M4 21h16',
  redact: 'M3 6h18v12H3zM7 10h10v4H7z',
  stamp: 'M9 3h6v5l2 4H7l2-4zM5 12h14v5H5zM4 21h16',
  pages: 'M6 3h9l4 4v14H6zM15 3v4h4',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  comment: 'M4 5h16v11H9l-5 4z',
  rotateRight: 'M20 5v5h-5M20 10a8 8 0 1 0 1 6',
  rotateLeft: 'M4 5v5h5M4 10a8 8 0 1 1-1 6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  chevronDown: 'm6 9 6 6 6-6',
  chevronUp: 'm6 15 6-6 6 6',
  chevronRight: 'm9 6 6 6-6 6',
  sidebar: 'M4 4h16v16H4zM9 4v16',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  compress: 'M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5',
  merge: 'M6 3v6a6 6 0 0 0 6 6v6M18 3v6a6 6 0 0 1-6 6',
  split: 'M12 3v6a6 6 0 0 1-6 6v6M12 9a6 6 0 0 0 6 6v6',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.5',
  check: 'm5 12 5 5 9-10',
  certificate: 'M5 4h14v10H5zM9 14v6l3-2 3 2v-6M8 8h8M8 11h5',
  crop: 'M7 3v14h14M3 7h14v14',
  extract: 'M6 3h9l4 4v6M15 3v4h4M6 3v18h6M15 17h6M18 14l3 3-3 3',
  theme: 'M12 3a9 9 0 1 0 9 9c-5 1-10-4-9-9z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  warning: 'M12 4 2 20h20zM12 10v5M12 17.5v.5',
  duplicate: 'M8 8h12v12H8zM4 16V4h12',
};

export function icon(name, size = 18) {
  const svg = s('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'icon' });
  svg.append(s('path', { d: ICONS[name] || ICONS.info }));
  return svg;
}

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function formatBytes(n) {
  if (!(n >= 0)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 2 : 1)} MB`;
}

export function bytesToDataUrl(bytes, mime) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

export function dataUrlToBytes(url) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
  if (!m) throw new Error('Not a data URL');
  const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return { bytes: out, mime: m[1] || 'application/octet-stream' };
}
