// Page-level operations. Every function takes PDF bytes and returns new bytes.
import { PDFPage, PDFObjectCopier } from '@cantoo/pdf-lib';
import {
  PDFDocument, PDFDict, PDFArray, PDFRef, PDFNumber, PDFName, PDFString, PDFHexString, N, PdfError,
  loadDoc, saveDoc, materializeInherited, setPageOrder, pageRotation, pageBox, decodeText, textString,
} from './lib.js';
import { destResolver, pruneOutline, readOutline, writeOutline, readPageLabels, writePageLabels, walkTree } from './outline.js';

const checkIndices = (indices, count) => {
  for (const i of indices) if (!Number.isInteger(i) || i < 0 || i >= count) throw new PdfError(`Page ${i + 1} does not exist.`, 'range');
};

/* ---------- cleanup after pages are removed ---------- */

function removeFromArray(arr, value) {
  for (let i = arr.size() - 1; i >= 0; i--) if (arr.get(i) === value) arr.remove(i);
}

/** Detach a form widget from its field; drop fields that end up with no widgets. */
function detachWidget(doc, widgetRef) {
  const ctx = doc.context;
  const acro = doc.catalog.lookup(N('AcroForm'));
  if (!(acro instanceof PDFDict)) return;
  let childRef = widgetRef;
  for (let depth = 0; depth < 50; depth++) {
    const child = ctx.lookup(childRef);
    if (!(child instanceof PDFDict)) return;
    const parentRef = child.get(N('Parent'));
    const parent = ctx.lookup(parentRef);
    if (parent instanceof PDFDict) {
      const kids = parent.lookup(N('Kids'));
      if (kids instanceof PDFArray) {
        removeFromArray(kids, childRef);
        if (kids.size() > 0) return;
      }
      childRef = parentRef; // parent has no kids left: remove it too
      continue;
    }
    const fields = acro.lookup(N('Fields'));
    if (fields instanceof PDFArray) removeFromArray(fields, childRef);
    const co = acro.lookup(N('CO'));
    if (co instanceof PDFArray) removeFromArray(co, childRef);
    return;
  }
}

/** Remove structure-tree (accessibility tag) entries that belong to removed pages. */
function pruneStructTree(doc, dead, deadAnnots, deadParentKeys) {
  const ctx = doc.context;
  const root = doc.catalog.lookup(N('StructTreeRoot'));
  if (!(root instanceof PDFDict)) return;
  const removed = new Set();
  const seen = new Set();
  const deref = (o) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  // Returns true when `kid` (an entry of some /K) should be dropped.
  const pruneElem = (elem, inheritedPg, depth) => {
    if (seen.has(elem) || depth > 400) return false;
    seen.add(elem);
    const pg = elem.get(N('Pg')) || inheritedPg;
    const rawK = elem.get(N('K'));
    if (rawK === undefined) return pg instanceof PDFRef && dead.has(pg);
    const kObj = deref(rawK);
    const kids = kObj instanceof PDFArray ? kObj.asArray().slice() : [rawK];
    const kept = [];
    for (const kid of kids) {
      const k = deref(kid);
      let drop = false;
      if (k instanceof PDFNumber) drop = pg instanceof PDFRef && dead.has(pg);
      else if (k instanceof PDFDict) {
        const type = k.lookup(N('Type'));
        const kpg = k.get(N('Pg')) || pg;
        if (type === N('MCR')) drop = kpg instanceof PDFRef && dead.has(kpg);
        else if (type === N('OBJR')) {
          const obj = k.get(N('Obj'));
          const target = deref(obj);
          const owner = target instanceof PDFDict ? target.get(N('P')) : null;
          drop = (kpg instanceof PDFRef && dead.has(kpg)) || (obj instanceof PDFRef && deadAnnots.has(obj)) || (owner instanceof PDFRef && dead.has(owner));
        } else {
          drop = pruneElem(k, pg, depth + 1);
          if (drop) { removed.add(k); if (kid instanceof PDFRef) removed.add(kid); }
        }
      }
      if (!drop) kept.push(kid);
    }
    if (kept.length === kids.length) return false;
    if (kept.length === 0) { elem.delete(N('K')); return true; }
    elem.set(N('K'), kept.length === 1 ? kept[0] : ctx.obj(kept));
    return false;
  };
  const rawK = root.get(N('K'));
  if (rawK !== undefined) {
    const kObj = deref(rawK);
    const kids = kObj instanceof PDFArray ? kObj.asArray().slice() : [rawK];
    const kept = kids.filter((kid) => {
      const k = deref(kid);
      if (!(k instanceof PDFDict)) return true;
      const drop = pruneElem(k, undefined, 0);
      if (drop) { removed.add(k); if (kid instanceof PDFRef) removed.add(kid); }
      return !drop;
    });
    if (kept.length !== kids.length) {
      if (kept.length === 0) root.delete(N('K')); else root.set(N('K'), kept.length === 1 ? kept[0] : ctx.obj(kept));
    }
  }
  const dropPairs = (treeKey, leafKey, test) => {
    const tree = root.lookup(N(treeKey));
    if (!(tree instanceof PDFDict)) return;
    const hits = [];
    walkTree(ctx, tree, leafKey, (k, v, arr, i) => { if (test(k, v)) hits.push([arr, i]); });
    // Remove from the back so earlier indices stay valid.
    hits.sort((a, b) => b[1] - a[1]).forEach(([arr, i]) => { arr.remove(i + 1); arr.remove(i); });
  };
  dropPairs('ParentTree', 'Nums', (k) => k instanceof PDFNumber && deadParentKeys.has(k.asNumber()));
  dropPairs('IDTree', 'Names', (_k, v) => removed.has(v) || removed.has(deref(v)));
}

