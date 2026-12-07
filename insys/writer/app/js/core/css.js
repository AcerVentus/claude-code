// Turning formatting (paragraph and run properties) into CSS: for the page on screen,
// for the PDF, and for the HTML the app exports and copies. No DOM is needed here; the one
// thing that has to be measured on a real screen (how tall a font's lines are) is handed
// in through setLineRatio().
import { normColor, styleChain } from './model.js';

// Fonts that were drawn to stand in for well-known ones: same letter widths, so lines
// and pages break in the same places. The app ships the stand-ins.
const STAND_INS = {
  arial: 'Arimo', helvetica: 'Arimo', 'helvetica neue': 'Arimo', 'liberation sans': 'Arimo',
  'times new roman': 'Tinos', times: 'Tinos', 'liberation serif': 'Tinos',
  'courier new': 'Cousine', courier: 'Cousine', 'liberation mono': 'Cousine',
  calibri: 'Carlito', aptos: 'Carlito', 'aptos display': 'Carlito', 'calibri light': 'Carlito',
  cambria: 'Caladea', georgia: 'Tinos', garamond: 'EB Garamond', verdana: 'Open Sans', tahoma: 'Open Sans', 'segoe ui': 'Open Sans',
  'trebuchet ms': 'Lato', consolas: 'Source Code Pro', menlo: 'Source Code Pro', 'comic sans ms': 'Caveat',
};
const SERIF = /times|georgia|garamond|cambria|serif|book|palatino|baskerville|playfair|merriweather|lora|caladea|tinos|minion|didot|bodoni|charter|constantia/i;
const MONO = /courier|mono|consolas|code|menlo|cousine|terminal/i;
const HAND = /caveat|script|hand|comic/i;
export function fontKind(name) {
  if (MONO.test(name)) return 'monospace';
  if (HAND.test(name)) return 'cursive';
  if (SERIF.test(name) && !/sans/i.test(name)) return 'serif';
  return 'sans-serif';
}
const q = (name) => `"${String(name).replace(/["\\;{}<>]/g, '')}"`;
/** A CSS font-family list for a font name: the font itself, its stand-in, then a generic family. */
export function fontCss(name) {
  if (!name) return 'inherit';
  const alt = STAND_INS[String(name).toLowerCase()];
  return `${q(name)}, ${alt ? `${q(alt)}, ` : ''}${fontKind(name)}`;
}

// How tall one line of a font is, as a multiple of the font size ("single" line spacing).
// The screen module measures real fonts and fills this in; 1.15 is a fair guess until then.
const ratios = new Map();
let measure = null;
export function setLineMeasure(fn) { measure = fn; ratios.clear(); }
export function lineRatio(font) {
  const key = String(font || '').toLowerCase();
  if (ratios.has(key)) return ratios.get(key);
  let r = 1.15;
  if (measure) { try { r = measure(fontCss(font)) || 1.15; } catch { r = 1.15; } }
  ratios.set(key, r);
  return r;
}
export const forgetLineRatios = () => ratios.clear();

const n2 = (v) => Math.round(v * 100) / 100;
const BORDER_CSS = { single: 'solid', thick: 'solid', double: 'double', dotted: 'dotted', dashed: 'dashed', dashSmallGap: 'dashed', dotDash: 'dashed', wave: 'solid' };
export function borderCss(b) {
  if (!b || b.style === 'none' || b.style === 'nil' || !b.width) return 'none';
  const css = BORDER_CSS[b.style] || 'solid';
  const w = css === 'double' ? Math.max(b.width * 3, 2.25) : b.width;
  return `${n2(w)}pt ${css} ${normColor(b.color) || '#000000'}`;
}
const UNDERLINE = { single: 'solid', words: 'solid', double: 'double', thick: 'solid', dotted: 'dotted', dottedHeavy: 'dotted', dash: 'dashed', dashedHeavy: 'dashed', dashLong: 'dashed', dotDash: 'dashed', dotDotDash: 'dashed', wave: 'wavy', wavyHeavy: 'wavy', wavyDouble: 'wavy' };

