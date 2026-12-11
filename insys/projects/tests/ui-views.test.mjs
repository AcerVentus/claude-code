// The other views and the dialogs behind the tools at the left: resources and assignments,
// calendars, baselines, progress, leveling, usage, the network diagram, the resource graph,
// reports, project information and the choice of columns. The sample project is built from
// Monday 9 March 2026 with nothing done and no baseline, so that every number is known.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, state, tasks, taskNamed, run, view, cell, typeCell, cellText, selectRows, ok, dialogOpen, dialogGone, dialogTab, field, toastText, pick } from './helpers-ui.mjs';

let s, page;
after(async () => { await s?.close(); });
async function fresh(opts = { fixed: '2026-03-09' }) {
  await s?.close();
  s = await launch(opts);
  page = s.page;
}
const figures = () => state(page, () => {
  const P = window.insysProjects, c = P.app.ctx();
  return {
    finish: P.iso(c.sched.finish), cost: Math.round(c.fig.total.cost * 100) / 100, work: c.fig.total.work,
    over: c.doc.resources.filter((r) => c.fig.resources.get(r.id).overallocated).map((r) => r.name),
    resources: c.doc.resources.map((r) => ({ name: r.name, type: r.type, max: r.max, rate: r.rate, work: c.fig.resources.get(r.id).work, cost: Math.round(c.fig.resources.get(r.id).cost * 100) / 100 })),
  };
});
const money = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

test('names typed in the Resources column make resources and put them on the task; rates give the task a cost', async () => {
  await fresh({ blank: '2026-03-09' });
  await typeCell(page, 1, 'name', 'Paint');
  await typeCell(page, 1, 'duration', '5d');
  await typeCell(page, 1, 'resources', 'Ann, Bob[50%]');
  let f = await figures();
  assert.deepEqual(f.resources.map((r) => [r.name, r.work]), [['Ann', 2400], ['Bob', 1200]]);
  assert.equal(await cellText(page, 1, 'resources'), 'Ann, Bob[50%]');
  await view(page, 'resources');
  assert.deepEqual(await page.locator('.sheet .grid-row:not(.blank) .c-name .txt').allTextContents(), ['Ann', 'Bob']);
  await typeCell(page, 1, 'rate', '50');
  await typeCell(page, 2, 'rate', '400/d');
  f = await figures();
  assert.equal(f.cost, 40 * 50 + 20 * 50, 'Ann 40 hours at 50, Bob 20 hours at 400 a day');
  assert.equal(await cellText(page, 1, 'rate'), '$50.00/hr');
  assert.equal(await cellText(page, 1, 'cost'), '$2,000.00');
  assert.match(await page.textContent('#statusFacts'), /Cost \$3,000\.00/);
  // a new resource from the first empty row, and from the button
  await typeCell(page, 3, 'name', 'Scaffold');
  await typeCell(page, 3, 'type', 'material');
  await typeCell(page, 3, 'rate', '12.5');
  assert.equal(await cellText(page, 3, 'max'), '', 'a material has no maximum');
  await page.click('#btnNewResource');
  await page.waitForSelector('.grid-editor');
  await page.fill('.grid-editor', 'Cora');
  await page.keyboard.press('Enter');
  assert.deepEqual((await figures()).resources.map((r) => r.name).sort(), ['Ann', 'Bob', 'Cora', 'Scaffold']);
  // a bad maximum is refused
  await cell(page, 1, 'max');
  await page.keyboard.press('F2');
  await page.fill('.grid-editor', 'lots');
  await page.keyboard.press('Enter');
  assert.match(await toastText(page), /Maximum units is a share of full time/);
  await page.keyboard.press('Escape');
  // deleting one that is on a task says so
  const bob = (await page.locator('.sheet .grid-row:not(.blank) .c-name .txt').allTextContents()).indexOf('Bob') + 1;
  await cell(page, bob, 'name');
  await page.click('#btnDeleteResource');
  assert.match(await toastText(page), /The resource was deleted, and taken off 1 task/);
  assert.equal((await figures()).cost, 2000);
  await page.locator('#toasts .toast a', { hasText: 'Undo' }).last().click();
  assert.equal((await figures()).cost, 3000);
  assert.deepEqual(s.errors, []);
});

