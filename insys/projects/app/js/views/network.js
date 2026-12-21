// The network diagram: every task is a box, every link an arrow, and boxes stand in columns so
// that a task is always to the right of what it waits for. The critical path reads as a red chain.
// Summary tasks are not boxes; a link to or from a summary is drawn to the tasks under it that
// start or end it.
import { app } from '../app.js';
import { h, showMenu } from '../ui.js';
import { formatLink } from '../core/duration.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export const BOX = { w: 200, h: 80, gapX: 84, gapY: 22, pad: 28 };
export const NETWORK_ZOOMS = [0.4, 0.55, 0.7, 0.85, 1, 1.2, 1.4];

/**
 * Where every box stands.
 * @param {object} c  app.ctx()
 * @returns {{ boxes: object[], edges: object[], width: number, height: number, place: Map }}
 *   boxes: { i, id, x, y, layer, slot }; edges: { a, b, link, label, critical } with a and b rows of doc.tasks.
 */
export function networkLayout(c) {
  const n = c.doc.tasks.length, o = c.o;
  const outOf = Array.from({ length: n }, () => []), into = Array.from({ length: n }, () => []);
  for (const l of c.doc.links) {
    const a = c.rowOf.get(l.from), b = c.rowOf.get(l.to);
    if (a == null || b == null) continue;
    outOf[a].push(b); into[b].push(a);
  }
  const inside = (s, k) => k > s && k < o.end[s];
  // the tasks under a summary nothing inside it waits for (its ends), or that wait for nothing inside it (its starts)
  const ends = (s) => { const out = []; for (let k = s + 1; k < o.end[s]; k++) if (!o.summary[k] && !outOf[k].some((t) => inside(s, t))) out.push(k); return out; };
  const starts = (s) => { const out = []; for (let k = s + 1; k < o.end[s]; k++) if (!o.summary[k] && !into[k].some((t) => inside(s, t))) out.push(k); return out; };
  const edges = [], seen = new Set();
  for (const l of c.doc.links) {
    const a = c.rowOf.get(l.from), b = c.rowOf.get(l.to);
    if (a == null || b == null) continue;
    const from = o.summary[a] ? ends(a) : [a], to = o.summary[b] ? starts(b) : [b];
    const label = l.type === 'FS' && !l.lag && !l.lagPercent ? '' : formatLink('', l, c.S);
    for (const x of from) for (const y of to) {
      if (x === y || seen.has(`${x}>${y}`)) continue;
      seen.add(`${x}>${y}`);
      edges.push({ a: x, b: y, link: l.id, label, via: o.summary[a] || o.summary[b], critical: c.sched.rows[x].critical && c.sched.rows[y].critical });
    }
  }
  // columns: one more than the furthest column of anything the task waits for
  const leaves = [];
  for (let i = 0; i < n; i++) if (!o.summary[i]) leaves.push(i);
  const preds = new Map(leaves.map((i) => [i, []])), succs = new Map(leaves.map((i) => [i, []]));
  for (const e of edges) { preds.get(e.b).push(e.a); succs.get(e.a).push(e.b); }
  const layer = new Map(), waiting = new Map(leaves.map((i) => [i, preds.get(i).length]));
  let ready = leaves.filter((i) => waiting.get(i) === 0);
  for (const i of ready) layer.set(i, 0);
  while (ready.length) {
    const next = [];
    for (const i of ready) for (const s of succs.get(i)) {
      layer.set(s, Math.max(layer.get(s) ?? 0, layer.get(i) + 1));
      waiting.set(s, waiting.get(s) - 1);
      if (waiting.get(s) === 0) next.push(s);
    }
    ready = next;
  }
  for (const i of leaves) if (!layer.has(i)) layer.set(i, 0); // only if links ran in a circle, which the schedule refuses
  const columns = [];
  for (const i of leaves) { const k = layer.get(i); (columns[k] || (columns[k] = [])).push(i); }
  // within a column, a task stands near the tasks it waits for
  const slot = new Map();
  columns.forEach((col, k) => {
    if (k > 0) {
      const want = new Map(col.map((i) => { const p = preds.get(i).filter((x) => slot.has(x)); return [i, p.length ? p.reduce((s, x) => s + slot.get(x), 0) / p.length : Infinity]; }));
      col.sort((x, y) => (want.get(x) - want.get(y)) || x - y);
    }
    col.forEach((i, s) => slot.set(i, s));
  });
  const boxes = [], place = new Map();
  let deepest = 0;
  for (const i of leaves) {
    const b = { i, id: c.doc.tasks[i].id, layer: layer.get(i), slot: slot.get(i), x: BOX.pad + layer.get(i) * (BOX.w + BOX.gapX), y: BOX.pad + slot.get(i) * (BOX.h + BOX.gapY) };
    boxes.push(b); place.set(i, b);
    deepest = Math.max(deepest, b.slot);
  }
  return { boxes, edges, place, width: BOX.pad * 2 + Math.max(1, columns.length) * (BOX.w + BOX.gapX) - BOX.gapX, height: BOX.pad * 2 + (deepest + 1) * (BOX.h + BOX.gapY) - BOX.gapY };
}

