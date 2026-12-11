// The task table and the Gantt chart, driven as a person would: typing tasks, durations and links,
// the outline, undo, filters, the task dialog and dragging bars. Every project here starts on
// Monday 9 March 2026 with the standard week (Monday to Friday, 08:00 to 12:00 and 13:00 to 17:00).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, state, tasks, taskNamed, run, cell, typeCell, cellText, selectRows, ok, dialogOpen, dialogGone, dialogTab, field, toastText, pick, mouseDrag } from './helpers-ui.mjs';

let s, page;
after(async () => { await s?.close(); });
async function fresh(opts = { blank: '2026-03-09' }) {
  await s?.close();
  s = await launch(opts);
  page = s.page;
}
/** Three tasks typed into the table: Dig 3d, Pour 2d after Dig, Cure 1w a day after Pour. */
async function three() {
  await fresh();
  await typeCell(page, 1, 'name', 'Dig');
  await typeCell(page, 2, 'name', 'Pour');
  await typeCell(page, 3, 'name', 'Cure');
  await typeCell(page, 1, 'duration', '3d');
  await typeCell(page, 2, 'duration', '2d');
  await typeCell(page, 2, 'predecessors', '1');
  await typeCell(page, 3, 'duration', '1w');
  await typeCell(page, 3, 'predecessors', '2FS+1d');
}
const dates = async () => (await tasks(page)).map((t) => `${t.name} ${t.start} ${t.finish}`);

test('typing names, durations and predecessors builds a schedule', async () => {
  await three();
  assert.deepEqual(await dates(), [
    'Dig 2026-03-09T08:00 2026-03-11T17:00',
    'Pour 2026-03-12T08:00 2026-03-13T17:00',
    'Cure 2026-03-17T08:00 2026-03-23T17:00', // a day after Friday evening is Monday evening, so work starts on Tuesday
  ]);
  assert.equal(await cellText(page, 3, 'start'), '17 Mar 2026');
  assert.equal(await cellText(page, 3, 'finish'), '23 Mar 2026');
  assert.equal(await cellText(page, 3, 'duration'), '1 wk');
  assert.equal(await cellText(page, 3, 'predecessors'), '2FS+1 day');
  assert.match(await page.textContent('#statusFacts'), /3 tasks .*Finish 23 Mar 2026/);
  assert.equal(await page.textContent('#statusSaved'), 'Not saved');
  // all three are on the critical path, and the chart draws them so
  assert.deepEqual((await tasks(page)).map((t) => t.critical), [true, true, true]);
  assert.equal(await page.locator('.gantt-svg .gbar.crit').count(), 3);
  assert.equal(await page.locator('.gantt-svg .glink').count(), 2);
  assert.deepEqual(s.errors, []);
});

test('typing on a cell replaces what it holds, Escape gives it up, and a bad value is refused with a reason', async () => {
  await three();
  await cell(page, 1, 'name');
  await page.keyboard.type('Excavate');
  await page.keyboard.press('Enter');
  assert.equal((await tasks(page))[0].name, 'Excavate');
  // Enter moved the cursor down a row
  assert.equal(await state(page, () => window.insysProjects.app.viewObj.grid().cur.k), 1);
  await cell(page, 1, 'name');
  await page.keyboard.type('Nope');
  await page.keyboard.press('Escape');
  assert.equal((await tasks(page))[0].name, 'Excavate');
  await cell(page, 1, 'duration');
  await page.keyboard.press('F2');
  await page.fill('.grid-editor', 'a while');
  await page.keyboard.press('Enter');
  assert.match(await toastText(page), /A duration looks like/);
  assert.equal(await page.locator('.grid-editor').count(), 1, 'the box stays open so the value can be put right');
  await page.fill('.grid-editor', '4h');
  await page.keyboard.press('Enter');
  assert.equal((await tasks(page))[0].finish, '2026-03-09T12:00');
  assert.equal(await cellText(page, 1, 'duration'), '4 hrs');
  assert.deepEqual(s.errors, []);
});

