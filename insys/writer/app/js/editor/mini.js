// Small editors that open on top of the page: one for a header or a footer, typed
// right where it sits on the sheet, and one for the text of a footnote or an endnote.
// Each is a full editor (same tools, same keys); what is typed is written back into the
// document when the small editor closes.
import { Editor } from './view.js';
import { defaultSection, defaultParaStyle } from '../core/model.js';
import { formatNumber } from '../core/numbering.js';

const blank = (styles, style) => [{ type: 'paragraph', attrs: { style: styles[style] ? style : defaultParaStyle(styles), pPr: {}, track: null } }];
const isBlank = (blocks) => !blocks || !blocks.length || (blocks.length === 1 && blocks[0].type === 'paragraph' && !(blocks[0].content && blocks[0].content.length));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** A document that holds just these blocks, with the host document's styles and lists. */
function miniDoc(host, blocks) {
  const a = host.doc.attrs;
  return { type: 'doc', attrs: { styles: a.styles, defaults: a.defaults, numbering: a.numbering, settings: { ...a.settings, track: false }, meta: a.meta, comments: {} }, content: [{ type: 'section', attrs: defaultSection(), content: blocks }] };
}
const blocksOf = (ed) => ed.getJSON().content[0].content;
/** Lists made inside the small editor have to exist in the document too. */
function mergeNumbering(host, mini, tr) {
  const mine = mini.doc.attrs.numbering, theirs = host.doc.attrs.numbering;
  const extra = Object.keys(mine).filter((k) => !theirs[k]);
  if (extra.length) tr.setDocAttribute('numbering', { ...theirs, ...Object.fromEntries(extra.map((k) => [k, mine[k]])) });
}

const LABELS = { headers: { default: 'Header', first: 'First page header', even: 'Even page header' }, footers: { default: 'Footer', first: 'First page footer', even: 'Even page footer' } };

/**
 * Edit the header or footer shown on one sheet. `app` gives { user, auto, hooks (for the
 * small editor), onOpen(session), onClose(session) }.
 */
export function editHeaderFooter(host, sv, pageIndex, kind, app) {
  const layout = host.layout;
  const secs = layout.sections();
  const index = secs.indexOf(sv);
  if (index < 0) return null;
  const settings = host.doc.attrs.settings;
  const type = layout.hfType(sv, pageIndex, settings);
  // the section that owns this header: the nearest one, going back, that has its own
  let owner = 0;
  for (let i = index; i >= 0; i--) { const set = secs[i].node.attrs[kind]; if (set && set[type]) { owner = i; break; } }
  const styles = host.doc.attrs.styles;
  const start = secs[owner].node.attrs[kind] && secs[owner].node.attrs[kind][type];
  const initial = start && start.length ? start : blank(styles, kind === 'headers' ? 'Header' : 'Footer');
  const physical = sv.physical + pageIndex + 1;

  const wrap = document.createElement('div');
  wrap.className = `hfedit hfedit-${kind === 'headers' ? 'top' : 'bottom'}`;
  const tag = document.createElement('div');
  tag.className = 'hftag';
  const name = document.createElement('span');
  name.textContent = `${LABELS[kind][type]}${secs.length > 1 ? `, section ${owner + 1}` : ''}`;
  const done = document.createElement('button');
  done.type = 'button';
  done.textContent = 'Close';
  done.title = 'Go back to the text of the document (Esc)';
  tag.append(name, done);
  const mount = document.createElement('div');
  mount.className = 'hfmount';
  wrap.append(mount, tag);
  host.root.append(wrap);
  host.root.classList.add('hf-on');

  const fmt = (sv.node.attrs.pageNum && sv.node.attrs.pageNum.fmt) || 'decimal';
  const session = { kind: 'hf', host, wrap, closed: false, hf: { kind, sec: index, page: pageIndex } };
  let timer = 0;
  const push = () => { host.hfLive = { index: owner, kind, type, json: blocksOf(mini) }; host.layout.schedule(); };
  const mini = new Editor({
    mount, json: miniDoc(host, initial), mini: true, scope: host.scope, uid: host.uid, zoom: host.zoom, nested: true,
    user: app.user, auto: app.auto, keys: app.keys,
    fieldCtx: { page: sv.start + pageIndex, pages: layout.total, sectionPages: sv.pages, pageFmt: (n) => formatNumber(n, fmt), fileName: host.fileName },
    hooks: {
      ...app.hooks,
      onChange: (ed, info) => { clearTimeout(timer); timer = setTimeout(push, 120); if (app.hooks.onChange) app.hooks.onChange(ed, info); },
      onEscape: () => { session.close(); return true; },
    },
  });
  session.ed = mini;

  const place = () => {
    if (session.closed) return;
    const box = host.root.querySelector(`.sec[data-i="${index}"] .sheet[data-page="${physical}"] .${kind === 'headers' ? 'hdr' : 'ftr'}`);
    for (const el of host.root.querySelectorAll('.hf.editing')) if (el !== box) el.classList.remove('editing');
    if (!box) return;
    box.classList.add('editing');
    const z = host.zoom || 1;
    const r = box.getBoundingClientRect(), o = host.root.getBoundingClientRect();
    wrap.style.left = `${(r.left - o.left) / z}px`;
    wrap.style.width = `${r.width / z}px`;
    // a header grows downwards from its top edge, a footer upwards from its bottom edge
    if (kind === 'headers') { wrap.style.top = `${(r.top - o.top) / z}px`; wrap.style.bottom = ''; } else { wrap.style.bottom = `${(o.bottom - r.bottom) / z}px`; wrap.style.top = ''; }
  };
  layout.listeners.add(place);
  push();
  layout.flush();
  place();

  session.close = (save = true) => {
    if (session.closed) return;
    session.closed = true;
    clearTimeout(timer);
    layout.listeners.delete(place);
    const json = blocksOf(mini);
    const before = secs[owner].node.attrs[kind] ? secs[owner].node.attrs[kind][type] : null;
    host.hfLive = null;
    if (save && !same(json, initial)) {
      // the first section's header may simply be empty; a later one that is emptied stays its own
      const value = isBlank(json) && owner === 0 ? null : json;
      if (!same(value, before)) {
        let pos = 0;
        host.doc.forEach((node, p, i) => { if (i === owner) pos = p; });
        const node = host.doc.nodeAt(pos);
        const tr = host.state.tr.setNodeMarkup(pos, null, { ...node.attrs, [kind]: { ...node.attrs[kind], [type]: value } });
        mergeNumbering(host, mini, tr);
        host.apply(tr.setMeta('skipTrack', true));
      }
    }
    for (const el of host.root.querySelectorAll('.hf.editing')) el.classList.remove('editing');
    host.root.classList.remove('hf-on');
    mini.destroy();
    wrap.remove();
    host.layout.schedule();
    if (app.onClose) app.onClose(session);
  };
  done.addEventListener('mousedown', (e) => e.preventDefault());
  done.addEventListener('click', () => session.close());
  if (app.onOpen) app.onOpen(session);
  mini.focus();
  return session;
}