/** CSS declarations for run properties, as a list of "prop: value" strings. */
export function rPrDecls(r, { vars = true } = {}) {
  const d = [];
  if (!r) return d;
  if (r.font) { d.push(`font-family: ${fontCss(r.font)}`); if (vars) d.push(`--lr: ${n2(lineRatio(r.font))}`); }
  if (r.size) d.push(`font-size: ${n2(r.size)}pt`);
  if (r.bold !== undefined) d.push(`font-weight: ${r.bold ? 'bold' : 'normal'}`);
  if (r.italic !== undefined) d.push(`font-style: ${r.italic ? 'italic' : 'normal'}`);
  const lines = [];
  if (r.underline && r.underline !== 'none') lines.push('underline');
  if (r.strike || r.dstrike) lines.push('line-through');
  if (lines.length) {
    d.push(`text-decoration-line: ${lines.join(' ')}`);
    const st = r.dstrike && !r.underline ? 'double' : UNDERLINE[r.underline] || 'solid';
    if (st !== 'solid') d.push(`text-decoration-style: ${st}`);
    if (r.underline === 'thick' || /Heavy$/.test(r.underline || '')) d.push('text-decoration-thickness: 0.12em');
    if (r.underlineColor && normColor(r.underlineColor)) d.push(`text-decoration-color: ${normColor(r.underlineColor)}`);
  } else if (r.underline === 'none') d.push('text-decoration-line: none');
  if (r.vert === 'sup') d.push('vertical-align: super', 'font-size: 0.65em', 'line-height: 0');
  else if (r.vert === 'sub') d.push('vertical-align: sub', 'font-size: 0.65em', 'line-height: 0');
  if (r.color && normColor(r.color)) d.push(`color: ${normColor(r.color)}`);
  const bg = r.highlight || r.shade;
  if (bg && normColor(bg)) d.push(`background-color: ${normColor(bg)}`);
  if (r.caps) d.push('text-transform: uppercase');
  else if (r.smallCaps) d.push('font-variant-caps: small-caps');
  if (r.spacing) d.push(`letter-spacing: ${n2(r.spacing)}pt`);
  return d;
}

/**
 * CSS declarations for paragraph properties. Space before a paragraph is padding, not
 * margin: Word adds the space after one paragraph to the space before the next, and
 * margins would merge into the larger of the two.
 */
export function pPrDecls(p) {
  const d = [];
  if (!p) return d;
  if (p.align) d.push(`text-align: ${p.align}`);
  if (p.indentLeft !== undefined) d.push(`margin-left: ${n2(p.indentLeft)}pt`);
  if (p.indentRight !== undefined) d.push(`margin-right: ${n2(p.indentRight)}pt`);
  if (p.indentFirst !== undefined) d.push(`text-indent: ${n2(p.indentFirst)}pt`);
  const boxed = !!(p.border && (p.border.top || p.border.bottom || p.border.left || p.border.right));
  if (p.spaceBefore !== undefined) d.push(boxed ? `margin-top: ${n2(p.spaceBefore)}pt` : `padding-top: ${n2(p.spaceBefore)}pt`);
  if (p.spaceAfter !== undefined) d.push(`margin-bottom: ${n2(p.spaceAfter)}pt`);
  if (p.line !== undefined) {
    const rule = p.lineRule || 'auto';
    if (rule === 'exact') d.push(`line-height: ${n2(p.line)}pt`);
    else if (rule === 'atLeast') d.push(`line-height: max(${n2(p.line)}pt, calc(1em * var(--lr)))`);
    else d.push(`--lm: ${n2(p.line)}`, 'line-height: calc(var(--lm) * var(--lr))');
  }
  if (p.keepNext !== undefined) d.push(`break-after: ${p.keepNext ? 'avoid' : 'auto'}`);
  if (p.keepLines !== undefined) d.push(`break-inside: ${p.keepLines ? 'avoid' : 'auto'}`);
  if (p.pageBreakBefore !== undefined) d.push(`break-before: ${p.pageBreakBefore ? 'var(--page-break, column)' : 'auto'}`);
  if (p.widowControl === false) d.push('orphans: 1', 'widows: 1');
  else if (p.widowControl === true) d.push('orphans: 2', 'widows: 2');
  if (p.border) {
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const b = p.border[side];
      if (!b) continue;
      d.push(`border-${side}: ${borderCss(b)}`);
      if (b.space) d.push(`padding-${side}: ${n2(b.space)}pt`);
    }
  }
  if (p.shading && normColor(p.shading)) d.push(`background-color: ${normColor(p.shading)}`);
  if (p.dir === 'rtl') d.push('direction: rtl');
  return d;
}
export const css = (decls) => decls.join('; ');

