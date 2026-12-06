// Feature dialogs.
import { h, icon, formatBytes, clear, dataUrlToBytes } from './dom.js';
import { store, saveSettings, saveSignatures, status } from './store.js';
import { app } from './app.js';
import * as platform from './platform.js';
import { openDialog, alertDialog, confirmDialog, field, checkbox, select, radioList, segmented, runBusy, friendlyError } from './ui.js';
import * as actions from './actions.js';
import { parsePageRanges } from '../pdf/lib.js';
import { PRESETS } from '../pdf/compress.js';
import { FULL_PERMISSIONS } from '../pdf/security.js';
import { parseP12, createDigitalId } from '../pdf/sign.js';
import { requestRect } from './tools.js';
import { makeCanvas, canvasToBytes, trimCanvas, removeWhiteBackground, typedSignature, stampImage, decodeImage, prepareImage } from './render.js';

const pageCount = () => store.doc.pages.length;
const currentPage = () => app.viewer.current;
const errorBox = () => h('div.ix-error', { hidden: true, role: 'alert' });
const showError = (box, e) => { box.textContent = typeof e === 'string' ? e : friendlyError(e); box.hidden = false; };
const numberInput = (value, attrs = {}) => h('input.ix-input', { type: 'number', value: String(value), ...attrs });
const num = (input, fallback = NaN) => { const v = parseFloat(input.value); return Number.isFinite(v) ? v : fallback; };

/** A "which pages" control: all / current / selection / custom range. */
function pagesControl({ selected = null, allowAll = true, defaultMode = null } = {}) {
  const n = pageCount();
  const options = [];
  if (allowAll) options.push(['all', `All pages (${n})`]);
  options.push(['current', `Current page (${currentPage() + 1})`]);
  if (selected && selected.length > 1) options.push(['selected', `Selected pages (${selected.length})`]);
  options.push(['range', 'Pages:']);
  const mode = radioList(options, defaultMode || (selected && selected.length > 1 ? 'selected' : allowAll ? 'all' : 'current'));
  const range = h('input.ix-input', { type: 'text', placeholder: 'e.g. 1-3, 5, 8-', 'aria-label': 'Page range' });
  // Typing or clicking into the field chooses it. Merely receiving the focus does not:
  // a dialog puts the focus here when it opens, and the default choice must stand.
  for (const type of ['input', 'pointerdown']) range.addEventListener(type, () => { mode.inputs.find((i) => i.value === 'range').checked = true; });
  const el = h('fieldset.ix-fieldset', h('legend', 'Pages'), mode.el, range);
  return {
    el,
    /** Zero-based indices; throws a PdfError with a readable message on bad input. */
    indices() {
      switch (mode.value) {
        case 'all': return Array.from({ length: n }, (_, i) => i);
        case 'current': return [currentPage()];
        case 'selected': return selected.slice().sort((a, b) => a - b);
        default: return parsePageRanges(range.value, n);
      }
    },
  };
}

/** Standard OK handler: run `fn`, close on success, show the message otherwise. */
const submit = (err, fn) => async (close, btn) => {
  err.hidden = true;
  let value;
  try { value = await fn(); } catch (e) { showError(err, e); return; }
  if (value === false) return;
  close(value ?? true);
};

/* ---------- compress ---------- */

export async function compressDialog() {
  const hints = {
    lossless: 'Repacks the file without touching image quality. Always safe.',
    balanced: 'Images reduced to 150 dpi. Good for sharing and on-screen reading.',
    strong: 'Images reduced to 110 dpi. Noticeably smaller, slight softness.',
    extreme: 'Images reduced to 72 dpi. Smallest file, visibly lower image quality.',
  };
  const preset = radioList(Object.entries(PRESETS).map(([k, p]) => [k, p.label, hints[k]]), 'balanced');
  const choice = await openDialog({
    title: 'Compress PDF',
    body: [preset.el, h('div.ix-hint', 'Text and vector graphics always stay sharp. Nothing is changed until you confirm the result.')],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Compress', primary: true, onClick: (close) => close(preset.value) }],
  }).result;
  if (!choice) return;
  const report = await actions.compressPreview(choice);
  if (!report) return;
  if (!report.changed) {
    await alertDialog('Compress PDF', `This document is already as small as the “${PRESETS[choice].label}” setting can make it (${formatBytes(report.before)}).`);
    return;
  }
  const saved = 100 * (1 - report.after / report.before);
  const apply = await openDialog({
    title: 'Compression result',
    body: [
      h('dl.ix-kv',
        h('dt', 'Before'), h('dd', formatBytes(report.before)),
        h('dt', 'After'), h('dd', h('strong', formatBytes(report.after)), ` (${saved.toFixed(saved < 10 ? 1 : 0)}% smaller)`),
        h('dt', 'Images recompressed'), h('dd', String(report.images.recompressed)),
        h('dt', 'Images left as they were'), h('dd', String(report.images.kept))),
      h('div.ix-hint', 'Sizes refer to the document without edits you have not saved yet. You can undo the compression with Edit ▸ Undo.'),
    ],
    buttons: [{ label: 'Discard', value: null }, { label: 'Apply', value: true, primary: true }],
  }).result;
  if (apply) { actions.applyCompressed(report); status(`Compressed: ${formatBytes(report.before)} → ${formatBytes(report.after)}. Save to write the smaller file.`, 'ok', 8000); }
}

/* ---------- insert / combine ---------- */

function fileList(kind, initial = []) {
  const files = initial.slice();
  const list = h('div.ix-list');
  const render = () => {
    clear(list);
    if (!files.length) list.append(h('div.ix-list-row', h('span.ix-hint', 'No files added yet.')));
    files.forEach((f, i) => {
      list.append(h('div.ix-list-row',
        h('span.ix-grow', { title: f.name }, f.name), h('span.ix-hint', formatBytes(f.bytes.length)),
        h('button.ix-tb', { title: 'Move up', disabled: i === 0, onclick: () => { [files[i - 1], files[i]] = [files[i], files[i - 1]]; render(); } }, icon('chevronUp', 15)),
        h('button.ix-tb', { title: 'Move down', disabled: i === files.length - 1, onclick: () => { [files[i + 1], files[i]] = [files[i], files[i + 1]]; render(); } }, icon('chevronDown', 15)),
        h('button.ix-tb', { title: 'Remove', onclick: () => { files.splice(i, 1); render(); } }, icon('close', 15))));
    });
  };
  const add = h('button.ix-btn', { type: 'button', onclick: async () => { files.push(...await platform.openFiles(kind, { multiple: true })); render(); } }, icon('plus', 15), 'Add files…');
  render();
  return { el: h('div.ix-field', list, h('div', add)), files };
}

