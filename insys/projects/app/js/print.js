// Printing, PDF and CSV. Every view is laid out here into pages of the chosen paper: the pages are
// real elements of the exact size, so the printer (or the PDF) only has to take them one by one.
// The pages go into #printRoot, which only shows when printing.
import { app, VIEWS } from './app.js';
import { h, dialog, toast, busy } from './ui.js';
import { native, saveFile } from './platform.js';
import { parseRanges, formatRanges } from '../vendor/suite/ranges.js';
import { DAY, isoDate, parseMoment } from './core/time.js';
import { SCALES } from './core/usage.js';
import { ZOOMS, makeScale } from './timescale.js';
import { TASK_FIELDS, RESOURCE_FIELDS, visibleTasks } from './fields.js';
import { gridColumns } from './views/tasktable.js';
import { drawGantt, drawTimeHead } from './views/ganttdraw.js';
import { barLabel, chartSpan } from './views/gantt.js';
import { usageModel, usageScale, usageShow, usageText, hoursText, groupLabel, USAGE_SHOW } from './views/usage.js';
import { networkLayout, drawNetwork, BOX } from './views/network.js';
import { graphModel, graphMarkup, graphLimitName, GRAPH_COL, GRAPH_SHOW, AXIS } from './views/graph.js';
import { buildReport, REPORTS } from './views/reports.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

/** Paper sizes in millimetres, upright. */
export const PAPERS = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4], Legal: [215.9, 355.6], Tabloid: [279.4, 431.8] };
const MM = 96 / 25.4, MARGIN = Math.round(10 * MM), HEAD = 30, FOOT = 26, MAX_PAGES = 400;

/** What can be chosen for each view: rows by number, a stretch of dates, and so on. */
const KIND = {
  gantt: { rows: 'tasks', dates: true, columns: true, wide: true },
  tracking: { rows: 'tasks', dates: true, columns: true, wide: true },
  network: { wide: true },
  'task-usage': { rows: 'tasks', dates: true },
  resources: { rows: 'resources' },
  'resource-usage': { rows: 'resources', dates: true },
  graph: { dates: true },
  reports: { upright: true },
};

/** The page in CSS pixels: W and H of the sheet, cw and ch of the part inside the margins. */
function sheet(paper, landscape) {
  const [a, b] = PAPERS[paper] || PAPERS.A4;
  const wmm = landscape ? b : a, hmm = landscape ? a : b;
  const W = Math.floor(wmm * MM), H = Math.floor(hmm * MM);
  return { wmm, hmm, W, H, cw: W - MARGIN * 2, ch: H - MARGIN * 2 };
}

function frame(o, body, { legend = null, head = true } = {}) {
  const page = h('section', { class: 'ppage', style: { width: `${o.W}px`, height: `${o.H}px`, padding: `${MARGIN}px` } },
    head ? h('header', { class: 'phead' }, h('b', {}, o.name), h('span', {}, o.title), o.part ? h('span', { class: 'ppart' }, o.part) : null, h('span', { class: 'pright' }, o.stamp)) : null,
    h('div', { class: 'pbody' }),
    h('footer', { class: 'pfoot' }, legend || h('span', {}, head ? '' : `${o.name}  ·  ${o.title}`), h('span', { class: 'pnum' })));
  const bodyEl = page.querySelector('.pbody');
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.append(body);
  return page;
}
const key = (svg, text) => `<span class="pkey"><svg width="26" height="12" viewBox="0 0 26 12">${svg}</svg>${esc(text)}</span>`;
function ganttLegend(tracking, critical) {
  const el = h('span', { class: 'plegend' });
  el.innerHTML = key('<rect class="gbar" x="1" y="2" width="24" height="8" rx="2"/>', 'Task')
    + (critical ? key('<rect class="gbar crit" x="1" y="2" width="24" height="8" rx="2"/>', 'Critical') : '')
    + key('<rect class="gbar" x="1" y="2" width="24" height="8" rx="2"/><rect class="gprog" x="1" y="4.5" width="14" height="3"/>', 'Progress')
    + key('<path class="gsum" d="M1 3H25V10l-4 -4H5l-4 4z"/>', 'Summary')
    + key('<path class="gmile" d="M13 1l5 5l-5 5l-5 -5z"/>', 'Milestone')
    + (tracking ? key('<rect class="gbase" x="1" y="4" width="24" height="4" rx="1.5"/>', 'Baseline') : '');
  return el;
}

