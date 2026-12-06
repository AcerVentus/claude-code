// Page viewer: lays out pages, renders the visible ones with pdf.js and keeps
// the text and form layers in sync. Editable objects are drawn by overlay.js.
import { AnnotationMode, TextLayer, AnnotationLayer, pdfjsLib, destroyPdf } from './pdfjs.js';
import { h, s, clamp, debounce } from './dom.js';

const MAX_CANVAS_PIXELS = 4096 * 4096;
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 8;
const PAGE_GAP = 14;
const PADDING = 18;

export class PageView {
  constructor(viewer, index, page) {
    this.viewer = viewer;
    this.index = index;
    this.page = page;
    this.viewport1 = page.getViewport({ scale: 1 });
    this.width1 = this.viewport1.width;
    this.height1 = this.viewport1.height;
    this.rotation = ((this.viewport1.rotation % 360) + 360) % 360;
    this.state = 'idle'; // idle | rendering | rendered
    this.renderedScale = 0;
    this.renderTask = null;
    this.textLayer = null;
    this.annotLayer = null;
    this.annotCanvases = new Map();
    this.layersDone = false;
    this.layersBusy = null;
    this.textContent = null;
    this.generation = 0;

    this.canvasWrap = h('div.ix-canvas-wrap');
    this.multiplySvg = s('svg', { class: 'ix-overlay-multiply', viewBox: `0 0 ${this.width1} ${this.height1}`, preserveAspectRatio: 'none' });
    this.textDiv = h('div.textLayer');
    this.searchDiv = h('div.ix-search-layer');
    this.annotDiv = h('div.annotationLayer');
    this.svg = s('svg', { class: 'ix-overlay', viewBox: `0 0 ${this.width1} ${this.height1}`, preserveAspectRatio: 'none' });
    this.capture = h('div.ix-capture');
    this.el = h('div.ix-page', { dataset: { page: String(index) }, 'aria-label': `Page ${index + 1}` },
      this.canvasWrap, this.multiplySvg, this.textDiv, this.searchDiv, this.annotDiv, this.svg, this.capture);
    this.applyScale();
  }

  get scale() { return this.viewer.scale; }

  applyScale() {
    const sc = this.scale;
    const w = Math.floor(this.width1 * sc);
    const hgt = Math.floor(this.height1 * sc);
    Object.assign(this.el.style, { width: `${w}px`, height: `${hgt}px` });
    this.el.style.setProperty('--scale-factor', sc);
    this.el.style.setProperty('--user-unit', 1);
    this.el.style.setProperty('--total-scale-factor', sc);
    this.el.style.setProperty('--scale-round-x', '1px');
    this.el.style.setProperty('--scale-round-y', '1px');
  }

  /** PDF user space -> view points (scale 1, origin top-left of the page as displayed). */
  toView(x, y) { return this.viewport1.convertToViewportPoint(x, y); }

  /** View points -> PDF user space. */
  toPdf(vx, vy) { return this.viewport1.convertToPdfPoint(vx, vy); }

  /** Client (mouse) coordinates -> view points. */
  clientToView(clientX, clientY) {
    const r = this.el.getBoundingClientRect();
    return [((clientX - r.left) * this.width1) / r.width, ((clientY - r.top) * this.height1) / r.height];
  }

  clientToPdf(clientX, clientY) {
    const [vx, vy] = this.clientToView(clientX, clientY);
    return this.toPdf(vx, vy);
  }

