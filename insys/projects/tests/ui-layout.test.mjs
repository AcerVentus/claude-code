// The window at every size: the bar across the top is one row whatever the width (tools that do not
// fit are under "More tools", never on a second row and never off the edge), the tools at the left
// are one column whatever the height, nothing scrolls the window itself, dialogs stay inside it,
// and the dark theme reaches every view.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, state, tasks, view, pick, ok, dialogOpen, dialogGone, selectRows } from './helpers-ui.mjs';

let s, page;
after(async () => { await s?.close(); });
async function open(width, height, opts = {}) {
  await s?.close();
  s = await launch({ width, height, fixed: '2026-03-09', ...opts });
  page = s.page;
}
const size = async (width, height) => { await page.setViewportSize({ width, height }); await drawn(page); await drawn(page); };
const VIEWS = ['gantt', 'tracking', 'network', 'task-usage', 'resources', 'resource-usage', 'graph', 'reports'];

/** What the bar and the rail look like right now. */
const look = () => page.evaluate(() => {
  const bar = document.getElementById('mainbar'), more = document.getElementById('barMore'), tray = bar.querySelector('.ix-tray');
  const rail = document.getElementById('rail'), railMore = document.getElementById('railMore');
  const name = (e) => e.id || e.dataset.action || e.dataset.view || e.className;
  const shown = (e) => !e.hidden && e.getBoundingClientRect().width > 0;
  const edge = innerWidth + 0.5;
  const inRow = [...bar.children].filter((e) => e !== more && e !== tray && shown(e));
  const tops = new Set(inRow.filter((e) => !e.classList.contains('sep')).map((e) => { const b = e.getBoundingClientRect(); return Math.round(b.top + b.height / 2); }));
  const tools = [...rail.querySelectorAll('.tool')].filter(shown);
  return {
    more: shown(more), open: !tray.hidden,
    inRow: inRow.filter((e) => !e.classList.contains('sep')).map(name), away: [...tray.children].filter((e) => !e.classList.contains('sep') && !e.hidden).map(name),
    cut: [...inRow, ...(shown(more) ? [more] : [])].filter((e) => { const b = e.getBoundingClientRect(); return b.left < -0.5 || b.right > edge; }).map(name),
    lines: tops.size, bar: bar.offsetHeight, barScroll: bar.scrollWidth - bar.clientWidth,
    rail: { width: rail.offsetWidth, tight: rail.classList.contains('tight'), more: shown(railMore), lit: railMore.classList.contains('active'),
      columns: new Set(tools.map((e) => Math.round(e.getBoundingClientRect().left))).size, shown: tools.filter((e) => e !== railMore).map(name), hidden: [...rail.querySelectorAll('.tool[hidden]:not(.more)')].map(name),
      cut: tools.filter((e) => { const b = e.getBoundingClientRect(), r = rail.getBoundingClientRect(); return b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5 || b.bottom > innerHeight + 0.5; }).map(name), scroll: rail.scrollHeight - rail.clientHeight },
    page: { x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight },
    stage: document.getElementById('view').getBoundingClientRect().toJSON(), status: document.querySelector('.ix-status').getBoundingClientRect().bottom,
  };
});

test('on a wide window every tool is in the bar and every tool of the rail is on show', async () => {
  await open(1440, 900);
  for (const v of VIEWS) {
    await view(page, v);
    const l = await look();
    assert.deepEqual([l.more, l.away, l.cut, l.lines], [false, [], [], 1], v);
    assert.deepEqual([l.rail.width, l.rail.tight, l.rail.more, l.rail.columns, l.rail.hidden, l.rail.cut], [45, false, false, 1, [], []], v);
    assert.deepEqual(l.page, { x: 0, y: 0 }, `${v}: the window itself does not scroll`);
    assert.equal(Math.round(l.status), 900);
  }
  assert.deepEqual(s.errors, []);
});