/** Edit the text of the footnote or endnote at `pos` in the host document. */
export function editNote(host, pos, app) {
  const node = host.doc.nodeAt(pos);
  if (!node || node.type.name !== 'note') return null;
  const styles = host.doc.attrs.styles;
  const style = node.attrs.kind === 'endnote' ? 'EndnoteText' : 'FootnoteText';
  const initial = node.attrs.content && node.attrs.content.length ? node.attrs.content : blank(styles, style);
  const ref = host.view.nodeDOM(pos);
  const label = ref && ref.dataset ? ref.dataset.n : '';

  const wrap = document.createElement('div');
  wrap.className = 'noteedit';
  const tag = document.createElement('div');
  tag.className = 'hftag';
  const name = document.createElement('span');
  name.textContent = `${node.attrs.kind === 'endnote' ? 'Endnote' : 'Footnote'}${label ? ` ${label}` : ''}`;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Delete note';
  const done = document.createElement('button');
  done.type = 'button';
  done.textContent = 'Done';
  tag.append(name, remove, done);
  const mount = document.createElement('div');
  mount.className = 'hfmount';
  wrap.append(tag, mount);
  host.root.append(wrap);

  const session = { kind: 'note', host, wrap, closed: false };
  const mini = new Editor({
    mount, json: miniDoc(host, initial), mini: true, scope: host.scope, uid: host.uid, zoom: host.zoom, nested: true,
    user: app.user, auto: app.auto, keys: app.keys,
    hooks: { ...app.hooks, onEscape: () => { session.close(); return true; } },
  });
  session.ed = mini;
  const place = () => {
    const el = host.view.nodeDOM(pos);
    if (!el || !el.getBoundingClientRect) return;
    const z = host.zoom || 1;
    const r = el.getBoundingClientRect(), o = host.root.getBoundingClientRect();
    const sec = el.closest('.sec');
    const flow = sec ? sec.querySelector('.flow').getBoundingClientRect() : o;
    const width = Math.min(420, (flow.width / z) - 40);
    const left = Math.max((flow.left - o.left) / z + 20, Math.min((r.left - o.left) / z - 24, (flow.right - o.left) / z - width - 20));
    wrap.style.width = `${width}px`;
    wrap.style.left = `${left}px`;
    wrap.style.top = `${(r.bottom - o.top) / z + 8}px`;
  };
  place();
  session.close = (save = true) => {
    if (session.closed) return;
    session.closed = true;
    const json = blocksOf(mini);
    if (save && !same(json, initial)) {
      const now = host.doc.nodeAt(pos);
      if (now && now.type.name === 'note') {
        const tr = host.state.tr.setNodeMarkup(pos, null, { ...now.attrs, content: json });
        mergeNumbering(host, mini, tr);
        host.apply(tr.setMeta('skipTrack', true));
      }
    }
    mini.destroy();
    wrap.remove();
    if (app.onClose) app.onClose(session);
  };
  for (const b of [remove, done]) b.addEventListener('mousedown', (e) => e.preventDefault());
  done.addEventListener('click', () => session.close());
  remove.addEventListener('click', () => {
    session.close(false);
    const now = host.doc.nodeAt(pos);
    if (now && now.type.name === 'note') host.apply(host.state.tr.delete(pos, pos + 1));
    host.focus();
  });
  if (app.onOpen) app.onOpen(session);
  mini.focus();
  return session;
}
