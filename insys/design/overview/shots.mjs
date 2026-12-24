// Takes the window pictures the suite overview shows, from the apps as they are now. Run:
//
//   node insys/design/overview/shots.mjs --out <folder> [--only pdf-editor,sheets]
//
// Each built app is started in its browser mode (its own scripts/serve.mjs), given a small
// sample to show, and photographed at 1440 x 900. The files are written as
// <out>/<app>-window.png, which is where ./build.mjs looks for them. Run `npm install` in
// each app first. Everything shown is made up for the picture.
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const apps = join(here, '..', '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const outDir = arg('out', here);
const only = arg('only', '').split(',').filter(Boolean);

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SIZE = { width: 1440, height: 900 };
const frame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const b64 = (bytes) => Buffer.from(bytes).toString('base64');

let browser;
/** Start one app's own server and open it in a fresh page. */
async function open(id, ready, context = {}) {
  const { start } = await import(pathToFileURL(join(apps, id, 'scripts', 'serve.mjs')).href);
  const server = await start(0);
  const ctx = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 2, colorScheme: 'light', locale: 'en-GB', timezoneId: 'UTC', ...context });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(ready);
  return { page, errors, close: async () => { await ctx.close(); server.close(); } };
}

// ---- InSys PDF Editor ---------------------------------------------------------------
/** A short report to show in the PDF Editor, drawn with the app's own PDF library. */
async function reportPdf() {
  const { PDFDocument, StandardFonts, rgb } = await import(pathToFileURL(join(apps, 'pdf-editor', 'node_modules', '@cantoo', 'pdf-lib', 'cjs', 'index.js')).href).then((m) => m.default || m);
  const pdf = await PDFDocument.create();
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold), sans = await pdf.embedFont(StandardFonts.Helvetica), serif = await pdf.embedFont(StandardFonts.TimesRoman);
  const ink = rgb(0.07, 0.07, 0.07), soft = rgb(0.42, 0.42, 0.4), bar = rgb(0.81, 0.24, 0.09), pale = rgb(0.96, 0.82, 0.75);
  const para = (page, y, lines) => { lines.forEach((t, i) => page.drawText(t, { x: 72, y: y - i * 17, size: 11.5, font: serif, color: ink })); return y - lines.length * 17; };
  const head = (page, n) => {
    page.drawText('Harbour Street Library', { x: 72, y: 800, size: 9, font: sans, color: soft });
    page.drawText(`Quarterly report · ${n}`, { x: 440, y: 800, size: 9, font: sans, color: soft });
  };
  let p = pdf.addPage([595.28, 841.89]);
  head(p, 1);
  p.drawText('Quarterly report', { x: 72, y: 738, size: 30, font: bold, color: ink });
  p.drawText('July to September 2026', { x: 72, y: 712, size: 13, font: sans, color: soft });
  let y = para(p, 672, [
    'Visits rose in every month of the quarter. The reading room was full on most weekday',
    'afternoons, and the two late evenings a week brought in readers who had not held a',
    'card before. Loans of printed books were steady; loans of e-books grew by a fifth.',
  ]);
  p.drawText('Visits by month', { x: 72, y: y - 22, size: 15, font: bold, color: ink });
  const base = y - 190;
  [['Apr', 61], ['May', 66], ['Jun', 70], ['Jul', 84], ['Aug', 92], ['Sep', 104]].forEach(([m, v], i) => {
    p.drawRectangle({ x: 96 + i * 70, y: base, width: 44, height: v * 1.25, color: i < 3 ? pale : bar });
    p.drawText(m, { x: 107 + i * 70, y: base - 15, size: 9.5, font: sans, color: soft });
    p.drawText(`${v * 100}`, { x: 100 + i * 70, y: base + v * 1.25 + 5, size: 9.5, font: sans, color: ink });
  });
  p.drawLine({ start: { x: 84, y: base }, end: { x: 512, y: base }, thickness: 0.8, color: soft });
  y = base - 52;
  p.drawText('What changed', { x: 72, y, size: 15, font: bold, color: ink });
  y = para(p, y - 26, [
    'Opening until eight on Tuesdays and Thursdays began in July. The children\u2019s corner',
    'moved to the ground floor in August, next to the entrance, and story time now runs',
    'twice a week. Twelve new study desks arrived in September.',
  ]);
  p.drawText('Next quarter', { x: 72, y: y - 22, size: 15, font: bold, color: ink });
  para(p, y - 48, [
    'We will ask readers about Sunday opening and report the answers in January.',
    'The catalogue moves to the new system in November; cards stay the same.',
  ]);
  for (const [n, title] of [[2, 'Loans'], [3, 'Events and groups'], [4, 'Budget']]) {
    p = pdf.addPage([595.28, 841.89]);
    head(p, n);
    p.drawText(title, { x: 72, y: 738, size: 24, font: bold, color: ink });
    para(p, 700, ['Figures for the quarter are set out below with those of the', 'same quarter last year beside them.']);
    for (let r = 0; r < 9; r++) p.drawRectangle({ x: 72, y: 630 - r * 24, width: 451, height: 24, borderColor: soft, borderWidth: 0.5, color: r === 0 ? pale : undefined });
  }
  const form = await PDFDocument.create();
  form.addPage([595.28, 841.89]).drawText('Library card application', { x: 72, y: 738, size: 24, font: await form.embedFont(StandardFonts.HelveticaBold) });
  return { report: await pdf.save(), form: await form.save() };
}

