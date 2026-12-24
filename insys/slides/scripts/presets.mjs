// Turns the shape definitions of the PowerPoint file format into the compact list the app reads
// (app/js/core/presets.data.js). The definitions are part of the Office Open XML standard
// (ECMA-376, Part 1, the electronic insert "presetShapeDefinitions.xml"); this script takes the
// copy that Apache POI ships (Apache License 2.0), pinned by its checksum. The result is checked
// in, so the app's install needs no download. Run again only to refresh it:
//
//   node scripts/presets.mjs            (downloads poi-6.0.1.jar from Maven Central)
//   node scripts/presets.mjs --xml <presetShapeDefinitions.xml>
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { parseXml, kids, kid } from '../app/js/core/xml.js';

const POI = { version: '6.0.1', sha256: 'fbe7a04ba7e060b12422ac23186ca004f99055d9fcfb3a895be42c887a4fa54d' };
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const at = args.indexOf('--xml');

let xml;
if (at >= 0) xml = readFileSync(args[at + 1], 'utf8');
else {
  const url = `https://repo1.maven.org/maven2/org/apache/poi/poi/${POI.version}/poi-${POI.version}.jar`;
  const jar = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const sum = createHash('sha256').update(jar).digest('hex');
  if (sum !== POI.sha256) throw new Error(`poi-${POI.version}.jar has checksum ${sum}, expected ${POI.sha256}`);
  xml = new TextDecoder().decode(unzipSync(jar, { filter: (f) => f.name.endsWith('presetShapeDefinitions.xml') })['org/apache/poi/sl/draw/geom/presetShapeDefinitions.xml']);
}

const num = (v) => (/^-?\d+$/.test(v) ? Number(v) : v);
const pt = (el) => { const p = kid(el, 'pt'); return [num(p.attrs.x), num(p.attrs.y)]; };
const out = {};
for (const shape of kids(parseXml(xml))) {
  const gd = (list) => kids(kid(shape, list), 'gd').map((g) => [g.attrs.name, g.attrs.fmla]);
  const def = { av: gd('avLst'), gd: gd('gdLst') };
  const ah = [];
  for (const a of kids(kid(shape, 'ahLst'))) {
    const pos = kid(a, 'pos');
    const o = { t: a.name === 'ahXY' ? 'xy' : 'polar', x: num(pos.attrs.x), y: num(pos.attrs.y) };
    for (const [k, v] of Object.entries(a.attrs)) o[k] = num(v);
    ah.push(o);
  }
  if (ah.length) def.ah = ah;
  const cxn = kids(kid(shape, 'cxnLst'), 'cxn').map((c) => { const p = kid(c, 'pos'); return [num(c.attrs.ang), num(p.attrs.x), num(p.attrs.y)]; });
  if (cxn.length) def.cxn = cxn;
  const rect = kid(shape, 'rect');
  if (rect) def.rect = [rect.attrs.l, rect.attrs.t, rect.attrs.r, rect.attrs.b].map(num);
  def.paths = kids(kid(shape, 'pathLst'), 'path').map((p) => {
    const path = { c: [] };
    if (p.attrs.w) path.w = Number(p.attrs.w);
    if (p.attrs.h) path.h = Number(p.attrs.h);
    if (p.attrs.fill && p.attrs.fill !== 'norm') path.fill = p.attrs.fill;
    if (p.attrs.stroke === 'false') path.stroke = false;
    for (const c of kids(p)) {
      if (c.name === 'moveTo') path.c.push(['M', ...pt(c)]);
      else if (c.name === 'lnTo') path.c.push(['L', ...pt(c)]);
      else if (c.name === 'arcTo') path.c.push(['A', num(c.attrs.wR), num(c.attrs.hR), num(c.attrs.stAng), num(c.attrs.swAng)]);
      else if (c.name === 'quadBezTo') path.c.push(['Q', ...kids(c, 'pt').flatMap((q) => [num(q.attrs.x), num(q.attrs.y)])]);
      else if (c.name === 'cubicBezTo') path.c.push(['C', ...kids(c, 'pt').flatMap((q) => [num(q.attrs.x), num(q.attrs.y)])]);
      else if (c.name === 'close') path.c.push(['Z']);
      else throw new Error(`${shape.name}: unknown path command ${c.name}`);
    }
    return path;
  });
  out[shape.name] = def;
}
const names = Object.keys(out);
if (names.length !== 187) throw new Error(`expected 187 shapes, found ${names.length}`);
const head = `// The 187 preset shapes of the PowerPoint file format: their adjust values, guide formulas, handles,
// connection points, text rectangle and outline. Made by scripts/presets.mjs from the shape
// definitions of the Office Open XML standard (ECMA-376). Do not edit by hand.
// See licenses/ECMA-376.txt.
`;
writeFileSync(join(here, '..', 'app', 'js', 'core', 'presets.data.js'), `${head}export const PRESETS = ${JSON.stringify(out)};\n`);
console.log(`presets: ${names.length} shapes written`);