test('however narrow the window, the bar is one row: the tools that do not fit are under "More tools"', async () => {
  await open(1440, 900);
  const wide = {};
  for (const v of VIEWS) { await view(page, v); wide[v] = await look(); }
  // 760 is the smallest window; the frame of a Windows window leaves about 744 for the page
  for (const width of [1100, 900, 760, 744]) {
    await size(width, 700);
    for (const v of VIEWS) {
      await view(page, v);
      await drawn(page);
      const l = await look(), at = `${v} at ${width} wide`;
      assert.equal(l.bar, wide[v].bar, `${at}: the bar keeps its height`);
      assert.equal(l.lines, 1, `${at}: one row`);
      assert.deepEqual(l.cut, [], `${at}: nothing is cut off at the edge`);
      assert.ok(l.barScroll <= 1, `${at}: nothing is hidden past the end of the bar`);
      assert.deepEqual([...l.inRow, ...l.away], wide[v].inRow, `${at}: no tool is lost, and they keep their order`);
      assert.deepEqual(l.inRow.slice(0, 2), ['ix-mark', 'btnFile'], `${at}: the name and File always stay`);
      assert.equal(l.more, l.away.length > 0, `${at}: "More tools" shows only when it holds something`);
      assert.deepEqual(l.page, { x: 0, y: 0 }, `${at}: the window itself does not scroll`);
      assert.equal(l.stage.top, wide[v].stage.top, `${at}: the plan starts as high as on a wide window`);
    }
  }
  assert.equal((await (async () => { await view(page, 'gantt'); return look(); })()).more, true, 'the Gantt chart has more tools than the smallest window shows');
  // and wide again: everything is back in the row
  await size(1440, 900);
  for (const v of VIEWS) { await view(page, v); const l = await look(); assert.deepEqual([l.more, l.away, l.inRow], [false, [], wide[v].inRow], v); }
  assert.deepEqual(s.errors, []);
});

test('the tools under "More tools" work from there', async () => {
  await open(760, 600);
  let l = await look();
  assert.ok(l.away.includes('filterSelect') && l.away.includes('btnView') && l.away.includes('btnCritical'), l.away.join(', '));
  await page.click('#barMore');
  assert.equal((await look()).open, true);
  assert.equal(await page.getAttribute('#barMore', 'aria-expanded'), 'true');
  const box = await page.locator('#mainbar .ix-tray').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 760 && box.y + box.height <= 600, 'the tray lies inside the window');
  // a list in the tray filters the table
  await page.selectOption('#mainbar .ix-tray #filterSelect', 'milestones');
  await drawn(page);
  assert.deepEqual(await page.locator('.grid .grid-row:not(.blank) .c-name .txt').allTextContents(), ['Planning', 'Design signed off', 'Handover', 'Move in']);
  // typing in the Find box in the tray is not interrupted by the table drawing itself again
  if (!(await look()).open) await page.click('#barMore');
  await page.selectOption('#mainbar .ix-tray #filterSelect', 'all');
  if (!(await look()).open) await page.click('#barMore');
  await page.click('#mainbar .ix-tray #filterText');
  await page.keyboard.type('paint', { delay: 20 });
  await drawn(page);
  assert.equal(await page.inputValue('#filterText'), 'paint');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'filterText');
  assert.deepEqual(await page.locator('.grid .grid-row:not(.blank) .c-name .txt').allTextContents(), ['Construction', 'Painting']);
  await page.fill('#filterText', '');
  // a button in the tray, and a menu opened from the tray
  if (!(await look()).open) await page.click('#barMore');
  const lit = () => page.evaluate(() => document.getElementById('btnCritical').classList.contains('on'));
  const before = await lit();
  await page.click('#mainbar .ix-tray #btnCritical');
  assert.equal(await lit(), !before);
  if (!(await look()).open) await page.click('#barMore');
  await page.click('#mainbar .ix-tray #btnView');
  const menu = await page.locator('#menus .menu').boundingBox();
  assert.ok(menu.x >= 0 && menu.x + menu.width <= 760 && menu.y >= 0 && menu.y + menu.height <= 600, 'the menu lies inside the window');
  await pick(page, 'Dark');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  // Escape or a click elsewhere puts the tray away
  if (!(await look()).open) await page.click('#barMore');
  assert.equal((await look()).open, true);
  await page.keyboard.press('Escape');
  assert.equal((await look()).open, false);
  await page.click('#barMore');
  await page.mouse.click(300, 400);
  assert.equal((await look()).open, false);
  // tools that are greyed out or pressed look the same in the tray: Undo is live after a change
  l = await look();
  assert.ok(l.inRow.includes('btnUndo') || l.away.includes('btnUndo'));
  assert.deepEqual(s.errors, []);
});

