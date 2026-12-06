import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

// pdf.js needs its character maps, fallback fonts, colour profile and image
// decoders at runtime. Copy them next to the app so everything works offline.
function pdfjsAssets() {
  return {
    name: 'insys-pdfjs-assets',
    buildStart() {
      const from = path.join(root, 'node_modules', 'pdfjs-dist');
      const to = path.join(root, 'public', 'pdfjs');
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        fs.cpSync(path.join(from, dir), path.join(to, dir), { recursive: true });
      }
      // Icons pdf.js shows for note-style comments that have no drawing of their own.
      fs.mkdirSync(path.join(to, 'images'), { recursive: true });
      for (const f of fs.readdirSync(path.join(from, 'web', 'images'))) {
        if (f.startsWith('annotation-')) fs.copyFileSync(path.join(from, 'web', 'images', f), path.join(to, 'images', f));
      }
    },
  };
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [pdfjsAssets()],
  build: {
    outDir: 'dist',
    target: 'es2022',
    chunkSizeWarningLimit: 6000,
  },
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 4173, host: '127.0.0.1' },
});