test('undo and redo step through every change, and say what they undo', async () => {
  await three();
  const before = await dates();
  await typeCell(page, 1, 'duration', '10d');
  assert.equal((await tasks(page))[2].finish, '2026-04-01T17:00');
  assert.match(await page.getAttribute('#btnUndo', 'title'), /Undo: Change duration/);
  await page.click('#btnUndo');
  assert.deepEqual(await dates(), before);
  await page.click('#btnRedo');
  assert.equal((await tasks(page))[2].finish, '2026-04-01T17:00');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z'); // the predecessor of Cure
  assert.equal((await tasks(page))[2].start, '2026-03-09T08:00');
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Control+y');
  assert.equal((await tasks(page))[2].finish, '2026-04-01T17:00');
  assert.equal(await page.isDisabled('#btnRedo'), true);
  assert.deepEqual(s.errors, []);
});

test('indenting makes a summary that takes its dates from the tasks under it and can be folded shut', async () => {
  await three();
  await typeCell(page, 4, 'name', 'Handover');
  await selectRows(page, 2, 3);
  await page.click('#btnIndent');
  let all = await tasks(page);
  assert.deepEqual(all.map((t) => [t.name, t.level, t.summary]), [['Dig', 0, true], ['Pour', 1, false], ['Cure', 1, false], ['Handover', 0, false]]);
  // Pour no longer waits for Dig: a task cannot wait for the summary it is under. So Pour starts with the project,
  // and Cure, a day after Pour, ends on Wednesday the 18th
  assert.equal(all[1].preds, '');
  assert.deepEqual([all[0].start, all[0].finish], ['2026-03-09T08:00', '2026-03-18T17:00'], 'the summary spans Pour and Cure');
  assert.match(await toastText(page), /link/i);
  assert.equal(await page.locator('.gantt-svg .gsum').count(), 1);
  // a summary's duration and dates are worked out, not typed
  await cell(page, 1, 'duration');
  await page.keyboard.press('F2');
  assert.equal(await page.locator('.grid-editor').count(), 0);
  // fold it shut and open it again
  await page.click('.grid-row[data-k="0"] [data-caret]');
  await drawn(page);
  assert.deepEqual(await page.locator('.gantt-table .grid-row:not(.blank) .c-name .txt').allTextContents(), ['Dig', 'Handover']);
  await page.click('.grid-row[data-k="0"] [data-caret]');
  await drawn(page);
  assert.equal(await page.locator('.gantt-table .grid-row:not(.blank)').count(), 4);
  // outdent brings them back level
  await selectRows(page, 2, 3);
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  assert.deepEqual((await tasks(page)).map((t) => t.level), [0, 0, 0, 0]);
  assert.deepEqual(s.errors, []);
});

test('the link and unlink buttons join the selected tasks, and a link that would run in a circle is refused', async () => {
  await fresh();
  for (const [k, name] of ['A', 'B', 'C'].entries()) await typeCell(page, k + 1, 'name', name);
  await selectRows(page, 1, 2, 3);
  await page.click('#btnLink');
  assert.deepEqual((await tasks(page)).map((t) => t.preds), ['', '1FS', '2FS']);
  assert.deepEqual((await tasks(page)).map((t) => t.start.slice(0, 10)), ['2026-03-09', '2026-03-10', '2026-03-11']);
  // A cannot also wait for C
  await typeCell(page, 1, 'predecessors', '3');
  assert.match(await toastText(page), /circle|loop/i);
  await page.keyboard.press('Escape');
  assert.equal((await tasks(page))[0].preds, '');
  // the same through the keyboard, and unlinking
  await selectRows(page, 2, 3);
  await page.click('#btnUnlink');
  assert.deepEqual((await tasks(page)).map((t) => t.preds), ['', '1FS', '']);
  await selectRows(page, 3);
  await page.click('#btnUnlink');
  assert.match(await toastText(page), /no links/);
  // other kinds of link and lags are typed in the column
  await typeCell(page, 3, 'predecessors', '1SS+2d, 2FF');
  const c = (await tasks(page))[2];
  assert.equal(c.preds, '1SS,2FF');
  assert.equal(c.start, '2026-03-11T08:00');
  assert.deepEqual(s.errors, []);
});

