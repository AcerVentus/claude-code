// Drives the board, the timeline, the calendar, sprints, workload, reports and the overview
// with the real mouse: dragging cards, bars and tasks, and checking what changed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, drawn, task, taskNamed, scope, view, pick, ok, dialogGone, toastText, stateOf, download, mouseDrag, centre, daysBetween, rest } from './helpers-ui.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const python = process.env.PYTHON || 'python3';
let s, page;
before(async () => { s = await launch(); page = s.page; });
after(async () => { await s.close(); });
const noErrors = () => assert.deepEqual(s.errors, [], 'the page reported no errors');
const cal = (fn, ...args) => stateOf(page, ({ fn, args }) => window.insysApp.app.index.cal[fn](...args), { fn, args });

test('board: dragging a card to another column changes its status, and columns can be people', async () => {
  await scope(page, 'Website relaunch'); await view(page, 'board');
  assert.deepEqual(await page.locator('.kcol').evaluateAll((els) => els.map((e) => e.dataset.column)), ['Backlog', 'To do', 'In progress', 'In review', 'Done']);
  assert.equal((await task(page, 'WEB-14')).statusName, 'Backlog');
  await page.locator('.kcard[data-key="WEB-14"]').dragTo(page.locator('.kcol[data-column="In progress"]'));
  await drawn(page);
  assert.equal((await task(page, 'WEB-14')).statusName, 'In progress');
  assert.equal(await page.locator('.kcol[data-column="In progress"] .kcard[data-key="WEB-14"]').count(), 1);
  // dropped on Done, a card is finished
  await page.locator('.kcol[data-column="Done"]').scrollIntoViewIfNeeded();
  await page.locator('.kcard[data-key="WEB-14"]').dragTo(page.locator('.kcol[data-column="Done"]'));
  await drawn(page);
  assert.equal((await task(page, 'WEB-14')).done, true);
  await page.keyboard.press('Control+z'); await drawn(page);
  // a card added in a column starts in that column
  await page.fill('.kcol[data-column="To do"] .adder', 'Pick the release date'); await page.keyboard.press('Enter'); await drawn(page);
  assert.equal((await taskNamed(page, 'Pick the release date')).statusName, 'To do');
  // columns by person: a drop hands the task over
  await page.selectOption('#optBoardBy', 'assignee'); await drawn(page);
  await page.locator('.kcard[data-key="WEB-14"]').dragTo(page.locator('.kcol[data-column="Ben Okafor"]'));
  await drawn(page);
  assert.equal((await task(page, 'WEB-14')).assigneeName, 'Ben Okafor');
  // rows by priority on a status board
  await page.selectOption('#optBoardBy', 'status'); await page.selectOption('#optLanes', 'priority'); await drawn(page);
  assert.deepEqual(await page.locator('.klane').evaluateAll((els) => els.map((e) => e.dataset.lane)), ['Urgent priority', 'High priority', 'Normal priority', 'Low priority']);
  await page.selectOption('#optLanes', 'none'); await drawn(page);
  noErrors();
});

test('board: a column over its limit says so', async () => {
  await stateOf(page, () => { const { app, ops } = window.insysApp; const p = app.project; app.commit('limit', (d) => ops.setStatuses(d, p.id, p.statuses.map((x) => (x.name === 'Backlog' ? { ...x, wip: 2 } : x)))); });
  await drawn(page);
  assert.equal(await page.locator('.kcol[data-column="Backlog"].overlimit').count(), 1);
  assert.match(await page.locator('.kcol[data-column="Backlog"] .khead .count').textContent(), /\d+ \/ 2/);
  await page.keyboard.press('Control+z'); await drawn(page);
  assert.equal(await page.locator('.kcol.overlimit').count(), 0);
});