// ---- the Gantt chart ------------------------------------------------------------------------------
function ganttPlan(o) {
  const c = app.ctx(), tracking = o.view === 'tracking', rowH = 22, headH = 44, labelPad = 130;
  let rows = visibleTasks(c, { filter: app.filter, text: app.filterText });
  if (o.rows) { const want = new Set(o.rows); rows = rows.filter((i) => want.has(i)); }
  const span = chartSpan(c, tracking ? c.baseline : null);
  const from = o.from ?? span.from, to = Math.max(o.to ?? span.to, from + DAY);
  let cols = gridColumns(o.view, TASK_FIELDS).filter((col) => col.id !== 'info');
  if (o.columns === 'none') cols = [];
  else if (o.columns === 'basic') cols = cols.filter((col) => col.id === 'id' || col.id === 'name');
  cols = cols.map((col) => ({ ...col, width: Math.round(col.width * (col.id === 'id' ? 0.75 : 0.84)) }));
  // the table takes at most six tenths of the page; columns past that are left off
  const kept = [];
  let tableW = 0;
  for (const col of cols) { if (tableW + col.width > o.cw * 0.6 && kept.length) break; kept.push(col); tableW += col.width; }
  const idCol = kept.length ? [{ id: 'id', title: 'ID', head: '', align: 'right', width: 34 }] : [];
  const firstW = o.cw - tableW, nextW = o.cw - (idCol.length ? 34 : 0);
  const days = Math.max(1, (to - from) / DAY);
  let zoom;
  if (o.wide === 'screen' || !o.wide) zoom = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, app.prefs.zoom[o.view] ?? 2))];
  else {
    const n = Math.max(1, Number(o.wide)), total = firstW + (n - 1) * nextW;
    const dayPx = Math.max(0.02, (total - labelPad - 10) / days);
    let k = ZOOMS.findIndex((z) => z.dayPx <= dayPx);
    if (k < 0) k = ZOOMS.length - 1;
    zoom = { ...ZOOMS[k], dayPx };
  }
  const scale = makeScale(from, zoom.dayPx);
  const slices = [];
  const end = scale.x(to) + labelPad;
  for (let x = scale.x(from) - 6; x < end && slices.length < MAX_PAGES; ) { const w = slices.length ? nextW : firstW; slices.push({ x0: x, width: w }); x += w; }
  if (o.wide && o.wide !== 'screen') slices.length = Math.min(slices.length, Math.max(1, Number(o.wide)));
  const rowsPer = Math.max(1, Math.floor((o.ch - HEAD - FOOT - headH - 4) / rowH));
  const down = Math.max(1, Math.ceil(rows.length / rowsPer));
  return { c, tracking, rows, cols: kept, idCol, tableW, slices, rowsPer, down, zoom, scale, rowH, headH, count: down * slices.length };
}
function taskCells(c, cols, i, rowH) {
  return cols.map((col) => {
    const f = TASK_FIELDS[col.id], t = c.doc.tasks[i];
    const pad = col.id === 'name' ? ` padding-left:${5 + (t.level || 0) * 9}px;` : '';
    const tone = f.tone ? f.tone(c, i) : '';
    return `<div class="pc${col.align === 'right' ? ' num' : ''}${tone ? ` ${tone}` : ''}" style="width:${col.width}px;height:${rowH}px;${pad}">${esc(f.get(c, i))}</div>`;
  }).join('');
}
function ganttPages(o) {
  const p = ganttPlan(o), c = p.c, pages = [];
  const opts = { critical: app.prefs.critical, baseline: p.tracking ? c.baseline : null, slack: app.prefs.slack, links: app.prefs.links, today: null, status: parseMoment(c.S.statusDate) };
  const label = app.prefs.barText ? (i) => barLabel(c, i, p.tracking) : null;
  for (let d = 0; d < p.down; d++) {
    const first = d * p.rowsPer, last = Math.min(p.rows.length, first + p.rowsPer) - 1, n = Math.max(0, last - first + 1);
    p.slices.forEach((slice, a) => {
      const cols = a === 0 ? p.cols : p.idCol, tableW = a === 0 ? p.tableW : (p.idCol.length ? 34 : 0);
      let table = '';
      if (cols.length) {
        table = `<div class="ptable" style="width:${tableW}px"><div class="ptr phd" style="height:${p.headH}px">${cols.map((col) => `<div class="pc${col.align === 'right' ? ' num' : ''}" style="width:${col.width}px;height:${p.headH}px">${esc(col.head ?? col.title)}</div>`).join('')}</div>`;
        for (let k = first; k <= last; k++) { const i = p.rows[k]; table += `<div class="ptr${c.o.summary[i] ? ' sum' : ''}" style="height:${p.rowH}px">${taskCells(c, cols, i, p.rowH)}</div>`; }
        table += '</div>';
      }
      const hgt = Math.max(1, n * p.rowH);
      const svg = drawGantt({ c, rows: p.rows, first, last, scale: p.scale, zoom: p.zoom, x0: slice.x0, width: slice.width, y0: first * p.rowH, height: hgt, rowH: p.rowH, opts, label });
      const chart = `<div class="pchart" style="width:${slice.width}px"><div class="gantt-head" style="height:${p.headH}px">${drawTimeHead({ scale: p.scale, zoom: p.zoom, x0: slice.x0, width: slice.width, weekStart: c.S.weekStart, rowH: p.headH / 2 })}</div><svg class="pgantt" width="${slice.width}" height="${hgt}" viewBox="0 0 ${slice.width} ${hgt}">${svg}</svg></div>`;
      pages.push(frame(o, `<div class="pgrid">${table}${chart}</div>`, { legend: ganttLegend(p.tracking, !!app.prefs.critical) }));
    });
  }
  return pages;
}