  async render() {
    if (this.state === 'rendering') return;
    if (this.state === 'rendered' && this.renderedScale === this.scale) return;
    const generation = ++this.generation;
    this.state = 'rendering';
    const scale = this.scale;
    const viewport = this.page.getViewport({ scale });
    const dpr = window.devicePixelRatio || 1;
    const out = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width * out));
    canvas.height = Math.max(1, Math.floor(viewport.height * out));
    canvas.className = 'ix-canvas';
    const sx = canvas.width / viewport.width; const sy = canvas.height / viewport.height;
    try {
      this.renderTask = this.page.render({
        canvas,
        viewport,
        transform: sx !== 1 || sy !== 1 ? [sx, 0, 0, sy, 0, 0] : undefined,
        annotationMode: AnnotationMode.ENABLE_FORMS,
        // Checkboxes, radio buttons and similar widgets are drawn to their own
        // small canvases, which the annotation layer then shows per state.
        annotationCanvasMap: this.annotCanvases,
      });
      await this.renderTask.promise;
    } catch (e) {
      this.renderTask = null;
      if (generation === this.generation) this.state = this.canvasWrap.firstChild ? 'rendered' : 'idle';
      if (!(e instanceof pdfjsLib.RenderingCancelledException)) {
        console.error(`Page ${this.index + 1} failed to render`, e);
        if (generation === this.generation && !this.canvasWrap.firstChild) {
          this.canvasWrap.replaceChildren(h('div.ix-page-error', `This page could not be displayed (${e?.message || 'render error'}).`));
          this.state = 'rendered'; this.renderedScale = scale;
        }
      }
      return;
    }
    this.renderTask = null;
    if (generation !== this.generation || this.viewer.views[this.index] !== this) return;
    this.canvasWrap.replaceChildren(canvas);
    this.state = 'rendered';
    this.renderedScale = scale;
    this.el.classList.add('ix-rendered');
    if (!this.layersDone) await (this.layersBusy ||= this.renderLayers().finally(() => { this.layersBusy = null; }));
    else this.annotLayer?.update({ viewport: this.viewport1.clone({ dontFlip: true }) });
    this.viewer.opts.onPageRendered?.(this);
    // The zoom may have changed while this page was being drawn.
    if (this.renderedScale !== this.scale && this.viewer.near.has(this)) this.viewer.schedule();
  }

  async renderLayers() {
    try {
      if (!this.textContent) this.textContent = await this.page.getTextContent();
      this.textDiv.replaceChildren();
      const textLayer = new TextLayer({ textContentSource: this.textContent, container: this.textDiv, viewport: this.viewport1 });
      await textLayer.render();
      this.textLayer = textLayer;
      this.textDiv.append(h('div.endOfContent'));
      this.viewer.opts.onTextLayer?.(this);
    } catch (e) {
      console.warn(`Text layer for page ${this.index + 1} failed`, e);
    }
    try {
      const annotations = await this.page.getAnnotations({ intent: 'display' });
      this.annotDiv.replaceChildren();
      if (annotations.length) {
        const layer = new AnnotationLayer({
          div: this.annotDiv, page: this.page, viewport: this.viewport1.clone({ dontFlip: true }),
          accessibilityManager: null, annotationCanvasMap: this.annotCanvases, annotationEditorUIManager: null, structTreeLayer: null,
          linkService: this.viewer.opts.linkService, annotationStorage: this.viewer.pdf.annotationStorage,
        });
        await layer.render({
          annotations, imageResourcesPath: './pdfjs/images/', renderForms: true, downloadManager: null,
          enableScripting: false, enableAnnotationEditing: false, hasJSActions: false, fieldObjects: null,
        });
        this.annotLayer = layer;
      }
    } catch (e) {
      console.warn(`Annotation layer for page ${this.index + 1} failed`, e);
    }
    this.layersDone = true;
  }

  /** Free the canvas of a page that scrolled far away. */
  release() {
    this.generation++;
    if (this.renderTask) { try { this.renderTask.cancel(); } catch { /* already finished */ } this.renderTask = null; }
    this.canvasWrap.replaceChildren();
    this.state = 'idle';
    this.renderedScale = 0;
    this.el.classList.remove('ix-rendered');
  }

  destroy() {
    this.release();
    try { this.textLayer?.cancel(); } catch { /* nothing to cancel */ }
    try { this.page.cleanup(); } catch { /* page already gone */ }
  }
}

