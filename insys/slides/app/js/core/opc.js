// The outside of a PowerPoint file: a zip of "parts" tied together by relationship files.
import { parseXml, kids, attr, x, XML_HEAD } from './xml.js';

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const REL = {
  doc: `${R}/officeDocument`, slide: `${R}/slide`, layout: `${R}/slideLayout`, master: `${R}/slideMaster`, theme: `${R}/theme`,
  notes: `${R}/notesSlide`, notesMaster: `${R}/notesMaster`, image: `${R}/image`, link: `${R}/hyperlink`,
  presProps: `${R}/presProps`, viewProps: `${R}/viewProps`, tableStyles: `${R}/tableStyles`, app: `${R}/extended-properties`,
  core: `${PKG}/metadata/core-properties`, thumb: `${PKG}/metadata/thumbnail`, chart: `${R}/chart`,
  vba: 'http://schemas.microsoft.com/office/2006/relationships/vbaProject',
};
/** The last word of a relationship type: "slide", "image"... The two spellings of the standard end the same. */
export const relKind = (type) => String(type || '').slice(String(type || '').lastIndexOf('/') + 1);

const P = 'application/vnd.openxmlformats-officedocument.presentationml';
export const CT = {
  rels: 'application/vnd.openxmlformats-package.relationships+xml', xml: 'application/xml',
  slide: `${P}.slide+xml`, layout: `${P}.slideLayout+xml`, master: `${P}.slideMaster+xml`, notes: `${P}.notesSlide+xml`, notesMaster: `${P}.notesMaster+xml`,
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml', presProps: `${P}.presProps+xml`, viewProps: `${P}.viewProps+xml`, tableStyles: `${P}.tableStyles+xml`,
  core: 'application/vnd.openxmlformats-package.core-properties+xml', app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
};
/** The content type of the main part for each kind of file this app writes. */
export const MAIN_TYPES = {
  pptx: `${P}.presentation.main+xml`, potx: `${P}.template.main+xml`, ppsx: `${P}.slideshow.main+xml`,
  pptm: 'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml', potm: 'application/vnd.ms-powerpoint.template.macroEnabled.main+xml', ppsm: 'application/vnd.ms-powerpoint.slideshow.macroEnabled.main+xml',
};
export const kindOfMainType = (type) => Object.keys(MAIN_TYPES).find((k) => MAIN_TYPES[k] === type) || null;
export const isMacroKind = (kind) => /m$/.test(kind || '');

export const relsPathOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
/** A relationship's target, as written in the part `base`, to the full name of the part it means. */
export function resolveTarget(base, target) {
  if (target.startsWith('/')) return decodeName(target.slice(1));
  const parts = base.split('/');
  parts.pop();
  for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.' && seg !== '') parts.push(seg); }
  return decodeName(parts.join('/'));
}
const decodeName = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
/** The full name of a part as a target written in the part `from`. */
export function relativeTarget(from, to) {
  const a = from.split('/'); a.pop();
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].map((s) => (s === '..' ? s : encodeURI(s))).join('/');
}
/** A relationships file as { id: { type, target, mode } }, targets as full part names (or the address, for outside ones). */
export function parseRels(text, base) {
  const out = {};
  if (!text) return out;
  let root;
  try { root = parseXml(text); } catch { return out; }
  for (const r of kids(root)) {
    if (!/Relationship$/.test(r.name)) continue;
    const mode = attr(r, 'TargetMode') === 'External' ? 'External' : 'Internal';
    const target = attr(r, 'Target', '');
    out[attr(r, 'Id', '')] = { type: attr(r, 'Type', ''), target: mode === 'External' ? target : resolveTarget(base, target), mode };
  }
  return out;
}
/** A relationships file from [{ id, type, target, mode }], for the part `base` ('' for the file's own). */
export function writeRels(list, base) {
  return XML_HEAD + x('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' },
    list.map((r) => x('Relationship', { Id: r.id, Type: r.type, Target: r.mode === 'External' ? r.target : base === '' ? r.target : relativeTarget(base, r.target), TargetMode: r.mode === 'External' ? 'External' : null })));
}
export const extOf = (path) => (/\.([A-Za-z0-9]+)$/.exec(path) || [, ''])[1].toLowerCase();
