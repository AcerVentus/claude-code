// Writes the drawing parts of a PowerPoint file: the mirror of dml-read.js. Children are written
// in the order the file format's schema asks for, because PowerPoint refuses a file that has
// them in another order.
//
// `ctx` is what a writer needs from the part being written:
//   ctx.media(id)     the relationship id for a picture of the deck (or null)
//   ctx.link(link)    a hyperlink as an <a:hlinkClick> element (or '')
//   ctx.raw(text)     a kept piece of a file, with its relationship markers filled in
import { x, t as esc } from './xml.js';

const NO_VAL = new Set(['comp', 'inv', 'gray', 'gamma', 'invGamma']);
const mods = (c) => (c.m || []).map(([n, v]) => (NO_VAL.has(n) ? `<a:${n}/>` : `<a:${n} val="${Math.round(v)}"/>`)).join('');
export function writeColor(c) {
  if (!c) return '';
  if (c.t === 'rgb') return x('a:srgbClr', { val: c.v }, mods(c));
  if (c.t === 'scheme') return x('a:schemeClr', { val: c.v }, mods(c));
  if (c.t === 'sys') return x('a:sysClr', { val: c.v, lastClr: c.last || null }, mods(c));
  if (c.t === 'prst') return x('a:prstClr', { val: c.v }, mods(c));
  if (c.t === 'hsl') return x('a:hslClr', { hue: Math.round(c.h * 60000), sat: Math.round(c.s * 100000), lum: Math.round(c.l * 100000) }, mods(c));
  if (c.t === 'scrgb') return x('a:scrgbClr', { r: Math.round(c.r * 100000), g: Math.round(c.g * 100000), b: Math.round(c.b * 100000) }, mods(c));
  return '';
}
const rect = (name, r) => (r ? x(name, { l: r.l || null, t: r.t || null, r: r.r || null, b: r.b || null }) : '');
/** A fill as one element. `blipName` is 'p:blipFill' for the picture of a <p:pic>. */
export function writeFill(f, ctx, blipName = 'a:blipFill') {
  if (!f) return '';
  switch (f.t) {
    case 'none': return '<a:noFill/>';
    case 'solid': return x('a:solidFill', null, writeColor(f.c));
    case 'grp': return '<a:grpFill/>';
    case 'patt': return x('a:pattFill', { prst: f.prst || 'pct50' }, x('a:fgClr', null, writeColor(f.fg)), x('a:bgClr', null, writeColor(f.bg)));
    case 'grad': {
      const stops = f.stops && f.stops.length >= 2 ? f.stops : [{ pos: 0, c: (f.stops && f.stops[0] && f.stops[0].c) || { t: 'rgb', v: 'FFFFFF' } }, { pos: 100000, c: (f.stops && f.stops[0] && f.stops[0].c) || { t: 'rgb', v: '000000' } }];
      return x('a:gradFill', { flip: f.flip || null, rotWithShape: f.rotWithShape === undefined ? null : f.rotWithShape ? 1 : 0 },
        x('a:gsLst', null, stops.map((s) => x('a:gs', { pos: Math.round(s.pos) }, writeColor(s.c)))),
        f.path ? x('a:path', { path: f.path }, f.to ? x('a:fillToRect', { l: f.to.l, t: f.to.t, r: f.to.r, b: f.to.b }) : '') : x('a:lin', { ang: Math.round(((f.lin && f.lin.ang) || 0) * 60000), scaled: f.lin && f.lin.scaled ? 1 : 0 }));
    }
    case 'pic': {
      const id = f.media ? ctx.media(f.media) : null;
      if (!id) return '<a:noFill/>';
      return x(blipName, { rotWithShape: 1 },
        x('a:blip', { 'r:embed': id }, f.alpha != null && f.alpha < 1 ? x('a:alphaModFix', { amt: Math.round(f.alpha * 100000) }) : ''),
        rect('a:srcRect', f.crop),
        f.tile ? x('a:tile', { tx: f.tile.tx, ty: f.tile.ty, sx: f.tile.sx, sy: f.tile.sy, flip: f.tile.flip, algn: f.tile.algn }) : x('a:stretch', null, f.inset ? rect('a:fillRect', f.inset) : '<a:fillRect/>'));
    }
    default: return '';
  }
}
const lineEnd = (name, e) => (e ? x(name, { type: e.type || 'none', w: e.type && e.type !== 'none' ? e.w || null : null, len: e.type && e.type !== 'none' ? e.len || null : null }) : '');
export function writeLine(ln, ctx, name = 'a:ln') {
  if (!ln) return '';
  return x(name, { w: ln.w != null ? Math.round(ln.w) : null, cap: ln.cap || null, cmpd: ln.cmpd || null, algn: ln.algn || null },
    writeFill(ln.fill, ctx),
    ln.custDash ? x('a:custDash', null, ln.custDash.map(([d, sp]) => x('a:ds', { d, sp }))) : ln.dash ? x('a:prstDash', { val: ln.dash }) : '',
    ln.join === 'round' ? '<a:round/>' : ln.join === 'bevel' ? '<a:bevel/>' : ln.join === 'miter' ? '<a:miter lim="800000"/>' : '',
    lineEnd('a:headEnd', ln.head), lineEnd('a:tailEnd', ln.tail),
    ln.x && ln.x['a:extLst'] ? ctx.raw(ln.x['a:extLst']) : '');
}
const shadow = (name, s, inner) => x(name, {
  blurRad: Math.round(s.blur || 0), dist: Math.round(s.dist || 0), dir: Math.round((s.dir || 0) * 60000),
  ...(inner ? {} : { sx: s.sx ?? null, sy: s.sy ?? null, kx: s.kx ?? null, ky: s.ky ?? null, algn: s.algn || null, rotWithShape: s.rotWithShape === undefined ? null : s.rotWithShape ? 1 : 0 }),
}, writeColor(s.c));
/** Effects as <a:effectLst> ('' when the shape says nothing about effects, so they come from its style). */
export function writeEffects(fx, ctx) {
  if (!fx) return '';
  const xs = fx.x || {};
  if (xs['a:effectDag']) return ctx.raw(xs['a:effectDag']);
  return x('a:effectLst', null,
    xs['a:blur'] ? ctx.raw(xs['a:blur']) : '', xs['a:fillOverlay'] ? ctx.raw(xs['a:fillOverlay']) : '',
    fx.glow ? x('a:glow', { rad: Math.round(fx.glow.rad || 0) }, writeColor(fx.glow.c)) : '',
    fx.inner ? shadow('a:innerShdw', fx.inner, true) : '',
    fx.shadow ? shadow('a:outerShdw', fx.shadow, false) : '',
    xs['a:prstShdw'] ? ctx.raw(xs['a:prstShdw']) : '',
    fx.refl ? x('a:reflection', Object.fromEntries(Object.entries(fx.refl).map(([k, v]) => [k, typeof v === 'boolean' ? (v ? 1 : 0) : v]))) : '',
    fx.soft != null ? x('a:softEdge', { rad: Math.round(fx.soft) }) : '');
}
/** Position and size, when the shape has its own (a placeholder may leave them to its layout). */
export function writeXfrm(s, name = 'a:xfrm') {
  if (s.w == null || s.h == null) return '';
  return x(name, { rot: s.rot ? Math.round(s.rot * 60000) : null, flipH: s.flipH ? 1 : null, flipV: s.flipV ? 1 : null },
    x('a:off', { x: Math.round(s.x || 0), y: Math.round(s.y || 0) }), x('a:ext', { cx: Math.max(0, Math.round(s.w)), cy: Math.max(0, Math.round(s.h)) }),
    s.kind === 'grp' ? x('a:chOff', { x: Math.round(s.chX ?? s.x ?? 0), y: Math.round(s.chY ?? s.y ?? 0) }) : '',
    s.kind === 'grp' ? x('a:chExt', { cx: Math.max(0, Math.round(s.chW ?? s.w)), cy: Math.max(0, Math.round(s.chH ?? s.h)) }) : '');
}
const gds = (list) => (list || []).map(([name, fmla]) => x('a:gd', { name, fmla }));
export function writeGeom(geom) {
  if (!geom) return '';
  if (geom.prst) return x('a:prstGeom', { prst: geom.prst }, x('a:avLst', null, Object.entries(geom.av || {}).map(([name, v]) => x('a:gd', { name, fmla: `val ${Math.round(v)}` }))) || '<a:avLst/>');
  const d = geom.cust;
  if (!d) return '';
  const pt = (px, py) => x('a:pt', { x: px, y: py });
  const cmd = (c) => {
    if (c[0] === 'M') return x('a:moveTo', null, pt(c[1], c[2]));
    if (c[0] === 'L') return x('a:lnTo', null, pt(c[1], c[2]));
    if (c[0] === 'A') return x('a:arcTo', { wR: c[1], hR: c[2], stAng: c[3], swAng: c[4] });
    if (c[0] === 'Q') return x('a:quadBezTo', null, pt(c[1], c[2]), pt(c[3], c[4]));
    if (c[0] === 'C') return x('a:cubicBezTo', null, pt(c[1], c[2]), pt(c[3], c[4]), pt(c[5], c[6]));
    return '<a:close/>';
  };
  const r = d.rect;
  return x('a:custGeom', null,
    x('a:avLst', null, gds(d.av)) || '<a:avLst/>', x('a:gdLst', null, gds(d.gd)) || '<a:gdLst/>',
    x('a:ahLst', null, (d.ah || []).map((h) => { const { t, x: hx, y: hy, ...rest } = h; return x(t === 'xy' ? 'a:ahXY' : 'a:ahPolar', rest, x('a:pos', { x: hx, y: hy })); })) || '<a:ahLst/>',
    x('a:cxnLst', null, (d.cxn || []).map(([ang, cx, cy]) => x('a:cxn', { ang }, x('a:pos', { x: cx, y: cy })))) || '<a:cxnLst/>',
    r ? x('a:rect', { l: r[0], t: r[1], r: r[2], b: r[3] }) : '<a:rect l="0" t="0" r="r" b="b"/>',
    x('a:pathLst', null, (d.paths || []).map((p) => x('a:path', { w: p.w ?? null, h: p.h ?? null, fill: p.fill || null, stroke: p.stroke === false ? 0 : null }, p.c.map(cmd)))) || '<a:pathLst/>');
}

