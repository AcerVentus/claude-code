// Bookmarks (outline), named destinations and page labels.
import { PDFDict, PDFArray, PDFRef, PDFNumber, PDFName, PDFString, PDFHexString, N, PdfError, textString, loadDoc, saveDoc } from './lib.js';

const keyOf = (o) => {
  if (o instanceof PDFName) return `n:${o.decodeText()}`;
  if (o instanceof PDFString || o instanceof PDFHexString) return `s:${Array.from(o.asBytes(), (b) => String.fromCharCode(b)).join('')}`;
  return null;
};

/** Walk a name tree or number tree, calling fn(keyObject, value, containerArray, index). */
export function walkTree(ctx, root, leafKey, fn) {
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    const leaf = node.lookup(N(leafKey));
    if (leaf instanceof PDFArray) {
      for (let i = 0; i + 1 < leaf.size(); i += 2) fn(leaf.lookup(i), leaf.get(i + 1), leaf, i);
    }
    const kids = node.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) stack.push(ctx.lookup(k));
  }
}

/** Returns resolve(dest) -> page PDFRef | null for explicit and named destinations. */
export function destResolver(doc) {
  const ctx = doc.context;
  let named = null;
  const build = () => {
    named = new Map();
    const dests = doc.catalog.lookup(N('Dests'));
    if (dests instanceof PDFDict) for (const [k, v] of dests.entries()) named.set(keyOf(k), v);
    const names = doc.catalog.lookup(N('Names'));
    const tree = names instanceof PDFDict ? names.lookup(N('Dests')) : null;
    if (tree instanceof PDFDict) walkTree(ctx, tree, 'Names', (k, v) => { const key = keyOf(k); if (key) named.set(key, v); });
  };
  const resolve = (dest, depth = 0) => {
    let d = dest instanceof PDFRef ? ctx.lookup(dest) : dest;
    if (d instanceof PDFDict) d = d.lookup(N('D'));
    if (d instanceof PDFArray) {
      const first = d.get(0);
      return first instanceof PDFRef ? first : null;
    }
    const key = keyOf(d);
    if (!key || depth > 4) return null;
    if (!named) build();
    // Name-tree keys are strings, /Dests keys are names; a name may refer to either.
    const hit = named.get(key) ?? named.get(key.replace(/^n:/, 's:')) ?? named.get(key.replace(/^s:/, 'n:'));
    return hit === undefined ? null : resolve(hit, depth + 1);
  };
  /** Destination page of a link annotation or outline item dictionary. */
  resolve.target = (dict) => {
    const dest = dict.get(N('Dest'));
    if (dest !== undefined) return resolve(dest);
    const action = dict.lookup(N('A'));
    if (action instanceof PDFDict && action.lookup(N('S')) === N('GoTo')) return resolve(action.get(N('D')));
    return null;
  };
  return resolve;
}

/** Read the outline into a plain tree: [{ dict, children }] (dict objects are the originals). */
export function readOutline(doc) {
  const ctx = doc.context;
  const root = doc.catalog.lookup(N('Outlines'));
  if (!(root instanceof PDFDict)) return null;
  const seen = new Set();
  const readLevel = (parent) => {
    const items = [];
    let ref = parent.get(N('First'));
    let cur = ctx.lookup(ref);
    while (cur instanceof PDFDict && !seen.has(cur)) {
      seen.add(cur);
      items.push({ dict: cur, ref: ref instanceof PDFRef ? ref : null, children: [] });
      ref = cur.get(N('Next'));
      cur = ctx.lookup(ref);
    }
    return items;
  };
  // Iterative so very long or deep outlines cannot overflow the stack.
  const top = readLevel(root);
  const queue = [...top];
  while (queue.length) {
    const item = queue.pop();
    item.children = readLevel(item.dict);
    queue.push(...item.children);
  }
  return top;
}

