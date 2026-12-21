// Reading an .xlsx file into a workbook. What the app cannot hold is listed in `warnings`.
import { unzipSync, strFromU8 } from '../../vendor/fflate.js';
import { scanXml, parseXml, kid, kids, find, all, textOf } from './xml.js';
import { MAX_ROWS, MAX_COLS, parseCellName, parseRangeName, rangeName, quoteSheet } from './refs.js';
import { errFromCode, ymdToSerial } from './values.js';
import { BUILTIN_FORMATS, isDateFormat } from './numfmt.js';
import { tokenize, shiftFormula, formulaFromFile, formulaRefs } from './formula.js';
import { FUNCS } from './eval.js';
import { Workbook } from './model.js';
import { PALETTE } from './chart.js';
import { INSYS_NS, PX_PER_CHAR } from './xlsx-write.js';

export class FileError extends Error {}

const INDEXED = ['000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF', '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080', '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF', '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696', '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333'];
const DEFAULT_THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];

function tintHex(hex, tint) {
  if (!tint) return hex;
  let r = parseInt(hex.slice(0, 2), 16) / 255, g = parseInt(hex.slice(2, 4), 16) / 255, b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const hue = (p, q, t) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  if (s === 0) r = g = b = l;
  else { const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; r = hue(p, q, h + 1 / 3); g = hue(p, q, h); b = hue(p, q, h - 1 / 3); }
  const to = (x) => Math.max(0, Math.min(255, Math.round(x * 255))).toString(16).padStart(2, '0');
  return to(r) + to(g) + to(b);
}

class Package {
  constructor(bytes) {
    if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) throw new FileError('This file is either protected with a password or in the old .xls format. InSys Sheets opens .xlsx, .csv and .tsv files.');
    let files;
    try { files = unzipSync(bytes); } catch { throw new FileError('This file is not a spreadsheet InSys Sheets can read. It may be damaged.'); }
    this.files = files;
    this.lower = new Map(Object.keys(files).map((k) => [k.toLowerCase(), k]));
  }
  has(path) { return this.lower.has(path.toLowerCase()); }
  text(path) {
    const k = this.lower.get(path.toLowerCase());
    if (!k) return null;
    const s = strFromU8(this.files[k]);
    return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
  }
  xml(path) { const t = this.text(path); return t === null ? null : parseXml(t); }
  /** The relationships of a part: id -> { type, target (a full path inside the file), external }. */
  rels(part) {
    const i = part.lastIndexOf('/');
    const dir = i < 0 ? '' : part.slice(0, i), name = part.slice(i + 1);
    const root = this.xml(`${dir ? `${dir}/` : ''}_rels/${name}.rels`);
    const out = new Map();
    for (const r of kids(root, 'Relationship')) {
      const external = r.attrs.TargetMode === 'External';
      out.set(r.attrs.Id, { type: (r.attrs.Type || '').split('/').pop(), target: external ? r.attrs.Target : resolvePath(dir, r.attrs.Target || ''), external });
    }
    return out;
  }
  paths() { return Object.keys(this.files); }
}
function resolvePath(dir, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir ? dir.split('/') : [];
  for (const p of target.split('/')) { if (p === '..') parts.pop(); else if (p !== '.' && p !== '') parts.push(p); }
  return parts.join('/');
}