// ---- tables: the resource sheet and the usage views ---------------------------------------------------
/**
 * Pages of a table. cols: [{ title, width, num, group }]; `fixed` leading columns come again on
 * every page across; rows: [{ cells: [text], cls, indent, tones: [class] }].
 */
function tablePlan(o, cols, fixed, rowCount, grouped) {
  const rowH = 20, headH = grouped ? 40 : 24;
  const fixedW = cols.slice(0, fixed).reduce((s, col) => s + col.width, 0);
  const chunks = [];
  let at = fixed;
  do {
    const chunk = [];
    let w = fixedW;
    while (at < cols.length && (w + cols[at].width <= o.cw || !chunk.length)) { w += cols[at].width; chunk.push(at); at++; }
    chunks.push(chunk);
  } while (at < cols.length && chunks.length < MAX_PAGES);
  const rowsPer = Math.max(1, Math.floor((o.ch - HEAD - FOOT - headH - 4) / rowH));
  const down = Math.max(1, Math.ceil(rowCount / rowsPer));
  return { rowH, headH, chunks, rowsPer, down, count: down * chunks.length };
}
function tablePages(o, cols, fixed, rows, grouped = false) {
  const p = tablePlan(o, cols, fixed, rows.length, grouped), pages = [];
  const lead = Array.from({ length: fixed }, (_, k) => k);
  for (let d = 0; d < p.down; d++) {
    const part = rows.slice(d * p.rowsPer, (d + 1) * p.rowsPer);
    for (const chunk of p.chunks) {
      const use = [...lead, ...chunk];
      let html = `<table class="ptab" style="width:${use.reduce((s, k) => s + cols[k].width, 0)}px"><colgroup>${use.map((k) => `<col style="width:${cols[k].width}px">`).join('')}</colgroup><thead>`;
      if (grouped) {
        html += '<tr class="pgroup">';
        for (let x = 0; x < use.length; ) {
          let y = x;
          while (y + 1 < use.length && (cols[use[y + 1]].group || '') === (cols[use[x]].group || '')) y++;
          html += `<th colspan="${y - x + 1}">${esc(cols[use[x]].group || '')}</th>`;
          x = y + 1;
        }
        html += '</tr>';
      }
      html += `<tr>${use.map((k) => `<th class="${cols[k].num ? 'num' : ''}">${esc(cols[k].title)}</th>`).join('')}</tr></thead><tbody>`;
      for (const row of part) {
        html += `<tr class="${esc(row.cls || '')}" style="height:${p.rowH}px">${use.map((k) => `<td class="${cols[k].num ? 'num' : ''}${row.tones && row.tones[k] ? ` ${row.tones[k]}` : ''}"${k === 0 && row.indent ? ` style="padding-left:${5 + row.indent * 9}px"` : ''}>${esc(row.cells[k])}</td>`).join('')}</tr>`;
      }
      pages.push(frame(o, `${html}</tbody></table>`));
    }
  }
  return pages;
}