test('deleting tasks takes their links with them, and the toast offers to undo', async () => {
  await three();
  await selectRows(page, 2);
  await page.click('#btnDelete');
  assert.deepEqual((await tasks(page)).map((t) => t.name), ['Dig', 'Cure']);
  assert.equal((await tasks(page))[1].preds, '');
  assert.match(await toastText(page), /1 task was deleted/);
  await page.locator('#toasts .toast a', { hasText: 'Undo' }).click();
  assert.deepEqual((await tasks(page)).map((t) => `${t.name}:${t.preds}`), ['Dig:', 'Pour:1FS', 'Cure:2FS']);
  // the Delete key works on whole rows too
  await selectRows(page, 1, 2);
  await page.keyboard.press('Delete');
  assert.deepEqual((await tasks(page)).map((t) => t.name), ['Cure']);
  assert.deepEqual(s.errors, []);
});

test('a typed start date holds the task with a constraint, which shows in the indicators and can be taken off', async () => {
  await three();
  await typeCell(page, 1, 'start', '11 Mar 2026');
  let all = await tasks(page);
  assert.equal(all[0].start, '2026-03-11T08:00');
  assert.equal(all[1].start, '2026-03-16T08:00', 'the tasks after it follow');
  assert.match(await toastText(page), /now starts no earlier than that date/);
  assert.equal(await page.locator('.grid-row[data-k="0"] .c-info .ico').count(), 1);
  assert.match(await page.locator('.grid-row[data-k="0"] .c-info .ico').getAttribute('title'), /Start no earlier than 11 Mar 2026/);
  // the constraint is taken off in the task dialog
  await cell(page, 1, 'name');
  await page.click('#btnInfo');
  await dialogOpen(page);
  await dialogTab(page, 'advanced');
  await field(page, 'Constraint').selectOption('asap');
  await ok(page);
  await dialogGone(page);
  all = await tasks(page);
  assert.equal(all[0].start, '2026-03-09T08:00');
  assert.equal(await page.locator('.grid-row[data-k="0"] .c-info .ico').count(), 0);
  // a date that is not one is refused
  await cell(page, 1, 'start');
  await page.keyboard.press('F2');
  await page.fill('.grid-editor', '31 Feb');
  await page.keyboard.press('Enter');
  assert.match(await toastText(page), /is not a date/);
  await page.keyboard.press('Escape');
  assert.deepEqual(s.errors, []);
});

test('the task dialog changes the name, the duration, progress, links, the deadline and the notes in one step', async () => {
  await three();
  await cell(page, 3, 'name');
  await page.keyboard.press('Shift+F2');
  await dialogOpen(page);
  assert.match(await page.textContent('#dialogs .dlg h2'), /Task 3: Cure/);
  await page.getByLabel('Name', { exact: true }).fill('Cure the slab');
  await page.getByRole('textbox', { name: /^Duration/ }).fill('3d');
  await page.getByLabel('Percent complete').fill('50');
  await dialogTab(page, 'predecessors');
  assert.equal(await page.locator('#tiLinks tbody tr').count(), 1);
  await page.click('#tiAddLink');
  const row = page.locator('#tiLinks tbody tr').nth(1);
  await row.getByLabel('Task').selectOption({ label: '1  Dig' });
  await row.getByLabel('Type').selectOption('SS');
  await row.getByLabel('Lag').fill('2d');
  await dialogTab(page, 'advanced');
  await page.getByLabel('Deadline').fill('2026-03-18');
  await dialogTab(page, 'notes');
  await page.fill('#tiNotes', 'Keep it wet for three days.');
  await ok(page);
  await dialogGone(page);
  const t = await taskNamed(page, 'Cure the slab');
  assert.equal(t.preds, '1SS,2FS');
  assert.equal(t.duration, 3 * 480);
  assert.equal(t.percent, 50);
  assert.equal(t.start, '2026-03-17T08:00');
  assert.equal(t.finish, '2026-03-19T17:00');
  const stored = await state(page, () => { const d = window.insysProjects.app.doc; return d.tasks[2]; });
  assert.equal(stored.notes, 'Keep it wet for three days.');
  assert.equal(stored.deadline.slice(0, 10), '2026-03-18');
  // it finishes after its deadline: a warning in the indicators
  assert.match(await page.locator('.grid-row[data-k="2"] .c-info .ico.bad').first().getAttribute('title'), /after its deadline of 18 Mar 2026/);
  // all of it is one step back
  await page.click('#btnUndo');
  assert.equal((await tasks(page))[2].name, 'Cure');
  assert.equal((await tasks(page))[2].preds, '2FS');
  assert.deepEqual(s.errors, []);
});