test('the Assign dialog ticks people on and off several tasks at once, and adds a new name on the way', async () => {
  await fresh();
  const before = (await taskNamed(page, 'Snagging')).resources;
  assert.deepEqual(before, ['Carpenters', 'Painters']);
  await selectRows(page, 21, 22); // Snagging and Final inspection
  await page.click('#btnAssign');
  await dialogOpen(page);
  assert.match(await page.textContent('#dialogs .dlg h2'), /Assign resources to 2 tasks/);
  // Sam is on one of the two: his box is half ticked; ticking it puts him on both
  assert.equal(await page.getByLabel('Assign Sam Rivers').evaluate((el) => el.indeterminate), true);
  await page.getByLabel('Assign Sam Rivers').check();
  await page.getByLabel('Units for Sam Rivers').fill('50%');
  // Painters are on one of the two as well: one click puts them on both, a second takes them off both
  await page.getByLabel('Assign Painters').click();
  assert.equal(await page.getByLabel('Assign Painters').isChecked(), true);
  await page.getByLabel('Assign Painters').click();
  await page.fill('#asNew', 'Inspector');
  await page.keyboard.press('Enter');
  assert.equal(await page.getByLabel('Assign Inspector').isChecked(), true);
  await ok(page);
  await dialogGone(page);
  assert.deepEqual((await taskNamed(page, 'Snagging')).resources.sort(), ['Carpenters', 'Inspector', 'Sam Rivers']);
  assert.deepEqual((await taskNamed(page, 'Final inspection')).resources.sort(), ['Inspector', 'Sam Rivers']);
  const units = await state(page, () => { const d = window.insysProjects.app.doc; const sam = d.resources.find((r) => r.name === 'Sam Rivers').id; return d.assignments.filter((a) => a.resource === sam && ['Snagging', 'Final inspection'].includes(d.tasks.find((t) => t.id === a.task).name)).map((a) => a.units); });
  assert.deepEqual(units, [0.5, 0.5], 'the amount typed goes on both tasks');
  await page.click('#btnUndo');
  assert.deepEqual((await taskNamed(page, 'Snagging')).resources, before);
  assert.equal((await figures()).resources.some((r) => r.name === 'Inspector'), false, 'one undo takes the new resource away too');
  assert.deepEqual(s.errors, []);
});

test('a holiday or a working Saturday in the calendar moves the schedule, in one step that can be undone', async () => {
  await fresh({ blank: '2026-03-09' });
  await typeCell(page, 1, 'name', 'Dig');
  await typeCell(page, 1, 'duration', '5d');
  assert.equal((await tasks(page))[0].finish, '2026-03-13T17:00');
  await page.click('#rail [data-action="calendars"]');
  await dialogOpen(page);
  assert.equal(await page.textContent('#calUsed'), 'Used by the project.');
  await page.click('#calAddEx');
  const ex = page.locator('#calEx tbody tr').first();
  await ex.getByLabel('Name').fill('Founders day');
  await ex.getByLabel('First day').fill('2026-03-11');
  await ex.getByLabel('First day').dispatchEvent('change');
  await ok(page);
  await dialogGone(page);
  assert.equal((await tasks(page))[0].finish, '2026-03-16T17:00', 'Wednesday is off, so the fifth day is the next Monday');
  assert.ok(await page.locator('.gantt-svg .gnon').count() > 0);
  // Saturday mornings are worked
  await page.click('#rail [data-action="calendars"]');
  await dialogOpen(page);
  const sat = page.getByLabel('Saturday hours');
  await sat.fill('8-12');
  await sat.dispatchEvent('change');
  assert.equal(await sat.inputValue(), '08:00-12:00');
  // hours that make no sense are marked and refused
  const sun = page.getByLabel('Sunday hours');
  await sun.fill('morning');
  await sun.dispatchEvent('change');
  assert.match(await toastText(page), /Working hours look like/);
  await ok(page);
  assert.equal(await page.locator('#dialogs .dlg').count(), 1, 'the dialog stays open until the hours are right');
  await sun.fill('');
  await sun.dispatchEvent('change');
  await ok(page);
  await dialogGone(page);
  // Mon, Tue, Thu, Fri = 32 hours, Saturday morning 4, Monday morning the last 4
  assert.equal((await tasks(page))[0].finish, '2026-03-16T12:00');
  await page.click('#btnUndo');
  assert.equal((await tasks(page))[0].finish, '2026-03-16T17:00');
  await page.click('#btnUndo');
  assert.equal((await tasks(page))[0].finish, '2026-03-13T17:00');
  assert.deepEqual(s.errors, []);
});