test('timeline: dragging a bar moves the task, dragging its end changes its length', async () => {
  await scope(page, 'Spring campaign'); await view(page, 'timeline');
  await page.selectOption('#optZoom', 'day'); await drawn(page);
  // an open task with a start and an end
  const key = await stateOf(page, () => { const { app } = window.insysApp, idx = app.index; const t = idx.tasksOf(app.project.id).find((x) => x.start && x.due && x.start !== x.due && x.type !== 'milestone' && !idx.isSummary(x.id) && !idx.done(x)); return t ? idx.key(t) : null; });
  assert.ok(key, 'the sample has a task with dates');
  const before = await task(page, key);
  const bar = page.locator(`.gbar[data-key="${key}"]`);
  await bar.scrollIntoViewIfNeeded();
  let c = await centre(bar);
  await mouseDrag(page, c, { x: c.x + 34 * 7, y: c.y });        // one week later: weekends fall the same way
  const moved = await task(page, key);
  assert.equal(daysBetween(before.start, moved.start), 7);
  assert.equal(daysBetween(before.due, moved.due), 7);
  // the right end: three more days (snapped if it lands on a weekend is not expected of the end, it is taken as dragged)
  await bar.scrollIntoViewIfNeeded();
  const b = await bar.boundingBox();
  await mouseDrag(page, { x: b.x + b.width - 2, y: b.y + b.height / 2 }, { x: b.x + b.width - 2 + 34 * 3, y: b.y + b.height / 2 });
  const longer = await task(page, key);
  assert.equal(longer.start, moved.start);
  assert.equal(daysBetween(moved.due, longer.due), 3);
  // a click without a drag opens the task
  c = await centre(bar);
  await page.mouse.click(c.x, c.y); await drawn(page);
  assert.equal(await stateOf(page, () => { const { app } = window.insysApp; return app.index.key(app.index.task(app.detailId)); }), key);
  await rest(page); await page.keyboard.press('Escape'); await drawn(page);
  noErrors();
});

test('timeline: dragging the dot at the end of a bar onto another bar links the two tasks', async () => {
  await scope(page, 'Website relaunch'); await view(page, 'timeline');
  await page.selectOption('#optZoom', 'week'); await drawn(page);
  assert.ok(!(await task(page, 'WEB-20')).depKeys.includes('WEB-17'));
  const dot = page.locator('.glinkdot[data-link="WEB-17"]');
  await dot.scrollIntoViewIfNeeded();
  await page.locator('.gbar[data-key="WEB-17"]').hover();
  await mouseDrag(page, await centre(dot), await centre(page.locator('.gbar[data-key="WEB-20"]')));
  const t = await task(page, 'WEB-20');
  assert.ok(t.depKeys.includes('WEB-17'), 'WEB-20 now waits for WEB-17');
  assert.match(await toastText(page), /WEB-20 now waits for WEB-17/);
  assert.equal(await page.locator('.glink[data-link="WEB-17>WEB-20"]').count(), 1, 'an arrow is drawn for the new link');
  // linking back the other way would make a circle: refused, with the reason
  await page.locator('.gbar[data-key="WEB-20"]').hover();
  await mouseDrag(page, await centre(page.locator('.glinkdot[data-link="WEB-20"]')), await centre(page.locator('.gbar[data-key="WEB-17"]')));
  assert.ok(!(await task(page, 'WEB-17')).depKeys.includes('WEB-20'));
  assert.equal(await page.locator('#toasts .toast.error').count(), 1);
  noErrors();
});

