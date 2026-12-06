// pdf.js setup: worker, offline resources and document loading.
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjsLib };
export const { AnnotationMode, TextLayer, AnnotationLayer } = pdfjsLib;

const asset = (dir) => new URL(`./pdfjs/${dir}/`, document.baseURI).href;

/** Load bytes for viewing. The bytes are copied because pdf.js takes ownership of its buffer. */
export async function openForViewing(bytes, password = undefined) {
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    password,
    cMapUrl: asset('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: asset('standard_fonts'),
    wasmUrl: asset('wasm'),
    iccUrl: asset('iccs'),
    isEvalSupported: false,
    enableXfa: false,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
  });
  return task.promise;
}

/** Release a document and its worker-side resources. Never throws. */
export function destroyPdf(pdf) {
  try { Promise.resolve(pdf?.loadingTask?.destroy()).catch(() => {}); } catch { /* already destroyed */ }
}

export function isPasswordError(e) {
  return e && e.name === 'PasswordException';
}

/** Minimal link service so internal links and bookmarks work in the annotation layer. */
export class LinkService {
  constructor(navigate, openExternal) {
    this.navigate = navigate;
    this.openExternal = openExternal;
    this.pdfDocument = null;
    this.externalLinkEnabled = true;
    this.isInPresentationMode = false;
  }

  get pagesCount() { return this.pdfDocument ? this.pdfDocument.numPages : 0; }
  get page() { return 1; }
  set page(_v) { /* handled by navigate */ }
  get rotation() { return 0; }
  set rotation(_v) { /* not supported */ }

  async goToDestination(dest) {
    if (!this.pdfDocument) return;
    try {
      let explicit = dest;
      if (typeof dest === 'string') explicit = await this.pdfDocument.getDestination(dest);
      if (!Array.isArray(explicit) || !explicit.length) return;
      const ref = explicit[0];
      let index;
      if (ref && typeof ref === 'object') index = await this.pdfDocument.getPageIndex(ref);
      else if (Number.isInteger(ref)) index = ref;
      if (!Number.isInteger(index)) return;
      // [page, /XYZ, left, top, zoom] or [page, /FitH, top] carry a vertical position.
      const kind = explicit[1]?.name;
      let top = null;
      if (kind === 'XYZ') top = typeof explicit[3] === 'number' ? explicit[3] : null;
      else if (kind === 'FitH' || kind === 'FitBH') top = typeof explicit[2] === 'number' ? explicit[2] : null;
      const left = kind === 'XYZ' && typeof explicit[2] === 'number' ? explicit[2] : null;
      this.navigate(index, top === null ? null : { x: left ?? 0, y: top });
    } catch (e) {
      console.warn('Could not follow link destination', e);
    }
  }

  goToPage(n) { if (Number.isInteger(n) && n >= 1 && n <= this.pagesCount) this.navigate(n - 1, null); }

  addLinkAttributes(link, url) {
    link.href = url;
    link.rel = 'noopener noreferrer nofollow';
    link.target = '_blank';
    link.addEventListener('click', (e) => { e.preventDefault(); this.openExternal(url); });
  }

  getDestinationHash() { return '#'; }
  getAnchorUrl() { return '#'; }
  setHash() { /* no hash navigation */ }
  executeNamedAction(action) {
    const n = this.pagesCount;
    const go = { FirstPage: 0, LastPage: n - 1 }[action];
    if (go !== undefined) this.navigate(go, null);
  }
  executeSetOCGState() { /* optional content toggling is not supported */ }
  cachePageRef() { /* not needed */ }
  isPageVisible() { return true; }
  isPageCached() { return true; }
}