/** Write an outline tree back, relinking First/Last/Next/Prev/Parent/Count. */
export function writeOutline(doc, items) {
  const ctx = doc.context;
  if (!items || !items.length) { doc.catalog.delete(N('Outlines')); return; }
  let rootRef = doc.catalog.get(N('Outlines'));
  let root = ctx.lookup(rootRef);
  if (!(rootRef instanceof PDFRef) || !(root instanceof PDFDict)) {
    root = ctx.obj({ Type: 'Outlines' });
    rootRef = ctx.register(root);
    doc.catalog.set(N('Outlines'), rootRef);
  }
  const refs = new Map();
  const all = []; // parents always precede their children
  const stack = [...items];
  while (stack.length) { const it = stack.pop(); all.push(it); stack.push(...it.children); }
  for (const it of all) {
    refs.set(it, it.ref || ctx.register(it.dict));
    const prev = it.dict.lookup(N('Count'));
    it.open = !(prev instanceof PDFNumber) || prev.asNumber() >= 0;
  }
  // Number of descendants visible when the item is open, computed children-first.
  const visible = new Map();
  const shown = (kids) => kids.reduce((n, c) => n + 1 + (c.open ? visible.get(c) : 0), 0);
  for (const it of all.slice().reverse()) visible.set(it, shown(it.children));
  const link = (parentDict, parentRef, kids) => {
    if (!kids.length) { parentDict.delete(N('First')); parentDict.delete(N('Last')); return; }
    parentDict.set(N('First'), refs.get(kids[0]));
    parentDict.set(N('Last'), refs.get(kids[kids.length - 1]));
    kids.forEach((k, i) => {
      k.dict.set(N('Parent'), parentRef);
      if (i > 0) k.dict.set(N('Prev'), refs.get(kids[i - 1])); else k.dict.delete(N('Prev'));
      if (i < kids.length - 1) k.dict.set(N('Next'), refs.get(kids[i + 1])); else k.dict.delete(N('Next'));
    });
  };
  link(root, rootRef, items);
  for (const it of all) {
    link(it.dict, refs.get(it), it.children);
    if (!it.children.length) it.dict.delete(N('Count'));
    else it.dict.set(N('Count'), PDFNumber.of(it.open ? visible.get(it) : -visible.get(it)));
  }
  root.set(N('Count'), PDFNumber.of(shown(items)));
}

/** Drop bookmarks that point at removed pages (keeping parents that still have children). */
export function pruneOutline(doc, dead, resolve) {
  const items = readOutline(doc);
  if (!items) return;
  // Post-order without recursion: decide leaves first.
  const order = [];
  const stack = items.map((it) => ({ it, parentList: items }));
  while (stack.length) { const e = stack.pop(); order.push(e); for (const c of e.it.children) stack.push({ it: c, parentList: e.it.children }); }
  for (const { it, parentList } of order.reverse()) {
    const target = resolve.target(it.dict);
    if (!target || !dead.has(target)) continue;
    if (it.children.length) { it.dict.delete(N('Dest')); it.dict.delete(N('A')); } else parentList.splice(parentList.indexOf(it), 1);
  }
  writeOutline(doc, items);
}

/** Per-page label specs [{ S, P, n }] or null when the document has no page labels. */
export function readPageLabels(doc, pageCount) {
  const tree = doc.catalog.lookup(N('PageLabels'));
  if (!(tree instanceof PDFDict)) return null;
  const ranges = [];
  walkTree(doc.context, tree, 'Nums', (k, v) => {
    const d = v instanceof PDFRef ? doc.context.lookup(v) : v;
    if (k instanceof PDFNumber && d instanceof PDFDict) ranges.push([k.asNumber(), d]);
  });
  if (!ranges.length) return null;
  ranges.sort((a, b) => a[0] - b[0]);
  const out = [];
  let r = -1;
  for (let i = 0; i < pageCount; i++) {
    while (r + 1 < ranges.length && ranges[r + 1][0] <= i) r++;
    if (r < 0) { out.push({ S: 'D', P: null, n: i + 1 }); continue; }
    const [start, d] = ranges[r];
    const S = d.lookup(N('S'));
    const P = d.lookup(N('P'));
    const St = d.lookup(N('St'));
    out.push({ S: S instanceof PDFName ? S.decodeText() : null, P: P instanceof PDFString || P instanceof PDFHexString ? P : null, n: (St instanceof PDFNumber ? St.asNumber() : 1) + (i - start) });
  }
  return out;
}