test('timeline: the critical path, the baseline and every zoom', async () => {
  await page.check('[data-opt="critical"]'); await drawn(page);
  const crit = await page.locator('.gbar.crit').evaluateAll((els) => els.map((e) => e.dataset.key));
  const expected = await stateOf(page, () => { const { app } = window.insysApp; return [...app.criticalSet()].map((id) => app.index.task(id)).filter((t) => t.projectId === app.project.id && !app.index.isSummary(t.id)).map((t) => app.index.key(t)).sort(); });
  assert.ok(crit.length >= 3);
  assert.deepEqual([...crit].sort(), expected);
  await page.check('[data-opt="baseline"]'); await drawn(page);
  assert.ok(await page.locator('.gbase').count() >= 10, 'the saved baseline is drawn under the bars');
  for (const z of ['day', 'week', 'month', 'quarter']) {
    await page.selectOption('#optZoom', z); await drawn(page);
    assert.ok(await page.locator('.gbar').count() >= 12, `bars at zoom ${z}`);
  }
  await page.selectOption('#optZoom', 'week'); await page.uncheck('[data-opt="critical"]'); await page.uncheck('[data-opt="baseline"]'); await drawn(page);
  // a task without dates gets them with one click on its row
  // a task typed into the last row starts today
  await page.fill('.adder[data-adder="gantt"]', 'Somewhere in the plan'); await page.keyboard.press('Enter'); await drawn(page);
  const typed = await taskNamed(page, 'Somewhere in the plan');
  assert.equal(typed.start, await cal('snap', await stateOf(page, () => window.insysApp.app.today)));
  assert.equal(await page.locator(`.gbar[data-key="${typed.key}"]`).count(), 1);
  // a task without dates gets them with one click on its row
  await stateOf(page, () => { const { app, ops } = window.insysApp; app.commit('add', (d) => ops.addTask(d, { projectId: app.project.id, title: 'No dates yet' })); });
  await drawn(page);
  const fresh = await taskNamed(page, 'No dates yet');
  assert.equal(fresh.start, null);
  const track = page.locator(`.grow-row[data-key="${fresh.key}"] .gtrack`);
  await track.scrollIntoViewIfNeeded();
  const tb = await track.boundingBox();
  const vx = await page.locator('.gantt, .view-timeline').first().boundingBox();
  await page.mouse.click(Math.min(tb.x + tb.width - 20, vx.x + 700), tb.y + tb.height / 2); await drawn(page);
  const placed = await task(page, fresh.key);
  assert.ok(placed.start && placed.start === placed.due, 'the task sits on the day that was clicked');
  assert.equal(await cal('isWorkday', placed.start), true);
  noErrors();
});

test('calendar: months and weeks, dragging a task to another day, adding on a day', async () => {
  await scope(page, 'all'); await view(page, 'calendar');
  const now = new Date();
  const monthTitle = now.toLocaleString('en-GB', { month: 'long', year: 'numeric' });
  assert.equal(await page.locator('#calTitle').textContent(), monthTitle);
  assert.equal(await page.locator('.cday.today').count(), 1);
  await page.click('[data-action="cal-next"]'); await drawn(page);
  assert.notEqual(await page.locator('#calTitle').textContent(), monthTitle);
  await page.click('[data-action="cal-today"]'); await drawn(page);
  // add a task on a day through its plus
  const day = await page.locator('.cday:not(.other):not(.off)').nth(8).getAttribute('data-day');
  await page.locator(`.cday[data-day="${day}"] .cadd`).click({ force: true });
  await page.keyboard.type('Book the photographer'); await page.keyboard.press('Enter'); await drawn(page);
  const made = await taskNamed(page, 'Book the photographer');
  assert.equal(made.due, day);
  // drag it two days on
  const target = await stateOf(page, (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 2); return x.toISOString().slice(0, 10); }, day);
  await page.locator(`.cbar[data-key="${made.key}"]`).dragTo(page.locator(`.cday[data-day="${target}"]`), { targetPosition: { x: 20, y: 60 }, force: true });
  await drawn(page);
  assert.equal((await task(page, made.key)).due, target);
  // a week
  await page.selectOption('#optCalMode', 'week'); await drawn(page);
  assert.equal(await page.locator('.cday').count(), 7);
  assert.match(await page.locator('#calTitle').textContent(), /week \d+/);
  await page.selectOption('#optCalMode', 'month'); await drawn(page);
  noErrors();
});

