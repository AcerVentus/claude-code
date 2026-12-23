// Draws the "suite so far" overview: every InSys app with its icon, status, version and
// a picture of its window, plus the plan for the single suite installer. Run:
//
//   node insys/design/overview/shots.mjs --out <pictures>
//   node insys/design/overview/build.mjs --shots <pictures> --out <folder>
//
// --shots  folder that holds the window pictures named in SUITE below (default: this folder).
//          ./shots.mjs takes them from the apps as they are now; run it first, so that the
//          windows shown are those of the versions named.
// --out    where suite-overview.png and suite-icon-family.png are written (default: this folder)
// --date   the date at the foot (default: today)
//
// Icons come from the shared recipe in ../icons/build.mjs, and versions are read from each
// app's package.json, so the picture cannot drift from the apps. What an app's status is,
// and the words under it, are kept in SUITE: update them when an app moves on. The script
// stops if SUITE calls an app planned that has code, or built that has none.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPS, iconSvg } from '../icons/build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const shots = arg('shots', here);
const outDir = arg('out', here);
const today = arg('date', new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }));

/** state: built | building | planned. `shot` is a file under --shots. Listed in the order they are shown: the built apps, then those to come. */
const SUITE = [
  {
    id: 'pdf-editor', state: 'built', label: 'Built',
    line: 'View, comment, edit, sign and reorganise PDFs.',
    points: ['What you add stays editable after saving and reopening', 'Tabs that detach into windows and join back', 'Forms, redaction, certificate signatures'],
    shot: 'pdf-editor-window.png',
  },
  {
    id: 'sheets', state: 'built', label: 'Built',
    line: 'A spreadsheet that opens and saves Excel workbooks.',
    points: ['406 Excel-compatible functions', 'Pivot tables and charts', 'Excel .xlsx and CSV files'],
    shot: 'sheets-window.png',
  },
  {
    id: 'photo', state: 'built', label: 'Built',
    line: 'A photo editor with layers.',
    points: ['Layers, masks and 16 blend modes', 'Lasso, magic wand, curves, filters', 'Photoshop .psd, PNG, JPEG, WebP'],
    shot: 'photo-window.png',
  },
  {
    id: 'tracker', state: 'built', label: 'Built',
    line: 'A project and task tracker with eight views of the same work.',
    points: ['Lists, boards, calendar, sprints and workload', 'Timeline with dependencies and a critical path', 'Reports exported as an Excel workbook'],
    shot: 'tracker-window.png',
  },
  {
    id: 'writer', state: 'built', label: 'Built',
    line: 'A word processor that opens and saves Word documents.',
    points: ['Styles, tables, pictures, headers and footers', 'Tracked changes, comments, find and replace', 'Word .docx, PDF, Markdown and HTML files'],
    shot: 'writer-window.png',
  },
  {
    id: 'projects', state: 'built', label: 'Built',
    line: 'Project scheduling: Gantt charts, the critical path, resources, costs and baselines.',
    points: ['Links with lags, constraints, calendars and slack', 'Resource leveling, cost, baselines, earned value', 'Opens Microsoft Project .mpp and Primavera files'],
    shot: 'projects-window.png',
  },
  {
    id: 'video', state: 'built', label: 'Built',
    line: 'A video editor: films cut on a timeline with sound, titles and transitions, then exported.',
    points: ['Insert, overwrite, ripple, roll, slip and slide', 'Titles, transitions, speed, sound levels and fades', 'Exports MP4 and WebM; proxies for heavy footage'],
    shot: 'video-window.png',
  },
  {
    id: 'slides', state: 'built', label: 'Built',
    line: 'Presentations: slides built from themes and shapes, then shown with a presenter view.',
    points: ['187 shapes, pictures, tables, themes and layouts', 'Show with presenter view, pen and laser pointer', 'Opens and saves PowerPoint .pptx; exports PDF'],
    shot: 'slides-window.png',
  },
];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const icon = (id, size) => iconSvg(APPS[id]).replace('width="1024" height="1024"', `width="${size}" height="${size}"`);
/** The app's version as its package.json has it: 1.5.0 is shown as 1.5, 1.0.1 in full. */
function version(id) {
  const pkg = join(here, '..', '..', id, 'package.json');
  if (!existsSync(pkg)) return null;
  return JSON.parse(readFileSync(pkg, 'utf8')).version.replace(/^(\d+\.\d+)\.0$/, '$1');
}
function picture(file) {
  const path = join(shots, file);
  if (!existsSync(path)) throw new Error(`window picture not found: ${path}`);
  return `data:image/png;base64,${readFileSync(path).toString('base64')}`;
}

