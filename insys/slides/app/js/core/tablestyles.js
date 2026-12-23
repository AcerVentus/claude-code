// Table styles: the looks a table can take (header row, banded rows, borders), written into the
// file in the form PowerPoint reads. A file brings the definitions of the styles its tables use;
// the ones here are the styles InSys Slides offers for new tables.
import { x } from './xml.js';
import { scheme } from './units.js';
import { DEFAULT_TABLE_STYLE } from './model.js';
import { writeColor, writeFill, writeLine } from './dml-write.js';

export const STYLE_PARTS = ['wholeTbl', 'band1H', 'band2H', 'band1V', 'band2V', 'lastCol', 'firstCol', 'lastRow', 'seCell', 'swCell', 'firstRow', 'neCell', 'nwCell'];
const BORDERS = ['left', 'right', 'top', 'bottom', 'insideH', 'insideV', 'tl2br', 'tr2bl'];
const solid = (name, m) => ({ t: 'solid', c: scheme(name, m) });
const ln = (name, w = 12700, m) => ({ w, cmpd: 'sng', fill: solid(name, m) });
const NONE = { fill: { t: 'none' } };
const all = (line) => ({ left: line, right: line, top: line, bottom: line, insideH: line, insideV: line });

/** PowerPoint's "Medium Style 2": a filled header, banded rows, white lines between cells. */
function medium(id, name, a) {
  const head = { text: { b: true, color: scheme('lt1') }, fill: solid(a) };
  return {
    id, name, parts: {
      wholeTbl: { text: { color: scheme('dk1') }, borders: all(ln('lt1')), fill: solid(a, [['tint', 20000]]) },
      band1H: { fill: solid(a, [['tint', 40000]]) }, band2H: {}, band1V: { fill: solid(a, [['tint', 40000]]) }, band2V: {},
      lastCol: { ...head }, firstCol: { ...head },
      lastRow: { ...head, borders: { top: ln('lt1', 38100) } }, firstRow: { ...head, borders: { bottom: ln('lt1', 38100) } },
    },
  };
}
/** Light: no fill, a rule under the header and around the table, lightly banded rows. */
function light(id, name, a) {
  return {
    id, name, parts: {
      wholeTbl: { text: { color: scheme('tx1') }, borders: { left: NONE, right: NONE, top: ln(a), bottom: ln(a), insideH: NONE, insideV: NONE } },
      band1H: { fill: solid(a, [['tint', 20000]]) }, band2H: {}, band1V: { fill: solid(a, [['tint', 20000]]) }, band2V: {},
      lastCol: { text: { b: true } }, firstCol: { text: { b: true } },
      lastRow: { text: { b: true }, borders: { top: ln(a) } }, firstRow: { text: { b: true, color: scheme(a === 'tx1' ? 'tx1' : a, a === 'tx1' ? null : [['shade', 75000]]) }, borders: { bottom: ln(a, 19050) } },
    },
  };
}
/** Grid: every cell outlined, a tinted header. */
function grid(id, name, a) {
  return {
    id, name, parts: {
      wholeTbl: { text: { color: scheme('tx1') }, borders: all(ln(a, 12700, a === 'tx1' ? [['tint', 50000]] : [['tint', 70000]])) },
      band1H: { fill: solid(a, [['tint', 15000]]) }, band2H: {}, band1V: { fill: solid(a, [['tint', 15000]]) }, band2V: {},
      lastCol: { text: { b: true } }, firstCol: { text: { b: true } },
      lastRow: { text: { b: true }, borders: { top: ln(a, 19050) } }, firstRow: { text: { b: true }, fill: solid(a, [['tint', 30000]]), borders: { bottom: ln(a, 19050) } },
    },
  };
}
/** Dark: light text on the accent colour, a darker header. */
function dark(id, name, a) {
  const head = { text: { b: true, color: scheme('lt1') }, fill: solid(a, [['shade', 60000]]) };
  return {
    id, name, parts: {
      wholeTbl: { text: { color: scheme('lt1') }, borders: all(NONE), fill: solid(a) },
      band1H: { fill: solid(a, [['shade', 85000]]) }, band2H: {}, band1V: { fill: solid(a, [['shade', 85000]]) }, band2V: {},
      lastCol: { ...head }, firstCol: { ...head }, lastRow: { ...head, borders: { top: ln('lt1', 19050) } }, firstRow: { ...head, borders: { bottom: ln('lt1', 19050) } },
    },
  };
}
const own = (family, n) => `{1A5F${String(family).padStart(2, '0')}${String(n).padStart(2, '0')}-49E5-4D5E-8C3A-1D5E00C0FFEE}`;
/** The styles InSys Slides offers, in the order the style gallery shows them. */
export const TABLE_STYLES = (() => {
  const out = [];
  out.push({ id: own(0, 0), name: 'Plain', parts: { wholeTbl: { text: { color: scheme('tx1') }, borders: all(NONE) } } });
  out.push({ id: own(0, 1), name: 'Plain grid', parts: { wholeTbl: { text: { color: scheme('tx1') }, borders: all(ln('tx1')) }, firstRow: { text: { b: true } } } });
  for (let n = 1; n <= 6; n++) out.push(n === 1 ? medium(DEFAULT_TABLE_STYLE, 'Medium Style 2 - Accent 1', 'accent1') : medium(own(1, n), `Medium - Accent ${n}`, `accent${n}`));
  for (let n = 1; n <= 6; n++) out.push(light(own(2, n), `Light - Accent ${n}`, `accent${n}`));
  for (let n = 1; n <= 6; n++) out.push(grid(own(3, n), `Grid - Accent ${n}`, `accent${n}`));
  for (let n = 1; n <= 6; n++) out.push(dark(own(4, n), `Dark - Accent ${n}`, `accent${n}`));
  out.push(light(own(2, 0), 'Light - Text', 'tx1'), grid(own(3, 0), 'Grid - Text', 'tx1'));
  return out;
})();
const BY_ID = new Map(TABLE_STYLES.map((s) => [s.id, s]));
/** A table style by its id: the file's own definition first, then the ones above. */
export const tableStyle = (deck, id) => (id ? (deck.tableStyles && deck.tableStyles[id]) || BY_ID.get(id) || null : null);