async function pdfEditor() {
  const { report, form } = await reportPdf();
  const s = await open('pdf-editor', () => document.body.dataset.ready === '1');
  const { page } = s;
  const load = async (bytes, name) => {
    await page.evaluate(({ data, name }) => window.insysApp.openFile({ name, path: null, data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) }), { data: b64(bytes), name });
    await page.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas');
  };
  await load(form, 'Card application.pdf');
  await load(report, 'Quarterly report.pdf');
  await page.waitForSelector('#thumbs .thumb canvas');
  // a point on page 1, given in PDF points from the top left, as a place in the window
  const at = (x, y) => page.evaluate(({ x, y }) => {
    const view = window.insysApp.viewer.getPageView(0), r = view.div.getBoundingClientRect(), k = view.viewport.scale;
    return { x: r.left + x * k, y: r.top + y * k };
  }, { x, y });
  const drag = async (x1, y1, x2, y2) => {
    const a = await at(x1, y1), b = await at(x2, y2);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 10 }); await page.mouse.up();
  };
  await page.click('#toolbar [data-tool="highlight"]');
  await drag(74, 183, 540, 183);
  await page.waitForFunction(() => window.insysApp.doc.objs[0].length === 1);
  await page.click('#toolbar [data-tool="text"]');
  const spot = await at(330, 128);
  await page.mouse.click(spot.x, spot.y);
  await page.keyboard.type('Approved for the board, 6 October');
  await frame(page);
  return s;
}

// ---- InSys Sheets -------------------------------------------------------------------
async function sheets() {
  const s = await open('sheets', () => document.body.dataset.ready === '1');
  const { page } = s;
  const rows = [['Region', 'Product', 'Month', 'Units', 'Price', 'Revenue']];
  const data = [['North', 'Apples', 'Jul', 150, 1.95], ['North', 'Pears', 'Jul', 80, 3.3], ['North', 'Plums', 'Aug', 140, 1.5], ['South', 'Apples', 'Jul', 120, 1.95], ['South', 'Pears', 'Aug', 100, 2.85],
    ['South', 'Plums', 'Sep', 170, 1.6], ['East', 'Apples', 'Aug', 130, 2.4], ['East', 'Pears', 'Sep', 60, 3.3], ['East', 'Plums', 'Jul', 40, 1.5], ['West', 'Apples', 'Sep', 130, 2.85], ['West', 'Pears', 'Aug', 150, 3.3], ['West', 'Plums', 'Sep', 160, 2.4]];
  data.forEach((r, i) => rows.push([...r, `=D${i + 2}*E${i + 2}`]));
  rows.push([], ['Total', '', '', '=SUM(D2:D13)', '', '=SUM(F2:F13)']);
  const summary = [['Region', 'Units', 'Revenue'], ...['North', 'South', 'East', 'West'].map((r) => [r, `=SUMIF($A$2:$A$13,H${['North', 'South', 'East', 'West'].indexOf(r) + 2},$D$2:$D$13)`, `=SUMIF($A$2:$A$13,H${['North', 'South', 'East', 'West'].indexOf(r) + 2},$F$2:$F$13)`])];
  const paste = (ref, table) => page.evaluate(({ ref, text }) => {
    const a = window.insysApp, wb = a.wb(), m = /^([A-Z])(\d+)$/.exec(ref);
    a.ops.pasteText(wb, wb.sheet, Number(m[2]) - 1, m[1].charCodeAt(0) - 65, text);
  }, { ref, text: table.map((r) => r.join('\t')).join('\n') });
  const select = (range) => page.evaluate((range) => {
    const a = window.insysApp, [p, q] = range.split(':').map((ref) => { const m = /^([A-Z])(\d+)$/.exec(ref); return { r: Number(m[2]) - 1, c: m[1].charCodeAt(0) - 65 }; });
    a.grid.selectRange({ r1: p.r, c1: p.c, r2: q.r, c2: q.c }); a.focusGrid();
  }, range);
  await paste('A1', rows);
  await paste('H1', summary);
  for (const range of ['A1:F1', 'H1:J1', 'A15:F15']) { await select(range); await page.click('[data-action="bold"]'); }
  for (const range of ['E2:F15', 'J2:J5']) { await select(range); await page.click('[data-action="fmt-currency"]'); }
  await select('H1:J5');
  await page.click('[data-action="chart"]');
  await page.waitForSelector('.dlg svg.chart');
  await page.fill('.dlg .field:has-text("Title") input >> nth=0', 'Units and revenue by region');
  await page.click('#dialogs .backdrop:last-child .dlg button.primary');
  await page.waitForSelector('#chartLayer .chartbox svg.chart');
  // drag the chart to sit under the small table, at H7
  const box = await page.locator('#chartLayer .chartbox').boundingBox();
  const to = await page.evaluate(() => { const a = window.insysApp, s = a.wb().sheet, c = s.charts[0]; let dx = 0, dy = 0; for (let i = 7; i < c.c; i++) dx -= s.colWidth(i); for (let i = c.r; i < 6; i++) dy += s.rowHeight(i); return { dx, dy }; });
  await page.mouse.move(box.x + 30, box.y + 14); await page.mouse.down(); await page.mouse.move(box.x + 10, box.y + 40, { steps: 3 }); await page.mouse.move(box.x + 30 + to.dx, box.y + 14 + to.dy, { steps: 6 }); await page.mouse.up();
  await page.waitForFunction(() => { const c = window.insysApp.wb().sheet.charts[0]; return c.r === 6 && c.c === 7; });
  // save it and open what was saved, so the picture shows a workbook that came from a file
  await page.evaluate(async () => {
    const a = window.insysApp;
    await a.openFile({ name: 'Fruit sales 2026.xlsx', path: null, data: a.bytesFor('xlsx') });
  });
  await page.waitForSelector('#chartLayer .chartbox svg.chart');
  await select('F15:F15');
  await frame(page);
  return s;
}