// the status in SUITE is typed by hand; the code is not, so let the code have the last word
for (const a of SUITE) {
  if (!APPS[a.id]) throw new Error(`${a.id} has no icon in ../icons/build.mjs`);
  if (a.state === 'planned' && version(a.id)) throw new Error(`${APPS[a.id].name} is listed as planned but insys/${a.id} holds version ${version(a.id)}: set its state in SUITE`);
  if (a.state === 'built' && !version(a.id)) throw new Error(`${APPS[a.id].name} is listed as built but there is no insys/${a.id}/package.json`);
}
const built = SUITE.filter((a) => a.state === 'built');
// The single installer (insys/suite). Here too the code has the last word: the folder is there
// once its pull request is merged, and its own list says which apps it packs.
const suiteVersion = version('suite');
const suiteIds = (() => {
  try { const m = /APP_IDS\s*=\s*\[([^\]]*)\]/.exec(readFileSync(join(here, '..', '..', 'suite', 'scripts', 'assemble.mjs'), 'utf8')); return m ? m[1].match(/[a-z][a-z-]*/g) : null; } catch { return null; }
})();
// Until then: the installer was built from the seven apps that existed before Slides.
const packed = suiteIds ? SUITE.filter((a) => suiteIds.includes(a.id)) : SUITE.filter((a) => a.state === 'built' && a.id !== 'slides');
const notPacked = SUITE.filter((a) => a.state === 'built' && !packed.includes(a));
const listOf = (apps) => apps.map((a) => APPS[a.id].name.replace(/^InSys /, '')).join(', ').replace(/, ([^,]*)$/, ' and $1');
const building = SUITE.filter((a) => a.state === 'building');
const planned = SUITE.filter((a) => a.state === 'planned');
// the family row is 1568px wide inside its card; icons shrink as the family grows
const FAMILY_ICON = Math.min(232, Math.floor(1568 / SUITE.length) - 20);
const count = (state) => SUITE.filter((a) => a.state === state).length;
const pill = (a) => `<span class="pill ${a.state}">${esc(a.label)}</span>`;

