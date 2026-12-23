// InSys Suite home window: one tile for each app; a click, Enter or Space starts it.
'use strict';

const native = window.insysSuite;
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
applyTheme();
dark.addEventListener('change', applyTheme);

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
/**
 * "InSys Sheets: spreadsheets with formulas, charts and pivot tables on your own computer." reads on a
 * tile as "Spreadsheets with formulas, charts and pivot tables." (the foot of the window says where
 * everything stays, once, for all of them). Only the first sentence is shown.
 */
function lineFor(app) {
  const s = String(app.description || '').replace(new RegExp(`^${app.name}:\\s*`), '').replace(/,? on your own computer/, '');
  const first = (/^.*?[.!?](?=\s|$)/.exec(s) || [s])[0]; // the first sentence says what the app is
  return first ? first[0].toUpperCase() + first.slice(1) : '';
}

function tile(app) {
  const b = el('button', 'tile');
  b.type = 'button';
  b.dataset.app = app.id;
  const img = el('img');
  img.src = `vendor/icons/${app.id}.svg`;
  img.alt = '';
  const ver = el('span', 'ver', `Version ${app.version}`);
  b.append(img, el('span', 'name', app.name), el('span', 'line', lineFor(app)), ver);
  b.addEventListener('click', async () => {
    if (b.dataset.busy) return; // one start for each press, however fast the clicks
    b.dataset.busy = '1';
    ver.textContent = 'Opening…';
    let ok = false;
    try { ok = await native.launch(app.id); } catch { ok = false; }
    document.getElementById('said').textContent = ok ? `Opening ${app.name}` : `${app.name} could not be started`;
    if (!ok) ver.textContent = 'Could not be started';
    setTimeout(() => { delete b.dataset.busy; ver.textContent = `Version ${app.version}`; }, ok ? 2500 : 4000);
  });
  return b;
}

// arrow keys move between the tiles, as in a grid of icons
function onKey(e) {
  const tiles = [...document.querySelectorAll('.tile')];
  const at = tiles.indexOf(document.activeElement);
  if (at < 0 || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const top = tiles[0].offsetTop;
  const perRow = Math.max(1, tiles.filter((t) => t.offsetTop === top).length);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + perRow, ArrowUp: at - perRow, Home: 0, End: tiles.length - 1 }[e.key];
  if (to >= 0 && to < tiles.length) { e.preventDefault(); tiles[to].focus(); }
}

async function main() {
  const box = document.getElementById('apps');
  let info = null;
  try { info = await native.apps(); } catch { info = null; }
  const apps = info && Array.isArray(info.apps) ? info.apps : [];
  if (!apps.length) box.append(el('p', 'empty', 'No apps were found in this copy of the suite. Installing it again puts them back.'));
  for (const app of apps) box.append(tile(app));
  if (info) document.getElementById('version').textContent = `InSys Suite ${info.version}`;
  box.addEventListener('keydown', onKey);
  document.body.dataset.ready = '1';
}
main();