// ---- InSys Tracker ------------------------------------------------------------------
async function tracker() {
  const s = await open('tracker', () => document.body.dataset.ready === '1');
  const { page } = s;
  await page.click('[data-action="start-sample"]');
  await page.waitForSelector('#pane-work .nav');
  await page.locator('#pane-work .nav', { hasText: 'Website relaunch' }).first().click();
  await frame(page);
  await page.click('#viewtools [data-view="board"]');
  await frame(page);
  return s;
}

// ---- InSys Projects -----------------------------------------------------------------
async function projects() {
  const s = await open('projects', () => document.documentElement.dataset.ready === '1');
  const { page } = s;
  await page.click('[data-action="sample"]');
  await page.waitForSelector('.grid-row');
  await frame(page);
  return s;
}

// ---- InSys Writer -------------------------------------------------------------------
const REPORT_MD = `# Opening hours review

*Harbour Street Library, autumn 2026*

## Summary

Over twelve weeks we counted visits by hour and asked 340 readers when they would come if they could. Evening and Sunday visits are held back by the hours, not by demand, and a later closing time on two weekdays would cost less than the present Saturday overtime.

## Background

The library has kept the same hours since 2019. Since then two schools nearby have moved to a later timetable and the evening bus now runs until ten.

## Scope

- Visits, loans and room bookings from September to November.
- The mobile library, which keeps its own timetable.

## Findings

Visits climb through the afternoon and are cut off at closing time. The table sets the busiest hour of each day beside the last open hour.

| Day | Busiest hour | Last open hour | Visits in the last hour |
| --- | --- | --- | --- |
| Tuesday | 4 pm | 5 pm | 61 |
| Thursday | 4 pm | 5 pm | 58 |
| Saturday | 11 am | 1 pm | 74 |
`;

async function writer() {
  const s = await open('writer', () => document.body.dataset.ready === '1', { locale: 'en-GB' });
  const { page } = s;
  await page.evaluate(() => localStorage.setItem('insys-writer-settings', JSON.stringify({ author: 'Sam Rivers', paper: 'A4', units: 'cm' })));
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready === '1');
  const settle = async () => { await frame(page); await page.evaluate(() => { const ed = window.insys.mainEd(); if (ed) ed.layout.flush(); }); await frame(page); };
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.evaluate(() => { window.insys.act('open'); })]);
  await chooser.setFiles([{ name: 'Opening hours review.md', mimeType: 'text/markdown', buffer: Buffer.from(REPORT_MD) }]);
  await page.waitForSelector('.docscroll:not([hidden]) .ProseMirror');
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  await settle();
  const select = async (needle, end = false) => {
    const ok = await page.evaluate(([needle, end]) => {
      const ed = window.insys.target();
      let hit = null;
      ed.doc.descendants((node, pos) => {
        if (hit || !node.isTextblock) return !hit;
        const i = node.textBetween(0, node.content.size, undefined, '\ufffc').indexOf(needle);
        if (i >= 0) hit = [pos + 1 + i, pos + 1 + i + needle.length];
        return false;
      });
      if (hit) ed.goTo(end ? hit[1] : hit[0], hit[1]);
      return !!hit;
    }, [needle, end]);
    if (!ok) throw new Error(`"${needle}" is not in the document`);
    await frame(page);
  };
  // review it: two tracked changes and a comment
  await page.evaluate(() => { window.insys.act('track'); });
  await select('two weekdays');
  await page.keyboard.type('three weekdays');
  await select('since 2019', true);
  await page.keyboard.type(', when the reading room opened');
  await select('asked 340 readers');
  await page.keyboard.press('Control+Alt+m');
  await page.fill('#draftText', 'Can we say how the readers were chosen?');
  await page.click('#postComment');
  await page.click('#rtabs [data-tab="review"]');
  await page.click('#sideTabs [data-tab="comments"]');
  await select('Evening and Sunday', true);
  await page.evaluate(() => document.querySelector('.docscroll:not([hidden])').scrollTo(0, 0));
  await settle();
  return s;
}