const css = `
  *{box-sizing:border-box}
  body{margin:0;background:#f4f4f1;color:#0b0b0b;font:16px/1.45 Inter,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
  main{width:1760px;padding:72px 80px 64px}
  h1,h2,h3,p,figure,ol{margin:0}
  header{display:flex;align-items:flex-end;justify-content:space-between;gap:40px}
  .eyebrow{font-size:14px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#6f6d68}
  h1{font:700 68px/1.02 "Inter Display",Inter,sans-serif;letter-spacing:-.025em;margin-top:14px}
  .lede{font-size:21px;color:#52514e;margin-top:18px;max-width:820px}
  .tally{display:flex;gap:36px;text-align:right}
  .tally b{display:block;font:700 44px/1 "Inter Display",Inter,sans-serif;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
  .tally span{font-size:14px;color:#6f6d68}
  h2{font-size:14px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#6f6d68;margin:64px 0 22px;display:flex;align-items:center;gap:18px}
  h2::after{content:"";flex:1;height:1px;background:#d6d5cd}

  .family{display:grid;grid-template-columns:repeat(${SUITE.length},1fr);background:#fff;border:1px solid #e1e0d9;border-radius:24px;padding:36px 16px 34px;margin-top:56px}
  .family figure{text-align:center}
  .family svg{display:block;margin:0 auto}
  .family b{display:block;font-size:${SUITE.length > 6 ? 18 : 20}px;font-weight:650;margin-top:6px}
  .family .meta{font-size:14px;color:#6f6d68;margin:3px 0 12px;font-variant-numeric:tabular-nums}
  .family figure.soft svg{opacity:.9}

  .pill{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600;padding:5px 12px 5px 10px;border-radius:99px;white-space:nowrap}
  .pill::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
  .pill.built{background:#e2f3e2;color:#156a15}
  .pill.building{background:#fdf1d2;color:#7a5800}
  .pill.planned{background:#eceae4;color:#52514e}
  .pill.planned::before{background:none;box-shadow:inset 0 0 0 2px currentColor}

  .built-row{display:grid;grid-template-columns:repeat(2,1fr);gap:28px}
  .card{background:#fff;border:1px solid #e1e0d9;border-radius:20px;overflow:hidden;display:flex;flex-direction:column}
  .shot{aspect-ratio:16/10;background:#e6e5e0;border-bottom:1px solid #e1e0d9;overflow:hidden}
  .shot img{display:block;width:100%;height:100%;object-fit:cover;object-position:left top}
  .body{padding:22px 26px 26px}
  .head{display:flex;align-items:center;gap:12px}
  .head svg{flex:none;margin:-8px -4px -8px -10px}
  .head h3{font-size:23px;font-weight:650;letter-spacing:-.01em;flex:1}
  .ver{font-size:14px;font-weight:600;color:#52514e;font-variant-numeric:tabular-nums;border:1px solid #d6d5cd;border-radius:7px;padding:2px 8px}
  .body p{margin-top:12px;font-size:17px;color:#0b0b0b}
  .body ul{margin:12px 0 0;padding:0;list-style:none;color:#52514e;font-size:15px}
  .body li{padding:5px 0 5px 20px;position:relative;border-top:1px solid #efeee9}
  .body li::before{content:"";position:absolute;left:2px;top:13px;width:7px;height:7px;border-radius:2px;background:var(--c)}

  .coming-row{display:grid;grid-template-columns:repeat(var(--cols),1fr);gap:28px}
  .coming{background:#fff;border:1px solid #e1e0d9;border-radius:20px;padding:22px 26px 24px 16px;display:flex;gap:10px;align-items:flex-start}
  .coming svg{flex:none;margin-top:-6px}
  .coming h3{font-size:23px;font-weight:650;letter-spacing:-.01em;display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px}
  .coming p{font-size:17px;margin-top:8px}
  .coming small{display:block;font-size:14px;color:#6f6d68;margin-top:8px}

  .plan{background:#141413;color:#f0efec;border-radius:24px;padding:40px 44px 42px;display:grid;grid-template-columns:520px 1fr;gap:56px;align-items:center}
  .plan .eyebrow{color:#9b9992}
  .plan h3{font:700 36px/1.1 "Inter Display",Inter,sans-serif;letter-spacing:-.02em;margin-top:12px}
  .plan p{color:#c3c2b7;font-size:17px;margin-top:14px}
  .pack{margin-top:28px;background:#222221;border:1px solid #383835;border-radius:16px;padding:18px 20px 16px}
  .pack .row{display:flex;gap:2px;margin:0 -8px}
  .pack svg{flex:none}
  .pack .cap{display:flex;justify-content:space-between;font-size:14px;color:#9b9992;margin-top:8px;padding-top:12px;border-top:1px solid #383835}
  .pack .cap b{color:#f0efec;font-weight:600}
  .plan ol{list-style:none;padding:0;counter-reset:n;display:grid;grid-template-columns:1fr 1fr;gap:26px 44px}
  .plan li{counter-increment:n;padding-left:46px;position:relative;font-size:16px;color:#c3c2b7}
  .plan li::before{content:counter(n);position:absolute;left:0;top:0;width:30px;height:30px;border-radius:50%;background:#ffc83d;color:#141413;font-weight:700;font-size:15px;display:grid;place-items:center}
  .plan li b{display:block;color:#f0efec;font-size:18px;font-weight:650;margin-bottom:3px}
  footer{margin-top:28px;font-size:14px;color:#6f6d68;display:flex;justify-content:space-between}
`;

