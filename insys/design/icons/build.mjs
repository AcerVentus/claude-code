// Builds the InSys app icons from one shared recipe, so every app in the suite
// looks like part of the same family. Run:  node insys/design/icons/build.mjs
//
// To add an app: add an entry to APPS (name, colour pair, glyph) and run this again.
// The rules the recipe follows are written down in insys/design/README.md.
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = (...p) => join(here, ...p);

/**
 * Every glyph is drawn in white inside the box x 312-712, y 232-672 of a 1024 grid
 * (the "glyph box"), may cut details out in the tile colour `c`, and may use one
 * small "spark" of a second colour. No letters, no outlines.
 */
export const APPS = {
  'pdf-editor': {
    name: 'InSys PDF Editor', colour: 'Ember', light: '#f47a45', deep: '#cf3d18', status: 'shipping',
    glyph: (c) => `
      <path d="M380 232h196l104 104v308a28 28 0 0 1-28 28H380a28 28 0 0 1-28-28V260a28 28 0 0 1 28-28z" fill="#fff"/>
      <path d="M576 232l104 104h-76a28 28 0 0 1-28-28z" fill="#ffd2bf"/>
      <rect x="404" y="396" width="176" height="28" rx="14" fill="${c}"/>
      <rect x="392" y="456" width="248" height="52" rx="12" fill="#ffc83d"/>
      <rect x="404" y="472" width="212" height="20" rx="10" fill="${c}"/>
      <rect x="404" y="540" width="140" height="28" rx="14" fill="${c}"/>`,
    small: (c) => `
      <path d="M312 150h270l150 150v470a40 40 0 0 1-40 40H312a40 40 0 0 1-40-40V190a40 40 0 0 1 40-40z" fill="#fff"/>
      <path d="M582 150l150 150H622a40 40 0 0 1-40-40z" fill="#ffd2bf"/>
      <rect x="340" y="420" width="324" height="96" rx="20" fill="#ffc83d"/>
      <rect x="340" y="590" width="220" height="64" rx="32" fill="${c}"/>`,
  },
  tracker: {
    name: 'InSys Tracker', colour: 'Iris', light: '#9180f5', deep: '#5540c6', status: 'shipping',
    glyph: (c) => `
      <rect x="312" y="252" width="400" height="104" rx="26" fill="#fff"/>
      <rect x="312" y="400" width="400" height="104" rx="26" fill="#fff"/>
      <rect x="312" y="548" width="400" height="104" rx="26" fill="#fff" opacity=".55"/>
      <path d="M352 304l22 22 40-44" fill="none" stroke="${c}" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M352 452l22 22 40-44" fill="none" stroke="${c}" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="448" y="290" width="216" height="28" rx="14" fill="${c}"/>
      <rect x="448" y="438" width="150" height="28" rx="14" fill="${c}"/>
      <circle cx="384" cy="600" r="22" fill="#ffc83d"/>`,
  },
  writer: {
    name: 'InSys Writer', colour: 'Harbour', light: '#4a94ea', deep: '#1f5fb4', status: 'shipping',
    glyph: (c) => `
      <rect x="312" y="232" width="400" height="440" rx="32" fill="#fff"/>
      <rect x="364" y="290" width="190" height="42" rx="21" fill="${c}"/>
      <rect x="364" y="374" width="296" height="28" rx="14" fill="${c}" opacity=".5"/>
      <rect x="364" y="438" width="296" height="28" rx="14" fill="${c}" opacity=".5"/>
      <rect x="364" y="502" width="296" height="28" rx="14" fill="${c}" opacity=".5"/>
      <rect x="364" y="566" width="132" height="28" rx="14" fill="${c}" opacity=".5"/>
      <rect x="514" y="546" width="20" height="68" rx="10" fill="#ffc83d"/>`,
    small: (c) => `
      <rect x="212" y="150" width="600" height="660" rx="56" fill="#fff"/>
      <rect x="296" y="250" width="290" height="84" rx="42" fill="${c}"/>
      <rect x="296" y="420" width="432" height="60" rx="30" fill="${c}" opacity=".5"/>
      <rect x="296" y="560" width="210" height="60" rx="30" fill="${c}" opacity=".5"/>
      <rect x="548" y="520" width="52" height="140" rx="26" fill="#ffc83d"/>`,
  },
  sheets: {
    name: 'InSys Sheets', colour: 'Fern', light: '#3fb97a', deep: '#177a48', status: 'shipping',
    glyph: (c) => `
      <rect x="312" y="232" width="400" height="440" rx="32" fill="#fff"/>
      <path d="M312 348h400M312 456h400M312 564h400M446 232v440M580 232v440" stroke="${c}" stroke-width="18"/>
      <rect x="455" y="357" width="116" height="90" fill="#ffc83d"/>`,
  },
  photo: {
    name: 'InSys Photo', colour: 'Orchid', light: '#d768dc', deep: '#8f239c', status: 'shipping',
    glyph: (c) => `
      <rect x="372" y="232" width="280" height="80" rx="26" fill="#fff" opacity=".4"/>
      <rect x="342" y="266" width="340" height="80" rx="28" fill="#fff" opacity=".65"/>
      <rect x="312" y="304" width="400" height="368" rx="32" fill="#fff"/>
      <rect x="350" y="342" width="324" height="292" rx="14" fill="${c}"/>
      <path d="M344 646V566l88-102 70 80 46-50 132 128v24z" fill="#fff" stroke="#fff" stroke-width="10" stroke-linejoin="round"/>
      <circle cx="604" cy="410" r="32" fill="#ffc83d"/>`,
    small: (c) => `
      <rect x="252" y="170" width="520" height="120" rx="44" fill="#fff" opacity=".6"/>
      <rect x="172" y="250" width="680" height="560" rx="56" fill="#fff"/>
      <rect x="236" y="314" width="552" height="432" rx="20" fill="${c}"/>
      <path d="M226 760V624l160-174 130 150 70-76 212 200v36z" fill="#fff" stroke="#fff" stroke-width="16" stroke-linejoin="round"/>
      <circle cx="668" cy="424" r="56" fill="#ffc83d"/>`,
  },
  video: {
    name: 'InSys Video', colour: 'Lagoon', light: '#2ec4c6', deep: '#0b7a82', status: 'shipping',
    glyph: (c) => `
      <rect x="312" y="232" width="400" height="272" rx="32" fill="#fff"/>
      <path d="M472 312v112l100-56z" fill="${c}" stroke="${c}" stroke-width="22" stroke-linejoin="round"/>
      <rect x="312" y="548" width="268" height="54" rx="16" fill="#fff"/>
      <rect x="640" y="548" width="72" height="54" rx="16" fill="#fff" opacity=".55"/>
      <path d="M328 618h62v54h-62a16 16 0 0 1-16-16v-22a16 16 0 0 1 16-16z" fill="#fff" opacity=".3"/>
      <rect x="390" y="618" width="95" height="54" fill="#fff" opacity=".5"/>
      <path d="M485 618h79a16 16 0 0 1 16 16v22a16 16 0 0 1-16 16h-79z" fill="#fff" opacity=".75"/>
      <rect x="640" y="618" width="72" height="54" rx="16" fill="#fff"/>
      <rect x="599" y="532" width="22" height="150" rx="11" fill="#ffc83d"/>`,
    small: (c) => `
      <rect x="172" y="170" width="680" height="430" rx="56" fill="#fff"/>
      <path d="M446 290v190l166-95z" fill="${c}" stroke="${c}" stroke-width="36" stroke-linejoin="round"/>
      <rect x="172" y="690" width="340" height="120" rx="32" fill="#fff"/>
      <rect x="640" y="690" width="212" height="120" rx="32" fill="#fff" opacity=".6"/>
      <rect x="544" y="650" width="64" height="200" rx="32" fill="#ffc83d"/>`,
  },
  slides: {
    name: 'InSys Slides', colour: 'Saffron', light: '#f3ac3a', deep: '#c9730b', status: 'proposed logo, app planned and not built yet',
    glyph: (c) => `
      <rect x="312" y="262" width="400" height="300" rx="32" fill="#fff"/>
      <rect x="376" y="430" width="56" height="76" rx="10" fill="${c}"/>
      <rect x="456" y="372" width="56" height="134" rx="10" fill="${c}"/>
      <rect x="536" y="322" width="56" height="184" rx="10" fill="#ffffff"/>
      <rect x="536" y="322" width="56" height="184" rx="10" fill="${c}" opacity=".55"/>
      <path d="M512 562v52M440 656l72-42 72 42" fill="none" stroke="#fff" stroke-width="28" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  projects: {
    name: 'InSys Projects', colour: 'Cerise', light: '#f0628f', deep: '#b61f57', status: 'shipping',
    glyph: () => `
      <path d="M352 300v98h60M442 416v98h40M532 570v54h76" fill="none" stroke="#fff" stroke-width="18" stroke-linecap="round" stroke-linejoin="round" opacity=".7"/>
      <rect x="312" y="236" width="250" height="92" rx="26" fill="#fff"/>
      <rect x="402" y="352" width="270" height="92" rx="26" fill="#fff"/>
      <rect x="492" y="468" width="140" height="92" rx="26" fill="#fff" opacity=".6"/>
      <path d="M664 578l46 46-46 46-46-46z" fill="#ffc83d" stroke="#ffc83d" stroke-width="12" stroke-linejoin="round"/>`,
    small: () => `
      <rect x="150" y="170" width="460" height="170" rx="52" fill="#fff"/>
      <rect x="350" y="427" width="524" height="170" rx="52" fill="#fff"/>
      <rect x="150" y="684" width="360" height="170" rx="52" fill="#fff" opacity=".6"/>
      <path d="M720 664l105 105-105 105-105-105z" fill="#ffc83d" stroke="#ffc83d" stroke-width="28" stroke-linejoin="round"/>`,
  },
  // Not an app: the icon of the suite itself (its installer and its home window, which starts the apps).
  suite: {
    name: 'InSys Suite', colour: 'Graphite', light: '#5d6673', deep: '#262b33', status: 'shipping',
    glyph: () => `
      <rect x="324" y="244" width="176" height="176" rx="40" fill="#fff"/>
      <rect x="524" y="244" width="176" height="176" rx="40" fill="#fff" opacity=".78"/>
      <rect x="324" y="444" width="176" height="176" rx="40" fill="#fff" opacity=".78"/>
      <rect x="524" y="444" width="176" height="176" rx="40" fill="#ffc83d"/>`,
    small: () => `
      <rect x="172" y="172" width="312" height="312" rx="72" fill="#fff"/>
      <rect x="540" y="172" width="312" height="312" rx="72" fill="#fff" opacity=".78"/>
      <rect x="172" y="540" width="312" height="312" rx="72" fill="#fff" opacity=".78"/>
      <rect x="540" y="540" width="312" height="312" rx="72" fill="#ffc83d"/>`,
  },
};

/**
 * The family recipe.
 * `bleed` fills the whole square with a simplified drawing, for sizes of 32px and below.
 * `fill` is the full drawing enlarged until the tile reaches the edges of the square. Windows
 * shows icons edge to edge, so an icon drawn with the Mac's margin around it looks small there.
 */
export function iconSvg(app, { bleed = false, fill = false } = {}) {
  if (fill) {
    const inner = iconSvg(app).replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replaceAll(`${app.light.slice(1)}a`, `${app.light.slice(1)}w`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <g transform="translate(512 512) scale(${WINDOWS_FILL}) translate(-512 -512)">${inner}</g>
</svg>
`;
  }
  const t = bleed ? { x: 0, y: 0, s: 1024, r: 232 } : { x: 100, y: 100, s: 824, r: 186 };
  const id = app.light.slice(1) + (bleed ? 'b' : 'a');
  const mid = app.deep;
  const glyph = bleed && app.small ? app.small(mid) : app.glyph(mid);
  const shelf = bleed ? (app.small ? '' : '<rect x="252" y="800" width="520" height="64" rx="32" fill="#fff" opacity=".7"/>') : '<rect x="352" y="724" width="320" height="34" rx="17" fill="#fff" opacity=".62"/>';
  const scale = bleed && !app.small ? ' transform="translate(512 470) scale(1.3) translate(-512 -452)"' : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="g${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${app.light}"/><stop offset="1" stop-color="${app.deep}"/></linearGradient>
    <linearGradient id="h${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient>
  </defs>
  <rect x="${t.x}" y="${t.y}" width="${t.s}" height="${t.s}" rx="${t.r}" fill="url(#g${id})"/>
  <rect x="${t.x + 6}" y="${t.y + 6}" width="${t.s - 12}" height="${t.s - 12}" rx="${t.r - 6}" fill="none" stroke="url(#h${id})" stroke-width="12"/>
  <g${scale}>${glyph}
  </g>
  ${shelf}
</svg>
`;
}

/** How much the Mac-style drawing is enlarged for Windows: the 824px tile becomes 992px of the 1024px square. */
const WINDOWS_FILL = 992 / 824;

// ---- file formats ------------------------------------------------------------------
function ico(pngs) { // [{ size, data }]
  const head = Buffer.alloc(6 + pngs.length * 16);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach((p, i) => {
    const o = 6 + i * 16;
    head.writeUInt8(p.size >= 256 ? 0 : p.size, o); head.writeUInt8(p.size >= 256 ? 0 : p.size, o + 1);
    head.writeUInt8(0, o + 2); head.writeUInt8(0, o + 3); head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(p.data.length, o + 8); head.writeUInt32LE(offset, o + 12);
    offset += p.data.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.data)]);
}
function icns(pngs) { // { size: data }
  const types = [['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]];
  const chunks = types.filter(([, s]) => pngs[s]).map(([type, s]) => {
    const h = Buffer.alloc(8); h.write(type, 0, 'ascii'); h.writeUInt32BE(pngs[s].length + 8, 4);
    return Buffer.concat([h, pngs[s]]);
  });
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(8); head.write('icns', 0, 'ascii'); head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

async function main() {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const raster = async (svg, size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    return page.screenshot({ omitBackground: true, type: 'png' });
  };
  for (const [id, app] of Object.entries(APPS)) {
    const dir = out(id);
    mkdirSync(dir, { recursive: true });
    const full = iconSvg(app), small = iconSvg(app, { bleed: true }), windows = iconSvg(app, { fill: true });
    writeFileSync(join(dir, 'icon.svg'), full);
    writeFileSync(join(dir, 'icon-small.svg'), small);
    writeFileSync(join(dir, 'icon-windows.svg'), windows);
    if (app.status !== 'shipping') continue;
    const png = {}, win = {};
    for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) png[size] = await raster(size <= 32 ? small : full, size);
    for (const size of [16, 24, 32, 48, 64, 128, 256]) win[size] = size <= 32 ? png[size] : await raster(windows, size);
    writeFileSync(join(dir, 'icon.png'), png[1024]);
    writeFileSync(join(dir, 'icon-512.png'), png[512]);
    writeFileSync(join(dir, 'icon.ico'), ico(Object.entries(win).map(([size, data]) => ({ size: Number(size), data }))));
    writeFileSync(join(dir, 'icon.icns'), icns(png));
  }
  // one picture of the whole family, for the design notes
  const cells = Object.values(APPS).map((app) => `<figure>${iconSvg(app)}${iconSvg(app, { bleed: true }).replace('width="1024" height="1024"', 'class="s"')}<figcaption><b>${app.name}</b><span>${app.colour} ${app.light} to ${app.deep}</span></figcaption></figure>`).join('');
  await page.setViewportSize({ width: 74 + 282 * Object.keys(APPS).length, height: 420 });
  await page.setContent(`<style>
    body{margin:0;background:#f4f4f1;font:15px -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:#0b0b0b}
    main{display:flex;gap:26px;padding:40px 50px}
    figure{margin:0;width:256px;text-align:center;position:relative}
    figure>svg{width:256px;height:256px;display:block}
    figure>svg.s{width:32px;height:32px;position:absolute;right:0;top:232px}
    figcaption b{display:block;margin-top:12px} figcaption span{color:#6f6d68;font-size:12px}
  </style><main>${cells}</main>`);
  writeFileSync(out('family.png'), await page.screenshot({ type: 'png' }));
  await browser.close();

  // hand each shipping app its icons
  for (const [id, app] of Object.entries(APPS)) {
    if (app.status !== 'shipping' || !existsSync(join(here, '..', '..', id))) continue;
    const target = join(here, '..', '..', id, 'build');
    mkdirSync(target, { recursive: true });
    for (const f of ['icon.icns', 'icon.ico', 'icon.png']) copyFileSync(out(id, f), join(target, f));
  }
  console.log('icons written to', here);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
