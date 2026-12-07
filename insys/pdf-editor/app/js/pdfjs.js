// pdf.js setup: opening documents and rendering pages to canvases.
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

const base = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.mjs`;

export { pdfjsLib };

/**
 * Open a PDF. `askPassword(wrong)` is called when one is needed and should
 * resolve with the password, or null to give up. Returns { pdf, password }.
 */
export async function openPdf(bytes, { password = null, askPassword } = {}) {
  let used = password;
  const task = pdfjsLib.getDocument({
    data: bytes.slice(), // pdf.js takes ownership of the buffer it is given
    password: password ?? undefined,
    cMapUrl: `${base}cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`, iccUrl: `${base}iccs/`,
    isEvalSupported: false,
    enableXfa: false,
  });
  task.onPassword = (update, reason) => {
    const wrong = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
    Promise.resolve(askPassword ? askPassword(wrong) : null).then((pw) => {
      if (pw == null) { task.destroy(); return; }
      used = pw;
      update(pw);
    });
  };
  const pdf = await task.promise;
  return { pdf, password: used };
}

/** Render one page (1-based) to a new canvas at `scale` (1 = 72 dpi). */
export async function renderPage(pdf, pageNumber, scale, { background = '#ffffff', forms = true } = {}) {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvas, canvasContext: ctx, viewport,
    annotationMode: forms ? pdfjsLib.AnnotationMode.ENABLE_FORMS : pdfjsLib.AnnotationMode.ENABLE,
    annotationStorage: pdf.annotationStorage,
    intent: 'print',
  }).promise;
  page.cleanup();
  return canvas;
}

export async function canvasBytes(canvas, type = 'image/jpeg', quality = 0.85) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  return new Uint8Array(await blob.arrayBuffer());
}