test('a new calendar for a crew: based on the project calendar, given to a resource, it changes when that crew works', async () => {
  await fresh({ blank: '2026-03-09' });
  await typeCell(page, 1, 'name', 'Wire');
  await typeCell(page, 1, 'duration', '6d');
  await typeCell(page, 1, 'resources', 'Sparks');
  assert.equal((await tasks(page))[0].finish, '2026-03-16T17:00');
  await page.click('#rail [data-action="calendars"]');
  await dialogOpen(page);
  await page.click('#calNew');
  await page.fill('#calName', 'Six days');
  await page.locator('#calName').dispatchEvent('change');
  await page.selectOption('#calBase', { label: 'Standard' });
  assert.equal(await page.textContent('#calUsed'), 'New: not used by anything yet.');
  const sat = page.getByLabel('Saturday hours');
  await sat.fill('08:00-12:00, 13:00-17:00');
  await sat.dispatchEvent('change');
  await ok(page);
  await dialogGone(page);
  await view(page, 'resources');
  await typeCell(page, 1, 'calendar', { label: 'Six days' });
  assert.equal(await cellText(page, 1, 'calendar'), 'Six days');
  assert.equal((await tasks(page))[0].finish, '2026-03-14T17:00', 'with Saturday worked, six days end on Saturday');
  assert.deepEqual(s.errors, []);
});

test('a baseline keeps today\'s plan; the Tracking Gantt and the variance columns show what moved since', async () => {
  await fresh();
  await page.click('#rail [data-action="baseline"]');
  await dialogOpen(page);
  await ok(page);
  await dialogGone(page);
  assert.match(await toastText(page), /Baseline was saved/);
  // Strip out takes four days longer
  await typeCell(page, 8, 'duration', '8d');
  await view(page, 'tracking');
  assert.equal(await page.locator('.gantt-svg .gbase').count() > 15, true);
  const var8 = await cellText(page, 8, 'finishVar'), var2 = await cellText(page, 2, 'finishVar');
  assert.equal(var8, '4 days');
  assert.equal(var2, '0 days');
  assert.equal(await page.locator('.grid-row[data-k="7"] .c-finishVar.bad').count(), 1, 'a slip is in red');
  assert.equal(await cellText(page, 8, 'baselineFinish'), '7 Apr 2026');
  assert.equal(await cellText(page, 8, 'finish'), '13 Apr 2026');
  // the report says the same in words
  await view(page, 'reports');
  await page.click('.report-list [data-report="variance"]');
  assert.match(await page.textContent('.report-page .rlead'), /tasks finish on a different date, \d+ of them later/);
  const row = page.locator('.report-page .rtable tbody tr', { hasText: 'Strip out' });
  assert.match(await row.textContent(), /4 days late/);
  // clearing a baseline that was never saved is refused
  await page.click('#rail [data-action="baseline"]');
  await dialogOpen(page);
  await page.selectOption('#blWhich', '3');
  await page.check('input[name="blWhat"][value="clear"]');
  await ok(page);
  assert.match(await toastText(page), /Baseline 3 has not been saved/);
  await page.keyboard.press('Escape');
  await dialogGone(page);
  assert.deepEqual(s.errors, []);
});