function resourceTable(o) {
  const c = app.ctx();
  const cols = gridColumns('resources', RESOURCE_FIELDS).filter((col) => col.id !== 'info').map((col) => ({ id: col.id, title: col.head ?? col.title, width: Math.round(col.width * 0.86), num: col.align === 'right' }));
  if (cols[0] && cols[0].id === 'id') cols[0].title = 'ID';
  let list = c.doc.resources.map((r, k) => k);
  if (o.rows) { const want = new Set(o.rows); list = list.filter((k) => want.has(k)); }
  const rows = list.map((k) => ({ cells: cols.map((col) => RESOURCE_FIELDS[col.id].get(c, k)), cls: c.fig.resources.get(c.doc.resources[k].id).overallocated ? 'over' : '' }));
  const fixed = cols.length > 1 && cols[0].id === 'id' && cols[1].id === 'name' ? 2 : 1;
  return { cols, fixed: Math.min(fixed, cols.length), rows, grouped: false };
}
function usageTable(o) {
  const c = app.ctx(), kind = o.view === 'task-usage' ? 'tasks' : 'resources', scale = usageScale(), show = usageShow();
  const m = usageModel(c, kind, { scale, from: o.from, to: o.to, filter: kind === 'tasks' ? app.filter : 'all', text: kind === 'tasks' ? app.filterText : '' });
  let list = m.rows;
  if (o.rows) {
    const want = new Set(o.rows);
    list = list.filter((row) => row.type === 'total' || (row.type === 'task' && want.has(row.i)) || (row.type === 'resource' && want.has(row.k))
      || (row.type === 'assignment' && want.has(kind === 'tasks' ? c.rowOf.get(row.task) : c.doc.resources.findIndex((r) => r.id === row.resource))));
  }
  const cols = [{ title: kind === 'tasks' ? 'Task name' : 'Resource name', width: 220 }, { title: `Total ${USAGE_SHOW[show].toLowerCase()}`, width: 86, num: true },
    ...m.list.map((b) => ({ title: b.label, width: 58, num: true, group: groupLabel(scale, b) }))];
  const rows = list.map((row) => {
    const arr = row.src ? row.src[show] : null;
    const tones = row.over ? [null, null, ...row.over.map((x) => (x ? 'over' : null))] : null;
    return { cells: [row.name, show === 'cost' ? c.money(row.total.cost) : hoursText(row.total[show] || 0), ...m.list.map((b, k) => (arr ? usageText(show, arr[k]) : ''))], cls: `${row.type}${row.summary ? ' sum' : ''}`, indent: row.level, tones };
  });
  return { cols, fixed: 2, rows, grouped: true, model: m };
}

// ---- the network diagram --------------------------------------------------------------------------
function networkPlan(o) {
  const c = app.ctx(), lay = networkLayout(c);
  const colW = BOX.w + BOX.gapX, rowHt = BOX.h + BOX.gapY, bodyH = o.ch - HEAD - FOOT - 6;
  const nCols = Math.max(1, Math.round((lay.width - BOX.pad * 2 + BOX.gapX) / colW)), nRows = Math.max(1, Math.round((lay.height - BOX.pad * 2 + BOX.gapY) / rowHt));
  // 'auto': as many boxes across a page as stay easy to read; a number: that many pages wide
  const perPage = !o.wide || o.wide === 'auto' ? Math.max(1, Math.min(nCols, Math.floor(o.cw / (colW * 0.62)))) : Math.ceil(nCols / Math.max(1, Math.min(Number(o.wide) || 1, nCols)));
  const z = Math.min(1, o.cw / (perPage * colW));
  const rowsPer = Math.max(1, Math.floor(bodyH / z / rowHt));
  const pagesAcross = Math.ceil(nCols / perPage), down = Math.ceil(nRows / rowsPer);
  return { c, lay, colW, rowHt, bodyH, perPage, z, rowsPer, pagesAcross, down, count: lay.boxes.length ? pagesAcross * down : 0 };
}
function networkPages(o) {
  const p = networkPlan(o), pages = [];
  if (!p.lay.boxes.length) return pages;
  for (let d = 0; d < p.down; d++) for (let a = 0; a < p.pagesAcross; a++) {
    const x0 = BOX.pad - BOX.gapX / 2 + a * p.perPage * p.colW, y0 = BOX.pad - BOX.gapY / 2 + d * p.rowsPer * p.rowHt;
    const rect = { x0, y0, x1: x0 + p.perPage * p.colW, y1: y0 + p.rowsPer * p.rowHt };
    const drawn = drawNetwork(p.c, p.lay, { critical: !!app.prefs.critical, rect });
    pages.push(frame(o, `<div class="pclip" style="width:${o.cw}px;height:${p.bodyH}px"><div class="net-inner" style="left:${-x0 * p.z}px;top:${-y0 * p.z}px;width:${p.lay.width}px;height:${p.lay.height}px;transform:scale(${p.z})"><svg class="net-svg" width="${p.lay.width}" height="${p.lay.height}" viewBox="0 0 ${p.lay.width} ${p.lay.height}">${drawn.svg}</svg>${drawn.html}</div></div>`));
  }
  return pages;
}