export async function combineDialog() {
  const list = fileList('pdf');
  const err = errorBox();
  const files = await openDialog({
    title: 'Combine PDF files',
    body: [h('div', 'Add the PDF files in the order they should appear. They are combined into a new document; the originals are not changed.'), list.el, err],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Combine', primary: true, onClick: submit(err, () => { if (list.files.length < 2) throw new Error('Add at least two PDF files.'); return list.files.slice(); }) }],
  }).result;
  if (files) await actions.newFromMerge(files);
}

const pageSizeSelect = (value = 'fit') => select([['fit', 'Same size as each image'], ['a4', 'A4'], ['letter', 'US Letter'], ['legal', 'US Legal']], value);

export async function imagesToPdfDialog() {
  const list = fileList('image');
  const size = pageSizeSelect();
  const margin = numberInput(0, { min: 0, max: 144, step: 1 });
  const err = errorBox();
  const result = await openDialog({
    title: 'Create PDF from images',
    body: [list.el, h('div.ix-row', field('Page size', size), field('Margin (points)', margin)), err],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Create', primary: true, onClick: submit(err, () => { if (!list.files.length) throw new Error('Add at least one image.'); return { files: list.files.slice(), options: { pageSize: size.value, margin: Math.max(0, num(margin, 0)) } }; }) }],
  }).result;
  if (result) await actions.newFromImages(result.files, result.options);
}

export async function insertDialog(defaults = {}) {
  const n = pageCount();
  const what = radioList([['blank', 'Blank page'], ['pdf', 'Pages from PDF files…'], ['images', 'Images, one per page…']], defaults.what || 'blank');
  const anchor = defaults.at ?? currentPage();
  const where = radioList([['after', `After page ${anchor + 1}`], ['before', `Before page ${anchor + 1}`], ['start', 'At the beginning'], ['end', 'At the end']], 'after');
  const size = select([['same', `Same as page ${anchor + 1}`], ['letter', 'US Letter'], ['a4', 'A4'], ['legal', 'US Legal']], 'same');
  const imgSize = pageSizeSelect();
  const sizeField = field('Blank page size', size);
  const imgField = field('Image page size', imgSize);
  const syncFields = () => { sizeField.hidden = what.value !== 'blank'; imgField.hidden = what.value !== 'images'; };
  what.onChange(syncFields); syncFields();
  const result = await openDialog({
    title: 'Insert pages',
    body: [h('fieldset.ix-fieldset', h('legend', 'Insert'), what.el), sizeField, imgField, h('fieldset.ix-fieldset', h('legend', 'Position'), where.el)],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Insert', primary: true, onClick: (close) => close({ what: what.value, where: where.value, size: size.value, imgSize: imgSize.value }) }],
  }).result;
  if (!result) return;
  const at = { after: anchor + 1, before: anchor, start: 0, end: n }[result.where];
  if (result.what === 'blank') {
    await actions.insertBlankPage(at, result.size === 'same' ? null : result.size, anchor);
  } else if (result.what === 'pdf') {
    const files = await platform.openFiles('pdf', { multiple: true });
    if (files.length) await actions.insertPdfFiles(at, files);
  } else {
    const files = await platform.openFiles('image', { multiple: true });
    if (files.length) await actions.insertImagePages(at, files, { pageSize: result.imgSize, margin: 0 });
  }
  if (app.viewer.views[at]) app.viewer.scrollToPage(at);
}

/* ---------- extract / split / delete ---------- */

export async function extractDialog(selected = null) {
  const pages = pagesControl({ selected, allowAll: false });
  const err = errorBox();
  const indices = await openDialog({
    title: 'Extract pages',
    body: [h('div', 'The chosen pages are saved as a new PDF. This document is not changed.'), pages.el, err],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Extract…', primary: true, onClick: submit(err, () => pages.indices()) }],
  }).result;
  if (indices) await actions.extractPages(indices);
}

export async function deletePagesDialog(selected = null) {
  const pages = pagesControl({ selected, allowAll: false });
  const err = errorBox();
  const indices = await openDialog({
    title: 'Delete pages',
    body: [pages.el, err],
    buttons: [{ label: 'Cancel', value: null }, {
      label: 'Delete', primary: true, onClick: submit(err, () => {
        const list = pages.indices();
        if (list.length >= pageCount()) throw new Error('A document needs at least one page.');
        return list;
      }),
    }],
  }).result;
  if (indices) await actions.deletePages(indices);
}

export async function splitDialog() {
  const n = pageCount();
  const mode = radioList([
    ['every', 'Every few pages', 'Fixed number of pages per file.'],
    ['ranges', 'By page ranges', 'One file per group; separate groups with semicolons, e.g. 1-3; 4-8; 9-'],
    ['single', 'One file per page'],
  ], 'every');
  const every = numberInput(Math.min(n, 2), { min: 1, max: n, step: 1 });
  const ranges = h('input.ix-input', { type: 'text', placeholder: '1-3; 4-8; 9-' });
  const everyField = field('Pages per file', every); const rangesField = field('Groups', ranges);
  const sync = () => { everyField.hidden = mode.value !== 'every'; rangesField.hidden = mode.value !== 'ranges'; };
  mode.onChange(sync); sync();
  const err = errorBox();
  const groups = await openDialog({
    title: 'Split document',
    body: [h('div', 'Each part is saved as its own PDF. This document is not changed.'), mode.el, everyField, rangesField, err],
    buttons: [{ label: 'Cancel', value: null }, {
      label: 'Split…', primary: true, onClick: submit(err, () => {
        let out = [];
        if (mode.value === 'single') out = Array.from({ length: n }, (_, i) => [i]);
        else if (mode.value === 'every') {
          const k = Math.floor(num(every));
          if (!(k >= 1)) throw new Error('Enter how many pages each file should have.');
          for (let i = 0; i < n; i += k) out.push(Array.from({ length: Math.min(k, n - i) }, (_, j) => i + j));
        } else {
          const parts = ranges.value.split(';').map((s) => s.trim()).filter(Boolean);
          if (!parts.length) throw new Error('Enter at least one group of pages.');
          out = parts.map((p) => parsePageRanges(p, n));
        }
        if (out.length < 2 && mode.value !== 'ranges') throw new Error('With these settings the document would not be split. Choose fewer pages per file.');
        if (out.length > 2000) throw new Error('That would create more than 2000 files.');
        return out;
      }),
    }],
  }).result;
  if (groups) await actions.splitDocument(groups);
}