/** Everything that must happen when `dead` page refs leave the document. */
function cleanupRemovedPages(doc, dead) {
  if (!dead.size) return;
  const ctx = doc.context;
  const resolve = destResolver(doc);
  const deadAnnots = new Set();
  const deadParentKeys = new Set();
  for (const ref of dead) {
    const leaf = ctx.lookup(ref);
    if (!(leaf instanceof PDFDict)) continue;
    const sp = leaf.lookup(N('StructParents'));
    if (sp instanceof PDFNumber) deadParentKeys.add(sp.asNumber());
    const annots = leaf.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (const a of annots.asArray()) {
      const d = ctx.lookup(a);
      if (!(d instanceof PDFDict)) continue;
      if (a instanceof PDFRef) deadAnnots.add(a);
      const key = d.lookup(N('StructParent'));
      if (key instanceof PDFNumber) deadParentKeys.add(key.asNumber());
      if (a instanceof PDFRef && d.lookup(N('Subtype')) === N('Widget')) detachWidget(doc, a);
    }
  }
  // Links on surviving pages that jump to a removed page.
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    const keep = annots.asArray().filter((a) => {
      const d = ctx.lookup(a);
      if (!(d instanceof PDFDict) || d.lookup(N('Subtype')) !== N('Link')) return true;
      const target = resolve.target(d);
      return !(target && dead.has(target));
    });
    if (keep.length !== annots.size()) page.node.set(N('Annots'), ctx.obj(keep));
  }
  pruneOutline(doc, dead, resolve);
  const open = doc.catalog.get(N('OpenAction'));
  if (open !== undefined) {
    const o = ctx.lookup(open);
    const target = o instanceof PDFArray ? resolve(o) : (o instanceof PDFDict && o.lookup(N('S')) === N('GoTo') ? resolve(o.get(N('D'))) : null);
    if (target && dead.has(target)) doc.catalog.delete(N('OpenAction'));
  }
  pruneStructTree(doc, dead, deadAnnots, deadParentKeys);
}

/* ---------- reorder / delete / rotate ---------- */

/**
 * Keep the pages listed in `order` (old zero-based indices, each at most once),
 * in that order. Pages not listed are deleted together with everything that
 * only they used.
 */