// ---- the resource graph -----------------------------------------------------------------------------
function graphPlan(o) {
  const c = app.ctx();
  const res = (app.viewObj && app.viewObj.resource && app.viewObj.resource()) || c.doc.resources.find((r) => r.type === 'work') || null;
  if (!res) return { count: 0 };
  const scale = usageScale(), what = GRAPH_SHOW[app.prefs.graphShow] ? app.prefs.graphShow : 'units';
  const m = graphModel(c, res, scale, o.from, o.to), w = GRAPH_COL[scale];
  const per = Math.max(1, Math.floor((o.cw - AXIS) / w));
  return { c, res, scale, what, m, per, count: Math.max(1, Math.ceil(m.list.length / per)) };
}
function graphPages(o) {
  const p = graphPlan(o), pages = [];
  if (!p.count) return pages;
  const f = p.c.fig.resources.get(p.res.id);
  for (let k = 0; k < p.m.list.length; k += p.per) {
    const g = graphMarkup(p.res, p.m, p.what, p.scale, { first: k, last: Math.min(p.m.list.length, k + p.per) - 1, whole: true });
    pages.push(frame(o, `<div class="graph-top"><div class="graph-title"><h2>${esc(p.res.name)}</h2><p>${esc(GRAPH_SHOW[p.what])} by ${esc(SCALES[p.scale].toLowerCase().replace(/s$/, ''))}  ·  ${esc(hoursText(f.work) || '0h')} of work  ·  ${esc(p.c.money(f.cost))}</p></div></div>`
      + `<div class="graph-legend"><span class="key"><i class="sw within"></i>Within reach</span><span class="key"><i class="sw overkey"></i>Over what there is</span><span class="key"><i class="sw line"></i>${esc(graphLimitName(p.res, p.what))}</span></div>`
      + `<div class="graph-canvas" style="width:${g.width}px">${g.html}</div>`));
  }
  return pages;
}

// ---- reports: the page is poured into sheets, and a long table goes on over the next ones ------------
function reportPages(o, host) {
  const article = buildReport(app.ctx(), app.prefs.report);
  const pages = [];
  const fresh = () => { const page = frame(o, null, { head: false }); host.append(page); pages.push(page); const el = page.querySelector('.pbody'); el.classList.add('report-page', 'print'); return el; };
  let body = fresh();
  const fits = () => body.scrollHeight <= body.clientHeight + 1;
  for (const block of [...article.children]) {
    body.append(block);
    if (fits()) continue;
    const tbody = block.querySelector('table.rtable > tbody');
    if (!tbody || tbody.rows.length < 2) {
      // it goes whole onto the next sheet (if it is alone and still too tall, the sheet cuts it)
      if (body.children.length > 1) { block.remove(); body = fresh(); body.append(block); }
      continue;
    }
    let cur = block, onFresh = body.children.length === 1;
    for (let guard = 0; guard < MAX_PAGES; guard++) {
      const tb = cur.querySelector('table.rtable > tbody'), all = [...tb.rows];
      // the most rows that fit on this sheet
      let lo = 0, hi = all.length;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; tb.replaceChildren(...all.slice(0, mid)); if (fits()) lo = mid; else hi = mid - 1; }
      if (lo === all.length) { tb.replaceChildren(...all); break; }
      if (lo === 0 && !onFresh) { tb.replaceChildren(...all); cur.remove(); body = fresh(); body.append(cur); onFresh = true; continue; }
      const keep = Math.max(1, lo);
      tb.replaceChildren(...all.slice(0, keep));
      const next = cur.cloneNode(true);
      next.querySelector('table.rtable > tbody').replaceChildren(...all.slice(keep));
      const foot = cur.querySelector('table.rtable > tfoot');
      if (foot) foot.remove();
      const heading = next.querySelector('h2');
      if (heading && !/continued\)$/.test(heading.textContent)) heading.textContent += ' (continued)';
      body = fresh(); body.append(next);
      cur = next; onFresh = true;
      if (fits()) break;
    }
  }
  return pages;
}