// ---- styles -----------------------------------------------------------------------------------------------------------
function readStyles(pkg, path, themeColors, wb) {
  const root = path ? pkg.xml(path) : null;
  const numFmts = new Map(Object.entries(BUILTIN_FORMATS).map(([id, code]) => [Number(id), code]));
  for (const n of kids(kid(root, 'numFmts'), 'numFmt')) numFmts.set(Number(n.attrs.numFmtId), n.attrs.formatCode || 'General');
  const palette = INDEXED.slice();
  kids(find(root, 'colors', 'indexedColors'), 'rgbColor').forEach((c, i) => { if (c.attrs.rgb) palette[i] = c.attrs.rgb.slice(-6); });
  const color = (node) => {
    if (!node) return null;
    const a = node.attrs;
    let hex = null;
    if (a.rgb) hex = a.rgb.length === 8 ? a.rgb.slice(2) : a.rgb.padStart(6, '0').slice(-6);
    else if (a.theme !== undefined) hex = themeColors[Number(a.theme)] || null;
    else if (a.indexed !== undefined) { const i = Number(a.indexed); hex = i < 64 ? palette[i] : null; }
    if (!hex || !/^[0-9a-fA-F]{6}$/.test(hex)) return null;
    if (a.tint) hex = tintHex(hex, Number(a.tint));
    return `#${hex.toLowerCase()}`;
  };
  const fontOf = (f) => {
    const on = (name) => { const k = kid(f, name); return !!k && k.attrs.val !== '0' && k.attrs.val !== 'false'; };
    const u = kid(f, 'u');
    return { bold: on('b'), italic: on('i'), strike: on('strike'), underline: !!u && u.attrs.val !== 'none', size: Number((kid(f, 'sz') || { attrs: {} }).attrs.val) || 11, font: (kid(f, 'name') || kid(f, 'rFont') || { attrs: {} }).attrs.val || '', color: color(kid(f, 'color')) };
  };
  const fonts = kids(kid(root, 'fonts'), 'font').map(fontOf);
  const base = fonts[0] || { size: 11, font: 'Calibri' };
  const fills = kids(kid(root, 'fills'), 'fill').map((f) => {
    const p = kid(f, 'patternFill');
    if (!p || !p.attrs.patternType || p.attrs.patternType === 'none') return null;
    if (p.attrs.patternType === 'solid') return color(kid(p, 'fgColor')) || null;
    return null; // hatched patterns are not shown
  });
  const borders = kids(kid(root, 'borders'), 'border').map((b) => {
    const out = {};
    for (const [tag, side] of [['left', 'l'], ['right', 'r'], ['top', 't'], ['bottom', 'b'], ['start', 'l'], ['end', 'r']]) {
      const n = kid(b, tag);
      if (n && n.attrs.style && n.attrs.style !== 'none') out[side] = { style: n.attrs.style, color: color(kid(n, 'color')) || '#000000' };
    }
    return Object.keys(out).length ? out : null;
  });
  const styleFromFont = (f, st) => {
    if (!f) return;
    if (f.bold) st.bold = true;
    if (f.italic) st.italic = true;
    if (f.underline) st.underline = true;
    if (f.strike) st.strike = true;
    if (f.color && f.color !== '#000000') st.color = f.color;
  };
  const xfs = kids(kid(root, 'cellXfs'), 'xf');
  const ids = new Array(xfs.length);
  const formats = new Array(xfs.length);
  const styleId = (i) => {
    if (!(i >= 0) || i >= xfs.length) return 0;
    if (ids[i] !== undefined) return ids[i];
    const a = xfs[i].attrs, st = {};
    const f = fonts[Number(a.fontId) || 0];
    styleFromFont(f, st);
    if (f && f.size !== base.size) st.size = f.size;
    if (f && f.font && f.font !== base.font) st.font = f.font;
    const fill = fills[Number(a.fillId) || 0];
    if (fill) st.fill = fill;
    const border = borders[Number(a.borderId) || 0];
    if (border) st.border = border;
    const code = numFmts.get(Number(a.numFmtId) || 0);
    if (code && code !== 'General') st.fmt = code;
    const al = kid(xfs[i], 'alignment');
    if (al) {
      const h = al.attrs.horizontal;
      if (h === 'left' || h === 'center' || h === 'right' || h === 'justify') st.align = h;
      else if (h === 'centerContinuous' || h === 'distributed') st.align = 'center';
      const v = al.attrs.vertical;
      if (v === 'top') st.valign = 'top'; else if (v === 'center' || v === 'distributed' || v === 'justify') st.valign = 'middle';
      if (al.attrs.wrapText === '1' || al.attrs.wrapText === 'true') st.wrap = true;
      if (Number(al.attrs.indent) > 0) st.indent = Math.min(15, Number(al.attrs.indent));
      const rot = Number(al.attrs.textRotation);
      if (rot > 0 && rot <= 90) st.rotate = rot; else if (rot > 90 && rot <= 180) st.rotate = 90 - rot;
    }
    const pr = kid(xfs[i], 'protection');
    if (pr && (pr.attrs.locked === '0' || pr.attrs.locked === 'false')) st.unlocked = true;
    formats[i] = st.fmt || 'General';
    return (ids[i] = wb.styleId(st));
  };
  const dxfs = kids(kid(root, 'dxfs'), 'dxf').map((d) => {
    const st = {};
    const f = kid(d, 'font');
    if (f) { const ff = fontOf(f); styleFromFont(ff, st); if (ff.color) st.color = ff.color; }
    const p = find(d, 'fill', 'patternFill');
    if (p) { const c = color(kid(p, 'bgColor')) || color(kid(p, 'fgColor')); if (c) st.fill = c; }
    return st;
  });
  return { styleId, formatOf: (i) => { styleId(i); return formats[i] || 'General'; }, dxfs, color };
}

function readTheme(pkg, path) {
  const root = path ? pkg.xml(path) : null;
  const scheme = find(root, 'themeElements', 'clrScheme');
  if (!scheme) return DEFAULT_THEME;
  const list = scheme.kids.map((k) => { const c = k.kids[0]; return c ? (c.attrs.lastClr || c.attrs.val || '000000') : '000000'; });
  if (list.length < 4) return DEFAULT_THEME;
  return [list[1], list[0], list[3], list[2], ...list.slice(4)];
}

function readStrings(pkg, path) {
  const text = path ? pkg.text(path) : null;
  const out = [];
  if (!text) return out;
  let cur = null, inT = false, skip = 0;
  scanXml(text, {
    open(name) { if (name === 'si') cur = ''; else if (name === 'rPh') skip++; else if (name === 't' && !skip) inT = true; },
    close(name) { if (name === 'si') { out.push(cur || ''); cur = null; } else if (name === 'rPh') skip--; else if (name === 't') inT = false; },
    text(t) { if (inT && cur !== null) cur += t; },
  });
  return out;
}

// ---- one sheet --------------------------------------------------------------------------------------------------------
const sqrefRanges = (s) => String(s || '').trim().split(/\s+/).map((p) => parseRangeName(p)).filter(Boolean)
  .map((g) => ({ r1: g.r1, c1: g.c1, r2: Math.min(g.r2, MAX_ROWS - 1), c2: Math.min(g.c2, MAX_COLS - 1) }));
function isoToSerial(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d(?:\.\d+)?))?)?/.exec(s);
  if (!m) return null;
  return ymdToSerial(Number(m[1]), Number(m[2]), Number(m[3])) + (m[4] ? (Number(m[4]) * 3600 + Number(m[5]) * 60 + Number(m[6] || 0)) / 86400 : 0);
}
const CF_TEXT_OPS = { containsText: 'contains', notContainsText: 'notContains', beginsWith: 'beginsWith', endsWith: 'endsWith' };
const CF_SIMPLE = { duplicateValues: 'duplicate', uniqueValues: 'unique', containsBlanks: 'blanks', notContainsBlanks: 'noBlanks', containsErrors: 'errors', notContainsErrors: 'noErrors' };