export async function rearrangePages(bytes, order) {
  const doc = await loadDoc(bytes);
  const pages = doc.getPages();
  checkIndices(order, pages.length);
  if (new Set(order).size !== order.length) throw new PdfError('A page was listed twice.', 'range');
  if (!order.length) throw new PdfError('A PDF must keep at least one page.', 'range');
  const labels = readPageLabels(doc, pages.length);
  materializeInherited(doc);
  const keep = new Set(order);
  const dead = new Set(pages.filter((_, i) => !keep.has(i)).map((p) => p.ref));
  setPageOrder(doc, order.map((i) => pages[i].ref));
  cleanupRemovedPages(doc, dead);
  if (labels) writePageLabels(doc, order.map((i) => labels[i]));
  return saveDoc(doc, { dead });
}

export const deletePages = async (bytes, indices) => {
  const doc = await loadDoc(bytes);
  const n = doc.getPageCount();
  checkIndices(indices, n);
  const gone = new Set(indices);
  return rearrangePages(bytes, Array.from({ length: n }, (_, i) => i).filter((i) => !gone.has(i)));
};

export const extractPages = (bytes, indices) => rearrangePages(bytes, [...new Set(indices)].sort((a, b) => a - b));

/** Split into several documents; `groups` is an array of index lists. */
export async function splitPdf(bytes, groups) {
  const out = [];
  for (const g of groups) out.push(await extractPages(bytes, g));
  return out;
}

/** Rotate pages by a multiple of 90 degrees (clockwise positive). */
export async function rotatePages(bytes, indices, delta) {
  if (!Number.isInteger(delta / 90)) throw new PdfError('Rotation must be a multiple of 90 degrees.', 'range');
  const doc = await loadDoc(bytes);
  const pages = doc.getPages();
  checkIndices(indices, pages.length);
  for (const i of new Set(indices)) {
    const node = pages[i].node;
    node.set(N('Rotate'), PDFNumber.of((((pageRotation(node) + delta) % 360) + 360) % 360));
  }
  return saveDoc(doc);
}

/* ---------- insert ---------- */

const PAGE_SIZES = { letter: [612, 792], a4: [595.28, 841.89], legal: [612, 1008] };

function insertLabels(doc, labels, at, count) {
  if (!labels) return;
  const prev = labels[at - 1];
  const fresh = Array.from({ length: count }, (_, k) => (prev ? { S: prev.S, P: prev.P, n: prev.n + 1 + k } : { S: 'D', P: null, n: 1 + k }));
  labels.splice(at, 0, ...fresh);
  writePageLabels(doc, labels);
}

/**
 * Insert an empty page before position `at`. `size` is [width, height] in
 * points or a name ('letter', 'a4', 'legal'); without it the new page matches
 * page `like` (default: the page before the new one) as the reader sees it.
 */
export async function insertBlankPage(bytes, at, size = null, { like = null } = {}) {
  const doc = await loadDoc(bytes);
  const pages = doc.getPages();
  if (!Number.isInteger(at) || at < 0 || at > pages.length) throw new PdfError('Invalid position for the new page.', 'range');
  const labels = readPageLabels(doc, pages.length);
  let dims = typeof size === 'string' ? PAGE_SIZES[size.toLowerCase()] : size;
  if (size && !(Array.isArray(dims) && dims.length === 2 && dims.every((n) => Number.isFinite(n) && n >= 3 && n <= 14400))) throw new PdfError('Unknown page size.', 'range');
  if (!dims) {
    const ref = pages[Number.isInteger(like) && like >= 0 && like < pages.length ? like : Math.max(0, at - 1)];
    if (ref) {
      const b = pageBox(ref.node);
      const rot = pageRotation(ref.node);
      dims = rot % 180 === 0 ? [b[2] - b[0], b[3] - b[1]] : [b[3] - b[1], b[2] - b[0]];
    } else dims = [612, 792];
  }
  doc.insertPage(at, dims);
  insertLabels(doc, labels, at, 1);
  return saveDoc(doc);
}