// ---- putting it together -------------------------------------------------------------------------
function settings(opts) {
  const c = app.ctx(), view = opts.view || app.view;
  const s = sheet(opts.paper, opts.landscape);
  const title = view === 'reports' ? REPORTS[REPORTS[app.prefs.report] ? app.prefs.report : 'overview'] : VIEWS[view].title;
  // a sheet that shows only part of the plan says which part
  const part = [];
  if (opts.rows) { const text = formatRanges(opts.rows); part.push(`Rows ${text.length > 48 ? `${text.slice(0, text.lastIndexOf(',', 48))}, …` : text}`); }
  if (opts.from != null && opts.to != null) part.push(`${c.date(opts.from)} to ${c.date(opts.to - 1)}`);
  return { ...opts, ...s, view, name: c.doc.name, title, part: part.join('  ·  '), stamp: `Printed ${c.date(app.now)}` };
}
/** How many sheets the choices give, without building them (null for reports, which have to be poured to know). */
export function countPages(opts) {
  const o = settings(opts);
  if (o.view === 'gantt' || o.view === 'tracking') return ganttPlan(o).count;
  if (o.view === 'network') return networkPlan(o).count;
  if (o.view === 'graph') return graphPlan(o).count;
  if (o.view === 'resources') { const t = resourceTable(o); return tablePlan(o, t.cols, t.fixed, t.rows.length, false).count; }
  if (o.view === 'task-usage' || o.view === 'resource-usage') { const t = usageTable(o); return tablePlan(o, t.cols, t.fixed, t.rows.length, true).count; }
  // a report is counted by pouring it into sheets off screen, because how much fits depends on its words
  const root = document.getElementById('printRoot'), html = document.documentElement, theme = html.dataset.theme;
  if (root.childElementCount) return null; // sheets are waiting for the printer: leave them be
  html.dataset.theme = 'light';
  root.classList.add('measure');
  try { return reportPages(o, root).length; } finally { root.classList.remove('measure'); root.replaceChildren(); html.dataset.theme = theme; }
}
/** Build the sheets into `host` (which must be laid out, so that reports can be measured). */
export function buildPages(opts, host) {
  const o = settings(opts);
  let pages;
  if (o.view === 'gantt' || o.view === 'tracking') pages = ganttPages(o);
  else if (o.view === 'network') pages = networkPages(o);
  else if (o.view === 'graph') pages = graphPages(o);
  else if (o.view === 'resources') { const t = resourceTable(o); pages = tablePages(o, t.cols, t.fixed, t.rows, false); }
  else if (o.view === 'task-usage' || o.view === 'resource-usage') { const t = usageTable(o); pages = tablePages(o, t.cols, t.fixed, t.rows, true); }
  else pages = reportPages(o, host);
  host.replaceChildren(...pages);
  pages.forEach((page, k) => { page.querySelector('.pnum').textContent = `Page ${k + 1} of ${pages.length}`; });
  return pages;
}

let pageRule = null;
/** Lay the sheets out in #printRoot, ready for the printer. Returns how many there are. */
export function layoutForPrint(opts) {
  const root = document.getElementById('printRoot');
  const s = sheet(opts.paper, opts.landscape);
  if (!pageRule) { pageRule = document.createElement('style'); document.head.append(pageRule); }
  pageRule.textContent = `@page { size: ${s.wmm}mm ${s.hmm}mm; margin: 0; }`;
  root.classList.add('measure');
  try { return buildPages(opts, root).length; } finally { root.classList.remove('measure'); }
}
export function clearPrint() { document.getElementById('printRoot').replaceChildren(); }

const frames = (n = 2) => new Promise((resolve) => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : resolve()); step(); });

async function send(opts, pdf) {
  const html = document.documentElement, theme = html.dataset.theme;
  try {
    // paper is white: the pages are always laid out in the light colours
    html.dataset.theme = 'light';
    const count = layoutForPrint(opts);
    if (!count) { toast('There is nothing to print in this view yet.'); return; }
    await frames(2);
    const c = app.ctx();
    if (native && pdf) {
      const res = await busy('Making the PDF…', () => native.savePdf({ defaultPath: `${c.doc.name} - ${settings(opts).title}.pdf`, paper: opts.paper, landscape: opts.landscape }));
      if (res) toast(`Saved ${res.name}`);
    } else if (native) await native.print();
    else {
      if (pdf) toast('Choose "Save as PDF" as the printer.', { ms: 6000 });
      window.print();
    }
  } finally {
    html.dataset.theme = theme;
    if (!app.keepPrint) clearPrint();
  }
}

const defaultPaper = () => (PAPERS[app.prefs.paper] ? app.prefs.paper : /^en-(US|CA)\b/i.test(navigator.language || '') ? 'Letter' : 'A4');

