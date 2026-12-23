// The show: the slides as the audience sees them, full screen or in the window, with the keys
// PowerPoint uses, a laser pointer, a pen and a highlighter, a black or white screen, a closer
// look at part of a slide, and the presenter view (this slide, the next one, the notes, a clock
// and a timer) while the audience's picture goes to another screen.
import { app, refresh } from './state.js';
import { native } from './platform.js';
import { mediaUrl } from './docs.js';
import { h, toast } from './ui.js';
import { icon } from './icons.js';
import { slideSvg } from './render/slide.js';
import { installTextCss } from './render/css.js';
import { lineRatio, initFonts, ensureFonts, deckFonts } from './fonts.js';
import { plainText, titleOf, slideNo } from './core/model.js';
import { EMU_PX } from './core/units.js';
import { stopEdit } from './stage.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
let S = null;          // the show that is running
let uid = 0;

export const running = () => !!S;

// ---- transitions ---------------------------------------------------------------------------------------
const SPEED = { fast: 0.5, med: 0.75, slow: 1 };
export const secondsOf = (t) => (t && t.dur != null ? t.dur : SPEED[(t && t.speed) || 'fast'] || 0.5);
// where the new slide starts, for a movement in this direction ("left" moves to the left, so it starts at the right)
const OFF = { left: [1, 0], right: [-1, 0], up: [0, 1], down: [0, -1], 'left-up': [1, 1], 'right-up': [-1, 1], 'left-down': [1, -1], 'right-down': [-1, -1] };
const FULL = 'inset(0% 0% 0% 0%)';

/**
 * Play a transition from the layer `old` (may be null) to the layer `neu`, both already in the
 * same box with `neu` on top. Returns a promise that ends when the movement has ended or was cut short.
 */
export function playTransition(old, neu, t) {
  const type = !t ? 'none' : t.type === 'other' ? 'fade' : t.type;
  if (type === 'none' || type === 'cut' || typeof neu.animate !== 'function') return Promise.resolve();
  const ms = Math.max(60, secondsOf(t) * 1000);
  const o = { duration: ms, easing: 'ease-in-out', fill: 'both' };
  const [dx, dy] = OFF[t.dir] || OFF.left;
  const from = `translate(${dx * 100}%, ${dy * 100}%)`, away = `translate(${-dx * 100}%, ${-dy * 100}%)`;
  const still = 'translate(0%, 0%)';
  const anims = [];
  const onTop = () => { if (old) old.style.zIndex = '2'; };
  if (type === 'fade') {
    if (t.black && old) {
      anims.push(old.animate([{ opacity: 1 }, { opacity: 0 }], { ...o, duration: ms / 2 }));
      anims.push(neu.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], o));
    } else anims.push(neu.animate([{ opacity: 0 }, { opacity: 1 }], o));
  } else if (type === 'push') {
    anims.push(neu.animate([{ transform: from }, { transform: still }], o));
    if (old) anims.push(old.animate([{ transform: still }, { transform: away }], o));
  } else if (type === 'cover') {
    anims.push(neu.animate([{ transform: from }, { transform: still }], o));
  } else if (type === 'uncover') {
    if (old) { onTop(); anims.push(old.animate([{ transform: still }, { transform: away }], o)); }
  } else if (type === 'wipe') {
    const c = { left: 'inset(0% 0% 0% 100%)', right: 'inset(0% 100% 0% 0%)', up: 'inset(100% 0% 0% 0%)', down: 'inset(0% 0% 100% 0%)' }[t.dir] || 'inset(0% 0% 0% 100%)';
    anims.push(neu.animate([{ clipPath: c }, { clipPath: FULL }], { ...o, easing: 'linear' }));
  } else if (type === 'split' || type === 'zoom') {
    // split: a line across (or down) the middle opens or closes; zoom: a box in the middle does
    const c = type === 'zoom' ? 'inset(50% 50% 50% 50%)' : t.orient === 'vert' ? 'inset(0% 50% 0% 50%)' : 'inset(50% 0% 50% 0%)';
    if (t.dir === 'in' && old) { onTop(); anims.push(old.animate([{ clipPath: FULL }, { clipPath: c }], o)); }
    else anims.push(neu.animate([{ clipPath: c }, { clipPath: FULL }], o));
  }
  return Promise.all(anims.map((a) => a.finished)).catch(() => {}).then(() => { for (const a of anims) { try { a.cancel(); } catch { /* already gone */ } } });
}