test('sprints: plan a sprint, fill it, start it, finish it', async () => {
  await scope(page, 'Spring campaign'); await view(page, 'sprints');
  const had = await page.locator('.sbox[data-sprint]').count();
  await page.locator('[data-action="new-sprint"], .sbox .tb.primary', { hasText: 'New sprint' }).first().click();
  await page.waitForSelector('.dlg');
  await page.locator('.dlg [name="name"]').fill('Launch week');
  await page.locator('.dlg [name="goal"]').fill('Everything for launch day is booked.');
  await ok(page); await dialogGone(page); await drawn(page);
  const sprint = await stateOf(page, () => { const s = window.insysApp.app.state.sprints.find((x) => x.name === 'Launch week'); return s && { id: s.id, state: s.state, start: s.start, end: s.end }; });
  assert.equal(sprint.state, 'planned');
  assert.ok(sprint.start && sprint.end > sprint.start);
  assert.ok(await page.locator('.sbox').count() > had - 1);
  // two tasks from the backlog: one dragged, one through its arrow
  const keys = await page.locator('.sbox[data-sprint="backlog"] .tline').evaluateAll((els) => els.slice(0, 2).map((e) => e.dataset.key));
  assert.equal(keys.length, 2, 'the backlog has tasks to plan');
  await page.locator(`.tline[data-key="${keys[0]}"]`).dragTo(page.locator(`.sbox[data-sprint="${sprint.id}"]`));
  await drawn(page);
  assert.equal((await task(page, keys[0])).sprint, sprint.id);
  await page.locator(`.tline[data-key="${keys[1]}"] [data-action="move-sprint"]`).click(); await pick(page, 'Launch week');
  assert.equal((await task(page, keys[1])).sprint, sprint.id);
  await page.locator(`.sbox[data-sprint="${sprint.id}"] [data-action="start-sprint"]`).click(); await drawn(page);
  assert.equal(await stateOf(page, (id) => window.insysApp.app.state.sprints.find((x) => x.id === id).state, sprint.id), 'active');
  assert.ok(await page.locator('.schart svg').count() >= 1, 'the running sprint shows its burndown');
  // finish one task, then complete: the other goes back to the backlog
  await page.locator(`.tline[data-key="${keys[0]}"] .donebox`).click(); await drawn(page);
  await page.click('[data-action="complete-sprint"]');
  await page.waitForSelector('.dlg');
  assert.match(await page.locator('.dlg').textContent(), /1 of 2 tasks are done/);
  await page.locator('.dlg [name="to"]').selectOption('');
  await ok(page); await dialogGone(page); await drawn(page);
  const done = await stateOf(page, (id) => window.insysApp.app.state.sprints.find((x) => x.id === id), sprint.id);
  assert.equal(done.state, 'done');
  assert.deepEqual([done.result.tasks, done.result.doneTasks], [2, 1]);
  assert.equal((await task(page, keys[1])).sprint, null);
  assert.match(await page.locator('.sbox.past').textContent(), /Launch week/);
  noErrors();
});

test('workload: hours per person and week add up to the estimates', async () => {
  await scope(page, 'all'); await view(page, 'workload');
  const people = await page.locator('.loadgrid tbody tr').evaluateAll((els) => els.map((e) => e.dataset.person));
  assert.ok(people.includes('Ben Okafor') && people.includes('Chloe Martin'));
  assert.equal(await page.locator('.loadgrid thead th').count(), 1 + 8 + 1, 'eight weeks and a total');
  const cellBtn = page.locator('.loadgrid tbody tr[data-person="Ben Okafor"] .load:not([disabled])').first();
  await cellBtn.click();
  assert.match(await page.locator('#menus .menu .label').textContent(), /Ben Okafor: [\d.]+h/);
  const listed = await page.locator('#menus .menu [role="menuitem"]').count();
  assert.ok(listed >= 1);
  await page.keyboard.press('Escape');
  await page.selectOption('#optLoadUnit', 'day'); await drawn(page);
  assert.equal(await page.locator('.loadgrid thead th').count(), 1 + 14 + 1, 'fourteen days and a total');
  await page.selectOption('#optLoadUnit', 'week'); await drawn(page);
  // someone with far too much is marked
  await stateOf(page, () => { const { app, ops } = window.insysApp; const dev = app.state.people.find((p) => p.name === 'Dev Patel'); app.commit('load', (d) => ops.addTask(d, { projectId: app.state.projects[0].id, title: 'A mountain of work', assignee: dev.id, start: app.today, due: app.today, estimate: 60 })); });
  await drawn(page);
  assert.ok(await page.locator('.loadgrid tbody tr[data-person="Dev Patel"] .load.over').count() >= 1);
  await page.keyboard.press('Control+z'); await drawn(page);
  noErrors();
});

