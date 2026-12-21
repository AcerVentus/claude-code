// Small line icons, drawn on a 24x24 grid.
const P = {
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-2 9H5z"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12h-2" transform="translate(0 -4)"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a6 6 0 0 0 0 12h2" transform="translate(0 -4)"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', left: '<path d="m15 6-6 6 6 6"/>', right: '<path d="m9 6 6 6-6 6"/>',
  minus: '<path d="M5 12h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.500-4.500"/>',
  more: '<circle cx="5" cy="12" r="1.300"/><circle cx="12" cy="12" r="1.300"/><circle cx="19" cy="12" r="1.300"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  caret: '<path d="m9 6 6 6-6 6" stroke-width="2.200"/>',
  // the views
  gantt: '<path d="M4 6h8M9 12h9M13 18h7" stroke-width="3.400"/>',
  tracking: '<path d="M4 5h9M8 12h10" stroke-width="3.200"/><path d="M4 8.500h7M8 15.500h8" stroke-width="1.400" opacity=".7"/><path d="m13 20 2 2 5-5"/>',
  network: '<rect x="2.500" y="9" width="6" height="6" rx="1.200"/><rect x="15.500" y="3.500" width="6" height="6" rx="1.200"/><rect x="15.500" y="14.500" width="6" height="6" rx="1.200"/><path d="M8.500 12h3.500M12 6.500v11M12 6.500h3.500M12 17.500h3.500"/>',
  taskusage: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.500h18M3 15h18M10 4v16"/>',
  people: '<circle cx="9" cy="8" r="3.200"/><path d="M3 20c0-3.300 2.700-6 6-6s6 2.700 6 6"/><path d="M16 5.200a3.200 3.200 0 0 1 0 5.600M17 14.300c2.300.700 4 2.900 4 5.700"/>',
  resusage: '<circle cx="7" cy="7" r="2.600"/><path d="M2.500 16c0-2.500 2-4.500 4.500-4.500s4.500 2 4.500 4.500"/><path d="M14 6h7M14 11h7M3 20h18"/>',
  graph: '<path d="M4 4v16h16"/><rect x="7" y="11" width="3" height="6"/><rect x="12" y="7" width="3" height="10"/><rect x="17" y="13" width="3" height="4"/>',
  report: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 17v-3M12 17v-6M15 17v-4"/>',
  // what is done to tasks
  indent: '<path d="M4 6h16M11 12h9M11 18h9"/><path d="m4 11 4 3.500-4 3.500"/>',
  outdent: '<path d="M4 6h16M11 12h9M11 18h9"/><path d="m8 11-4 3.500 4 3.500"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
  unlink: '<path d="M13 6l1-1a4 4 0 0 1 6 6l-1 1M11 18l-1 1a4 4 0 0 1-6-6l1-1M4 4l16 16"/>',
  diamond: '<path d="M12 3 21 12l-9 9-9-9z"/>',
  info: '<circle cx="12" cy="12" r="8.500"/><path d="M12 11v6"/><circle cx="12" cy="7.700" r=".700" fill="currentColor"/>',
  assign: '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20c0-3.600 2.900-6.500 6.500-6.500 1.300 0 2.500.400 3.500 1M18 13v7M14.500 16.500h7"/>',
  // the project
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  baseline: '<path d="M4 8h10" stroke-width="3.200"/><path d="M4 15h14" stroke-width="3.200" opacity=".45"/><path d="M4 20h16" stroke-width="1.400"/>',
  level: '<path d="M4 20h16"/><rect x="5" y="12" width="3.500" height="8"/><rect x="10.200" y="12" width="3.500" height="8"/><rect x="15.500" y="12" width="3.500" height="8"/><path d="M4 8h16" stroke-dasharray="2 2.500"/>',
  update: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3 2"/>',
  project: '<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M9 6V4h6v2M3 12h18"/>',
  bolt: '<path d="M13 3 5 14h6l-1 7 8-11h-6z"/>',
  filter: '<path d="M4 5h16l-6 8v6l-4-2v-4z"/>',
  columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
  zoomin: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.500-4.500M8.500 11h5M11 8.500v5"/>',
  zoomout: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.500-4.500M8.500 11h5"/>',
  fit: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/><path d="M8 12h8" stroke-width="3"/>',
  today: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><circle cx="12" cy="15.500" r="1.600" fill="currentColor"/>',
  print: '<path d="M7 8V3h10v5M7 17H4v-7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7h-3"/><rect x="7" y="14" width="10" height="7"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/>',
  note: '<path d="M5 4h14v11l-5 5H5z"/><path d="M14 20v-5h5"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  warn: '<path d="M12 4 21 20H3z"/><path d="M12 10v5"/><circle cx="12" cy="17.500" r=".600" fill="currentColor"/>',
  user: '<circle cx="12" cy="8" r="3.500"/><path d="M5 20c0-3.900 3.100-7 7-7s7 3.100 7 7"/>',
};
export function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}
/** An icon as an element, for building views. */
export function iconEl(name, cls = '') {
  const span = document.createElement('span');
  span.className = `ico ${cls}`.trim();
  span.innerHTML = icon(name);
  return span;
}
export function applyIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    if (el.dataset.iconDone) continue;
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
    el.dataset.iconDone = '1';
    if (!el.getAttribute('aria-label') && el.title) el.setAttribute('aria-label', el.title);
  }
}
