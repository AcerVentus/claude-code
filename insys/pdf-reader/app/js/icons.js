// Small line icons, drawn on a 24x24 grid.
const P = {
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-2 9H5z"/>',
  save: '<path d="M5 3h11l4 4v14H5z"/><path d="M8 3v6h7V3M8 21v-7h8v7"/>',
  print: '<path d="M7 8V3h10v5M7 17H4v-7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7h-3"/><rect x="7" y="14" width="10" height="7"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12h-2" transform="translate(0 -4)"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a6 6 0 0 0 0 12h2" transform="translate(0 -4)"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  pages: '<rect x="4" y="3" width="12" height="15" rx="1.5"/><path d="M8 21h10a2 2 0 0 0 2-2V8"/>',
  tools: '<path d="M14.5 6.5a4 4 0 0 0-5.4 4.9L3 17.5 6.5 21l6.1-6.1a4 4 0 0 0 4.9-5.4L15 12l-3-3z"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  cursor: '<path d="m5 3 14 8-6 2-2 6z"/>',
  hand: '<path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11m0-6.5a1.5 1.5 0 0 1 3 0V11m0-5a1.5 1.5 0 0 1 3 0v8c0 4-2.5 7-6.5 7-3 0-4.500-1.500-6-4l-2-3.500a1.500 1.500 0 0 1 2.500-1.500L8 14"/>',
  highlight: '<path d="m9 14 7-9 4 3-7 9z"/><path d="m9 14-2 4 6-1"/><path d="M4 21h16"/>',
  underline: '<path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14"/>',
  strike: '<path d="M4 12h16M8 7a4 3 0 0 1 8 0M16 17a4 3 0 0 1-8 0"/>',
  note: '<path d="M4 4h16v12H9l-5 4z"/><path d="M8 8h8M8 12h5"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  edittext: '<path d="M4 6V4h10v2M9 4v12M7 16h4"/><path d="m14 19 6-6 2 2-6 6h-2z"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.500" r="1.500"/><path d="m4 18 5-5 4 4 3-3 4 4"/>',
  pen: '<path d="m4 20 1-4L16 5l3 3L8 19z"/><path d="m14 7 3 3"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8" ry="6"/>',
  line: '<path d="M5 19 19 5"/>',
  arrow: '<path d="M5 19 19 5M10 5h9v9"/>',
  whiteout: '<rect x="3" y="7" width="18" height="10" rx="1" fill="currentColor" fill-opacity=".12"/><path d="M6 12h3M11 12h2"/>',
  redact: '<rect x="3" y="7" width="18" height="10" rx="1" fill="currentColor"/>',
  sign: '<path d="M3 17c3-6 5-9 6-8s-2 7 0 7 3-5 5-5 0 4 2 4 2-1 5-2"/><path d="M3 21h18"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  rotl: '<path d="M4 5v5h5"/><path d="M4.500 10A8 8 0 1 1 6 17"/>',
  rotr: '<path d="M20 5v5h-5"/><path d="M19.500 10A8 8 0 1 0 18 17"/>',
  extract: '<rect x="4" y="3" width="11" height="14" rx="1.500"/><path d="M12 21h8v-8M20 21l-7-7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  logo: '<rect x="4" y="2" width="16" height="20" rx="2.500" fill="#1f6feb" stroke="none"/><path d="M8 8h8M8 12h8M8 16h5" stroke="#fff"/>',
};
export function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}
export function applyIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    if (el.dataset.iconDone) continue;
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
    el.dataset.iconDone = '1';
    if (!el.getAttribute('aria-label') && el.title) el.setAttribute('aria-label', el.title);
  }
}
