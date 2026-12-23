// Text of a shape as HTML. The same markup and the same CSS (text.css) are used wherever a
// slide is drawn: in the editor, in the slide list, in the show and in exports, and the text
// editor produces it too, so text never jumps when a box is opened for typing.
//
// Sizes are CSS pixels at 96 to the inch: a slide 13.333 inches wide is 1280 px wide.
import { levelDefaults, bodyPropsOf, markers, fontName, colorCtx, promptFor } from '../core/model.js';
import { resolveColor, css as cssOf, EMU_PX } from '../core/units.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => esc(s).replace(/"/g, '&quot;');
const n = (v) => Math.round(v * 1000) / 1000;
export const ptPx = (pt) => (pt * 96) / 72;

// Fonts that stand in for the usual Office fonts when those are not on the computer: the ones
// with the same letter widths first (they ship inside the app), then the nearest in look.
const STAND_INS = {
  calibri: 'Carlito', 'calibri light': 'Carlito', aptos: 'Carlito', 'aptos display': 'Carlito', arial: 'Arimo', helvetica: 'Arimo', 'helvetica neue': 'Arimo', 'arial narrow': 'Arimo',
  'times new roman': 'Tinos', times: 'Tinos', georgia: 'Tinos', cambria: 'Caladea', 'courier new': 'Cousine', courier: 'Cousine', consolas: 'Source Code Pro',
  'segoe ui': 'Open Sans', tahoma: 'Open Sans', verdana: 'Open Sans', 'trebuchet ms': 'Open Sans', 'century gothic': 'Montserrat', 'gill sans mt': 'Lato', corbel: 'Lato', candara: 'Lato',
  garamond: 'EB Garamond', 'book antiqua': 'EB Garamond', 'palatino linotype': 'EB Garamond', impact: 'Oswald', 'franklin gothic medium': 'Oswald', 'comic sans ms': 'Caveat',
};
const SERIF = /times|georgia|cambria|garamond|serif|tinos|caladea|merriweather|playfair|lora|antiqua|palatino|bodoni|didot|baskerville/i;
const MONO = /courier|consolas|mono|cousine|code/i;
/** A font name as a CSS font-family list that ends in something every computer has. */
export function fontStack(name) {
  const clean = String(name || 'Arial').replace(/["\\]/g, '');
  const stand = STAND_INS[clean.toLowerCase()];
  const generic = MONO.test(clean) ? 'monospace' : SERIF.test(clean) && !/sans/i.test(clean) ? 'serif' : 'sans-serif';
  return `"${clean}"${stand ? `,"${stand}"` : ''},${generic === 'sans-serif' ? '"Arimo",' : generic === 'serif' ? '"Tinos",' : '"Cousine",'}${generic}`;
}
const UNDERLINE = { dbl: 'double', dotted: 'dotted', dottedHeavy: 'dotted', dash: 'dashed', dashHeavy: 'dashed', dashLong: 'dashed', dashLongHeavy: 'dashed', dotDash: 'dashed', dotDashHeavy: 'dashed', dotDotDash: 'dashed', dotDotDashHeavy: 'dashed', wavy: 'wavy', wavyHeavy: 'wavy', wavyDbl: 'wavy' };

/**
 * What the drawing of text needs to know about its surroundings:
 * color(c) gives a CSS colour, font(face) the name of a font, ratio(name) how tall a line of
 * that font is for a size of 1 (1.2 when nobody measured it).
 */
export function textEnv(deck, container, { ratio = null } = {}) {
  const ctx = colorCtx(deck, container);
  return {
    deck, container,
    color: (c, ph = null) => cssOf(resolveColor(c, ph ? { ...ctx, ph } : ctx)),
    font: (face) => fontName(deck, container, face),
    ratio: ratio || (() => 1.2),
  };
}
function fillCss(fill, env) {
  if (!fill) return null;
  if (fill.t === 'solid') return env.color(fill.c);
  if (fill.t === 'grad' && fill.stops && fill.stops.length) return env.color(fill.stops[0].c);
  if (fill.t === 'none') return 'transparent';
  return null;
}
/** The CSS a run's own settings ask for. `whole` is true for the settings a paragraph starts from, which name everything. */
export function runCss(rp, env) {
  if (!rp) return '';
  let s = '';
  if (rp.font != null) s += `font-family:${fontStack(env.font(rp.font))};`;
  const small = rp.base ? 0.67 : 1;
  if (rp.sz != null) s += `font-size:calc(var(--fs,1)*${n(ptPx(rp.sz) * small)}px);`; else if (rp.base) s += 'font-size:67%;';
  if (rp.b != null) s += `font-weight:${rp.b ? 700 : 400};`;
  if (rp.i != null) s += `font-style:${rp.i ? 'italic' : 'normal'};`;
  const under = rp.u != null && rp.u !== 'none', strike = rp.strike != null && rp.strike !== 'noStrike';
  if (rp.u != null || rp.strike != null || rp.link) {
    const lines = [under || rp.link ? 'underline' : '', strike ? 'line-through' : ''].filter(Boolean).join(' ') || 'none';
    s += `text-decoration-line:${lines};`;
    if (under && UNDERLINE[rp.u]) s += `text-decoration-style:${UNDERLINE[rp.u]};`;
    if (strike && rp.strike === 'dblStrike') s += 'text-decoration-style:double;';
  }
  const color = rp.link ? env.color({ t: 'scheme', v: 'hlink' }) : fillCss(rp.fill, env);
  if (color) s += `color:${color};`;
  if (rp.hl) s += `background-color:${env.color(rp.hl)};`;
  if (rp.spc != null) s += `letter-spacing:${n(ptPx(rp.spc))}px;`;
  if (rp.cap != null) s += rp.cap === 'all' ? 'text-transform:uppercase;font-variant:normal;' : rp.cap === 'small' ? 'font-variant:small-caps;text-transform:none;' : 'text-transform:none;font-variant:normal;';
  if (rp.base) s += `vertical-align:${n(rp.base)}%;line-height:0;`;
  return s;
}
const ALIGN = { l: 'left', ctr: 'center', r: 'right', just: 'justify', justLow: 'justify', dist: 'justify', thaiDist: 'justify' };
/**
 * How every paragraph of a text is drawn: [{ style, bullet, rp }] where `style` is the CSS of
 * the paragraph, `bullet` the marker in front of it (or null) and `rp` the settings its runs start from.
 */
export function paragraphLooks(deck, container, shape, body, env, { cell = null, red = 0 } = {}) {
  const eff = body.paras.map((p) => {
    const base = levelDefaults(deck, container, shape, p.pr.lvl || 0, cell);
    return { pr: { ...base.pr, ...p.pr }, rp: { ...base.rp, ...(p.def || {}) } };
  });
  const marks = markers(body, (i) => eff[i].pr);
  return body.paras.map((p, i) => {
    const { pr, rp } = eff[i];
    const face = env.font(rp.font);
    const size = ptPx(rp.sz || 18);
    let s = runCss({ ...rp, font: rp.font ?? '+mn-lt', sz: rp.sz || 18, b: !!rp.b, i: !!rp.i }, env);
    s += `text-align:${ALIGN[pr.algn] || 'left'};`;
    if (pr.algn === 'dist') s += 'text-align-last:justify;';
    if (pr.marL) s += `padding-left:${n(pr.marL / EMU_PX)}px;`;
    if (pr.marR) s += `padding-right:${n(pr.marR / EMU_PX)}px;`;
    if (pr.indent) s += `text-indent:${n(pr.indent / EMU_PX)}px;`;
    const squeeze = 1 - (red || 0);
    if (pr.lnSpc && pr.lnSpc.pts != null) s += `line-height:${n(ptPx(pr.lnSpc.pts))}px;`;
    else s += `line-height:${n(env.ratio(face) * ((pr.lnSpc && pr.lnSpc.pct != null ? pr.lnSpc.pct : 100000) / 100000) * squeeze)};`;
    const space = (v) => (v ? (v.pts != null ? ptPx(v.pts) : (v.pct / 100000) * size * 1.2) * squeeze : 0);
    const before = i > 0 ? space(pr.spcBef) : 0, after = i < body.paras.length - 1 ? space(pr.spcAft) : 0;
    if (before) s += `margin-top:calc(var(--fs,1)*${n(before)}px);`;
    if (after) s += `margin-bottom:calc(var(--fs,1)*${n(after)}px);`;
    if (pr.rtl) s += 'direction:rtl;';
    if (pr.defTab) s += `tab-size:${n(pr.defTab / EMU_PX)}px;`;
    let bullet = null;
    const m = marks[i];
    if (m) {
      // the marker takes the colour of the first run unless the list says another
      const first = (p.runs.find((r) => r.t === 'r' || r.t === 'fld') || {}).rp || p.end || {};
      const colour = pr.buClr && pr.buClr !== 'tx' ? env.color(pr.buClr) : fillCss(first.fill, env) || fillCss(rp.fill, env) || 'currentColor';
      const firstPx = first.sz ? ptPx(first.sz) : size;
      const bsz = pr.buSz && pr.buSz !== 'tx' && pr.buSz.pts != null ? `calc(var(--fs,1)*${n(ptPx(pr.buSz.pts))}px)` : `calc(var(--fs,1)*${n(firstPx * (pr.buSz && pr.buSz !== 'tx' && pr.buSz.pct != null ? pr.buSz.pct / 100000 : 1))}px)`;
      const bfont = !m.auto && pr.buFont && pr.buFont !== 'tx' ? fontStack(pr.buFont.face) : 'inherit';
      bullet = { text: m.text, vars: `--bc:${colour};--bs:${bsz};--bf:${bfont};--bw:${n(Math.max(0, -(pr.indent || 0)) / EMU_PX)}px;` };
    }
    return { style: s, bullet, rp, pr };
  });
}
function runHtml(r, env, ctx) {
  if (r.t === 'br') return '<br/>';
  if (r.t === 'x') return '';
  let text = r.text || '';
  if (r.t === 'fld') {
    if (r.type === 'slidenum' && ctx.number != null) text = String(ctx.number);
    else if (/^datetime/.test(r.type || '') && ctx.now) text = formatDate(ctx.now, r.type);
  }
  if (!text) return '';
  const style = runCss(r.rp, env);
  const link = r.rp && r.rp.link ? ` data-link="${escAttr(JSON.stringify(r.rp.link))}"` : '';
  return `<span${style ? ` style="${escAttr(style)}"` : ''}${link}>${esc(text)}</span>`;
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** A date the way a date field of the file format asks for (the common kinds; the rest as day month year). */
export function formatDate(d, type) {
  const two = (v) => String(v).padStart(2, '0');
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  switch (type) {
    case 'datetime1': return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`;
    case 'datetime5': return `${two(d.getDate())}-${MONTHS[d.getMonth()].slice(0, 3)}-${String(d.getFullYear()).slice(2)}`;
    case 'datetime6': return `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
    case 'datetime7': return `${MONTHS[d.getMonth()].slice(0, 3)}-${String(d.getFullYear()).slice(2)}`;
    case 'datetime8': return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${time}`;
    case 'datetime10': case 'datetime12': return time;
    case 'datetime11': case 'datetime13': return `${time}:${two(d.getSeconds())}`;
    default: return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }
}
/** The paragraphs of a text as HTML. */
export function parasHtml(deck, container, shape, body, env, opts = {}) {
  const looks = paragraphLooks(deck, container, shape, body, env, opts);
  return body.paras.map((p, i) => {
    const look = looks[i];
    const inner = p.runs.map((r) => runHtml(r, env, opts)).join('');
    const empty = !inner;
    // an empty paragraph is as tall as the text that would be typed into it (the text editor draws it the same way)
    const end = empty ? runCss(p.end, env) : '';
    const bu = look.bullet && (!empty || opts.bulletsOnEmpty) ? ` data-bu="${escAttr(look.bullet.text)}"` : '';
    return `<p class="sl-p"${bu} style="${escAttr(look.style + end + (look.bullet ? look.bullet.vars : ''))}">${empty ? '<br/>' : inner}</p>`;
  }).join('');
}
/**
 * The whole text of a shape as one HTML element for a box of w x h pixels (the place the
 * shape's outline leaves for text). Returns '' when there is nothing to draw.
 *   opts.prompt   show "Click to add text" in an empty placeholder
 *   opts.cell     a table cell's defaults: { props, pr, rp }
 */
/**
 * The box a text sits in, for a place of w x h pixels: { cls, style, flowStyle, props, scale, red }.
 * The text editor builds the same two elements from it that bodyHtml writes.
 */
export function bodyShell(deck, container, shape, body, w, h, opts = {}) {
  const props = opts.cell ? { wrap: true, anchor: 't', lIns: 91440, tIns: 45720, rIns: 91440, bIns: 45720, autofit: 'none', vert: 'horz', cols: 1, ...(opts.cell.props || {}) } : bodyPropsOf(deck, container, shape);
  // opts.fit tries another shrink than the one stored (measuring, to find the one that fits)
  const scale = opts.fit ? opts.fit.scale : props.autofit === 'norm' && props.fontScale ? props.fontScale : 1;
  const red = opts.fit ? opts.fit.red : props.autofit === 'norm' && props.lnSpcRed ? props.lnSpcRed : 0;
  const pad = `${n((props.tIns ?? 45720) / EMU_PX)}px ${n((props.rIns ?? 91440) / EMU_PX)}px ${n((props.bIns ?? 45720) / EMU_PX)}px ${n((props.lIns ?? 91440) / EMU_PX)}px`;
  const anchor = props.anchor === 'ctr' ? 'ctr' : props.anchor === 'b' ? 'b' : 't';
  const vert = props.vert && props.vert !== 'horz' ? props.vert : null;
  // text turned on its side is laid out in a box of h x w and turned as a whole
  const bw = vert && vert !== 'wordArtVert' ? h : w, bh = vert && vert !== 'wordArtVert' ? w : h;
  let turn = '';
  if (vert === 'vert' || vert === 'eaVert' || vert === 'mongolianVert') turn = `transform-origin:0 0;transform:translate(${n(w)}px,0) rotate(90deg);`;
  else if (vert === 'vert270') turn = `transform-origin:0 0;transform:translate(0,${n(h)}px) rotate(-90deg);`;
  else if (vert === 'wordArtVert' || vert === 'wordArtVertRtl') turn = 'writing-mode:vertical-rl;text-orientation:upright;';
  const first = body.paras[0] ? { ...levelDefaults(deck, container, shape, body.paras[0].pr.lvl || 0, opts.cell || null).pr, ...body.paras[0].pr }.algn : 'l';
  const nowrap = props.wrap === false;
  const cls = `sl-body sl-a-${anchor}${nowrap ? ` sl-nowrap sl-n-${first === 'ctr' ? 'c' : first === 'r' ? 'r' : 'l'}` : ''}${props.anchorCtr ? ' sl-ctr' : ''}`;
  const cols = props.cols > 1 && !opts.auto ? `column-count:${props.cols};column-gap:${n((props.colGap || 0) / EMU_PX)}px;column-fill:auto;height:100%;` : '';
  const size = opts.auto ? `width:${n(bw)}px;` : `width:${n(bw)}px;height:${n(bh)}px;`;
  return { cls, style: `--fs:${n(scale)};${size}padding:${pad};${opts.auto ? '' : turn}`, flowStyle: cols, props, scale, red };
}
/**
 * The whole text of a shape as one HTML element for a box of w x h pixels (the place the
 * shape's outline leaves for text). Returns '' when there is nothing to draw.
 *   opts.prompt   show "Click to add text" in an empty placeholder
 *   opts.cell     a table cell's defaults: { props, pr, rp }
 *   opts.auto     as tall as the text needs (table cells, and measuring)
 *   opts.hidden   keep the room the text takes but do not show it
 */
export function bodyHtml(deck, container, shape, body, w, h, env, opts = {}) {
  let dim = '';
  if (opts.hidden) dim = 'visibility:hidden;';
  if (opts.prompt) {
    body = { ...body, paras: [{ pr: { ...(body.paras[0] ? body.paras[0].pr : {}) }, runs: [{ t: 'r', text: opts.prompt, rp: {} }], end: {} }] };
    dim += 'opacity:.5;';
  }
  const shell = bodyShell(deck, container, shape, body, w, h, opts);
  const paras = parasHtml(deck, container, shape, body, env, { ...opts, red: shell.red, cell: opts.cell || null });
  return `<div xmlns="http://www.w3.org/1999/xhtml" class="${shell.cls}" style="${shell.style}${dim}"><div class="sl-flow"${shell.flowStyle ? ` style="${shell.flowStyle}"` : ''}>${paras}</div></div>`;
}
export { promptFor };
