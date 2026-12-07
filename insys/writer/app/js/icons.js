// Small line icons, drawn on a 24x24 grid. Letters (B, I, U ...) are drawn as text so they
// look like what they do.
const T = (ch, { x = 12, y = 19, size = 20, family = "Georgia, 'Times New Roman', serif", extra = '' } = {}) => `<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}" font-family="${family}" fill="currentColor" stroke="none" ${extra}>${ch}</text>`;
const SANS = 'Arial, Helvetica, sans-serif';
const P = {
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  new: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M12 11v6M9 14h6"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-2 9H5z"/>',
  save: '<path d="M5 3h11l4 4v14H5z"/><path d="M8 3v6h7V3M8 21v-7h8v7"/>',
  print: '<path d="M7 8V3h10v5M7 17H4v-7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7h-3"/><rect x="7" y="14" width="10" height="7"/>',
  pdf: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 17v-4h1.500a1.200 1.200 0 0 1 0 2.400H9M13.500 13v4"/>',
  undo: '<path d="M8 5 3 10l5 5"/><path d="M3 10h11.5a5 5 0 0 1 0 10H11"/>',
  redo: '<path d="m16 5 5 5-5 5"/><path d="M21 10H9.5a5 5 0 0 0 0 10H13"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  caret: '<path d="m8 10 4 4 4-4"/>',
  minus: '<path d="M5 12h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12.500 4.500 4.500L19 7"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.500-4.500"/>',
  replace: '<path d="M4 8h12l-3-3M20 16H8l3 3"/>',
  more: '<circle cx="5" cy="12" r="1.300"/><circle cx="12" cy="12" r="1.300"/><circle cx="19" cy="12" r="1.300"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  bold: T('B', { extra: 'font-weight="700"' }),
  italic: T('I', { extra: 'font-style="italic"' }),
  underline: `${T('U', { y: 16.5, size: 17 })}<path d="M6 21h12"/>`,
  strike: `${T('S')}<path d="M4 12.500h16"/>`,
  sup: `${T('x', { x: 9, y: 19, size: 18 })}${T('2', { x: 18.5, y: 10.5, size: 11, family: SANS })}`,
  sub: `${T('x', { x: 9, y: 16, size: 18 })}${T('2', { x: 18.5, y: 21.5, size: 11, family: SANS })}`,
  color: T('A', { y: 16, size: 17, family: SANS, extra: 'font-weight="600"' }),
  highlight: '<path d="m9 13 7-9 4 3-7 9z"/><path d="m9 13-2 4 6-1"/>',
  clear: `${T('A', { x: 9, y: 18, size: 17, family: SANS })}<path d="m16 14 5 5M21 14l-5 5"/>`,
  case: T('Aa', { y: 18, size: 16, family: SANS }),
  grow: `${T('A', { x: 9, y: 19, size: 19, family: SANS })}<path d="m16 8 3-3 3 3"/>`,
  shrink: `${T('A', { x: 9, y: 19, size: 14, family: SANS })}<path d="m16 5 3 3 3-3"/>`,
  painter: '<rect x="4" y="3" width="13" height="6" rx="1.500"/><path d="M17 6h3v6h-8v3M12 15v6"/>',
  bullets: '<circle cx="5" cy="7" r="1.200" fill="currentColor"/><circle cx="5" cy="12" r="1.200" fill="currentColor"/><circle cx="5" cy="17" r="1.200" fill="currentColor"/><path d="M10 7h10M10 12h10M10 17h10"/>',
  numbers: '<path d="M10 7h10M10 12h10M10 17h10M4 5.500 5.500 5v4M4 13.500c0-1 2.500-1 2.500.200S4 15.500 4 16.500h2.500"/>',
  checklist: '<rect x="3.500" y="4.500" width="5" height="5" rx="1"/><path d="m4.500 16 1.500 1.500 3-3.500M12 7h8M12 16h8"/>',
  outline: '<path d="M4 6h3M10 6h10M7 12h3M13 12h7M10 18h3M16 18h4"/>',
  outdent: '<path d="M4 5h16M11 10h9M11 14h9M4 19h16M8 9.500 4.500 12 8 14.500"/>',
  indent: '<path d="M4 5h16M11 10h9M11 14h9M4 19h16M4.500 9.500 8 12l-3.500 2.500"/>',
  left: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  center: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  right: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  justify: '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
  spacing: '<path d="M11 6h9M11 12h9M11 18h9M6 5v14M3.500 7.500 6 5l2.500 2.500M3.500 16.500 6 19l2.500-2.500"/>',
  shading: '<path d="m5 13 7-8 6 6-7 8a2 2 0 0 1-3 0l-3-3a2 2 0 0 1 0-3z"/><path d="M5.500 13h11M20 16.500c0 1-.700 1.500-1.500 1.500s-1.500-.500-1.500-1.500 1.500-3 1.500-3 1.500 2 1.500 3z"/>',
  borders: '<rect x="4" y="4" width="16" height="16"/><path d="M12 4v16M4 12h16" stroke-dasharray="1.500 2.500"/>',
  marks: '<path d="M14 4v16M18 4v16M20 4h-9a4 4 0 0 0 0 8h3"/>',
  styles: `${T('A', { x: 8, y: 16, size: 15 })}<path d="m13 16 6-9 2 1.500-6 9-2.500 1z"/>`,
  table: '<rect x="3" y="5" width="18" height="14" rx="1.500"/><path d="M3 10h18M3 14.500h18M9 5v14M15 5v14"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.500" cy="9.500" r="1.500"/><path d="m4 18 5-5 4 4 3-3 4 4"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1"/>',
  bookmark: '<path d="M7 3h10v18l-5-4-5 4z"/>',
  comment: '<path d="M4 4h16v12H9l-5 4z"/><path d="M8 8h8M8 12h5"/>',
  footnote: '<path d="M4 7h10M4 12h14M4 20h7"/><text x="19" y="9" text-anchor="middle" font-size="9" font-family="Arial, sans-serif" fill="currentColor" stroke="none">1</text><path d="M4 16.500h5" stroke-width="1"/>',
  pagebreak: '<path d="M6 3v6h12V3M6 21v-6h12v6M3 12h2M8 12h2M14 12h2M19 12h2"/>',
  header: '<rect x="5" y="3" width="14" height="18" rx="1.500"/><path d="M8 7h8" stroke-width="2.200"/><path d="M8 12h8M8 15.500h8" stroke-width="1" opacity=".5"/>',
  footer: '<rect x="5" y="3" width="14" height="18" rx="1.500"/><path d="M8 17h8" stroke-width="2.200"/><path d="M8 8.500h8M8 12h8" stroke-width="1" opacity=".5"/>',
  pagenum: '<rect x="5" y="3" width="14" height="18" rx="1.500"/><text x="12" y="18.500" text-anchor="middle" font-size="8" font-family="Arial, sans-serif" fill="currentColor" stroke="none">#</text>',
  date: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
  symbol: T('Ω', { y: 19, size: 19 }),
  rule: '<path d="M3 12h18M7 7h10M7 17h10" /><path d="M3 12h18" stroke-width="2.200"/>',
  toc: '<path d="M4 6h9M4 12h9M4 18h9M17 6h3M17 12h3M17 18h3" /><path d="M14 6h2M14 12h2M14 18h2" stroke-dasharray="1 1.500" stroke-width="1"/>',
  caption: '<rect x="4" y="4" width="16" height="10" rx="1.500"/><path d="M6 18h12"/>',
  margins: '<rect x="4" y="3" width="16" height="18" rx="1.500"/><path d="M8 3v18M16 3v18M4 7h16M4 17h16" stroke-width="1" stroke-dasharray="2 2"/>',
  orientation: '<rect x="4" y="3" width="10" height="14" rx="1.500"/><path d="M8 21h12V11h-3"/>',
  size: '<rect x="5" y="3" width="14" height="18" rx="1.500"/><path d="M9 8h6M9 12h6"/>',
  columns: '<path d="M4 5h7M4 9h7M4 13h7M4 17h7M13 5h7M13 9h7M13 13h7M13 17h7"/>',
  watermark: '<rect x="5" y="3" width="14" height="18" rx="1.500"/><path d="m8 16 8-8" stroke-width="2.500" opacity=".45"/>',
  pagecolor: '<rect x="5" y="3" width="14" height="18" rx="1.500" fill="currentColor" fill-opacity=".18"/>',
  track: '<path d="M4 6h10M4 11h7"/><path d="m13 18 6.500-8 2 1.500-6.500 8-2.500 1z"/><path d="M4 16h5" stroke="currentColor"/>',
  accept: '<path d="M6 3h8l4 4v14H6z"/><path d="m9 13.500 2.500 2.500 4-5"/>',
  reject: '<path d="M6 3h8l4 4v14H6z"/><path d="m9.500 11 5 5M14.500 11l-5 5"/>',
  prev: '<path d="M14 6 8 12l6 6"/>',
  next: '<path d="m10 6 6 6-6 6"/>',
  spell: '<text x="11" y="12" text-anchor="middle" font-size="10" font-family="Arial, sans-serif" fill="currentColor" stroke="none">abc</text><path d="m6 17 3 3 7-6"/>',
  count: '<path d="M4 6h16M4 11h16M4 16h8"/><text x="18" y="20" text-anchor="middle" font-size="8" font-family="Arial, sans-serif" fill="currentColor" stroke="none">123</text>',
  language: '<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c3 3 3 14 0 17M12 3.500c-3 3-3 14 0 17"/>',
  pagesview: '<rect x="5" y="3" width="14" height="18" rx="1.500"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  webview: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M7 13h10M7 16h6"/>',
  focus: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  zoom: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.500-4.500M8.500 11h5M11 8.500v5"/>',
  theme: '<path d="M20 14.500A8 8 0 0 1 9.500 4 8 8 0 1 0 20 14.500z"/>',
  ruler: '<rect x="3" y="8" width="18" height="8" rx="1"/><path d="M7 8v3M11 8v4M15 8v3M19 8v3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M5.600 18.400l2.100-2.100M16.300 7.700l2.100-2.100"/>',
  info: '<circle cx="12" cy="12" r="8.500"/><path d="M12 11v6M12 7.500v.500"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  speak: '<path d="M4 10v4h3l4 4V6l-4 4zM15 9a4 4 0 0 1 0 6M17.500 6.500a8 8 0 0 1 0 11"/>',
  rowabove: '<rect x="4" y="11" width="16" height="9" rx="1"/><path d="M12 3v6M9 6h6"/>',
  rowbelow: '<rect x="4" y="4" width="16" height="9" rx="1"/><path d="M12 15v6M9 18h6"/>',
  colleft: '<rect x="11" y="4" width="9" height="16" rx="1"/><path d="M3 12h6M6 9v6"/>',
  colright: '<rect x="4" y="4" width="9" height="16" rx="1"/><path d="M15 12h6M18 9v6"/>',
  merge: '<rect x="3" y="6" width="18" height="12" rx="1"/><path d="m8 12 3-2.500v5zM16 12l-3-2.500v5z" fill="currentColor"/>',
  split: '<rect x="3" y="6" width="18" height="12" rx="1"/><path d="M12 6v12"/>',
  theme2: '<circle cx="12" cy="12" r="8.500"/><path d="M12 3.500v17" /><path d="M12 3.500a8.500 8.500 0 0 1 0 17z" fill="currentColor"/>',
  gallery: '<rect x="3" y="4" width="8" height="7" rx="1"/><rect x="13" y="4" width="8" height="7" rx="1"/><rect x="3" y="13" width="8" height="7" rx="1"/><rect x="13" y="13" width="8" height="7" rx="1"/>',
};
export function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}
export function iconEl(name) {
  const span = document.createElement('span');
  span.className = 'ico';
  span.innerHTML = icon(name);
  return span.firstChild;
}
export function applyIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    if (el.dataset.iconDone) continue;
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
    el.dataset.iconDone = '1';
    if (!el.getAttribute('aria-label') && el.title) el.setAttribute('aria-label', el.title);
  }
}