/** Ask what to print, then print it or save it as a PDF. */
export async function printDialog({ pdf = false } = {}) {
  if (!app.store) return;
  const c = app.ctx(), view = app.view, kind = KIND[view];
  const count = kind.rows === 'tasks' ? c.doc.tasks.length : kind.rows === 'resources' ? c.doc.resources.length : 0;
  const span = view === 'gantt' || view === 'tracking' ? chartSpan(c, view === 'tracking' ? c.baseline : null) : { from: c.sched.start, to: c.sched.finish };
  const landscapeKey = kind.upright ? 'printUpright' : 'printLandscape';
  const radio = (name, id, text, checked) => h('label', { class: 'checklabel prradio' }, h('input', { type: 'radio', name, id, checked }), ` ${text}`);
  const rowsAll = radio('prRowsWhich', 'prRowsAll', kind.rows === 'resources' ? 'All resources' : 'All tasks in view', true), rowsSome = radio('prRowsWhich', 'prRowsSome', 'Rows', false);
  const rowsText = h('input', { type: 'text', id: 'prRows', placeholder: count > 1 ? `such as 1-${Math.min(count, 20)}, ${count}` : '1', autocomplete: 'off', spellcheck: false, 'aria-label': 'Row numbers' });
  const datesAll = radio('prDatesWhich', 'prDatesAll', 'The whole project', true), datesSome = radio('prDatesWhich', 'prDatesSome', 'From', false);
  const from = h('input', { type: 'date', id: 'prFrom', value: isoDate(span.from), 'aria-label': 'From' }), to = h('input', { type: 'date', id: 'prTo', value: isoDate(span.to), 'aria-label': 'To' });
  const columns = h('select', { id: 'prColumns' }, h('option', { value: 'shown' }, 'The columns on screen (as many as fit)'), h('option', { value: 'basic' }, 'ID and task name only'), h('option', { value: 'none' }, 'No table, only the chart'));
  const wide = view === 'network'
    ? h('select', { id: 'prWide' }, h('option', { value: 'auto' }, 'A size that is easy to read'), [1, 2, 3, 4, 6].map((n) => h('option', { value: String(n) }, n === 1 ? 'Fit the width on 1 page' : `${n} pages wide`)))
    : h('select', { id: 'prWide' }, h('option', { value: '1' }, 'Fit the dates on 1 page wide'), h('option', { value: '2' }, '2 pages wide'), h('option', { value: '3' }, '3 pages wide'), h('option', { value: '4' }, '4 pages wide'), h('option', { value: 'screen' }, 'The zoom on screen'));
  const paper = h('select', { id: 'prPaper' }, Object.keys(PAPERS).map((name) => h('option', { value: name }, name)));
  paper.value = defaultPaper();
  const turn = h('select', { id: 'prLand' }, h('option', { value: 'landscape' }, 'Landscape (wide)'), h('option', { value: 'portrait' }, 'Portrait (tall)'));
  turn.value = (app.prefs[landscapeKey] ?? !kind.upright) ? 'landscape' : 'portrait';
  const countEl = h('p', { class: 'muted', id: 'prCount' }), err = h('div', { class: 'error', id: 'prError' });
  rowsText.addEventListener('input', () => { rowsSome.querySelector('input').checked = true; refresh(); });
  for (const el of [from, to]) el.addEventListener('input', () => { datesSome.querySelector('input').checked = true; refresh(); });

  /** The choices as they stand, or a sentence that says what is wrong with them. */
  function read() {
    const o = { view, paper: paper.value, landscape: turn.value === 'landscape' };
    if (kind.rows && rowsSome.querySelector('input').checked) {
      const list = parseRanges(rowsText.value, count);
      if (!list) return `Type the rows as numbers and ranges from 1 to ${count}, such as "1-${Math.min(count, 12)}, ${count}".`;
      o.rows = list;
    }
    if (kind.dates && datesSome.querySelector('input').checked) {
      const a = parseMoment(from.value), b = parseMoment(to.value);
      if (a == null || b == null) return 'Choose both dates.';
      if (b < a) return 'The second date is before the first.';
      o.from = a; o.to = b + DAY;
    }
    if (kind.columns) o.columns = columns.value;
    if (kind.wide) o.wide = wide.value;
    return o;
  }
  function refresh() {
    const o = read();
    err.textContent = '';
    if (typeof o === 'string') { countEl.textContent = ''; return; }
    let n = null;
    try { n = countPages(o); } catch { n = null; }
    countEl.textContent = n == null ? '' : n === 0 ? 'Nothing to print.' : `${n} ${n === 1 ? 'page' : 'pages'}`;
  }
  const content = h('div', { class: 'printdlg' },
    kind.rows ? h('div', { class: 'field' }, h('span', {}, kind.rows === 'resources' ? 'Resources' : 'Tasks'), h('div', { class: 'prline' }, rowsAll), h('div', { class: 'prline' }, rowsSome, rowsText), h('small', { class: 'hint' }, 'Row numbers are the ones in the ID column. Ranges such as 2-5, 8 and 12- all work.')) : null,
    kind.dates ? h('div', { class: 'field' }, h('span', {}, 'Dates'), h('div', { class: 'prline' }, datesAll), h('div', { class: 'prline' }, datesSome, from, h('span', { class: 'muted' }, 'to'), to)) : null,
    kind.columns ? h('label', { class: 'field' }, h('span', {}, 'Table'), columns) : null,
    kind.wide ? h('label', { class: 'field' }, h('span', {}, 'Width'), wide) : null,
    h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', {}, 'Paper'), paper), h('label', { class: 'field' }, h('span', {}, 'Direction'), turn)),
    countEl, err);
  content.addEventListener('change', refresh);
  refresh();
  let chosen = null;
  const ok = await dialog({
    title: pdf ? `Save ${VIEWS[view].title} as PDF` : `Print ${VIEWS[view].title}`, content,
    buttons: [{ label: 'Cancel', value: false }, {
      label: pdf ? 'Save PDF' : 'Print', value: true, primary: true,
      validate: () => {
        const o = read();
        if (typeof o === 'string') { err.textContent = o; return false; }
        let n = null;
        try { n = countPages(o); } catch { n = null; }
        if (n != null && n > MAX_PAGES) { err.textContent = `That is ${n} pages. Print fewer rows or dates, or fit the width on fewer pages.`; return false; }
        chosen = o;
        return true;
      },
    }],
  });
  if (!ok || !chosen) return;
  app.prefs.paper = chosen.paper; app.prefs[landscapeKey] = chosen.landscape; app.savePrefs();
  await send(chosen, pdf);
}

