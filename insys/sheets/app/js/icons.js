// Small line icons, drawn on a 24x24 grid.
const P = {
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  new: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M12 11v6M9 14h6"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-2 9H5z"/>',
  save: '<path d="M5 3h11l4 4v14H5z"/><path d="M8 3v6h7V3M8 21v-7h8v7"/>',
  print: '<path d="M7 8V3h10v5M7 17H4v-7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7h-3"/><rect x="7" y="14" width="10" height="7"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12h-2" transform="translate(0 -4)"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a6 6 0 0 0 0 12h2" transform="translate(0 -4)"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  textcolor: '<path d="m7 16 5-12 5 12M9 12h6"/><path d="M4 21h16" stroke="var(--swatch, currentColor)" stroke-width="3"/>',
  fill: '<path d="m6 13 7-8 6 6-7 7a2 2 0 0 1-3 0l-3-3a1.500 1.500 0 0 1 0-2z"/><path d="M4 21h16" stroke="var(--swatch, currentColor)" stroke-width="3"/>',
  borders: '<rect x="4" y="4" width="16" height="16"/><path d="M12 4v16M4 12h16"/>',
  alignleft: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  aligncenter: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  alignright: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  wrap: '<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M4 18h5"/><path d="m15 16-2 2 2 2"/>',
  merge: '<rect x="3" y="6" width="18" height="12" rx="1"/><path d="m7 12 3-2.500v5zM17 12l-3-2.500v5z" fill="currentColor"/>',
  decinc: '<path d="M4 17h.01M8 9v8M12 9a2 2 0 0 1 4 0v6a2 2 0 0 1-4 0zM18 6h3M19.500 4.500v3"/>',
  decdec: '<path d="M4 17h.01M8 9a2 2 0 0 1 4 0v6a2 2 0 0 1-4 0zM17 6h4"/>',
  sum: '<path d="M17 5H7l6 7-6 7h10"/>',
  sortaz: '<path d="M4 10 6.500 4 9 10M5 8h3M4 14h5l-5 6h5M16 4v16M13 17l3 3 3-3"/>',
  sortza: '<path d="M4 20l2.500-6L9 20M5 18h3M4 4h5l-5 6h5M16 4v16M13 17l3 3 3-3"/>',
  filter: '<path d="M4 5h16l-6 8v6l-4-2v-4z"/>',
  chart: '<path d="M4 4v16h16"/><rect x="7" y="11" width="3" height="6"/><rect x="12" y="7" width="3" height="10"/><rect x="17" y="13" width="3" height="4"/>',
  pivot: '<rect x="3" y="4" width="18" height="16" rx="1.500"/><path d="M3 9h18M9 9v11"/><path d="m14 14 2 2 2-2M16 16v-4" stroke-width="1.400"/>',
  condfmt: '<rect x="3" y="4" width="18" height="16" rx="1.500"/><path d="M3 10h18M3 15h18M10 4v16"/><rect x="10" y="10" width="11" height="5" fill="currentColor" fill-opacity=".35" stroke="none"/>',
  validate: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="m14 11 2 2 2-2"/><path d="M6 12h5"/>',
  fx: '<path d="M10 5c-2 0-3 1-3 3v8c0 2-1 3-3 3M4 11h7M13 11l6 8M19 11l-6 8"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
  freeze: '<rect x="3" y="4" width="18" height="16" rx="1.500"/><path d="M9 4v16M3 10h18" stroke-width="2.200"/>',
  names: '<path d="M4 6h10l6 6-6 6H4z"/><circle cx="8.500" cy="12" r="1.300"/>',
  theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/>',
  valigntop: '<path d="M4 5h16M12 9v10M8 13l4-4 4 4"/>',
  valignmid: '<path d="M4 12h16M12 4v5M12 20v-5M9 6l3 3 3-3M9 18l3-3 3 3"/>',
  valignbot: '<path d="M4 19h16M12 5v10M8 11l4 4 4-4"/>',
  paint: '<path d="M5 4h12v5H5zM17 6h3v5h-8v3"/><rect x="10" y="14" width="4" height="7" rx="1"/>',
  comma: '<path d="M6 8v8M10 16c1 0 1 2-1 3M14 8h4v8h-4z"/>',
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