export function writeTableStyle(s, ctx) {
  const part = (name) => {
    const p = s.parts[name];
    if (!p) return '';
    const tx = p.text ? x('a:tcTxStyle', { b: p.text.b === undefined ? null : p.text.b ? 'on' : 'off', i: p.text.i === undefined ? null : p.text.i ? 'on' : 'off' },
      x('a:fontRef', { idx: p.text.font || 'minor' }, '<a:prstClr val="black"/>'), p.text.color ? writeColor(p.text.color) : '') : '';
    const bdr = x('a:tcBdr', null, BORDERS.map((b) => {
      const v = p.borders && p.borders[b];
      if (!v) return '';
      return x(`a:${b}`, null, v.ref ? x('a:lnRef', { idx: v.ref.idx }, v.ref.color ? writeColor(v.ref.color) : '') : writeLine(v, ctx) || '<a:ln/>');
    }));
    const fill = p.fill ? x('a:fill', null, writeFill(p.fill, ctx)) : p.fillRef ? x('a:fillRef', { idx: p.fillRef.idx }, p.fillRef.color ? writeColor(p.fillRef.color) : '') : '';
    return x(`a:${name}`, null, tx, x('a:tcStyle', null, bdr, fill));
  };
  return x('a:tblStyle', { styleId: s.id, styleName: s.name || 'Style' }, s.bg ? x('a:tblBg', null, x('a:fill', null, writeFill(s.bg, ctx))) : '', STYLE_PARTS.map(part));
}

/**
 * How one cell of a table looks before its own settings: { fill, text: { b, i, color }, borders:
 * { l, r, t, b } } from the table's style and which of its options are on (header row, bands...).
 */
export function styledCell(deck, table, r, c) {
  const style = tableStyle(deck, table.look && table.look.styleId);
  const out = { fill: null, text: {}, borders: {} };
  if (!style) return out;
  const look = table.look || {};
  const rows = table.rows.length, cols = table.cols.length;
  const span = table.rows[r].cells[c] || {};
  const r1 = r + (span.rowSpan || 1) - 1, c1 = c + (span.gridSpan || 1) - 1;
  const isFirstRow = look.firstRow && r === 0, isLastRow = look.lastRow && r1 === rows - 1 && rows > 1;
  const isFirstCol = look.firstCol && c === 0, isLastCol = look.lastCol && c1 === cols - 1 && cols > 1;
  const names = ['wholeTbl'];
  if (look.bandCol && !isFirstCol && !isLastCol) names.push((c - (look.firstCol ? 1 : 0)) % 2 === 0 ? 'band1V' : 'band2V');
  if (look.bandRow && !isFirstRow && !isLastRow) names.push((r - (look.firstRow ? 1 : 0)) % 2 === 0 ? 'band1H' : 'band2H');
  if (isLastCol) names.push('lastCol');
  if (isFirstCol) names.push('firstCol');
  if (isLastRow) names.push('lastRow');
  if (isFirstRow) names.push('firstRow');
  if (isLastRow && isLastCol) names.push('seCell');
  if (isLastRow && isFirstCol) names.push('swCell');
  if (isFirstRow && isLastCol) names.push('neCell');
  if (isFirstRow && isFirstCol) names.push('nwCell');
  const edge = { l: c === 0, r: c1 === cols - 1, t: r === 0, b: r1 === rows - 1 };
  for (const name of names) {
    const p = style.parts[name];
    if (!p) continue;
    if (p.fill) out.fill = p.fill; else if (p.fillRef) out.fill = { ref: p.fillRef };
    if (p.text) Object.assign(out.text, p.text);
    const b = p.borders || {};
    // a part's borders are for its own outside; "inside" lines of the whole table fall between cells
    const whole = name === 'wholeTbl';
    const pick = (side, outer, inner) => { const v = whole ? (edge[side] ? b[outer] : b[inner]) : b[outer]; if (v) out.borders[side] = v; };
    pick('l', 'left', 'insideV'); pick('r', 'right', 'insideV'); pick('t', 'top', 'insideH'); pick('b', 'bottom', 'insideH');
  }
  return out;
}