test('Update progress marks work as done up to a date, and earned value then reads on plan', async () => {
  await fresh();
  await page.click('#rail [data-action="baseline"]');
  await dialogOpen(page);
  await ok(page);
  await dialogGone(page);
  await page.click('#rail [data-action="update-project"]');
  await dialogOpen(page);
  await page.fill('#upDate', '2026-03-20');
  await ok(page);
  await dialogGone(page);
  const all = await tasks(page);
  assert.equal(all.find((t) => t.name === 'Agree the brief').percent, 100);
  assert.equal(all.find((t) => t.name === 'Measure and survey the floor').percent, 100);
  const design = all.find((t) => t.name === 'Layout and design');
  assert.equal(await state(page, () => window.insysProjects.app.doc.tasks[3].percent), 87.5, 'seven of its eight days are behind the date');
  await view(page, 'tracking');
  assert.equal(await cellText(page, 4, 'percent'), '88%');
  assert.equal(all.find((t) => t.name === 'Building permit').percent, 30);
  assert.equal(all.find((t) => t.name === 'Strip out').percent, 0);
  assert.equal(await state(page, () => window.insysProjects.app.doc.settings.statusDate.slice(0, 10)), '2026-03-20');
  assert.ok(await page.locator('.gantt-svg .gstatus').count() === 1, 'the status date is a line on the chart');
  await view(page, 'reports');
  await page.click('.report-list [data-report="earned"]');
  const text = await page.textContent('.report-page');
  assert.match(text, /The work done matches what the baseline planned by now/);
  assert.match(text, /SPI 1\.00/);
  assert.match(text, /CPI 1\.00/);
  // one more step: the work that is left is moved to after a later date
  await view(page, 'gantt');
  await page.click('#rail [data-action="update-project"]');
  await dialogOpen(page);
  await page.fill('#upDate', '2026-04-03');
  await page.check('input[name="upWhat"][value="move"]');
  await ok(page);
  await dialogGone(page);
  const later = await tasks(page);
  assert.ok(later.find((t) => t.name === 'Strip out').start >= '2026-04-06', 'unstarted work starts after the date');
  assert.deepEqual(s.errors, []);
});

test('leveling delays tasks until nobody is asked for more than they have, and can be cleared again', async () => {
  await fresh();
  const before = await figures();
  assert.deepEqual(before.over, ['Priya Nair', 'Electricians']);
  assert.match(await page.textContent('#statusFacts'), /2 overloaded/);
  await page.click('#rail [data-action="level"]');
  await dialogOpen(page);
  assert.match(await page.textContent('#dialogs .dlg'), /2 resources are asked for more than they have/);
  assert.equal(await page.locator('#lvWho input:checked').count(), 2);
  await ok(page);
  await dialogGone(page);
  await page.waitForFunction(() => /delayed/.test(document.getElementById('toasts').textContent));
  const after = await figures();
  assert.deepEqual(after.over, []);
  assert.doesNotMatch(await page.textContent('#statusFacts'), /overloaded/);
  assert.equal(after.work, before.work, 'leveling moves work, it does not change it');
  assert.ok(after.finish >= before.finish);
  const delayed = await state(page, () => window.insysProjects.app.doc.tasks.filter((t) => t.levelDelay).map((t) => t.name));
  assert.ok(delayed.length >= 2, delayed.join(', '));
  // the dialog now offers to clear it
  await page.click('#rail [data-action="level"]');
  await dialogOpen(page);
  assert.match(await page.textContent('#dialogs .dlg'), /Nobody is overloaded/);
  await page.locator('#dialogs .dlg button', { hasText: 'Clear leveling' }).click();
  await dialogGone(page);
  await drawn(page);
  assert.deepEqual((await figures()).over, ['Priya Nair', 'Electricians']);
  assert.equal((await figures()).finish, before.finish);
  assert.deepEqual(s.errors, []);
});