test('progress typed in the table marks work as done from the start of the task', async () => {
  await fresh({ blank: '2026-03-09', prefs: { columns: { gantt: ['id', 'info', 'name', 'duration', 'percent', 'start', 'finish', 'actualStart', 'actualFinish'] } } });
  await typeCell(page, 1, 'name', 'Build');
  await typeCell(page, 1, 'duration', '4d');
  await typeCell(page, 1, 'percent', '50');
  assert.equal(await cellText(page, 1, 'percent'), '50%');
  assert.equal(await cellText(page, 1, 'actualStart'), '9 Mar 2026');
  assert.equal(await cellText(page, 1, 'actualFinish'), '');
  assert.equal(await page.locator('.gantt-svg .gprog').count(), 1);
  await typeCell(page, 1, 'percent', '100%');
  assert.equal(await cellText(page, 1, 'actualFinish'), '12 Mar 2026');
  assert.equal(await page.locator('.grid-row[data-k="0"] .c-info .ico.good').count(), 1, 'a tick in the indicators');
  await typeCell(page, 1, 'percent', '120');
  assert.match(await toastText(page), /0 (and|to) 100/);
  await page.keyboard.press('Escape');
  assert.deepEqual(s.errors, []);
});

test('filters and the Find box narrow the table, and a new task clears them so that it can be seen', async () => {
  await fresh({ fixed: '2026-03-09' });
  const all = await tasks(page);
  assert.equal(all.length, 23);
  const names = () => page.locator('.gantt-table .grid-row:not(.blank) .c-name .txt').allTextContents();
  await page.selectOption('#filterSelect', 'milestones');
  await drawn(page);
  assert.deepEqual(await names(), ['Planning', 'Design signed off', 'Handover', 'Move in'], 'the milestones, under their summaries');
  await page.selectOption('#filterSelect', 'critical');
  await drawn(page);
  const crit = all.filter((t) => t.critical).map((t) => t.name);
  assert.deepEqual(await names(), crit);
  assert.ok(crit.length > 5 && crit.length < 23);
  await page.selectOption('#filterSelect', 'all');
  await page.fill('#filterText', 'electrical');
  await drawn(page);
  assert.deepEqual(await names(), ['Construction', 'Electrical first fix', 'Electrical second fix']);
  // the rows keep their own numbers
  assert.deepEqual(await page.locator('.gantt-table .grid-row:not(.blank) .c-id .txt').allTextContents(), ['7', '10', '15']);
  // people too: the tasks of one resource
  await page.fill('#filterText', '');
  await page.selectOption('#filterSelect', { label: 'Assigned to Painters' });
  await drawn(page);
  assert.deepEqual(await names(), ['Construction', 'Painting', 'Handover', 'Snagging']);
  await page.click('#btnNewTask');
  await page.waitForSelector('.grid-editor');
  assert.equal(await page.inputValue('#filterSelect'), 'all');
  await page.keyboard.press('Escape');
  assert.equal((await tasks(page)).length, 24);
  assert.deepEqual(s.errors, []);
});

test('tasks are copied and pasted as whole rows, and lines of text paste as new tasks', async () => {
  await three();
  await selectRows(page, 1, 2);
  const copied = await state(page, () => {
    const data = new DataTransfer();
    const e = new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true });
    document.querySelector('.grid').dispatchEvent(e);
    window.__clip = data.getData('text/plain');
    return window.__clip;
  });
  assert.equal(copied, 'Dig\t3 days\t9 Mar 2026\t11 Mar 2026\nPour\t2 days\t12 Mar 2026\t13 Mar 2026');
  await cell(page, 4, 'name'); // the first empty row
  const paste = (text) => state(page, (text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.querySelector('.grid').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  await paste(copied);
  await drawn(page);
  let all = await tasks(page);
  assert.deepEqual(all.map((t) => t.name), ['Dig', 'Pour', 'Cure', 'Dig', 'Pour']);
  assert.equal(all[4].preds, '4FS', 'the link between the two copies comes along');
  assert.equal(all[3].preds, '');
  assert.equal(all[4].duration, 960);
  // text from another program: one task for each line
  await cell(page, 6, 'name');
  await paste('Inspect\t1 day\nSign off\nMove in');
  await drawn(page);
  all = await tasks(page);
  assert.deepEqual(all.slice(5).map((t) => t.name), ['Inspect', 'Sign off', 'Move in']);
  await page.click('#btnUndo');
  assert.equal((await tasks(page)).length, 5);
  assert.deepEqual(s.errors, []);
});