/* ---------- watermark / header & footer / crop ---------- */

const fontSelect = (value) => select([['Helvetica', 'Sans'], ['HelveticaBold', 'Sans bold'], ['Times', 'Serif'], ['TimesBold', 'Serif bold'], ['Courier', 'Mono'], ['CourierBold', 'Mono bold']], value);

export async function watermarkDialog() {
  let image = null;
  const kind = segmented([['text', 'Text'], ['image', 'Image']], 'text', () => sync());
  const text = h('input.ix-input', { type: 'text', value: 'CONFIDENTIAL' });
  const font = fontSelect('HelveticaBold');
  const size = h('input.ix-input', { type: 'text', value: 'auto', title: 'Font size in points, or "auto" to fit the page' });
  const color = h('input.ix-color', { type: 'color', value: '#808080' });
  const imgName = h('span.ix-hint', 'No image chosen.');
  const pick = h('button.ix-btn', { type: 'button', onclick: async () => {
    const [f] = await platform.openFiles('image');
    if (!f) return;
    image = await runBusy('Reading image…', () => prepareImage(f.bytes, actions.guessMime(f.name))) || null;
    imgName.textContent = image ? f.name : 'That image could not be read.';
  } }, 'Choose image…');
  const scale = numberInput(50, { min: 5, max: 100, step: 5 });
  const opacity = numberInput(30, { min: 5, max: 100, step: 5 });
  const angle = numberInput(45, { min: -180, max: 180, step: 5 });
  const layer = select([['over', 'On top of the page content'], ['behind', 'Behind the page content']], 'over');
  const pages = pagesControl();
  const textFields = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } }, field('Text', text), h('div.ix-row', field('Font', font), field('Size', size), field('Colour', color)));
  const imageFields = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } }, h('div.ix-row', pick, imgName), field('Width (% of page width)', scale));
  const sync = () => { textFields.hidden = kind.value !== 'text'; imageFields.hidden = kind.value !== 'image'; };
  sync();
  const err = errorBox();
  const opts = await openDialog({
    title: 'Watermark',
    body: [kind.el, textFields, imageFields, h('div.ix-row', field('Opacity (%)', opacity), field('Angle (degrees)', angle)), field('Placement', layer, 'A watermark behind the content is hidden wherever the page has an opaque background, such as scans.'), pages.el, err],
    buttons: [{ label: 'Cancel', value: null }, {
      label: 'Add watermark', primary: true, onClick: submit(err, () => {
        const out = { pages: pages.indices(), opacity: Math.min(1, Math.max(0.05, num(opacity, 30) / 100)), angle: num(angle, 0), behind: layer.value === 'behind' };
        if (kind.value === 'image') {
          if (!image) throw new Error('Choose an image for the watermark.');
          return { ...out, image: { bytes: image.bytes, mime: image.mime }, scale: Math.min(1, Math.max(0.05, num(scale, 50) / 100)) };
        }
        if (!text.value.trim()) throw new Error('Enter the watermark text.');
        const sz = size.value.trim().toLowerCase() === 'auto' ? 'auto' : parseFloat(size.value);
        if (sz !== 'auto' && !(sz >= 4 && sz <= 400)) throw new Error('Size must be “auto” or a number between 4 and 400.');
        return { ...out, text: text.value, font: font.value, size: sz, color: color.value };
      }),
    }],
  }).result;
  if (opts) await actions.addWatermark(opts);
}

export async function headerFooterDialog() {
  const slot = (ph = '') => h('input.ix-input', { type: 'text', placeholder: ph });
  const hd = { left: slot('Left'), center: slot('Centre'), right: slot('Right') };
  const ft = { left: slot('Left'), center: slot('Centre'), right: slot('Right') };
  ft.center.value = 'Page {page} of {total}';
  const font = fontSelect('Helvetica');
  const size = numberInput(10, { min: 4, max: 72, step: 1 });
  const color = h('input.ix-color', { type: 'color', value: '#000000' });
  const margin = numberInput(36, { min: 0, max: 300, step: 1 });
  const start = numberInput(1, { min: 0, step: 1 });
  const batesPrefix = h('input.ix-input', { type: 'text', placeholder: 'e.g. ABC-' });
  const batesDigits = numberInput(6, { min: 1, max: 15, step: 1 });
  const batesStart = numberInput(1, { min: 0, step: 1 });
  const pages = pagesControl();
  const err = errorBox();
  const opts = await openDialog({
    title: 'Header, footer and page numbers', wide: true,
    body: [
      h('fieldset.ix-fieldset', h('legend', 'Header'), h('div.ix-row', field('', hd.left), field('', hd.center), field('', hd.right))),
      h('fieldset.ix-fieldset', h('legend', 'Footer'), h('div.ix-row', field('', ft.left), field('', ft.center), field('', ft.right))),
      h('div.ix-hint', 'Placeholders: {page} page number · {total} number of pages · {date} today’s date · {file} file name · {bates} Bates number'),
      h('div.ix-row', field('Font', font), field('Size', size), field('Colour', color), field('Distance from edge (pt)', margin), field('First page number', start)),
      h('fieldset.ix-fieldset', h('legend', 'Bates numbering (used by {bates})'), h('div.ix-row', field('Prefix', batesPrefix), field('Digits', batesDigits), field('Start at', batesStart))),
      pages.el, err,
    ],
    buttons: [{ label: 'Cancel', value: null }, {
      label: 'Add', primary: true, onClick: submit(err, () => {
        const read = (g) => ({ left: g.left.value, center: g.center.value, right: g.right.value });
        const header = read(hd); const footer = read(ft);
        if (![...Object.values(header), ...Object.values(footer)].some((v) => v.trim())) throw new Error('Enter text for at least one position.');
        const sz = num(size);
        if (!(sz >= 4 && sz <= 72)) throw new Error('Font size must be between 4 and 72.');
        return {
          header, footer, font: font.value, size: sz, color: color.value, margin: Math.max(0, num(margin, 36)), startNumber: Math.max(0, Math.floor(num(start, 1))),
          pages: pages.indices(), bates: { prefix: batesPrefix.value, digits: Math.min(15, Math.max(1, Math.floor(num(batesDigits, 6)))), start: Math.max(0, Math.floor(num(batesStart, 1))) },
        };
      }),
    }],
  }).result;
  if (opts) await actions.addHeaderFooter(opts);
}

