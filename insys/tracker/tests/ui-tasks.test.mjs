// Drives the real window: starting a workspace, adding and changing tasks in the list,
// the details panel, filters, search, undo and the bin.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, rest, openTask, task, taskNamed, liveCount, scope, view, menu, pick, ok, dialogGone, toastText, stateOf } from './helpers-ui.mjs';

let s, page;
before(async () => { s = await launch(); page = s.page; });
after(async () => { await s.close(); });
const noErrors = () => assert.deepEqual(s.errors, [], 'the page reported no errors');

test('the welcome card starts a sample workspace with three projects', async () => {
  const fresh = await launch({ sample: null });
  try {
    assert.equal(await fresh.page.isVisible('#welcome .card'), true);
    assert.equal(await fresh.page.isHidden('#sidebar'), true);
    await fresh.page.click('[data-action="start-sample"]');
    await fresh.page.waitForSelector('#pane-work .nav');
    assert.deepEqual(await fresh.page.locator('#pane-work .nav .grow').allTextContents(), ['My work', 'All tasks', 'Website relaunch', 'Spring campaign', 'Office']);
    assert.equal(await fresh.page.isHidden('#welcome'), true);
    assert.deepEqual(fresh.errors, []);
  } finally { await fresh.close(); }
});

test('every view draws in every place without an error, in light and in dark', async () => {
  for (const dark of [false, true]) {
    const w = dark ? await launch({ dark: true }) : s;
    try {
      assert.equal(await w.page.evaluate(() => document.documentElement.dataset.theme), dark ? 'dark' : 'light');
      for (const place of ['my', 'all', 'Website relaunch', 'Spring campaign']) {
        await scope(w.page, place);
        for (const v of ['overview', 'list', 'board', 'timeline', 'calendar', 'sprints', 'workload', 'reports']) {
          await view(w.page, v);
          assert.ok(await w.page.locator('#view > *').count() > 0, `${v} in ${place} drew something`);
          // nothing spills out of the window sideways
          assert.ok(await w.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${v} in ${place} fits the window`);
        }
      }
      assert.deepEqual(w.errors, []);
    } finally { if (dark) await w.close(); }
  }
});

test('typing in the last row of the list adds tasks, one after another', async () => {
  await scope(page, 'Website relaunch'); await view(page, 'list');
  const before = await liveCount(page);
  await page.fill('.adder[data-adder="end"]', 'Check the cookie banner');
  await page.keyboard.press('Enter');
  await drawn(page);
  // the cursor is back in the box, ready for the next one
  assert.equal(await page.evaluate(() => document.activeElement.dataset.adder), 'end');
  await page.keyboard.type('Write the privacy page @ben #frontend !high');
  await page.keyboard.press('Enter');
  await drawn(page);
  assert.equal(await liveCount(page), before + 2);
  const a = await taskNamed(page, 'Check the cookie banner');
  assert.equal(a.statusName, 'Backlog');
  const b = await taskNamed(page, 'Write the privacy page');
  assert.ok(b, 'the words after @, # and ! were taken as assignee, label and priority');
  assert.equal(b.assigneeName, 'Ben Okafor'); assert.deepEqual(b.labelNames, ['frontend']); assert.equal(b.priority, 'high');
  assert.equal(await page.locator(`.row[data-key="${b.key}"] .title`).textContent(), 'Write the privacy page');
  noErrors();
});

test('the New task dialog (N) makes a task with every field filled in', async () => {
  await rest(page);
  await page.keyboard.press('n');
  await page.waitForSelector('#ntTitle');
  await ok(page);
  assert.match(await page.locator('.dlg .error').textContent(), /Give the task a name/);
  await page.fill('#ntTitle', 'Prepare the launch email');
  await page.selectOption('#ntProject', { label: 'Spring campaign' });
  await page.selectOption('#ntPriority', 'urgent');
  await page.selectOption('#ntAssignee', { label: 'Dev Patel' });
  await page.fill('#ntStart', '2027-01-04'); await page.fill('#ntDue', '2027-01-06');
  await page.fill('#ntEstimate', '2,5');
  await page.fill('#ntDesc', 'See https://example.com/brief for the brief.');
  await ok(page); await dialogGone(page);
  const t = await taskNamed(page, 'Prepare the launch email');
  assert.equal(t.key.split('-')[0], 'SPR');
  assert.deepEqual([t.priority, t.assigneeName, t.start, t.due, t.estimate], ['urgent', 'Dev Patel', '2027-01-04', '2027-01-06', 2.5]);
  assert.match(await toastText(page), new RegExp(`Added ${t.key}`));
});

test('cells of the list change a task in place: status, person, priority, date, progress, name', async () => {
  await scope(page, 'Website relaunch'); await view(page, 'list');
  const row = page.locator('.row[data-key="WEB-9"]');
  await row.locator('[data-cell="status"]').click(); await pick(page, 'In progress');
  assert.equal((await task(page, 'WEB-9')).statusName, 'In progress');
  await row.locator('[data-cell="assignee"]').click(); await pick(page, 'Dev Patel');
  assert.equal((await task(page, 'WEB-9')).assigneeName, 'Dev Patel');
  await row.locator('[data-cell="priority"]').click(); await pick(page, 'Urgent');
  assert.equal((await task(page, 'WEB-9')).priority, 'urgent');
  await row.locator('[data-cell="due"]').click();
  await page.locator('#menus .menu input[type="text"]').fill('2027-02-12'); await page.keyboard.press('Enter'); await drawn(page);
  assert.equal((await task(page, 'WEB-9')).due, '2027-02-12');
  await row.locator('[data-cell="progress"]').click(); await pick(page, '50%');
  assert.equal((await task(page, 'WEB-9')).progress, 50);
  // A double-click on the name, at a person's speed. Each of its two clicks also opens the details panel and
  // draws the list again, and the box to type in has to still be there afterwards, holding the keyboard.
  const renameBox = page.locator('.row[data-key="WEB-9"] input.rename');
  const typingIn = () => page.evaluate(() => document.activeElement.className);
  await row.locator('.title').dblclick({ delay: 60 }); await drawn(page); await page.waitForTimeout(150); await drawn(page);
  assert.equal(await renameBox.count(), 1, 'the box for the new name stays after the double-click');
  assert.equal(await typingIn(), 'rename');
  await page.keyboard.type('Wire the interface'); // the old name was selected, so typing replaces it
  // the list is drawn again while the name is half typed (another change coming in): nothing typed is lost
  await page.evaluate(() => window.insysApp.app.render()); await drawn(page);
  assert.equal(await renameBox.inputValue(), 'Wire the interface');
  assert.equal(await typingIn(), 'rename');
  assert.equal((await task(page, 'WEB-9')).title, 'Connect the interface to the API', 'a half-typed name is not kept by a redraw');
  await page.keyboard.type(' to the API'); await page.keyboard.press('Enter'); await drawn(page);
  assert.equal((await task(page, 'WEB-9')).title, 'Wire the interface to the API');
  assert.equal(await renameBox.count(), 0);
  // Escape leaves the name as it was
  await page.locator('.row[data-key="WEB-9"]').focus(); await page.keyboard.press('F2'); await page.keyboard.type('Not this'); await page.keyboard.press('Escape'); await drawn(page);
  assert.equal((await task(page, 'WEB-9')).title, 'Wire the interface to the API');
  assert.equal(await page.locator('input.rename').count(), 0);
  // the round box finishes a task, and it leaves the list of open work
  await row.locator('.donebox').click(); await drawn(page);
  assert.equal((await task(page, 'WEB-9')).done, true);
  assert.equal((await task(page, 'WEB-9')).progress, 100);
  assert.equal(await page.locator('.row[data-key="WEB-9"]').count(), 0);
  noErrors();
});

test('undo and redo walk back and forth through the changes', async () => {
  await rest(page);
  await page.keyboard.press('Control+z'); await drawn(page);
  assert.equal((await task(page, 'WEB-9')).done, false);
  assert.match(await toastText(page), /Undone: Finish task/);
  await page.keyboard.press('Control+z'); await drawn(page);
  assert.equal((await task(page, 'WEB-9')).title, 'Connect the interface to the API');
  await page.click('#btnRedo'); await drawn(page);
  assert.equal((await task(page, 'WEB-9')).title, 'Wire the interface to the API');
  assert.match(await page.getAttribute('#btnUndo', 'title'), /Undo: Rename task/);
});

test('ticked tasks change together, and deleted tasks wait in the bin', async () => {
  await page.locator('.row[data-key="WEB-18"] .check input').click();
  await page.locator('.row[data-key="WEB-19"] .check input').click(); await drawn(page);
  assert.match(await page.locator('.bulk b').textContent(), /2 selected/);
  await page.click('.bulk [data-bulk="assignee"]'); await pick(page, 'Chloe Martin');
  await page.click('.bulk [data-bulk="priority"]'); await pick(page, 'High');
  for (const k of ['WEB-18', 'WEB-19']) { const t = await task(page, k); assert.deepEqual([t.assigneeName, t.priority], ['Chloe Martin', 'high']); }
  const before = await liveCount(page);
  await page.click('.bulk [data-bulk="delete"]'); await drawn(page);
  assert.equal(await liveCount(page), before - 2);
  assert.match(await toastText(page), /2 tasks moved to the bin/);
  await menu(page, 'more', 'bin');
  await page.waitForSelector('.dlg');
  assert.match(await page.locator('.dlg').textContent(), /Dark mode for the dashboard/);
  await page.locator('.dlg .erow.bin[data-key="WEB-18"] button').click();
  await drawn(page);
  assert.ok(await task(page, 'WEB-18'), 'the task came back from the bin');
  assert.equal(await task(page, 'WEB-19'), null);
  await page.keyboard.press('Escape'); await dialogGone(page);
  noErrors();
});

test('the filter box narrows the list, and a filter can be kept in the side panel', async () => {
  await scope(page, 'all'); await view(page, 'list');
  const all = await page.locator('.rows .row').count();
  await page.fill('#filterBox', '@ben !urgent'); await page.waitForTimeout(260); await drawn(page);
  const keys = await page.locator('.rows .row').evaluateAll((els) => els.map((e) => e.dataset.key));
  assert.ok(keys.length > 0 && keys.length < all);
  for (const k of keys) { const t = await task(page, k); assert.deepEqual([t.assigneeName, t.priority], ['Ben Okafor', 'urgent']); }
  await page.click('[data-action="save-filter"]');
  await page.waitForSelector('.dlg');
  await page.locator('.dlg input[type="text"]').first().fill('Ben, urgent');
  await ok(page); await dialogGone(page);
  await page.click('#sidebar .tab[data-tab="filters"]');
  assert.equal(await page.locator('#pane-filters .nav', { hasText: 'Ben, urgent' }).count(), 1);
  // the saved filter is a place of its own
  await page.fill('#filterBox', ''); await page.waitForTimeout(260);
  await page.locator('#pane-filters .nav', { hasText: 'Ben, urgent' }).click(); await drawn(page);
  assert.deepEqual((await page.locator('.rows .row').evaluateAll((els) => els.map((e) => e.dataset.key))).sort(), [...keys].sort());
  assert.equal(await page.locator('#scopeTitle').textContent(), 'Ben, urgent');
  // a quick filter
  await page.locator('#pane-filters .nav', { hasText: 'Overdue' }).click(); await drawn(page);
  assert.equal(await page.inputValue('#filterBox'), 'is:overdue');
  await page.click('#sidebar .tab[data-tab="work"]');
  await page.fill('#filterBox', 'zzzz-nothing'); await page.waitForTimeout(260); await drawn(page);
  assert.match(await page.locator('.empty.big').textContent(), /No task matches this filter/);
  await page.fill('#filterBox', ''); await page.waitForTimeout(260);
  noErrors();
});

test('grouping and sorting rearrange the list', async () => {
  await scope(page, 'Spring campaign'); await view(page, 'list');
  await page.selectOption('#optGroup', 'assignee'); await drawn(page);
  const groups = await page.locator('.ghead b').allTextContents();
  assert.ok(groups.length >= 2, `grouped by person: ${groups}`);
  await page.selectOption('#optGroup', 'none');
  await page.selectOption('#optSort', 'due'); await drawn(page);
  const dues = [];
  for (const k of await page.locator('.rows .row').evaluateAll((els) => els.map((e) => e.dataset.key))) dues.push((await task(page, k)).due || '9999');
  assert.deepEqual(dues, [...dues].sort(), 'earliest due date first');
  await page.selectOption('#optSort', 'manual'); await drawn(page);
});

test('the details panel edits everything about a task', async () => {
  await scope(page, 'Website relaunch'); await view(page, 'list');
  await openTask(page, 'WEB-11');
  const d = page.locator('#detail');
  // progress and estimate
  await page.locator('#detailProgress').evaluate((el) => { el.value = '30'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await drawn(page);
  assert.equal((await task(page, 'WEB-11')).progress, 30, await toastText(page));
  await page.fill('#detailEstimate', '12'); await page.keyboard.press('Enter'); await drawn(page);
  assert.equal((await task(page, 'WEB-11')).estimate, 12);
  // description, with a link that is drawn as a link
  await page.click('#detailDesc');
  await page.fill('#detailDesc textarea', 'Run the **full** pass.\nPlan: https://example.com/plan');
  await rest(page); await drawn(page);
  assert.match((await task(page, 'WEB-11')).description, /full/);
  assert.equal(await page.locator('#detailDesc a[href="https://example.com/plan"]').count(), 1);
  assert.equal(await page.locator('#detailDesc b, #detailDesc strong').count(), 1);
  // subtask
  await page.fill('#subAdd', 'Test on a phone'); await page.keyboard.press('Enter'); await drawn(page);
  assert.equal((await taskNamed(page, 'Test on a phone')).parentKey, 'WEB-11');
  // checklist
  const before = (await task(page, 'WEB-11')).checklist.length;
  await page.fill('#chkAdd', 'Clear the cache first'); await page.keyboard.press('Enter'); await drawn(page);
  assert.equal((await task(page, 'WEB-11')).checklist.length, before + 1);
  await d.locator('label.srow input[type="checkbox"]').first().check(); await drawn(page);
  assert.equal((await task(page, 'WEB-11')).checklist.filter((c) => c.done).length, 1);
  // a comment
  await page.fill('#commentBox', 'Staging is ready for this.');
  await page.click('[data-action="post-comment"]'); await drawn(page);
  const t = await task(page, 'WEB-11');
  assert.equal(t.comments[t.comments.length - 1].text, 'Staging is ready for this.');
  // time
  await page.click('[data-action="log-time"]');
  await page.waitForSelector('.dlg');
  await page.locator('.dlg input[name="hours"]').fill('1.5');
  await ok(page); await dialogGone(page);
  assert.equal((await task(page, 'WEB-11')).time.reduce((n, x) => n + x.hours, 0), 1.5);
  // a link to another task: this one now also waits for WEB-8
  await page.click('[data-action="add-dep"]');
  await page.waitForSelector('.dlg .pick-list');
  await page.locator('.dlg input[type="text"]').fill('WEB-8');
  await page.locator('.dlg .pick[data-key="WEB-8"]').click(); await dialogGone(page);
  assert.ok((await task(page, 'WEB-11')).depKeys.includes('WEB-8'));
  // history lists what happened
  await page.click('.dtabs [data-tab="history"]'); await drawn(page);
  const history = await d.locator('.dbody').textContent();
  assert.match(history, /changed the progress from 0 to 30/);
  // Escape closes the panel
  await rest(page);
  await page.keyboard.press('Escape'); await drawn(page);
  assert.equal(await page.isHidden('#detail'), true);
  noErrors();
});

test('a task cannot wait for a task that waits for it', async () => {
  // WEB-9 holds up nothing that WEB-7 needs, but WEB-9 waits for WEB-7: the reverse link must be refused
  await openTask(page, 'WEB-7');
  await page.click('[data-action="add-dep"]');
  await page.waitForSelector('.dlg .pick-list');
  const offered = await page.locator('.dlg .pick').evaluateAll((els) => els.map((e) => e.dataset.key));
  if (offered.includes('WEB-9')) {
    await page.locator('.dlg .pick[data-key="WEB-9"]').click(); await dialogGone(page);
    assert.match(await toastText(page), /circle|loop|waits for/i);
  } else await page.keyboard.press('Escape');
  assert.ok(!(await task(page, 'WEB-7')).depKeys.includes('WEB-9'));
  await rest(page);
  await page.keyboard.press('Escape');
});

test('search (Ctrl+K) finds tasks and runs commands', async () => {
  await page.keyboard.press('Control+k');
  await page.waitForSelector('#paletteInput');
  await page.keyboard.type('release notes');
  await page.waitForSelector('.pal-item');
  assert.match(await page.locator('.pal-item').first().textContent(), /Write the release notes/);
  await page.keyboard.press('Enter'); await drawn(page);
  assert.equal(await stateOf(page, () => { const { app } = window.insysApp; return app.index.key(app.index.task(app.detailId)); }), 'WEB-14');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('go to board');
  await page.keyboard.press('Enter'); await drawn(page);
  assert.equal(await stateOf(page, () => window.insysApp.app.view), 'board');
  noErrors();
});

test('the workspace is still there after closing and opening the window', async () => {
  await stateOf(page, () => window.insysApp.saveNow());
  const count = await liveCount(page);
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]');
  await page.waitForSelector('#pane-work .nav');
  assert.equal(await liveCount(page), count);
  assert.equal((await task(page, 'WEB-9')).title, 'Wire the interface to the API');
  assert.equal(await page.locator('#statusSaved').textContent(), 'Saved in this browser');
});
