// Regenerates the application icons in build/ and electron/ from public/icon.svg.
// Needs Playwright (for rendering the SVG) and Python with Pillow (for .ico/.icns).
// Usage: node scripts/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(import.meta.url)('playwright');
const svg = fs.readFileSync(path.join(root, 'public', 'icon.svg'), 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
const shot = async (inner, file) => {
  const pad = (1024 - inner) / 2;
  await page.setContent(`<body style="margin:0;background:transparent"><div style="width:${inner}px;height:${inner}px;margin:${pad}px">${svg}</div></body>`);
  await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: 1024, height: 1024 } });
};
fs.mkdirSync(path.join(root, 'build'), { recursive: true });
await shot(1024, path.join(root, 'build', 'icon-full.png')); // Windows, Linux: edge to edge
await shot(824, path.join(root, 'build', 'icon.png')); // macOS: with the usual margin around the shape
await browser.close();
execFileSync('python3', ['-c', `
import sys
from PIL import Image
b = sys.argv[1]
full = Image.open(b + '/build/icon-full.png').convert('RGBA')
full.save(b + '/build/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
full.resize((256, 256), Image.LANCZOS).save(b + '/electron/icon.png')
Image.open(b + '/build/icon.png').convert('RGBA').save(b + '/build/icon.icns')
`, root], { stdio: 'inherit' });
fs.rmSync(path.join(root, 'build', 'icon-full.png'));
console.log('Icons written to build/ and electron/.');