export function writePageLabels(doc, labels) {
  if (!labels) return;
  const ctx = doc.context;
  const nums = [];
  const same = (a, b) => a.S === b.S && (a.P === b.P || (a.P && b.P && a.P.decodeText() === b.P.decodeText()));
  labels.forEach((l, i) => {
    const prev = labels[i - 1];
    if (prev && same(prev, l) && l.n === prev.n + 1) return;
    const d = ctx.obj({});
    if (l.S) d.set(N('S'), N(l.S));
    if (l.P) d.set(N('P'), l.P);
    if (l.n !== 1) d.set(N('St'), PDFNumber.of(l.n));
    nums.push(PDFNumber.of(i), d);
  });
  doc.catalog.set(N('PageLabels'), ctx.obj({ Nums: nums }));
}

/* ---------- bookmark editing ---------- */

const titleOf = (dict) => {
  const t = dict.lookup(N('Title'));
  return t instanceof PDFString || t instanceof PDFHexString ? t.decodeText() : '';
};

/** Plain bookmark tree for display: [{ title, page (index or null), children }]. */
export function listBookmarks(doc) {
  const items = readOutline(doc) || [];
  const resolve = destResolver(doc);
  const refs = doc.getPages().map((p) => p.ref);
  const convert = (list) => list.map((it) => {
    const target = resolve.target(it.dict);
    const page = target ? refs.indexOf(target) : -1;
    return { title: titleOf(it.dict), page: page >= 0 ? page : null, children: convert(it.children) };
  });
  return convert(items);
}

function locate(items, path, expectedTitle) {
  let list = items; let item = null; let parent = null;
  for (const i of path) {
    if (!list || !list[i]) throw new PdfError('That bookmark no longer exists.', 'bookmark');
    parent = list; item = list[i]; list = item.children;
  }
  if (!item || (expectedTitle !== undefined && titleOf(item.dict) !== expectedTitle)) throw new PdfError('That bookmark no longer exists.', 'bookmark');
  return { item, parent };
}

/** Add a bookmark pointing at a page. `after` (index path) places it after an existing bookmark; default is the end. */
export function addBookmark(doc, { title, pageIndex, after = null }) {
  const clean = String(title || '').trim();
  if (!clean) throw new PdfError('Enter a name for the bookmark.', 'input');
  const page = doc.getPages()[pageIndex];
  if (!page) throw new PdfError('That page does not exist.', 'range');
  const ctx = doc.context;
  const items = readOutline(doc) || [];
  const dict = ctx.obj({ Dest: [page.ref, 'XYZ', null, null, null] });
  dict.set(N('Title'), textString(clean));
  const entry = { dict, ref: null, children: [] };
  if (after && after.length) {
    const { item, parent } = locate(items, after);
    parent.splice(parent.indexOf(item) + 1, 0, entry);
  } else items.push(entry);
  writeOutline(doc, items);
}

export function renameBookmark(doc, path, expectedTitle, title) {
  const clean = String(title || '').trim();
  if (!clean) throw new PdfError('Enter a name for the bookmark.', 'input');
  const items = readOutline(doc) || [];
  const { item } = locate(items, path, expectedTitle);
  item.dict.set(N('Title'), textString(clean));
}

/** Delete a bookmark together with its children. */
export function deleteBookmark(doc, path, expectedTitle) {
  const items = readOutline(doc) || [];
  const { item, parent } = locate(items, path, expectedTitle);
  parent.splice(parent.indexOf(item), 1);
  writeOutline(doc, items);
}

/** Nested child counts of the bookmark tree, e.g. [[], [[]]]; used to confirm two readers see the same tree. */
export function outlineShape(doc) {
  const convert = (list) => list.map((it) => convert(it.children));
  return convert(readOutline(doc) || []);
}

/** Bytes-level wrappers used by the interface. */
export async function getBookmarks(bytes) { return listBookmarks(await loadDoc(bytes)); }
export async function editBookmarks(bytes, fn) {
  const doc = await loadDoc(bytes);
  fn(doc);
  return saveDoc(doc);
}
