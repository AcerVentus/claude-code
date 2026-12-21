// What sits round the page: the side panel (headings, comments, tracked changes), the find
// and replace bar, and the status bar along the bottom.
import { app, mainEd, on, emit, refresh, saveSettings, author, modKey } from './state.js';
import * as C from './editor/commands.js';
import { act, addCommentNow } from './actions.js';
import * as docs from './docs.js';
import { h, toast, showMenu } from './ui.js';
import { icon } from './icons.js';
import { headingLevel } from './core/model.js';
import { listChanges, resolveChanges } from './editor/track.js';
import { searchKey } from './editor/plugins.js';
import { TextSelection } from '../vendor/prosemirror.js';
import { LANGUAGES } from './dialogs.js';

const $ = (id) => document.getElementById(id);
const when = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === today.toDateString() ? `Today, ${time}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })}, ${time}`;
};
const clip = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const HUES = [212, 12, 150, 280, 38, 330, 180, 95];
const hueOf = (name) => { let n = 0; for (const ch of String(name)) n = (n * 31 + ch.codePointAt(0)) >>> 0; return HUES[n % HUES.length]; };
const badge = (name, initials) => h('span', { class: 'who', style: { '--hue': hueOf(name) }, title: name }, initials || String(name || '?').slice(0, 1).toUpperCase());

// ================================================================================================
// The side panel
// ================================================================================================
const SIDE_TABS = [['nav', 'Headings'], ['comments', 'Comments'], ['changes', 'Changes']];
let draft = null;          // a comment being written: { quote }
let sig = '';              // what the panel last drew, so typing does not rebuild it for nothing

function outline(ed) {
  const out = [];
  const styles = ed.doc.attrs.styles;
  ed.doc.descendants((node, pos) => {
    if (node.type.name === 'paragraph') {
      const lv = node.attrs.style === 'Title' ? 1 : headingLevel(styles, node.attrs.style);
      if (lv && node.textContent.trim()) out.push({ pos, level: node.attrs.style === 'Title' ? 0 : lv, text: node.textContent.trim() });
      return false;
    }
    return node.type.name !== 'toc' && node.type.name !== 'table';
  });
  return out;
}
function drawNav(ed, body) {
  const items = outline(ed);
  const at = ed.state.selection.from;
  let cur = -1;
  items.forEach((it, i) => { if (it.pos <= at) cur = i; });
  const key = `nav|${cur}|${items.map((i) => `${i.pos}:${i.level}:${i.text}`).join('|')}`;
  if (key === sig) return;
  sig = key;
  if (!items.length) {
    body.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'No headings yet'), h('p', {}, 'Give a line the style Heading 1, 2 or 3 (Home tab, or ', h('kbd', {}, `${modKey()}Alt+1`), ') and it shows up here, so you can jump round a long document.')));
    return;
  }
  const min = Math.min(...items.filter((i) => i.level).map((i) => i.level), 9);
  body.replaceChildren(h('div', { class: 'navlist', role: 'list' }, items.map((it, i) => h('button', { type: 'button', class: `navitem${i === cur ? ' on' : ''}${it.level === 0 ? ' title' : ''}`, role: 'listitem', style: { paddingLeft: `${10 + Math.max(0, (it.level || min) - min) * 14}px` }, title: it.text, dataset: { pos: it.pos },
    onclick: () => { docs.closeSession(); ed.goTo(it.pos + 1); } }, clip(it.text, 70)))));
}

