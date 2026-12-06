// Small line icons, drawn on a 24x24 grid.
const P = {
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  new: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M12 11v6M9 14h6"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-2 9H5z"/>',
  save: '<path d="M5 3h11l4 4v14H5z"/><path d="M8 3v6h7V3M8 21v-7h8v7"/>',
  export: '<path d="M12 15V4M8 8l4-4 4 4"/><path d="M5 13v6h14v-6"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12h-2" transform="translate(0 -4)"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a6 6 0 0 0 0 12h2" transform="translate(0 -4)"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  swap: '<path d="M7 4 4 7l3 3M4 7h9a4 4 0 0 1 4 4M17 20l3-3-3-3M20 17h-9a4 4 0 0 1-4-4" stroke-width="1.5"/>',
  defaultcolors: '<rect x="9" y="9" width="11" height="11" fill="none"/><rect x="4" y="4" width="11" height="11" fill="currentColor"/>',
  adjust: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/>',
  mask: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="4"/>',
  fx: '<path d="M10 6c-2 0-3 1-3 3v9c0 1.500-.800 2-2 2M4.500 12H10M13 12l6 7M19 12l-6 7"/>',
  duplicate: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  eye: '<path d="M2 12s3.600-6.500 10-6.500S22 12 22 12s-3.600 6.500-10 6.500S2 12 2 12z"/><circle cx="12" cy="12" r="2.800"/>',
  eyeoff: '<path d="M4 4l16 16M9.500 6A10 10 0 0 1 12 5.500c6.400 0 10 6.500 10 6.500a17 17 0 0 1-3 3.700M6.200 7.700A17 17 0 0 0 2 12s3.600 6.500 10 6.500c1.400 0 2.700-.300 3.800-.800"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
  theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/>',
  // tools
  move: '<path d="M12 3v18M3 12h18M12 3 9 6M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>',
  'select-rect': '<rect x="4" y="5" width="16" height="14" stroke-dasharray="3 2.500"/>',
  'select-ellipse': '<ellipse cx="12" cy="12" rx="8.500" ry="7" stroke-dasharray="3 2.500"/>',
  lasso: '<path d="M12 4c5 0 9 2.500 9 6s-4 6-9 6c-1.500 0-3-.200-4.200-.700"/><path d="M7.800 15.300C5 14.300 3 12.300 3 10c0-3.500 4-6 9-6"/><circle cx="6.500" cy="16.500" r="2"/><path d="M6.500 18.500c0 1.500-1 2.500-2.500 2.500"/>',
  'lasso-poly': '<path d="M4 8 13 4l7 6-4 8-8-1z"/><circle cx="8" cy="17" r="1.700" fill="currentColor"/>',
  wand: '<path d="m4 20 10-10M13 7l4 4"/><path d="M17 3v3M17 9v0M14 6h0M20 6h1M19.500 3.500l-.500.500M14.500 3.500l.500.500M19.500 8.500l-.500-.500" stroke-width="1.900"/>',
  'quick-select': '<path d="M5 19c2 0 3-1 3-3l8-9a2.100 2.100 0 0 1 3 3l-9 8c-2 0-3 1-5 1z"/><ellipse cx="7" cy="7" rx="4" ry="3" stroke-dasharray="2 2"/>',
  crop: '<path d="M7 2v15h15M2 7h15v15"/>',
  eyedropper: '<path d="m14 6 4 4M16 4a2.100 2.100 0 0 1 3 3l-3 3-3-3z"/><path d="M14 9 5 18l-1 3 3-1 9-9"/>',
  brush: '<path d="M4 20c2.500 0 4-1.200 4-3.500L18 6a2.100 2.100 0 0 0-3-3L4.500 13.500"/><path d="M8 16.500c-1.500-1.500-3.500-.500-3.500 1 0 1.500-1 2.500-1.500 2.500"/>',
  pencil: '<path d="m4 20 1-4L16 5l3 3L8 19z"/><path d="m14 7 3 3"/>',
  eraser: '<path d="m8 20-4-4a1.500 1.500 0 0 1 0-2L14 4a1.500 1.500 0 0 1 2 0l4 4a1.500 1.500 0 0 1 0 2L10 20z"/><path d="m9 9 6 6M10 20h10"/>',
  bucket: '<path d="m5 12 7-7 7 7-6 6a2 2 0 0 1-3 0z"/><path d="M5 12h14M9 2l5 5"/><path d="M20 15s-1.500 2-1.500 3a1.500 1.500 0 0 0 3 0c0-1-1.500-3-1.500-3z" fill="currentColor"/>',
  gradient: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M10.500 5v14M14 5v14" stroke-width="2.600" opacity=".55"/><path d="M4.500 6v12" stroke-width="3"/>',
  clone: '<path d="M9 3h6v3l-1.500 4h-3L9 6z"/><path d="M5 14h14v3H5zM7 20h10M9 10h6l2 4H7z"/>',
  heal: '<rect x="3" y="9" width="18" height="6" rx="3" transform="rotate(-45 12 12)"/><path d="m9.500 9.500 5 5M12 11h0M11 12h0M13 12h0M12 13h0" stroke-width="1.900"/>',
  'spot-heal': '<rect x="3" y="9" width="18" height="6" rx="3" transform="rotate(-45 12 12)"/><circle cx="18" cy="6" r="2.500" fill="currentColor" stroke="none"/>',
  redeye: '<path d="M2 12s3.600-6.500 10-6.500S22 12 22 12s-3.600 6.500-10 6.500S2 12 2 12z"/><circle cx="12" cy="12" r="2.800" fill="currentColor"/><path d="M19 3v4M17 5h4"/>',
  dodge: '<circle cx="10" cy="9" r="5.500"/><path d="m14 13 6 7"/>',
  burn: '<path d="M6 21v-7c0-3 2-4 2-7 3 0 4 2 4 4 1-1 2-3 2-5 3 2 5 5 5 9 0 3-2 6-6 6z"/>',
  sponge: '<rect x="4" y="6" width="16" height="12" rx="3"/><circle cx="9" cy="10.500" r="1"/><circle cx="14" cy="9.500" r="1"/><circle cx="12" cy="14" r="1"/><circle cx="16.500" cy="13.500" r="1"/>',
  blur: '<path d="M12 3s6 6.500 6 11a6 6 0 0 1-12 0c0-4.500 6-11 6-11z"/>',
  sharpen: '<path d="M12 3 20 20H4z"/>',
  smudge: '<path d="M9 12V5.500a1.500 1.500 0 0 1 3 0V11M12 10.500a1.500 1.500 0 0 1 3 0V12M15 11.500a1.500 1.500 0 0 1 3 0V15c0 3.500-2 6-5.500 6-2.500 0-4-1-5.500-3.500L5 14c-.800-1.500 1-2.500 2-1.500l2 2"/>',
  'shape-rect': '<rect x="4" y="6" width="16" height="12" rx="1.500"/>',
  'shape-ellipse': '<ellipse cx="12" cy="12" rx="8.500" ry="6.500"/>',
  'shape-line': '<path d="M5 19 19 5"/><circle cx="5" cy="19" r="1.400" fill="currentColor"/><circle cx="19" cy="5" r="1.400" fill="currentColor"/>',
  hand: '<path d="M8 12V5.500a1.500 1.500 0 0 1 3 0V11M11 5a1.500 1.500 0 0 1 3 0v6M14 6.500a1.500 1.500 0 0 1 3 0V12M17 9a1.500 1.500 0 0 1 3 0v6c0 3.500-2.500 6-6 6h-1c-2.500 0-4-1-5.500-3.500L4.500 14c-.800-1.500 1-2.500 2-1.500L8 14"/>',
  zoom: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.500-4.500M11 8.500v5M8.500 11h5"/>',
  transform: '<rect x="5" y="5" width="14" height="14"/><rect x="3" y="3" width="4" height="4" fill="currentColor"/><rect x="17" y="3" width="4" height="4" fill="currentColor"/><rect x="3" y="17" width="4" height="4" fill="currentColor"/><rect x="17" y="17" width="4" height="4" fill="currentColor"/>',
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
