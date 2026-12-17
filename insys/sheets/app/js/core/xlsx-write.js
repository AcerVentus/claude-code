// Writing a workbook as an .xlsx file (the Office Open XML spreadsheet format).
import { zipSync, strToU8 } from '../../vendor/fflate.js';
import { esc, XML_HEAD } from './xml.js';
import { MAX_COLS, cellName, colName, rangeName, quoteSheet } from './refs.js';
import { FErr, E } from './values.js';
import { BUILTIN_FORMATS } from './numfmt.js';
import { formulaForFile } from './formula.js';
import { PALETTE } from './chart.js';
import { filterExtent } from './ops.js';

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const EMU = 9525; // per pixel
export const PX_PER_CHAR = 7;
export const INSYS_NS = 'urn:insys:sheets:1';

const argb = (hex) => `FF${hex.replace('#', '').toUpperCase().padEnd(6, '0').slice(0, 6)}`;
const num = (v) => (Object.is(v, -0) ? '0' : String(v));
const BUILTIN_IDS = new Map(Object.entries(BUILTIN_FORMATS).map(([id, code]) => [code, Number(id)]));
const BORDER_STYLES = new Set(['thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'hair', 'mediumDashed', 'dashDot', 'mediumDashDot', 'dashDotDot', 'mediumDashDotDot', 'slantDashDot']);
const rels = (list) => `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${list.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;

// ---- styles ---------------------------------------------------------------------------------------------------------
class StyleTable {
  constructor(wb) {
    this.wb = wb;
    this.fonts = ['<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'];
    this.fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    this.borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
    this.numFmts = new Map();
    this.xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    this.byStyle = new Map([[0, 0]]);
    this.dxfs = [];
    this.maps = { fonts: new Map([[this.fonts[0], 0]]), fills: new Map(this.fills.map((f, i) => [f, i])), borders: new Map([[this.borders[0], 0]]), xfs: new Map([[this.xfs[0], 0]]) };
  }
  intern(kind, xml) { const m = this.maps[kind]; let i = m.get(xml); if (i === undefined) { i = this[kind].length; this[kind].push(xml); m.set(xml, i); } return i; }
  fmtId(code) {
    if (!code || code === 'General') return 0;
    if (BUILTIN_IDS.has(code)) return BUILTIN_IDS.get(code);
    let id = this.numFmts.get(code);
    if (id === undefined) { id = 164 + this.numFmts.size; this.numFmts.set(code, id); }
    return id;
  }
  /** The index in cellXfs for one of the workbook's styles. */
  xf(styleId) {
    let i = this.byStyle.get(styleId);
    if (i !== undefined) return i;
    const st = this.wb.styles[styleId] || {};
    let font = 0, fill = 0, border = 0;
    if (st.bold || st.italic || st.underline || st.strike || st.font || st.size || st.color) {
      font = this.intern('fonts', `<font>${st.bold ? '<b/>' : ''}${st.italic ? '<i/>' : ''}${st.strike ? '<strike/>' : ''}${st.underline ? '<u/>' : ''}<sz val="${num(st.size || 11)}"/>${st.color ? `<color rgb="${argb(st.color)}"/>` : '<color theme="1"/>'}<name val="${esc(st.font || 'Calibri')}"/><family val="2"/>${st.font ? '' : '<scheme val="minor"/>'}</font>`);
    }
    if (st.fill) fill = this.intern('fills', `<fill><patternFill patternType="solid"><fgColor rgb="${argb(st.fill)}"/><bgColor indexed="64"/></patternFill></fill>`);
    if (st.border) {
      const side = (tag, b) => (b ? `<${tag} style="${BORDER_STYLES.has(b.style) ? b.style : 'thin'}"><color rgb="${argb(b.color || '#000000')}"/></${tag}>` : `<${tag}/>`);
      border = this.intern('borders', `<border>${side('left', st.border.l)}${side('right', st.border.r)}${side('top', st.border.t)}${side('bottom', st.border.b)}<diagonal/></border>`);
    }
    const fmt = this.fmtId(st.fmt);
    const al = [];
    if (st.align) al.push(`horizontal="${st.align}"`);
    if (st.valign) al.push(`vertical="${st.valign === 'middle' ? 'center' : st.valign}"`);
    if (st.rotate) al.push(`textRotation="${st.rotate < 0 ? 90 - st.rotate : st.rotate}"`);
    if (st.wrap) al.push('wrapText="1"');
    if (st.indent) al.push(`indent="${st.indent}"`);
    const xml = `<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${fmt ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''}${al.length ? ' applyAlignment="1"' : ''}${st.unlocked ? ' applyProtection="1"' : ''}${al.length || st.unlocked ? `>${al.length ? `<alignment ${al.join(' ')}/>` : ''}${st.unlocked ? '<protection locked="0"/>' : ''}</xf>` : '/>'}`;
    i = this.intern('xfs', xml);
    this.byStyle.set(styleId, i);
    return i;
  }
  /** A "differential" style, as conditional formats use. */
  dxf(st) {
    const font = st.bold || st.italic || st.underline || st.strike || st.color ? `<font>${st.bold ? '<b/>' : ''}${st.italic ? '<i/>' : ''}${st.strike ? '<strike/>' : ''}${st.underline ? '<u/>' : ''}${st.color ? `<color rgb="${argb(st.color)}"/>` : ''}</font>` : '';
    const fill = st.fill ? `<fill><patternFill><bgColor rgb="${argb(st.fill)}"/></patternFill></fill>` : '';
    const xml = `<dxf>${font}${fill}</dxf>`;
    let i = this.dxfs.indexOf(xml);
    if (i < 0) { i = this.dxfs.length; this.dxfs.push(xml); }
    return i;
  }
  xml() {
    const list = (tag, items) => `<${tag} count="${items.length}">${items.join('')}</${tag}>`;
    return `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">`
      + (this.numFmts.size ? `<numFmts count="${this.numFmts.size}">${[...this.numFmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join('')}</numFmts>` : '')
      + list('fonts', this.fonts) + list('fills', this.fills) + list('borders', this.borders)
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + list('cellXfs', this.xfs)
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + (this.dxfs.length ? list('dxfs', this.dxfs) : '<dxfs count="0"/>')
      + '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>';
  }
}

