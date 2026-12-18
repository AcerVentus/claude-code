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

// ---- run ------------------------------------------------------------------------------
const SHOTS = { 'pdf-editor': pdfEditor, sheets, photo, tracker, writer, projects };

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