test('Task usage and Resource usage lay work and cost out over time, and the numbers add up', async () => {
  await fresh();
  const f = await figures();
  await view(page, 'task-usage');
  const model = () => state(page, () => {
    const m = window.insysProjects.app.viewObj.model();
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    return { buckets: m.list.length, first: m.list[0].label, rows: m.rows.map((r) => ({ type: r.type, name: r.name, work: Math.round(sum(r.src.work)), cost: Math.round(sum(r.src.cost) * 100) / 100, total: r.total.work, totalCost: Math.round(r.total.cost * 100) / 100 })) };
  });
  let m = await model();
  assert.equal(m.first, '9 Mar');
  const total = m.rows.at(-1);
  assert.equal(total.type, 'total');
  assert.equal(total.work, f.work, 'the work in all the weeks is the work of the project');
  assert.equal(total.cost, f.cost);
  for (const r of m.rows) { assert.equal(r.work, Math.round(r.total), `${r.name}: its weeks add up to its total`); assert.ok(Math.abs(r.cost - r.totalCost) < 0.02, `${r.name}: cost`); }
  // what is on screen is what the model holds
  assert.equal(await page.locator('.usage .u-row.task .u-name .txt').first().textContent(), 'Planning');
  await page.locator('.usage').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await drawn(page);
  assert.equal(await page.locator('.usage .u-row.total .u-total').textContent(), `${(f.work / 60).toLocaleString('en-US')}h`);
  await page.locator('.usage').evaluate((el) => { el.scrollTop = 0; });
  await drawn(page);
  const firstWeek = await page.locator('.usage .u-row[data-r="1"] .u-cell').first().textContent();
  assert.equal(firstWeek, '36h', 'Agree the brief: Sam full time and Priya half time for three days');
  // days, and then cost
  await page.click('#btnZoomIn');
  assert.match(await page.textContent('#statusHint'), /Days$/);
  assert.equal((await model()).first, '9 Mar');
  assert.ok((await model()).buckets > m.buckets * 4);
  await page.click('#btnZoomOut');
  await page.selectOption('#usageShow', 'cost');
  await page.locator('.usage').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await drawn(page);
  assert.equal(await page.locator('.usage .u-row.total .u-total').textContent(), money(f.cost));
  await page.locator('.usage').evaluate((el) => { el.scrollTop = 0; });
  await drawn(page);
  // folding a summary shut hides its tasks here too
  const rowsBefore = (await model()).rows.length;
  await page.click('.usage .u-row[data-r="0"] [data-caret]');
  await drawn(page);
  assert.ok((await model()).rows.length < rowsBefore - 5);
  // resources: one row each with their tasks beneath, and the weeks they are overloaded in red
  await view(page, 'resource-usage');
  m = await model();
  assert.deepEqual(m.rows.filter((r) => r.type === 'resource').map((r) => r.name), f.resources.map((r) => r.name));
  for (const r of m.rows.filter((x) => x.type === 'resource')) assert.equal(r.work, f.resources.find((x) => x.name === r.name).work, r.name);
  await page.selectOption('#usageShow', 'work');
  assert.ok(await page.locator('.usage .u-row.resource.over').count() === 2);
  assert.ok(await page.locator('.usage .u-cell.over').count() >= 1);
  const n = (await model()).rows.length;
  await page.click('.usage .u-row.resource [data-caret]');
  await drawn(page);
  assert.equal((await model()).rows.length, n - 5, 'Sam Rivers is on five tasks');
  assert.deepEqual(s.errors, []);
});