/** The arrows as SVG, and the boxes as HTML. Used on screen and on paper. */
export function drawNetwork(c, lay, { critical = true, selected = null, rect = null } = {}) {
  // `rect` ({ x0, y0, x1, y1 }): leave out what lies wholly outside it (one printed page of many)
  const inRect = (x0, y0, x1, y1) => !rect || (x1 >= rect.x0 && x0 <= rect.x1 && y1 >= rect.y0 && y0 <= rect.y1);
  const lines = [];
  for (const e of lay.edges) {
    const a = lay.place.get(e.a), b = lay.place.get(e.b);
    if (!inRect(Math.min(a.x, b.x), Math.min(a.y, b.y) - BOX.gapY, Math.max(a.x, b.x) + BOX.w, Math.max(a.y, b.y) + BOX.h)) continue;
    const x1 = a.x + BOX.w, y1 = a.y + BOX.h / 2, x2 = b.x, y2 = b.y + BOX.h / 2;
    // out to the gap after the first box, along it, then in: lines never cross a box in the next column
    const mid = x1 + BOX.gapX / 2 - 6 + ((e.a * 7 + e.b * 3) % 5) * 3;
    const far = x2 - BOX.gapX / 2 + 6;
    const d = b.layer === a.layer + 1 || y1 === y2
      ? (y1 === y2 && b.layer === a.layer + 1 ? `M${x1} ${y1}H${x2}` : `M${x1} ${y1}H${mid}V${y2}H${x2}`)
      : `M${x1} ${y1}H${mid}V${b.y - BOX.gapY / 2}H${far}V${y2}H${x2}`;
    const crit = critical && e.critical;
    lines.push(`<g class="nlink${crit ? ' crit' : ''}${e.via ? ' via' : ''}" data-link="${esc(e.link)}"><path class="line" d="${d}"/><path class="head" d="M${x2} ${y2}l-7 -4v8z"/>${e.label ? `<text class="ntext" x="${x2 - 10}" y="${y2 - 6}" text-anchor="end">${esc(e.label)}</text>` : ''}</g>`);
  }
  const boxes = lay.boxes.filter((b) => inRect(b.x, b.y, b.x + BOX.w, b.y + BOX.h)).map((b) => {
    const t = c.doc.tasks[b.i], r = c.sched.rows[b.i], f = c.fig.rows[b.i];
    const mile = t.milestone || t.duration === 0, done = r.actualFinish != null;
    const crit = critical && r.critical && !done;
    const cls = `nbox${crit ? ' crit' : ''}${mile ? ' mile' : ''}${done ? ' done' : ''}${selected && selected.has(t.id) ? ' sel' : ''}`;
    const dur = mile ? 'Milestone' : c.dur(t.duration, t.unit, { elapsed: t.elapsed, estimated: t.estimated });
    return `<div class="${cls}" data-task="${esc(t.id)}" style="left:${b.x}px;top:${b.y}px;width:${BOX.w}px;height:${BOX.h}px" title="${esc(t.name)}">`
      + `<div class="nname">${esc(t.name)}</div>`
      + `<div class="nmeta"><span>${b.i + 1}</span><span>${esc(dur)}</span><span>${Math.round(f.percent)}%</span></div>`
      + `<div class="ndates"><span>${esc(c.date(r.start))}</span><span>${esc(c.date(r.finish))}</span></div>`
      + `<div class="nprog"><i style="width:${Math.max(0, Math.min(100, f.percent))}%"></i></div></div>`;
  });
  return { svg: lines.join(''), html: boxes.join('') };
}

