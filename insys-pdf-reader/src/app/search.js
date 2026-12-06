// Find in document: searches the text of every page and highlights matches.
import { h, icon, debounce } from './dom.js';
import { store, on } from './store.js';
import { app } from './app.js';

let bar = null; let input = null; let countEl = null; let caseBox = null; let wordBox = null;
let cache = new Map(); // page index -> { text, lower, starts, lengths }
let matches = []; // { page, start, end }
let current = -1;
let token = 0;
let pendingReveal = false;
let searching = false;

/** Lower-case without changing the string length, so offsets stay valid. */
const fold = (str) => {
  const low = str.toLowerCase();
  if (low.length === str.length) return low;
  let out = '';
  for (const ch of str) { const l = ch.toLowerCase(); out += l.length === ch.length ? l : ch; }
  return out;
};

async function pageData(index) {
  if (cache.has(index)) return cache.get(index);
  const view = app.viewer.views[index];
  if (!view) return null;
  if (!view.textContent) view.textContent = await view.page.getTextContent();
  let text = '';
  const starts = []; const lengths = [];
  for (const item of view.textContent.items) {
    if (item.str === undefined) continue;
    starts.push(text.length); lengths.push(item.str.length);
    text += item.str;
    if (item.hasEOL) text += ' ';
  }
  const data = { text, lower: fold(text), starts, lengths };
  cache.set(index, data);
  return data;
}

const isWordChar = (ch) => !!ch && /[\p{L}\p{N}_]/u.test(ch);

function findIn(data, query, matchCase, wholeWord, page, out) {
  const hay = matchCase ? data.text : data.lower;
  const needle = matchCase ? query : fold(query);
  if (!needle) return;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + Math.max(1, needle.length))) {
    const end = i + needle.length;
    if (wholeWord && (isWordChar(data.text[i - 1]) || isWordChar(data.text[end]))) continue;
    out.push({ page, start: i, end });
  }
}

function updateCount(done = true) {
  if (!countEl) return;
  if (!input.value) countEl.textContent = '';
  else if (!matches.length) countEl.textContent = done ? 'No matches' : 'Searching…';
  else countEl.textContent = `${current + 1} of ${matches.length}${done ? '' : '…'}`;
  input.classList.toggle('ix-nomatch', done && !!input.value && !matches.length);
}

async function run() {
  const my = ++token;
  matches = []; current = -1;
  clearHits();
  const query = input.value;
  if (!query || !store.doc) { updateCount(); return; }
  searching = true;
  updateCount(false);
  const n = app.viewer.views.length;
  const startPage = app.viewer.current;
  const perPage = new Array(n);
  // Search outward from the current page so the first hit appears immediately.
  for (let k = 0; k < n; k++) {
    const p = (startPage + k) % n;
    let data = null;
    try { data = await pageData(p); } catch { data = null; }
    if (my !== token) return;
    const found = [];
    if (data) findIn(data, query, caseBox.checked, wordBox.checked, p, found);
    perPage[p] = found;
    if (found.length) {
      const cur = current >= 0 ? matches[current] : null;
      matches = perPage.flatMap((x) => x || []);
      if (cur) current = matches.indexOf(cur);
      else { current = matches.indexOf(found[0]); reveal(); }
      renderHits(app.viewer.views[p]);
      updateCount(false);
    }
    if (k % 20 === 19) await new Promise((r) => { setTimeout(r, 0); });
  }
  searching = false;
  updateCount(true);
}
const runSoon = debounce(run, 180);

function clearHits() { for (const v of app.viewer?.views || []) v.searchDiv.replaceChildren(); }

/** Locate a text offset inside the rendered text layer: [textNode, offset]. */
function locate(view, data, offset, isEnd) {
  const { starts, lengths } = data;
  let lo = 0; let hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
  let i = lo; let off = offset - starts[i];
  if (isEnd && off === 0 && i > 0) { i -= 1; off = lengths[i]; }
  off = Math.min(off, lengths[i]);
  return [i, off];
}