// ---- InSys Photo --------------------------------------------------------------------
async function photo() {
  const s = await open('photo', () => document.body.dataset.ready === '1');
  const { page } = s;
  const settle = async () => { await page.waitForFunction(() => document.getElementById('busy').hidden); await frame(page); };
  // each layer is drawn here on a canvas and handed to the app as a layer of its own
  await page.evaluate(() => {
    const a = window.insysApp, W = 1200, H = 800;
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const layer = (draw) => { const c = new OffscreenCanvas(W, H), g = c.getContext('2d'); draw(g); return new a.core.Bitmap(W, H, g.getImageData(0, 0, W, H).data); };
    const ridge = (g, y0, rise, step, colour) => {
      g.fillStyle = colour; g.beginPath(); g.moveTo(0, H);
      for (let x = 0, y = y0; x <= W + step; x += step) { g.lineTo(x, y); y = Math.max(y0 - rise, Math.min(y0 + rise * 0.4, y + (rnd() - 0.5) * rise)); }
      g.lineTo(W, H); g.closePath(); g.fill();
    };
    const sky = layer((g) => {
      const k = g.createLinearGradient(0, 0, 0, 640);
      k.addColorStop(0, '#1d2a66'); k.addColorStop(0.45, '#7a3585'); k.addColorStop(0.8, '#d9577e'); k.addColorStop(1, '#f6a25c');
      g.fillStyle = k; g.fillRect(0, 0, W, H);
      g.fillStyle = '#ffffff';
      for (let i = 0; i < 150; i++) { g.globalAlpha = 0.35 + rnd() * 0.6; g.beginPath(); g.arc(rnd() * W, rnd() * 430, 0.6 + rnd() * 1.3, 0, 7); g.fill(); }
    });
    a.setDocument(a.core.documentFromBitmap(sky), { name: 'Evening at the lake.insysphoto' });
    a.ops.setLayerProps(a.doc, a.doc.activeId, { name: 'Sky' });
    const add = (name, draw, props) => { const l = a.ops.addImageLayer(a.doc, layer(draw), name, 0, 0); if (props) a.ops.setLayerProps(a.doc, l.id, props); return l.id; };
    window.sunLayer = add('Sun', (g) => {
      const k = g.createRadialGradient(830, 560, 10, 830, 560, 330);
      k.addColorStop(0, 'rgba(255,238,190,1)'); k.addColorStop(0.25, 'rgba(255,190,120,.8)'); k.addColorStop(1, 'rgba(255,150,120,0)');
      g.fillStyle = k; g.fillRect(0, 0, W, H);
    }, { blend: 'screen' });
    add('Far hills', (g) => ridge(g, 500, 70, 60, '#8a4a8f'), { opacity: 0.8 });
    add('Hills', (g) => ridge(g, 560, 90, 90, '#40215c'));
    add('Lake', (g) => {
      const k = g.createLinearGradient(0, 620, 0, H);
      k.addColorStop(0, '#f39a5e'); k.addColorStop(0.3, '#b04a86'); k.addColorStop(1, '#3a2060');
      g.fillStyle = k; g.fillRect(0, 620, W, H - 620);
      g.strokeStyle = 'rgba(255,214,150,.75)'; g.lineWidth = 2.5;
      for (let i = 0; i < 26; i++) { const y = 632 + i * 6.4, half = 22 + i * 4.6 + rnd() * 10; g.beginPath(); g.moveTo(830 - half, y); g.lineTo(830 + half, y); g.stroke(); }
    });
    add('Trees', (g) => {
      g.fillStyle = '#150e2b'; g.beginPath(); g.moveTo(0, H); g.lineTo(0, 650); g.lineTo(330, 650); g.lineTo(440, H); g.closePath(); g.fill();
      for (let i = 0; i < 15; i++) { const x = 14 + i * 21, top = 470 + rnd() * 120; g.beginPath(); g.moveTo(x - 9, 660); g.lineTo(x, top); g.lineTo(x + 9, 660); g.closePath(); g.fill(); }
    });
    a.view.fit();
  });
  await settle();
  const at = (x, y) => page.evaluate(({ x, y }) => { const v = window.insysApp.view, r = v.canvas.getBoundingClientRect(), p = v.toScreen(x, y); return { x: r.left + p.x, y: r.top + p.y }; }, { x, y });
  // the words, with the Text tool
  await page.evaluate(() => { const a = window.insysApp; a.setTool('text'); a.setColor('fg', [255, 240, 214]); });
  const spot = await at(70, 150);
  await page.mouse.click(spot.x, spot.y);
  await page.keyboard.type('Evening at the lake');
  const size = page.locator('#panel [name="size"]');
  await size.fill('76'); await size.dispatchEvent('change');
  await page.click('#panel button[data-value="apply"]');
  await page.waitForFunction(() => !window.insysApp.busyPanel);
  await settle();
  // two adjustment layers on top, through the Layers panel
  for (const [type, set] of [['vibrance', { vibrance: 35 }], ['curves', null]]) {
    await page.click('#layerButtons [data-menu="new-adjust"]');
    await page.click(`.menu [data-id="adjlayer:${type}"]`);
    for (const [name, value] of Object.entries(set || {})) { const el = page.locator(`#panel [name="${name}"]`); await el.fill(String(value)); await el.dispatchEvent('change'); }
    await page.click('#panel button[data-value="apply"]');
    await page.waitForFunction(() => !window.insysApp.busyPanel);
    await settle();
  }
  // back on the Sun layer, with an ellipse drawn round the sun
  await page.locator('#layerList .layer', { hasText: 'Sun' }).click();
  await page.evaluate(() => window.insysApp.setTool('select-ellipse'));
  const a = await at(690, 420), b = await at(970, 700);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
  await page.mouse.move(a.x - 300, a.y - 60);
  await settle();
  return s;
}

// ---- InSys Video --------------------------------------------------------------------
/**
 * Three short films, a piece of music and a still, drawn and played here and written as
 * files with the app's own container library, then brought in through the Import button
 * and cut together. The browser that takes the picture has VP9 and Opus built in.
 */