// ---- text -------------------------------------------------------------------------------------
const bool = (v) => (v === undefined || v === null ? null : v ? 1 : 0);
const rawOf = (xs, name, ctx) => (xs && xs[name] ? ctx.raw(xs[name]) : '');
export function writeRunProps(rp, ctx, name = 'a:rPr') {
  if (!rp) return '';
  const xs = rp.x;
  return x(name, {
    lang: rp.lang || null, sz: rp.sz != null ? Math.round(rp.sz * 100) : null, b: bool(rp.b), i: bool(rp.i), u: rp.u || null, strike: rp.strike || null,
    kern: rp.kern != null ? Math.round(rp.kern * 100) : null, cap: rp.cap || null, spc: rp.spc != null ? Math.round(rp.spc * 100) : null,
    baseline: rp.base != null ? Math.round(rp.base * 1000) : null, noProof: bool(rp.noProof),
  },
  rawOf(xs, 'a:ln', ctx), writeFill(rp.fill, ctx), rawOf(xs, 'a:effectLst', ctx), rawOf(xs, 'a:effectDag', ctx),
  rp.hl ? x('a:highlight', null, writeColor(rp.hl)) : '',
  rawOf(xs, 'a:uLnTx', ctx), rawOf(xs, 'a:uLn', ctx), rawOf(xs, 'a:uFillTx', ctx), rawOf(xs, 'a:uFill', ctx),
  rp.font != null ? x('a:latin', { typeface: rp.font }) : '', rp.ea != null ? x('a:ea', { typeface: rp.ea }) : '', rp.cs != null ? x('a:cs', { typeface: rp.cs }) : '', rp.sym != null ? x('a:sym', { typeface: rp.sym }) : '',
  rp.link ? ctx.link(rp.link) : '', rawOf(xs, 'a:hlinkMouseOver', ctx), rawOf(xs, 'a:rtl', ctx), rawOf(xs, 'a:extLst', ctx));
}
const spacing = (name, v) => (v ? x(name, null, v.pct != null ? x('a:spcPct', { val: Math.round(v.pct) }) : x('a:spcPts', { val: Math.round((v.pts || 0) * 100) })) : '');
/** Paragraph settings; `rp` is the default character settings that go inside (<a:defRPr>). */
export function writeParaProps(pr, rp, ctx, name = 'a:pPr') {
  pr = pr || {};
  const xs = pr.x;
  const bu = pr.bu;
  return x(name, {
    marL: pr.marL ?? null, marR: pr.marR ?? null, lvl: pr.lvl ?? null, indent: pr.indent ?? null, algn: pr.algn || null, defTabSz: pr.defTab ?? null,
    rtl: bool(pr.rtl), eaLnBrk: bool(pr.eaLnBrk), fontAlgn: pr.fontAlgn || null, latinLnBrk: bool(pr.latinLnBrk), hangingPunct: bool(pr.hangingPunct),
  },
  spacing('a:lnSpc', pr.lnSpc), spacing('a:spcBef', pr.spcBef), spacing('a:spcAft', pr.spcAft),
  pr.buClr === 'tx' ? '<a:buClrTx/>' : pr.buClr ? x('a:buClr', null, writeColor(pr.buClr)) : '',
  pr.buSz === 'tx' ? '<a:buSzTx/>' : pr.buSz ? (pr.buSz.pct != null ? x('a:buSzPct', { val: Math.round(pr.buSz.pct) }) : x('a:buSzPts', { val: Math.round(pr.buSz.pts * 100) })) : '',
  pr.buFont === 'tx' ? '<a:buFontTx/>' : pr.buFont ? x('a:buFont', { typeface: pr.buFont.face }) : '',
  !bu ? '' : bu.blip ? ctx.raw(bu.blip) : bu.t === 'none' ? '<a:buNone/>' : bu.t === 'auto' ? x('a:buAutoNum', { type: bu.scheme || 'arabicPeriod', startAt: bu.startAt && bu.startAt !== 1 ? bu.startAt : null }) : x('a:buChar', { char: bu.char || '•' }),
  pr.tabs && pr.tabs.length ? x('a:tabLst', null, pr.tabs.map((tb) => x('a:tab', { pos: tb.pos, algn: tb.algn || 'l' }))) : '',
  rp && Object.keys(rp).length ? writeRunProps(rp, ctx, 'a:defRPr') : '', rawOf(xs, 'a:extLst', ctx));
}
/** A list style ({ 1: { pr, rp }, ... 9 }) as the children of <a:lstStyle> or of a master's text style. */
export function writeLevels(lst, ctx) {
  if (!lst) return '';
  let out = '';
  if (lst[0]) out += writeParaProps(lst[0].pr, lst[0].rp, ctx, 'a:defPPr');
  for (let i = 1; i <= 9; i++) if (lst[i]) out += writeParaProps(lst[i].pr, lst[i].rp, ctx, `a:lvl${i}pPr`) ;
  return out;
}
export function writeBodyProps(p, ctx) {
  p = p || {};
  const xs = p.x, xa = p.xa || {};
  const fit = p.autofit === 'none' ? '<a:noAutofit/>' : p.autofit === 'shape' ? '<a:spAutoFit/>' : p.autofit === 'norm'
    ? x('a:normAutofit', { fontScale: p.fontScale != null && p.fontScale < 1 ? Math.round(p.fontScale * 100000) : null, lnSpcReduction: p.lnSpcRed ? Math.round(p.lnSpcRed * 100000) : null }) : '';
  return x('a:bodyPr', {
    rot: xa.rot ?? null, spcFirstLastPara: xa.spcFirstLastPara ?? null, vertOverflow: xa.vertOverflow ?? null, horzOverflow: xa.horzOverflow ?? null, vert: p.vert || null,
    wrap: p.wrap === undefined ? null : p.wrap ? 'square' : 'none', lIns: p.lIns ?? null, tIns: p.tIns ?? null, rIns: p.rIns ?? null, bIns: p.bIns ?? null,
    numCol: p.cols ?? null, spcCol: p.colGap ?? null, rtlCol: xa.rtlCol ?? null, fromWordArt: xa.fromWordArt ?? null, anchor: p.anchor || null, anchorCtr: bool(p.anchorCtr),
    forceAA: xa.forceAA ?? null, upright: bool(p.upright), compatLnSpc: xa.compatLnSpc ?? null,
  }, rawOf(xs, 'a:prstTxWarp', ctx), fit, rawOf(xs, 'a:scene3d', ctx), rawOf(xs, 'a:sp3d', ctx), rawOf(xs, 'a:flatTx', ctx), rawOf(xs, 'a:extLst', ctx)) ;
}
let fieldCount = 0;
const guid = () => { const h = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('').toUpperCase(); fieldCount++; return `{${h(8)}-${h(4)}-4${h(3)}-A${h(3)}-${h(12)}}`; };
function writeRun(r, ctx) {
  if (r.t === 'x') return ctx.raw(r.raw);
  if (r.t === 'br') return x('a:br', null, r.rp && Object.keys(r.rp).length ? writeRunProps(r.rp, ctx) : '');
  const rPr = r.rp && Object.keys(r.rp).length ? writeRunProps(r.rp, ctx) : '';
  if (r.t === 'fld') return x('a:fld', { id: r.id || guid(), type: r.type || null }, rPr, x('a:t', null, esc(r.text || '')) || '<a:t/>');
  // a line break inside a run's text is written as the break it is
  const parts = String(r.text || '').split(/\r\n|\n|\r|\u000b/);
  return parts.map((part, i) => (i ? x('a:br', null, rPr) : '') + (part || parts.length === 1 ? x('a:r', null, rPr, x('a:t', null, esc(part)) || '<a:t/>') : '')).join('');
}
export function writeParagraph(p, ctx) {
  const pPr = (p.pr && Object.keys(p.pr).length) || (p.def && Object.keys(p.def).length) ? writeParaProps(p.pr, p.def, ctx) : '';
  return x('a:p', null, pPr, (p.runs || []).map((r) => writeRun(r, ctx)), p.end && Object.keys(p.end).length ? writeRunProps(p.end, ctx, 'a:endParaRPr') : '') || '<a:p/>';
}
/** A text as <p:txBody> (or <a:txBody> in a table cell). */
export function writeTextBody(body, ctx, name = 'p:txBody') {
  const paras = body && body.paras && body.paras.length ? body.paras : [{ pr: {}, runs: [], end: {} }];
  return x(name, null, writeBodyProps(body && body.props, ctx) || '<a:bodyPr/>', x('a:lstStyle', null, writeLevels(body && body.lst, ctx)) || '<a:lstStyle/>', paras.map((p) => writeParagraph(p, ctx)));
}
export function writeStyle(style) {
  if (!style) return '';
  const ref = (name, r, dflt) => x(name, { idx: r ? r.idx : dflt }, r && r.color ? writeColor(r.color) : '');
  return x('p:style', null, ref('a:lnRef', style.line, 0), ref('a:fillRef', style.fill, 0), ref('a:effectRef', style.effect, 0), ref('a:fontRef', style.font, 'minor'));
}