export function networkView() {
  let el, inner, sizer, lay;
  const zoomAt = () => { const z = Number(app.prefs.networkZoom); return NETWORK_ZOOMS.includes(z) ? z : 1; };

  function draw() {
    const c = app.ctx();
    lay = networkLayout(c);
    const z = zoomAt();
    sizer.style.width = `${Math.ceil(lay.width * z)}px`;
    sizer.style.height = `${Math.ceil(lay.height * z)}px`;
    inner.style.width = `${lay.width}px`; inner.style.height = `${lay.height}px`;
    inner.style.transform = `scale(${z})`;
    if (!lay.boxes.length) { inner.innerHTML = ''; el.classList.add('none'); return; }
    el.classList.remove('none');
    const d = drawNetwork(c, lay, { critical: !!app.prefs.critical, selected: app.sel.rows });
    inner.innerHTML = `<svg class="net-svg" width="${lay.width}" height="${lay.height}" viewBox="0 0 ${lay.width} ${lay.height}">${d.svg}</svg>${d.html}`;
  }
  const taskOf = (e) => { const box = e.target.closest('.nbox'); return box ? box.dataset.task : null; };
  function pick(id, e) {
    const sel = app.sel;
    if (e && (e.ctrlKey || e.metaKey)) { if (sel.rows.has(id)) sel.rows.delete(id); else sel.rows.add(id); }
    else sel.rows = new Set([id]);
    sel.active = id; sel.anchor = id;
    for (const box of inner.querySelectorAll('.nbox')) box.classList.toggle('sel', sel.rows.has(box.dataset.task));
    app.status();
  }

  const api = {
    mount(host) {
      inner = h('div', { class: 'net-inner' });
      sizer = h('div', { class: 'net-sizer' }, inner);
      el = h('div', { class: 'network', tabIndex: 0, 'aria-label': 'Network diagram' }, sizer, h('div', { class: 'net-none' }, 'No tasks yet. Add tasks in the Gantt chart and link them to see how the work flows.'));
      host.append(el);
      el.addEventListener('mousedown', (e) => {
        const id = taskOf(e);
        if (!id) { if (e.target === el || e.target === sizer || e.target.closest('.net-svg')) { app.sel.rows = new Set(); app.sel.active = null; draw(); app.status(); } return; }
        if (e.button === 2 && app.sel.rows.has(id)) return;
        pick(id, e);
      });
      el.addEventListener('dblclick', (e) => { if (taskOf(e)) app.run('task-info'); });
      el.addEventListener('contextmenu', (e) => {
        if (!taskOf(e)) return;
        e.preventDefault();
        showMenu({ x: e.clientX, y: e.clientY }, [
          { label: 'Task information…', fn: () => app.run('task-info') },
          { label: 'Links…', fn: () => app.run('task-info', 'predecessors') },
          '-',
          { label: 'Show in the Gantt chart', fn: () => { app.setView('gantt'); app.run('scroll-to-task'); } },
        ]);
      });
      el.addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); api.zoom(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
      el.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
        const at = lay.boxes.find((b) => b.id === app.sel.active) || lay.boxes[0];
        if (!at) return;
        e.preventDefault();
        if (e.key === 'Enter') { if (app.sel.active) app.run('task-info'); return; }
        const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0, dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        let best = null;
        if (!app.sel.active) best = at;
        else if (dy) best = lay.boxes.find((b) => b.layer === at.layer && b.slot === at.slot + dy);
        else {
          // the nearest box in the next column that has one
          const cols = lay.boxes.filter((b) => (dx > 0 ? b.layer > at.layer : b.layer < at.layer));
          const near = cols.length ? (dx > 0 ? Math.min(...cols.map((b) => b.layer)) : Math.max(...cols.map((b) => b.layer))) : null;
          for (const b of cols) if (b.layer === near && (!best || Math.abs(b.slot - at.slot) < Math.abs(best.slot - at.slot))) best = b;
        }
        if (best) { pick(best.id); api.scrollToTask(best.id); }
      });
      draw();
      // open on the first task that is not finished
      const c = app.ctx();
      const next = lay.boxes.filter((b) => c.sched.rows[b.i].actualFinish == null).sort((a, b) => a.layer - b.layer || a.slot - b.slot)[0];
      if (next) el.scrollLeft = Math.max(0, next.x * zoomAt() - 80);
    },
    update() { draw(); },
    destroy() { el.remove(); },
    focus() { el.focus({ preventScroll: true }); },
    zoom(by) {
      const at = NETWORK_ZOOMS.indexOf(zoomAt()), next = Math.max(0, Math.min(NETWORK_ZOOMS.length - 1, at + by));
      if (next === at) return;
      const cx = (el.scrollLeft + el.clientWidth / 2) / zoomAt(), cy = (el.scrollTop + el.clientHeight / 2) / zoomAt();
      app.prefs.networkZoom = NETWORK_ZOOMS[next]; app.savePrefs();
      draw();
      el.scrollLeft = Math.max(0, cx * zoomAt() - el.clientWidth / 2); el.scrollTop = Math.max(0, cy * zoomAt() - el.clientHeight / 2);
      app.status();
    },
    fit() {
      if (!lay || !lay.boxes.length) return;
      const want = Math.min((el.clientWidth - 4) / lay.width, (el.clientHeight - 4) / lay.height);
      let z = NETWORK_ZOOMS[0];
      for (const step of NETWORK_ZOOMS) if (step <= want) z = step;
      app.prefs.networkZoom = z; app.savePrefs();
      draw();
      el.scrollLeft = 0; el.scrollTop = 0;
      app.status();
    },
    scrollToTask(id) {
      const b = lay.boxes.find((x) => x.id === id);
      if (!b) return;
      const z = zoomAt();
      const x = b.x * z, y = b.y * z, w = BOX.w * z, hh = BOX.h * z;
      if (x < el.scrollLeft + 20 || x + w > el.scrollLeft + el.clientWidth - 20) el.scrollLeft = Math.max(0, x - (el.clientWidth - w) / 2);
      if (y < el.scrollTop + 20 || y + hh > el.scrollTop + el.clientHeight - 20) el.scrollTop = Math.max(0, y - (el.clientHeight - hh) / 2);
    },
    zoomLabel: () => `${Math.round(zoomAt() * 100)}%`,
    layout: () => lay,
  };
  return api;
}