test('the network diagram has a box for every task, arrows for the links, and the critical path in red', async () => {
  await fresh();
  const all = await tasks(page);
  const leaves = all.filter((t) => !t.summary);
  await view(page, 'network');
  assert.equal(await page.locator('.network .nbox').count(), leaves.length);
  assert.equal(await page.locator('.network .nbox.crit').count(), leaves.filter((t) => t.critical).length);
  assert.equal(await page.locator('.network .nbox.mile').count(), 2);
  const lay = await state(page, () => { const l = window.insysProjects.app.viewObj.layout(); return { edges: l.edges.map((e) => [e.a, e.b]), boxes: l.boxes.map((b) => ({ i: b.i, layer: b.layer, slot: b.slot, x: b.x, y: b.y })) }; });
  // every arrow runs from left to right, and no two boxes stand in the same place
  const layer = new Map(lay.boxes.map((b) => [b.i, b.layer]));
  for (const [a, b] of lay.edges) assert.ok(layer.get(a) < layer.get(b), `${a} is left of ${b}`);
  assert.equal(new Set(lay.boxes.map((b) => `${b.layer}/${b.slot}`)).size, lay.boxes.length);
  assert.equal(await page.locator('.network .nlink').count(), lay.edges.length);
  // links to and from a summary are drawn to the tasks that end and start it
  assert.ok(await page.locator('.network .nlink.via').count() >= 2);
  // click to select, arrow keys to walk, Enter or a double-click to open
  await page.locator('.network .nbox', { hasText: 'Strip out' }).click();
  assert.equal(await state(page, () => { const a = window.insysProjects.app; return a.doc.tasks.find((t) => t.id === a.sel.active).name; }), 'Strip out');
  assert.equal(await page.locator('.network .nbox.sel').count(), 1);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('.network .nbox.sel .nname').textContent(), 'Partition walls');
  await page.keyboard.press('Enter');
  await dialogOpen(page);
  assert.match(await page.textContent('#dialogs .dlg h2'), /Partition walls/);
  await page.keyboard.press('Escape');
  await dialogGone(page);
  await page.locator('.network .nbox', { hasText: 'Flooring' }).dblclick();
  await dialogOpen(page);
  assert.match(await page.textContent('#dialogs .dlg h2'), /Flooring/);
  await page.keyboard.press('Escape');
  await dialogGone(page);
  // zoom
  assert.match(await page.textContent('#statusHint'), /100%$/);
  await page.click('#btnZoomOut');
  assert.match(await page.textContent('#statusHint'), /85%$/);
  await page.click('#btnFit');
  assert.match(await page.textContent('#statusHint'), /40%$/);
  assert.deepEqual(s.errors, []);
});

test('the resource graph shows one person against what they can give, with the numbers under the picture', async () => {
  await fresh();
  await view(page, 'graph');
  assert.deepEqual(await page.locator('.graph-list .gres .txt').allTextContents(), ['Sam Rivers', 'Priya Nair', 'Carpenters', 'Electricians', 'Painters', 'Leo Brandt']);
  assert.deepEqual(await page.locator('.graph-list .gres:has(.badge) .txt').allTextContents(), ['Priya Nair', 'Electricians']);
  // it opens on the first one who is overloaded
  assert.equal(await page.textContent('.graph-title h2'), 'Priya Nair');
  assert.match(await page.textContent('.graph-title p'), /over in 1 week/);
  assert.equal(await page.locator('.graph-svg .cbar.over').count(), 1);
  assert.equal(await page.locator('.graph-table .g-row').nth(0).locator('.g-cell').first().textContent(), '150%');
  assert.equal(await page.locator('.graph-table .g-row.overrow .g-cell.over').first().textContent(), '50%');
  assert.match(await page.textContent('.graph-legend'), /Within reach.*Over what there is.*Can give 100%/);
  // another resource, and hours in place of units
  await page.locator('.graph-list .gres', { hasText: 'Electricians' }).click();
  assert.equal(await page.textContent('.graph-title h2'), 'Electricians');
  assert.match(await page.textContent('.graph-legend'), /Can give 200%/);
  const m = await state(page, () => { const g = window.insysProjects.app.viewObj.model(); return { peak: Math.max(...g.peak), over: g.over.filter(Boolean).length, work: g.work.reduce((a, b) => a + b, 0) }; });
  assert.equal(m.peak, 3);
  assert.equal(m.work, 192 * 60);
  assert.equal(await page.locator('.graph-svg .cbar.over').count(), m.over);
  await page.selectOption('#graphShow', 'work');
  assert.match(await page.textContent('.graph-legend'), /Hours available/);
  // the pointer reads out one stretch of time
  const box = await page.locator('.graph-svg').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 100);
  assert.match(await page.textContent('.ix-tip.gantt-tip:not([hidden])'), /9 Mar 2026 to 15 Mar 2026/);
  assert.deepEqual(s.errors, []);
});

