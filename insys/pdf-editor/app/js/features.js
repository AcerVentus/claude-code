// Dialog-driven features: pictures and signatures, compression, passwords,
// certificate signing, watermarks, page numbers, export, printing, properties.
import { h, toast, busy, dialog, formDialog, confirmBox, alertBox } from './ui.js';
import { native, pickFiles, saveFile, saveMany } from './platform.js';
import { openPdf, renderPage, canvasBytes } from './pdfjs.js';
import * as ops from './pdfops.js';
import { LEVELS, DPI_STEPS, Compressor, settingsOf, keyOf, levelOf } from './compress.js';
import { readDigitalId, createDigitalId, signPdf } from './sign.js';
import { newId } from './overlay.js';

const mb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const dataUrlBytes = (url) => Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));

export function installFeatures(app, { overlay, viewer, structural, buildOutput, stem, lockedNotice, openFile, refresh }) {
  const A = app.actions;
  const store = app.store;

  // ---- pictures ---------------------------------------------------------------------
  async function makeAsset(bytes) {
    const doc = app.doc; // the picture belongs to the document that was on screen when it was chosen
    const kind = ops.imageKind(bytes);
    if (kind !== 'png' && kind !== 'jpg') throw new Error('Only PNG and JPEG pictures can be added.');
    let bmp;
    try { bmp = await createImageBitmap(new Blob([bytes], { type: kind === 'png' ? 'image/png' : 'image/jpeg' })); } catch { throw new Error('This picture could not be read.'); }
    let { width: w, height: hgt } = bmp;
    const k = Math.min(1, 4000 / Math.max(w, hgt));
    if (kind === 'jpg' || k < 1) {
      // Redraw so that camera rotation is applied and very large pictures are scaled down.
      w = Math.round(w * k); hgt = Math.round(hgt * k);
      const c = new OffscreenCanvas(w, hgt);
      c.getContext('2d').drawImage(bmp, 0, 0, w, hgt);
      const blob = await c.convertToBlob(kind === 'jpg' ? { type: 'image/jpeg', quality: 0.92 } : { type: 'image/png' });
      bytes = new Uint8Array(await blob.arrayBuffer());
    }
    bmp.close();
    const id = newId();
    doc.assets.set(id, { id, bytes, url: URL.createObjectURL(new Blob([bytes], { type: kind === 'png' ? 'image/png' : 'image/jpeg' })), w, h: hgt });
    return id;
  }

  app.addImageBytes = async (bytes, opts = {}) => {
    if (app.doc.locked) { lockedNotice(); return; }
    const id = await makeAsset(bytes);
    app.setTool('select');
    overlay.beginPlaceImage(id, opts);
    toast(opts.signature ? 'Click where your signature should go.' : 'Click on the page where the picture should go.');
  };

  A['add-image'] = async () => {
    const files = await pickFiles({ kind: 'image', title: 'Add a picture' });
    if (files.length) await app.addImageBytes(files[0].data);
  };

  // ---- handwritten signatures ------------------------------------------------------------
  function trimCanvas(src) {
    const ctx = src.getContext('2d');
    const { width: W, height: H } = src;
    const data = ctx.getImageData(0, 0, W, H).data;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return null;
    const pad = 6;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(src, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }

  A.signature = async () => {
    if (app.doc.locked) { lockedNotice(); return; }
    let mode = 'draw';
    let saved = store.get('signatures', []);
    let imageUrl = null;
    const pad = h('canvas', { class: 'sigpad', width: 1040, height: 340 });
    const pctx = pad.getContext('2d');
    let drawing = false, last = null, drew = false;
    const pos = (e) => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * (pad.width / r.width), (e.clientY - r.top) * (pad.height / r.height)]; };
    const color = h('select', {}, h('option', { value: '#111111' }, 'Black'), h('option', { value: '#0b3d91' }, 'Blue'));
    pad.addEventListener('pointerdown', (e) => { drawing = true; last = pos(e); pad.setPointerCapture(e.pointerId); pctx.fillStyle = color.value; pctx.beginPath(); pctx.arc(last[0], last[1], 2.2, 0, Math.PI * 2); pctx.fill(); drew = true; });
    pad.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pos(e);
      pctx.strokeStyle = color.value; pctx.lineWidth = 4.4; pctx.lineCap = 'round'; pctx.lineJoin = 'round';
      pctx.beginPath(); pctx.moveTo(last[0], last[1]); pctx.lineTo(p[0], p[1]); pctx.stroke();
      last = p;
    });
    pad.addEventListener('pointerup', () => { drawing = false; });
    const clear = h('button', { onclick: () => { pctx.clearRect(0, 0, pad.width, pad.height); drew = false; } }, 'Clear');

    const typed = h('input', { type: 'text', placeholder: 'Type your name', value: store.get('author', '') });
    const style = h('select', {},
      h('option', { value: '"Snell Roundhand", "Segoe Script", "Lucida Handwriting", "Brush Script MT", cursive' }, 'Handwriting'),
      h('option', { value: '"Brush Script MT", "Segoe Print", "Bradley Hand", cursive' }, 'Brush'),
      h('option', { value: 'Georgia, "Times New Roman", serif' }, 'Formal'));
    const typedPrev = h('div', { class: 'sigprev' });
    const renderTyped = () => {
      const text = typed.value.trim();
      typedPrev.replaceChildren();
      if (!text) return null;
      const c = document.createElement('canvas');
      const font = `italic 110px ${style.value}`;
      const m = c.getContext('2d'); m.font = font;
      c.width = Math.ceil(m.measureText(text).width + 80); c.height = 220;
      const x = c.getContext('2d');
      x.font = font; x.fillStyle = color.value; x.textBaseline = 'middle';
      x.fillText(text, 40, 110);
      const url = trimCanvas(c);
      if (url) typedPrev.append(h('img', { src: url, alt: 'Signature preview' }));
      return url;
    };
    typed.addEventListener('input', renderTyped);
    style.addEventListener('change', renderTyped);
    color.addEventListener('change', renderTyped);

    const imgPrev = h('div', { class: 'sigprev' }, h('span', { style: { color: '#888' } }, 'Choose a photo or scan of your signature'));
    const clean = h('input', { type: 'checkbox', checked: true });
    let imgSource = null;
    const renderImage = async () => {
      if (!imgSource) return;
      const bmp = await createImageBitmap(new Blob([imgSource]));
      const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      const x = c.getContext('2d');
      x.drawImage(bmp, 0, 0, c.width, c.height);
      if (clean.checked) { // make the paper transparent, keep the ink
        const im = x.getImageData(0, 0, c.width, c.height);
        for (let i = 0; i < im.data.length; i += 4) {
          const lum = 0.299 * im.data[i] + 0.587 * im.data[i + 1] + 0.114 * im.data[i + 2];
          im.data[i + 3] = lum > 200 ? 0 : lum > 120 ? Math.round(((200 - lum) / 80) * 255) : 255;
        }
        x.putImageData(im, 0, 0);
      }
      imageUrl = trimCanvas(c);
      imgPrev.replaceChildren(imageUrl ? h('img', { src: imageUrl, alt: 'Signature preview' }) : h('span', {}, 'No signature found in this picture.'));
    };
    clean.addEventListener('change', renderImage);
    const pick = h('button', { onclick: async () => { const f = await pickFiles({ kind: 'image', title: 'Choose a picture of your signature' }); if (f.length) { imgSource = f[0].data; await renderImage(); } } }, 'Choose picture…');

    const panes = {
      draw: h('div', {}, pad, h('div', { class: 'field inline' }, clear, h('span', {}, 'Sign with your mouse, trackpad or finger.'))),
      type: h('div', {}, h('label', { class: 'field' }, h('span', {}, 'Name'), typed), h('label', { class: 'field' }, h('span', {}, 'Style'), style), typedPrev),
      image: h('div', {}, imgPrev, h('div', { class: 'field inline' }, pick, h('label', { class: 'field inline' }, clean, h('span', {}, 'Remove the paper background')))),
    };
    const seg = h('div', { class: 'seg' }, ...Object.entries({ draw: 'Draw', type: 'Type', image: 'Picture' }).map(([k, label]) => h('button', { dataset: { mode: k }, class: k === mode ? 'on' : '', onclick: () => setMode(k) }, label)));
    function setMode(k) {
      mode = k;
      for (const b of seg.children) b.classList.toggle('on', b.dataset.mode === k);
      for (const [name, el] of Object.entries(panes)) el.hidden = name !== k;
      if (k === 'type') renderTyped();
    }
    const err = h('div', { class: 'error' });
    const keep = h('input', { type: 'checkbox', checked: true });
    const savedBox = h('div', { class: 'siglist' });
    let finish = null;
    const drawSaved = () => {
      savedBox.replaceChildren(...saved.map((url, i) => h('div', { class: 'sigitem', title: 'Use this signature', onclick: () => finish({ url, reuse: true }) },
        h('img', { src: url, alt: `Saved signature ${i + 1}` }),
        h('button', { class: 'x', title: 'Forget this signature', onclick: (e) => { e.stopPropagation(); saved = saved.filter((u) => u !== url); store.set('signatures', saved); drawSaved(); } }, '×'))));
      savedHead.hidden = !saved.length;
    };
    const savedHead = h('p', {}, 'Your saved signatures (click one to use it):');
    let chosen = null;
    const result = await dialog({
      title: 'Add your signature', wide: true,
      content: h('div', {}, savedHead, savedBox, seg, panes.draw, panes.type, panes.image,
        h('div', { class: 'field inline' }, h('label', { class: 'field inline' }, h('span', {}, 'Ink'), color), h('label', { class: 'field inline' }, keep, h('span', {}, 'Remember this signature on this computer'))), err),
      buttons: [{ label: 'Cancel', value: false }, {
        label: 'Place on page', value: true, primary: true,
        validate: () => {
          const url = mode === 'draw' ? (drew ? trimCanvas(pad) : null) : mode === 'type' ? renderTyped() : imageUrl;
          if (!url) { err.textContent = mode === 'draw' ? 'Draw your signature first.' : mode === 'type' ? 'Type your name first.' : 'Choose a picture first.'; return false; }
          chosen = { url, reuse: false };
          return true;
        },
      }],
      onOpen: (_box, done) => { finish = (c) => { chosen = c; done(true); }; setMode('draw'); drawSaved(); },
    });
    if (!result || !chosen) return;
    if (!chosen.reuse && keep.checked) { saved = [chosen.url, ...saved.filter((u) => u !== chosen.url)].slice(0, 6); store.set('signatures', saved); }
    await app.addImageBytes(dataUrlBytes(chosen.url), { signature: true, maxW: 190, maxH: 80 });
  };

  // ---- compression -------------------------------------------------------------------------
  A.compress = async () => {
    const d = app.doc;
    if (d.locked) { lockedNotice(); return; }
    overlay.finishEdit();
    const base = await app.baseBytes();
    // One job for the whole dialog: what is worked out to show the expected size is the very
    // document the user gets when they press Compress.
    const job = new Compressor(base, d.password);
    const sizes = new Map(); // settings -> size of the file as it would be saved
    let now = null;          // size of the file if it were saved as it is
    const info = h('p', {}, 'Working out the size of the document…');
    const nowReady = (async () => {
      try { now = !d.dirty && d.savedBytes ? d.savedBytes.length : (await buildOutput({ quiet: true })).length; } catch (err) { console.error(err); now = base.length; }
      info.textContent = `The document is ${mb(now)} now. Most of the saving comes from making pictures smaller, so documents that are mostly text shrink less.`;
      return now;
    })();
    /** What the saved file would weigh with this result in place of the document. */
    const savedSize = async (res) => {
      await nowReady;
      if (res.bytes.length >= res.before * 0.98) return now; // nothing would be changed
      return (await buildOutput({ from: res.bytes, quiet: true })).length;
    };

    // ---- the choices
    const levels = { ...LEVELS, custom: { label: 'Custom', desc: 'Your own settings, below.' } };
    const radios = Object.entries(levels).map(([value, l]) => h('label', { class: 'radio' },
      h('input', { type: 'radio', name: 'level', value, checked: value === 'balanced' }),
      h('span', {}, h('b', {}, l.label), h('small', {}, l.desc))));
    const quality = h('input', { type: 'range', name: 'quality', min: 10, max: 95, step: 1, 'aria-label': 'Picture quality' });
    const qualityOut = h('output', {}, '');
    const hint = { 300: 'for printing', 150: 'for screens and email', 72: 'smallest' };
    const keepSize = h('option', { value: '0' }, 'Keep every picture at its size');
    const dpi = h('select', { name: 'dpi', 'aria-label': 'Picture resolution' }, keepSize,
      DPI_STEPS.map((v) => h('option', { value: String(v) }, `${v} dots per inch${hint[v] ? ` (${hint[v]})` : ''}`)));
    const grey = h('input', { type: 'checkbox', name: 'grey' });
    const pages = h('input', { type: 'checkbox', name: 'pages' });
    const tune = h('div', { class: 'tune' },
      h('span', { class: 'name' }, 'Picture quality'), quality, qualityOut,
      h('span', { class: 'name' }, 'Picture resolution'), dpi,
      h('label', { class: 'tick' }, grey, h('span', {}, 'Turn colour pictures grey')),
      h('label', { class: 'tick' }, pages, h('span', {}, 'Turn every page into a picture', h('small', {}, 'Smallest for scans. Text can then no longer be selected or searched, and forms and links stop working.'))));
    const big = h('b', {}, 'Working it out…');
    const note = h('small', {}, '');
    const est = h('div', { class: 'estimate', role: 'status', dataset: { state: 'working' } }, h('span', {}, 'Expected size'), big, note);

    const read = () => settingsOf({ quality: Number(quality.value) / 100, dpi: Number(dpi.value), grey: grey.checked, pages: pages.checked });
    const put = (v) => {
      const s2 = settingsOf(v);
      quality.value = String(Math.round(s2.quality * 100));
      dpi.value = String(s2.dpi);
      grey.checked = s2.grey;
      pages.checked = s2.pages;
    };
    const tidy = () => {
      // a page that becomes a picture has no size of its own to keep
      keepSize.disabled = keepSize.hidden = pages.checked;
      if (pages.checked && dpi.value === '0') dpi.value = '110';
      qualityOut.textContent = `${quality.value}%`;
    };

    // ---- the expected size, worked out again whenever a choice changes
    let turn = 0, timer = null;
    const show = (state, main, small, bytes = null) => {
      est.dataset.state = state;
      if (bytes == null) delete est.dataset.bytes; else est.dataset.bytes = String(bytes);
      big.textContent = main;
      note.textContent = small;
    };
    const showDone = (size) => {
      if (size >= now) show('same', mb(now), 'No smaller than now. This setting would change nothing.', now);
      else show('done', mb(size), `${Math.min(99, Math.max(1, Math.round((1 - size / now) * 100)))}% smaller than now`, size);
    };
    const estimate = () => {
      const mine = ++turn;
      const s2 = read();
      const key = keyOf(s2);
      clearTimeout(timer);
      if (sizes.has(key)) { showDone(sizes.get(key)); return; }
      show('working', 'Working it out…', '');
      timer = setTimeout(async () => {
        try {
          const res = await job.result(s2, {
            alive: () => mine === turn,
            onProgress: (p) => {
              if (mine !== turn || !Number.isFinite(p.expected)) return;
              const guess = Math.max(1024, p.expected + (now == null ? 0 : now - base.length));
              show('working', `about ${mb(guess)}`, `Working it out… ${p.done} of ${p.total} ${s2.pages ? 'pages' : 'pictures'}`);
            },
          });
          if (!res) return;
          const size = await savedSize(res);
          sizes.set(key, size);
          if (mine === turn) showDone(size);
        } catch (err) {
          if (mine !== turn) return; // given up on: the dialog was closed, or the choice changed
          console.error(err);
          show('failed', 'Could not be worked out', 'Compress can still be tried.');
        }
      }, 350);
    };
    const body = h('div', { class: 'compress' }, info, h('div', { class: 'levels' }, radios), tune, est);
    body.addEventListener('input', (e) => {
      if (e.target.name === 'level') { if (e.target.value !== 'custom') put(LEVELS[e.target.value]); } else {
        tidy();
        const name = levelOf(read());
        for (const r of radios) { const input = r.querySelector('input'); input.checked = input.value === name; }
      }
      tidy();
      estimate();
    });
    put(LEVELS.balanced);
    tidy();
    estimate();

    const go = await dialog({
      title: 'Compress this PDF', content: body, buttons: [{ label: 'Cancel', value: false }, { label: 'Compress', value: true, primary: true }],
      // the keyboard starts on the level that is chosen, not on the first in the list
      onOpen: (box) => { const on = box.querySelector('input[name="level"]:checked'); if (on) on.focus(); },
    });
    clearTimeout(timer);
    if (!go) { turn++; job.close(); return; }
    const chosen = read();
    let res = null;
    try {
      const ok = await structural('Compressing…', async (bytes, pw, progress) => {
        const run = bytes === base ? job : new Compressor(bytes, pw);
        try { res = await run.result(chosen, { onProgress: (p) => progress(p.text) }); } finally { if (run !== job) run.close(); }
        return res.bytes.length < res.before * 0.98 ? { bytes: res.bytes } : null;
      });
      if (!ok || !res) return;
      if (res.bytes.length >= res.before * 0.98) { toast('This PDF is already about as small as this setting can make it. Nothing was changed.', { ms: 7000 }); return; }
      await nowReady;
      let after = sizes.get(keyOf(chosen));
      if (after == null) { try { after = (await buildOutput({ quiet: true })).length; } catch (err) { console.error(err); after = res.bytes.length; } }
      const pct = Math.min(99, Math.round((1 - after / now) * 100));
      toast(`${pct > 0 ? `Made ${pct}% smaller` : 'Made smaller'}: ${mb(now)} down to ${mb(after)}. Save to keep it, or Undo to go back.`, { ms: 9000 });
    } finally { job.close(); }
  };

  // ---- password protection --------------------------------------------------------------------
  A.protect = async () => {
    const d = app.doc;
    if (d.locked) { lockedNotice(); return; }
    const has = !!d.security;
    const v = await formDialog({
      title: has ? 'Password protection' : 'Protect with a password',
      fields: [
        { type: 'info', text: has ? 'This document is protected. Enter a new password to change it, or remove the protection.' : 'Anyone opening the saved file will need this password. There is no way to recover a forgotten password, so keep it somewhere safe.' },
        ...(has ? [{ name: 'mode', type: 'radio', value: 'change', options: [{ value: 'change', label: 'Change the password' }, { value: 'remove', label: 'Remove the password', desc: 'The saved file will open without a password.' }] }] : []),
        { name: 'p1', label: 'Password', type: 'password' },
        { name: 'p2', label: 'Type it again', type: 'password' },
      ],
      okLabel: 'Apply',
      validate: (x) => {
        if (x.mode === 'remove') return null;
        if (!x.p1) return 'Enter a password.';
        if (x.p1.length < 6) return 'Use at least 6 characters.';
        if (x.p1 !== x.p2) return 'The two passwords are not the same.';
        return null;
      },
    });
    if (!v) return;
    app.commit('Password', () => { d.security = v.mode === 'remove' ? null : { userPassword: v.p1 }; });
    toast(v.mode === 'remove' ? 'Password removed. Save the document to apply this.' : 'Password set. It takes effect when you save.');
  };

  // ---- certificate signatures --------------------------------------------------------------------
  async function newDigitalId() {
    const v = await formDialog({
      title: 'Create a digital ID',
      fields: [
        { type: 'info', text: 'A digital ID is a file that proves a signature is yours. This one is "self-signed": people you send documents to will see your name, and their PDF reader will say it cannot confirm who you are until they choose to trust your ID.' },
        { name: 'name', label: 'Your full name', value: store.get('author', '') },
        { name: 'email', label: 'Email (optional)' },
        { name: 'organisation', label: 'Organisation (optional)' },
        { name: 'p1', label: 'Password for the digital ID file', type: 'password' },
        { name: 'p2', label: 'Type it again', type: 'password' },
      ],
      okLabel: 'Create and save…',
      validate: (x) => (!x.name.trim() ? 'Enter your name.' : x.p1.length < 6 ? 'Use a password of at least 6 characters.' : x.p1 !== x.p2 ? 'The two passwords are not the same.' : null),
    });
    if (!v) return null;
    const bytes = await busy('Creating your digital ID…', () => createDigitalId({ name: v.name.trim(), email: v.email.trim(), organisation: v.organisation.trim(), password: v.p1 }));
    const saved = await saveFile({ data: bytes, defaultName: `${v.name.trim().replace(/[^\w -]+/g, '') || 'my'} digital ID.p12`, kind: 'cert', title: 'Save your digital ID' });
    if (!saved) return null;
    toast('Digital ID saved. Keep this file and its password safe: anyone with both can sign as you.', { ms: 9000 });
    return { bytes, name: saved.name, password: v.p1 };
  }

  A['sign-cert'] = async () => {
    const d = app.doc;
    if (d.locked) { lockedNotice(); return; }
    if (d.security) { await alertBox('Remove the password first', 'A document cannot be both password-protected and signed with a certificate in this version. Remove the password (Tools, then Password), then sign.'); return; }
    let idFile = null;
    const fileLabel = h('span', {}, 'No file chosen');
    const pw = h('input', { type: 'password', autocomplete: 'off' });
    const reason = h('input', { type: 'text', placeholder: 'For example: I approve this document' });
    const place = h('input', { type: 'text' });
    const visible = h('input', { type: 'checkbox', checked: true });
    const err = h('div', { class: 'error' });
    const choose = h('button', { onclick: async () => { const f = await pickFiles({ kind: 'cert', title: 'Choose your digital ID' }); if (f.length) { idFile = f[0]; fileLabel.textContent = f[0].name; err.textContent = ''; } } }, 'Choose file…');
    const create = h('button', { onclick: async () => { const made = await newDigitalId(); if (made) { idFile = { data: made.bytes, name: made.name }; fileLabel.textContent = made.name; pw.value = made.password; err.textContent = ''; } } }, 'Create a new one…');
    let id = null;
    const ok = await dialog({
      title: 'Sign with a certificate', wide: true,
      content: h('div', {},
        h('p', {}, 'This adds a digital signature that other PDF readers can check. It shows who signed and proves the file has not been changed since. The signed document is saved as a new file.'),
        h('div', { class: 'field' }, h('span', {}, 'Digital ID (.p12 or .pfx file)'), h('div', { class: 'field inline' }, choose, create, fileLabel)),
        h('label', { class: 'field' }, h('span', {}, 'Password of the digital ID'), pw),
        h('label', { class: 'field' }, h('span', {}, 'Reason (optional)'), reason),
        h('label', { class: 'field' }, h('span', {}, 'Place (optional)'), place),
        h('label', { class: 'field inline' }, visible, h('span', { style: { color: 'var(--text)' } }, 'Show the signature on a page (you choose where next)')),
        err),
      buttons: [{ label: 'Cancel', value: false }, {
        label: 'Continue', value: true, primary: true,
        validate: () => {
          if (!idFile) { err.textContent = 'Choose your digital ID file, or create a new one.'; return false; }
          try { id = readDigitalId(idFile.data, pw.value); } catch (e) { err.textContent = e.message; return false; }
          if (id.expired) { err.textContent = `This digital ID expired on ${id.expires.toLocaleDateString()}.`; return false; }
          return true;
        },
      }],
    });
    if (!ok || !id) return;
    let where = null;
    if (visible.checked) {
      app.setTool('select');
      toast('Drag a box on the page where the signature should appear. Press Esc to cancel.', { ms: 8000 });
      where = await overlay.requestRect();
      if (!where) return;
    }
    let result = null, signed = null;
    try {
      await busy('Signing…', async () => {
        const out = await buildOutput({ security: null });
        signed = await signPdf(out, id, { reason: reason.value.trim(), location: place.value.trim(), where });
      });
      result = await saveFile({ data: signed, defaultName: `${stem()}-signed.pdf`, kind: 'pdf', recent: true, title: 'Save the signed document' });
    } catch (e) {
      console.error(e);
      toast(`Signing failed: ${app.friendly(e)}`, { error: true });
      return;
    }
    if (!result) return;
    d.dirty = false;
    await openFile({ name: result.name, path: result.path, data: signed });
    toast(`Signed by ${id.name} and saved.${id.selfSigned ? ' Because this is a self-signed ID, other readers will show the signature as valid but from an unverified signer.' : ''}`, { ms: 10000 });
  };

  // ---- watermark, page numbers, forms ------------------------------------------------------------
  A.watermark = async () => {
    if (app.doc.locked) { lockedNotice(); return; }
    const v = await formDialog({
      title: 'Add a watermark',
      fields: [
        { name: 'text', label: 'Text', value: store.get('watermark', 'CONFIDENTIAL') },
        { name: 'color', label: 'Colour', type: 'select', value: '#c00000', options: [{ value: '#c00000', label: 'Red' }, { value: '#555555', label: 'Grey' }, { value: '#0b3d91', label: 'Blue' }] },
        { name: 'opacity', label: 'Strength', type: 'select', value: '0.25', options: [{ value: '0.12', label: 'Faint' }, { value: '0.25', label: 'Normal' }, { value: '0.45', label: 'Strong' }] },
        { name: 'diagonal', label: 'Diagonal, across the page', type: 'checkbox', value: true },
      ],
      okLabel: 'Add to every page',
      validate: (x) => (!x.text.trim() ? 'Enter the watermark text.' : x.text.length > 60 ? 'Use 60 characters or fewer.' : null),
    });
    if (!v) return;
    store.set('watermark', v.text.trim());
    await structural('Adding the watermark…', async (bytes, pw) => ({ bytes: await ops.addWatermark(bytes, pw, { text: v.text.trim(), color: v.color, opacity: Number(v.opacity), diagonal: v.diagonal }) }));
  };

  A['page-numbers'] = async () => {
    if (app.doc.locked) { lockedNotice(); return; }
    const v = await formDialog({
      title: 'Add page numbers',
      fields: [
        { name: 'position', label: 'Where', type: 'select', value: 'bottom-center', options: [['bottom-center', 'Bottom, centre'], ['bottom-right', 'Bottom, right'], ['bottom-left', 'Bottom, left'], ['top-center', 'Top, centre'], ['top-right', 'Top, right'], ['top-left', 'Top, left']].map(([value, label]) => ({ value, label })) },
        { name: 'format', label: 'Style', type: 'select', value: '{n}', options: [['{n}', '1, 2, 3'], ['Page {n}', 'Page 1'], ['{n} / {total}', '1 / 12'], ['Page {n} of {total}', 'Page 1 of 12']].map(([value, label]) => ({ value, label })) },
        { name: 'start', label: 'Start counting at', type: 'number', value: 1, min: 1 },
        { name: 'skipFirst', label: 'No number on the first page (a cover)', type: 'checkbox', value: false },
      ],
      okLabel: 'Add',
      validate: (x) => (!(x.start >= 1) ? 'Start at 1 or higher.' : null),
    });
    if (!v) return;
    await structural('Adding page numbers…', async (bytes, pw) => ({ bytes: await ops.addPageNumbers(bytes, pw, { ...v, start: Math.floor(v.start) }) }));
  };

  A['flatten-forms'] = async () => {
    const d = app.doc;
    if (d.locked) { lockedNotice(); return; }
    const meta = await d.pdf.getMetadata().catch(() => null);
    if (!meta || !meta.info || !meta.info.IsAcroFormPresent) { toast('This document has no form fields.'); return; }
    if (!(await confirmBox('Flatten form fields', 'What is filled in becomes ordinary page content and can no longer be changed as a form. Continue?', 'Flatten'))) return;
    let none = false;
    await structural('Flattening the form…', async (bytes, pw) => {
      const out = await ops.flattenForms(bytes, pw);
      none = !out;
      return out ? { bytes: out } : null;
    });
    if (none) toast('This document has no form fields.');
  };

  // ---- making edits permanent ----------------------------------------------------------------------------
  /**
   * What is added to a document stays editable from one save to the next, on any computer with
   * this app. This is how the user ends that on purpose: the items become ordinary page content.
   */
  A['flatten-edits'] = async () => {
    const d = app.doc;
    if (d.locked) { lockedNotice(); return; }
    overlay.finishEdit();
    const fixed = (o) => !ops.isComment(o.type) && o.type !== 'redact';
    const count = d.objs.reduce((n, l) => n + l.filter(fixed).length, 0);
    if (!count) { toast('There is nothing to make permanent: no text, shapes or pictures have been added to this document.'); return; }
    const what = count === 1 ? 'The item you added to this document becomes' : `The ${count} items you added to this document (text, shapes, pictures, whiteout) become`;
    if (!(await confirmBox('Make edits permanent', `${what} ordinary page content. Nothing will look different, but they can no longer be selected, moved or changed, in this app or any other copy of it. Comments stay comments. You can undo this until you close the document.`, 'Make permanent'))) return;
    const ok = await structural('Making edits permanent…', async (bytes, pw) => {
      const lists = d.objs.map((l) => l.filter(fixed));
      const go = async (plain) => {
        const doc = await ops.load(bytes, pw);
        const report = await ops.applyObjects(doc, lists, d.assets, { flatten: true, plain });
        if (report.skipped.length) throw new Error(`${report.skipped.length === 1 ? 'One item' : `${report.skipped.length} items`} on page ${[...new Set(report.skipped.map((x) => x.page))].join(', ')} could not be written into the page, so nothing was changed.`);
        return ops.save(doc);
      };
      let out;
      try { out = await go(false); } catch (err) {
        if (/nothing was changed/.test(String(err && err.message))) throw err;
        console.error('Writing with font files failed; writing that text as pictures instead.', err);
        out = await go(true);
      }
      return { bytes: out, objs: d.objs.map((l) => l.filter((o) => !fixed(o))) };
    });
    if (ok) toast(count === 1 ? 'The item is now part of its page.' : `${count} items are now part of their pages.`);
  };

  // ---- pages to new files ------------------------------------------------------------------------------
  /** Save the given pages (zero-based, in order) as a new PDF, with the edits made to them. */
  async function extractTo(order) {
    const d = app.doc;
    let out = null;
    await busy('Extracting pages…', async () => {
      const full = await buildOutput({ security: null });
      out = await ops.reorderPages(full, null, order);
      if (d.security) out = await ops.protect(out, d.security);
    });
    const name = `${stem()}-pages-${ops.formatRanges(order).replace(/[^\d-]+/g, '_')}.pdf`;
    const res = await saveFile({ data: out, defaultName: name, kind: 'pdf', title: 'Save the extracted pages' });
    if (res) toast(`Saved ${order.length === 1 ? '1 page' : `${order.length} pages`} to a new PDF.`, native && res.path ? { action: { label: 'Show in folder', fn: () => native.showInFolder(res.path) } } : {});
  }

  /** The page on screen, or the pages picked in the thumbnails, straight to a new PDF. */
  A['extract-selected'] = () => extractTo(app.targetPages());

  /** Pages typed as a range, such as 1-3, 5. */
  A['extract-pages'] = async () => {
    const n = app.doc.pdf.numPages;
    const v = await formDialog({
      title: 'Extract a range of pages to a new PDF',
      fields: [
        { name: 'pages', label: `Pages to extract (1 to ${n}), for example 1-3, 5`, value: ops.formatRanges(app.targetPages()) },
        { type: 'info', text: 'The open document is not changed.' },
      ],
      okLabel: 'Extract…',
      validate: (x) => (ops.parseRanges(x.pages, n) ? null : `Enter page numbers between 1 and ${n}, such as 1-3, 5.`),
    });
    if (!v) return;
    await extractTo(ops.parseRanges(v.pages, n));
  };

  A.split = async () => {
    const d = app.doc;
    const n = d.pdf.numPages;
    if (n < 2) { toast('This document has only one page.'); return; }
    const half = Math.ceil(n / 2);
    const v = await formDialog({
      title: 'Split the document',
      fields: [
        { type: 'info', text: `This saves the ${n} pages as several smaller PDFs in a folder you choose. The open document is not changed.` },
        { name: 'mode', type: 'radio', value: 'size', options: [
          { value: 'size', label: 'The same number of pages in each file', desc: 'For example every page on its own, or every 10 pages.' },
          { value: 'ranges', label: 'At the page ranges I give', desc: 'Each range becomes one file. Pages you leave out are not saved.' },
        ] },
        { name: 'size', label: 'Pages in each file', type: 'number', value: 1, min: 1, max: n - 1, show: (x) => x.mode === 'size' },
        { name: 'ranges', label: `Page ranges (1 to ${n}), one file each, for example 1-${half}, ${half + 1}-${n}`, value: `1-${half}, ${half + 1}-${n}`, show: (x) => x.mode === 'ranges' },
      ],
      okLabel: 'Split…',
      validate: (x) => {
        if (x.mode === 'ranges') return ops.parseGroups(x.ranges, n) ? null : `Enter page ranges between 1 and ${n} with commas between them, such as 1-${half}, ${half + 1}-${n}.`;
        return !(x.size >= 1 && x.size < n) ? `Enter a number from 1 to ${n - 1}.` : null;
      },
    });
    if (!v) return;
    let groups = [];
    let names = [];
    if (v.mode === 'ranges') {
      groups = ops.parseGroups(v.ranges, n);
      // each file is named after its pages; the same range asked for twice gets a number after it
      const seen = new Map();
      names = groups.map((g) => {
        const base = `${stem()}-pages-${ops.formatRanges(g).replace(/[^\d-]+/g, '_')}`;
        const k = (seen.get(base) || 0) + 1;
        seen.set(base, k);
        return `${base}${k > 1 ? `-${k}` : ''}.pdf`;
      });
    } else {
      const size = Math.floor(v.size);
      for (let i = 0; i < n; i += size) groups.push(Array.from({ length: Math.min(size, n - i) }, (_, k) => i + k));
      const width = String(groups.length).length;
      names = groups.map((_, i) => `${stem()}-part${String(i + 1).padStart(width, '0')}.pdf`);
    }
    let files = [];
    await busy('Splitting…', async () => {
      const full = await buildOutput({ security: null });
      const parts = await ops.splitDoc(full, null, groups);
      for (let i = 0; i < parts.length; i++) {
        const data = d.security ? await ops.protect(parts[i], d.security) : parts[i];
        files.push({ name: names[i], data });
      }
    });
    const res = await saveMany(files, { title: 'Choose a folder for the split files' });
    if (res) toast(files.length === 1 ? 'Saved 1 file.' : `Saved ${files.length} files.`, native && res.first ? { action: { label: 'Show in folder', fn: () => native.showInFolder(res.first) } } : {});
  };

  A['images-to-pdf'] = async () => {
    const files = await pickFiles({ kind: 'image', multi: true, title: 'Choose pictures to turn into a PDF' });
    if (!files.length) return;
    let bytes = null;
    try { await busy('Creating the PDF…', async () => { bytes = await ops.createFromSources(files); }); } catch (e) { toast(app.friendly(e), { error: true }); return; }
    if (await openFile({ name: 'Untitled.pdf', path: null, data: bytes })) { app.doc.dirty = true; app.doc.savedBytes = null; refresh(); }
  };

  // ---- export ------------------------------------------------------------------------------------------
  A['export-images'] = async () => {
    const d = app.doc;
    const n = d.pdf.numPages;
    const v = await formDialog({
      title: 'Export pages as images',
      fields: [
        { name: 'pages', label: `Pages (1 to ${n})`, value: app.selPages.size ? ops.formatRanges(app.targetPages()) : `1-${n}` },
        { name: 'format', label: 'Format', type: 'select', value: 'png', options: [{ value: 'png', label: 'PNG (sharp, larger files)' }, { value: 'jpg', label: 'JPEG (smaller files)' }] },
        { name: 'dpi', label: 'Quality', type: 'select', value: '150', options: [{ value: '96', label: 'Screen (96 dpi)' }, { value: '150', label: 'Good (150 dpi)' }, { value: '300', label: 'Print (300 dpi)' }] },
      ],
      okLabel: 'Export…',
      validate: (x) => (ops.parseRanges(x.pages, n) ? null : `Enter page numbers between 1 and ${n}.`),
    });
    if (!v) return;
    const pages = ops.parseRanges(v.pages, n);
    const files = [];
    await busy('Exporting…', async (progress) => {
      const out = await buildOutput({ security: null });
      const { pdf } = await openPdf(out, {});
      try {
        for (let i = 0; i < pages.length; i++) {
          progress(`Exporting page ${i + 1} of ${pages.length}…`);
          const canvas = await renderPage(pdf, pages[i] + 1, Number(v.dpi) / 72);
          files.push({ name: `${stem()}-page${String(pages[i] + 1).padStart(String(n).length, '0')}.${v.format}`, data: await canvasBytes(canvas, v.format === 'png' ? 'image/png' : 'image/jpeg', 0.9) });
          canvas.width = canvas.height = 0;
        }
      } finally { await pdf.loadingTask.destroy(); }
    });
    const res = await saveMany(files, { title: 'Choose a folder for the images' });
    if (res) toast(`Saved ${files.length === 1 ? '1 image' : `${files.length} images`}.`, native && res.first ? { action: { label: 'Show in folder', fn: () => native.showInFolder(res.first) } } : {});
  };

  async function extractText(pdf) {
    const parts = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const tc = await page.getTextContent();
      let text = '';
      for (const it of tc.items) { text += it.str || ''; if (it.hasEOL) text += '\n'; }
      parts.push(text.trimEnd());
    }
    return parts;
  }
  app.extractText = extractText;

  A['export-text'] = async () => {
    let text = '';
    await busy('Reading the text…', async () => { text = (await extractText(app.doc.pdf)).map((t, i) => `--- Page ${i + 1} ---\n${t}`).join('\n\n'); });
    if (!text.replace(/--- Page \d+ ---/g, '').trim()) { toast('No text was found. This may be a scanned document, which holds pictures of text rather than text.', { ms: 8000 }); return; }
    const res = await saveFile({ data: new TextEncoder().encode(text), defaultName: `${stem()}.txt`, kind: 'text', title: 'Save the text' });
    if (res) toast('Text saved.');
  };

  // ---- printing ----------------------------------------------------------------------------------------
  A.print = async () => {
    const d = app.doc;
    const n = d.pdf.numPages;
    if (n > 150 && !(await confirmBox('Print a long document', `Preparing ${n} pages for printing can take a while and uses a lot of memory. Continue?`, 'Continue'))) return;
    const area = document.getElementById('printArea');
    const urls = [];
    let first = null;
    try {
      await busy('Preparing to print…', async (progress) => {
        const out = await buildOutput({ security: null });
        const { pdf } = await openPdf(out, {});
        try {
          for (let i = 1; i <= pdf.numPages; i++) {
            progress(`Preparing page ${i} of ${pdf.numPages}…`);
            const page = await pdf.getPage(i);
            const vp = page.getViewport({ scale: 1 });
            first = first || vp;
            const canvas = await renderPage(pdf, i, 150 / 72);
            const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
            urls.push(URL.createObjectURL(blob));
            canvas.width = canvas.height = 0;
          }
        } finally { await pdf.loadingTask.destroy(); }
        const imgs = urls.map((u) => h('img', { src: u, alt: '' }));
        area.replaceChildren(h('style', {}, `@page { size: ${first.width}pt ${first.height}pt; margin: 0; }`), ...imgs);
        await Promise.all(imgs.map((im) => im.decode().catch(() => {})));
      });
      const done = () => { area.replaceChildren(); urls.forEach((u) => URL.revokeObjectURL(u)); };
      window.addEventListener('afterprint', done, { once: true });
      window.print();
    } catch (e) {
      console.error(e);
      area.replaceChildren();
      toast(`Could not print: ${app.friendly(e)}`, { error: true });
    }
  };

  // ---- properties and about -------------------------------------------------------------------------------
  A.properties = async () => {
    const d = app.doc;
    const meta = await d.pdf.getMetadata().catch(() => ({ info: {} }));
    const info = meta.info || {};
    const page = await d.pdf.getPage(viewer.currentPageNumber);
    const vp = page.getViewport({ scale: 1 });
    const mm = (pt) => Math.round((pt / 72) * 25.4);
    const date = (s) => { const m = /^D:(\d{4})(\d\d)(\d\d)(\d\d)?(\d\d)?/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)).toLocaleString() : ''; };
    const rows = [
      ['File', d.name], ['Size', mb(d.bytes.length)], ['Pages', String(d.pdf.numPages)],
      ['Page size', `${mm(vp.width)} × ${mm(vp.height)} mm (page ${viewer.currentPageNumber})`],
      ['PDF version', info.PDFFormatVersion || ''], ['Made with', [info.Creator, info.Producer].filter(Boolean).join(' / ')],
      ['Created', date(info.CreationDate)], ['Changed', date(info.ModDate)],
      ['Protection', d.security ? 'Password needed to open' : d.locked ? 'Locked against changes by its author' : 'None'],
    ].filter((r) => r[1]);
    const table = h('table', { class: 'kv' }, rows.map(([k, val]) => h('tr', {}, h('td', {}, k), h('td', {}, val))));
    const mk = (label, value) => { const input = h('input', { type: 'text', disabled: d.locked }); input.value = value || ''; return { input, row: h('label', { class: 'field' }, h('span', {}, label), input) }; };
    const f = { title: mk('Title', info.Title), author: mk('Author', info.Author), subject: mk('Subject', info.Subject), keywords: mk('Keywords', info.Keywords) };
    const ok = await dialog({
      title: 'Document properties', wide: true,
      content: h('div', {}, table, Object.values(f).map((x) => x.row)),
      buttons: d.locked ? [{ label: 'Close', value: false, primary: true }] : [{ label: 'Close', value: false }, { label: 'Save changes', value: true, primary: true }],
    });
    if (!ok) return;
    const next = Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x.input.value.trim()]));
    const prev = { title: info.Title || '', author: info.Author || '', subject: info.Subject || '', keywords: info.Keywords || '' };
    if (Object.keys(next).every((k) => next[k] === prev[k])) return;
    await structural('Updating…', async (bytes, pw) => ({ bytes: await ops.setMetadata(bytes, pw, next) }));
  };

  A.about = () => dialog({
    title: 'About InSys PDF Editor',
    content: h('div', {},
      h('p', {}, `Version ${app.version}. Part of the InSys suite.`),
      h('p', {}, 'Your documents are opened, changed and saved on this computer only. This app does not send them anywhere and does not need the internet.'),
      h('p', {}, 'Built with PDF.js (Mozilla, Apache 2.0 licence), pdf-lib (MIT licence), node-forge (BSD licence) and Electron (MIT licence).')),
  });
}