function commentCard(ed, c, replies, quote) {
  const reply = h('textarea', { rows: 1, placeholder: 'Reply…', 'aria-label': 'Reply to this comment', spellcheck: true });
  const send = () => { if (reply.value.trim()) { addCommentNow(reply.value, c.id); sig = ''; refresh(); } };
  reply.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
  const one = (x, top) => h('div', { class: `cline${top ? '' : ' reply'}`, dataset: { id: x.id } },
    h('div', { class: 'chead' }, badge(x.author, x.initials), h('span', { class: 'cname' }, x.author || 'Author'), h('span', { class: 'cdate' }, when(x.date)),
      !top ? h('button', { type: 'button', class: 'tb mini', title: 'Delete this reply', 'aria-label': 'Delete this reply', innerHTML: icon('trash'), onclick: (e) => { e.stopPropagation(); mainEd().exec(C.updateComments((all) => { delete all[x.id]; return all; }), false); } }) : null),
    h('div', { class: 'ctext' }, x.text));
  return h('div', { class: `card ccard${c.done ? ' done' : ''}`, dataset: { id: c.id }, onclick: (e) => {
    if (e.target.closest('button, textarea')) return;
    const r = C.commentRange(ed.doc, c.id);
    if (r) { docs.closeSession(); ed.goTo(r.from, r.to); }
  } },
  quote ? h('div', { class: 'cquote' }, clip(quote, 80)) : h('div', { class: 'cquote gone' }, 'The words this was about have been deleted'),
  one(c, true), replies.map((r) => one(r, false)),
  h('div', { class: 'cacts' }, reply,
    h('button', { type: 'button', class: 'tb', dataset: { act: 'reply' }, onclick: send }, 'Reply'),
    h('button', { type: 'button', class: 'tb', dataset: { act: 'resolve' }, onclick: () => mainEd().exec(C.updateComments((all) => { all[c.id].done = !all[c.id].done; return all; }), false) }, c.done ? 'Reopen' : 'Resolve'),
    h('button', { type: 'button', class: 'tb', dataset: { act: 'delete' }, title: 'Delete the comment and its replies', onclick: () => mainEd().exec(C.updateComments((all) => { for (const k of Object.keys(all)) if (k === c.id || all[k].parent === c.id) delete all[k]; return all; }), false) }, 'Delete')));
}
function drawComments(ed, body) {
  const all = ed.doc.attrs.comments || {};
  const tops = Object.values(all).filter((c) => !c.parent);
  const ranges = new Map(tops.map((c) => [c.id, C.commentRange(ed.doc, c.id)]));
  tops.sort((a, b) => (ranges.get(a.id) ? ranges.get(a.id).from : 1e12) - (ranges.get(b.id) ? ranges.get(b.id).from : 1e12) || String(a.date).localeCompare(String(b.date)));
  const key = `c|${draft ? `draft:${draft.quote}` : ''}|${JSON.stringify(all)}|${tops.map((c) => { const r = ranges.get(c.id); return r ? ed.doc.textBetween(r.from, r.to, ' ') : '-'; }).join('|')}`;
  if (key === sig) return;
  sig = key;
  const kids = [];
  kids.push(h('div', { class: 'panebar' }, h('button', { type: 'button', class: 'tb', id: 'newComment', onclick: () => act('comment') }, h('span', { class: 'ico', innerHTML: icon('comment') }), 'New comment'),
    h('span', { class: 'grow' }), tops.length ? h('span', { class: 'count' }, `${tops.filter((c) => !c.done).length} open`) : null));
  if (draft) {
    const ta = h('textarea', { rows: 3, placeholder: 'Write a comment…', 'aria-label': 'Comment', id: 'draftText', spellcheck: true });
    const post = () => {
      if (!ta.value.trim()) { ta.focus(); return; }
      const c = addCommentNow(ta.value);
      draft = null; sig = '';
      if (!c) toast('Select the words the comment is about first.');
      refresh();
    };
    const cancel = () => { draft = null; sig = ''; refresh(); mainEd().focus(); };
    ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); post(); } else if (e.key === 'Escape') { e.preventDefault(); cancel(); } });
    kids.push(h('div', { class: 'card ccard draft' }, h('div', { class: 'cquote' }, clip(draft.quote, 80)), h('div', { class: 'chead' }, badge(author()), h('span', { class: 'cname' }, author())), ta,
      h('div', { class: 'cacts' }, h('span', { class: 'grow' }), h('button', { type: 'button', class: 'tb', onclick: cancel }, 'Cancel'), h('button', { type: 'button', class: 'tb primary', id: 'postComment', onclick: post }, 'Comment'))));
    queueMicrotask(() => ta.focus());
  }
  if (!tops.length && !draft) kids.push(h('div', { class: 'empty' }, h('b', {}, 'No comments'), h('p', {}, 'Select some words and choose New comment to leave a note beside the text. Comments are saved in the Word file, so other people see them too.')));
  for (const c of tops) {
    const r = ranges.get(c.id);
    kids.push(commentCard(ed, c, Object.values(all).filter((x) => x.parent === c.id).sort((a, b) => String(a.date).localeCompare(String(b.date))), r ? ed.doc.textBetween(r.from, r.to, ' ') : ''));
  }
  body.replaceChildren(...kids);
}
const CHANGE_WORD = { ins: 'Added', del: 'Deleted' };
function drawChanges(ed, body) {
  const list = listChanges(ed.doc);
  const tracking = !!ed.doc.attrs.settings.track;
  const key = `t|${tracking}|${list.map((c) => `${c.type}${c.from}-${c.to}${c.author}${c.date}${c.text}`).join('|')}`;
  if (key === sig) return;
  sig = key;
  const settle = (ch, accept) => { const tr = resolveChanges(ed.state, accept, ch.from, ch.to); if (tr) ed.apply(tr); };
  const kids = [h('div', { class: 'panebar' },
    h('label', { class: 'switch', title: 'While this is on, everything you change is marked so it can be accepted or rejected later' }, h('input', { type: 'checkbox', id: 'trackSwitch', checked: tracking, onchange: () => act('track') }), h('span', {}, 'Track changes')),
    h('span', { class: 'grow' }),
    list.length ? h('button', { type: 'button', class: 'tb', id: 'changesMore', title: 'All changes', onclick: (e) => showMenu(e.currentTarget, [{ label: `Accept all ${list.length}`, fn: () => act('accept-all') }, { label: `Reject all ${list.length}`, fn: () => act('reject-all') }]) }, 'All', h('span', { class: 'car' })) : null)];
  if (!list.length) kids.push(h('div', { class: 'empty' }, h('b', {}, 'No tracked changes'), h('p', {}, tracking ? 'Changes you make from now on are listed here.' : 'Turn on Track changes and every edit is marked in colour, with who made it and when. Each one can then be accepted or rejected.')));
  for (const ch of list.slice(0, 400)) {
    const what = ch.para !== undefined ? (ch.type === 'ins' ? 'New paragraph' : 'Paragraphs joined') : CHANGE_WORD[ch.type];
    kids.push(h('div', { class: `card tcard t-${ch.type}`, dataset: { from: ch.from, type: ch.type }, onclick: (e) => { if (e.target.closest('button')) return; docs.closeSession(); if (ch.para !== undefined) ed.goTo(ch.from); else ed.goTo(ch.from, ch.to); } },
      h('div', { class: 'chead' }, badge(ch.author), h('span', { class: 'cname' }, ch.author || 'Author'), h('span', { class: 'cdate' }, when(ch.date))),
      h('div', { class: 'ctext' }, h('b', {}, `${what}: `), ch.para !== undefined ? '' : h('span', { class: ch.type }, clip(ch.text.replace(/\t/g, ' '), 120))),
      h('div', { class: 'cacts' }, h('span', { class: 'grow' }),
        h('button', { type: 'button', class: 'tb', dataset: { act: 'accept' }, onclick: () => settle(ch, true) }, h('span', { class: 'ico', innerHTML: icon('accept') }), 'Accept'),
        h('button', { type: 'button', class: 'tb', dataset: { act: 'reject' }, onclick: () => settle(ch, false) }, h('span', { class: 'ico', innerHTML: icon('reject') }), 'Reject'))));
  }
  if (list.length > 400) kids.push(h('div', { class: 'empty' }, h('p', {}, `And ${list.length - 400} more. Accept or reject some to see the rest.`)));
  body.replaceChildren(...kids);
}
function drawSide() {
  const side = $('side');
  const show = !!app.settings.side && !!app.doc && !(app.doc.view.focus);
  side.hidden = !show;
  $('btnSide').classList.toggle('on', !!app.settings.side);
  if (!show) { sig = ''; return; }
  const tab = SIDE_TABS.some(([id]) => id === app.settings.sideTab) ? app.settings.sideTab : 'nav';
  for (const b of $('sideTabs').children) { const on = b.dataset.tab === tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); }
  const body = $('sideBody');
  if (body.dataset.tab !== tab) { body.dataset.tab = tab; sig = ''; }
  const ed = mainEd();
  if (tab === 'nav') drawNav(ed, body); else if (tab === 'comments') drawComments(ed, body); else drawChanges(ed, body);
  const ctab = $('sideTabs').querySelector('[data-tab="comments"] .n'), ttab = $('sideTabs').querySelector('[data-tab="changes"] .n');
  const open = Object.values(ed.doc.attrs.comments || {}).filter((c) => !c.parent && !c.done).length;
  ctab.textContent = open ? String(open) : ''; ctab.hidden = !open;
  const nch = tab === 'changes' || ed.doc.attrs.settings.track ? listChanges(ed.doc).length : 0;
  ttab.textContent = nch ? String(nch) : ''; ttab.hidden = !nch;
}
export function showSide(tab) {
  saveSettings({ side: true, sideTab: tab });
  sig = '';
  refresh();
}