export async function cropDialog(selected = null) {
  const unit = select([['pt', 'points'], ['mm', 'millimetres'], ['in', 'inches']], 'mm');
  const mk = () => numberInput(0, { min: 0, step: 'any' });
  const m = { top: mk(), right: mk(), bottom: mk(), left: mk() };
  const pages = pagesControl({ selected, defaultMode: selected && selected.length > 1 ? 'selected' : 'current' });
  const err = errorBox();
  const result = await openDialog({
    title: 'Crop pages',
    body: [
      h('div', 'Trim the visible area of pages by the given margins. Cropping hides content, it does not delete it; use redaction to remove content.'),
      h('div.ix-row', field('Top', m.top), field('Right', m.right), field('Bottom', m.bottom), field('Left', m.left), field('Unit', unit)),
      pages.el, err,
    ],
    buttons: [
      { label: 'Remove cropping', left: true, onClick: submit(err, () => ({ uncrop: true, indices: pages.indices() })) },
      { label: 'Cancel', value: null },
      { label: 'Crop', primary: true, onClick: submit(err, () => {
        const k = { pt: 1, mm: 72 / 25.4, in: 72 }[unit.value];
        const margins = Object.fromEntries(Object.entries(m).map(([key, input]) => [key, Math.max(0, num(input, 0)) * k]));
        if (!Object.values(margins).some((v) => v > 0)) throw new Error('Enter at least one margin greater than zero.');
        return { margins, indices: pages.indices() };
      }) },
    ],
  }).result;
  if (!result) return;
  if (result.uncrop) await actions.uncropPages(result.indices); else await actions.cropPages(result.indices, result.margins);
}

/* ---------- properties / protect / flatten / hidden data ---------- */

const pdfDateText = (s) => {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(String(s || ''));
  if (!m) return s || '—';
  const d = new Date(Date.UTC(+m[1], (+m[2] || 1) - 1, +m[3] || 1, +m[4] || 0, +m[5] || 0, +m[6] || 0));
  return Number.isNaN(d.getTime()) ? s : `${d.toISOString().slice(0, 16).replace('T', ' ')} (as recorded)`;
};

export async function propertiesDialog() {
  const d = store.doc;
  const meta = await actions.getMetadata();
  if (meta === undefined) return;
  const ro = !meta;
  const mk = (v) => h('input.ix-input', { type: 'text', value: v || '', disabled: ro });
  const f = { title: mk(meta?.title), author: mk(meta?.author), subject: mk(meta?.subject), keywords: mk(meta?.keywords) };
  const view = app.viewer.views[currentPage()];
  const sizeText = view ? `${(view.width1 / 72 * 25.4).toFixed(0)} × ${(view.height1 / 72 * 25.4).toFixed(0)} mm (${(view.width1 / 72).toFixed(2)} × ${(view.height1 / 72).toFixed(2)} in)` : '—';
  const values = await openDialog({
    title: 'Document properties',
    body: [
      field('Title', f.title), field('Author', f.author), field('Subject', f.subject), field('Keywords', f.keywords),
      h('dl.ix-kv',
        h('dt', 'File'), h('dd', d.name),
        h('dt', 'Pages'), h('dd', String(pageCount())),
        h('dt', `Page ${currentPage() + 1} size`), h('dd', sizeText),
        meta ? [h('dt', 'PDF version'), h('dd', meta.pdfVersion || '—'), h('dt', 'Created'), h('dd', pdfDateText(meta.created)), h('dt', 'Modified'), h('dd', pdfDateText(meta.modified)),
          h('dt', 'Created with'), h('dd', meta.creator || '—'), h('dt', 'PDF producer'), h('dd', meta.producer || '—')] : null,
        h('dt', 'Protection'), h('dd', d.security ? (d.security.userPassword ? 'Password required to open' : 'Usage restrictions') : 'None')),
    ],
    buttons: ro ? [{ label: 'Close', value: null, primary: true }] : [{ label: 'Cancel', value: null }, { label: 'Save properties', primary: true, onClick: (close) => close(Object.fromEntries(Object.entries(f).map(([k, i]) => [k, i.value]))) }],
  }).result;
  if (!values) return;
  if (['title', 'author', 'subject', 'keywords'].every((k) => values[k].trim() === (meta[k] || '').trim())) return;
  await actions.setMetadata(values);
}

