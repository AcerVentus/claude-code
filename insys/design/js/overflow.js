// A row of tools that always stays one row. Shared by the InSys apps (each app copies this
// file into app/vendor/suite when it is installed).
//
// A row never wraps onto a second line and never hides tools off its edge: either would take
// room from the document or put tools out of reach. The tools that do not fit move, last ones
// first, into a small tray that opens under a "More tools" button at the end of the row. They
// are the same controls, moved, so they keep their state and work as they do in the row. It is
// the sideways twin of the tool rail in InSys PDF Editor, which never grows a second column.
//
//   const row = keepOneRow(document.getElementById('toolbar'), { more: document.getElementById('toolbarMore') });
//   row.fit();        // after something in the row changed its width
//   row.set(nodes);   // after the row's tools were built again
//
// The styles are in suite.css (.ix-fit, .ix-tray).

/**
 * @param {HTMLElement} row   the bar; its children are the tools
 * @param {object} opts
 * @param {HTMLElement} opts.more   the "More tools" button, a child of the row
 * @param {number} [opts.keep=1]    how many tools from the start always stay in the row
 * @param {string} [opts.sep='.sep'] what a dividing line between groups of tools looks like
 * @param {HTMLElement[]} [opts.watch] tools among the first `keep` whose width can change (a set of
 *                                     tabs that come and go); the row is fitted again when one does
 */
export function keepOneRow(row, { more, keep = 1, sep = '.sep', watch = [] } = {}) {
  const tray = document.createElement('div');
  tray.className = 'ix-tray';
  tray.hidden = true;
  tray.setAttribute('role', 'group');
  tray.setAttribute('aria-label', more.getAttribute('aria-label') || more.title || 'More tools');
  row.classList.add('ix-fit');
  row.append(more, tray); // the tray lies over the window (position: fixed), so it adds no width to the row
  more.hidden = true;
  more.setAttribute('aria-haspopup', 'true');
  more.setAttribute('aria-expanded', 'false');

  let order = [...row.children].filter((el) => el !== more && el !== tray);
  const overflows = () => row.scrollWidth > row.clientWidth + 1;

  function close() {
    if (tray.hidden) return;
    tray.hidden = true;
    more.classList.remove('active');
    more.setAttribute('aria-expanded', 'false');
  }
  function open() {
    if (!tray.children.length) return;
    tray.hidden = false;
    tray.style.left = '0px'; // measured from the corner of the window, where nothing squeezes it
    tray.style.top = '0px';
    const r = more.getBoundingClientRect(), w = tray.offsetWidth;
    tray.style.left = `${Math.max(6, Math.min(r.right - w, innerWidth - w - 6))}px`;
    tray.style.top = `${r.bottom + 4}px`;
    more.classList.add('active');
    more.setAttribute('aria-expanded', 'true');
  }

  /** Put every tool back in the row in its own order, then move the last ones to the tray until the row fits. */
  function fit() {
    close();
    // the tray holds the last tools in their own order, so putting them back one by one restores the row;
    // a tool that is already in the row is not touched (moving it would take the keyboard away from it)
    for (const el of order) if (el.parentNode !== row) row.insertBefore(el, more);
    more.hidden = true;
    row.scrollLeft = 0;
    if (!row.offsetParent || !overflows()) return;
    more.hidden = false;
    let i = order.length - 1;
    for (; i >= keep && overflows(); i--) tray.prepend(order[i]);
    // a dividing line is no use as the last thing in the row
    for (; i >= keep && order[i].matches(sep); i--) tray.prepend(order[i]);
    if (!tray.children.length) more.hidden = true;
  }

  /** The row's tools were built again: these are its tools now. */
  function set(nodes) {
    close();
    for (const el of order) el.remove();
    order = [...nodes];
    for (const el of order) row.insertBefore(el, more);
    fit();
  }

  more.addEventListener('click', (e) => { e.stopPropagation(); if (tray.hidden) open(); else close(); });
  // a press anywhere else closes the tray, except in a menu that one of its tools opened
  document.addEventListener('pointerdown', (e) => {
    if (tray.hidden || tray.contains(e.target) || more.contains(e.target)) return;
    if (e.target.closest && e.target.closest('.menu, #menus')) return;
    close();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  const sizes = new ResizeObserver(fit);
  sizes.observe(row);
  for (const el of watch) sizes.observe(el);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  fit();

  return { fit, set, open, close, tray, more, away: () => [...tray.children] };
}