// ================================================================================================
// Find and replace
// ================================================================================================
const find = { open: false, replace: false, opts: { matchCase: false, word: false, regex: false } };
const searchOf = (ed) => searchKey.getState(ed.state);
function setSearch(ed, meta) { ed.apply(ed.state.tr.setMeta(searchKey, meta).setMeta('auto', true).setMeta('addToHistory', false)); }
function showMatch(ed, s) {
  const m = s.matches[s.index];
  if (!m) return;
  // the selection moves with the match, so Replace and closing the bar act on it; the typing cursor stays in the bar
  ed.apply(ed.state.tr.setSelection(TextSelection.create(ed.doc, m.from, m.to)).setMeta('auto', true).setMeta('addToHistory', false));
  try {
    const dom = ed.view.domAtPos(m.from).node;
    const el = dom.nodeType === 1 ? dom : dom.parentElement;
    const box = el.getBoundingClientRect(), view = app.doc.el.getBoundingClientRect();
    if (box.top < view.top + 60 || box.bottom > view.bottom - 40) el.scrollIntoView({ block: 'center' });
  } catch { /* nothing to scroll to */ }
}
function findCount() {
  const ed = mainEd();
  const label = $('findCount');
  if (!ed) { label.textContent = ''; return; }
  const s = searchOf(ed);
  const q = $('findText').value;
  label.textContent = !q ? '' : s.matches.length ? `${s.index + 1} of ${s.matches.length}${s.matches.length >= 5000 ? '+' : ''}` : 'Not found';
  label.classList.toggle('none', !!q && !s.matches.length);
  for (const id of ['findPrev', 'findNext', 'replaceOne', 'replaceAll']) $(id).disabled = !s.matches.length || ((id === 'replaceOne' || id === 'replaceAll') && ed.readOnly);
}
function runFind(keepPlace = false) {
  const ed = mainEd();
  if (!ed) return;
  const query = $('findText').value;
  setSearch(ed, { query, opts: { ...find.opts }, index: 0 });
  let s = searchOf(ed);
  if (s.matches.length) {
    // start from the match at or after the cursor
    const at = keepPlace ? ed.state.selection.from : Math.min(ed.state.selection.from, ed.state.selection.to);
    let i = s.matches.findIndex((m) => m.from >= at);
    if (i < 0) i = 0;
    setSearch(ed, { index: i });
    s = searchOf(ed);
    showMatch(ed, s);
  }
  findCount();
}
function stepFind(dir) {
  const ed = mainEd();
  if (!ed) return;
  const s = searchOf(ed);
  if (!s.matches.length) { runFind(); return; }
  setSearch(ed, { index: (s.index + dir + s.matches.length) % s.matches.length });
  showMatch(ed, searchOf(ed));
  findCount();
}
function replacement(ed, m) {
  const repl = $('replaceText').value;
  if (!find.opts.regex) return repl;
  const s = searchOf(ed);
  const found = ed.doc.textBetween(m.from, m.to, undefined, '￼');
  try { return found.replace(new RegExp(s.query, `u${find.opts.matchCase ? '' : 'i'}`), repl); } catch { return repl; }
}
function replaceOne() {
  const ed = mainEd();
  if (!ed || ed.readOnly) return;
  const s = searchOf(ed);
  const m = s.matches[s.index];
  if (!m) return;
  const text = replacement(ed, m);
  const tr = ed.state.tr;
  if (text) tr.insertText(text, m.from, m.to); else tr.delete(m.from, m.to);
  ed.apply(tr);
  const next = searchOf(ed);
  if (next.matches.length) {
    // carry on from the next match after the one just replaced
    const after = m.from + text.length;
    let i = next.matches.findIndex((x) => x.from >= after);
    if (i < 0) i = 0;
    setSearch(ed, { index: i });
    showMatch(ed, searchOf(ed));
  }
  findCount();
}
function replaceAll() {
  const ed = mainEd();
  if (!ed || ed.readOnly) return;
  const s = searchOf(ed);
  if (!s.matches.length) return;
  const tr = ed.state.tr;
  for (let i = s.matches.length - 1; i >= 0; i--) {
    const m = s.matches[i];
    const text = replacement(ed, m);
    if (text) tr.insertText(text, m.from, m.to); else tr.delete(m.from, m.to);
  }
  ed.apply(tr);
  toast(`${s.matches.length} ${s.matches.length === 1 ? 'place' : 'places'} changed.`);
  findCount();
}
export function closeFind() {
  if (!find.open) return;
  find.open = false;
  $('findbar').hidden = true;
  for (const d of app.docs) if (searchOf(d.ed).query) setSearch(d.ed, { query: '', index: -1 });
  const ed = mainEd();
  if (ed) ed.focus();
}
function openFind({ replace }) {
  const ed = mainEd();
  if (!ed) return;
  docs.closeSession();
  find.open = true;
  find.replace = !!replace || (find.replace && !$('findbar').hidden);
  $('findbar').hidden = false;
  $('replaceRow').hidden = !find.replace;
  $('findMore').classList.toggle('on', find.replace);
  const { from, to, empty } = ed.state.selection;
  const input = $('findText');
  if (!empty) { const picked = ed.doc.textBetween(from, to, '\n'); if (picked && !picked.includes('\n') && picked.length < 80) input.value = picked; }
  input.focus();
  input.select();
  runFind(true);
}
function initFind() {
  const input = $('findText'), repl = $('replaceText');
  let timer = 0;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => runFind(true), 120); });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); if (searchOf(mainEd()).query !== input.value) runFind(true); else stepFind(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
  repl.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); replaceOne(); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); } });
  $('findPrev').onclick = () => stepFind(-1);
  $('findNext').onclick = () => stepFind(1);
  $('findClose').onclick = () => closeFind();
  $('replaceOne').onclick = () => replaceOne();
  $('replaceAll').onclick = () => replaceAll();
  $('findMore').onclick = () => { find.replace = !find.replace; $('replaceRow').hidden = !find.replace; $('findMore').classList.toggle('on', find.replace); if (find.replace) repl.focus(); };
  for (const [id, opt] of [['findCase', 'matchCase'], ['findWord', 'word'], ['findRegex', 'regex']]) {
    $(id).onclick = () => { find.opts[opt] = !find.opts[opt]; $(id).classList.toggle('on', find.opts[opt]); $(id).setAttribute('aria-pressed', String(find.opts[opt])); runFind(true); input.focus(); };
  }
  on('find', openFind);
  on('doc', () => { if (find.open) { if (app.doc) runFind(true); else closeFind(); } });
  on('change', () => { if (find.open) findCount(); });
}

