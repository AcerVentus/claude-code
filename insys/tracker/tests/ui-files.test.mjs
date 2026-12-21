// Files and settings through the real window: export and import (CSV, Excel, calendar,
// Microsoft Project), saving a copy of the workspace and opening it again, project and
// workspace settings, rules, templates, people and labels.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, drawn, task, taskNamed, liveCount, scope, view, menu, pick, ok, dialogGone, toastText, stateOf, download, choose } from './helpers-ui.mjs';
import { parseCsv } from '../app/js/core/csv.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const python = process.env.PYTHON || 'python3';
const check = (kind, file) => JSON.parse(execFileSync(python, [path.join(here, 'check_files.py'), kind, file]).toString());
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-tracker-ui-'));
let s, page;
before(async () => { s = await launch(); page = s.page; });
after(async () => { await s.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const noErrors = () => assert.deepEqual(s.errors, [], 'the page reported no errors');
const projectTasks = () => stateOf(page, () => { const { app } = window.insysApp, idx = app.index; return idx.outline(app.project.id).map((r) => ({ key: idx.key(r.task), title: r.task.title, due: idx.rollup(r.task).due, start: idx.rollup(r.task).start })); });

test('export as CSV, then bring the file back in as a new project', async () => {
  await scope(page, 'Website relaunch'); await view(page, 'list');
  const tasks = await projectTasks();
  const csv = await download(page, () => menu(page, 'file', 'export-csv'));
  assert.equal(csv.name, 'Website relaunch.csv');
  const rows = parseCsv(csv.data.toString('utf8').replace(/^﻿/, ''));
  assert.equal(rows.length - 1, tasks.length);
  const col = (name) => rows[0].indexOf(name);
  assert.ok(col('Title') >= 0 && col('Status') >= 0 && col('Assignee') >= 0 && col('Due') >= 0, `columns: ${rows[0]}`);
  assert.deepEqual(rows.slice(1).map((r) => r[col('Title')]), tasks.map((t) => t.title));
  // back in, into a project named after the file
  const file = path.join(tmp, 'Relaunch copy.csv');
  fs.writeFileSync(file, csv.data);
  const before = await liveCount(page);
  await choose(page, () => menu(page, 'file', 'import'), file);
  await page.waitForSelector('.dlg #imProject');
  assert.match(await page.locator('.dlg h2').textContent(), new RegExp(`Bring in ${tasks.length} rows from Relaunch copy.csv`));
  // the columns were recognised by their names
  assert.equal(await page.locator('.dlg select[data-field="title"]').inputValue(), String(col('Title')));
  assert.equal(await page.locator('.dlg select[data-field="due"]').inputValue(), String(col('Due')));
  await page.selectOption('#imProject', '');
  await ok(page); await dialogGone(page); await drawn(page);
  assert.equal(await liveCount(page), before + tasks.length);
  assert.equal(await stateOf(page, () => window.insysApp.app.project.name), 'Relaunch copy');
  const back = await projectTasks();
  assert.deepEqual(back.map((t) => t.title).sort(), tasks.map((t) => t.title).sort());
  const dueOf = (list) => Object.fromEntries(list.map((t) => [t.title, t.due]));
  assert.deepEqual(dueOf(back), dueOf(tasks), 'every due date came through');
  // subtasks are still under their parents, statuses and people were matched
  const a = await taskNamed(page, 'Build the user interface');
  assert.ok(a);
  const copy = await stateOf(page, () => { const { app } = window.insysApp, idx = app.index; const t = idx.tasksOf(app.project.id).find((x) => x.title === 'Build the user interface'); const p = idx.parentOf(t); return { parent: p && p.title, status: app.project.statuses.find((x) => x.id === t.status).name, who: (idx.person(t.assignee) || {}).name }; });
  assert.deepEqual(copy, { parent: 'Build', status: 'In review', who: 'Chloe Martin' });
  assert.match(await toastText(page), new RegExp(`Brought in ${tasks.length} tasks`));
  noErrors();
});

test('a CSV from another tool: columns are matched by hand, new people and labels are made', async () => {
  const file = path.join(tmp, 'from-elsewhere.csv');
  fs.writeFileSync(file, 'Summary;Owner;Deadline;Tags;State\n"Order the banners; two sizes";Zoe Lindqvist;24/12/2026;print, urgent;Doing\nBrief the agency;;03/01/2027;;Open\n;;;;\n', 'utf8');
  await scope(page, 'Spring campaign'); await view(page, 'list');
  const before = await liveCount(page);
  await choose(page, () => menu(page, 'file', 'import'), file);
  await page.waitForSelector('.dlg #imProject');
  assert.equal(await page.locator('#imProject').inputValue(), await stateOf(page, () => window.insysApp.app.project.id), 'the project on screen is offered first');
  assert.equal(await page.locator('.dlg select[data-field="title"]').inputValue(), '0');
  await page.locator('.dlg select[data-field="assignee"]').selectOption({ label: 'Owner' });
  await page.locator('.dlg select[data-field="due"]').selectOption({ label: 'Deadline' });
  await page.locator('.dlg select[data-field="labels"]').selectOption({ label: 'Tags' });
  await page.locator('.dlg select[data-field="status"]').selectOption({ label: 'State' });
  await ok(page); await dialogGone(page); await drawn(page);
  assert.equal(await liveCount(page), before + 2);
  const t = await taskNamed(page, 'Order the banners; two sizes');
  assert.deepEqual([t.assigneeName, t.due, t.labelNames.sort(), t.statusName], ['Zoe Lindqvist', '2026-12-24', ['print', 'urgent'], 'Doing']);
  assert.equal((await taskNamed(page, 'Brief the agency')).due, '2027-01-03');
  assert.ok(await stateOf(page, () => window.insysApp.app.state.people.some((p) => p.name === 'Zoe Lindqvist')));
  // one Undo takes the whole import back
  await page.locator('#toasts .toast a', { hasText: 'Undo' }).last().click(); await drawn(page);
  assert.equal(await liveCount(page), before);
  assert.equal(await stateOf(page, () => window.insysApp.app.state.people.some((p) => p.name === 'Zoe Lindqvist')), false);
  noErrors();
});

test('export as an Excel workbook and as calendar events, read by other programs', async () => {
  await scope(page, 'Website relaunch'); await view(page, 'list');
  const tasks = await projectTasks();
  const x = await download(page, () => menu(page, 'file', 'export-xlsx'));
  assert.equal(x.name, 'Website relaunch.xlsx');
  const book = check('xlsx', x.path);
  assert.deepEqual(Object.keys(book), ['Tasks', 'Time']);
  assert.equal(book.Tasks.rows.length - 1, tasks.length);
  assert.equal(book.Tasks.bold, true, 'the heading row is bold');
  assert.ok(book.Tasks.freeze, 'the heading row stays in view');
  const head = book.Tasks.rows[0];
  const due = book.Tasks.rows.slice(1).map((r) => r[head.indexOf('Due')]);
  assert.deepEqual(due, tasks.map((t) => t.due), 'due dates are real dates in the workbook');
  assert.ok(book.Time.rows.length > 1);
  const c = await download(page, () => menu(page, 'file', 'export-ics'));
  assert.equal(c.name, 'Website relaunch.ics');
  const { events } = check('ics', c.path);
  const dated = tasks.filter((t) => t.due || t.start);
  assert.ok(events.length >= 5 && events.length <= dated.length, `${events.length} events for ${dated.length} tasks with dates`);
  assert.ok(events.every((e) => e.summary && e.start));
  noErrors();
});

test('export as Microsoft Project XML and bring it back in as a project with its links', async () => {
  const links = await stateOf(page, () => { const { app } = window.insysApp, idx = app.index; return idx.tasksOf(app.project.id).reduce((n, t) => n + t.deps.filter((d) => idx.task(d.id) && !idx.task(d.id).deletedAt).length, 0); });
  const tasks = await projectTasks();
  const x = await download(page, () => menu(page, 'file', 'export-mspdi'));
  assert.equal(x.name, 'Website relaunch.xml');
  assert.match(x.data.toString('utf8').slice(0, 300), /<Project xmlns="http:\/\/schemas\.microsoft\.com\/project">/);
  const file = path.join(tmp, 'Relaunch plan.xml');
  fs.writeFileSync(file, x.data);
  await choose(page, () => menu(page, 'file', 'import'), file);
  await page.waitForFunction(() => window.insysApp.app.project && window.insysApp.app.project.name !== 'Website relaunch');
  await drawn(page);
  const back = await projectTasks();
  assert.equal(back.length, tasks.length);
  assert.deepEqual(back.map((t) => [t.title, t.start, t.due]), tasks.map((t) => [t.title, t.start, t.due]));
  assert.equal(await stateOf(page, () => { const { app } = window.insysApp, idx = app.index; return idx.tasksOf(app.project.id).reduce((n, t) => n + t.deps.length, 0); }), links);
  assert.equal(await stateOf(page, () => window.insysApp.app.view), 'timeline');
  assert.ok(await page.locator('.glink').count() >= 5, 'the links are drawn');
  // in "All tasks" there is no single project to write
  await scope(page, 'all');
  await page.click('[data-menu="file"]');
  assert.equal(await page.locator('.menu [data-id="export-mspdi"]').isDisabled(), true);
  await page.keyboard.press('Escape');
  noErrors();
});

test('a copy of the workspace is one file, and opening it brings everything back', async () => {
  const facts = () => stateOf(page, () => { const st = window.insysApp.app.state; return { name: st.name, projects: st.projects.map((p) => p.name), tasks: st.tasks.length, people: st.people.length, sprints: st.sprints.length }; });
  const was = await facts();
  const copy = await download(page, () => menu(page, 'file', 'save-copy'));
  assert.equal(copy.name, 'Sample workspace.istrack');
  const json = JSON.parse(copy.data.toString('utf8'));
  assert.equal(json.format, 'insys-tracker');
  assert.equal(json.tasks.length, was.tasks);
  // start again from nothing, then open the copy
  const fresh = await launch({ sample: false });
  try {
    assert.equal(await fresh.page.evaluate(() => window.insysApp.app.state.tasks.length), 0);
    const [chooser] = await Promise.all([fresh.page.waitForEvent('filechooser'), menu(fresh.page, 'file', 'open')]);
    await chooser.setFiles(copy.path);
    await fresh.page.waitForFunction(() => window.insysApp.app.state.tasks.length > 0);
    assert.deepEqual(await fresh.page.evaluate(() => { const st = window.insysApp.app.state; return { name: st.name, projects: st.projects.map((p) => p.name), tasks: st.tasks.length, people: st.people.length, sprints: st.sprints.length }; }), was);
    // a file that is not a workspace is refused with a reason, and nothing changes
    const bad = path.join(tmp, 'broken.istrack');
    fs.writeFileSync(bad, '{"format":"something-else","tasks":[]}');
    const [c2] = await Promise.all([fresh.page.waitForEvent('filechooser'), menu(fresh.page, 'file', 'open')]);
    await c2.setFiles(bad);
    await fresh.page.waitForSelector('#toasts .toast.error');
    assert.match(await fresh.page.locator('#toasts .toast.error').textContent(), /broken\.istrack/);
    assert.equal(await fresh.page.evaluate(() => window.insysApp.app.state.tasks.length), was.tasks);
    assert.deepEqual(fresh.errors, []);
  } finally { await fresh.close(); }
});

test('project settings: a new status, an extra field and a rule that then runs by itself', async () => {
  await scope(page, 'Office'); await view(page, 'list');
  await menu(page, 'more', 'project-settings');
  await page.waitForSelector('#psName');
  await page.fill('#psName', 'Office move');
  await page.click('.dlg [data-tab="workflow"]');
  await page.click('.dlg [data-action="add-status"]');
  await page.locator('.dlg .erow[data-status="New status"] input[aria-label="Status name"]').fill('Waiting on landlord');
  await page.click('.dlg [data-tab="fields"]');
  await page.click('.dlg [data-action="add-field"]');
  await page.locator('.dlg input[aria-label="Field name"]').last().fill('Cost');
  await page.locator('.dlg select[aria-label="Kind"]').last().selectOption({ label: 'Number' });
  await page.click('.dlg [data-tab="rules"]');
  await page.click('.dlg [data-action="add-rule"]');
  const rule = page.locator('.dlg .rule').last();
  await rule.locator('.rule-head input[type="text"]').fill('Chase the landlord');
  await rule.locator('.rule-line').nth(0).locator('select').nth(1).selectOption({ label: 'Waiting on landlord' });
  await rule.locator('.rule-line').nth(1).locator('select').nth(0).selectOption('assignee');
  await rule.locator('.rule-line').nth(1).locator('select').nth(1).selectOption({ label: 'Ben Okafor' });
  await rule.locator('button', { hasText: 'Add another step' }).click();
  await rule.locator('.rule-line').nth(2).locator('select').nth(0).selectOption('comment');
  await rule.locator('.rule-line').nth(2).locator('input[type="text"]').fill('Ask the landlord for a date.');
  await ok(page); await dialogGone(page); await drawn(page);
  const p = await stateOf(page, () => { const p = window.insysApp.app.project; return { name: p.name, statuses: p.statuses.map((x) => x.name), fields: p.fields.map((f) => [f.name, f.type]), rules: p.rules.map((r) => r.name) }; });
  assert.equal(p.name, 'Office move');
  assert.ok(p.statuses.includes('Waiting on landlord'));
  assert.deepEqual(p.fields[p.fields.length - 1], ['Cost', 'number']);
  assert.ok(p.rules.includes('Chase the landlord'));
  // the rule: move a task to the new status, and it is handed to Ben with a comment
  const key = await page.locator('.rows .row').first().getAttribute('data-key');
  await page.locator(`.row[data-key="${key}"] [data-cell="status"]`).click(); await pick(page, 'Waiting on landlord');
  const t = await task(page, key);
  assert.equal(t.statusName, 'Waiting on landlord');
  assert.equal(t.assigneeName, 'Ben Okafor');
  assert.equal(t.comments[t.comments.length - 1].text, 'Ask the landlord for a date.');
  // the extra field shows in the task's details and keeps its value
  await page.locator(`.row[data-key="${key}"] .title`).click();
  await page.waitForSelector('#detail .frow:has-text("Cost") input');
  await page.locator('#detail .frow:has-text("Cost") input').fill('1250');
  await page.keyboard.press('Enter'); await drawn(page);
  assert.deepEqual(Object.values((await task(page, key)).fields), [1250]);
  // a status that is still in use cannot disappear silently: two statuses with one name are refused
  await menu(page, 'more', 'project-settings');
  await page.waitForSelector('#psName');
  await page.click('.dlg [data-tab="workflow"]');
  await page.locator('.dlg .erow[data-status="Waiting on landlord"] input[aria-label="Status name"]').fill('Done');
  await ok(page);
  assert.match(await page.locator('.dlg .error').textContent(), /Two statuses have the same name/);
  await page.keyboard.press('Escape'); await dialogGone(page);
  noErrors();
});

test('project settings: the baseline is saved and the schedule can be tidied', async () => {
  await scope(page, 'Spring campaign'); await view(page, 'timeline');
  await page.click('[data-action="schedule"]');
  await page.waitForSelector('.dlg [data-action="set-baseline"]');
  await page.click('.dlg [data-action="set-baseline"]');
  assert.match(await toastText(page), /Baseline saved/);
  const n = await stateOf(page, () => Object.keys(window.insysApp.app.project.baseline.tasks).length);
  assert.ok(n >= 8);
  await page.click('.dlg [data-action="push"]');
  assert.match(await toastText(page), /Moved \d+ tasks? later|Nothing needed to move/);
  await page.keyboard.press('Escape'); await dialogGone(page); await drawn(page);
  assert.ok(await page.locator('.gbase').count() >= 8, 'the timeline shows the baseline straight away');
  noErrors();
});

test('workspace settings: the name, the working week and days off change how work is planned', async () => {
  await menu(page, 'more', 'settings');
  await page.waitForSelector('#wsName');
  await page.fill('#wsName', 'Studio');
  await page.locator('.daypick input[data-day="5"]').uncheck();   // Fridays off
  const dayOff = await stateOf(page, () => { const { app } = window.insysApp; let d = app.today; for (let i = 0; i < 14; i++) { d = app.index.cal.add(d, 1); if (new Date(`${d}T00:00:00Z`).getUTCDay() === 3) return d; } return d; });
  await page.locator('.dlg input[aria-label="Day off"]').fill(dayOff);
  await page.locator('.dlg input[aria-label="Name of the day off"]').fill('Company day');
  await page.click('.dlg [data-action="add-holiday"]');
  await ok(page); await dialogGone(page); await drawn(page);
  assert.equal(await page.locator('#docName').textContent(), 'Studio');
  const st = await stateOf(page, () => { const s = window.insysApp.app.state.settings; return { workdays: s.workdays, holidays: s.holidays }; });
  assert.deepEqual(st.workdays, [1, 2, 3, 4]);
  assert.deepEqual(st.holidays, [{ date: dayOff, name: 'Company day' }]);
  assert.equal(await stateOf(page, (d) => window.insysApp.app.index.cal.isWorkday(d), dayOff), false);
  // the calendar names the day off
  await scope(page, 'all'); await view(page, 'calendar');
  if (dayOff.slice(0, 7) !== (await stateOf(page, () => window.insysApp.app.today)).slice(0, 7)) await page.click('[data-action="cal-next"]');
  await drawn(page);
  assert.match(await page.locator(`.cday[data-day="${dayOff}"]`).textContent(), /Company day/);
  assert.equal(await page.locator(`.cday[data-day="${dayOff}"].off`).count(), 1);
  noErrors();
});

test('people and labels: add, rename, mark someone as having left', async () => {
  await menu(page, 'more', 'people');
  await page.waitForSelector('#personAdd');
  await page.fill('#personAdd', 'Farah Aziz'); await page.keyboard.press('Enter');
  await page.waitForSelector('.dlg .erow.person[data-person="Farah Aziz"]');
  await page.locator('.dlg .erow.person[data-person="Farah Aziz"] input[aria-label="Role"]').fill('Designer');
  await page.locator('.dlg .erow.person[data-person="Farah Aziz"] input[aria-label="Hours a day"]').fill('4');
  await page.locator('.dlg .erow.person[data-person="Dev Patel"] button[title^="No longer on the team"]').click();
  await ok(page); await dialogGone(page);
  const people = await stateOf(page, () => window.insysApp.app.state.people.map((p) => [p.name, p.role, p.capacity, p.active]));
  assert.deepEqual(people.find((p) => p[0] === 'Farah Aziz'), ['Farah Aziz', 'Designer', 4, true]);
  assert.equal(people.find((p) => p[0] === 'Dev Patel')[3], false);
  // someone who left is no longer offered when assigning
  await scope(page, 'Website relaunch'); await view(page, 'list');
  await page.locator('.rows .row [data-cell="assignee"]').first().click();
  const offered = await page.locator('#menus .menu [role="menuitem"]').allTextContents();
  assert.ok(offered.some((x) => x.includes('Farah Aziz')) && !offered.some((x) => x.includes('Dev Patel')), `offered: ${offered}`);
  await page.keyboard.press('Escape');
  await menu(page, 'more', 'labels');
  await page.waitForSelector('#labelAdd');
  await page.fill('#labelAdd', 'legal'); await page.keyboard.press('Enter');
  await page.waitForSelector('.dlg .erow.label[data-label="legal"]');
  await page.locator('.dlg .erow.label[data-label="frontend"] input[aria-label="Label name"]').fill('front end');
  await page.keyboard.press('Tab');
  await ok(page); await dialogGone(page);
  const labels = await stateOf(page, () => window.insysApp.app.state.labels.map((l) => l.name));
  assert.ok(labels.includes('legal') && labels.includes('front end') && !labels.includes('frontend'));
  assert.deepEqual((await task(page, 'WEB-7')).labelNames, ['front end'], 'tasks keep the renamed label');
  noErrors();
});

test('a project saved as a template starts the next project', async () => {
  await page.locator('#pane-work .nav', { hasText: 'Spring campaign' }).click({ button: 'right' });
  await pick(page, 'Save as a template');
  await page.waitForSelector('.dlg [name="name"]');
  await page.locator('.dlg [name="name"]').fill('Campaign');
  await ok(page); await dialogGone(page);
  assert.match(await toastText(page), /Template saved/);
  const n = await stateOf(page, () => window.insysApp.app.state.templates[0].tasks.length);
  await page.click('#pane-work [data-action="new-project"]');
  await page.waitForSelector('#npName');
  await page.fill('#npName', 'Autumn campaign');
  assert.equal(await page.inputValue('#npKey'), 'AC', 'a short code is suggested from the name');
  await page.fill('#npStart', '2027-09-06');
  await page.locator('.dlg .tile', { hasText: 'Campaign' }).last().click();
  await ok(page); await dialogGone(page); await drawn(page);
  const made = await projectTasks();
  assert.equal(made.length, n);
  assert.ok(made.every((t) => t.key.startsWith('AC-')));
  assert.ok(made.filter((t) => t.start).every((t) => t.start >= '2027-09-06'), 'the plan was moved to its new start');
  assert.ok(await stateOf(page, () => { const { app } = window.insysApp; return app.index.tasksOf(app.project.id).every((t) => !t.assignee && !t.comments.length && !t.time.length && !app.index.done(t)); }), 'people, comments, time and progress were left out');
  noErrors();
});
