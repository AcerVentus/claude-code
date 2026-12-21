// Search and commands (Ctrl+K): type to find a task, a project or something to do.
import { h } from './ui.js';
import { iconEl } from './icons.js';
import { app } from './app.js';
import { statusPill } from './widgets.js';

const COMMANDS = [
  ['new-task', 'New task', 'plus'], ['new-project', 'New project', 'folder'], ['view-overview', 'Go to Overview', 'home'], ['view-list', 'Go to List', 'list'], ['view-board', 'Go to Board', 'board'],
  ['view-timeline', 'Go to Timeline', 'timeline'], ['view-calendar', 'Go to Calendar', 'calendar'], ['view-sprints', 'Go to Sprints', 'sprint'], ['view-workload', 'Go to Workload', 'people'], ['view-reports', 'Go to Reports', 'chart'],
  ['import', 'Bring in tasks from a file', 'download'], ['export-csv', 'Export as CSV', 'download'], ['export-xlsx', 'Export as an Excel workbook', 'download'], ['export-ics', 'Export as calendar events', 'calendar'], ['export-mspdi', 'Export as Microsoft Project XML', 'download'],
  ['people', 'People', 'people'], ['labels', 'Labels', 'flag'], ['project-settings', 'Project settings', 'gear'], ['settings', 'Workspace settings', 'gear'], ['templates', 'Project templates', 'layers'], ['bin', 'Bin', 'trash'],
  ['print', 'Print', 'print'], ['pdf', 'Save this view as PDF', 'print'], ['theme-light', 'Light theme', 'theme'], ['theme-dark', 'Dark theme', 'theme'], ['theme-system', 'Theme: match this computer', 'theme'],
  ['toggle-sidebar', 'Show or hide the side panel', 'sidebar'], ['open', 'Open a workspace', 'open'], ['save-copy', 'Save a copy of the workspace', 'download'], ['shortcuts', 'Keyboard shortcuts', 'search'], ['about', 'About InSys Tracker', 'target'],
];

export function openPalette(actions) {
  if (document.getElementById('palette')) return;
  if (!app.store) return;
  const idx = app.index;
  let items = [], at = 0;
  const list = h('div', { class: 'pal-list', role: 'listbox' });
  const close = () => { back.remove(); };
  const run = (it) => { close(); it.fn(); };
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (s) => words.every((w) => s.toLowerCase().includes(w));
    const tasks = idx.live.filter((t) => hit(`${idx.key(t)} ${t.title}`)).sort((a, b) => idx.done(a) - idx.done(b) || b.updatedAt.localeCompare(a.updatedAt)).slice(0, words.length ? 12 : 5);
    const projects = app.state.projects.filter((p) => hit(`${p.key} ${p.name}`)).slice(0, 6);
    const people = words.length ? app.state.people.filter((p) => hit(p.name)).slice(0, 4) : [];
    const cmds = COMMANDS.filter(([, label]) => hit(label)).slice(0, words.length ? 8 : 6);
    items = [
      ...tasks.map((t) => ({ group: 'Tasks', el: [h('span', { class: 'key' }, idx.key(t)), h('span', { class: 'grow ell' }, t.title), statusPill(t)], fn: () => app.openTask(t.id) })),
      ...projects.map((p) => ({ group: 'Projects', el: [h('span', { class: 'dot', style: { background: p.colour } }), h('span', { class: 'grow ell' }, p.name), h('small', {}, p.key)], fn: () => app.setScope({ kind: 'project', id: p.id }) })),
      ...people.map((p) => ({ group: 'People', el: [iconEl('user'), h('span', { class: 'grow ell' }, `Tasks of ${p.name}`)], fn: () => { app.scope = { kind: 'all', id: null }; app.filterText = `@"${p.name.toLowerCase()}"`; app.setView('list'); } })),
      ...cmds.map(([id, label, icon]) => ({ group: 'Commands', el: [iconEl(icon), h('span', { class: 'grow' }, label)], fn: () => actions[id]() })),
    ];
    at = Math.min(at, Math.max(0, items.length - 1));
    let group = '';
    list.replaceChildren(...items.flatMap((it, i) => {
      const out = [];
      if (it.group !== group) { group = it.group; out.push(h('div', { class: 'pal-head' }, group)); }
      out.push(h('button', { class: `pal-item${i === at ? ' on' : ''}`, role: 'option', onclick: () => run(it), onmousemove: () => { if (at !== i) { at = i; mark(); } } }, it.el));
      return out;
    }), items.length ? '' : h('div', { class: 'empty' }, 'Nothing matches.'));
  };
  const mark = () => { [...list.querySelectorAll('.pal-item')].forEach((el, i) => { el.classList.toggle('on', i === at); if (i === at) el.scrollIntoView({ block: 'nearest' }); }); };
  const input = h('input', { type: 'text', id: 'paletteInput', placeholder: 'Search tasks, projects and commands', autocomplete: 'off', spellcheck: false, oninput: () => { at = 0; draw(); },
    onkeydown: (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(items.length - 1, at + 1); mark(); } else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - 1); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (items[at]) run(items[at]); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    } });
  const back = h('div', { class: 'backdrop pal-back', id: 'palette', onpointerdown: (e) => { if (e.target === back) close(); } }, h('div', { class: 'palette', role: 'dialog', 'aria-label': 'Search and commands' }, h('div', { class: 'pal-input' }, iconEl('search'), input), list));
  document.getElementById('dialogs').append(back);
  draw();
  input.focus();
}