export async function protectDialog() {
  const cur = store.doc.security;
  const perms = cur ? cur.permissions : FULL_PERMISSIONS;
  const useOpen = checkbox('Require a password to open the document', !!cur?.userPassword);
  const open1 = h('input.ix-input', { type: 'password', autocomplete: 'new-password', placeholder: cur?.userPassword ? '(unchanged)' : '' });
  const open2 = h('input.ix-input', { type: 'password', autocomplete: 'new-password' });
  const useRestrict = checkbox('Restrict what others may do', !!cur && (!cur.userPassword || cur.ownerPassword !== cur.userPassword || JSON.stringify(perms) !== JSON.stringify(FULL_PERMISSIONS)));
  const owner1 = h('input.ix-input', { type: 'password', autocomplete: 'new-password', placeholder: cur && cur.ownerPassword !== cur.userPassword ? '(unchanged)' : '' });
  const owner2 = h('input.ix-input', { type: 'password', autocomplete: 'new-password' });
  const printing = select([['highResolution', 'Allowed'], ['lowResolution', 'Low resolution only'], ['', 'Not allowed']], perms.printing || '');
  const pc = {
    modifying: checkbox('Changing the document', !!perms.modifying), copying: checkbox('Copying text and images', !!perms.copying),
    annotating: checkbox('Commenting', !!perms.annotating), fillingForms: checkbox('Filling in form fields', !!perms.fillingForms),
    documentAssembly: checkbox('Inserting, deleting and rotating pages', !!perms.documentAssembly),
  };
  const openFields = h('div.ix-row', field('Password', open1), field('Repeat password', open2));
  const restrictFields = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
    h('div.ix-row', field('Permissions password', owner1, 'Needed later to change these settings. Must differ from the open password.'), field('Repeat password', owner2)),
    field('Printing', printing), h('div.ix-hint', 'Allow:'), ...Object.values(pc).map((c) => c.el),
    h('div.ix-note', 'Restrictions are honoured by well-behaved PDF software but are not strong protection on their own. Only a password to open the document actually keeps the content secret.'));
  const sync = () => { openFields.hidden = !useOpen.value; restrictFields.hidden = !useRestrict.value; };
  useOpen.input.addEventListener('change', sync); useRestrict.input.addEventListener('change', sync); sync();
  const err = errorBox();
  const result = await openDialog({
    title: 'Protect document',
    body: [
      h('div', 'Protection uses AES-256 encryption and is applied when you save.'),
      useOpen.el, openFields, useRestrict.el, restrictFields, err,
      h('div.ix-note.ix-warn', 'A forgotten password cannot be recovered. Keep it somewhere safe.'),
    ],
    buttons: [
      cur ? { label: 'Remove protection', left: true, danger: true, value: { remove: true } } : null,
      { label: 'Cancel', value: null },
      { label: 'Apply', primary: true, onClick: submit(err, () => {
        if (!useOpen.value && !useRestrict.value) throw new Error('Choose at least one kind of protection, or cancel.');
        let user = '';
        if (useOpen.value) {
          if (open1.value || open2.value || !cur?.userPassword) {
            if (!open1.value) throw new Error('Enter a password to open the document.');
            if (open1.value !== open2.value) throw new Error('The two open passwords do not match.');
            user = open1.value;
          } else user = cur.userPassword;
        }
        let owner = user; let permissions = { ...FULL_PERMISSIONS };
        if (useRestrict.value) {
          const keep = cur && cur.ownerPassword !== cur.userPassword && !owner1.value && !owner2.value;
          if (keep) owner = cur.ownerPassword;
          else {
            if (!owner1.value) throw new Error('Enter a permissions password.');
            if (owner1.value !== owner2.value) throw new Error('The two permissions passwords do not match.');
            owner = owner1.value;
          }
          if (owner === user) throw new Error('The permissions password must be different from the open password.');
          permissions = { printing: printing.value || false, contentAccessibility: true, ...Object.fromEntries(Object.entries(pc).map(([k, c]) => [k, c.value])) };
        }
        return { security: { userPassword: user, ownerPassword: owner, permissions } };
      }) },
    ].filter(Boolean),
  }).result;
  if (!result) return;
  actions.setSecurity(result.remove ? null : result.security);
}

export async function flattenDialog() {
  const forms = checkbox('Form fields', true, 'Filled-in values become part of the page and can no longer be changed.');
  const comments = checkbox('Comments and drawings', true, 'Highlights, notes, shapes and drawings become part of the page.');
  const err = errorBox();
  const opts = await openDialog({
    title: 'Flatten',
    body: [h('div', 'Flattening merges interactive content into the page so it looks the same everywhere and cannot be edited.'), forms.el, comments.el, err],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Flatten', primary: true, onClick: submit(err, () => { if (!forms.value && !comments.value) throw new Error('Choose what to flatten.'); return { forms: forms.value, comments: comments.value }; }) }],
  }).result;
  if (opts) await actions.flatten(opts);
}

export async function hiddenDataDialog() {
  const c = {
    metadata: checkbox('Document properties and metadata', true, 'Title, author, creation tool, dates and embedded XMP data.'),
    attachments: checkbox('File attachments', true),
    scripts: checkbox('JavaScript and automatic actions', true),
    thumbnails: checkbox('Embedded page thumbnails', true),
    privateData: checkbox('Private data of other applications', true),
  };
  const err = errorBox();
  const opts = await openDialog({
    title: 'Remove hidden information',
    body: [
      h('div', 'Remove information that is stored in the file but not visible on its pages.'), ...Object.values(c).map((x) => x.el),
      h('div.ix-note', 'Comments, form fields and text hidden under other content are not removed here. Use Flatten and the Redact tool for those.'), err,
    ],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Remove', primary: true, onClick: submit(err, () => { const o = Object.fromEntries(Object.entries(c).map(([k, x]) => [k, x.value])); if (!Object.values(o).some(Boolean)) throw new Error('Choose at least one item.'); return o; }) }],
  }).result;
  if (opts) await actions.removeHiddenData(opts);
}

export async function exportImagesDialog(selected = null) {
  const format = select([['png', 'PNG (lossless)'], ['jpeg', 'JPEG (smaller)']], 'png');
  const dpi = select([['72', '72 dpi (screen)'], ['150', '150 dpi'], ['300', '300 dpi (print)'], ['600', '600 dpi']], '150');
  const pages = pagesControl({ selected });
  const err = errorBox();
  const opts = await openDialog({
    title: 'Export pages as images',
    body: [h('div.ix-row', field('Format', format), field('Resolution', dpi)), pages.el, err],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Export…', primary: true, onClick: submit(err, () => ({ indices: pages.indices(), format: format.value, dpi: parseInt(dpi.value, 10) })) }],
  }).result;
  if (opts) await actions.exportImages(opts);
}

/* ---------- signatures (drawn / typed / image) ---------- */

function signaturePad() {
  const canvas = h('canvas.ix-sigpad', { width: 1000, height: 340, 'aria-label': 'Draw your signature here' });
  const ctx = canvas.getContext('2d');
  let drawn = false; let last = null; let color = '#10206b';
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height)]; };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    last = pos(e); drawn = true;
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(last[0], last[1], 2.2, 0, Math.PI * 2); ctx.fill();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    for (const ce of e.getCoalescedEvents?.() || [e]) {
      const p = pos(ce);
      const speed = Math.hypot(p[0] - last[0], p[1] - last[1]);
      ctx.strokeStyle = color; ctx.lineWidth = Math.max(2.4, 5.5 - speed * 0.06);
      ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(p[0], p[1]); ctx.stroke();
      last = p;
    }
  });
  const end = () => { last = null; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  return {
    el: canvas,
    clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); drawn = false; },
    setColor(c) { color = c; },
    get empty() { return !drawn; },
    result() { return drawn ? trimCanvas(canvas, 8) : null; },
  };
}

const INK_COLORS = [['#10206b', 'Blue'], ['#111111', 'Black'], ['#a01010', 'Red']];