// ================================================================================================
// The status bar
// ================================================================================================
const ZOOMS = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3];
let statTimer = 0, lastStats = null, statsFor = null;
function wordStats(ed) {
  // counting a long document on every key press would be wasteful, so the total is refreshed a moment after typing stops
  if (statsFor !== ed.doc) {
    clearTimeout(statTimer);
    if (!lastStats || lastStats.ed !== ed) { lastStats = { ed, words: ed.stats().words }; statsFor = ed.doc; } else statTimer = setTimeout(() => { if (mainEd() === ed) { lastStats = { ed, words: ed.stats().words }; statsFor = ed.doc; drawStatus(); } }, 250);
  }
  return lastStats.words;
}
function drawStatus() {
  const bar = $('status');
  const ed = mainEd();
  bar.classList.toggle('off', !ed);
  if (!ed) return;
  const doc = app.doc;
  const pg = doc.view.paged ? ed.layout.pageOfSelection() : null;
  $('stPage').textContent = doc.view.paged ? `Page ${pg && pg.physical ? pg.physical : 1} of ${ed.layout.total}` : 'Web layout';
  const n = (x) => x.toLocaleString();
  const words = wordStats(ed);
  const sel = ed.state.selection;
  $('stWords').textContent = !sel.empty && sel.to - sel.from < 200000 ? `${n(ed.stats(true).words)} of ${n(words)} words` : `${n(words)} ${words === 1 ? 'word' : 'words'}`;
  const lang = ed.doc.attrs.settings.lang || 'en-US';
  const known = LANGUAGES.find(([id]) => id === lang);
  $('stLang').textContent = known ? known[1] : lang;
  const tracking = !!ed.doc.attrs.settings.track;
  $('stTrack').textContent = `Track changes: ${tracking ? 'on' : 'off'}`;
  $('stTrack').classList.toggle('on', tracking);
  $('stLock').hidden = !ed.readOnly;
  $('stPages').classList.toggle('on', doc.view.paged); $('stWeb').classList.toggle('on', !doc.view.paged); $('stFocus').classList.toggle('on', !!doc.view.focus);
  const z = Math.round(ed.zoom * 100);
  $('stZoom').textContent = `${z}%`;
  const slider = $('zoomSlider');
  if (document.activeElement !== slider) slider.value = String(z);
}
function initStatus() {
  $('stPage').onclick = () => act('goto');
  $('stWords').onclick = () => act('word-count');
  $('stLang').onclick = () => act('language');
  $('stTrack').onclick = () => act('track');
  $('stLock').onclick = () => act('read-only');
  $('stPages').onclick = () => act('view-pages');
  $('stWeb').onclick = () => act('view-web');
  $('stFocus').onclick = () => act('focus');
  $('zoomOut').onclick = () => act('zoom-out');
  $('zoomIn').onclick = () => act('zoom-in');
  $('zoomSlider').addEventListener('input', (e) => docs.setZoom(Number(e.target.value) / 100));
  $('stZoom').onclick = (e) => showMenu(e.currentTarget, [...ZOOMS.map((z) => ({ label: `${Math.round(z * 100)}%`, checked: Math.abs(mainEd().zoom - z) < 0.005, fn: () => docs.setZoom(z) })), '-', { label: 'Fit the width of the window', fn: () => act('zoom-fit') }]);
  $('status').addEventListener('mousedown', (e) => { if (e.target.tagName !== 'INPUT') e.preventDefault(); });
}

// ================================================================================================
export function initPanels() {
  $('sideTabs').replaceChildren(...SIDE_TABS.map(([id, name]) => h('button', { type: 'button', class: 'tab', role: 'tab', dataset: { tab: id }, onclick: () => { saveSettings({ sideTab: id }); sig = ''; refresh(); } }, name, h('span', { class: 'n', hidden: true }))));
  $('btnSide').onclick = () => act('toggle-sidebar');
  initFind();
  initStatus();
  on('refresh', () => { drawSide(); drawStatus(); });
  on('side', () => { sig = ''; refresh(); });
  on('doc', () => { draft = null; sig = ''; lastStats = null; statsFor = null; refresh(); });
  on('layout', () => drawStatus());
  on('zoom', () => drawStatus());
  on('comment-draft', () => {
    const ed = mainEd();
    const { from, to, empty } = ed.state.selection;
    const w = empty ? C.wordAt(ed.state, from) : { from, to };
    draft = { quote: w ? ed.doc.textBetween(w.from, w.to, ' ') : '' };
    if (app.doc.view.focus) act('focus');
    showSide('comments');
  });
  emit('side');
}
