// The charts that float over the cells: where they sit, moving and resizing them.
import { chartData } from './core/chart.js';
import { MAX_ROWS, MAX_COLS } from './core/refs.js';
import { renderChart } from './chartview.js';
import { h } from './ui.js';

const absX = (s, c) => { let x = 0; for (let i = 0; i < c; i++) x += s.colWidth(i); return x; };
const absY = (s, r) => { let y = 0; for (let i = 0; i < r; i++) y += s.rowHeight(i); return y; };
/** The cell under a point of the sheet (in sheet pixels from its top left corner), and how far into the cell the point lies. */
export function anchorAt(s, x, y) {
  let c = 0, r = 0;
  x = Math.max(0, x); y = Math.max(0, y);
  while (c < MAX_COLS - 1 && x >= s.colWidth(c)) { x -= s.colWidth(c); c++; }
  while (r < MAX_ROWS - 1 && y >= s.rowHeight(r)) { y -= s.rowHeight(r); r++; }
  return { r, c, dx: Math.round(x), dy: Math.round(y) };
}

export class ChartLayer {
  /** `app.on.chartChanged(chart, patch)`, `app.on.chartMenu(x, y, chart)` and `app.on.chartOpen(chart)` are called from here. */
  constructor(app) {
    this.app = app;
    this.layer = document.getElementById('chartLayer');
    this.selected = null;
    this.items = [];
  }
  get sheet() { return this.app.wb().sheet; }
  select(id) {
    if (this.selected === id) return;
    this.selected = id;
    for (const it of this.items) it.box.classList.toggle('selected', it.chart.id === id);
    this.app.on.chartSelected(id);
  }
  /** Draw every chart of the sheet again. */
  render() {
    const wb = this.app.wb(), sheet = this.sheet, z = sheet.zoom || 1;
    if (this.selected && !sheet.charts.some((c) => c.id === this.selected)) this.selected = null;
    this.layer.textContent = '';
    this.items = [];
    const dark = document.documentElement.dataset.theme === 'dark';
    for (const chart of sheet.charts) {
      const inner = h('div', { class: 'inner' });
      const box = h('div', { class: `chartbox${chart.id === this.selected ? ' selected' : ''}`, dataset: { id: chart.id } }, inner, h('div', { class: 'grip' }));
      this.layer.append(box);
      let data;
      try { data = chartData(wb, sheet, chart); } catch { data = { categories: [], series: [], fmt: 'General' }; }
      renderChart(inner, chart, data, { dark, width: chart.w * z - 2, height: chart.h * z - 2 });
      this.bind(box, chart);
      this.items.push({ box, chart });
    }
    this.place();
  }
  /** Put the chart boxes where their cells are now (after scrolling or zooming). */
  place() {
    const g = this.app.grid, z = this.sheet.zoom || 1;
    this.layer.style.left = `${g.headerW}px`; this.layer.style.top = `${g.headH}px`;
    for (const { box, chart } of this.items) {
      Object.assign(box.style, {
        left: `${g.posX(chart.c) + chart.dx * z - g.headerW}px`, top: `${g.posY(chart.r) + chart.dy * z - g.headH}px`,
        width: `${chart.w * z}px`, height: `${chart.h * z}px`,
      });
    }
  }
  bind(box, chart) {
    box.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) { this.select(chart.id); return; }
      e.preventDefault();
      if (!this.app.on.beforeSelect()) return;
      this.select(chart.id);
      this.app.on.focusGrid();
      const sizing = e.target.classList.contains('grip');
      const z = this.sheet.zoom || 1, x0 = e.clientX, y0 = e.clientY;
      const left0 = parseFloat(box.style.left), top0 = parseFloat(box.style.top);
      let moved = false;
      box.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dx = ev.clientX - x0, dy = ev.clientY - y0;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
        moved = true;
        if (sizing) { box.style.width = `${Math.max(160, chart.w * z + dx)}px`; box.style.height = `${Math.max(110, chart.h * z + dy)}px`; }
        else { box.style.left = `${left0 + dx}px`; box.style.top = `${top0 + dy}px`; }
      };
      const up = (ev) => {
        box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', up); box.removeEventListener('pointercancel', up);
        if (!moved) return;
        const dx = (ev.clientX - x0) / z, dy = (ev.clientY - y0) / z;
        if (sizing) this.app.on.chartChanged(chart, { w: Math.round(Math.max(160 / z, chart.w + dx)), h: Math.round(Math.max(110 / z, chart.h + dy)) });
        else this.app.on.chartChanged(chart, anchorAt(this.sheet, absX(this.sheet, chart.c) + chart.dx + dx, absY(this.sheet, chart.r) + chart.dy + dy));
      };
      box.addEventListener('pointermove', move); box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
    });
    box.addEventListener('dblclick', () => this.app.on.chartOpen(chart));
    box.addEventListener('contextmenu', (e) => { e.preventDefault(); this.select(chart.id); this.app.on.chartMenu(e.clientX, e.clientY, chart); });
  }
}