/** Create or pick a signature image and place it on the current page. */
export async function signatureDialog() {
  const pad = signaturePad();
  let color = INK_COLORS[0][0];
  const typed = h('input.ix-input', { type: 'text', placeholder: 'Type your name', value: store.settings.author || '' });
  const typedPreview = h('div.ix-sig-preview');
  let uploaded = null;
  const uploadPreview = h('div.ix-sig-preview', h('span.ix-hint', 'No image chosen.'));
  const transparent = checkbox('Make the white background transparent', true);
  let uploadSource = null;
  const renderTyped = () => { clear(typedPreview); const c = typed.value.trim() ? typedSignature(typed.value.trim(), color) : null; if (c) typedPreview.append(c); };
  const renderUpload = () => {
    if (!uploadSource) return;
    const c = makeCanvas(uploadSource.width, uploadSource.height);
    c.getContext('2d').drawImage(uploadSource, 0, 0);
    if (transparent.value) removeWhiteBackground(c);
    uploaded = trimCanvas(c, 4) || c;
    clear(uploadPreview).append(uploaded);
  };
  transparent.input.addEventListener('change', renderUpload);
  typed.addEventListener('input', renderTyped);
  const colors = h('div.ix-swatches', INK_COLORS.map(([c, name]) => h('button.ix-swatch', { type: 'button', title: name, style: { background: c }, class: c === color ? 'ix-active' : '', onclick: (e) => {
    color = c; pad.setColor(c); renderTyped();
    for (const b of colors.children) b.classList.toggle('ix-active', b === e.currentTarget);
  } })));
  const panes = {
    draw: h('div.ix-field', pad.el, h('div.ix-row', h('button.ix-btn', { type: 'button', onclick: () => pad.clear() }, 'Clear'), h('span.ix-hint', 'Draw with the mouse, trackpad, pen or finger.'))),
    type: h('div.ix-field', typed, typedPreview),
    image: h('div.ix-field', h('div', h('button.ix-btn', { type: 'button', onclick: async () => {
      const [f] = await platform.openFiles('image');
      if (!f) return;
      try {
        const bmp = await decodeImage(f.bytes, actions.guessMime(f.name));
        const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        uploadSource = makeCanvas(bmp.width * k, bmp.height * k);
        uploadSource.getContext('2d').drawImage(bmp, 0, 0, uploadSource.width, uploadSource.height);
        renderUpload();
      } catch (e) { clear(uploadPreview).append(h('span.ix-error', friendlyError(e))); }
    } }, 'Choose image…')), uploadPreview, transparent.el),
  };
  const tabs = segmented([['draw', 'Draw'], ['type', 'Type'], ['image', 'Image']], 'draw', (v) => { for (const [k, el] of Object.entries(panes)) el.hidden = k !== v; if (v === 'type') renderTyped(); });
  panes.type.hidden = true; panes.image.hidden = true;
  const remember = checkbox('Save this signature on this computer for next time', true);
  const savedGrid = h('div.ix-sig-saved');
  let dlg = null;
  const renderSaved = () => {
    clear(savedGrid);
    store.signatures.forEach((sig, i) => {
      savedGrid.append(h('div.ix-sig-card', { role: 'button', tabindex: 0, title: 'Use this signature', onclick: () => dlg.close({ dataUrl: sig.dataUrl, saved: true }), onkeydown: (e) => { if (e.key === 'Enter') dlg.close({ dataUrl: sig.dataUrl, saved: true }); } },
        h('img', { src: sig.dataUrl, alt: `Saved signature ${i + 1}` }),
        h('button.ix-tb', { title: 'Delete saved signature', onclick: (e) => { e.stopPropagation(); store.signatures.splice(i, 1); saveSignatures(); renderSaved(); } }, icon('close', 13))));
    });
    savedSection.hidden = !store.signatures.length;
  };
  const savedSection = h('fieldset.ix-fieldset', h('legend', 'Saved signatures'), savedGrid);
  const err = errorBox();
  dlg = openDialog({
    title: 'Add signature', wide: true,
    body: [savedSection, h('div.ix-row', tabs.el, h('span.ix-grow'), colors), panes.draw, panes.type, panes.image, remember.el, err,
      h('div.ix-hint', 'This places a picture of your signature on the page. For a cryptographic signature that proves the document has not been altered, use Sign ▸ Sign with digital ID.')],
    buttons: [{ label: 'Cancel', value: null }, {
      label: 'Place signature', primary: true, onClick: submit(err, () => {
        const canvas = tabs.value === 'draw' ? pad.result() : tabs.value === 'type' ? (typed.value.trim() ? typedSignature(typed.value.trim(), color) : null) : uploaded;
        if (!canvas) throw new Error(tabs.value === 'draw' ? 'Draw your signature first.' : tabs.value === 'type' ? 'Type your name first.' : 'Choose an image first.');
        return { dataUrl: canvas.toDataURL('image/png'), saved: false };
      }),
    }],
    focus: () => dlg?.foot?.querySelector('[data-primary]'),
  });
  renderSaved();
  const result = await dlg.result;
  if (!result) return null;
  if (!result.saved && remember.value) {
    store.signatures.unshift({ dataUrl: result.dataUrl });
    store.signatures.length = Math.min(store.signatures.length, 12);
    if (!saveSignatures()) { store.signatures.shift(); status('The signature could not be saved for next time (storage is full).', 'error'); }
  }
  const { bytes } = dataUrlToBytes(result.dataUrl);
  const img = await decodeImage(bytes, 'image/png');
  return actions.placeImage({ bytes, mime: 'image/png', width: img.width, height: img.height }, { role: 'signature', maxWidth: 200 });
}

const STAMPS = [
  ['APPROVED', '#1b7f3b'], ['REJECTED', '#c62828'], ['DRAFT', '#5a6472'], ['FINAL', '#1d4ed8'], ['CONFIDENTIAL', '#c62828'], ['COPY', '#5a6472'],
  ['PAID', '#1b7f3b'], ['VOID', '#c62828'], ['RECEIVED', '#1d4ed8'], ['REVIEWED', '#1d4ed8'], ['SIGN HERE', '#b45309'], ['URGENT', '#c62828'],
];