// ---- drawing a slide ------------------------------------------------------------------------------------
const sizeOf = (deck) => ({ W: deck.meta.size.w / EMU_PX, H: deck.meta.size.h / EMU_PX });
function pictureOf(doc, id) {
  const deck = doc.deck, slide = deck.slides[id];
  if (!slide) return '';
  return slideSvg(deck, slide, { url: (m) => mediaUrl(doc, m), id: `sh${++uid}`, ratio: lineRatio, number: slideNo(deck, id), now: S ? S.now : new Date() });
}
function layerFor(doc, id) {
  const el = h('div', { class: 'show-layer' });
  if (id) { el.innerHTML = pictureOf(doc, id); el.dataset.slide = id; }
  else { el.classList.add('show-end'); el.style.lineHeight = 'normal'; el.textContent = 'End of the show. Click, or press Escape, to leave.'; }
  return el;
}

// The marks of the pen and the highlighter, as paths in the slide's own measure.
function inkPath(st) {
  const p = st.pts;
  if (p.length === 1) return `M${p[0][0]} ${p[0][1]}l0.01 0`;
  let d = `M${p[0][0]} ${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i++) d += `Q${p[i][0]} ${p[i][1]} ${(p[i][0] + p[i + 1][0]) / 2} ${(p[i][1] + p[i + 1][1]) / 2}`;
  const l = p[p.length - 1];
  return `${d}L${l[0]} ${l[1]}`;
}
function inkSvg(W) {
  const strokes = [...((S && S.ink.get(S.at)) || []), ...(S && S.stroke ? [S.stroke] : [])];
  return strokes.map((st) => `<path d="${inkPath(st)}" stroke="${st.color}" stroke-width="${st.hl ? W / 48 : W / 300}"${st.hl ? ' stroke-opacity=".45" stroke-linecap="butt"' : ''}/>`).join('');
}

/** One picture of the show: on the audience's screen, or filling the window. */
class Surface {
  constructor(host) {
    const { W, H } = sizeOf(S.doc.deck);
    this.W = W; this.H = H;
    this.pics = h('div', { class: 'show-pics' });
    this.ink = h('div', { class: 'show-inkbox' });
    this.laser = h('div', { class: 'show-laser', hidden: true });
    this.stage = h('div', { class: 'show-stage' }, this.pics, this.ink, this.laser);
    this.blank = h('div', { class: 'show-blank', hidden: true });
    this.root = h('div', { class: 'show-root', tabIndex: 0 }, this.stage, this.blank);
    host.append(this.root);
    this.cur = null;
    this.turn = 0;
    const View = host.ownerDocument.defaultView;
    this.watch = new View.ResizeObserver(() => this.fit());
    this.watch.observe(this.root);
    this.fit();
  }
  fit() {
    const w0 = this.root.clientWidth, h0 = this.root.clientHeight;
    if (!w0 || !h0) return;
    const k = Math.min(w0 / this.W, h0 / this.H);
    this.w = this.W * k; this.h = this.H * k;
    this.stage.style.width = `${this.w}px`; this.stage.style.height = `${this.h}px`;
    this.zoom();
  }
  zoom() {
    const z = S && S.zoom, w = this.w, hh = this.h;
    let t = `translate(${-w / 2}px, ${-hh / 2}px)`;
    if (z) t += ` translate(${clamp(w / 2 - z.k * z.x * w, w * (1 - z.k), 0)}px, ${clamp(hh / 2 - z.k * z.y * hh, hh * (1 - z.k), 0)}px) scale(${z.k})`;
    this.stage.style.transform = t;
  }
  /** Show a slide (null: the end), with the transition `t` when one is given. */
  async setSlide(id, t) {
    const turn = ++this.turn;
    const old = this.cur;
    for (const el of [...this.pics.children]) if (el !== old) el.remove();     // a movement still under way is cut short
    if (old) { for (const a of old.getAnimations()) a.cancel(); old.style.zIndex = ''; }
    const neu = layerFor(S.doc, id);
    this.pics.append(neu);
    this.cur = neu;
    this.drawInk();
    await playTransition(old, neu, t);
    if (old && old !== this.cur) old.remove();
    return turn === this.turn;
  }
  drawInk() { this.ink.innerHTML = `<svg class="show-ink" viewBox="0 0 ${this.W} ${this.H}">${inkSvg(this.W)}</svg>`; }
  setLaser(p) {
    this.laser.hidden = !p;
    if (p) { this.laser.style.left = `${p.x * 100}%`; this.laser.style.top = `${p.y * 100}%`; this.laser.style.transform = S.zoom ? `scale(${1 / S.zoom.k})` : ''; }
  }
  setBlank(mode) { this.blank.hidden = !mode; this.blank.style.background = mode === 'white' ? '#fff' : '#000'; }
  /** Where on the slide a pointer is: 0 to 1 across and down. */
  point(e) { const r = this.stage.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; }
  destroy() { this.watch.disconnect(); this.root.remove(); }
}

// ---- moving through the slides ----------------------------------------------------------------------------
const shown = (id) => !S.doc.deck.slides[id].hidden;
function neighbour(by, anyHidden = false) {
  const order = S.doc.deck.order;
  let i = S.at ? order.indexOf(S.at) : order.length;
  for (i += by; i >= 0 && i < order.length; i += by) if (anyHidden || shown(order[i])) return order[i];
  return null;
}
async function show(id, { play = true } = {}) {
  clearTimeout(S.auto);
  const s = S;
  s.at = id;
  if (id) s.last = id;
  s.zoom = null; s.zoomPick = false; s.stroke = null;
  s.typed = '';
  const slide = id ? s.doc.deck.slides[id] : null;
  const t = play && slide ? slide.transition : null;
  if (s.pv) s.pv.update();
  drawBar();
  s.audience.zoom();
  const done = await s.audience.setSlide(id, t);
  if (S !== s || !done || s.at !== id) return;
  // a slide that moves on by itself does so this long after it has arrived
  if (slide && slide.transition && slide.transition.after != null && !s.paused) s.auto = setTimeout(() => { if (S === s && s.at === id && !s.blank) next(); }, Math.max(0, slide.transition.after) * 1000);
}
export function next({ hidden = false } = {}) {
  if (!S) return;
  if (!S.at) { stop(); return; }
  show(neighbour(1, hidden));
}
export function previous() {
  if (!S) return;
  const id = neighbour(-1);
  if (id) show(id, { play: false });
}
export function goTo(id) { if (S && S.doc.deck.slides[id] && id !== S.at) show(id); }

/** A link that leads outside the presentation: a web address is opened by the system after a question, a file is shown in its folder. */
export function openOutside(doc, link) {
  if (!link) return;
  if (link.url != null) {
    if (native) native.openExternal(link.url); else toast('Links to the web are opened by the desktop app, after it asks.');
  } else if (link.file != null) {
    if (native) native.revealLinkedFile(link.file, doc.path || null); else toast('Links to files work in the desktop app.');
  }
}
function follow(link) {
  const order = S.doc.deck.order;
  if (link.slide) goTo(link.slide);
  else if (link.action === 'nextslide') next();
  else if (link.action === 'previousslide') previous();
  else if (link.action === 'firstslide') goTo(order[0]);
  else if (link.action === 'lastslide') goTo(order[order.length - 1]);
  else if (link.action === 'endshow') stop();
  else openOutside(S.doc, link);
}

// ---- pointer, pen, laser ---------------------------------------------------------------------------------
const PENS = ['#e5322d', '#1f6fe5', '#1a9f4b', '#111111'];
const MARKERS = ['#ffe94a', '#7cf07c', '#ff8fd0', '#7fd4ff'];
const CURSORS = { pen: 'crosshair', hl: 'crosshair', eraser: 'cell', laser: 'none' };
function setTool(tool) {
  if (!S) return;
  S.tool = S.tool === tool ? 'none' : tool;
  S.zoomPick = false;
  if (S.tool !== 'laser') setLaser(null);
  drawBar();
}
function setLaser(p) { S.laserAt = p; S.audience.setLaser(p); if (S.pv) S.pv.setLaser(p); }
function drawInk() { S.audience.drawInk(); if (S.pv) S.pv.drawInk(); }
function setBlank(mode) {
  S.blank = S.blank === mode ? null : mode;
  S.audience.setBlank(S.blank);
  drawBar();
}
function setZoom(z) {
  S.zoom = z && z.k > 1 ? { k: Math.min(4, z.k), x: clamp(z.x, 0, 1), y: clamp(z.y, 0, 1) } : null;
  S.zoomPick = false;
  S.audience.root.classList.toggle('show-zoomed', !!S.zoom);
  S.audience.zoom();
  drawBar();
}
function eraseAt(p, W, H) {
  const list = S.ink.get(S.at) || [];
  const x = p.x * W, y = p.y * H, near = W / 60;
  const keep = list.filter((st) => !st.pts.some(([px, py]) => Math.hypot(px - x, py - y) < near + (st.hl ? W / 96 : 0)));
  if (keep.length !== list.length) { S.ink.set(S.at, keep); drawInk(); }
}
/** Wire the mouse on one picture of the slide. `pointOf(e)` says where on the slide the pointer is. */
function wirePointer(target, pointOf, W, H) {
  let down = null;
  const inside = (p) => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
  target.addEventListener('pointerdown', (e) => {
    if (!S || e.button !== 0 || e.target.closest('.show-bar, .show-list, button')) return;
    wake();
    if (S.blank) { setBlank(S.blank); down = null; return; }
    const p = pointOf(e);
    down = { x: e.clientX, y: e.clientY, p, moved: false, link: e.target.closest('[data-link]') };
    try { target.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ }
    if (S.at && (S.tool === 'pen' || S.tool === 'hl')) {
      S.stroke = { hl: S.tool === 'hl', color: S.tool === 'hl' ? S.hlColor : S.penColor, pts: [[Math.round(p.x * W * 10) / 10, Math.round(p.y * H * 10) / 10]] };
      drawInk();
    } else if (S.at && S.tool === 'eraser') eraseAt(p, W, H);
    else if (S.zoom && !S.zoomPick && S.tool === 'none') down.pan = { ...S.zoom };
    e.preventDefault();
  });
  target.addEventListener('pointermove', (e) => {
    if (!S) return;
    wake();
    const p = pointOf(e);
    if (S.tool === 'laser') setLaser(inside(p) ? p : null);
    if (!down) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) down.moved = true;
    if (S.stroke) {
      const pt = [Math.round(clamp(p.x, 0, 1) * W * 10) / 10, Math.round(clamp(p.y, 0, 1) * H * 10) / 10];
      const last = S.stroke.pts[S.stroke.pts.length - 1];
      if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 1.5) { S.stroke.pts.push(pt); drawInk(); }
    } else if (S.tool === 'eraser') eraseAt(p, W, H);
    else if (down.pan) {
      // the picture follows the hand: what was under the pointer stays under it
      const r = target.getBoundingClientRect();
      const k = down.pan.k, fit = Math.min(r.width / W, r.height / H);
      setZoom({ k, x: down.pan.x - (e.clientX - down.x) / (W * fit * k), y: down.pan.y - (e.clientY - down.y) / (H * fit * k) });
    }
  });
  const up = (e) => {
    if (!S || !down) { down = null; return; }
    const d = down;
    down = null;
    if (S.stroke) {
      const list = S.ink.get(S.at) || [];
      list.push(S.stroke);
      S.ink.set(S.at, list);
      S.stroke = null;
      drawInk();
      return;
    }
    if (e.type === 'pointercancel' || d.moved || S.tool === 'eraser') return;
    if (S.zoomPick) { setZoom({ k: 2, x: d.p.x, y: d.p.y }); return; }
    if (S.tool === 'pen' || S.tool === 'hl') return;
    if (d.link) { let link = null; try { link = JSON.parse(d.link.dataset.link); } catch { link = null; } if (link) { follow(link); return; } }
    if (S.zoom) return;
    const slide = S.at ? S.doc.deck.slides[S.at] : null;
    if (!slide || !slide.transition || slide.transition.click !== false) next();
  };
  target.addEventListener('pointerup', up);
  target.addEventListener('pointercancel', up);
  target.addEventListener('pointerleave', () => { if (S && S.tool === 'laser' && !down) setLaser(null); });
  target.addEventListener('wheel', (e) => {
    if (!S || e.ctrlKey || e.target.closest('.show-list')) return;
    e.preventDefault();
    const now = performance.now();
    if (now - (S.wheelAt || 0) < 350 || Math.abs(e.deltaY) < 4) return;
    S.wheelAt = now;
    if (e.deltaY > 0) next(); else previous();
  }, { passive: false });
  target.addEventListener('contextmenu', (e) => { e.preventDefault(); if (S) toggleList(); });
}

// the pointer and the bar go away when the mouse rests, and come back when it moves
function wake() {
  if (!S) return;
  const root = S.audience.root;
  root.classList.remove('nocursor');
  clearTimeout(S.idle);
  S.idle = setTimeout(() => { if (S && !S.list) root.classList.add('nocursor'); }, 2600);
}

// ---- keys -----------------------------------------------------------------------------------------------
function onKey(e) {
  if (!S || e.defaultPrevented || e.isComposing) return;
  const k = e.key, low = k.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  const done = () => { e.preventDefault(); e.stopPropagation(); };
  if (S.list) { if (k === 'Escape' || low === 'g') { done(); toggleList(false); } return; }
  if (S.blank && !mod) { done(); setBlank(S.blank); return; }
  if (mod) {
    const tool = { p: 'pen', i: 'hl', l: 'laser', e: 'eraser' }[low];
    if (tool) { done(); if (S.tool !== tool) setTool(tool); } else if (low === 'a') { done(); if (S.tool !== 'none') setTool(S.tool); }
    return;
  }
  if (e.altKey) return;
  if (/^[0-9]$/.test(k)) { done(); S.typed = (S.typed + k).slice(-4); drawJump(); return; }
  const typed = S.typed;
  if (typed) { S.typed = ''; drawJump(); }
  if (k === 'Enter') {
    done();
    if (typed) { const id = S.doc.deck.order[Number(typed) - 1]; if (id) goTo(id); else flash(`There is no slide ${Number(typed)}.`); } else next();
  } else if (k === ' ' || low === 'n' || k === 'PageDown' || k === 'ArrowRight' || k === 'ArrowDown') { done(); next(); }
  else if (low === 'p' || k === 'PageUp' || k === 'ArrowLeft' || k === 'ArrowUp' || k === 'Backspace') { done(); previous(); }
  else if (k === 'Home') { done(); goTo(S.doc.deck.order.find(shown) || S.doc.deck.order[0]); }
  else if (k === 'End') { done(); goTo([...S.doc.deck.order].reverse().find(shown) || S.at); }
  else if (low === 'b' || k === '.') { done(); setBlank('black'); }
  else if (low === 'w' || k === ',') { done(); setBlank('white'); }
  else if (low === 'e') { done(); if (S.at && (S.ink.get(S.at) || []).length) { S.ink.delete(S.at); drawInk(); } }
  else if (low === 'h') { done(); next({ hidden: true }); }
  else if (low === 's') { done(); S.paused = !S.paused; if (S.paused) clearTimeout(S.auto); flash(S.paused ? 'Slides no longer move on by themselves.' : 'Slides move on by themselves again.'); if (!S.paused && S.at) show(S.at, { play: false }); }
  else if (low === 'g') { done(); toggleList(); }
  else if (k === '+' || k === '=') { done(); setZoom(S.zoom ? { ...S.zoom, k: S.zoom.k + 1 } : { k: 2, x: 0.5, y: 0.5 }); }
  else if (k === '-') { done(); if (S.zoom) setZoom({ ...S.zoom, k: S.zoom.k - 1 }); }
  else if (k === 'Escape') {
    done();
    if (S.zoomPick) { S.zoomPick = false; drawBar(); } else if (S.tool !== 'none') setTool(S.tool); else if (S.zoom) setZoom(null); else stop();
  }
}
function drawJump() {
  const root = S.pv ? S.pv.root : S.audience.root;
  let el = root.querySelector('.show-jump');
  if (!S.typed && !S.flash) { if (el) el.remove(); return; }
  if (!el) { el = h('div', { class: 'show-jump', role: 'status' }); root.append(el); }
  el.textContent = S.typed ? `Go to slide ${Number(S.typed)}: press Enter` : S.flash;
  clearTimeout(S.jumpTimer);
  S.jumpTimer = setTimeout(() => { if (S) { S.typed = ''; S.flash = ''; drawJump(); } }, 2500);
}
function flash(text) { S.flash = text; drawJump(); }

// ---- the list of slides to jump to ------------------------------------------------------------------------
function toggleList(open = !S.list) {
  const root = S.pv ? S.pv.root : S.audience.root;
  if (S.list) { S.list.remove(); S.list = null; }
  if (!open) { wake(); return; }
  const deck = S.doc.deck;
  const list = h('div', { class: 'show-list', role: 'listbox', 'aria-label': 'Go to a slide' }, deck.order.map((id, i) => h('button', {
    type: 'button', class: `${id === S.at ? 'on' : ''}${deck.slides[id].hidden ? ' hid' : ''}`, dataset: { slide: id },
    onclick: () => { toggleList(false); goTo(id); },
  }, h('b', {}, String(i + 1)), h('span', {}, titleOf(deck.slides[id]) || 'Slide without a title', deck.slides[id].hidden ? ' (hidden)' : ''))));
  root.append(list);
  S.list = list;
  root.classList.remove('nocursor');
  const cur = list.querySelector('.on');
  if (cur) { cur.scrollIntoView({ block: 'center' }); cur.focus({ preventScroll: true }); }
}

// ---- the bar of the show (when there is no presenter view) ---------------------------------------------------
const TOOL_BUTTONS = [
  ['none', 'cursor', 'Arrow (Ctrl+A)'], ['laser', 'laser', 'Laser pointer (Ctrl+L)'], ['pen', 'pen', 'Pen (Ctrl+P)'],
  ['hl', 'marker', 'Highlighter (Ctrl+I)'], ['eraser', 'eraser', 'Rub out pen marks (Ctrl+E). E removes all of them from this slide'],
];
const btn = (name, title, fn, on = false, extra = {}) => { const b = h('button', { type: 'button', title, 'aria-label': title, class: on ? 'on' : '', onclick: (e) => { e.stopPropagation(); fn(); }, ...extra }); b.innerHTML = icon(name); return b; };
function toolButtons() {
  const out = TOOL_BUTTONS.map(([tool, ic, title]) => btn(ic, title, () => { if (tool === 'none') { if (S.tool !== 'none') setTool(S.tool); } else setTool(tool); }, S.tool === tool, { dataset: { tool } }));
  if (S.tool === 'pen' || S.tool === 'hl') {
    const colors = S.tool === 'pen' ? PENS : MARKERS, key = S.tool === 'pen' ? 'penColor' : 'hlColor';
    out.push(...colors.map((c) => h('button', { type: 'button', class: `dot${S[key] === c ? ' on' : ''}`, title: 'Colour', 'aria-label': `Colour ${c}`, dataset: { color: c }, onclick: (e) => { e.stopPropagation(); S[key] = c; drawBar(); } }, h('i', { style: { background: c } }))));
  }
  return out;
}
function position() {
  const order = S.doc.deck.order;
  return S.at ? `${order.indexOf(S.at) + 1} / ${order.length}` : 'End';
}
function drawBar() {
  if (!S) return;
  const root = S.audience.root;
  root.style.cursor = S.zoomPick ? 'zoom-in' : CURSORS[S.tool] || (S.zoom ? 'grab' : '');
  if (S.pv) { S.pv.drawTools(); return; }
  let bar = root.querySelector('.show-bar');
  if (!bar) { bar = h('div', { class: 'show-bar', role: 'toolbar', 'aria-label': 'The show' }); root.append(bar); }
  bar.replaceChildren(
    btn('prev', 'Back (Left arrow)', previous), h('span', { class: 'n' }, position()), btn('next', 'On (Right arrow, Space or a click)', next),
    ...toolButtons(),
    btn('blackscreen', 'Black screen (B). W makes it white', () => setBlank('black'), S.blank === 'black'),
    btn('zoomin', 'Look closer: click here, then on the part of the slide (Escape goes back)', () => { if (S.zoom) setZoom(null); else { S.zoomPick = !S.zoomPick; S.tool = 'none'; setLaser(null); drawBar(); } }, !!S.zoom || S.zoomPick),
    btn('slides', 'Go to a slide (G, or type its number and press Enter)', () => toggleList()),
    btn('exit', 'End the show (Escape)', stop));
  bar.classList.toggle('keep', S.tool !== 'none' || S.zoomPick);
}

// ---- the presenter view -----------------------------------------------------------------------------------
const two = (n) => String(n).padStart(2, '0');
const clockText = (ms) => { const s = Math.floor(ms / 1000); return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`; };
class PresenterView {
  constructor(host) {
    const { W, H } = sizeOf(S.doc.deck);
    this.W = W; this.H = H;
    this.clock = h('span', { class: 'clock', title: 'The time now' });
    this.timer = h('span', { class: 'timer', title: 'Time since the show began' });
    this.tools = h('span', { class: 'tools' });
    this.pause = h('button', { type: 'button', onclick: () => { const now = Date.now(); if (S.pausedAt) { S.started += now - S.pausedAt; S.pausedAt = 0; } else S.pausedAt = now; this.tick(); } });
    this.label = h('span', { class: 'lab' });
    this.pic = h('div', { class: 'pic' });
    this.ink = h('div', { class: 'show-inkbox' });
    this.laser = h('div', { class: 'show-laser', hidden: true });
    this.curFit = h('div', { class: 'fit' }, this.pic, this.ink, this.laser);
    this.curFrame = h('div', { class: 'frame' }, this.curFit);
    this.nextFit = h('div', { class: 'fit' });
    this.nextFrame = h('div', { class: 'frame' }, this.nextFit);
    this.notes = h('div', { class: 'notes', tabIndex: 0 });
    this.count = h('span', { class: 'n' });
    const size = (by) => { app.settings.showNotesSize = clamp((app.settings.showNotesSize || 18) + by, 12, 40); this.notes.style.setProperty('--notes-size', `${app.settings.showNotesSize}px`); };
    const text = (label, title, fn) => h('button', { type: 'button', title, onclick: fn }, label);
    this.root = h('div', { class: 'pv', tabIndex: 0 },
      h('div', { class: 'top' }, this.clock, this.timer, this.pause, text('Start again', 'Set the timer back to zero', () => { S.started = Date.now(); S.pausedAt = S.pausedAt ? S.started : 0; this.tick(); }),
        h('span', { class: 'grow' }), this.tools, text('End the show', 'End the show (Escape)', stop)),
      h('div', { class: 'cur' }, this.label, this.curFrame),
      h('div', { class: 'side' },
        h('div', { class: 'next' }, h('span', { class: 'lab' }, 'Next'), this.nextFrame),
        h('div', { class: 'noteshead' }, h('span', { class: 'lab' }, 'Notes'), h('span', { class: 'grow' }), text('A−', 'Smaller notes', () => size(-2)), text('A+', 'Larger notes', () => size(2))),
        this.notes),
      h('div', { class: 'foot' }, text('Back', 'Back (Left arrow)', previous), this.count, text('Next', 'On (Right arrow or Space)', () => next()), text('Slides', 'Go to a slide (G)', () => toggleList()),
        h('span', { class: 'grow' }), h('span', { class: 'hint' }, S.oneScreen ? 'This computer has one screen: the show is in its own window.' : 'The show is on the other screen.')));
    host.append(this.root);
    size(0);
    wirePointer(this.curFit, (e) => { const r = this.curFit.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; }, W, H);
    this.watch = new ResizeObserver(() => this.fit());
    this.watch.observe(this.curFrame); this.watch.observe(this.nextFrame);
    this.ticker = setInterval(() => this.tick(), 250);
    this.tick();
    this.drawTools();
  }
  tick() {
    if (!S) return;
    const d = new Date();
    this.clock.textContent = `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
    this.timer.textContent = clockText((S.pausedAt || Date.now()) - S.started);
    this.pause.textContent = S.pausedAt ? 'Go on' : 'Pause';
    this.pause.title = S.pausedAt ? 'Let the timer run again' : 'Hold the timer';
  }
  fit() {
    for (const [frame, box] of [[this.curFrame, this.curFit], [this.nextFrame, this.nextFit]]) {
      const w = frame.clientWidth, hh = frame.clientHeight;
      if (!w || !hh) continue;
      const k = Math.min(w / this.W, hh / this.H);
      box.style.width = `${this.W * k}px`; box.style.height = `${this.H * k}px`;
    }
  }
  update() {
    const deck = S.doc.deck;
    this.pic.innerHTML = S.at ? pictureOf(S.doc, S.at) : '';
    this.pic.classList.toggle('endnote', !S.at);
    if (!S.at) this.pic.textContent = 'End of the show';
    const after = S.at ? neighbour(1) : null;
    this.nextFit.innerHTML = after ? pictureOf(S.doc, after) : '';
    this.nextFit.classList.toggle('endnote', !after);
    if (!after) this.nextFit.textContent = S.at ? 'End of the show' : '';
    this.notes.textContent = S.at ? plainText(deck.slides[S.at].notes).trim() : '';
    this.notes.scrollTop = 0;
    this.label.textContent = S.at ? `Slide ${deck.order.indexOf(S.at) + 1} of ${deck.order.length}${deck.slides[S.at].hidden ? ' (hidden)' : ''}` : 'End of the show';
    this.count.textContent = position();
    this.drawInk();
    this.fit();
  }
  drawTools() {
    this.tools.replaceChildren(...toolButtons(),
      btn('blackscreen', 'Black screen (B). W makes it white', () => setBlank('black'), S.blank === 'black'),
      btn('zoomin', 'Look closer: click here, then on the part of the slide (Escape goes back)', () => { if (S.zoom) setZoom(null); else { S.zoomPick = !S.zoomPick; S.tool = 'none'; setLaser(null); drawBar(); } }, !!S.zoom || S.zoomPick));
    this.curFit.style.cursor = S.zoomPick ? 'zoom-in' : CURSORS[S.tool] || '';
  }
  drawInk() { this.ink.innerHTML = `<svg class="show-ink" viewBox="0 0 ${this.W} ${this.H}">${inkSvg(this.W)}</svg>`; }
  setLaser(p) { this.laser.hidden = !p; if (p) { this.laser.style.left = `${p.x * 100}%`; this.laser.style.top = `${p.y * 100}%`; } }
  destroy() { clearInterval(this.ticker); this.watch.disconnect(); this.root.remove(); }
}

// ---- starting and ending ------------------------------------------------------------------------------------
async function openAudienceWindow(displays) {
  const other = displays.find((d) => !d.here) || null;
  const url = `show.html?display=${other ? encodeURIComponent(other.id) : ''}&full=${other ? 1 : 0}`;
  let win = null;
  try { win = window.open(url, 'insys-show', other ? '' : 'popup,width=960,height=540'); } catch { win = null; }
  if (!win) return null;
  // the window is ready when its own page (not the empty one it starts with) has loaded
  const t0 = performance.now();
  for (;;) {
    let ready = false;
    try { ready = /show\.html$/.test(win.location.pathname) && win.document.readyState === 'complete' && !!win.document.body; } catch { ready = false; }
    if (ready) break;
    if (win.closed || performance.now() - t0 > 6000) { try { win.close(); } catch { /* gone */ } return null; }
    await new Promise((r) => setTimeout(r, 30));
  }
  installTextCss(win.document);
  await initFonts(win.document);
  return { win, other };
}

/**
 * Start the show. `from`: "first" or "here"; `windowed`: inside this window, not full screen;
 * `presenter`: the presenter view here and the slides on the other screen (or, on a computer
 * with one screen, in a window of their own).
 */
export async function start({ from = 'first', windowed = false, presenter = false } = {}) {
  const doc = app.doc;
  if (!doc || S || app.starting) return false;
  const deck = doc.deck;
  if (!deck.order.length) { toast('There are no slides to show yet.'); return false; }
  stopEdit();
  let first = from === 'here' && doc.view.mode !== 'master' && deck.slides[doc.view.slideId] ? doc.view.slideId : deck.order.find((id) => !deck.slides[id].hidden);
  if (!first) { toast('Every slide is hidden. Show at least one of them first.'); return false; }
  app.starting = true;
  try {
    const layer = $('showLayer');
    let audienceWin = null, oneScreen = false;
    if (presenter) {
      let displays = [];
      try { displays = native ? await native.displays() : []; } catch { displays = []; }
      const res = await openAudienceWindow(displays);
      if (!res) { toast('The window for the audience could not be opened, so the show starts here.', { error: true }); presenter = false; }
      else { audienceWin = res.win; oneScreen = !res.other; }
    }
    if (app.doc !== doc || !deck.slides[first]) { if (audienceWin) audienceWin.close(); return false; }
    await ensureFonts([...deckFonts(deck)], 2500, audienceWin ? audienceWin.document : document);
    S = {
      doc, at: null, now: new Date(), tool: 'none', penColor: PENS[0], hlColor: MARKERS[0], ink: new Map(), stroke: null, blank: null, zoom: null, zoomPick: false,
      typed: '', flash: '', list: null, paused: false, started: Date.now(), pausedAt: 0, win: audienceWin, oneScreen, windowed, pv: null, audience: null, full: null, wasFull: false, off: [],
    };
    app.show = S;
    layer.replaceChildren();
    layer.hidden = false;
    document.body.classList.add('showing');
    const listen = (target, name, fn, opts) => { target.addEventListener(name, fn, opts); S.off.push(() => target.removeEventListener(name, fn, opts)); };
    listen(window, 'keydown', onKey, true);
    if (audienceWin) {
      S.audience = new Surface(audienceWin.document.body);
      S.pv = new PresenterView(layer);
      listen(audienceWin, 'keydown', onKey, true);
      listen(audienceWin, 'pagehide', () => { if (S && S.win === audienceWin) { S.win = null; stop(); } });
      if (!oneScreen && native) { S.full = 'native'; S.wasFull = !!(await native.setFullScreen(true)); }
      S.pv.root.focus({ preventScroll: true });
    } else {
      S.audience = new Surface(layer);
      if (!windowed) {
        if (native) { S.full = 'native'; S.wasFull = !!(await native.setFullScreen(true)); }
        else if (layer.requestFullscreen) {
          try { await layer.requestFullscreen(); S.full = 'web'; } catch { S.full = null; }
          listen(document, 'fullscreenchange', () => { if (S && S.full === 'web' && !document.fullscreenElement) stop(); });
        }
      }
      S.audience.root.focus({ preventScroll: true });
    }
    const a = S.audience;
    wirePointer(a.root, (e) => a.point(e), a.W, a.H);
    wake();
    refresh();
    await show(first);
    return true;
  } catch (err) {
    console.error(err);
    stop();
    toast('The show could not start.', { error: true });
    return false;
  } finally { app.starting = false; }
}

export function stop() {
  if (!S) return;
  const s = S;
  S = null;
  app.show = null;
  clearTimeout(s.auto); clearTimeout(s.idle); clearTimeout(s.jumpTimer);
  for (const off of s.off) { try { off(); } catch { /* the window is gone */ } }
  try { if (s.audience) s.audience.destroy(); } catch { /* the window is gone */ }
  if (s.pv) s.pv.destroy();
  if (s.win && !s.win.closed) { try { s.win.close(); } catch { /* gone */ } }
  const layer = $('showLayer');
  layer.hidden = true;
  layer.replaceChildren();
  document.body.classList.remove('showing');
  if (s.full === 'native' && native && !s.wasFull) native.setFullScreen(false);
  else if (s.full === 'web' && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  // the editor opens the slide the show ended on
  const end = s.at || s.last;
  if (app.doc === s.doc && end && s.doc.deck.slides[end] && s.doc.view.mode !== 'master' && app.goToSlide) app.goToSlide(end);
  refresh();
  const vp = $('viewport');
  if (vp) vp.focus({ preventScroll: true });
}

// ---- a small picture of a transition, for the dialog that chooses one ----------------------------------------
export function previewTransition(box, doc, slideId, t) {
  const deck = doc.deck, { W, H } = sizeOf(deck);
  let stage = box.querySelector('.show-stage');
  if (!stage) {
    const w = 300;
    stage = h('div', { class: 'show-stage', style: { position: 'relative', left: 'auto', top: 'auto', width: `${w}px`, height: `${Math.round((w * H) / W)}px` } });
    box.replaceChildren(stage);
  }
  for (const a of stage.getAnimations({ subtree: true })) a.cancel();
  const i = deck.order.indexOf(slideId);
  const old = h('div', { class: 'show-layer' });
  if (i > 0) old.innerHTML = slideSvg(deck, deck.slides[deck.order[i - 1]], { url: (m) => mediaUrl(doc, m), id: `sp${++uid}`, ratio: lineRatio, number: slideNo(deck, deck.order[i - 1]) });
  else old.style.background = '#8a8d93';
  const neu = h('div', { class: 'show-layer' });
  neu.innerHTML = slideSvg(deck, deck.slides[slideId], { url: (m) => mediaUrl(doc, m), id: `sp${++uid}`, ratio: lineRatio, number: slideNo(deck, slideId) });
  stage.replaceChildren(old, neu);
  const run = (stage.dataset.run = String(++uid));
  return new Promise((resolve) => setTimeout(resolve, 250)).then(() => (stage.dataset.run === run && stage.isConnected ? playTransition(old, neu, t).then(() => { if (stage.dataset.run === run) old.remove(); }) : null));
}