test('every report draws from the same figures as the tables', async () => {
  await fresh();
  const f = await figures(), all = await tasks(page);
  await view(page, 'reports');
  assert.equal(await page.textContent('.report-page h1'), 'Office fit-out');
  const tiles = async () => Object.fromEntries(await page.locator('.report-page .tile').evaluateAll((els) => els.map((el) => [el.querySelector('.tlabel').textContent, el.querySelector('.tvalue').textContent])));
  let t = await tiles();
  assert.equal(t.Start, '9 Mar 2026');
  assert.equal(t.Finish, '26 May 2026');
  assert.equal(t.Complete, '0%');
  assert.equal(t['Critical tasks left'], String(all.filter((x) => !x.summary && x.critical).length));
  assert.deepEqual(await page.locator('.report-page section:has(h2:text-is("Phases")) tbody tr td:first-child').allTextContents(), ['Planning', 'Construction', 'Fit-out', 'Handover']);
  await page.click('.report-list [data-report="cost"]');
  t = await tiles();
  assert.equal(t.Cost, `$${Math.round(f.cost).toLocaleString('en-US')}`);
  assert.equal(t['Baseline cost'], 'None');
  assert.equal(await page.locator('.report-page .chart-svg .cline').count(), 1, 'one line without a baseline');
  assert.equal(await page.locator('.report-page section:has(h2:text-is("Cost by phase")) tfoot td').nth(1).textContent(), money(f.cost));
  const running = await page.locator('.report-page section:has(h2:text-is("Cost in each stretch of time")) tbody tr:last-child td').nth(2).textContent();
  assert.equal(running, money(f.cost), 'the running total ends at the cost of the project');
  await page.click('.report-list [data-report="earned"]');
  assert.match(await page.textContent('.report-page .rnone'), /this project has none yet/);
  await page.click('.report-list [data-report="resources"]');
  assert.equal(await page.locator('.report-page .rtable tbody tr').count(), 9);
  assert.match(await page.textContent('.report-page .rlead'), /2 resources are asked for more than there is/);
  assert.equal(await page.locator('.report-page .rtable tfoot td').nth(7).textContent(), money(f.resources.reduce((x, r) => x + r.cost, 0)));
  await page.click('.report-list [data-report="critical"]');
  assert.equal(await page.locator('.report-page .rtable tbody tr').count(), all.filter((x) => !x.summary && x.critical).length);
  await page.click('.report-list [data-report="milestones"]');
  assert.deepEqual(await page.locator('.report-page .rtable tbody tr td:nth-child(2)').allTextContents(), ['Design signed off', 'Move in']);
  // with a baseline the cost report draws both lines and names them
  await page.click('#rail [data-action="baseline"]');
  await dialogOpen(page);
  await ok(page);
  await dialogGone(page);
  await page.click('.report-list [data-report="cost"]');
  assert.equal(await page.locator('.report-page .chart-svg .cline').count(), 2);
  assert.match(await page.textContent('.report-page .graph-legend'), /Plan.*Baseline/);
  assert.deepEqual(s.errors, []);
});