export async function stampDialog() {
  const withDate = checkbox('Add today’s date and my name under the stamp', false);
  const custom = h('input.ix-input', { type: 'text', placeholder: 'Custom stamp text', maxLength: 40 });
  const color = h('input.ix-color', { type: 'color', value: '#c62828' });
  const grid = h('div.ix-stamp-grid');
  let dlg = null;
  const sub = () => (withDate.value ? [new Date().toLocaleDateString(), store.settings.author].filter(Boolean).join(' · ') : '');
  const render = () => {
    clear(grid);
    for (const [label, c] of STAMPS) {
      const canvas = stampImage(label, { color: c, sub: sub() });
      grid.append(h('button.ix-stamp-card', { type: 'button', title: label, onclick: () => dlg.close({ label, color: c }) }, h('img', { src: canvas.toDataURL('image/png'), alt: label })));
    }
  };
  withDate.input.addEventListener('change', render);
  const err = errorBox();
  dlg = openDialog({
    title: 'Add stamp', wide: true,
    body: [grid, withDate.el, h('fieldset.ix-fieldset', h('legend', 'Custom stamp'), h('div.ix-row', field('Text', custom), field('Colour', color))), err],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Place custom stamp', primary: true, onClick: submit(err, () => { if (!custom.value.trim()) throw new Error('Enter the text for your stamp, or click one of the ready-made stamps.'); return { label: custom.value.trim().toUpperCase(), color: color.value }; }) }],
    focus: () => custom,
  });
  render();
  const choice = await dlg.result;
  if (!choice) return null;
  const canvas = stampImage(choice.label, { color: choice.color, sub: sub() });
  const bytes = await canvasToBytes(canvas);
  return actions.placeImage({ bytes, mime: 'image/png', width: canvas.width, height: canvas.height }, { role: 'stamp', maxWidth: 170 });
}

/* ---------- digital signatures ---------- */

const certLine = (info) => [info.commonName, info.organization, info.email].filter(Boolean).join(' · ');
const dateText = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toLocaleDateString() : '—');

export async function createDigitalIdDialog() {
  const name = h('input.ix-input', { type: 'text', value: store.settings.author || '' });
  const org = h('input.ix-input', { type: 'text' });
  const email = h('input.ix-input', { type: 'email' });
  const country = h('input.ix-input', { type: 'text', maxLength: 2, placeholder: 'e.g. US', style: { textTransform: 'uppercase' } });
  const years = select([['1', '1 year'], ['2', '2 years'], ['5', '5 years'], ['10', '10 years']], '5');
  const pw1 = h('input.ix-input', { type: 'password', autocomplete: 'new-password' });
  const pw2 = h('input.ix-input', { type: 'password', autocomplete: 'new-password' });
  const err = errorBox();
  const values = await openDialog({
    title: 'Create a digital ID',
    body: [
      h('div', 'A digital ID is a file (.p12) holding your private signing key and certificate. This creates a self-signed ID: recipients can verify that the document was not changed after signing, but they have to trust your certificate themselves, because no certificate authority vouches for it.'),
      field('Name', name), h('div.ix-row', field('Organisation (optional)', org), field('Country code (optional)', country)), field('Email (optional)', email), field('Valid for', years),
      h('div.ix-row', field('Password for the ID file', pw1), field('Repeat password', pw2)), err,
      h('div.ix-note.ix-warn', 'Keep the file and its password safe. Anyone who has both can sign as you; without them you cannot use this ID again.'),
    ],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Create and save…', primary: true, onClick: submit(err, () => {
      if (!name.value.trim()) throw new Error('Enter your name.');
      if (country.value.trim() && !/^[A-Za-z]{2}$/.test(country.value.trim())) throw new Error('The country code must be two letters, for example US or DE.');
      if (pw1.value.length < 6) throw new Error('Choose a password of at least 6 characters.');
      if (pw1.value !== pw2.value) throw new Error('The two passwords do not match.');
      return { commonName: name.value, organization: org.value, email: email.value, country: country.value, years: parseInt(years.value, 10), password: pw1.value };
    }) }],
  }).result;
  if (!values) return null;
  const made = await runBusy('Creating digital ID…', () => createDigitalId(values));
  if (!made) return null;
  const fileName = `${values.commonName.trim().replace(/[^\p{L}\p{N} _.-]+/gu, '').trim() || 'digital-id'}.p12`;
  let target = null;
  try { target = await platform.saveAs(fileName, made.p12Bytes, 'p12'); } catch (e) { await alertDialog('The digital ID could not be saved', friendlyError(e), { kind: 'error' }); }
  if (!target) { status('The digital ID was not saved and has been discarded.'); return null; }
  status(`Digital ID saved as ${target.name}`, 'ok');
  return { name: target.name, bytes: made.p12Bytes, password: values.password, info: made.info };
}