function readSheet(pkg, path, sheet, ctx) {
  const { wb, styles, strings, note } = ctx;
  const text = pkg.text(path);
  if (text === null) return;
  const rels = pkg.rels(path);
  const shared = new Map();   // shared formula index -> { f, r, c }
  const arrays = [];          // ranges that array formulas fill
  const tree = [];            // the elements after the cells, kept as small trees
  let badFormulas = 0;
  let r = -1, c = -1, row = null, cell = null, capture = null, buf = '', inData = false, node = null;
  const stack = [];
  let nextRow = 0, nextCol = 0;
  const date1904 = ctx.date1904;
  const usable = (f) => {
    let toks;
    try { toks = tokenize(f); } catch { return false; }
    for (const t of toks) if (t.t === 'func' && !FUNCS.has(String(t.v).toUpperCase())) { ctx.unknown.add(String(t.v).toUpperCase()); return false; }
    return true;
  };
  const finishCell = () => {
    const x = cell;
    cell = null;
    if (r >= MAX_ROWS || c >= MAX_COLS) return;
    const s = styles.styleId(x.s);
    let v = null;
    if (x.v !== null) {
      switch (x.t) {
        case 's': v = strings[Number(x.v)] ?? ''; break;
        case 'str': case 'inlineStr': v = x.v; break;
        case 'b': v = x.v === '1' || x.v === 'true'; break;
        case 'e': v = errFromCode(x.v) || errFromCode('#VALUE!'); break;
        case 'd': v = isoToSerial(x.v); if (v === null) v = x.v; break;
        default: { const n = Number(x.v); v = x.v.trim() === '' || Number.isNaN(n) ? x.v : n; }
      }
      if (v === '' && x.t !== 'str') v = null;
    }
    if (date1904 && typeof v === 'number' && isDateFormat(styles.formatOf(x.s))) v += 1462;
    let f;
    if (x.f !== null) {
      const fa = x.fa;
      if (fa.t === 'shared' && fa.si !== undefined) {
        if (x.f !== '') { f = formulaFromFile(x.f); shared.set(fa.si, { f, r, c }); }
        else { const m = shared.get(fa.si); if (m) { try { f = shiftFormula(m.f, r - m.r, c - m.c); } catch { f = undefined; } } }
      } else if (fa.t === 'dataTable') { note('tables', 'What-if data tables are kept as plain values.'); }
      else if (x.f !== '') {
        f = formulaFromFile(x.f);
        if (fa.t === 'array' && fa.ref) { const g = parseRangeName(fa.ref); if (g && (g.r1 !== g.r2 || g.c1 !== g.c2)) arrays.push({ g, r, c }); }
      }
      if (f !== undefined && f.startsWith('=')) f = f.slice(1);
      if (f !== undefined && !usable(f)) { f = undefined; badFormulas++; }
    }
    if (f === undefined && v === null && !s) return;
    if (!row) row = sheet.rows[r] = sheet.rows[r] || [];
    row[c] = { v: f !== undefined ? null : v, f, s };
    if (ctx.keepCached && f !== undefined) row[c].cached = v;
    if (c >= sheet.maxCol) sheet.maxCol = c + 1;
  };
  scanXml(text, {
    open(name, attrs, self) {
      if (inData) {
        if (name === 'c') {
          const ref = attrs.r ? parseCellName(attrs.r) : null;
          if (ref) { c = ref.c; if (ref.r !== r && r < 0) r = ref.r; } else c = nextCol;
          nextCol = c + 1;
          cell = { s: attrs.s === undefined ? -1 : Number(attrs.s), t: attrs.t || 'n', v: null, f: null, fa: null };
        } else if (name === 'row') {
          r = attrs.r ? Number(attrs.r) - 1 : nextRow;
          nextRow = r + 1; nextCol = 0; row = null;
          if (r < MAX_ROWS) {
            if (attrs.ht !== undefined && (attrs.customHeight === '1' || attrs.customHeight === 'true')) sheet.rowHeights.set(r, Math.max(1, Math.round(Number(attrs.ht) / 0.75)));
            if (attrs.hidden === '1' || attrs.hidden === 'true') sheet.hiddenRows.set(r, 1);
            if (attrs.s !== undefined && (attrs.customFormat === '1' || attrs.customFormat === 'true')) { const id = styles.styleId(Number(attrs.s)); if (id) sheet.rowStyles.set(r, id); }
          }
        } else if (cell) {
          if (name === 'v' || name === 't') { capture = name; buf = ''; }
          else if (name === 'f') { capture = 'f'; buf = ''; cell.fa = attrs; cell.f = ''; }
          else if (name === 'rPh') capture = null;
        }
        return;
      }
      if (name === 'sheetData') { inData = !self; return; }
      if (name === 'worksheet') return;
      const n = { name, attrs, kids: [], text: '' };
      if (stack.length) stack[stack.length - 1].kids.push(n); else tree.push(n);
      stack.push(n);
      node = n;
    },
    close(name) {
      if (inData) {
        if (name === 'c') { if (cell) finishCell(); }
        else if (name === 'v') { if (cell && capture === 'v') cell.v = buf; capture = null; }
        else if (name === 't') { if (cell && capture === 't') cell.v = (cell.v || '') + buf; capture = null; }
        else if (name === 'f') { if (cell && capture === 'f') cell.f = buf; capture = null; }
        else if (name === 'sheetData') inData = false;
        return;
      }
      if (name === 'worksheet' || name === 'sheetData') return;
      stack.pop();
      node = stack[stack.length - 1] || null;
    },
    text(t) { if (inData) { if (capture) buf += t; } else if (node) node.text += t; },
  });
  // cells that only hold the saved results of an array formula would block that formula
  for (const a of arrays) {
    const g = a.g;
    for (let rr = g.r1; rr <= Math.min(g.r2, sheet.rows.length - 1); rr++) {
      const line = sheet.rows[rr];
      if (!line) continue;
      for (let cc = g.c1; cc <= Math.min(g.c2, line.length - 1); cc++) {
        const x = line[cc];
        if (!x || (rr === a.r && cc === a.c) || x.f !== undefined) continue;
        if (x.s) x.v = null; else line[cc] = undefined;
      }
    }
  }
  if (badFormulas) ctx.badFormulas += badFormulas;

  const top = (name) => tree.find((n) => n.name === name);
  const tops = (name) => tree.filter((n) => n.name === name);
  const on = (v) => v === '1' || v === 'true';
  // sheet properties and view
  const tab = find(top('sheetPr'), 'tabColor');
  if (tab) sheet.tabColor = styles.color(tab);
  const view = find(top('sheetViews'), 'sheetView');
  if (view) {
    if (view.attrs.showGridLines === '0' || view.attrs.showGridLines === 'false') sheet.showGrid = false;
    const z = Number(view.attrs.zoomScale);
    if (z >= 10 && z <= 400 && z !== 100) sheet.zoom = z / 100;
    if (on(view.attrs.tabSelected) && ctx.activeFromTab < 0) ctx.activeFromTab = ctx.index;
    const pane = kid(view, 'pane');
    if (pane && (pane.attrs.state === 'frozen' || pane.attrs.state === 'frozenSplit')) sheet.freeze = { rows: Math.max(0, Math.min(MAX_ROWS - 1, Math.round(Number(pane.attrs.ySplit) || 0))), cols: Math.max(0, Math.min(MAX_COLS - 1, Math.round(Number(pane.attrs.xSplit) || 0))) };
    else if (pane) note('split', 'Split panes are not kept.');
    const sel = kids(view, 'selection').pop();
    const at = sel && sel.attrs.activeCell ? parseCellName(sel.attrs.activeCell) : null;
    if (at) sheet.view.sel = { r: at.r, c: at.c };
  }
  const fp = top('sheetFormatPr');
  if (fp) {
    const w = Number(fp.attrs.defaultColWidth);
    if (w > 0) sheet.defColW = Math.max(8, Math.min(1000, Math.round(w * PX_PER_CHAR)));
    else sheet.defColW = (Number(fp.attrs.baseColWidth) || 8) * PX_PER_CHAR + 8; // Excel's own default: 8 characters plus padding, 64 pixels
    const h = Number(fp.attrs.defaultRowHeight);
    if (h > 0) sheet.defRowH = Math.max(4, Math.min(500, Math.round(h / 0.75)));
  } else { sheet.defColW = 64; sheet.defRowH = 20; }
  for (const col of kids(top('cols'), 'col')) {
    const min = Math.max(1, Number(col.attrs.min) || 1) - 1, max = Math.min(MAX_COLS, Number(col.attrs.max) || min + 1) - 1;
    const width = col.attrs.width !== undefined ? Math.max(0, Math.min(2000, Math.round(Number(col.attrs.width) * PX_PER_CHAR))) : null;
    const sid = col.attrs.style !== undefined ? styles.styleId(Number(col.attrs.style)) : 0;
    const hidden = on(col.attrs.hidden);
    if (max - min > 1024) { // "all the columns from here on": taken as the sheet's default width
      if (width && on(col.attrs.customWidth) && !hidden) sheet.defColW = width;
      continue;
    }
    for (let i = min; i <= max; i++) {
      if (width !== null && width > 0 && (on(col.attrs.customWidth) || width !== sheet.defColW)) sheet.colWidths.set(i, width);
      if (sid) sheet.colStyles.set(i, sid);
      if (hidden || width === 0) sheet.hiddenCols.add(i);
    }
  }
  for (const m of kids(top('mergeCells'), 'mergeCell')) { const g = parseRangeName(m.attrs.ref || ''); if (g && (g.r1 !== g.r2 || g.c1 !== g.c2) && !sheet.merges.some((o) => o.r1 <= g.r2 && g.r1 <= o.r2 && o.c1 <= g.c2 && g.c1 <= o.c2)) sheet.merges.push({ r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2 }); }
  // filter
  const af = top('autoFilter');
  const afRange = af ? parseRangeName(af.attrs.ref || '') : null;
  if (afRange) {
    const cols = {};
    for (const fc of kids(af, 'filterColumn')) {
      const off = Number(fc.attrs.colId) || 0;
      const fl = kid(fc, 'filters'), cf = kid(fc, 'customFilters'), t10 = kid(fc, 'top10');
      if (fl && !kid(fl, 'dateGroupItem')) cols[off] = { kind: 'values', values: kids(fl, 'filter').map((x) => x.attrs.val ?? ''), blanks: on(fl.attrs.blank) };
      else if (cf) cols[off] = { kind: 'custom', and: on(cf.attrs.and), tests: kids(cf, 'customFilter').map((x) => ({ op: x.attrs.operator || 'equal', val: x.attrs.val ?? '' })) };
      else if (t10) cols[off] = { kind: 'top', top: !(t10.attrs.top === '0' || t10.attrs.top === 'false'), percent: on(t10.attrs.percent), val: Number(t10.attrs.val) || 10 };
      else note('filterKinds', 'Filters by colour, by date group or by a moving rule are not kept. The rows they hid stay hidden.');
    }
    sheet.filter = { range: { r1: afRange.r1, c1: afRange.c1, r2: afRange.r2, c2: afRange.c2 }, cols };
    if (Object.keys(cols).length) for (const [hr] of sheet.hiddenRows) if (hr > afRange.r1 && hr <= afRange.r2) sheet.hiddenRows.set(hr, 2);
  }
  // conditional formats, in priority order
  const rules = [];
  for (const block of tops('conditionalFormatting')) {
    const ranges = sqrefRanges(block.attrs.sqref);
    if (!ranges.length) continue;
    for (const cr of kids(block, 'cfRule')) {
      const a = cr.attrs, fs = kids(cr, 'formula').map((x) => formulaFromFile(x.text));
      const rule = { ranges: ranges.map((g) => ({ ...g })), stopIfTrue: on(a.stopIfTrue) };
      if (a.dxfId !== undefined && styles.dxfs[Number(a.dxfId)]) rule.style = { ...styles.dxfs[Number(a.dxfId)] };
      if (a.type === 'cellIs') Object.assign(rule, { type: 'cellIs', op: a.operator || 'equal', f1: fs[0] ?? '', f2: fs[1] });
      else if (a.type === 'expression') Object.assign(rule, { type: 'expression', f1: fs[0] ?? 'FALSE' });
      else if (CF_TEXT_OPS[a.type]) Object.assign(rule, { type: 'text', textOp: CF_TEXT_OPS[a.type], text: a.text ?? '' });
      else if (a.type === 'top10') Object.assign(rule, { type: 'top', rank: Number(a.rank) || 10, percent: on(a.percent), bottom: on(a.bottom) });
      else if (a.type === 'aboveAverage') Object.assign(rule, { type: 'average', above: !(a.aboveAverage === '0' || a.aboveAverage === 'false'), equalAverage: on(a.equalAverage) });
      else if (CF_SIMPLE[a.type]) rule.type = CF_SIMPLE[a.type];
      else if (a.type === 'colorScale') {
        const cs = kid(cr, 'colorScale'), vo = kids(cs, 'cfvo'), colors = kids(cs, 'color').map((x) => styles.color(x) || '#ffffff');
        if (vo.length < 2 || colors.length < vo.length) continue;
        Object.assign(rule, { type: 'colorScale', points: vo.map((x, i) => ({ type: x.attrs.type, val: x.attrs.val !== undefined && x.attrs.val !== '' && !Number.isNaN(Number(x.attrs.val)) ? Number(x.attrs.val) : x.attrs.val, color: colors[i] })) });
        delete rule.style;
      } else if (a.type === 'dataBar') {
        const db = kid(cr, 'dataBar'), vo = kids(db, 'cfvo');
        const pt = (x) => (x ? { type: x.attrs.type, val: x.attrs.val !== undefined && !Number.isNaN(Number(x.attrs.val)) ? Number(x.attrs.val) : x.attrs.val } : undefined);
        Object.assign(rule, { type: 'dataBar', color: styles.color(kid(db, 'color')) || '#3fb97a', min: pt(vo[0]) || { type: 'min' }, max: pt(vo[1]) || { type: 'max' } });
        delete rule.style;
      } else { note('cfKinds', 'Conditional formats with icon sets or date periods are not kept.'); continue; }
      rules.push([Number(a.priority) || 1e9, rule]);
    }
  }
  rules.sort((x, y) => x[0] - y[0]);
  sheet.condFormats = rules.map((x) => x[1]);
  // data validation
  for (const dv of kids(top('dataValidations'), 'dataValidation')) {
    const a = dv.attrs, ranges = sqrefRanges(a.sqref);
    if (!ranges.length || !a.type || a.type === 'none') continue;
    const f1 = kid(dv, 'formula1'), f2 = kid(dv, 'formula2');
    sheet.validations.push({
      ranges, type: a.type, op: a.type === 'list' || a.type === 'custom' ? undefined : a.operator || 'between', f1: f1 ? formulaFromFile(f1.text) : '', f2: f2 ? formulaFromFile(f2.text) : undefined,
      allowBlank: on(a.allowBlank), dropdown: !on(a.showDropDown), errorStyle: a.errorStyle || 'stop', errorTitle: a.errorTitle || '', error: a.error || '',
      promptTitle: a.promptTitle || '', prompt: a.prompt || '', showError: a.showErrorMessage === undefined ? false : on(a.showErrorMessage), showPrompt: on(a.showInputMessage),
    });
  }
  // links
  for (const h of kids(top('hyperlinks'), 'hyperlink')) {
    const g = parseRangeName(h.attrs.ref || '');
    if (!g) continue;
    const rel = h.attrs['r:id'] ? rels.get(h.attrs['r:id']) : null;
    const url = rel ? rel.target + (h.attrs.location ? `#${h.attrs.location}` : '') : h.attrs.location ? `#${h.attrs.location}` : null;
    if (!url) continue;
    const r2 = Math.min(g.r2, g.r1 + 200), c2 = Math.min(g.c2, g.c1 + 50);
    for (let rr = g.r1; rr <= r2; rr++) for (let cc = g.c1; cc <= c2; cc++) sheet.links.set(rr * MAX_COLS + cc, url);
  }
  // what is not kept
  if (top('tableParts')) note('tables', 'Tables become plain ranges. Their banding and total rows are not kept.');
  if (top('legacyDrawing')) note('comments', 'Comments and notes are not kept.');
  if (top('sheetProtection')) note('protection', 'Sheet protection is not kept.');
  if (top('picture')) note('pictures', 'Pictures and shapes are not kept.');
  if (top('rowBreaks') || top('colBreaks')) note('print', 'Page breaks and print areas are not kept.');
  const ext = top('extLst');
  if (ext) {
    if (all(ext, 'sparklineGroup').length) note('sparklines', 'Sparklines are not kept.');
    if (all(ext, 'slicer').length || all(ext, 'slicerList').length) note('slicers', 'Slicers are not kept.');
    if (all(ext, 'cfRule').some((x) => x.attrs.type !== 'dataBar')) note('cfKinds', 'Some newer conditional formats (icon sets, extended data bars) are not kept.');
  }
  for (const rel of rels.values()) {
    if (rel.type === 'pivotTable') note('pivots', 'Excel pivot tables are kept as plain values. You can build a new pivot table from the same data.');
    if (rel.type === 'comments' || rel.type === 'threadedComment') note('comments', 'Comments and notes are not kept.');
  }
  const dr = top('drawing');
  const drawingRel = dr && dr.attrs['r:id'] ? rels.get(dr.attrs['r:id']) : null;
  if (drawingRel && !drawingRel.external) readDrawing(pkg, drawingRel.target, sheet, ctx);
}

