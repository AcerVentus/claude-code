// What the whole window shares: the open picture, the current tool and its
// settings, and the two colours.
import { UserError } from './core/document.js';
import { toast } from './ui.js';

export const app = {
  doc: null, view: null,
  version: '', platform: 'browser',
  file: { path: null, name: 'Untitled', format: null }, // format: project, png, jpeg, webp, psd or null (never saved)
  tool: 'move',
  fg: [0, 0, 0], bg: [255, 255, 255],
  clip: null, // what was last copied here: { bmp, x, y }
  busyPanel: null, // set while a panel with a live preview (adjustment, filter, transform, text) is open
  cloneSource: null, cloneOffset: null, lastStroke: null,
  swatches: [],
  opts: {
    move: { autoSelect: true },
    select: { mode: 'replace', feather: 0, antialias: true },
    wand: { tolerance: 32, contiguous: true, sampleAll: false, antialias: true },
    'quick-select': { size: 30, tolerance: 24 },
    crop: { ratio: 'free' },
    eyedropper: { sampleAll: true },
    brush: { size: 30, hardness: 80, opacity: 100, flow: 100 },
    pencil: { size: 2, opacity: 100 },
    eraser: { size: 40, hardness: 80, opacity: 100, flow: 100 },
    bucket: { tolerance: 32, contiguous: true, sampleAll: false, opacity: 100 },
    gradient: { type: 'linear', preset: 'fg-bg', reverse: false, opacity: 100 },
    clone: { size: 40, hardness: 60, opacity: 100, flow: 100, sampleAll: false },
    heal: { size: 30, hardness: 60, sampleAll: false },
    'spot-heal': { size: 30 },
    redeye: { size: 30 },
    dodge: { size: 60, hardness: 0, exposure: 30, range: 'midtones' },
    burn: { size: 60, hardness: 0, exposure: 30, range: 'midtones' },
    sponge: { size: 60, hardness: 0, flow: 50, mode: 'desaturate' },
    blur: { size: 40, hardness: 0, strength: 60 },
    sharpen: { size: 40, hardness: 0, strength: 40 },
    smudge: { size: 30, hardness: 50, strength: 60 },
    text: { font: 'Arial', size: 48, bold: false, italic: false, align: 'left', lineHeight: 1.2 },
    shape: { style: 'fill', width: 6, radius: 0 },
    zoom: {},
    hand: {},
  },
  listeners: new Set(),
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
  lastFilter: null,
  emit(what) { for (const fn of [...this.listeners]) fn(what); },
  /** Run something that may refuse with a message for the user; show that message instead of failing. */
  guard(fn) {
    try { return fn(); } catch (err) {
      if (err instanceof UserError) {
        const opts = { error: true };
        if (err.code === 'text' && this.actions) opts.action = { label: 'Turn into pixels', fn: () => this.actions.run('layer-rasterize') };
        toast(err.message, opts);
        return undefined;
      }
      throw err;
    }
  },
  setColor(which, c) {
    this[which] = [c[0], c[1], c[2]];
    this.emit('colors');
  },
  setHint(text) { const el = document.getElementById('statusHint'); if (el) el.textContent = text; },
};