export async function digitalSignDialog() {
  const d = store.doc;
  if (d.security) {
    await alertDialog('Cannot sign a protected document', 'Digital signatures cannot be combined with password protection in this app. Remove the protection under Tools ▸ Protect, then sign.');
    return;
  }
  if (d.pages.some((l) => l.some((o) => o.type === 'redact'))) {
    await alertDialog('Redaction marks pending', 'Apply or delete the redaction marks before signing (Tools ▸ Apply redactions).');
    return;
  }
  if (app.signatures.length && !(actions.pristine() && !d.wasEncrypted)) {
    const ok = await confirmDialog('Existing signatures will become invalid', 'This document already carries a digital signature and has been changed since it was opened. Signing now saves those changes, which invalidates the earlier signature(s).\n\nTo add a second signature without invalidating the first, reopen the signed file and sign it without making other changes.', { ok: 'Continue', danger: true });
    if (!ok) return;
  }
  let id = null; // { name, bytes, password?, info? }
  const idLabel = h('span.ix-grow.ix-hint', 'No digital ID chosen.');
  const password = h('input.ix-input', { type: 'password', autocomplete: 'off' });
  const reason = h('input.ix-input', { type: 'text', placeholder: 'e.g. I approve this document' });
  const location = h('input.ix-input', { type: 'text' });
  const contact = h('input.ix-input', { type: 'text' });
  const appearance = radioList([
    ['visible', 'Visible signature', 'After clicking Sign, drag a rectangle on the page where the signature should appear.'],
    ['invisible', 'Invisible signature', 'The document is signed without adding anything to its pages.'],
  ], 'visible');
  const useImage = checkbox('Include my saved handwritten signature', store.signatures.length > 0);
  useImage.el.hidden = !store.signatures.length;
  appearance.onChange((v) => { useImage.el.hidden = v !== 'visible' || !store.signatures.length; });
  const setId = (next) => { id = next; idLabel.textContent = next.info ? `${next.name} (${certLine(next.info)})` : next.name; idLabel.classList.remove('ix-hint'); if (next.password) password.value = next.password; };
  const err = errorBox();
  const result = await openDialog({
    title: 'Sign with digital ID',
    body: [
      h('div.ix-field', h('span', 'Digital ID'), h('div.ix-row', idLabel,
        h('button.ix-btn', { type: 'button', onclick: async () => { const [f] = await platform.openFiles('p12'); if (f) { setId({ name: f.name, bytes: f.bytes }); password.focus(); } } }, 'Choose file…'),
        h('button.ix-btn', { type: 'button', onclick: async () => { const made = await createDigitalIdDialog(); if (made) setId(made); } }, 'Create new…'))),
      field('Password of the digital ID', password),
      h('div.ix-row', field('Reason (optional)', reason), field('Location (optional)', location)), field('Contact details (optional)', contact),
      h('fieldset.ix-fieldset', h('legend', 'Appearance'), appearance.el, useImage.el), err,
      h('div.ix-hint', 'The signed document is saved as a new file. Signing is the last step: any later change to the file invalidates the signature.'),
    ],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Sign…', primary: true, onClick: submit(err, () => {
      if (!id) throw new Error('Choose your digital ID file (.p12 or .pfx), or create a new one.');
      const parsed = parseP12(id.bytes, password.value); // validates the password before anything else happens
      const now = Date.now();
      if (parsed.info.notAfter instanceof Date && parsed.info.notAfter.getTime() < now) throw new Error(`This digital ID expired on ${dateText(parsed.info.notAfter)}.`);
      if (parsed.info.notBefore instanceof Date && parsed.info.notBefore.getTime() > now + 5 * 60000) throw new Error(`This digital ID is not valid before ${dateText(parsed.info.notBefore)}.`);
      return { p12Bytes: id.bytes, password: password.value, reason: reason.value.trim(), location: location.value.trim(), contact: contact.value.trim(), visible: appearance.value === 'visible', image: useImage.value && !useImage.el.hidden };
    }) }],
  }).result;
  if (!result) return;
  let appearanceOpt = null;
  if (result.visible) {
    const area = await requestRect('Drag a rectangle where the signature should appear. Press Esc to cancel.');
    if (!area) { status('Signing cancelled.'); return; }
    appearanceOpt = { pageIndex: area.page, rect: area.rect, showDetails: true };
    if (result.image && store.signatures[0]) {
      const { bytes } = dataUrlToBytes(store.signatures[0].dataUrl);
      appearanceOpt.image = { bytes, mime: 'image/png' };
    }
  }
  await actions.signDigitally({ p12Bytes: result.p12Bytes, password: result.password, reason: result.reason, location: result.location, contact: result.contact, appearance: appearanceOpt });
}

export async function signaturesDialog() {
  const sigs = app.signatures;
  const titles = { intact: 'Signature is intact', invalid: 'Signature is NOT valid', unknown: 'Signature could not be checked' };
  const body = sigs.length ? sigs.map((sg) => h('div.ix-sigstatus', { dataset: { status: sg.status } },
    h('div.ix-sig-icon', icon(sg.status === 'intact' ? 'check' : sg.status === 'invalid' ? 'warning' : 'info', 22)),
    h('div.ix-grow',
      h('h3', titles[sg.status]), h('div', sg.detail),
      h('dl.ix-kv', { style: { marginTop: '6px' } },
        h('dt', 'Signed by'), h('dd', sg.signer ? certLine(sg.signer) : sg.name || 'Unknown'),
        sg.signer ? [h('dt', 'Certificate issued by'), h('dd', sg.signer.selfSigned ? 'Self-signed (the signer vouches for themselves)' : sg.signer.issuer || 'Unknown'),
          h('dt', 'Certificate valid'), h('dd', `${dateText(sg.signer.notBefore)} – ${dateText(sg.signer.notAfter)}`)] : null,
        sg.date ? [h('dt', 'Signing time'), h('dd', `${pdfDateText(sg.date).replace(' (as recorded)', '')} (from the signer’s computer)`)] : null,
        sg.reason ? [h('dt', 'Reason'), h('dd', sg.reason)] : null,
        sg.location ? [h('dt', 'Location'), h('dd', sg.location)] : null))))
    : [h('div', 'This document has no digital signatures.')];
  if (sigs.length) {
    body.push(h('div.ix-note', 'What is checked: that the signed content has not been altered since signing. What is not checked: whether the signer’s certificate is trustworthy, expired at signing time or revoked. Confirm the signer’s identity yourself if it matters.'));
    if (!actions.pristine()) body.unshift(h('div.ix-note.ix-warn', 'You have changed this document since opening it. The results below describe the file as it was opened.'));
  }
  await openDialog({ title: 'Digital signatures', wide: true, body, buttons: [{ label: 'Close', value: null, primary: true }] }).result;
}

/* ---------- preferences / help ---------- */

export async function preferencesDialog() {
  const author = h('input.ix-input', { type: 'text', value: store.settings.author });
  const theme = select([['system', 'Match the system'], ['light', 'Light'], ['dark', 'Dark']], store.settings.theme);
  const values = await openDialog({
    title: 'Preferences',
    body: [field('Your name', author, 'Shown as the author of comments you add.'), field('Appearance', theme)],
    buttons: [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, onClick: (close) => close({ author: author.value.trim(), theme: theme.value }) }],
  }).result;
  if (!values) return;
  Object.assign(store.settings, values);
  saveSettings();
}

export function shortcutsDialog(rows) {
  return openDialog({
    title: 'Keyboard shortcuts', wide: true,
    body: h('div.ix-shortcuts', rows.flatMap(([label, keys]) => [h('span', label), h('span', keys.split(' ').map((k) => h('kbd', k)).reduce((acc, el, i) => (i ? [...acc, ' ', el] : [el]), []))])),
    buttons: [{ label: 'Close', value: null, primary: true }],
  }).result;
}

export function aboutDialog() {
  return openDialog({
    title: 'About InSys Pdf Reader',
    body: [
      h('div', { style: { display: 'flex', gap: '14px', alignItems: 'center' } }, h('img', { src: './icon.svg', width: 56, height: 56, alt: '' }),
        h('div', h('div', { style: { fontSize: '17px', fontWeight: 700 } }, 'InSys Pdf Reader'), h('div.ix-hint', `Version ${__APP_VERSION__}`))),
      h('div', 'View, annotate, organise, sign, protect and compress PDF documents. Everything happens on this computer: your documents are never uploaded anywhere.'),
      h('div.ix-hint', 'Built with the open-source projects PDF.js, pdf-lib and node-forge.'),
    ],
    buttons: [{ label: 'Close', value: null, primary: true }],
  }).result;
}