const html = `<!doctype html><meta charset="utf-8"><style>${css}</style><main>
  <header>
    <div>
      <div class="eyebrow">InSys Office Suite</div>
      <h1>The suite so far</h1>
      <p class="lede">One family of office apps for Mac and Windows, with a single installer.</p>
    </div>
    <div class="tally">
      ${[['built', 'apps built'], ['building', 'being built'], ['planned', 'planned']].filter(([state]) => count(state)).map(([state, words]) => `<div><b>${count(state)}</b><span>${words}</span></div>`).join('')}
    </div>
  </header>

  <section class="family">
    ${SUITE.map((a) => `<figure class="${a.state === 'built' ? '' : 'soft'}">${icon(a.id, FAMILY_ICON)}
      <b>${esc(APPS[a.id].name)}</b>
      <div class="meta">${version(a.id) ? `Version ${version(a.id)}` : 'No version yet'} · ${esc(APPS[a.id].colour)}</div>
      ${pill(a)}</figure>`).join('')}
  </section>

  <h2>Built and running</h2>
  <section class="built-row">
    ${built.map((a) => `<article class="card" style="--c:${APPS[a.id].deep}">
      <div class="shot"><img src="${picture(a.shot)}" alt=""></div>
      <div class="body">
        <div class="head">${icon(a.id, 56)}<h3>${esc(APPS[a.id].name)}</h3><span class="ver">${version(a.id)}</span></div>
        <p>${esc(a.line)}</p>
        <ul>${a.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      </div></article>`).join('')}
  </section>

  ${[['Being built', building], ['Planned, built later', planned]].filter(([, list]) => list.length).map(([title, list]) => `<h2>${title}</h2>
  <section class="coming-row" style="--cols:${Math.min(2, list.length)}">
    ${list.map((a) => `<article class="coming">${icon(a.id, 84)}<div>
      <h3>${esc(APPS[a.id].name)} ${pill(a)}</h3>
      <p>${esc(a.line)}</p><small>${esc(a.note)}</small></div></article>`).join('')}
  </section>`).join('')}

  <h2>The single installer</h2>
  <section class="plan">
    <div>
      <div class="eyebrow">${suiteVersion ? `Built · version ${esc(suiteVersion)}` : 'Built, waiting to be merged'}</div>
      <h3>One installer for the whole suite</h3>
      <p>${suiteVersion ? 'InSys Suite is one download for Mac and one for Windows.' : 'InSys Suite is built and tested in a pull request of its own: one download for Mac and one for Windows.'} ${notPacked.length ? `It holds ${esc(listOf(packed))}. ${esc(listOf(notPacked))} ${notPacked.length === 1 ? 'joins' : 'join'} it next.` : 'It holds every app.'}</p>
      <div class="pack">
        <div class="row">${packed.map((a) => icon(a.id, Math.min(84, Math.floor((496 - 2 * (packed.length - 1)) / packed.length)))).join('')}</div>
        <div class="cap"><b>InSys Suite</b><span>one .dmg · one .exe</span></div>
      </div>
    </div>
    <ol>
      <li><b>One package, one engine</b>All the apps share a single copy of the app engine, so the suite is one download and not ${['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][packed.length] || packed.length} full-size ones.</li>
      <li><b>A home window</b>The suite opens on a home window with a tile for each app. On Windows each app also has its own Start menu shortcut and taskbar icon; on a Mac the apps start from the home window or by opening a file.</li>
      <li><b>Files open in the right app</b>The installer registers each file type once: PDFs, documents, workbooks, presentations, pictures and the rest.</li>
      <li><b>One version, no updater</b>The suite carries a single version number. The apps never go online, so a newer suite is a new download. The installers are not signed yet.</li>
    </ol>
  </section>
  <footer><span>${esc(today)}</span><span>Icons from insys/design/icons/build.mjs · versions from each app’s package.json · windows photographed from the apps by shots.mjs</span></footer>
</main>`;

const familyHtml = `<!doctype html><meta charset="utf-8"><style>${css}
  main{padding:48px 56px}.family{margin-top:0}</style><main>
  <section class="family">${SUITE.map((a) => `<figure class="${a.state === 'built' ? '' : 'soft'}">${icon(a.id, FAMILY_ICON)}
    <b>${esc(APPS[a.id].name)}</b>
    <div class="meta">${version(a.id) ? `Version ${version(a.id)}` : 'No version yet'}<br>${esc(APPS[a.id].colour)} ${APPS[a.id].light}</div>
    ${pill(a)}</figure>`).join('')}</section></main>`;

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1760, height: 1000 } });
mkdirSync(outDir, { recursive: true });
for (const [name, doc] of [['suite-overview.png', html], ['suite-icon-family.png', familyHtml]]) {
  await page.setContent(doc, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  writeFileSync(join(outDir, name), await page.locator('main').screenshot({ type: 'png' }));
}
await browser.close();
console.log('overview written to', outDir);