test('a bar is dragged to move the task, its end to change the duration, and onto another row to link', async () => {
  await fresh();
  for (const [k, name] of ['A', 'B'].entries()) { await typeCell(page, k + 1, 'name', name); await typeCell(page, k + 1, 'duration', '3d'); }
  const a = (await tasks(page))[0], b = (await tasks(page))[1];
  const box = async (id, what = '.gbar') => page.locator(`.gantt-svg .gtask[data-task="${id}"] ${what}`).first().boundingBox();
  const dayPx = await state(page, () => 24); // the zoom the chart starts at: days, small
  // move A two days later
  let r = await box(a.id);
  await mouseDrag(page, { x: r.x + 10, y: r.y + r.height / 2 }, { x: r.x + 10 + dayPx * 2, y: r.y + r.height / 2 });
  await drawn(page);
  assert.equal((await tasks(page))[0].start, '2026-03-11T08:00');
  assert.equal((await tasks(page))[0].finish, '2026-03-13T17:00');
  // stretch B by its end to five working days (the end goes from Wednesday to Friday)
  r = await box(b.id, '.ghandle');
  await mouseDrag(page, { x: r.x + r.width / 2, y: r.y + r.height / 2 }, { x: r.x + r.width / 2 + dayPx * 2, y: r.y + r.height / 2 });
  await drawn(page);
  assert.equal((await tasks(page))[1].duration, 5 * 480);
  assert.equal((await tasks(page))[1].finish, '2026-03-13T17:00');
  // drag from A down onto B: B now waits for A
  r = await box(a.id);
  const rb = await box(b.id);
  await mouseDrag(page, { x: r.x + r.width / 2, y: r.y + r.height / 2 }, { x: r.x + r.width / 2 + 3, y: rb.y + rb.height / 2 }, 12);
  await drawn(page);
  assert.equal((await tasks(page))[1].preds, '1FS');
  assert.equal((await tasks(page))[1].start, '2026-03-16T08:00');
  // a double-click on a bar opens the task, on a link the link
  r = await box(b.id);
  await page.mouse.dblclick(r.x + 12, r.y + r.height / 2);
  await dialogOpen(page);
  assert.match(await page.textContent('#dialogs .dlg h2'), /Task 2: B/);
  await page.keyboard.press('Escape');
  await dialogGone(page);
  assert.deepEqual(s.errors, []);
});

test('zooming changes how much time the chart shows, and Fit brings the whole project into view', async () => {
  await fresh({ fixed: '2026-03-09' });
  const label = async () => (await page.textContent('#statusHint')).split('·').pop().trim();
  assert.equal(await label(), 'Days, small');
  await page.click('#btnZoomIn');
  assert.equal(await label(), 'Days');
  await page.click('#btnZoomOut');
  await page.click('#btnZoomOut');
  assert.equal(await label(), 'Weeks');
  await page.click('#btnFit');
  await drawn(page);
  const seen = await state(page, () => {
    const body = document.querySelector('.gantt-body'), bars = [...document.querySelectorAll('.gantt-svg .gtask')].map((g) => g.getBoundingClientRect());
    const box = body.getBoundingClientRect();
    return { first: Math.min(...bars.map((b) => b.left)) >= box.left, last: Math.max(...bars.map((b) => b.left)) <= box.right, n: bars.length };
  });
  assert.deepEqual(seen, { first: true, last: true, n: 23 });
  // the critical path can be switched off
  assert.ok(await page.locator('.gantt-svg .gbar.crit').count() > 3);
  await page.click('#btnCritical');
  await drawn(page); // the chart draws itself again on the next frame
  assert.equal(await page.locator('.gantt-svg .gbar.crit').count(), 0);
  assert.equal(await page.getAttribute('#btnCritical', 'aria-pressed'), 'false');
  await page.click('#btnCritical');
  assert.deepEqual(s.errors, []);
});