/** Copy a page inside the same document without duplicating its fonts and images. */
export async function duplicatePages(bytes, indices) {
  const doc = await loadDoc(bytes);
  const ctx = doc.context;
  const pages = doc.getPages();
  checkIndices(indices, pages.length);
  const labels = readPageLabels(doc, pages.length);
  materializeInherited(doc);
  const order = [];
  const newLabels = [];
  const targets = new Set(indices);
  pages.forEach((page, i) => {
    order.push(page.ref);
    if (labels) newLabels.push(labels[i]);
    if (!targets.has(i)) return;
    const clone = page.node.clone(ctx);
    // Content streams and resources are shared (allowed); the lists are copied
    // so later edits to one page never leak into its twin.
    const contents = clone.lookup(N('Contents'));
    if (contents instanceof PDFArray) clone.set(N('Contents'), ctx.obj(contents.asArray().slice()));
    for (const key of ['StructParents', 'B', 'Tabs', 'AA', 'PieceInfo']) clone.delete(N(key));
    const cloneRef = ctx.register(clone);
    const annots = page.node.lookup(N('Annots'));
    if (annots instanceof PDFArray) {
      const copies = [];
      for (const a of annots.asArray()) {
        const d = ctx.lookup(a);
        if (!(d instanceof PDFDict)) continue;
        const sub = d.lookup(N('Subtype'));
        // Form fields and popups are bound to their original page and are not cloned.
        if (sub === N('Widget') || sub === N('Popup')) continue;
        const c = d.clone(ctx);
        c.set(N('P'), cloneRef);
        for (const key of ['Popup', 'IRT', 'StructParent', 'NM']) c.delete(N(key));
        copies.push(ctx.register(c));
      }
      if (copies.length) clone.set(N('Annots'), ctx.obj(copies)); else clone.delete(N('Annots'));
    }
    order.push(cloneRef);
    if (labels) newLabels.push({ ...labels[i] });
  });
  setPageOrder(doc, order);
  if (labels) writePageLabels(doc, newLabels);
  return saveDoc(doc);
}

function fieldNames(doc) {
  const names = new Set();
  const acro = doc.catalog.lookup(N('AcroForm'));
  const fields = acro instanceof PDFDict ? acro.lookup(N('Fields')) : null;
  if (fields instanceof PDFArray) {
    for (const f of fields.asArray()) {
      const d = doc.context.lookup(f);
      const t = d instanceof PDFDict ? decodeText(d.lookup(N('T'))) : undefined;
      if (t !== undefined) names.add(t);
    }
  }
  return names;
}

/**
 * Insert pages of another PDF at position `at`. Links between the inserted
 * pages, their form fields and bookmarks are carried over.
 */