async function video() {
  const s = await open('video', () => document.body.dataset.ready === '1');
  const { page } = s;
  const settle = async () => { await page.waitForFunction(() => document.getElementById('busy').hidden); await frame(page); };
  const made = await page.evaluate(async () => {
    const MB = await import('/vendor/mediabunny.js');
    const W = 1280, H = 720, FPS = 30, SR = 48000;
    let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const stars = Array.from({ length: 140 }, () => [rnd() * W, rnd() * 380, 0.5 + rnd() * 1.2, 0.3 + rnd() * 0.7]);
    const glints = Array.from({ length: 60 }, () => [rnd(), rnd(), rnd()]);
    const sky = (g, stops, to = H) => { const k = g.createLinearGradient(0, 0, 0, to); stops.forEach(([at, c]) => k.addColorStop(at, c)); g.fillStyle = k; g.fillRect(0, 0, W, H); };
    const sea = (g, top, a, b, t, glow) => {
      const k = g.createLinearGradient(0, top, 0, H); k.addColorStop(0, a); k.addColorStop(1, b); g.fillStyle = k; g.fillRect(0, top, W, H - top);
      g.strokeStyle = glow; g.lineWidth = 2;
      for (const [x, y, ph] of glints) { const yy = top + 8 + y * (H - top - 14), half = 10 + 46 * y, xx = (x * W + Math.sin(t * 1.3 + ph * 7) * 14 * (0.4 + y)); g.globalAlpha = 0.25 + 0.5 * Math.abs(Math.sin(t * 1.7 + ph * 9)); g.beginPath(); g.moveTo(xx - half, yy); g.lineTo(xx + half, yy); g.stroke(); }
      g.globalAlpha = 1;
    };
    const boat = (g, x, y, k, colour) => {
      g.fillStyle = colour; g.beginPath(); g.moveTo(x - 46 * k, y); g.lineTo(x + 46 * k, y); g.lineTo(x + 30 * k, y + 16 * k); g.lineTo(x - 34 * k, y + 16 * k); g.closePath(); g.fill();
      g.fillRect(x - 2 * k, y - 84 * k, 4 * k, 84 * k);
      g.beginPath(); g.moveTo(x + 4 * k, y - 80 * k); g.lineTo(x + 44 * k, y - 8 * k); g.lineTo(x + 4 * k, y - 8 * k); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(x - 4 * k, y - 66 * k); g.lineTo(x - 34 * k, y - 8 * k); g.lineTo(x - 4 * k, y - 8 * k); g.closePath(); g.fill();
    };
    const scenes = {
      'Harbour at dawn.webm': { seconds: 6, draw(g, t, u) {
        sky(g, [[0, '#23305f'], [0.45, '#b4577a'], [0.62, '#f08a5a'], [0.7, '#fbd08a']], 470);
        const sy = 470 - 150 * u;
        const k = g.createRadialGradient(840, sy, 8, 840, sy, 300); k.addColorStop(0, 'rgba(255,244,205,1)'); k.addColorStop(0.16, 'rgba(255,214,140,.9)'); k.addColorStop(1, 'rgba(255,170,110,0)');
        g.fillStyle = k; g.fillRect(0, 0, W, 470);
        g.fillStyle = '#3b2a5c'; g.beginPath(); g.moveTo(0, 470); g.lineTo(0, 410); g.lineTo(150, 372); g.lineTo(300, 418); g.lineTo(420, 436); g.lineTo(520, 470); g.closePath(); g.fill();
        sea(g, 470, '#e58b62', '#2c2452', t, 'rgba(255,226,170,.9)');
        boat(g, 380 + 150 * u, 520 + Math.sin(t * 2) * 3, 1.15, '#1b1634');
        boat(g, 1010 - 50 * u, 492 + Math.sin(t * 2 + 2) * 2, 0.55, '#2a2048');
      } },
      'Gulls over the bay.webm': { seconds: 5, draw(g, t, u) {
        sky(g, [[0, '#3f8fd0'], [0.6, '#a9d6ee'], [0.72, '#e4f2f4']], 500);
        g.fillStyle = 'rgba(255,255,255,.85)';
        for (const [x, y, r] of [[160, 150, 62], [240, 168, 48], [90, 176, 40], [820, 110, 54], [900, 128, 70], [990, 136, 44], [560, 250, 38], [620, 258, 30]]) { g.beginPath(); g.ellipse((x + 60 * u * (r / 40)) % (W + 160) - 20, y, r * 1.5, r * 0.62, 0, 0, 7); g.fill(); }
        g.fillStyle = '#2f7d6c'; g.beginPath(); g.moveTo(W, 500); g.lineTo(W, 420); g.lineTo(1080, 396); g.lineTo(930, 452); g.lineTo(790, 500); g.closePath(); g.fill();
        sea(g, 500, '#3d9cc4', '#0d5a7e', t, 'rgba(255,255,255,.8)');
        g.strokeStyle = '#1c2b3a'; g.lineWidth = 4; g.lineCap = 'round';
        for (const [x, y, k, ph] of [[300, 230, 1.2, 0], [420, 180, 0.9, 1], [520, 290, 1, 2], [700, 210, 0.7, 3], [760, 330, 1.3, 4]]) {
          const xx = x + 210 * u * k, yy = y - 40 * u + Math.sin(t * 3 + ph) * 6, flap = Math.sin(t * 9 + ph) * 12 * k;
          g.beginPath(); g.moveTo(xx - 30 * k, yy - flap); g.quadraticCurveTo(xx - 12 * k, yy - 14 * k - flap * 0.3, xx, yy); g.quadraticCurveTo(xx + 12 * k, yy - 14 * k - flap * 0.3, xx + 30 * k, yy - flap); g.stroke();
        }
      } },
      'Lighthouse at dusk.webm': { seconds: 5, draw(g, t, u) {
        sky(g, [[0, '#0d1436'], [0.5, '#2b2a6a'], [0.72, '#7b4a8c']], 520);
        g.fillStyle = '#fff'; for (const [x, y, r, a] of stars) { g.globalAlpha = a * (0.6 + 0.4 * Math.sin(t * 3 + x)); g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); } g.globalAlpha = 1;
        const turn = -0.5 + u * 1.5, lx = 890, ly = 250;
        for (const side of [0, Math.PI]) { const a = turn + side, spread = 0.11; const k = g.createRadialGradient(lx, ly, 10, lx, ly, 900); k.addColorStop(0, 'rgba(255,236,170,.75)'); k.addColorStop(1, 'rgba(255,236,170,0)'); g.fillStyle = k; g.beginPath(); g.moveTo(lx, ly); g.lineTo(lx + Math.cos(a - spread) * 1500, ly + Math.sin(a - spread) * 420); g.lineTo(lx + Math.cos(a + spread) * 1500, ly + Math.sin(a + spread) * 420); g.closePath(); g.fill(); }
        sea(g, 520, '#3a3470', '#0a0e26', t, 'rgba(255,236,170,.55)');
        g.fillStyle = '#0b0d20'; g.beginPath(); g.moveTo(640, 560); g.lineTo(760, 486); g.lineTo(1010, 470); g.lineTo(1180, 520); g.lineTo(W, 540); g.lineTo(W, 600); g.lineTo(700, 600); g.closePath(); g.fill();
        g.fillStyle = '#e9e4f2'; g.beginPath(); g.moveTo(862, 480); g.lineTo(874, 276); g.lineTo(906, 276); g.lineTo(918, 480); g.closePath(); g.fill();
        g.fillStyle = '#c2413f'; g.fillRect(868, 380, 44, 34); g.fillRect(872, 300, 36, 26);
        g.fillStyle = '#1a1c33'; g.fillRect(866, 262, 48, 14); g.beginPath(); g.moveTo(870, 232); g.lineTo(890, 212); g.lineTo(910, 232); g.closePath(); g.fill();
        g.fillStyle = '#ffeeb0'; g.fillRect(874, 232, 32, 30);
      } },
    };
    const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 32768) t += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(t); };
    /** Sound of the sea for a film: slow swells of soft noise. */
    const swell = (seconds, phase) => {
      const n = Math.round(seconds * SR), data = new Float32Array(n * 2); let low = 0;
      for (let i = 0; i < n; i++) { low += ((rnd() * 2 - 1) - low) * 0.06; const v = low * 0.9 * (0.35 + 0.65 * Math.sin((i / SR) * 1.9 + phase) ** 2); data[i * 2] = v; data[i * 2 + 1] = v; }
      return data;
    };
    const out = [];
    let phase = 0;
    for (const [name, { seconds, draw }] of Object.entries(scenes)) {
      const output = new MB.Output({ format: new MB.WebMOutputFormat(), target: new MB.BufferTarget() });
      const vs = new MB.VideoSampleSource({ codec: 'vp9', bitrate: 5e6, keyFrameInterval: 1 }), as = new MB.AudioSampleSource({ codec: 'opus', bitrate: 128000 });
      output.addVideoTrack(vs, { frameRate: FPS }); output.addAudioTrack(as);
      await output.start();
      const canvas = new OffscreenCanvas(W, H), g = canvas.getContext('2d'), n = seconds * FPS;
      for (let i = 0; i < n; i++) { g.save(); draw(g, i / FPS, i / (n - 1)); g.restore(); const f = new MB.VideoSample(canvas, { timestamp: i / FPS, duration: 1 / FPS }); await vs.add(f); f.close(); }
      const a = new MB.AudioSample({ data: swell(seconds, phase += 1.3), format: 'f32', numberOfChannels: 2, sampleRate: SR, timestamp: 0 }); await as.add(a); a.close();
      await output.finalize();
      out.push({ name, type: 'video/webm', b64: b64(new Uint8Array(output.target.buffer)) });
    }
    // the music: slow chords, each note fading as a plucked string does (16-bit WAV, written by hand)
    const seconds = 16, n = seconds * SR, pcm = new Int16Array(n * 2);
    const chords = [[220, 277.18, 329.63], [196, 246.94, 293.66], [174.61, 220, 261.63], [196, 246.94, 329.63]];
    for (let i = 0; i < n; i++) {
      const t = i / SR, beat = t % 1, bar = chords[Math.floor(t / 2) % chords.length], note = bar[Math.floor(t * 2) % 3];
      const env = Math.exp(-beat * 2.2) * Math.min(1, beat * 60), pad = 0.12 * (Math.sin(2 * Math.PI * bar[0] / 2 * t) + Math.sin(2 * Math.PI * bar[2] / 2 * t));
      const v = 0.42 * env * (Math.sin(2 * Math.PI * note * t) + 0.4 * Math.sin(4 * Math.PI * note * t)) + pad * (0.6 + 0.4 * Math.sin(t * 0.8));
      pcm[i * 2] = pcm[i * 2 + 1] = Math.round(Math.max(-1, Math.min(1, v * 0.8)) * 32767);
    }
    const wav = new Uint8Array(44 + pcm.byteLength), dv = new DataView(wav.buffer);
    [['RIFF', 0], ['WAVE', 8], ['fmt ', 12], ['data', 36]].forEach(([w, at]) => [...w].forEach((c, i) => { wav[at + i] = c.charCodeAt(0); }));
    dv.setUint32(4, 36 + pcm.byteLength, true); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true); dv.setUint32(24, SR, true); dv.setUint32(28, SR * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); dv.setUint32(40, pcm.byteLength, true);
    wav.set(new Uint8Array(pcm.buffer), 44);
    out.push({ name: 'Slow strings.wav', type: 'audio/wav', b64: b64(wav) });
    // a still: the mark shown at the end
    const c = new OffscreenCanvas(W, H), g = c.getContext('2d');
    sky(g, [[0, '#0b7a82'], [1, '#0a3f4f']]);
    g.strokeStyle = '#ffffff'; g.lineWidth = 10; g.lineCap = 'round';
    for (let i = 0; i < 3; i++) { g.beginPath(); for (let x = 470; x <= 810; x += 10) { const y = 330 + i * 34 + Math.sin((x - 470) / 34 + i) * 10; if (x === 470) g.moveTo(x, y); else g.lineTo(x, y); } g.stroke(); }
    g.fillStyle = '#ffc83d'; g.beginPath(); g.arc(640, 270, 34, Math.PI, 0); g.fill();
    g.fillStyle = '#ffffff'; g.font = '600 44px Helvetica Neue, Helvetica, Arial, sans-serif'; g.textAlign = 'center'; g.fillText('Harbour Films', 640, 500);
    out.push({ name: 'Harbour Films mark.png', type: 'image/png', b64: b64(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())) });
    return out;
  });
  const chooser = page.waitForEvent('filechooser');
  await page.click('#mediaPane [data-action="import"]');
  await (await chooser).setFiles(made.map((f) => ({ name: f.name, mimeType: f.type, buffer: Buffer.from(f.b64, 'base64') })));
  await page.waitForFunction((n) => {
    const a = window.insysApp.app;
    return a.project.media.length === n && a.project.media.every((m) => { const r = a.runtime.get(m.id); return r && r.status === 'ready' && (m.kind === 'audio' || r.thumbUrl) && (!m.audio || r.peaks); });
  }, made.length, { timeout: 120000 });
  await settle();
  // the cut: three films with their sound, a title over the first, the mark at the end, music under all of it
  await page.evaluate(() => {
    const { app, edit, ops, run } = window.insysApp;
    const id = (name) => app.project.media.find((m) => m.name.startsWith(name)).id;
    const clip = (track, at) => app.project.tracks.find((t) => t.id === track).clips.find((c) => c.start === at).id;
    const step = (label, fn) => { if (!edit(label, fn)) throw new Error(`the sample edit "${label}" changed nothing`); };
    app.file.name = 'A day at the harbour';
    step('Add clip', (p) => ops.addFromMedia(p, { mediaId: id('Harbour'), at: 0, videoTrackId: 'v1', audioTrackId: 'a1' }));
    step('Add clip', (p) => ops.addFromMedia(p, { mediaId: id('Gulls'), at: 180, videoTrackId: 'v1', audioTrackId: 'a1', srcIn: 15, srcOut: 135 }));
    step('Add clip', (p) => ops.addFromMedia(p, { mediaId: id('Lighthouse'), at: 300, videoTrackId: 'v1', audioTrackId: 'a1' }));
    step('Add clip', (p) => ops.addFromMedia(p, { mediaId: id('Harbour Films'), at: 450, videoTrackId: 'v1', duration: 60 }));
    step('Add music', (p) => ops.addFromMedia(p, { mediaId: id('Slow strings'), at: 0, audioTrackId: 'a2' }));
    step('Add title', (p) => ops.addTitle(p, { trackId: 'v2', at: 24, duration: 126, title: { text: 'A day at the harbour', size: 84, outlineWidth: 0 } }));
    step('Add title', (p) => ops.addTitle(p, { trackId: 'v2', at: 318, duration: 96, title: { text: 'Evening', size: 64 } }));
    step('Transition', (p) => ops.setTransition(p, { ids: [clip('v1', 180)], edge: 'in', transition: { type: 'dissolve', duration: 24 } }));
    step('Transition', (p) => ops.setTransition(p, { ids: [clip('v1', 300)], edge: 'in', transition: { type: 'wipe', duration: 20, dir: 'left' } }));
    step('Transition', (p) => ops.setTransition(p, { ids: [clip('v1', 450)], edge: 'in', transition: { type: 'dip', duration: 18, color: '#000000' } }));
    for (const at of [24, 318]) { step('Fade', (p) => ops.setTransition(p, { ids: [clip('v2', at)], edge: 'in', transition: { type: 'dissolve', duration: 15 } })); step('Fade', (p) => ops.setTransition(p, { ids: [clip('v2', at)], edge: 'out', transition: { type: 'dissolve', duration: 15 } })); }
    step('Sound', (p) => ops.setClips(p, { ids: [clip('a2', 0)], patch: { gainDb: -6, fadeIn: 30, fadeOut: 60 } }));
    step('Marker', (p) => ops.addMarker(p, { frame: 180, name: 'Gulls', color: ops.MARKER_COLORS[1] }));
    step('Marker', (p) => ops.addMarker(p, { frame: 300, name: 'Evening', color: ops.MARKER_COLORS[4] }));
    run('zoom-fit');
    run('seek', 96);
  });
  await page.waitForSelector('#timelineCanvas[data-frame="96"]');
  await settle();
  // the first film in the source viewer, and the title picked so that the panel shows its settings
  await page.locator('#binList .binitem', { hasText: 'Lighthouse' }).click();
  await settle();
  const spot = await page.evaluate(() => {
    const a = window.insysApp.app, lane = document.querySelector('.lane[data-track="v2"]').getBoundingClientRect();
    return { x: document.getElementById('lanesInner').getBoundingClientRect().left + 60 * a.zoom, y: lane.top + lane.height / 2 };
  });
  await page.mouse.click(spot.x, spot.y);
  await page.mouse.move(spot.x + 40, spot.y - 200);
  await page.waitForFunction(() => window.insysApp.app.selection.size === 1);
  await settle();
  await page.waitForTimeout(400);
  return s;
}

