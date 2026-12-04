// Tiny DOM helpers. Everything is built with createElement and textContent:
// no HTML strings anywhere, so message content can never become markup.

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [props] class, text, dataset, style (object), on<Event>, or attributes
 * @param {...any} children nodes, strings, arrays; null/false are skipped
 * @returns {HTMLElement}
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key === 'style') for (const [k, v] of Object.entries(value)) el.style.setProperty(k, v);
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, String(value));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Replaces an element's children; like h(), it skips null, undefined and false. */
export function fill(el, ...children) {
  // One replaceChildren call, so nodes that stay keep their state and scroll.
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Stroke icons on a 24x24 grid; each entry is a list of path data strings. */
const ICONS = {
  send: ['M4 12l16-8-6 16-3-7-7-1z'],
  attach: ['M20 11.5l-8.1 8.1a5 5 0 01-7.1-7.1l8.5-8.5a3.3 3.3 0 014.7 4.7l-8.4 8.4a1.7 1.7 0 01-2.4-2.4l7.7-7.7'],
  back: ['M15 5l-7 7 7 7'],
  search: ['M11 18a7 7 0 100-14 7 7 0 000 14z', 'M20 20l-4-4'],
  plus: ['M12 5v14', 'M5 12h14'],
  more: ['M12 6h.01', 'M12 12h.01', 'M12 18h.01'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  checks: ['M2.5 12.5L7 17l9.5-9.5', 'M11.5 16l1 1L22 7.5'],
  clock: ['M12 21a9 9 0 100-18 9 9 0 000 18z', 'M12 7.5V12l3 2'],
  alert: ['M12 3.5l9.5 16.5h-19L12 3.5z', 'M12 10v4.5', 'M12 17.2h.01'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  group: ['M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7z', 'M2.5 20a6.5 6.5 0 0113 0', 'M16 4.3a3.5 3.5 0 010 6.4', 'M18 14.3a6.5 6.5 0 013.5 5.7'],
  person: ['M12 11.5a4 4 0 100-8 4 4 0 000 8z', 'M4.5 20.5a7.5 7.5 0 0115 0'],
  lock: ['M6.5 10.5h11a1.5 1.5 0 011.5 1.5v7a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 015 19v-7a1.5 1.5 0 011.5-1.5z', 'M8 10.5V8a4 4 0 018 0v2.5'],
  reply: ['M10 8L5 12.5l5 4.5', 'M5 12.5h8.5a5.5 5.5 0 015.5 5.5v1'],
  trash: ['M4.5 7h15', 'M9.5 7V4.5h5V7', 'M6.5 7l1 12.5h9l1-12.5', 'M10 10.5v6', 'M14 10.5v6'],
  download: ['M12 4v11', 'M7.5 11L12 15.5 16.5 11', 'M5 19.5h14'],
  settings: ['M4 7h9', 'M17 7h3', 'M15 9.2a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4z', 'M4 17h3', 'M11 17h9', 'M9 19.2a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4z'],
  info: ['M12 21a9 9 0 100-18 9 9 0 000 18z', 'M12 11v5.5', 'M12 7.8h.01'],
  file: ['M7 3.5h6.5L18 8v11a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 016 19V5a1.5 1.5 0 011-1.5z', 'M13.5 3.5V8H18'],
  shield: ['M12 3.5l7 2.5v5.5c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6l7-2.5z', 'M9 12l2.2 2.2L15.2 10'],
  copy: ['M9 9h9.5A1.5 1.5 0 0120 10.5V19a1.5 1.5 0 01-1.5 1.5H10A1.5 1.5 0 018.5 19V9.5', 'M15.5 6V5A1.5 1.5 0 0014 3.5H5.5A1.5 1.5 0 004 5v8.5A1.5 1.5 0 005.5 15h.5'],
  retry: ['M19.5 12a7.5 7.5 0 11-2.6-5.7', 'M19.5 4.5v4h-4'],
  pencil: ['M4.5 19.5l1-4L16 5l3 3L8.5 18.5l-4 1z', 'M14 7l3 3'],
  chat: ['M5.5 5h13A1.5 1.5 0 0120 6.5v8a1.5 1.5 0 01-1.5 1.5H11l-4.5 3.5V16h-1A1.5 1.5 0 014 14.5v-8A1.5 1.5 0 015.5 5z'],
  exit: ['M14 4.5h4A1.5 1.5 0 0119.5 6v12a1.5 1.5 0 01-1.5 1.5h-4', 'M10 8l-4 4 4 4', 'M6 12h9.5'],
  block: ['M12 21a9 9 0 100-18 9 9 0 000 18z', 'M5.8 5.8l12.4 12.4'],
};

/** @param {keyof typeof ICONS} name @param {number} [size] */
export function icon(name, size = 20) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  for (const d of ICONS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** An icon-only button with an accessible name. */
export function iconButton(name, label, onClick, extraClass = '') {
  return h('button', { class: `icon-button ${extraClass}`.trim(), type: 'button', title: label, 'aria-label': label, onclick: onClick }, icon(name));
}

/** A round avatar with initials on a colour derived from the id. */
export function avatar(id, name, size = 'md', group = false) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  const el = h('span', { class: `avatar avatar-${size}`, style: { '--hue': String(hash % 360) }, 'aria-hidden': 'true' });
  if (group) {
    el.append(icon('group', size === 'lg' ? 32 : size === 'sm' ? 16 : 20));
  } else {
    const letters = [...String(name || '?').trim()];
    const words = String(name || '?').trim().split(/\s+/);
    el.textContent = (words.length > 1 ? [...words[0]][0] + [...words[words.length - 1]][0] : letters.slice(0, 2).join('')).toUpperCase();
  }
  return el;
}

/** Shows a short message at the bottom of the screen. */
export function toast(message, kind = 'info') {
  let host = document.getElementById('toasts');
  if (!host) {
    host = h('div', { id: 'toasts', class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(host);
  }
  const el = h('div', { class: `toast toast-${kind}`, text: message });
  host.append(el);
  setTimeout(() => {
    el.classList.add('toast-out');
    setTimeout(() => el.remove(), 300);
  }, 4200);
}

/**
 * Opens a modal dialog.
 * @param {string} title
 * @param {(close: () => void) => Node | Node[]} build returns the dialog body
 * @param {{wide?: boolean, onClose?: () => void}} [options]
 * @returns {() => void} a function that closes the dialog
 */
export function openDialog(title, build, options = {}) {
  const dialog = h('dialog', { class: `dialog${options.wide ? ' dialog-wide' : ''}`, 'aria-label': title });
  const close = () => dialog.close();
  const body = h('div', { class: 'dialog-body' });
  dialog.append(
    h('header', { class: 'dialog-head' }, h('h2', { text: title }), iconButton('close', 'Close', close)),
    body,
  );
  append(body, [build(close)]);
  dialog.addEventListener('close', () => {
    dialog.remove();
    options.onClose?.();
  });
  // Clicking the backdrop (the dialog element itself, outside its content box) closes it.
  dialog.addEventListener('mousedown', (event) => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close();
  });
  document.body.append(dialog);
  dialog.showModal();
  return close;
}

/** Asks the user to confirm something. Resolves to true or false. */
export function confirmDialog(title, message, { confirmLabel = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    openDialog(
      title,
      (close) => [
        h('p', { class: 'dialog-text', text: message }),
        h(
          'div',
          { class: 'dialog-actions' },
          h('button', { class: 'button', type: 'button', onclick: close, text: 'Cancel' }),
          h('button', {
            class: `button ${danger ? 'button-danger' : 'button-primary'}`,
            type: 'button',
            text: confirmLabel,
            onclick: () => {
              answer = true;
              close();
            },
          }),
        ),
      ],
      { onClose: () => resolve(answer) },
    );
  });
}

/** Saves bytes as a file download. The type is forced to a neutral one. */
export function saveFile(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = h('a', { href: url, download: name, class: 'hidden' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