export async function insertPdf(bytes, at, otherBytes, { pages: which = null, bookmarkTitle = null, bookmarkAlways = false } = {}) {
  const doc = await loadDoc(bytes);
  const src = await loadDoc(otherBytes);
  const ctx = doc.context;
  const count = doc.getPageCount();
  if (!Number.isInteger(at) || at < 0 || at > count) throw new PdfError('Invalid position for the inserted pages.', 'range');
  const srcPages = src.getPages();
  const indices = which || srcPages.map((_, i) => i);
  checkIndices(indices, srcPages.length);
  if (!indices.length) return bytes;
  const labels = readPageLabels(doc, count);
  await src.flush();
  const copier = PDFObjectCopier.for(src.context, ctx);
  let newPages;
  try {
    newPages = indices.map((i) => {
      const ref = copier.copy(srcPages[i].ref); // by reference, so links to this page map onto the copy
      return PDFPage.of(ctx.lookup(ref), ref, doc);
    });
  } catch (e) {
    if (e instanceof RangeError) throw new PdfError('The PDF being inserted is too deeply nested to merge.', 'merge');
    throw e;
  }
  newPages.forEach((p, k) => doc.insertPage(at + k, p));

  // Pages of the source that were dragged in through links but not inserted must not linger.
  const inserted = new Set(newPages.map((p) => p.ref));
  const dead = new Set();
  for (const p of srcPages) {
    const mapped = copier.traversedObjects.get(p.ref);
    if (mapped && !inserted.has(mapped)) dead.add(mapped);
  }

  // Form fields: register the copied field trees, renaming on name clashes.
  const roots = new Set();
  for (const p of newPages) {
    const annots = p.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (const a of annots.asArray()) {
      let d = ctx.lookup(a);
      if (!(a instanceof PDFRef) || !(d instanceof PDFDict) || d.lookup(N('Subtype')) !== N('Widget')) continue;
      let ref = a;
      for (let depth = 0; depth < 50; depth++) {
        const parentRef = d.get(N('Parent'));
        const parent = ctx.lookup(parentRef);
        if (!(parentRef instanceof PDFRef) || !(parent instanceof PDFDict)) break;
        ref = parentRef; d = parent;
      }
      roots.add(ref);
    }
  }
  if (roots.size) {
    const srcAcro = src.catalog.lookup(N('AcroForm'));
    let acro = doc.catalog.lookup(N('AcroForm'));
    if (!(acro instanceof PDFDict)) {
      acro = ctx.obj({ Fields: [] });
      doc.catalog.set(N('AcroForm'), acro);
    }
    if (srcAcro instanceof PDFDict) {
      for (const key of ['DA', 'DR', 'Q']) {
        if (acro.get(N(key)) === undefined && srcAcro.get(N(key)) !== undefined) acro.set(N(key), copier.copy(srcAcro.get(N(key))));
      }
      if (srcAcro.lookup(N('NeedAppearances')) && acro.get(N('NeedAppearances')) === undefined) acro.set(N('NeedAppearances'), copier.copy(srcAcro.get(N('NeedAppearances'))));
    }
    let fields = acro.lookup(N('Fields'));
    if (!(fields instanceof PDFArray)) { fields = ctx.obj([]); acro.set(N('Fields'), fields); }
    const taken = fieldNames(doc);
    const present = new Set(fields.asArray());
    for (const ref of roots) {
      if (present.has(ref)) continue;
      const d = ctx.lookup(ref);
      const name = decodeText(d.lookup(N('T'))) ?? 'field';
      let unique = name;
      for (let n = 2; taken.has(unique); n++) unique = `${name}_${n}`;
      if (unique !== name || d.get(N('T')) === undefined) d.set(N('T'), textString(unique));
      taken.add(unique);
      fields.push(ref);
    }
  }

  // Bookmarks of the inserted document.
  const srcOutline = readOutline(src) || [];
  if (srcOutline.length || (bookmarkTitle && bookmarkAlways)) {
    const copyItem = (it) => {
      const d = ctx.obj({});
      for (const key of ['Title', 'Dest', 'A', 'C', 'F', 'Count']) {
        const v = it.dict.get(N(key));
        if (v !== undefined) d.set(N(key), copier.copy(v));
      }
      return { dict: d, ref: null, children: [] };
    };
    // Iterative copy (bookmark chains can be very long).
    const top = srcOutline.map(copyItem);
    const work = srcOutline.map((it, i) => [it, top[i]]);
    while (work.length) {
      const [from, to] = work.pop();
      to.children = from.children.map(copyItem);
      from.children.forEach((c, i) => work.push([c, to.children[i]]));
    }
    const resolve = destResolver(doc);
    // Bookmarks whose target page was not inserted are dropped (leaf) or made inert (parent).
    const prune = (list) => {
      for (let i = list.length - 1; i >= 0; i--) {
        const it = list[i];
        prune(it.children);
        const target = resolve.target(it.dict);
        if (target && dead.has(target)) {
          if (it.children.length) { it.dict.delete(N('Dest')); it.dict.delete(N('A')); } else list.splice(i, 1);
        }
      }
    };
    if (dead.size) prune(top);
    let added = top;
    if (bookmarkTitle && (top.length || bookmarkAlways)) {
      const first = newPages[0].ref;
      const parent = ctx.obj({ Title: textString(bookmarkTitle), Dest: [first, 'Fit'] });
      added = [{ dict: parent, ref: null, children: top }];
    }
    if (added.length) {
      const existing = readOutline(doc) || [];
      // Keep document order: bookmarks for pages inserted in the middle still go last,
      // as their position in the tree is not tied to page order.
      writeOutline(doc, [...existing, ...added]);
    }
  }
  insertLabels(doc, labels, at, newPages.length);
  return saveDoc(doc, { dead });
}

