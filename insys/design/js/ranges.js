// Number ranges typed by a person, such as "2-5, 8": the pages to export, the rows to delete.
// Shared by the InSys apps (each app copies this file into app/vendor/suite when it is installed),
// so that a range is typed the same way everywhere. It follows InSys PDF Editor, where ranges
// first appeared (its own copy is in app/js/pdfops.js).

/** One "3", "1-3", "8-" or "-4" to its zero-based numbers in order, or null when it is not valid. */
function parseRange(part, count) {
  const m = /^(\d+)?(?:(-)(\d+)?)?$/.exec(part);
  if (!m || (!m[1] && !m[3])) return null;
  const a = m[1] ? Number(m[1]) : 1;
  const b = m[2] ? (m[3] ? Number(m[3]) : count) : a;
  if (a < 1 || b > count || a > b) return null;
  return Array.from({ length: b - a + 1 }, (_, k) => a - 1 + k);
}
/** Typed any which way ("1 - 3", "1–3", "1 to 3", "1:3"), a range is brought to the plain "1-3". */
const tidyRanges = (text) => String(text).replace(/\s*(?:[-:‐-―]|\bto\b)\s*/gi, '-');
const parts = (text) => tidyRanges(text).split(/[,;\s]+/).filter(Boolean);

/** "1-3, 5, 8-" to sorted zero-based numbers, each once. `count` is the highest number there is.
 *  Returns null when the text is not valid. */
export function parseRanges(text, count) {
  const set = new Set();
  for (const part of parts(text)) {
    const list = parseRange(part, count);
    if (!list) return null;
    for (const i of list) set.add(i);
  }
  return set.size ? [...set].sort((x, y) => x - y) : null;
}

/** "1-3, 4-10, 11-" to one list of zero-based numbers for each range, in the order typed.
 *  Returns null when the text is not valid. */
export function parseGroups(text, count) {
  const groups = [];
  for (const part of parts(text)) {
    const list = parseRange(part, count);
    if (!list) return null;
    groups.push(list);
  }
  return groups.length ? groups : null;
}

/** Sorted zero-based numbers to the blocks that follow on from each other: [0,1,2,4] gives [[0,2],[4,4]]. */
export function toBlocks(indices) {
  const out = [];
  for (let i = 0; i < indices.length; i++) {
    let j = i;
    while (j + 1 < indices.length && indices[j + 1] === indices[j] + 1) j++;
    out.push([indices[i], indices[j]]);
    i = j;
  }
  return out;
}

/** Zero-based numbers to a compact "1-3, 5" list. */
export const formatRanges = (indices) => toBlocks(indices).map(([a, b]) => (b > a ? `${a + 1}-${b + 1}` : `${a + 1}`)).join(', ');
