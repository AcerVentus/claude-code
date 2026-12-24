// Reads the drawing parts of a PowerPoint file (DrawingML): colours, fills, outlines, effects,
// shape geometry and text. What this app has no use for is kept as it was written, in `x`
// (child elements, by name) so that it can be written back in place.
//
// `ctx` is what a reader needs from the part being read:
//   ctx.media(relId)        the id of the picture a relationship points at (or null)
//   ctx.link(el)            a hyperlink element as { url | slide | action, tip }
//   ctx.raw(el)             an element as text that can stand anywhere
import { kids, kid, attr, intAttr, boolAttr, textOf } from './xml.js';

const COLOR_TAGS = { 'a:srgbClr': 'rgb', 'a:schemeClr': 'scheme', 'a:sysClr': 'sys', 'a:prstClr': 'prst', 'a:hslClr': 'hsl', 'a:scrgbClr': 'scrgb' };
/** The colour inside an element such as <a:solidFill>, or null. */
export function readColor(parent) {
  if (!parent) return null;
  for (const el of kids(parent)) {
    const t = COLOR_TAGS[el.name];
    if (!t) continue;
    let c;
    if (t === 'rgb') c = { t, v: String(attr(el, 'val', '000000')).toUpperCase().padStart(6, '0').slice(-6) };
    else if (t === 'scheme' || t === 'prst') c = { t, v: attr(el, 'val', t === 'scheme' ? 'tx1' : 'black') };
    else if (t === 'sys') c = { t, v: attr(el, 'val', 'windowText'), last: attr(el, 'lastClr') ? String(attr(el, 'lastClr')).toUpperCase() : undefined };
    else if (t === 'hsl') c = { t, h: intAttr(el, 'hue', 0) / 60000, s: intAttr(el, 'sat', 0) / 100000, l: intAttr(el, 'lum', 0) / 100000 };
    else c = { t, r: intAttr(el, 'r', 0) / 100000, g: intAttr(el, 'g', 0) / 100000, b: intAttr(el, 'b', 0) / 100000 };
    if (c.last === undefined) delete c.last;
    const m = kids(el).map((x) => [x.name.replace(/^a:/, ''), intAttr(x, 'val', 0)]);
    if (m.length) c.m = m;
    return c;
  }
  return null;
}
const FILL_TAGS = ['a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'p:blipFill', 'a:pattFill', 'a:grpFill'];
export const isFillTag = (name) => FILL_TAGS.includes(name);
const rect4 = (el) => (el ? { l: intAttr(el, 'l', 0), t: intAttr(el, 't', 0), r: intAttr(el, 'r', 0), b: intAttr(el, 'b', 0) } : null);
const hasRect = (r) => r && (r.l || r.t || r.r || r.b);
/** One fill element to a fill of the deck. */
export function readFillEl(el, ctx) {
  switch (el.name) {
    case 'a:noFill': return { t: 'none' };
    case 'a:solidFill': return { t: 'solid', c: readColor(el) || { t: 'rgb', v: '000000' } };
    case 'a:grpFill': return { t: 'grp' };
    case 'a:pattFill': return { t: 'patt', prst: attr(el, 'prst', 'pct50'), fg: readColor(kid(el, 'a:fgClr')) || { t: 'rgb', v: '000000' }, bg: readColor(kid(el, 'a:bgClr')) || { t: 'rgb', v: 'FFFFFF' } };
    case 'a:gradFill': {
      const stops = kids(kid(el, 'a:gsLst'), 'a:gs').map((gs) => ({ pos: intAttr(gs, 'pos', 0), c: readColor(gs) || { t: 'rgb', v: '000000' } })).sort((p, q) => p.pos - q.pos);
      const f = { t: 'grad', stops };
      const lin = kid(el, 'a:lin'), path = kid(el, 'a:path');
      if (path) { f.path = attr(path, 'path', 'circle'); const r = rect4(kid(path, 'a:fillToRect')); if (r) f.to = r; }
      else f.lin = { ang: lin ? intAttr(lin, 'ang', 0) / 60000 : 90, scaled: lin ? boolAttr(lin, 'scaled', false) : false };
      if (boolAttr(el, 'rotWithShape') !== null) f.rotWithShape = boolAttr(el, 'rotWithShape');
      if (attr(el, 'flip')) f.flip = attr(el, 'flip');
      return f;
    }
    default: { // a picture as a fill
      const blip = kid(el, 'a:blip');
      const f = { t: 'pic', media: blip ? ctx.media(attr(blip, 'r:embed')) : null };
      const src = rect4(kid(el, 'a:srcRect'));
      if (hasRect(src)) f.crop = src;
      const tile = kid(el, 'a:tile');
      if (tile) f.tile = { tx: intAttr(tile, 'tx', 0), ty: intAttr(tile, 'ty', 0), sx: intAttr(tile, 'sx', 100000), sy: intAttr(tile, 'sy', 100000), flip: attr(tile, 'flip', 'none'), algn: attr(tile, 'algn', 'tl') };
      const fr = rect4(kid(kid(el, 'a:stretch'), 'a:fillRect'));
      if (hasRect(fr)) f.inset = fr;
      const amt = blip ? kid(blip, 'a:alphaModFix') : null;
      if (amt) f.alpha = intAttr(amt, 'amt', 100000) / 100000;
      return f;
    }
  }
}
/** The fill among an element's children, or undefined when it has none (so the fill is taken from elsewhere). */
export function readFill(parent, ctx) {
  for (const el of kids(parent)) if (isFillTag(el.name)) return readFillEl(el, ctx);
  return undefined;
}
const lineEnd = (el) => (el && attr(el, 'type', 'none') !== 'none' ? { type: attr(el, 'type'), w: attr(el, 'w', 'med'), len: attr(el, 'len', 'med') } : el ? { type: 'none' } : undefined);
/** <a:ln> to an outline. Only what the file says is set; the rest comes from the theme or the placeholder. */
export function readLine(el, ctx) {
  if (!el) return undefined;
  const ln = {};
  if (attr(el, 'w') !== null) ln.w = intAttr(el, 'w', 9525);
  if (attr(el, 'cap')) ln.cap = attr(el, 'cap');
  if (attr(el, 'cmpd')) ln.cmpd = attr(el, 'cmpd');
  if (attr(el, 'algn')) ln.algn = attr(el, 'algn');
  const fill = readFill(el, ctx);
  if (fill) ln.fill = fill;
  const dash = kid(el, 'a:prstDash');
  if (dash) ln.dash = attr(dash, 'val', 'solid');
  const cust = kid(el, 'a:custDash');
  if (cust) ln.custDash = kids(cust, 'a:ds').map((d) => [intAttr(d, 'd', 100000), intAttr(d, 'sp', 100000)]);
  if (kid(el, 'a:round')) ln.join = 'round'; else if (kid(el, 'a:bevel')) ln.join = 'bevel'; else if (kid(el, 'a:miter')) ln.join = 'miter';
  const head = lineEnd(kid(el, 'a:headEnd')), tail = lineEnd(kid(el, 'a:tailEnd'));
  if (head) ln.head = head;
  if (tail) ln.tail = tail;
  const ext = kid(el, 'a:extLst');
  if (ext) ln.x = { 'a:extLst': ctx.raw(ext) };
  return ln;
}
const shadowOf = (el) => ({
  blur: intAttr(el, 'blurRad', 0), dist: intAttr(el, 'dist', 0), dir: intAttr(el, 'dir', 0) / 60000, c: readColor(el) || { t: 'rgb', v: '000000' },
  ...(attr(el, 'algn') ? { algn: attr(el, 'algn') } : {}), ...(attr(el, 'sx') ? { sx: intAttr(el, 'sx', 100000) } : {}), ...(attr(el, 'sy') ? { sy: intAttr(el, 'sy', 100000) } : {}),
  ...(attr(el, 'kx') ? { kx: intAttr(el, 'kx', 0) } : {}), ...(attr(el, 'ky') ? { ky: intAttr(el, 'ky', 0) } : {}), ...(boolAttr(el, 'rotWithShape') !== null ? { rotWithShape: boolAttr(el, 'rotWithShape') } : {}),
});
/** <a:effectLst> among an element's children to the effects of the deck: {} when the list is there and empty. */
export function readEffects(parent, ctx) {
  const list = kid(parent, 'a:effectLst');
  if (!list) { const dag = kid(parent, 'a:effectDag'); return dag ? { x: { 'a:effectDag': ctx.raw(dag) } } : undefined; }
  const fx = {};
  for (const el of kids(list)) {
    if (el.name === 'a:outerShdw') fx.shadow = shadowOf(el);
    else if (el.name === 'a:innerShdw') fx.inner = shadowOf(el);
    else if (el.name === 'a:glow') fx.glow = { rad: intAttr(el, 'rad', 0), c: readColor(el) || { t: 'rgb', v: 'FFFFFF' } };
    else if (el.name === 'a:softEdge') fx.soft = intAttr(el, 'rad', 0);
    else if (el.name === 'a:reflection') fx.refl = Object.fromEntries(Object.entries(el.attrs).map(([k, v]) => [k, k === 'algn' ? v : k === 'rotWithShape' ? (v === '1' || v === 'true') : Number(v)]));
    else (fx.x ||= {})[el.name] = ctx.raw(el);
  }
  return fx;
}
export function readXfrm(el) {
  if (!el) return null;
  const off = kid(el, 'a:off'), ext = kid(el, 'a:ext');
  const out = {};
  if (off) { out.x = intAttr(off, 'x', 0); out.y = intAttr(off, 'y', 0); }
  if (ext) { out.w = intAttr(ext, 'cx', 0); out.h = intAttr(ext, 'cy', 0); }
  const rot = intAttr(el, 'rot', 0);
  if (rot) out.rot = Math.round((((rot / 60000) % 360) + 360) % 360 * 1000) / 1000;
  if (boolAttr(el, 'flipH')) out.flipH = true;
  if (boolAttr(el, 'flipV')) out.flipV = true;
  const chOff = kid(el, 'a:chOff'), chExt = kid(el, 'a:chExt');
  if (chOff) { out.chX = intAttr(chOff, 'x', 0); out.chY = intAttr(chOff, 'y', 0); }
  if (chExt) { out.chW = intAttr(chExt, 'cx', 0); out.chH = intAttr(chExt, 'cy', 0); }
  return out;
}
const num = (v) => (/^-?\d+$/.test(v) ? Number(v) : v);
const gdList = (el) => kids(el, 'a:gd').map((g) => [attr(g, 'name', ''), attr(g, 'fmla', 'val 0')]);
/** The geometry among the children of <p:spPr>: a preset with its adjust values, or a shape of the file's own. */
export function readGeom(spPr) {
  const prst = kid(spPr, 'a:prstGeom');
  if (prst) {
    const g = { prst: attr(prst, 'prst', 'rect') };
    const av = {};
    for (const [name, fmla] of gdList(kid(prst, 'a:avLst'))) { const m = /^val\s+(-?\d+)/.exec(fmla); if (m) av[name] = Number(m[1]); }
    if (Object.keys(av).length) g.av = av;
    return g;
  }
  const cust = kid(spPr, 'a:custGeom');
  if (!cust) return undefined;
  const def = { av: gdList(kid(cust, 'a:avLst')), gd: gdList(kid(cust, 'a:gdLst')) };
  const ah = [];
  for (const a of kids(kid(cust, 'a:ahLst'))) {
    const pos = kid(a, 'a:pos');
    if (!pos) continue;
    const o = { t: a.name === 'a:ahXY' ? 'xy' : 'polar', x: num(attr(pos, 'x', '0')), y: num(attr(pos, 'y', '0')) };
    for (const [k, v] of Object.entries(a.attrs)) o[k] = num(v);
    ah.push(o);
  }
  if (ah.length) def.ah = ah;
  const cxn = kids(kid(cust, 'a:cxnLst'), 'a:cxn').map((c) => { const p = kid(c, 'a:pos'); return [num(attr(c, 'ang', '0')), num(attr(p, 'x', '0')), num(attr(p, 'y', '0'))]; });
  if (cxn.length) def.cxn = cxn;
  const rect = kid(cust, 'a:rect');
  if (rect) def.rect = ['l', 't', 'r', 'b'].map((k) => num(attr(rect, k, k)));
  const pt = (c) => { const p = kid(c, 'a:pt'); return p ? [num(attr(p, 'x', '0')), num(attr(p, 'y', '0'))] : [0, 0]; };
  def.paths = kids(kid(cust, 'a:pathLst'), 'a:path').map((p) => {
    const path = { c: [] };
    if (attr(p, 'w')) path.w = intAttr(p, 'w', 0);
    if (attr(p, 'h')) path.h = intAttr(p, 'h', 0);
    if (attr(p, 'fill') && attr(p, 'fill') !== 'norm') path.fill = attr(p, 'fill');
    if (attr(p, 'stroke') === '0' || attr(p, 'stroke') === 'false') path.stroke = false;
    for (const c of kids(p)) {
      if (c.name === 'a:moveTo') path.c.push(['M', ...pt(c)]);
      else if (c.name === 'a:lnTo') path.c.push(['L', ...pt(c)]);
      else if (c.name === 'a:arcTo') path.c.push(['A', num(attr(c, 'wR', '0')), num(attr(c, 'hR', '0')), num(attr(c, 'stAng', '0')), num(attr(c, 'swAng', '0'))]);
      else if (c.name === 'a:quadBezTo') path.c.push(['Q', ...kids(c, 'a:pt').flatMap((q) => [num(attr(q, 'x', '0')), num(attr(q, 'y', '0'))])]);
      else if (c.name === 'a:cubicBezTo') path.c.push(['C', ...kids(c, 'a:pt').flatMap((q) => [num(attr(q, 'x', '0')), num(attr(q, 'y', '0'))])]);
      else if (c.name === 'a:close') path.c.push(['Z']);
    }
    return path;
  });
  return { cust: def };
}

// ---- text -------------------------------------------------------------------------------------
const spacing = (el) => { if (!el) return undefined; const pct = kid(el, 'a:spcPct'), pts = kid(el, 'a:spcPts'); return pct ? { pct: intAttr(pct, 'val', 100000) } : pts ? { pts: intAttr(pts, 'val', 0) / 100 } : undefined; };
/** Character settings: <a:rPr>, <a:defRPr> or <a:endParaRPr>. */
export function readRunProps(el, ctx) {
  const rp = {};
  if (!el) return rp;
  if (attr(el, 'sz') !== null) rp.sz = intAttr(el, 'sz', 1800) / 100;
  for (const k of ['b', 'i']) if (attr(el, k) !== null) rp[k] = boolAttr(el, k);
  if (attr(el, 'u') !== null) rp.u = attr(el, 'u');
  if (attr(el, 'strike') !== null) rp.strike = attr(el, 'strike');
  if (attr(el, 'cap') !== null) rp.cap = attr(el, 'cap');
  if (attr(el, 'spc') !== null) rp.spc = intAttr(el, 'spc', 0) / 100;
  if (attr(el, 'baseline') !== null) rp.base = intAttr(el, 'baseline', 0) / 1000;
  if (attr(el, 'kern') !== null) rp.kern = intAttr(el, 'kern', 0) / 100;
  if (attr(el, 'lang') !== null) rp.lang = attr(el, 'lang');
  if (attr(el, 'noProof') !== null) rp.noProof = boolAttr(el, 'noProof');
  for (const c of kids(el)) {
    if (isFillTag(c.name)) rp.fill = readFillEl(c, ctx);
    else if (c.name === 'a:highlight') rp.hl = readColor(c);
    else if (c.name === 'a:latin') rp.font = attr(c, 'typeface', '');
    else if (c.name === 'a:ea') rp.ea = attr(c, 'typeface', '');
    else if (c.name === 'a:cs') rp.cs = attr(c, 'typeface', '');
    else if (c.name === 'a:sym') rp.sym = attr(c, 'typeface', '');
    else if (c.name === 'a:hlinkClick') { const l = ctx.link(c); if (l) rp.link = l; }
    else (rp.x ||= {})[c.name] = ctx.raw(c);
  }
  return rp;
}
/** Paragraph settings: <a:pPr> or one level of a list style. Returns { pr, rp } where rp is its <a:defRPr>. */
export function readParaProps(el, ctx) {
  const pr = {};
  if (!el) return { pr, rp: null };
  if (attr(el, 'lvl') !== null) pr.lvl = intAttr(el, 'lvl', 0);
  if (attr(el, 'algn') !== null) pr.algn = attr(el, 'algn');
  for (const k of ['marL', 'marR', 'indent', 'defTabSz']) if (attr(el, k) !== null) pr[k === 'defTabSz' ? 'defTab' : k] = intAttr(el, k, 0);
  for (const k of ['rtl', 'eaLnBrk', 'latinLnBrk', 'hangingPunct']) if (attr(el, k) !== null) pr[k] = boolAttr(el, k);
  if (attr(el, 'fontAlgn') !== null) pr.fontAlgn = attr(el, 'fontAlgn');
  let rp = null;
  for (const c of kids(el)) {
    switch (c.name) {
      case 'a:lnSpc': pr.lnSpc = spacing(c); break;
      case 'a:spcBef': pr.spcBef = spacing(c); break;
      case 'a:spcAft': pr.spcAft = spacing(c); break;
      case 'a:buClrTx': pr.buClr = 'tx'; break;
      case 'a:buClr': pr.buClr = readColor(c); break;
      case 'a:buSzTx': pr.buSz = 'tx'; break;
      case 'a:buSzPct': pr.buSz = { pct: intAttr(c, 'val', 100000) }; break;
      case 'a:buSzPts': pr.buSz = { pts: intAttr(c, 'val', 1800) / 100 }; break;
      case 'a:buFontTx': pr.buFont = 'tx'; break;
      case 'a:buFont': pr.buFont = { face: attr(c, 'typeface', 'Arial') }; break;
      case 'a:buNone': pr.bu = { t: 'none' }; break;
      case 'a:buChar': pr.bu = { t: 'char', char: attr(c, 'char', '•') }; break;
      case 'a:buAutoNum': pr.bu = { t: 'auto', scheme: attr(c, 'type', 'arabicPeriod'), ...(attr(c, 'startAt') ? { startAt: intAttr(c, 'startAt', 1) } : {}) }; break;
      case 'a:buBlip': pr.bu = { t: 'char', char: '•', blip: ctx.raw(c) }; break;   // a picture as the marker: shown as a dot, kept as it is
      case 'a:tabLst': pr.tabs = kids(c, 'a:tab').map((tb) => ({ pos: intAttr(tb, 'pos', 0), algn: attr(tb, 'algn', 'l') })); break;
      case 'a:defRPr': rp = readRunProps(c, ctx); break;
      default: (pr.x ||= {})[c.name] = ctx.raw(c);
    }
  }
  for (const k of ['lnSpc', 'spcBef', 'spcAft']) if (pr[k] === undefined) delete pr[k];
  return { pr, rp };
}
/** <a:lstStyle> or one of the master's text styles: { 1: { pr, rp }, ... 9 }. */
export function readListStyle(el, ctx) {
  const out = {};
  if (!el) return out;
  for (const c of kids(el)) {
    const m = /^a:lvl(\d)pPr$/.exec(c.name);
    const key = m ? Number(m[1]) : c.name === 'a:defPPr' ? 0 : null;
    if (key === null) continue;
    const { pr, rp } = readParaProps(c, ctx);
    const lvl = {};
    if (Object.keys(pr).length) lvl.pr = pr;
    if (rp && Object.keys(rp).length) lvl.rp = rp;
    if (key === 0) { if (Object.keys(lvl).length) out[0] = lvl; } else out[key] = lvl;
  }
  return out;
}
const BODY_ATTRS = ['rot', 'spcFirstLastPara', 'vertOverflow', 'horzOverflow', 'rtlCol', 'fromWordArt', 'forceAA', 'compatLnSpc'];
/** <a:bodyPr>: how a text box behaves. Only what the file says is set. */
export function readBodyProps(el, ctx) {
  const p = {};
  if (!el) return p;
  if (attr(el, 'wrap') !== null) p.wrap = attr(el, 'wrap') !== 'none';
  for (const k of ['lIns', 'tIns', 'rIns', 'bIns']) if (attr(el, k) !== null) p[k] = intAttr(el, k, 0);
  if (attr(el, 'anchor') !== null) p.anchor = attr(el, 'anchor');
  if (attr(el, 'anchorCtr') !== null) p.anchorCtr = boolAttr(el, 'anchorCtr');
  if (attr(el, 'vert') !== null) p.vert = attr(el, 'vert');
  if (attr(el, 'numCol') !== null) p.cols = intAttr(el, 'numCol', 1);
  if (attr(el, 'spcCol') !== null) p.colGap = intAttr(el, 'spcCol', 0);
  if (attr(el, 'upright') !== null) p.upright = boolAttr(el, 'upright');
  for (const k of BODY_ATTRS) if (attr(el, k) !== null) (p.xa ||= {})[k] = attr(el, k);
  for (const c of kids(el)) {
    if (c.name === 'a:noAutofit') p.autofit = 'none';
    else if (c.name === 'a:spAutoFit') p.autofit = 'shape';
    else if (c.name === 'a:normAutofit') {
      p.autofit = 'norm';
      if (attr(c, 'fontScale') !== null) p.fontScale = intAttr(c, 'fontScale', 100000) / 100000;
      if (attr(c, 'lnSpcReduction') !== null) p.lnSpcRed = intAttr(c, 'lnSpcReduction', 0) / 100000;
    } else (p.x ||= {})[c.name] = ctx.raw(c);
  }
  return p;
}
/** <p:txBody> (or <a:txBody> in a table cell) to a text of the deck. */
export function readTextBody(el, ctx) {
  if (!el) return null;
  const body = { props: readBodyProps(kid(el, 'a:bodyPr'), ctx), lst: readListStyle(kid(el, 'a:lstStyle'), ctx), paras: [] };
  for (const p of kids(el, 'a:p')) {
    const { pr, rp } = readParaProps(kid(p, 'a:pPr'), ctx);
    const out = { pr, runs: [], end: readRunProps(kid(p, 'a:endParaRPr'), ctx) };
    if (rp && Object.keys(rp).length) out.def = rp;
    for (const r of kids(p)) {
      if (r.name === 'a:r') { const text = textOf(kid(r, 'a:t')); out.runs.push({ t: 'r', text, rp: readRunProps(kid(r, 'a:rPr'), ctx) }); }
      else if (r.name === 'a:br') out.runs.push({ t: 'br', rp: readRunProps(kid(r, 'a:rPr'), ctx) });
      else if (r.name === 'a:fld') {
        const f = { t: 'fld', type: attr(r, 'type', ''), text: textOf(kid(r, 'a:t')), rp: readRunProps(kid(r, 'a:rPr'), ctx) };
        if (attr(r, 'id')) f.id = attr(r, 'id');
        out.runs.push(f);
      } else if (r.name !== 'a:pPr' && r.name !== 'a:endParaRPr') out.runs.push({ t: 'x', raw: ctx.raw(r) }); // an equation, for one: kept in its place
    }
    body.paras.push(out);
  }
  if (!body.paras.length) body.paras.push({ pr: {}, runs: [], end: {} });
  return body;
}
/** A shape's <p:style>: which of the theme's lines, fills, effects and fonts it takes, each with a colour. */
export function readStyle(el) {
  if (!el) return undefined;
  const ref = (name, isFont) => { const r = kid(el, name); if (!r) return undefined; const c = readColor(r); return { idx: isFont ? attr(r, 'idx', 'minor') : intAttr(r, 'idx', 0), ...(c ? { color: c } : {}) }; };
  return { line: ref('a:lnRef'), fill: ref('a:fillRef'), effect: ref('a:effectRef'), font: ref('a:fontRef', true) };
}