/** Merge several PDFs (in order) into one. */
export async function mergePdfs(list) {
  if (!list.length) throw new PdfError('Nothing to merge.', 'merge');
  let out = list[0].bytes;
  if (list.length > 1 && list[0].name) {
    // One bookmark per source file; the file's own bookmarks move underneath it.
    const doc = await loadDoc(out);
    const parent = doc.context.obj({ Title: textString(list[0].name), Dest: [doc.getPage(0).ref, 'Fit'] });
    writeOutline(doc, [{ dict: parent, ref: null, children: readOutline(doc) || [] }]);
    out = await saveDoc(doc);
  }
  for (let i = 1; i < list.length; i++) {
    const n = (await loadDoc(out)).getPageCount();
    out = await insertPdf(out, n, list[i].bytes, { bookmarkTitle: list[i].name || null, bookmarkAlways: true });
  }
  return out;
}


/**
 * Insert images as new pages. Each image: { bytes, mime: 'image/png'|'image/jpeg', dpi? }.
 * pageSize: 'fit' (page matches the image) | 'a4' | 'letter' | 'legal'.
 */
export async function insertImages(bytes, at, images, { pageSize = 'fit', margin = 0 } = {}) {
  const doc = bytes ? await loadDoc(bytes) : await PDFDocument.create({ updateMetadata: false });
  const count = doc.getPageCount();
  if (!Number.isInteger(at) || at < 0 || at > count) throw new PdfError('Invalid position for the new pages.', 'range');
  const labels = bytes ? readPageLabels(doc, count) : null;
  let k = 0;
  for (const img of images) {
    let embedded;
    try {
      embedded = img.mime === 'image/jpeg' ? await doc.embedJpg(img.bytes) : await doc.embedPng(img.bytes);
    } catch (e) {
      throw new PdfError(`An image could not be read: ${e?.message || e}`, 'image');
    }
    const scale = 72 / (img.dpi || 96);
    let iw = embedded.width * scale; let ih = embedded.height * scale;
    let pw; let ph;
    if (pageSize === 'fit') {
      // Keep pages within what viewers accept (14400pt) and above a sane minimum.
      const s = Math.min(1, 14400 / Math.max(iw, ih));
      iw *= s; ih *= s;
      pw = Math.max(iw + 2 * margin, 3); ph = Math.max(ih + 2 * margin, 3);
    } else {
      [pw, ph] = PAGE_SIZES[pageSize] || PAGE_SIZES.a4;
      if (iw > ih) [pw, ph] = [ph, pw]; // landscape image -> landscape page
      const s = Math.min((pw - 2 * margin) / iw, (ph - 2 * margin) / ih);
      iw *= s; ih *= s;
    }
    const page = doc.insertPage(at + k, [pw, ph]);
    page.drawImage(embedded, { x: (pw - iw) / 2, y: (ph - ih) / 2, width: iw, height: ih });
    k++;
  }
  insertLabels(doc, labels, at, k);
  return saveDoc(doc, { touch: !!bytes });
}

export async function newBlankPdf(size = 'letter') {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage(PAGE_SIZES[size] || PAGE_SIZES.letter);
  return saveDoc(doc, { touch: false });
}

/* ---------- crop ---------- */

/**
 * Crop pages. `margins` are in points, measured on the page as displayed:
 * { top, right, bottom, left }. Content outside is hidden, not deleted.
 */