test('however short the window, the tools at the left are one column of the same width', async () => {
  await open(1440, 900);
  const all = (await look()).rail.shown;
  assert.equal(all.length, 13, all.join(', '));
  // 480 is the smallest window; shorter than that can only come from zooming the page in
  for (const height of [760, 640, 560, 480, 464, 400, 330]) {
    await size(1100, height);
    for (const v of ['gantt', 'reports']) {
      await view(page, v).catch(async () => { await page.evaluate((id) => window.insysProjects.app.setView(id), v); await drawn(page); });
      const l = await look(), at = `${v} at ${height} high`;
      assert.equal(l.rail.width, 45, `${at}: the rail is as wide as ever`);
      assert.equal(l.rail.columns, 1, `${at}: one column`);
      assert.deepEqual(l.rail.cut, [], `${at}: no tool is cut off at the foot`);
      assert.ok(l.rail.scroll <= 1, `${at}: the rail does not scroll`);
      assert.deepEqual([...l.rail.shown, ...l.rail.hidden], all, `${at}: no tool is lost, and they keep their order`);
      assert.equal(l.rail.more, l.rail.hidden.length > 0, `${at}: "More tools" shows only when it holds something`);
      assert.deepEqual(l.page, { x: 0, y: 0 }, at);
    }
  }
  // the smallest window still shows every tool, on smaller buttons
  await size(1100, 464);
  let l = await look();
  assert.deepEqual([l.rail.tight, l.rail.more, l.rail.hidden], [true, false, []]);
  // shorter still, the last tools are under "More tools", and they work from there
  await size(1100, 330);
  await page.evaluate(() => window.insysProjects.app.setView('reports'));
  await drawn(page);
  l = await look();
  assert.equal(l.rail.tight, true);
  assert.ok(l.rail.hidden.includes('reports') && l.rail.hidden.includes('level'), l.rail.hidden.join(', '));
  assert.equal(l.rail.lit, true, '"More tools" is lit while the view on screen is one it holds');
  await page.click('#railMore');
  const labels = await page.locator('#menus .menu [role="menuitem"]').allTextContents();
  assert.equal(labels.length, l.rail.hidden.length);
  assert.ok(labels.some((t) => /Reports/.test(t)) && labels.some((t) => /Level resources/.test(t)), labels.join(' | '));
  assert.match(labels[0], /^✓Reports/, 'the view on screen is ticked in the menu');
  const menu = await page.locator('#menus .menu').boundingBox();
  assert.ok(menu.y >= 0 && menu.y + menu.height <= 330 && menu.x + menu.width <= 1100, `the menu lies inside the window (${JSON.stringify(menu)})`);
  await pick(page, 'Level resources');
  await dialogOpen(page);
  await page.keyboard.press('Escape');
  await dialogGone(page);
  await page.click('#rail [data-view="gantt"]');
  await drawn(page);
  assert.equal((await look()).rail.lit, false);
  // tall again: every tool is back
  await size(1100, 900);
  l = await look();
  assert.deepEqual([l.rail.tight, l.rail.more, l.rail.shown], [false, false, all]);
  assert.deepEqual(s.errors, []);
});

test('at the smallest window every dialog lies inside it, with its buttons in reach', async () => {
  await open(760, 480);
  const inside = async (label) => {
    await dialogOpen(page);
    const d = await page.evaluate(() => { const el = document.querySelector('#dialogs .backdrop:last-child .dlg'), b = el.getBoundingClientRect(), btn = el.querySelector('button.primary').getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, btnB: btn.bottom, btnR: btn.right, w: innerWidth, h: innerHeight }; });
    assert.ok(d.l >= 0 && d.t >= 0 && d.r <= d.w + 0.5 && d.b <= d.h + 0.5, `${label}: the box ${JSON.stringify(d)}`);
    assert.ok(d.btnB <= d.h && d.btnR <= d.w, `${label}: its main button can be reached`);
    await page.keyboard.press('Escape');
    await dialogGone(page);
  };
  const run = (name, ...args) => page.evaluate(([n, a]) => { window.insysProjects.app.run(n, ...a); }, [name, args]);
  await selectRows(page, 4);
  for (const tab of ['general', 'predecessors', 'resources', 'advanced', 'notes']) { await run('task-info', tab); await inside(`Task information, ${tab}`); }
  for (const name of ['assign', 'calendars', 'project-info', 'baseline', 'update-project', 'level', 'columns', 'print', 'export-pdf', 'find', 'goto-date', 'shortcuts', 'about']) { await run(name); await inside(name); }
  await view(page, 'resources');
  await page.click('.sheet .grid-row[data-k="0"] .c-name');
  await run('resource-info');
  await inside('resource-info');
  assert.deepEqual(s.errors, []);
});