/** A class-name-safe form of a style id. */
export const cssId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.charCodeAt(0).toString(16)}`);

/**
 * The stylesheet for a document's styles. `scope` is the selector everything lives under.
 * Rules are ordered so that later sources win: document defaults, table styles, then
 * paragraph styles, then (in the page itself) direct formatting.
 */
export function buildStylesheet(docAttrs, scope = '.pmdoc') {
  const { styles, defaults, settings } = docAttrs;
  const out = [];
  const dr = defaults.rPr || {}, dp = defaults.pPr || {};
  const baseFont = dr.font || 'Arial';
  out.push(`${scope} { ${css([...rPrDecls({ font: baseFont, size: dr.size || 11, ...dr }), `--lm: ${dp.lineRule && dp.lineRule !== 'auto' ? 1 : n2(dp.line ?? 1)}`, `tab-size: ${n2((settings && settings.defaultTab) || 36)}pt`, `color: ${normColor(dr.color) || '#000000'}`, settings && settings.hyphenate ? 'hyphens: auto' : 'hyphens: manual'])} }`);
  out.push(`:where(${scope}) p { margin: 0; padding: 0; line-height: calc(var(--lm) * var(--lr)); ${css(pPrDecls(dp))} }`);
  const list = Object.values(styles);
  // table styles first, so that a paragraph style can still override what a table style says
  for (const s of list) {
    if (s.type !== 'table') continue;
    const cls = `${scope} table.ts-${cssId(s.id)}`;
    const chain = styleChain(styles, s.id);
    const pPr = {}, rPr = {}, tbl = {};
    for (const c of chain) { Object.assign(pPr, c.pPr); Object.assign(rPr, c.rPr); Object.assign(tbl, c.tbl); }
    const pd = [...pPrDecls(pPr), ...rPrDecls(rPr)];
    if (pd.length) out.push(`:where(${cls}) p { ${css(pd)} }`);
    const b = tbl.borders || {};
    const pad = tbl.cellPad || { top: 0, left: 5.4, bottom: 0, right: 5.4 };
    out.push(`${cls} > tbody > tr > td { padding: ${n2(pad.top || 0)}pt ${n2(pad.right ?? 5.4)}pt ${n2(pad.bottom || 0)}pt ${n2(pad.left ?? 5.4)}pt; border-top: ${borderCss(b.insideH)}; border-bottom: ${borderCss(b.insideH)}; border-left: ${borderCss(b.insideV)}; border-right: ${borderCss(b.insideV)}; }`);
    out.push(`${cls} > tbody > tr:first-child > td { border-top: ${borderCss(b.top)}; }`, `${cls} > tbody > tr:last-child > td, ${cls} > tbody > tr > td.rs-last { border-bottom: ${borderCss(b.bottom)}; }`,
      `${cls} > tbody > tr > td:first-child { border-left: ${borderCss(b.left)}; }`, `${cls} > tbody > tr > td:last-child { border-right: ${borderCss(b.right)}; }`);
    const cond = (sel, c) => {
      if (!c) return;
      const cd = [];
      if (c.shading && normColor(c.shading)) cd.push(`background-color: ${normColor(c.shading)}`);
      for (const [k, side] of [['top', 'top'], ['bottom', 'bottom'], ['left', 'left'], ['right', 'right']]) if (c.borders && c.borders[k]) cd.push(`border-${side}: ${borderCss(c.borders[k])}`);
      if (cd.length) out.push(`${sel} { ${css(cd)} }`);
      const td = rPrDecls({ bold: c.bold, italic: c.italic, color: c.color });
      if (td.length) out.push(`${sel} { ${css(td)} }`);
    };
    // banding counts from the first row after the heading row
    cond(`${cls}.lk-br:not(.lk-fr) > tbody > tr:nth-child(odd) > td, ${cls}.lk-br.lk-fr > tbody > tr:nth-child(even) > td`, tbl.bandRow);
    cond(`${cls}.lk-fc > tbody > tr > td:first-child`, tbl.firstCol);
    cond(`${cls}.lk-lc > tbody > tr > td:last-child`, tbl.lastCol);
    cond(`${cls}.lk-lr > tbody > tr:last-child > td`, tbl.lastRow);
    cond(`${cls}.lk-fr > tbody > tr:first-child > td`, tbl.firstRow);
  }
  for (const s of list) {
    if (s.type !== 'paragraph') continue;
    const chain = styleChain(styles, s.id);
    const pPr = {}, rPr = {};
    for (const c of chain) { Object.assign(pPr, c.pPr); Object.assign(rPr, c.rPr); }
    const cls = `p.s-${cssId(s.id)}`;
    const d = [...pPrDecls(pPr), ...rPrDecls(rPr)];
    if (d.length) out.push(`:where(${scope}) ${cls} { ${css(d)} }`);
    if (pPr.contextualSpacing) out.push(`${scope} ${cls} + ${cls} { padding-top: 0; margin-top: 0; }`, `${scope} ${cls}:has(+ ${cls}) { margin-bottom: 0; }`);
  }
  for (const s of list) {
    if (s.type !== 'character') continue;
    const rPr = {};
    for (const c of styleChain(styles, s.id)) Object.assign(rPr, c.rPr);
    const d = rPrDecls(rPr);
    if (d.length) out.push(`${scope} .cs-${cssId(s.id)} { ${css(d)} }`);
  }
  const link = styles.Hyperlink ? rPrDecls(styles.Hyperlink.rPr) : ['color: #1A5FB4', 'text-decoration-line: underline'];
  out.push(`${scope} a { ${css(link)} }`);
  return out.join('\n');
}

/**
 * Paragraph and text formatting as plain CSS that works anywhere (an e-mail, another
 * program, a saved web page): no variables, and the line height worked out as a number.
 */
export function plainDecls(eff) {
  const p = eff.pPr || {}, r = eff.rPr || {};
  const d = [...pPrDecls(p), ...rPrDecls(r, { vars: false })].filter((x) => !x.startsWith('--') && !x.startsWith('line-height') && !x.startsWith('break-'));
  const rule = p.lineRule || 'auto';
  if (rule === 'exact' || rule === 'atLeast') d.push(`line-height: ${n2(p.line || 12)}pt`);
  else d.push(`line-height: ${n2((p.line ?? 1) * lineRatio(r.font || 'Arial'))}`);
  if (p.spaceBefore === undefined) d.push('margin-top: 0');
  if (p.spaceAfter === undefined) d.push('margin-bottom: 0');
  return d;
}