export function renderHits(view) {
  if (!view) return;
  view.searchDiv.replaceChildren();
  const data = cache.get(view.index);
  const divs = view.textLayer?.textDivs;
  if (!data || !divs || !matches.length) return;
  const pr = view.el.getBoundingClientRect();
  if (!pr.width) return;
  const frag = document.createDocumentFragment();
  for (const m of matches) {
    if (m.page !== view.index) continue;
    const [a, ao] = locate(view, data, m.start, false);
    const [b, bo] = locate(view, data, m.end, true);
    const isCurrent = matches[current] === m;
    for (let i = a; i <= b && i < divs.length; i++) {
      const node = divs[i]?.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) continue;
      const from = i === a ? Math.min(ao, node.length) : 0;
      const to = i === b ? Math.min(bo, node.length) : node.length;
      if (to <= from) continue;
      const range = document.createRange();
      range.setStart(node, from); range.setEnd(node, to);
      for (const r of range.getClientRects()) {
        if (r.width < 0.5 || r.height < 0.5) continue;
        const el = document.createElement('div');
        el.className = isCurrent ? 'ix-hit ix-current' : 'ix-hit';
        Object.assign(el.style, {
          left: `${(100 * (r.left - pr.left)) / pr.width}%`, top: `${(100 * (r.top - pr.top)) / pr.height}%`,
          width: `${(100 * r.width) / pr.width}%`, height: `${(100 * r.height) / pr.height}%`,
        });
        frag.append(el);
      }
    }
  }
  view.searchDiv.append(frag);
}

function reveal() {
  const m = matches[current];
  if (!m) return;
  const view = app.viewer.views[m.page];
  if (!view) return;
  if (view.textLayer) {
    renderHits(view);
    const el = view.searchDiv.querySelector('.ix-current');
    if (el) {
      const r = el.getBoundingClientRect(); const pr = view.el.getBoundingClientRect();
      const k = view.width1 / pr.width;
      app.viewer.revealRect(m.page, (r.left - pr.left) * k, (r.top - pr.top) * k, r.width * k, r.height * k);
      pendingReveal = false;
      return;
    }
  }
  // The page has not been drawn yet: go there and finish once its text is ready.
  pendingReveal = true;
  app.viewer.scrollToPage(m.page);
}

function step(dir) {
  if (!bar || bar.hidden) { openFind(); return; }
  if (!matches.length) { if (!searching && input.value) run(); return; }
  const prev = matches[current];
  current = (current + dir + matches.length) % matches.length;
  updateCount(!searching);
  if (prev && prev.page !== matches[current].page) renderHits(app.viewer.views[prev.page]);
  reveal();
}
export const findNext = () => step(1);
export const findPrev = () => step(-1);

export function openFind() {
  if (!store.doc || !bar) return;
  bar.hidden = false;
  const sel = window.getSelection();
  const text = sel && !sel.isCollapsed && sel.anchorNode?.parentElement?.closest('.textLayer') ? sel.toString().replace(/\s+/g, ' ').trim() : '';
  if (text && text.length <= 200) input.value = text;
  input.focus();
  input.select();
  if (input.value) run();
}

export function closeFind() {
  if (!bar || bar.hidden) return;
  token++;
  bar.hidden = true;
  matches = []; current = -1; searching = false;
  clearHits();
  app.viewerEl.focus({ preventScroll: true });
}

/** Called by the viewer when a page's text layer has been built. */
export function onTextLayerReady(view) {
  if (!matches.length) return;
  renderHits(view);
  if (pendingReveal && matches[current]?.page === view.index) reveal();
}

export function initSearch(host) {
  input = h('input.ix-input', { type: 'search', placeholder: 'Find in document', 'aria-label': 'Find in document', spellcheck: false });
  countEl = h('span.ix-find-count', { 'aria-live': 'polite' });
  caseBox = h('input', { type: 'checkbox' });
  wordBox = h('input', { type: 'checkbox' });
  bar = h('div.ix-findbar', { hidden: true, role: 'search' },
    input, countEl,
    h('button.ix-tb', { type: 'button', title: 'Previous match (Shift+Enter)', onclick: () => step(-1) }, icon('chevronUp', 16)),
    h('button.ix-tb', { type: 'button', title: 'Next match (Enter)', onclick: () => step(1) }, icon('chevronDown', 16)),
    h('label.ix-find-opt', { title: 'Match upper and lower case exactly' }, caseBox, 'Aa'),
    h('label.ix-find-opt', { title: 'Whole words only' }, wordBox, 'Word'),
    h('button.ix-tb', { type: 'button', title: 'Close (Esc)', onclick: closeFind }, icon('close', 16)));
  input.addEventListener('input', runSoon);
  caseBox.addEventListener('change', run);
  wordBox.addEventListener('change', run);
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); runSoon.cancel(); if (matches.length || searching) step(e.shiftKey ? -1 : 1); else run(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
  });
  host.append(bar);
  on('viewer', () => { cache = new Map(); matches = []; current = -1; token++; if (!store.doc) { bar.hidden = true; return; } if (!bar.hidden && input.value) run(); else updateCount(); });
}
