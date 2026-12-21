// Small line icons, drawn on a 24x24 grid.
const P = {
  new: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M12 11v6M9 14h6"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-2 9H5z"/>',
  save: '<path d="M5 3h11l4 4v14H5z"/><path d="M8 3v6h7V3M8 21v-7h8v7"/>',
  export: '<path d="M12 15V4M8 8l4-4 4 4"/><path d="M5 13v6h14v-6"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12h-2" transform="translate(0 -4)"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a6 6 0 0 0 0 12h2" transform="translate(0 -4)"/>',
  minus: '<path d="M5 12h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  eye: '<path d="M2 12s3.600-6.500 10-6.500S22 12 22 12s-3.600 6.500-10 6.500S2 12 2 12z"/><circle cx="12" cy="12" r="2.800"/>',
  eyeoff: '<path d="M4 4l16 16M9.500 6A10 10 0 0 1 12 5.500c6.400 0 10 6.500 10 6.500a17 17 0 0 1-3 3.700M6.200 7.700A17 17 0 0 0 2 12s3.600 6.500 10 6.500c1.400 0 2.700-.300 3.800-.800"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.500-2"/>',
  speaker: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.500 8.500a5 5 0 0 1 0 7M19 6a8.500 8.500 0 0 1 0 12"/>',
  mute: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 6M22 9l-5 6"/>',
  solo: '<path d="M4 15v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.500"/><rect x="17" y="14" width="4" height="6" rx="1.500"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  play: '<path d="M7 4.500v15l12-7.500z" fill="currentColor"/>',
  pause: '<path d="M7 5h3.500v14H7zM13.500 5H17v14h-3.500z" fill="currentColor"/>',
  stepback: '<path d="M17 5v14l-9-7z" fill="currentColor"/><path d="M6 5v14"/>',
  stepfwd: '<path d="M7 5v14l9-7z" fill="currentColor"/><path d="M18 5v14"/>',
  tostart: '<path d="M19 5v14l-8-7z" fill="currentColor"/><path d="M5 5v14"/>',
  toend: '<path d="M5 5v14l8-7z" fill="currentColor"/><path d="M19 5v14"/>',
  loop: '<path d="M17 3l3 3-3 3"/><path d="M20 6H8a4 4 0 0 0-4 4v1M7 21l-3-3 3-3"/><path d="M4 18h12a4 4 0 0 0 4-4v-1"/>',
  markin: '<path d="M9 4H6v16h3"/><path d="M20 12h-8M16 8l-4 4 4 4"/>',
  markout: '<path d="M15 4h3v16h-3"/><path d="M4 12h8M8 8l4 4-4 4"/>',
  insert: '<path d="M4 6h6v12H4zM14 6h6v12h-6z"/><path d="M12 3v7M9.500 7.500 12 10l2.500-2.500"/>',
  overwrite: '<rect x="4" y="12" width="16" height="7" rx="1"/><path d="M12 3v7M9 7l3 3 3-3"/>',
  magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/><path d="M6 8h4M14 8h4"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1"/><path d="M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1"/>',
  blade: '<path d="M4 20 15 9l3 3L7 20z"/><path d="m15 9 3-5 3 3-3 5"/>',
  ripple: '<path d="M4 6h5v12H4zM15 6h5v12h-5z"/><path d="M11 12h3M12.500 10.500 14 12l-1.500 1.500"/>',
  marker: '<path d="M7 4h10v9l-5 5-5-5z"/>',
  fit: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/><rect x="8" y="9" width="8" height="6" rx="1"/>',
  select: '<path d="M6 3l12 9-5.500 1L15 19l-2.500 1.200L10 14.500 6 18z"/>',
  rolltool: '<path d="M12 4v16"/><path d="M9 8 5 12l4 4M15 8l4 4-4 4"/>',
  rippletool: '<path d="M8 4v16"/><path d="M12 12h8M16 8l4 4-4 4"/>',
  slip: '<rect x="6" y="7" width="12" height="10" rx="1.500"/><path d="M3 12h3M18 12h3M9.500 10 8 12l1.500 2M14.500 10l1.500 2-1.500 2"/>',
  slide: '<rect x="8" y="7" width="8" height="10" rx="1.500"/><path d="M2 9v6M22 9v6M5.500 10 4 12l1.500 2M18.500 10l1.500 2-1.500 2"/>',
  hand: '<path d="M8 12V6a1.500 1.500 0 0 1 3 0v5M11 11V4.500a1.500 1.500 0 0 1 3 0V11M14 11V6a1.500 1.500 0 0 1 3 0v8a6 6 0 0 1-6 6h-.500a6 6 0 0 1-4.800-2.400L3 13.500a1.500 1.500 0 0 1 2.500-1.700L8 14.500"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  wave: '<path d="M4 12h1.500M8 8v8M11.500 5v14M15 9v6M18.500 11v2"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.500" cy="10" r="1.500"/><path d="m4 17 5-4 4 3 3-2 4 3"/>',
  dissolve: '<rect x="3" y="6" width="11" height="12" rx="1.500"/><rect x="10" y="6" width="11" height="12" rx="1.500" stroke-dasharray="2 2"/>',
  wipe: '<rect x="3" y="6" width="18" height="12" rx="1.500"/><path d="M12 6v12M15 10l2 2-2 2"/>',
  push: '<rect x="3" y="6" width="8" height="12" rx="1.500"/><rect x="13" y="6" width="8" height="12" rx="1.500"/><path d="M8 12h8M14 10l2 2-2 2"/>',
  dip: '<rect x="3" y="6" width="18" height="12" rx="1.500"/><rect x="9" y="6" width="6" height="12" fill="currentColor" stroke="none"/>',
  more: '<circle cx="5" cy="12" r="1.300"/><circle cx="12" cy="12" r="1.300"/><circle cx="19" cy="12" r="1.300"/>',
  gauge: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="m12 16 4-6"/>',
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
/** Swap the picture on a button (play to pause, eye to closed eye). */
export function setIcon(el, name) {
  if (el.dataset.icon === name && el.dataset.iconDone) return;
  const old = el.querySelector(':scope > svg');
  if (old) old.remove();
  el.dataset.icon = name;
  el.insertAdjacentHTML('afterbegin', icon(name));
  el.dataset.iconDone = '1';
}