// ---- charts -------------------------------------------------------------------------------------------------------------
const CHART_KINDS = { barChart: 'bar', bar3DChart: 'bar', lineChart: 'line', line3DChart: 'line', areaChart: 'area', area3DChart: 'area', pieChart: 'pie', pie3DChart: 'pie', doughnutChart: 'doughnut', scatterChart: 'scatter' };
const richTitle = (title) => { const rich = find(title, 'tx', 'rich'); return rich ? kids(rich, 'p').map((p) => all(p, 't').map((t) => t.text).join('')).join(' ').trim() : ''; };
const refOf = (n) => { const f = n && all(n, 'f')[0]; if (!f) return null; let s = f.text.trim(); if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1); return s || null; };
function readChart(pkg, path, ctx) {
  const root = pkg.xml(path);
  const chart = kid(root, 'chart'), plot = kid(chart, 'plotArea');
  if (!plot) return null;
  const groups = plot.kids.filter((k) => /Chart$/.test(k.name));
  if (!groups.length) return null;
  if (groups.some((g) => !CHART_KINDS[g.name])) { ctx.note('chartKinds', 'Charts of kinds InSys Sheets does not draw (such as radar, bubble or stock charts) are not kept.'); return null; }
  const first = groups[0];
  let type = CHART_KINDS[first.name];
  const barGroup = groups.find((g) => CHART_KINDS[g.name] === 'bar');
  if (barGroup) type = (kid(barGroup, 'barDir') || { attrs: {} }).attrs.val === 'bar' ? 'bar' : 'column';
  const grouping = (kid(barGroup || first, 'grouping') || { attrs: {} }).attrs.val;
  const out = { type, stacked: grouping === 'percentStacked' ? 'percent' : grouping === 'stacked', title: richTitle(kid(chart, 'title')), legend: null, xTitle: '', yTitle: '', series: [] };
  const lp = find(chart, 'legend', 'legendPos');
  if (kid(chart, 'legend')) out.legend = { r: 'right', l: 'left', t: 'top', b: 'bottom', tr: 'right' }[lp ? lp.attrs.val : 'r'] || 'right';
  const entries = [];
  for (const g of groups) {
    const kind = CHART_KINDS[g.name];
    for (const ser of kids(g, 'ser')) {
      const vals = refOf(kid(ser, kind === 'scatter' ? 'yVal' : 'val'));
      if (!vals) continue;
      const tx = kid(ser, 'tx');
      const s = { name: tx && !kid(tx, 'strRef') ? textOf(kid(tx, 'v')) : '', nameRef: refOf(kid(tx, 'strRef')) || undefined, cats: refOf(kid(ser, kind === 'scatter' ? 'xVal' : 'cat')) || undefined, vals };
      const rgb = find(ser, 'spPr', 'solidFill', 'srgbClr') || find(ser, 'spPr', 'ln', 'solidFill', 'srgbClr') || find(ser, 'marker', 'spPr', 'solidFill', 'srgbClr');
      if (rgb && /^[0-9a-fA-F]{6}$/.test(rgb.attrs.val || '')) s.color = `#${rgb.attrs.val.toLowerCase()}`;
      s.idx = Number((kid(ser, 'idx') || { attrs: {} }).attrs.val) || 0;
      const baseKind = type === 'column' ? 'bar' : type;
      if (groups.length > 1 && kind !== baseKind && (kind === 'line' || kind === 'area' || kind === 'bar')) s.type = kind === 'bar' ? 'column' : kind;
      entries.push([Number((kid(ser, 'order') || { attrs: {} }).attrs.val) || 0, s]);
    }
  }
  entries.sort((a, b) => a[0] - b[0]);
  out.series = entries.map((e) => e[1]);
  // a colour that is simply the one the series would get anyway is not pinned
  out.series.forEach((s, i) => { if (s.color === PALETTE[i % PALETTE.length] || type === 'pie' || type === 'doughnut') delete s.color; delete s.idx; });
  if (!out.series.length) { ctx.note('chartData', 'Charts whose numbers are typed into the chart, not taken from cells, are not kept.'); return null; }
  const axes = plot.kids.filter((k) => /Ax$/.test(k.name));
  for (const ax of axes) {
    const t = richTitle(kid(ax, 'title'));
    if (!t) continue;
    const isX = type === 'scatter' ? ((kid(ax, 'axPos') || { attrs: {} }).attrs.val === 'b' || (kid(ax, 'axPos') || { attrs: {} }).attrs.val === 't') : ax.name !== 'valAx';
    if (isX) out.xTitle = out.xTitle || t; else out.yTitle = out.yTitle || t;
  }
  return out;
}
function readDrawing(pkg, path, sheet, ctx) {
  const root = pkg.xml(path);
  if (!root) return;
  const rels = pkg.rels(path);
  const EMU = 9525;
  const edge = (size, index, offEmu) => { let px = 0; for (let i = 0; i < index && i < 20000; i++) px += size(i); return px + Math.round((Number(offEmu) || 0) / EMU); };
  for (const anchor of root.kids) {
    if (!/Anchor$/.test(anchor.name)) continue;
    const frame = kid(anchor, 'graphicFrame');
    const chartRef = frame && all(frame, 'chart')[0];
    if (!chartRef) { ctx.note('pictures', 'Pictures and shapes are not kept.'); continue; }
    const rel = rels.get(chartRef.attrs['r:id']);
    if (!rel || rel.external) continue;
    let ch = null;
    try { ch = readChart(pkg, rel.target, ctx); } catch { ch = null; }
    if (!ch) continue;
    const from = kid(anchor, 'from'), to = kid(anchor, 'to'), ext = kid(anchor, 'ext');
    const val = (n, name) => Number(textOf(kid(n, name))) || 0;
    let r = 0, c = 0, dx = 0, dy = 0, w = 480, h = 288;
    if (from) {
      r = Math.min(MAX_ROWS - 1, val(from, 'row')); c = Math.min(MAX_COLS - 1, val(from, 'col')); dx = Math.round(val(from, 'colOff') / EMU); dy = Math.round(val(from, 'rowOff') / EMU);
      if (to) {
        const x1 = edge((i) => sheet.colWidth(i), c, val(from, 'colOff')), x2 = edge((i) => sheet.colWidth(i), val(to, 'col'), val(to, 'colOff'));
        const y1 = edge((i) => sheet.rowHeight(i), r, val(from, 'rowOff')), y2 = edge((i) => sheet.rowHeight(i), val(to, 'row'), val(to, 'rowOff'));
        w = x2 - x1; h = y2 - y1;
      } else if (ext) { w = Math.round((Number(ext.attrs.cx) || 0) / EMU); h = Math.round((Number(ext.attrs.cy) || 0) / EMU); }
    } else if (ext) { w = Math.round((Number(ext.attrs.cx) || 0) / EMU); h = Math.round((Number(ext.attrs.cy) || 0) / EMU); }
    if (!(w >= 40)) w = 480;
    if (!(h >= 40)) h = 288;
    // the range the chart was made from, when all its series sit in one block on one sheet
    let source = null;
    try {
      const boxes = [];
      for (const s of ch.series) for (const ref of [s.nameRef, s.cats, s.vals]) if (ref) for (const x of formulaRefs(ref)) boxes.push(x);
      const names = new Set(boxes.map((b) => (b.sheet || sheet.name).toLowerCase()));
      if (boxes.length && names.size === 1) {
        const g = { r1: Math.min(...boxes.map((b) => b.r1)), c1: Math.min(...boxes.map((b) => b.c1)), r2: Math.max(...boxes.map((b) => b.r2)), c2: Math.max(...boxes.map((b) => b.c2)) };
        source = `${quoteSheet(boxes[0].sheet || sheet.name)}!${rangeName(g, true)}`;
      }
    } catch { source = null; }
    sheet.charts.push({ id: `chart${ctx.nextChartId++}`, ...ch, r, c, dx, dy, w, h, source });
  }
}

