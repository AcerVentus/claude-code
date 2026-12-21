// Working out the numbers and bullets of list paragraphs, numbered headings and captions.
import { resolveStyle, defaultParaStyle } from './model.js';

export function toRoman(n) {
  if (n <= 0 || n >= 4000) return String(n);
  const map = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}
/** 1 -> A, 26 -> Z, 27 -> AA, 28 -> BB (the way Word counts with letters). */
export function toLetters(n) {
  if (n <= 0) return String(n);
  const ch = String.fromCharCode(65 + ((n - 1) % 26));
  return ch.repeat(Math.floor((n - 1) / 26) + 1);
}
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function toWords(n) {
  if (n < 0 || n > 9999) return String(n);
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${toWords(n % 100)}` : ''}`;
  return `${ONES[Math.floor(n / 1000)]} thousand${n % 1000 ? ` ${toWords(n % 1000)}` : ''}`;
}
function toOrdinal(n) {
  const v = n % 100;
  const s = v >= 11 && v <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${s}`;
}
/** A number written in one of the formats Word files name. */
export function formatNumber(n, fmt) {
  switch (fmt) {
    case 'lowerLetter': return toLetters(n).toLowerCase();
    case 'upperLetter': return toLetters(n);
    case 'lowerRoman': return toRoman(n).toLowerCase();
    case 'upperRoman': return toRoman(n);
    case 'decimalZero': return n < 10 ? `0${n}` : String(n);
    case 'ordinal': return toOrdinal(n);
    case 'cardinalText': return toWords(n);
    case 'none': return '';
    case 'bullet': return '';
    default: return String(n);
  }
}
export const NUMBER_FORMATS = [
  ['decimal', '1, 2, 3'], ['lowerLetter', 'a, b, c'], ['upperLetter', 'A, B, C'], ['lowerRoman', 'i, ii, iii'], ['upperRoman', 'I, II, III'], ['decimalZero', '01, 02, 03'],
];

/** The list a paragraph belongs to: its own setting, or else its style's. { numId, level } or null. */
export function paraNumbering(doc, attrs) {
  const own = attrs.pPr && attrs.pPr.numbering;
  if (own !== undefined) return own && own.numId && own.numId !== '0' ? own : null;
  const styles = doc.attrs.styles;
  const st = resolveStyle(styles, styles[attrs.style] ? attrs.style : defaultParaStyle(styles));
  const n = st.pPr.numbering;
  return n && n.numId && n.numId !== '0' ? n : null;
}

/**
 * A counter that hands out list markers as paragraphs go by in document order.
 * next(numId, level) returns { text, def } for the paragraph, or null when the list is not defined.
 */
export function listCounter(numbering) {
  const state = new Map(); // numId -> counters per level (undefined = not started)
  return {
    next(numId, lvl) {
      const def = numbering[numId];
      if (!def || !def.levels) return null;
      lvl = Math.max(0, Math.min(8, lvl | 0));
      const L = def.levels[lvl] || def.levels[def.levels.length - 1];
      if (!L) return null;
      let c = state.get(numId);
      if (!c) { c = new Array(9).fill(undefined); state.set(numId, c); }
      c[lvl] = c[lvl] === undefined ? (L.start ?? 1) : c[lvl] + 1;
      for (let k = lvl + 1; k < 9; k++) c[k] = undefined;
      // A deeper level met before its parents counts them as started ("1.1" not "0.1").
      for (let k = 0; k < lvl; k++) if (c[k] === undefined) c[k] = (def.levels[k] && def.levels[k].start) ?? 1;
      if (L.fmt === 'bullet') return { text: L.text || '•', def: L, count: c[lvl] };
      const textOut = String(L.text ?? `%${lvl + 1}.`).replace(/%(\d)/g, (_, d) => {
        const k = Number(d) - 1;
        const lk = def.levels[k] || L;
        const fmt = L.isLgl && k !== lvl ? 'decimal' : lk.fmt;
        return formatNumber(c[k] ?? (lk.start ?? 1), fmt === 'bullet' ? 'decimal' : fmt);
      });
      return { text: textOut, def: L, count: c[lvl] };
    },
  };
}

/**
 * Walk a JSON document and give every paragraph that is in a list its marker.
 * Returns a Map from the paragraph node (by identity) to { text, def, numId, level }.
 * Deleted paragraphs (tracked) still count, as they do in Word until the change is accepted.
 */
export function computeMarkers(doc) {
  const counter = listCounter(doc.attrs.numbering || {});
  const out = new Map();
  const visit = (node) => {
    if (node.type === 'paragraph') {
      const n = paraNumbering(doc, node.attrs);
      if (n) {
        const m = counter.next(n.numId, n.level || 0);
        if (m) out.set(node, { ...m, numId: n.numId, level: n.level || 0 });
      }
      return;
    }
    if (node.content) for (const c of node.content) visit(c);
  };
  visit(doc);
  return out;
}