test('Project information moves the start, changes the currency and what a day means', async () => {
  await fresh();
  const before = await tasks(page);
  await page.click('#rail [data-action="project-info"]');
  await dialogOpen(page);
  await field(page, 'Project name').fill('Head office move');
  await field(page, 'Start date').fill('2026-04-06');
  await dialogTab(page, 'options');
  await field(page, 'Currency symbol').fill('€');
  await ok(page);
  await dialogGone(page);
  const after = await tasks(page);
  assert.equal(after[1].start, '2026-04-06T08:00');
  assert.match(await page.textContent('#statusHint'), /^Head office move/);
  assert.match(await page.textContent('#statusFacts'), /Cost €/);
  assert.equal(after.length, before.length);
  await page.click('#btnUndo');
  assert.equal((await tasks(page))[1].start, '2026-03-09T08:00');
  // statistics are there to read
  await page.click('#rail [data-action="project-info"]');
  await dialogOpen(page);
  await dialogTab(page, 'stats');
  assert.match(await page.textContent('#dialogs .dlg [data-pane="stats"]'), /Finish26 May 2026 17:00/);
  await page.keyboard.press('Escape');
  await dialogGone(page);
  assert.deepEqual(s.errors, []);
});

test('columns are chosen in a dialog, kept for next time, and widened by dragging', async () => {
  await fresh();
  const heads = () => page.locator('.gantt-table .gh').evaluateAll((els) => els.map((el) => el.title));
  assert.deepEqual(await heads(), ['ID', 'Indicators', 'Task name', 'Duration', 'Start', 'Finish', 'Predecessors', 'Resources']);
  await page.click('#btnView');
  await pick(page, 'Columns…');
  await dialogOpen(page);
  await page.click('#colShown [data-col="finish"]');
  await page.click('#colAvail [data-col="totalSlack"]');
  await page.click('#colShown [data-col="resources"]');
  await page.click('#colRemove');
  await page.click('#colShown [data-col="totalSlack"]');
  await page.click('#colUp');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await heads(), ['ID', 'Indicators', 'Task name', 'Duration', 'Start', 'Total slack', 'Finish', 'Predecessors']);
  assert.equal(await cellText(page, 18, 'totalSlack'), '6.5 days', 'Network and equipment can slip six and a half days');
  assert.equal(await cellText(page, 17, 'totalSlack'), '0 days');
  // drag the edge of Task name
  const grip = await page.locator('.gantt-table .gh[data-col="name"] .grip').boundingBox();
  const w0 = (await page.locator('.gantt-table .gh[data-col="name"]').boundingBox()).width;
  await page.mouse.move(grip.x + 3, grip.y + 10);
  await page.mouse.down();
  await page.mouse.move(grip.x + 63, grip.y + 10, { steps: 4 });
  await page.mouse.up();
  assert.equal((await page.locator('.gantt-table .gh[data-col="name"]').boundingBox()).width, w0 + 60);
  // both survive closing and opening the app
  await page.reload();
  await page.waitForSelector('html[data-ready="1"]');
  await page.click('[data-action="sample"]');
  await page.waitForSelector('.grid-row');
  assert.deepEqual(await heads(), ['ID', 'Indicators', 'Task name', 'Duration', 'Start', 'Total slack', 'Finish', 'Predecessors']);
  assert.equal((await page.locator('.gantt-table .gh[data-col="name"]').boundingBox()).width, w0 + 60);
  assert.deepEqual(s.errors, []);
});

test('the View menu changes how dates read and the theme', async () => {
  await fresh();
  assert.equal(await cellText(page, 2, 'start'), '9 Mar 2026');
  await page.click('#btnView');
  await pick(page, '2026-03-09');
  assert.equal(await cellText(page, 2, 'start'), '2026-03-09');
  await page.click('#btnView');
  await pick(page, 'Show the time of day');
  assert.equal(await cellText(page, 2, 'start'), '2026-03-09 08:00');
  await typeCell(page, 2, 'start', '2026-03-10 13:00');
  assert.equal((await tasks(page))[1].start, '2026-03-10T13:00');
  await page.click('#btnView');
  await pick(page, 'Dark');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.grid')).backgroundColor);
  assert.equal(bg, 'rgb(34, 34, 33)');
  await page.click('#btnView');
  await pick(page, 'Light');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  assert.deepEqual(s.errors, []);
});