export class Viewer {
  constructor(container, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.pdf = null;
    this.views = [];
    this.scale = 1;
    this.fitMode = 'auto';
    this.near = new Set();
    this.pumpRun = 0;
    this.pumping = false;
    this.again = false;
    this.loadToken = 0;
    this.current = 0;
    this.pagesEl = h('div.ix-pages');
    container.append(this.pagesEl);
    this.schedule = debounce(() => this.pump(), 60);
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const view = this.views[Number(e.target.dataset.page)];
        if (!view || view.el !== e.target) continue;
        if (e.isIntersecting) { this.near.add(view); this.opts.onPageNear?.(view); } else { this.near.delete(view); if (view.state !== 'idle') view.release(); }
      }
      this.schedule();
    }, { root: container, rootMargin: '900px 300px' });
    let raf = 0;
    container.addEventListener('scroll', () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; this.updateCurrent(); });
    }, { passive: true });
    this.resizeObserver = new ResizeObserver(() => { if (this.pdf && this.fitMode) this.setScale(this.fitMode, { silent: false }); });
    this.resizeObserver.observe(container);
    container.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey) || !this.pdf) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
      this.setScale(this.scale * factor, { anchor: { x: e.clientX, y: e.clientY } });
    }, { passive: false });
  }

  get pageCount() { return this.views.length; }

  /** Remember where the reader is, to restore after the document is rebuilt. */
  capturePosition() {
    const view = this.views[this.current];
    if (!view) return null;
    const cr = this.container.getBoundingClientRect();
    const r = view.el.getBoundingClientRect();
    return { page: this.current, relY: (cr.top - r.top) / Math.max(1, r.height), fitMode: this.fitMode, scale: this.scale };
  }

  async load(pdf, { position = null } = {}) {
    const token = ++this.loadToken;
    const old = this.pdf;
    const oldViews = this.views;
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) pages.push(pdf.getPage(i));
    const loaded = await Promise.all(pages);
    if (token !== this.loadToken) { destroyPdf(pdf); return false; }
    for (const v of oldViews) { this.observer.unobserve(v.el); v.destroy(); }
    this.near.clear();
    this.resetPump();
    this.pdf = pdf;
    if (position) { this.scale = position.scale; this.fitMode = position.fitMode; } else { this.fitMode = 'auto'; }
    this.views = loaded.map((page, i) => new PageView(this, i, page));
    if (this.fitMode) this.scale = this.computeFit(this.fitMode, position ? clamp(position.page, 0, this.views.length - 1) : 0);
    for (const v of this.views) v.applyScale();
    this.pagesEl.replaceChildren(...this.views.map((v) => v.el));
    for (const v of this.views) this.observer.observe(v.el);
    if (old && old !== pdf) destroyPdf(old);
    if (position) {
      const page = clamp(position.page, 0, this.views.length - 1);
      const view = this.views[page];
      this.container.scrollTop = view.el.offsetTop + (page === position.page ? position.relY * view.el.offsetHeight : 0);
    } else {
      this.container.scrollTop = 0;
      this.container.scrollLeft = 0;
    }
    this.current = -1;
    this.updateCurrent();
    this.opts.onScale?.(this.scale, this.fitMode);
    this.schedule();
    return true;
  }

  close() {
    this.loadToken++;
    for (const v of this.views) { this.observer.unobserve(v.el); v.destroy(); }
    this.views = [];
    this.near.clear();
    this.resetPump();
    this.pagesEl.replaceChildren();
    if (this.pdf) destroyPdf(this.pdf);
    this.pdf = null;
  }

  computeFit(mode, pageIndex = this.current) {
    const view = this.views[clamp(pageIndex, 0, this.views.length - 1)];
    if (!view) return 1;
    const availW = Math.max(100, this.container.clientWidth - 2 * PADDING - 2);
    const availH = Math.max(100, this.container.clientHeight - 2 * PADDING);
    const fitW = availW / view.width1;
    const fitP = Math.min(fitW, availH / view.height1);
    const value = mode === 'page' ? fitP : mode === 'width' ? fitW : Math.min(fitW, 1.35);
    return clamp(value, MIN_SCALE, MAX_SCALE);
  }

  /** value: number, or 'width' | 'page' | 'auto'. */
  setScale(value, { anchor = null } = {}) {
    if (!this.views.length) return;
    let scale; let fitMode = null;
    if (typeof value === 'string') { fitMode = value; scale = this.computeFit(value); } else scale = clamp(value, MIN_SCALE, MAX_SCALE);
    this.fitMode = fitMode;
    if (Math.abs(scale - this.scale) < 1e-4) { this.opts.onScale?.(this.scale, this.fitMode); return; }
    const cr = this.container.getBoundingClientRect();
    const ax = anchor ? anchor.x : cr.left + cr.width / 2;
    const ay = anchor ? anchor.y : cr.top + Math.min(cr.height / 2, 200);
    // Find the page under the anchor and where in it the anchor lies.
    let target = this.views[this.current] || this.views[0];
    for (const v of this.near) { const r = v.el.getBoundingClientRect(); if (ay >= r.top - PAGE_GAP && ay <= r.bottom) { target = v; break; } }
    const before = target.el.getBoundingClientRect();
    const relX = (ax - before.left) / Math.max(1, before.width);
    const relY = (ay - before.top) / Math.max(1, before.height);
    this.scale = scale;
    for (const v of this.views) v.applyScale();
    const after = target.el.getBoundingClientRect();
    this.container.scrollLeft += after.left + relX * after.width - ax;
    this.container.scrollTop += after.top + relY * after.height - ay;
    this.opts.onScale?.(this.scale, this.fitMode);
    this.updateCurrent();
    this.schedule();
  }

  zoomBy(factor) { this.setScale(this.scale * factor); }

  updateCurrent() {
    if (!this.views.length) return;
    const cr = this.container.getBoundingClientRect();
    const probe = cr.top + Math.min(cr.height * 0.4, 260);
    // Binary search for the last page whose top edge is above the probe line.
    let lo = 0; let hi = this.views.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.views[mid].el.getBoundingClientRect().top <= probe) lo = mid; else hi = mid - 1;
    }
    if (lo !== this.current) { this.current = lo; this.opts.onPage?.(lo); }
  }

  /** Scroll so `index` is in view. `point` is an optional position on the page in PDF user space. */
  scrollToPage(index, point = null, { smooth = false } = {}) {
    const view = this.views[clamp(index, 0, this.views.length - 1)];
    if (!view) return;
    let top = view.el.offsetTop - PADDING + 6;
    if (point) {
      const [, vy] = view.toView(point.x ?? 0, point.y ?? 0);
      top = view.el.offsetTop + clamp(vy, 0, view.height1) * this.scale - 60;
    }
    this.container.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
    this.updateCurrent();
  }

  /** Bring a rectangle of a page (view points) into the visible area. */
  revealRect(index, x, y, w, hgt) {
    const view = this.views[index];
    if (!view) return;
    const cr = this.container.getBoundingClientRect();
    const r = view.el.getBoundingClientRect();
    const sc = r.width / view.width1;
    const top = r.top + y * sc; const bottom = top + hgt * sc;
    const left = r.left + x * sc; const right = left + w * sc;
    if (top < cr.top + 20 || bottom > cr.bottom - 20) this.container.scrollTop += top - (cr.top + cr.height * 0.3);
    if (left < cr.left + 10 || right > cr.right - 10) this.container.scrollLeft += left - (cr.left + cr.width * 0.3);
    this.updateCurrent();
  }

  viewAtClient(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY)?.closest?.('.ix-page');
    return el ? this.views[Number(el.dataset.page)] || null : null;
  }

  /** Render pages near the viewport, closest to the current page first. */
  async pump() {
    if (this.pumping) { this.again = true; return; }
    this.pumping = true;
    // A run belongs to one loaded document. If the document is replaced while a
    // page of the old one is still being drawn, that run is abandoned (see
    // resetPump) and can never hold up the pages of the new document.
    const run = this.pumpRun;
    try {
      for (;;) {
        this.again = false;
        const todo = [...this.near].filter((v) => this.views[v.index] === v && v.state !== 'rendering' && !(v.state === 'rendered' && v.renderedScale === this.scale))
          .sort((a, b) => Math.abs(a.index - this.current) - Math.abs(b.index - this.current));
        if (!todo.length) break;
        await todo[0].render();
        if (run !== this.pumpRun) return;
      }
    } finally {
      if (run === this.pumpRun) {
        this.pumping = false;
        if (this.again) this.schedule();
      }
    }
  }

  /** Forget a drawing run that belongs to pages which no longer exist. */
  resetPump() {
    this.pumpRun++;
    this.pumping = false;
    this.again = false;
  }
}