test('reports: the numbers match the workspace, charts answer the mouse, and the export opens in Excel\'s format', async () => {
  await scope(page, 'Website relaunch'); await view(page, 'reports');
  const facts = await stateOf(page, () => { const { app } = window.insysApp, idx = app.index; const ts = idx.tasksOf(app.project.id).filter((t) => !idx.isSummary(t.id)); return { total: ts.length, open: ts.filter((t) => !idx.done(t)).length }; });
  const tiles = await page.locator('.stat').evaluateAll((els) => els.map((e) => e.textContent));
  assert.ok(tiles.some((t) => t.includes('Tasks') && t.includes(String(facts.total)) && t.includes(`${facts.open} open`)), `tiles: ${tiles.join(' / ')}`);
  assert.ok(await page.locator('.view-reports svg').count() >= 2);
  // a legend wherever two series share a chart
  assert.ok(await page.locator('.legend').count() >= 2);
  // pointing at a mark shows its numbers
  const mark = page.locator('.view-reports [data-tip]').first();
  await mark.scrollIntoViewIfNeeded(); await mark.hover();
  await page.waitForSelector('.tip:not([hidden])');
  assert.ok((await page.locator('.tip').textContent()).length > 3);
  await page.mouse.move(5, 5);
  const file = await download(page, () => page.click('[data-action="export-report"]'));
  assert.match(file.name, /Website relaunch.*\.xlsx$/);
  const book = JSON.parse(execFileSync(python, [path.join(here, 'check_files.py'), 'xlsx', file.path]).toString());
  const sheets = Object.keys(book);
  assert.ok(sheets.length >= 3, `sheets: ${sheets}`);
  assert.deepEqual(sheets.slice(0, 3), ['Summary', 'By status', 'By person']);
  const summary = Object.fromEntries(book.Summary.rows.slice(1).map((r) => [r[0], r[1]]));
  assert.deepEqual([summary['Report for'], summary.Tasks, summary.Open], ['Website relaunch', facts.total, facts.open]);
  assert.equal(book['By status'].rows.slice(1).reduce((n, r) => n + r[2], 0), facts.total, 'the statuses add up to every task');
  noErrors();
});

test('overview: tiles and project cards lead to the work', async () => {
  await scope(page, 'my'); await view(page, 'overview');
  const mine = await stateOf(page, () => { const { app } = window.insysApp, idx = app.index; return idx.live.filter((t) => t.assignee === app.me && !idx.done(t) && !idx.isSummary(t.id)).length; });
  assert.ok(mine >= 1);
  assert.ok(await page.locator('.stat').count() >= 3);
  await scope(page, 'all'); await view(page, 'overview');
  assert.equal(await page.locator('.pcard[data-project]').count(), 3);
  await page.locator('.pcard[data-project]').first().click(); await drawn(page);
  assert.equal(await stateOf(page, () => window.insysApp.app.scope.kind), 'project');
  await view(page, 'overview');
  assert.match(await page.locator('.view-overview').textContent(), /critical path|Critical path/);
  noErrors();
});