// ---- InSys Slides -------------------------------------------------------------------
/** A short deck, made with the app's own engine and opened as a PowerPoint file. */
async function slidesDeck() {
  const at = (file) => import(pathToFileURL(join(apps, 'slides', 'app', 'js', 'core', file)).href);
  const [{ newDeck }, O, { newShape, newConnector, newTable, textBody, para }, { writePptx }] = await Promise.all([at('themes.js'), at('ops.js'), at('model.js'), at('pptx-write.js')]);
  const IN = 914400;
  const deck = newDeck({ theme: 'marigold' });
  const layout = (name) => Object.values(deck.layouts).find((l) => l.name === name).id;
  const text = (lines) => textBody(lines.map((l) => (typeof l === 'string' ? para(l) : { ...para(l[0]), pr: { lvl: 1 } })));
  const put = (slide, i, lines) => { slide.shapes[i].text = text(lines); };
  const first = deck.slides[deck.order[0]];
  put(first, 0, ['Longer opening hours']);
  put(first, 1, ['What 340 readers told us']);
  const asked = deck.slides[O.addSlide(deck, layout('Title and Content'))];
  put(asked, 0, ['What readers asked for']);
  put(asked, 1, ['Evenings until nine on three weekdays', ['Tuesday, Wednesday, Thursday'], 'Sunday afternoons', 'The reading room open through lunch']);
  const way = deck.slides[O.addSlide(deck, layout('Title Only'))];
  put(way, 0, ['From survey to decision']);
  const size = deck.meta.size, w = 2.6 * IN, h = 1.3 * IN, gap = (size.w - 3 * w) / 4, y = 2.9 * IN;
  const steps = ['Survey', 'Trial', 'Decision'].map((label, i) => {
    const s = newShape(20 + i, 'roundRect', Math.round(gap + i * (w + gap)), y, w, h);
    s.text = textBody([para(label)], { anchor: 'ctr' });
    s.text.paras[0].pr = { algn: 'ctr' };
    s.fill = { t: 'solid', c: { t: 'scheme', v: `accent${i + 1}` } };
    // the middle box is dark in this theme: its word is written in the light colour
    s.text.paras[0].runs[0].rp = { fill: { t: 'solid', c: { t: 'scheme', v: i === 1 ? 'bg1' : 'tx1' } } };
    return s;
  });
  const joins = [0, 1].map((i) => { const c = newConnector(30 + i, 'straightConnector1', 0, 0, IN, 0); c.st = { id: 20 + i, idx: 3 }; c.end = { id: 21 + i, idx: 1 }; c.line = { ...c.line, w: 28575, tail: { type: 'triangle', w: 'med', len: 'med' } }; return c; });
  const when = ['340 readers, spring', 'Twelve weeks, from September', 'Board meeting, January'].map((label, i) => {
    const s = newShape(40 + i, 'rect', Math.round(gap + i * (w + gap)), y + h + 0.25 * IN, w, 0.5 * IN);
    s.fill = { t: 'none' }; s.line = { fill: { t: 'none' } };
    s.text = textBody([para(label)], { anchor: 't' });
    s.text.paras[0].pr = { algn: 'ctr' };
    s.text.paras[0].runs[0].rp = { sz: 16, fill: { t: 'solid', c: { t: 'scheme', v: 'tx1' } } };
    return s;
  });
  O.addShapes(way, [...steps, ...joins, ...when]);
  O.reroute(deck, way);
  O.setNotes(way, 'The trial only runs if the board agrees to the two extra posts.');
  const visits = deck.slides[O.addSlide(deck, layout('Title Only'))];
  put(visits, 0, ['Visits in the trial weeks']);
  const table = newTable(50, Math.round(size.w * 0.12), 2.2 * IN, Math.round(size.w * 0.76), 2.8 * IN, 4, 3);
  [['Day', 'Before', 'In the trial'], ['Tuesday evening', '0', '212'], ['Thursday evening', '0', '187'], ['Sunday afternoon', '0', '304']].forEach((row, r) => row.forEach((v, c) => { table.rows[r].cells[c].text = textBody([para(v)]); }));
  O.addShapes(visits, [table]);
  const next = deck.slides[O.addSlide(deck, layout('Section Header'))];
  put(next, 0, ['Next steps']);
  put(next, 1, ['Board paper by 10 January']);
  return writePptx(deck, { now: new Date('2026-12-01T09:00:00Z') });
}
async function slides() {
  const s = await open('slides', () => document.body.dataset.ready === '1');
  const { page } = s;
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.evaluate(() => { window.insys.run('open'); })]);
  await chooser.setFiles([{ name: 'Opening hours.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: Buffer.from(await slidesDeck()) }]);
  await page.waitForFunction(() => window.insys.app.docs.length === 1 && document.getElementById('busy').hidden);
  await frame(page);
  // the third slide, with its speaker notes open and the middle step selected
  await page.locator('#thumbs .thumb').nth(2).click();
  await frame(page);
  await page.click('#btnNotes');
  await frame(page);
  await page.evaluate(() => { window.insys.stage.select([21]); });
  await page.evaluate(() => document.fonts.ready);
  await frame(page);
  return s;
}

// ---- run ------------------------------------------------------------------------------
const SHOTS = { 'pdf-editor': pdfEditor, sheets, photo, tracker, writer, projects, video, slides };

browser = await chromium.launch();
mkdirSync(outDir, { recursive: true });
for (const [id, make] of Object.entries(SHOTS)) {
  if (only.length && !only.includes(id)) continue;
  const s = await make();
  // a passing message ("Changes are now tracked.") must not be in the picture
  await s.page.waitForFunction(() => !document.querySelector('#toasts .toast, #toast:not([hidden])'), null, { timeout: 20000 });
  await frame(s.page);
  if (s.errors.length) throw new Error(`${id}: the app reported an error: ${s.errors.join(' | ')}`);
  const file = join(outDir, `${id}-window.png`);
  writeFileSync(file, await s.page.screenshot({ type: 'png' }));
  await s.close();
  const { version } = JSON.parse(readFileSync(join(apps, id, 'package.json'), 'utf8'));
  console.log(`${id} ${version}: ${file}`);
}
await browser.close();