// ---- one sheet ---------------------------------------------------------------------------------------------------------
function errorText(e) { return e === E.CIRC ? '#VALUE!' : e.code; }
function sqref(ranges) { return ranges.map((g) => rangeName(g)).join(' '); }
const CF_TEXT = {
  contains: (t, a) => ['containsText', `NOT(ISERROR(SEARCH("${t}",${a})))`], notContains: (t, a) => ['notContainsText', `ISERROR(SEARCH("${t}",${a}))`],
  beginsWith: (t, a) => ['beginsWith', `LEFT(${a},LEN("${t}"))="${t}"`], endsWith: (t, a) => ['endsWith', `RIGHT(${a},LEN("${t}"))="${t}"`],
};
function cfvo(p) { return `<cfvo type="${p.type}"${p.type !== 'min' && p.type !== 'max' ? ` val="${esc(num(p.val ?? 0))}"` : ''}/>`; }
function condFormatsXml(sheet, styles, counter) {
  let out = '';
  for (const rule of sheet.condFormats) {
    if (!rule.ranges.length) continue;
    const a1 = cellName(rule.ranges[0].r1, rule.ranges[0].c1);
    const pr = `priority="${counter.n++}"${rule.stopIfTrue ? ' stopIfTrue="1"' : ''}`;
    const dxf = rule.style ? ` dxfId="${styles.dxf(rule.style)}"` : '';
    let xml = '';
    const f = (s) => `<formula>${esc(formulaForFile(String(s)))}</formula>`;
    switch (rule.type) {
      case 'cellIs': xml = `<cfRule type="cellIs"${dxf} ${pr} operator="${rule.op}">${f(rule.f1)}${rule.op === 'between' || rule.op === 'notBetween' ? f(rule.f2) : ''}</cfRule>`; break;
      case 'expression': xml = `<cfRule type="expression"${dxf} ${pr}>${f(rule.f1)}</cfRule>`; break;
      case 'text': { const t = String(rule.text).replace(/"/g, '""'); const [type, formula] = CF_TEXT[rule.textOp || 'contains'](t, a1); xml = `<cfRule type="${type}"${dxf} ${pr} operator="${type === 'notContainsText' ? 'notContains' : type}" text="${esc(rule.text)}">${f(formula)}</cfRule>`; break; }
      case 'top': xml = `<cfRule type="top10"${dxf} ${pr}${rule.percent ? ' percent="1"' : ''}${rule.bottom ? ' bottom="1"' : ''} rank="${Math.max(1, Math.round(rule.rank || 10))}"/>`; break;
      case 'average': xml = `<cfRule type="aboveAverage"${dxf} ${pr}${rule.above === false ? ' aboveAverage="0"' : ''}${rule.equalAverage ? ' equalAverage="1"' : ''}/>`; break;
      case 'duplicate': xml = `<cfRule type="duplicateValues"${dxf} ${pr}/>`; break;
      case 'unique': xml = `<cfRule type="uniqueValues"${dxf} ${pr}/>`; break;
      case 'blanks': xml = `<cfRule type="containsBlanks"${dxf} ${pr}>${f(`LEN(TRIM(${a1}))=0`)}</cfRule>`; break;
      case 'noBlanks': xml = `<cfRule type="notContainsBlanks"${dxf} ${pr}>${f(`LEN(TRIM(${a1}))>0`)}</cfRule>`; break;
      case 'errors': xml = `<cfRule type="containsErrors"${dxf} ${pr}>${f(`ISERROR(${a1})`)}</cfRule>`; break;
      case 'noErrors': xml = `<cfRule type="notContainsErrors"${dxf} ${pr}>${f(`NOT(ISERROR(${a1}))`)}</cfRule>`; break;
      case 'colorScale': xml = `<cfRule type="colorScale" ${pr}><colorScale>${rule.points.map(cfvo).join('')}${rule.points.map((p) => `<color rgb="${argb(p.color)}"/>`).join('')}</colorScale></cfRule>`; break;
      case 'dataBar': xml = `<cfRule type="dataBar" ${pr}><dataBar>${cfvo(rule.min || { type: 'min' })}${cfvo(rule.max || { type: 'max' })}<color rgb="${argb(rule.color || '#3fb97a')}"/></dataBar></cfRule>`; break;
      default: continue;
    }
    out += `<conditionalFormatting sqref="${sqref(rule.ranges)}">${xml}</conditionalFormatting>`;
  }
  return out;
}
function validationsXml(sheet) {
  const list = sheet.validations.filter((v) => v.ranges.length);
  if (!list.length) return '';
  return `<dataValidations count="${list.length}">${list.map((v) => {
    const a = [`type="${v.type}"`];
    if (v.errorStyle && v.errorStyle !== 'stop') a.push(`errorStyle="${v.errorStyle}"`);
    if (v.type !== 'list' && v.type !== 'custom' && v.op && v.op !== 'between') a.push(`operator="${v.op}"`);
    if (v.allowBlank !== false) a.push('allowBlank="1"');
    if (v.type === 'list' && v.dropdown === false) a.push('showDropDown="1"');
    if (v.prompt || v.promptTitle) a.push('showInputMessage="1"');
    a.push(`showErrorMessage="${v.showError === false ? 0 : 1}"`);
    if (v.errorTitle) a.push(`errorTitle="${esc(v.errorTitle.slice(0, 32))}"`);
    if (v.error) a.push(`error="${esc(v.error.slice(0, 255))}"`);
    if (v.promptTitle) a.push(`promptTitle="${esc(v.promptTitle.slice(0, 32))}"`);
    if (v.prompt) a.push(`prompt="${esc(v.prompt.slice(0, 255))}"`);
    a.push(`sqref="${sqref(v.ranges)}"`);
    const two = v.type !== 'list' && v.type !== 'custom' && (!v.op || v.op === 'between' || v.op === 'notBetween');
    return `<dataValidation ${a.join(' ')}>${v.f1 !== undefined && v.f1 !== '' ? `<formula1>${esc(formulaForFile(String(v.f1)))}</formula1>` : ''}${two && v.f2 !== undefined && v.f2 !== '' ? `<formula2>${esc(formulaForFile(String(v.f2)))}</formula2>` : ''}</dataValidation>`;
  }).join('')}</dataValidations>`;
}
function filterXml(wb, sheet) {
  const f = sheet.filter;
  if (!f) return '';
  let cols = '';
  for (const [off, crit] of Object.entries(f.cols || {})) {
    if (!crit) continue;
    let body = '';
    if (crit.kind === 'values') body = `<filters${crit.blanks ? ' blank="1"' : ''}>${crit.values.map((v) => `<filter val="${esc(v)}"/>`).join('')}</filters>`;
    else if (crit.kind === 'custom') body = `<customFilters${crit.and && crit.tests.length > 1 ? ' and="1"' : ''}>${crit.tests.slice(0, 2).map((t) => `<customFilter${t.op && t.op !== 'equal' ? ` operator="${t.op}"` : ''} val="${esc(t.val ?? '')}"/>`).join('')}</customFilters>`;
    else if (crit.kind === 'top') body = `<top10${crit.top === false ? ' top="0"' : ''}${crit.percent ? ' percent="1"' : ''} val="${num(crit.val)}"/>`;
    if (body) cols += `<filterColumn colId="${off}">${body}</filterColumn>`;
  }
  return `<autoFilter ref="${rangeName(filterExtent(wb, sheet))}"${cols ? `>${cols}</autoFilter>` : '/>'}`;
}

function sheetXml(wb, sheet, index, ctx) {
  const { styles, strings } = ctx;
  const sst = (s) => { let i = strings.map.get(s); if (i === undefined) { i = strings.list.length; strings.list.push(s); strings.map.set(s, i); } strings.count++; return i; };
  // values that array formulas spill into neighbouring cells are stored with those cells
  const spilled = new Map();
  for (const a of sheet.anchors) {
    if (!a.cell.sp || !a.cell.arr || ctx.noCache) continue;
    for (let i = 0; i < a.cell.sp.rows; i++) for (let j = 0; j < a.cell.sp.cols; j++) {
      if (!i && !j) continue;
      let line = spilled.get(a.r + i);
      if (!line) spilled.set(a.r + i, (line = new Map()));
      const v = a.cell.arr.get(i, j);
      line.set(a.c + j, v === null || v === undefined ? 0 : v);
    }
  }
  const rowSet = new Set();
  for (let r = 0; r < sheet.rows.length; r++) if (sheet.rows[r] && sheet.rows[r].length) rowSet.add(r);
  for (const m of [sheet.rowHeights, sheet.hiddenRows, sheet.rowStyles, spilled]) for (const r of m.keys()) rowSet.add(r);
  const rowList = [...rowSet].sort((a, b) => a - b);
  let data = '', minC = Infinity, maxC = -1, minR = -1, maxR = -1;
  const valueXml = (ref, s, v, f, extra = '') => {
    const sAttr = s ? ` s="${s}"` : '';
    const fx = f || '';
    if (v === null || v === undefined) return fx || s ? `<c r="${ref}"${sAttr}${extra}${fx ? `>${fx}</c>` : '/>'}` : '';
    if (typeof v === 'number') return `<c r="${ref}"${sAttr}${extra}>${fx}<v>${num(v)}</v></c>`;
    if (typeof v === 'boolean') return `<c r="${ref}"${sAttr}${extra} t="b">${fx}<v>${v ? 1 : 0}</v></c>`;
    if (v instanceof FErr) return `<c r="${ref}"${sAttr}${extra} t="e">${fx}<v>${esc(errorText(v))}</v></c>`;
    if (fx) return `<c r="${ref}"${sAttr}${extra} t="str">${fx}<v>${esc(v)}</v></c>`;
    return `<c r="${ref}"${sAttr}${extra} t="s"><v>${sst(String(v))}</v></c>`;
  };
  for (const r of rowList) {
    const row = sheet.rows[r], extra = spilled.get(r);
    let cellsXml = '';
    const cols = [];
    if (row) for (let c = 0; c < row.length; c++) if (row[c]) cols.push(c);
    if (extra) { for (const c of extra.keys()) if (!(row && row[c])) cols.push(c); cols.sort((a, b) => a - b); }
    for (const c of cols) {
      const cell = row && row[c];
      const ref = colName(c) + (r + 1);
      const s = styles.xf(cell ? cell.s : sheet.styleIdAt(r, c));
      let xml;
      if (cell && cell.f !== undefined) {
        let fx;
        if (cell.sp && cell.arr) { ctx.dynamic = true; fx = `<f t="array" ref="${rangeName({ r1: r, c1: c, r2: r + cell.sp.rows - 1, c2: c + cell.sp.cols - 1 })}">${esc(formulaForFile(cell.f))}</f>`; xml = valueXml(ref, s, ctx.noCache ? null : cell.v, fx, ' cm="1"'); }
        else { fx = `<f>${esc(formulaForFile(cell.f))}</f>`; xml = valueXml(ref, s, ctx.noCache || cell.v === undefined ? null : cell.v, fx); }
      } else if (cell && cell.v !== null) xml = valueXml(ref, s, cell.v);
      else if (extra && extra.has(c)) xml = valueXml(ref, s, extra.get(c));
      else xml = valueXml(ref, s, null);
      if (xml) { cellsXml += xml; if (c < minC) minC = c; if (c > maxC) maxC = c; }
    }
    const a = [`r="${r + 1}"`];
    const rs = sheet.rowStyles.get(r);
    if (rs !== undefined && styles.xf(rs)) a.push(`s="${styles.xf(rs)}" customFormat="1"`);
    const h = sheet.rowHeights.get(r);
    if (h !== undefined) a.push(`ht="${num(Math.round(h * 0.75 * 100) / 100)}" customHeight="1"`);
    if (sheet.hiddenRows.has(r)) a.push('hidden="1"');
    if (!cellsXml && a.length === 1) continue;
    if (cellsXml) { if (minR < 0) minR = r; maxR = r; }
    data += `<row ${a.join(' ')}${cellsXml ? `>${cellsXml}</row>` : '/>'}`;
  }
  // columns: runs with the same width, style and visibility
  let colsXml = '';
  const colKeys = new Set([...sheet.colWidths.keys(), ...sheet.colStyles.keys(), ...sheet.hiddenCols]);
  const sortedCols = [...colKeys].sort((a, b) => a - b);
  const colSpec = (c) => { const w = sheet.colWidths.get(c), st = sheet.colStyles.get(c); return `${w ?? ''}|${st !== undefined ? styles.xf(st) : 0}|${sheet.hiddenCols.has(c) ? 1 : 0}`; };
  for (let i = 0; i < sortedCols.length;) {
    const c = sortedCols[i], spec = colSpec(c);
    let j = i;
    while (j + 1 < sortedCols.length && sortedCols[j + 1] === sortedCols[j] + 1 && colSpec(sortedCols[j + 1]) === spec) j++;
    const [w, st, hid] = spec.split('|');
    const width = w === '' ? sheet.defColW / PX_PER_CHAR : Number(w) / PX_PER_CHAR;
    colsXml += `<col min="${c + 1}" max="${sortedCols[j] + 1}" width="${num(Math.round(width * 10000) / 10000)}"${st !== '0' ? ` style="${st}"` : ''}${hid === '1' ? ' hidden="1"' : ''}${w !== '' ? ' customWidth="1"' : ''}/>`;
    i = j + 1;
  }
  const dim = maxC < 0 ? 'A1' : rangeName({ r1: minR, c1: minC, r2: maxR, c2: maxC });
  const fr = sheet.freeze;
  const frozen = fr.rows > 0 || fr.cols > 0;
  const pane = frozen ? `<pane${fr.cols ? ` xSplit="${fr.cols}"` : ''}${fr.rows ? ` ySplit="${fr.rows}"` : ''} topLeftCell="${cellName(fr.rows, fr.cols)}" activePane="${fr.rows && fr.cols ? 'bottomRight' : fr.rows ? 'bottomLeft' : 'topRight'}" state="frozen"/>` : '';
  const sel = sheet.view && sheet.view.sel ? sheet.view.sel : null;
  const selXml = sel ? `<selection${frozen ? ` pane="${fr.rows && fr.cols ? 'bottomRight' : fr.rows ? 'bottomLeft' : 'topRight'}"` : ''} activeCell="${cellName(sel.r, sel.c)}" sqref="${cellName(sel.r, sel.c)}"/>` : '';
  // links
  const linkRels = [];
  let linksXml = '';
  for (const [k, url] of sheet.links) {
    const r = Math.floor(k / MAX_COLS), c = k % MAX_COLS;
    if (url.startsWith('#')) linksXml += `<hyperlink ref="${cellName(r, c)}" location="${esc(url.slice(1))}"/>`;
    else { const id = `rId${ctx.rels.length + linkRels.length + 1}`; linkRels.push({ id, type: `${REL}/hyperlink`, target: url, external: true }); linksXml += `<hyperlink ref="${cellName(r, c)}" r:id="${id}"/>`; }
  }
  ctx.rels.push(...linkRels);
  let drawing = '';
  if (sheet.charts.length) { const id = `rId${ctx.rels.length + 1}`; ctx.rels.push({ id, type: `${REL}/drawing`, target: `../drawings/drawing${ctx.drawingNo}.xml` }); drawing = `<drawing r:id="${id}"/>`; }
  return `${XML_HEAD}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}">`
    + (sheet.tabColor ? `<sheetPr><tabColor rgb="${argb(sheet.tabColor)}"/></sheetPr>` : '')
    + `<dimension ref="${dim}"/>`
    + `<sheetViews><sheetView${sheet.showGrid ? '' : ' showGridLines="0"'}${index === wb.active ? ' tabSelected="1"' : ''}${sheet.zoom && sheet.zoom !== 1 ? ` zoomScale="${Math.round(sheet.zoom * 100)}"` : ''} workbookViewId="0"${pane || selXml ? `>${pane}${selXml}</sheetView>` : '/>'}</sheetViews>`
    + `<sheetFormatPr defaultColWidth="${num(Math.round((sheet.defColW / PX_PER_CHAR) * 10000) / 10000)}" defaultRowHeight="${num(sheet.defRowH * 0.75)}"${sheet.defRowH !== 20 ? ' customHeight="1"' : ''}/>`
    + (colsXml ? `<cols>${colsXml}</cols>` : '')
    + (data ? `<sheetData>${data}</sheetData>` : '<sheetData/>')
    + filterXml(wb, sheet)
    + (sheet.merges.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${rangeName(m)}"/>`).join('')}</mergeCells>` : '')
    + condFormatsXml(sheet, styles, ctx.cfPriority)
    + validationsXml(sheet)
    + (linksXml ? `<hyperlinks>${linksXml}</hyperlinks>` : '')
    + '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
    + drawing
    + '</worksheet>';
}

// ---- charts -------------------------------------------------------------------------------------------------------------
const C_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const richText = (text, size, bold) => `<c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold ? 1 : 0}"/></a:pPr><a:r><a:rPr lang="en-US" sz="${size}" b="${bold ? 1 : 0}"/><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx>`;
const titleXml = (text, size = 1400, bold = false) => (text ? `<c:title>${richText(text, size, bold)}<c:overlay val="0"/></c:title>` : '');
const fillXml = (hex) => `<a:solidFill><a:srgbClr val="${hex.replace('#', '').toUpperCase()}"/></a:solidFill>`;
function seriesXml(chart, s, i, kind) {
  const color = s.color || PALETTE[i % PALETTE.length];
  const tx = s.nameRef ? `<c:tx><c:strRef><c:f>${esc(s.nameRef)}</c:f></c:strRef></c:tx>` : s.name ? `<c:tx><c:v>${esc(s.name)}</c:v></c:tx>` : '';
  const line = `<a:ln w="28575" cap="rnd">${fillXml(color)}<a:round/></a:ln>`;
  let sp;
  if (kind === 'line') sp = `<c:spPr>${line}</c:spPr><c:marker><c:symbol val="none"/></c:marker>`;
  else if (kind === 'scatter') sp = `<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${fillXml(color)}</c:spPr></c:marker>`;
  else if (kind === 'pie') sp = '';
  else sp = `<c:spPr>${fillXml(color)}</c:spPr>`;
  if (kind === 'bar') sp += '<c:invertIfNegative val="0"/>';
  let body;
  if (kind === 'scatter') body = `${s.cats ? `<c:xVal><c:numRef><c:f>${esc(s.cats)}</c:f></c:numRef></c:xVal>` : ''}<c:yVal><c:numRef><c:f>${esc(s.vals)}</c:f></c:numRef></c:yVal><c:smooth val="0"/>`;
  else body = `${s.cats ? `<c:cat><c:strRef><c:f>${esc(s.cats)}</c:f></c:strRef></c:cat>` : ''}<c:val><c:numRef><c:f>${esc(s.vals)}</c:f></c:numRef></c:val>${kind === 'line' ? '<c:smooth val="0"/>' : ''}`;
  return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx}${sp}${body}</c:ser>`;
}
function chartXml(chart) {
  const t = chart.type;
  const grouping = chart.stacked === 'percent' ? 'percentStacked' : chart.stacked ? 'stacked' : null;
  const axIds = '<c:axId val="111111111"/><c:axId val="222222222"/>';
  const kindOf = (s) => { const k = s.type || t; return k === 'column' || k === 'bar' ? 'bar' : k; };
  let plots = '', axes = '';
  const withAxes = t !== 'pie' && t !== 'doughnut';
  if (t === 'pie' || t === 'doughnut') {
    const ser = chart.series.map((s, i) => seriesXml(chart, s, i, 'pie')).join(''); // a pie shows its first series; the others are kept
    plots = t === 'pie' ? `<c:pieChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/></c:pieChart>` : `<c:doughnutChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>`;
  } else if (t === 'scatter') {
    plots = `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${chart.series.map((s, i) => seriesXml(chart, s, i, 'scatter')).join('')}${axIds}</c:scatterChart>`;
  } else {
    // column, bar, line and area; a line series may sit on top of columns
    const groups = new Map();
    chart.series.forEach((s, i) => { const k = kindOf(s); if (!groups.has(k)) groups.set(k, []); groups.get(k).push([s, i]); });
    for (const [k, list] of groups) {
      const ser = list.map(([s, i]) => seriesXml(chart, s, i, k)).join('');
      if (k === 'bar') plots += `<c:barChart><c:barDir val="${t === 'bar' ? 'bar' : 'col'}"/><c:grouping val="${grouping || 'clustered'}"/><c:varyColors val="0"/>${ser}<c:gapWidth val="80"/>${grouping ? '<c:overlap val="100"/>' : ''}${axIds}</c:barChart>`;
      else if (k === 'line') plots += `<c:lineChart><c:grouping val="${grouping || 'standard'}"/><c:varyColors val="0"/>${ser}<c:marker val="1"/>${axIds}</c:lineChart>`;
      else plots += `<c:areaChart><c:grouping val="${grouping || 'standard'}"/><c:varyColors val="0"/>${ser}${axIds}</c:areaChart>`;
    }
  }
  if (withAxes) {
    const horizontal = t === 'bar';
    const grid = '<c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>';
    const common = '<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>';
    if (t === 'scatter') {
      axes = `<c:valAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${titleXml(chart.xTitle, 1000)}${common}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>`
        + `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>${grid}${titleXml(chart.yTitle, 1000)}${common}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>`;
    } else {
      axes = `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 'l' : 'b'}"/>${titleXml(chart.xTitle, 1000)}${common}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`
        + `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 'b' : 'l'}"/>${grid}${titleXml(chart.yTitle, 1000)}${common}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="${t === 'area' ? 'midCat' : 'between'}"/></c:valAx>`;
    }
  }
  const legendPos = { right: 'r', left: 'l', top: 't', bottom: 'b' }[chart.legend];
  return `${XML_HEAD}<c:chartSpace xmlns:c="${C_NS}" xmlns:a="${A_NS}" xmlns:r="${NS_R}"><c:roundedCorners val="0"/><c:chart>`
    + `${titleXml(chart.title)}<c:autoTitleDeleted val="${chart.title ? 0 : 1}"/><c:plotArea><c:layout/>${plots}${axes}</c:plotArea>`
    + (legendPos ? `<c:legend><c:legendPos val="${legendPos}"/><c:overlay val="0"/></c:legend>` : '')
    + '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>'
    + '<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr>'
    + '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr></c:chartSpace>';
}
/** Where a point x pixels from the left edge of column c falls: { index, offset } after walking over the columns. */
function locate(size, start, px) {
  let i = start, left = px;
  for (let guard = 0; guard < 100000; guard++) { const s = size(i); if (left < s || s === 0 && left <= 0) break; left -= s; i++; }
  return { i, off: Math.max(0, Math.round(left)) };
}
function drawingXml(sheet, chartIds) {
  const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
  const anchors = sheet.charts.map((ch, k) => {
    const c1 = locate((i) => sheet.colWidth(i), ch.c, ch.dx || 0), r1 = locate((i) => sheet.rowHeight(i), ch.r, ch.dy || 0);
    const c2 = locate((i) => sheet.colWidth(i), ch.c, (ch.dx || 0) + ch.w), r2 = locate((i) => sheet.rowHeight(i), ch.r, (ch.dy || 0) + ch.h);
    const pos = (c, r) => `<xdr:col>${c.i}</xdr:col><xdr:colOff>${c.off * EMU}</xdr:colOff><xdr:row>${r.i}</xdr:row><xdr:rowOff>${r.off * EMU}</xdr:rowOff>`;
    return `<xdr:twoCellAnchor><xdr:from>${pos(c1, r1)}</xdr:from><xdr:to>${pos(c2, r2)}</xdr:to>`
      + `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${k + 2}" name="${esc(ch.title || `Chart ${k + 1}`)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`
      + '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>'
      + `<a:graphic><a:graphicData uri="${C_NS}"><c:chart xmlns:c="${C_NS}" xmlns:r="${NS_R}" r:id="${chartIds[k]}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
  }).join('');
  return `${XML_HEAD}<xdr:wsDr xmlns:xdr="${XDR}" xmlns:a="${A_NS}">${anchors}</xdr:wsDr>`;
}

const THEME = `${XML_HEAD}<a:theme xmlns:a="${A_NS}" name="Office Theme"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>`
  + '<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>'
  + '<a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>'
  + '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>'
  + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
  + '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';
const METADATA = `${XML_HEAD}<metadata xmlns="${NS_MAIN}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`;

/**
 * The workbook as the bytes of an .xlsx file.
 * `cached: false` leaves out the results of formulas, so that whatever opens the file has to work them out itself (for tests).
 */
export function writeXlsx(wb, { now = new Date(), cached = true } = {}) {
  const files = {};
  const put = (path, text) => { files[path] = strToU8(text); };
  const styles = new StyleTable(wb);
  const strings = { list: [], map: new Map(), count: 0 };
  const types = [];
  const wbRels = [];
  const cfPriority = { n: 1 };
  let drawingNo = 0, chartNo = 0, dynamic = false;
  const sheetEntries = [];
  wb.sheets.forEach((sheet, i) => {
    const ctx = { styles, strings, rels: [], cfPriority, drawingNo: drawingNo + 1, dynamic: false, noCache: !cached };
    const xml = sheetXml(wb, sheet, i, ctx);
    if (ctx.dynamic) dynamic = true;
    const path = `xl/worksheets/sheet${i + 1}.xml`;
    put(path, xml);
    types.push([`/${path}`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml']);
    if (sheet.charts.length) {
      drawingNo++;
      const dRels = [];
      const ids = sheet.charts.map((ch) => {
        chartNo++;
        put(`xl/charts/chart${chartNo}.xml`, chartXml(ch));
        types.push([`/xl/charts/chart${chartNo}.xml`, 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml']);
        const id = `rId${dRels.length + 1}`;
        dRels.push({ id, type: `${REL}/chart`, target: `../charts/chart${chartNo}.xml` });
        return id;
      });
      put(`xl/drawings/drawing${drawingNo}.xml`, drawingXml(sheet, ids));
      put(`xl/drawings/_rels/drawing${drawingNo}.xml.rels`, rels(dRels));
      types.push([`/xl/drawings/drawing${drawingNo}.xml`, 'application/vnd.openxmlformats-officedocument.drawing+xml']);
    }
    if (ctx.rels.length) put(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, rels(ctx.rels));
    const rid = `rId${wbRels.length + 1}`;
    wbRels.push({ id: rid, type: `${REL}/worksheet`, target: `worksheets/sheet${i + 1}.xml` });
    sheetEntries.push(`<sheet name="${esc(sheet.name)}" sheetId="${i + 1}" r:id="${rid}"/>`);
  });
  const addRel = (type, target) => { const id = `rId${wbRels.length + 1}`; wbRels.push({ id, type: `${REL}/${type}`, target }); return id; };
  addRel('styles', 'styles.xml');
  addRel('theme', 'theme/theme1.xml');
  if (strings.list.length) addRel('sharedStrings', 'sharedStrings.xml');
  if (dynamic) addRel('sheetMetadata', 'metadata.xml');
  // names, including the hidden one that marks each sheet's filter range
  let names = '';
  for (const n of [...wb.names.values()].sort((a, b) => a.name.localeCompare(b.name))) names += `<definedName name="${esc(n.name)}"${n.comment ? ` comment="${esc(n.comment)}"` : ''}>${esc(formulaForFile(n.ref))}</definedName>`;
  wb.sheets.forEach((sheet, i) => { if (sheet.filter) names += `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(`${quoteSheet(sheet.name)}!${rangeName(filterExtent(wb, sheet), true)}`)}</definedName>`; });
  // pivot tables and anything else only this app understands travel in a custom part
  const extra = { version: 1, pivots: wb.sheets.map((s, i) => ({ sheet: i, pivots: s.pivots })).filter((x) => x.pivots.length) };
  const hasExtra = extra.pivots.length > 0;
  if (hasExtra) {
    addRel('customXml', '../customXml/item1.xml');
    put('customXml/item1.xml', `${XML_HEAD}<insys:workbook xmlns:insys="${INSYS_NS}"><insys:data>${esc(JSON.stringify(extra))}</insys:data></insys:workbook>`);
    put('customXml/itemProps1.xml', `${XML_HEAD}<ds:datastoreItem ds:itemID="{6A1F8C52-7B3E-4D7A-9C41-1E5B0D2F3A10}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${INSYS_NS}"/></ds:schemaRefs></ds:datastoreItem>`);
    put('customXml/_rels/item1.xml.rels', rels([{ id: 'rId1', type: `${REL}/customXmlProps`, target: 'itemProps1.xml' }]));
    types.push(['/customXml/itemProps1.xml', 'application/vnd.openxmlformats-officedocument.customXmlProperties+xml']);
  }
  put('xl/workbook.xml', `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><workbookPr${wb.date1904 ? ' date1904="1"' : ''}/><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="17000" activeTab="${wb.active}"/></bookViews><sheets>${sheetEntries.join('')}</sheets>${names ? `<definedNames>${names}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`);
  put('xl/_rels/workbook.xml.rels', rels(wbRels));
  put('xl/styles.xml', styles.xml());
  put('xl/theme/theme1.xml', THEME);
  if (strings.list.length) {
    put('xl/sharedStrings.xml', `${XML_HEAD}<sst xmlns="${NS_MAIN}" count="${strings.count}" uniqueCount="${strings.list.length}">${strings.list.map((s) => `<si><t${/^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : ''}>${esc(s)}</t></si>`).join('')}</sst>`);
    types.push(['/xl/sharedStrings.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml']);
  }
  if (dynamic) { put('xl/metadata.xml', METADATA); types.push(['/xl/metadata.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml']); }
  const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z');
  put('docProps/core.xml', `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>`);
  put('docProps/app.xml', `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>InSys Sheets</Application></Properties>`);
  put('_rels/.rels', rels([
    { id: 'rId1', type: `${REL}/officeDocument`, target: 'xl/workbook.xml' },
    { id: 'rId2', type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', target: 'docProps/core.xml' },
    { id: 'rId3', type: `${REL}/extended-properties`, target: 'docProps/app.xml' },
  ]));
  put('[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + '<Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + types.map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join('') + '</Types>');
  // the content types list comes first in the archive, as Office writes it
  const ordered = {};
  for (const k of ['[Content_Types].xml', '_rels/.rels', ...Object.keys(files).sort()]) ordered[k] = files[k];
  return zipSync(ordered, { level: 6 });
}