test('a message across the top is one bar that can be closed, also on a narrow window', async () => {
  await open(760, 480);
  const h0 = (await look()).stage.height;
  await page.evaluate(() => window.insysProjects.app.notice('Opened from a Microsoft Project XML file. Save keeps it as an InSys Projects plan; use File, Export to write that format again. 3 tasks have dates here that differ from the dates in the file. Some more words that make this message long enough to need more than one line on a narrow window.'));
  await drawn(page);
  const n = await page.evaluate(() => { const el = document.getElementById('notice'), x = document.getElementById('noticeClose').getBoundingClientRect(), b = el.getBoundingClientRect(); return { h: b.height, r: b.right, x: { l: x.left, r: x.right, t: x.top, b: x.bottom }, w: innerWidth }; });
  assert.ok(n.h > 0 && n.h <= 76, `the message takes little room (${n.h}px)`);
  assert.ok(n.x.r <= n.w && n.x.l > n.w - 60 && n.x.b <= n.h + 200, 'its close button is at the right, inside the window');
  let l = await look();
  assert.deepEqual(l.page, { x: 0, y: 0 });
  assert.equal(Math.round(l.stage.height), Math.round(h0 - n.h), 'the plan gives up exactly the room the message takes');
  await page.click('#noticeClose');
  await drawn(page);
  l = await look();
  assert.equal(await page.locator('#notice').isHidden(), true);
  assert.equal(l.stage.height, h0, 'and gets it back');
  // it does not come back by itself
  await page.click('#rail [data-view="tracking"]');
  await drawn(page);
  assert.equal(await page.locator('#notice').isHidden(), true);
  assert.deepEqual(s.errors, []);
});

test('the dark theme reaches every view, and follows the system until one is chosen', async () => {
  await open(1280, 800, { dark: true });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  const lum = (rgb) => { const m = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(rgb); if (!m || m[4] === '0') return null; return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255; };
  const SURFACES = { gantt: ['.grid', '.gantt-chart'], tracking: ['.grid', '.gantt-chart'], network: ['.network', '.nbox rect, .nbox'], 'task-usage': ['.usage', '.u-row'], resources: ['.grid'], 'resource-usage': ['.usage'], graph: ['.graph', '.graph-list'], reports: ['.reports', '.report-page', '.tile'] };
  for (const v of VIEWS) {
    await view(page, v);
    const found = await page.evaluate((sels) => {
      const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e); const bg = e instanceof SVGElement && e.tagName !== 'svg' ? c.fill : c.backgroundColor; if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent' && bg !== 'none') return bg; } return 'rgb(255, 255, 255)'; };
      return ['#mainbar', '#rail', '.ix-status', '#view', ...sels].map((sel) => { const el = document.querySelector(sel); return el ? { sel, bg: bgOf(el), ink: getComputedStyle(el).color } : { sel, missing: true }; });
    }, SURFACES[v]);
    for (const f of found) {
      assert.ok(!f.missing, `${v}: ${f.sel} is on the page`);
      assert.ok(lum(f.bg) < 0.2, `${v}: ${f.sel} is dark (${f.bg})`);
      if (!/nbox/.test(f.sel)) assert.ok(lum(f.ink) > (f.sel === '.ix-status' ? 0.45 : 0.6), `${v}: text on ${f.sel} is light (${f.ink})`);
    }
  }
  // chosen by hand, it stays whatever the system says
  await page.click('#btnView');
  await pick(page, 'Light');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.click('#btnView');
  await pick(page, 'Match the system');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await drawn(page);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light', 'and follows the system again, at once');
  assert.deepEqual(s.errors, []);
});

test('the start card fits the smallest window, and its buttons open a project', async () => {
  await open(760, 480, { fixed: null, sample: null });
  const card = await page.locator('#welcome .card').boundingBox();
  assert.ok(card.x >= 0 && card.y >= 0 && card.x + card.width <= 760 && card.y + card.height <= 480, JSON.stringify(card));
  const l = await look();
  assert.deepEqual(l.inRow, ['ix-mark', 'btnFile'], 'with no project open, the bar holds only the name and File');
  assert.deepEqual(l.page, { x: 0, y: 0 });
  await page.click('#welcome [data-action="new"]');
  await page.waitForSelector('.grid-row');
  assert.equal((await tasks(page)).length, 0);
  assert.equal(await page.locator('#welcome').isHidden(), true);
  assert.match(await page.textContent('#statusFacts'), /Type a task name in the first row to begin/);
  assert.deepEqual(s.errors, []);
});