// ---- the workbook -------------------------------------------------------------------------------------------------------
/**
 * Read the bytes of an .xlsx file. Returns { wb, warnings }. Throws FileError with a message for the user.
 * `keepCached` also keeps, as `cell.cached`, the result the file stored for each formula (for tests).
 */
export function readXlsx(bytes, { keepCached = false } = {}) {
  const pkg = new Package(bytes);
  const rootRels = pkg.rels('');
  let wbPath = null;
  for (const r of rootRels.values()) if (r.type === 'officeDocument') wbPath = r.target;
  if (!wbPath || !pkg.has(wbPath)) wbPath = pkg.has('xl/workbook.xml') ? 'xl/workbook.xml' : null;
  if (!wbPath) {
    if (pkg.has('content.xml')) throw new FileError('This looks like an OpenDocument file (.ods). Save it as .xlsx first.');
    throw new FileError('This file is not an Excel workbook.');
  }
  const root = pkg.xml(wbPath);
  const rels = pkg.rels(wbPath);
  const byType = (type) => { for (const r of rels.values()) if (r.type === type) return r.target; return null; };
  const notes = new Map();
  const note = (key, text) => { if (!notes.has(key)) notes.set(key, text); };
  const wb = new Workbook();
  wb.sheets.length = 0;
  const themeColors = readTheme(pkg, byType('theme'));
  const styles = readStyles(pkg, byType('styles'), themeColors, wb);
  const strings = readStrings(pkg, byType('sharedStrings'));
  const pr = kid(root, 'workbookPr');
  const date1904 = !!pr && (pr.attrs.date1904 === '1' || pr.attrs.date1904 === 'true');
  if (date1904) note('1904', 'This file counts dates from 1904. Its dates were moved to the usual 1900 system.');
  const ctx = { wb, styles, strings, note, date1904, keepCached, unknown: new Set(), badFormulas: 0, activeFromTab: -1, index: 0, nextChartId: 1 };
  const sheetNodes = kids(kid(root, 'sheets'), 'sheet');
  const fileIndex = []; // position in the file -> our sheet, or null for what was skipped
  for (const sn of sheetNodes) {
    const rel = rels.get(sn.attrs['r:id']);
    if (!rel || rel.type !== 'worksheet' || !pkg.has(rel.target)) { fileIndex.push(null); if (rel && (rel.type === 'chartsheet' || rel.type === 'dialogsheet' || rel.type === 'macrosheet')) note('chartsheets', 'Chart sheets and macro sheets are not kept.'); continue; }
    let name = String(sn.attrs.name || '').slice(0, 31) || wb.freeSheetName();
    if (wb.sheetByName(name)) name = wb.freeSheetName(name.slice(0, 26));
    const sheet = wb.addSheetRaw(name);
    if (sn.attrs.state === 'hidden' || sn.attrs.state === 'veryHidden') note('hiddenSheets', 'Hidden sheets are shown.');
    ctx.index = wb.sheets.length - 1;
    fileIndex.push(sheet);
    readSheet(pkg, rel.target, sheet, ctx);
  }
  if (!wb.sheets.length) throw new FileError('This workbook has no sheets InSys Sheets can show.');
  const activeTab = Number((find(root, 'bookViews', 'workbookView') || { attrs: {} }).attrs.activeTab);
  const activeSheet = Number.isInteger(activeTab) && fileIndex[activeTab] ? fileIndex[activeTab] : null;
  wb.active = activeSheet ? wb.sheets.indexOf(activeSheet) : Math.max(0, ctx.activeFromTab);
  // names
  let scoped = 0, badNames = 0;
  for (const dn of kids(kid(root, 'definedNames'), 'definedName')) {
    const name = dn.attrs.name || '';
    if (name.startsWith('_xlnm.') || name.startsWith('_xlfn.') || name.startsWith('_xleta.') || dn.attrs.hidden === '1') { if (name === '_xlnm.Print_Area' || name === '_xlnm.Print_Titles') note('print', 'Page breaks and print areas are not kept.'); continue; }
    const ref = formulaFromFile(dn.text.trim()).replace(/^=/, '');
    if (!ref || ref.includes('#REF!') || /\[\d+\]/.test(ref)) { badNames++; continue; }
    try { tokenize(ref); } catch { badNames++; continue; }
    if (!/^[A-Za-z_\\¡-￿][\w.¡-￿]*$/.test(name) || parseCellName(name)) { badNames++; continue; }
    if (dn.attrs.localSheetId !== undefined) scoped++;
    if (wb.names.has(name.toLowerCase())) { badNames++; continue; }
    wb.names.set(name.toLowerCase(), { name, ref, comment: dn.attrs.comment || undefined });
  }
  if (scoped) note('scopedNames', 'Names that belonged to one sheet now belong to the whole workbook.');
  if (badNames) note('badNames', `${badNames} defined ${badNames === 1 ? 'name was' : 'names were'} left out because ${badNames === 1 ? 'it points' : 'they point'} to something that no longer exists or cannot be read.`);
  // what only this app writes: pivot table definitions
  for (const p of pkg.paths()) {
    if (!/^customXml\/item\d+\.xml$/i.test(p)) continue;
    const t = pkg.text(p);
    if (!t || !t.includes(INSYS_NS)) continue;
    try {
      const data = JSON.parse(textOf(kid(parseXml(t), 'data')));
      for (const entry of data.pivots || []) {
        const sheet = wb.sheets[entry.sheet];
        if (!sheet || !Array.isArray(entry.pivots)) continue;
        for (const pv of entry.pivots) if (pv && typeof pv.source === 'string' && Number.isInteger(pv.r) && Number.isInteger(pv.c)) sheet.pivots.push({ id: Number(pv.id) || sheet.pivots.length + 1, name: String(pv.name || 'Pivot table'), source: pv.source, r: pv.r, c: pv.c, rows: [].concat(pv.rows || []).map(String), cols: [].concat(pv.cols || []).map(String), values: [].concat(pv.values || []).filter((v) => v && v.field !== undefined).map((v) => ({ field: String(v.field), agg: String(v.agg || 'sum'), name: v.name ? String(v.name) : undefined, show: v.show ? String(v.show) : undefined })), filters: [].concat(pv.filters || []).filter((f) => f && f.field !== undefined).map((f) => ({ field: String(f.field), exclude: [].concat(f.exclude || []).map(String) })), groups: Object.fromEntries(Object.entries(pv.groups && typeof pv.groups === 'object' ? pv.groups : {}).map(([k, v]) => [k, String(v)])), grandRows: pv.grandRows !== false, grandCols: pv.grandCols !== false, subtotals: pv.subtotals !== false, size: pv.size && Number.isInteger(pv.size.rows) && Number.isInteger(pv.size.cols) ? { rows: pv.size.rows, cols: pv.size.cols } : { rows: 1, cols: 1 } });
      }
    } catch { /* not ours after all */ }
  }
  // the rest of what is not kept
  if (kid(root, 'pivotCaches')) note('pivots', 'Excel pivot tables are kept as plain values. You can build a new pivot table from the same data.');
  if (kid(root, 'externalReferences')) note('external', 'Links to other workbooks are not kept. Formulas that used them keep their last results as plain values.');
  if (kid(root, 'workbookProtection') && Object.keys(kid(root, 'workbookProtection').attrs).some((k) => /^lock|Password|hashValue/i.test(k))) note('protection', 'Workbook protection is not kept.');
  if (pkg.paths().some((p) => /vbaProject\.bin$/i.test(p))) note('macros', 'Macros are not kept.');
  if (ctx.badFormulas) {
    const fns = [...ctx.unknown].sort();
    note('formulas', `${ctx.badFormulas} ${ctx.badFormulas === 1 ? 'formula uses' : 'formulas use'} something InSys Sheets does not have${fns.length ? ` (${fns.slice(0, 6).join(', ')}${fns.length > 6 ? ' and more' : ''})` : ' (such as table names or other workbooks)'}. ${ctx.badFormulas === 1 ? 'Its last result was' : 'Their last results were'} kept as a plain value.`);
  }
  wb.recalc();
  wb.dirty = false;
  wb.undoStack.length = 0; wb.redoStack.length = 0;
  return { wb, warnings: [...notes.values()] };
}