export async function cropPages(bytes, indices, margins) {
  const doc = await loadDoc(bytes);
  const pages = doc.getPages();
  checkIndices(indices, pages.length);
  const { top = 0, right = 0, bottom = 0, left = 0 } = margins;
  if ([top, right, bottom, left].some((m) => !Number.isFinite(m))) throw new PdfError('Crop margins must be numbers.', 'range');
  for (const i of new Set(indices)) {
    const node = pages[i].node;
    const [x1, y1, x2, y2] = pageBox(node);
    // Map displayed edges back to unrotated page space.
    const rot = pageRotation(node);
    // m = margins at the unrotated page's [left, bottom, right, top] edges.
    const m = { 0: [left, bottom, right, top], 90: [top, left, bottom, right], 180: [right, top, left, bottom], 270: [bottom, right, top, left] }[rot];
    const box = [x1 + m[0], y1 + m[1], x2 - m[2], y2 - m[3]];
    if (box[2] - box[0] < 10 || box[3] - box[1] < 10) throw new PdfError(`The crop would leave page ${i + 1} smaller than 10 points.`, 'range');
    node.set(N('CropBox'), doc.context.obj(box));
  }
  return saveDoc(doc);
}

/** Remove cropping so the full media box shows again. */
export async function uncropPages(bytes, indices) {
  const doc = await loadDoc(bytes);
  const pages = doc.getPages();
  checkIndices(indices, pages.length);
  materializeInherited(doc);
  for (const i of new Set(indices)) pages[i].node.delete(N('CropBox'));
  return saveDoc(doc);
}

/* ---------- rasterize (used by redaction) ---------- */

/**
 * Replace the entire content of pages with an image of the page, removing the
 * original text, vector content, annotations and form fields on those pages.
 *   replacements: [{ index, bytes (JPEG or PNG of the unrotated page box), mime }]
 */
export async function rasterizePages(bytes, replacements) {
  const doc = await loadDoc(bytes);
  const ctx = doc.context;
  const pages = doc.getPages();
  checkIndices(replacements.map((r) => r.index), pages.length);
  materializeInherited(doc);
  for (const rep of replacements) {
    const page = pages[rep.index];
    const node = page.node;
    let img;
    try { img = rep.mime === 'image/png' ? await doc.embedPng(rep.bytes) : await doc.embedJpg(rep.bytes); } catch (e) { throw new PdfError(`The page image could not be embedded: ${e?.message || e}`, 'image'); }
    const [x1, y1, x2, y2] = pageBox(node);
    // Everything attached to the old content goes: annotations, form widgets, tags.
    const deadAnnots = new Set();
    const keys = new Set();
    const sp = node.lookup(N('StructParents'));
    if (sp instanceof PDFNumber) keys.add(sp.asNumber());
    const annots = node.lookup(N('Annots'));
    if (annots instanceof PDFArray) {
      for (const a of annots.asArray()) {
        const d = ctx.lookup(a);
        if (!(d instanceof PDFDict)) continue;
        if (a instanceof PDFRef) deadAnnots.add(a);
        const k = d.lookup(N('StructParent'));
        if (k instanceof PDFNumber) keys.add(k.asNumber());
        if (a instanceof PDFRef && d.lookup(N('Subtype')) === N('Widget')) detachWidget(doc, a);
      }
    }
    pruneStructTree(doc, new Set([page.ref]), deadAnnots, keys);
    for (const key of ['Annots', 'StructParents', 'Thumb', 'PieceInfo', 'B', 'AA', 'Group', 'Metadata']) node.delete(N(key));
    await doc.flush(); // make sure the image object exists before it is referenced
    const ops = `q ${x2 - x1} 0 0 ${y2 - y1} ${x1} ${y1} cm /Im0 Do Q`;
    node.set(N('Contents'), ctx.register(ctx.flateStream(ops, {})));
    node.set(N('Resources'), ctx.obj({ XObject: { Im0: img.ref }, ProcSet: ['PDF', 'ImageC'] }));
  }
  return saveDoc(doc);
}