// ---- CSV -------------------------------------------------------------------------------------------
/** One cell. Text that a spreadsheet would take for a formula (a name that starts with "=") gets a leading apostrophe. */
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+@\t\r]/.test(s) || /^-(?![\d$€£¥.])/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvText = (rows) => `﻿${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
const round2 = (n) => String(Math.round(n * 100) / 100);

/** The table of the view as rows of text (the first row holds the column titles). */
export function csvRows() {
  const c = app.ctx(), view = app.view;
  if (view === 'resources') {
    const cols = gridColumns('resources', RESOURCE_FIELDS).filter((col) => col.id !== 'info');
    return [cols.map((col) => col.title), ...c.doc.resources.map((r, k) => cols.map((col) => RESOURCE_FIELDS[col.id].get(c, k)))];
  }
  if (view === 'task-usage' || view === 'resource-usage') {
    const kind = view === 'task-usage' ? 'tasks' : 'resources', scale = usageScale(), show = usageShow();
    const m = usageModel(c, kind, { scale, filter: kind === 'tasks' ? app.filter : 'all', text: kind === 'tasks' ? app.filterText : '' });
    const num = (v) => (Math.abs(v) < 1e-9 ? '' : round2(show === 'cost' ? v : v / 60));
    return [
      [kind === 'tasks' ? 'Task or resource' : 'Resource or task', 'Kind', `Total ${show === 'cost' ? 'cost' : `${USAGE_SHOW[show].toLowerCase()} (hours)`}`, ...m.list.map((b) => isoDate(b.start))],
      ...m.rows.map((row) => [row.name, row.type === 'assignment' ? (kind === 'tasks' ? 'Resource' : 'Task') : row.type === 'total' ? 'Total' : kind === 'tasks' ? 'Task' : 'Resource',
        round2(show === 'cost' ? row.total.cost : (row.total[show] || 0) / 60), ...m.list.map((b, k) => (row.src ? num(row.src[show][k]) : ''))]),
    ];
  }
  if (view === 'graph' && app.viewObj && app.viewObj.model && app.viewObj.model()) {
    const m = app.viewObj.model();
    return [['From', 'To', 'Peak units', 'Work (hours)', 'Hours available', 'Over'], ...m.list.map((b, k) => [isoDate(b.start), isoDate(b.end - 1), `${Math.round(m.peak[k] * 100)}%`, round2(m.work[k] / 60), round2(m.capacity[k] / 60), m.over[k] ? 'Yes' : ''])];
  }
  // every other view: the task table, with the columns of this view or of the Gantt chart
  const table = view === 'tracking' ? 'tracking' : 'gantt';
  const cols = gridColumns(table, TASK_FIELDS).filter((col) => col.id !== 'info');
  const rows = visibleTasks(c, { filter: app.filter, text: app.filterText });
  return [['Outline level', ...cols.map((col) => col.title)], ...rows.map((i) => [String((c.doc.tasks[i].level || 0) + 1), ...cols.map((col) => TASK_FIELDS[col.id].get(c, i))])];
}

export async function exportCsv() {
  if (!app.store) return;
  const c = app.ctx(), view = app.view;
  const what = ['resources', 'task-usage', 'resource-usage', 'graph', 'tracking'].includes(view) ? VIEWS[view].title : 'Tasks';
  const res = await saveFile({ data: new TextEncoder().encode(csvText(csvRows())), defaultName: `${c.doc.name} - ${what}.csv`, kind: 'csv', title: 'Export as CSV', recent: false });
  if (res) toast(`Exported ${res.name}`);
}
