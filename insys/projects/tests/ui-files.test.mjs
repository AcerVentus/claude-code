// Files and paper: saving and opening a plan, Microsoft Project XML and Primavera XER out and back in,
// the sentences for files that cannot be opened, the message bar, CSV, and print or PDF with ranges.
// In a browser a save is a download and Open is a file chooser; the desktop tests cover real dialogs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, drawn, state, tasks, run, view, typeCell, ok, dialogOpen, dialogGone, toastText, pick, download, choose, tmpFile } from './helpers-ui.mjs';
import { mpxj, mpxjSkip, tmpDir } from './helpers-core.mjs';

let s, page;
after(async () => { await s?.close(); });
async function fresh(opts = { fixed: '2026-03-09' }) {
  await s?.close();
  s = await launch(opts);
  page = s.page;
}
const menu = async (label) => { await page.click('#btnFile'); await pick(page, label); };
const dates = (list) => list.map((t) => `${t.name}|${t.start}|${t.finish}`);
const has = (cmd) => { try { execFileSync(cmd, ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } };
const poppler = has('pdfinfo') && has('pdftotext');
if (!poppler && process.env.INSYS_TEST_STRICT) throw new Error('INSYS_TEST_STRICT is set, and pdfinfo and pdftotext (poppler) are not installed');
const alertText = async () => { await dialogOpen(page); return page.textContent('#dialogs .backdrop:last-child .dlg'); };

test('Save writes a plan that opens again exactly as it was', async () => {
  await fresh();
  await typeCell(page, 8, 'duration', '6d');
  assert.equal(await page.textContent('#statusSaved'), 'Not saved');
  assert.match(await page.title(), /•/);
  const before = await tasks(page);
  const file = await download(page, () => menu('Save as…'));
  assert.equal(file.name, 'Office fit-out.isproj');
  assert.match(await toastText(page), /Saved Office fit-out\.isproj/);
  assert.equal(await page.textContent('#statusSaved'), 'Saved');
  assert.doesNotMatch(await page.title(), /•/);
  const json = JSON.parse(file.data.toString('utf8'));
  assert.equal(json.format, 'insys-projects');
  assert.equal(json.tasks.length, 23);
  // a change after saving, and opening another file asks first
  await typeCell(page, 2, 'name', 'Changed and not saved');
  const opening = page.waitForEvent('filechooser', { timeout: 1500 }).catch(() => null);
  await menu('Open…');
  assert.match(await alertText(), /changes that are not saved/);
  await page.locator('#dialogs .dlg button', { hasText: 'Stay' }).click();
  await dialogGone(page);
  assert.equal(await opening, null, 'staying does not go on to ask for a file');
  assert.equal((await tasks(page))[1].name, 'Changed and not saved');
  // leave it, and open the saved file
  await choose(page, async () => { await menu('Open…'); await dialogOpen(page); await page.locator('#dialogs .dlg button', { hasText: 'Leave without saving' }).click(); }, file.path);
  await page.waitForFunction(() => window.insysProjects.app.doc.tasks[1].name === 'Agree the brief');
  const again = await tasks(page);
  assert.deepEqual(dates(again), dates(before));
  assert.deepEqual(again.map((t) => [t.work, t.cost, t.preds, t.resources.join()]), before.map((t) => [t.work, t.cost, t.preds, t.resources.join()]));
  assert.equal(await page.textContent('#statusSaved'), 'Saved');
  assert.equal(await page.locator('#notice').isHidden(), true, 'a plan of its own opens without a message');
  assert.deepEqual(s.errors, []);
});

test('Microsoft Project XML goes out, is read by MPXJ with the same dates, and comes back in', async (t) => {
  await fresh();
  await page.click('#rail [data-action="baseline"]');
  await dialogOpen(page);
  await ok(page);
  await dialogGone(page);
  const before = await tasks(page);
  const file = await download(page, () => menu('Microsoft Project XML…'));
  assert.equal(file.name, 'Office fit-out.xml');
  assert.match(file.data.toString('utf8').slice(0, 200), /<Project xmlns="http:\/\/schemas\.microsoft\.com\/project">/);
  assert.equal(await page.textContent('#statusSaved'), 'Not saved', 'an export is not a save');
  await page.reload();
  await page.waitForSelector('html[data-ready="1"]');
  await choose(page, () => page.click('#welcome [data-action="open"]'), file.path);
  await page.waitForSelector('.grid-row');
  const again = await tasks(page);
  assert.deepEqual(dates(again), dates(before));
  assert.deepEqual(again.map((x) => [x.level, x.preds, x.resources.join(), x.work, x.cost]), before.map((x) => [x.level, x.preds, x.resources.join(), x.work, x.cost]));
  assert.equal(await state(page, () => window.insysProjects.app.doc.tasks.filter((x) => x.baselines && x.baselines[0]).length), 23, 'the baseline came back');
  // the message says where the file came from, and can be closed
  assert.equal(await page.locator('#notice').isVisible(), true);
  assert.match(await page.textContent('#noticeText'), /Opened from a Microsoft Project XML file\. Save keeps it as an InSys Projects plan/);
  const stage = async () => (await page.locator('#view').boundingBox()).height;
  const h0 = await stage();
  await page.click('#noticeClose');
  assert.equal(await page.locator('#notice').isHidden(), true);
  assert.ok(await stage() > h0, 'the room the message took goes back to the plan');
  // saving it now writes a plan of ours, not XML over the top
  const saved = await download(page, () => page.keyboard.press('Control+s'));
  assert.equal(saved.name, 'Office fit-out.isproj');
  if (mpxjSkip()) { t.diagnostic(mpxjSkip()); return; }
  const [seen] = mpxj('read', file.path);
  assert.deepEqual(seen.tasks.map((x) => `${x.name}|${x.start}|${x.finish}`), dates(before));
  assert.deepEqual(seen.tasks.map((x) => x.critical), before.map((x) => x.critical));
  assert.deepEqual(s.errors, []);
});

test('Primavera XER goes out and comes back in with the same dates', async (t) => {
  await fresh();
  const before = await tasks(page);
  const file = await download(page, () => menu('Primavera XER…'));
  assert.equal(file.name, 'Office fit-out.xer');
  // what the format cannot carry is said at once, in a message that can be closed
  const said = await page.textContent('#noticeText');
  assert.match(said, /^Exported Office fit-out\.xer\./);
  assert.match(said, /Fixed costs and cost resources were written as expenses/);
  assert.match(said, /Links on summary tasks were moved to the tasks under them/);
  await page.click('#noticeClose');
  assert.equal(await page.locator('#notice').isHidden(), true);
  assert.match(file.data.toString('utf8').slice(0, 20), /^ERMHDR\t/);
  await page.reload();
  await page.waitForSelector('html[data-ready="1"]');
  await choose(page, () => page.click('#welcome [data-action="open"]'), file.path);
  await page.waitForSelector('.grid-row');
  const again = await tasks(page);
  assert.deepEqual(dates(again), dates(before));
  assert.deepEqual(again.map((x) => x.level), before.map((x) => x.level));
  // Primavera links only plain tasks, so a link on a summary went out as links on the tasks under it
  const plain = (list) => list.filter((x) => !/^(Furniture delivery and assembly|Snagging)$/.test(x.name)).map((x) => x.preds);
  assert.deepEqual(plain(again), plain(before));
  assert.equal(again.find((x) => x.name === 'Snagging').preds, '17FS,18FS,19FS');
  const note = await page.textContent('#noticeText');
  assert.match(note, /Opened from a Primavera XER file/);
  assert.match(note, /All \d+ tasks have the same dates here as in the file/);
  if (mpxjSkip()) { t.diagnostic(mpxjSkip()); return; }
  const [seen] = mpxj('read', file.path);
  const leaves = before.filter((x) => !x.summary);
  assert.deepEqual(seen.tasks.filter((x) => !x.summary).map((x) => x.name), leaves.map((x) => x.name));
  assert.deepEqual(s.errors, []);
});

test('files that cannot be opened are refused in a sentence, and the plan in the window stays', async () => {
  // (this is the browser build, which has no file reader: .mpp and Primavera XML are for the desktop app, see desktop.test.mjs)
  await fresh();
  const tryOpen = async (name, data) => {
    await choose(page, () => menu('Open…'), tmpFile(name, data));
    const text = await alertText();
    await ok(page);
    await dialogGone(page);
    return text;
  };
  assert.match(await tryOpen('Plan.mpp', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])), /Plan\.mpp: This is a Microsoft Project file\. Opening it needs the InSys Projects desktop app\./);
  assert.match(await tryOpen('P6.xml', '<?xml version="1.0"?>\n<APIBusinessObjects xmlns="http://xmlns.oracle.com/Primavera/P6/V8.3/API/BusinessObjects"><Project/></APIBusinessObjects>'), /P6\.xml: This is a Primavera P6 XML file\. Opening it needs the InSys Projects desktop app\./);
  assert.match(await tryOpen('notes.xml', 'just some words'), /not an InSys Projects plan, a Microsoft Project file or a Primavera file/);
  assert.match(await tryOpen('broken.isproj', '{"app":"InSys Projects","tasks":"none"'), /broken\.isproj: /);
  assert.match(await tryOpen('other.xml', '<?xml version="1.0"?><html><body/></html>'), /other\.xml: /);
  assert.equal((await tasks(page)).length, 23);
  assert.match(await page.textContent('#statusHint'), /^Office fit-out/);
  assert.deepEqual(s.errors, []);
});

test('a file dropped on the window is opened', async () => {
  await fresh({ sample: null });
  const text = await (async () => { const t = await launch({ fixed: '2026-03-09' }); const out = await state(t.page, () => { const P = window.insysProjects; return P.serialise(P.app.doc); }); await t.close(); return out; })();
  await page.evaluate((body) => {
    const dt = new DataTransfer();
    dt.items.add(new File([body], 'Dropped.isproj', { type: 'application/json' }));
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, text);
  await page.waitForSelector('.grid-row');
  assert.equal((await tasks(page)).length, 23);
  assert.match(await page.title(), /^Dropped - InSys Projects/);
  assert.deepEqual(s.errors, []);
});

test('the table goes out as CSV that a spreadsheet reads safely', async () => {
  await fresh();
  await typeCell(page, 2, 'name', 'Agree the brief, in writing');
  await typeCell(page, 3, 'name', '=HYPERLINK("http://example.com")');
  const rowsOf = (buf) => {
    assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'starts with the mark that tells Excel it is UTF-8');
    return buf.toString('utf8').slice(1).split('\r\n');
  };
  const file = await download(page, () => menu('This table as CSV…'));
  assert.equal(file.name, 'Office fit-out - Tasks.csv');
  const lines = rowsOf(file.data);
  assert.equal(lines[0], 'Outline level,ID,Task name,Duration,Start,Finish,Predecessors,Resources');
  assert.equal(lines.length, 1 + 23 + 1);
  assert.equal(lines[1], '1,1,Planning,17 days,9 Mar 2026,31 Mar 2026,,');
  assert.equal(lines[2], '2,2,"Agree the brief, in writing",3 days,9 Mar 2026,11 Mar 2026,,"Sam Rivers, Priya Nair[50%]"');
  assert.match(lines[3], /^2,3,"'=HYPERLINK\(""http:\/\/example\.com""\)",2 days,/, 'a name that looks like a formula is kept as text');
  assert.equal(lines.at(-1), '');
  // a filter in force is what goes out
  await page.selectOption('#filterSelect', 'milestones');
  await drawn(page);
  const some = rowsOf((await download(page, () => menu('This table as CSV…'))).data);
  assert.deepEqual(some.slice(1, -1).map((l) => l.split(',')[2]), ['Planning', 'Design signed off', 'Handover', 'Move in']);
  // other views give their own table
  await view(page, 'resources');
  const res = await download(page, () => menu('This table as CSV…'));
  assert.equal(res.name, 'Office fit-out - Resource sheet.csv');
  assert.equal(rowsOf(res.data).length, 1 + 9 + 1);
  assert.match(rowsOf(res.data)[1], /^1,Sam Rivers,Work,/);
  await view(page, 'task-usage');
  const usage = rowsOf((await download(page, () => menu('This table as CSV…'))).data);
  assert.match(usage[0], /^Task or resource,Kind,Total work \(hours\),2026-03-09,2026-03-16,/);
  const total = usage.at(-2).split(',');
  assert.deepEqual(total.slice(0, 3), ['Total', 'Total', '1020']);
  assert.equal(total.slice(3).reduce((a, b) => a + Number(b || 0), 0), 1020, 'the weeks add up to the total');
  assert.deepEqual(s.errors, []);
});

test('Print asks for rows, dates, paper and width, counts the pages, and refuses a range that makes no sense', async () => {
  await fresh();
  await page.keyboard.press('Control+p');
  await dialogOpen(page);
  assert.equal(await page.textContent('#dialogs .dlg h2'), 'Print Gantt chart');
  assert.equal(await page.textContent('#prCount'), '1 page');
  assert.equal(await page.inputValue('#prFrom'), '2026-03-09');
  // rows by their ID numbers
  await page.fill('#prRows', '1-6, 23');
  assert.equal(await page.isChecked('#prRowsSome'), true, 'typing rows chooses the Rows option');
  assert.equal(await page.textContent('#prCount'), '1 page');
  await page.selectOption('#prWide', '3');
  assert.equal(await page.textContent('#prCount'), '3 pages');
  await page.selectOption('#prWide', '1');
  // nonsense is said in words and the dialog stays
  for (const bad of ['0-4', '5-2', '2, 99', 'first ten', '']) {
    await page.fill('#prRows', bad);
    await ok(page);
    assert.match(await page.textContent('#prError'), /Type the rows as numbers and ranges from 1 to 23/, bad);
    assert.equal(await page.locator('#dialogs .dlg').count(), 1);
  }
  await page.fill('#prRows', '7-15');
  await page.fill('#prFrom', '2026-05-01');
  await page.fill('#prTo', '2026-04-01');
  await ok(page);
  assert.equal(await page.textContent('#prError'), 'The second date is before the first.');
  await page.fill('#prFrom', '2026-04-01');
  await page.fill('#prTo', '2026-05-15');
  await page.selectOption('#prPaper', 'Letter');
  await page.selectOption('#prColumns', 'basic');
  assert.equal(await page.textContent('#prCount'), '1 page');
  // keep the sheets after "printing", and take the printer's place
  await page.evaluate(() => { window.insysProjects.app.keepPrint = true; window.printed = 0; window.print = () => { window.printed++; }; });
  await ok(page);
  await dialogGone(page);
  await page.waitForFunction(() => window.printed === 1);
  await page.emulateMedia({ media: 'print' });
  const sheets = await page.evaluate(() => [...document.querySelectorAll('#printRoot .ppage')].map((p) => ({ w: p.offsetWidth, h: p.offsetHeight, text: p.textContent })));
  assert.equal(await page.locator('#app').isVisible(), false, 'on paper there is nothing but the sheets');
  await page.emulateMedia({ media: 'screen' });
  assert.equal(sheets.length, 1);
  assert.deepEqual([sheets[0].w, sheets[0].h], [1056, 816], 'Letter, on its side, at 96 to the inch');
  for (const name of ['Construction', 'Strip out', 'Electrical second fix']) assert.ok(sheets[0].text.includes(name), name);
  for (const name of ['Agree the brief', 'Fit-out', 'Move in']) assert.ok(!sheets[0].text.includes(name), `${name} is not in rows 7 to 15`);
  assert.match(sheets[0].text, /Office fit-out/);
  assert.match(sheets[0].text, /Rows 7-15/);
  assert.match(sheets[0].text, /1 Apr 2026 to 15 May 2026/);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  // the paper is remembered for next time
  await page.keyboard.press('Control+p');
  await dialogOpen(page);
  assert.equal(await page.inputValue('#prPaper'), 'Letter');
  assert.equal(await page.isChecked('#prRowsAll'), true, 'but the ranges start afresh');
  await page.keyboard.press('Escape');
  await dialogGone(page);
  assert.deepEqual(s.errors, []);
});

test('every view prints: the page count promised, the pages laid out and the pages of the PDF agree', { skip: poppler ? false : 'needs pdfinfo and pdftotext (poppler)' }, async () => {
  await fresh();
  const dir = tmpDir('insys-projects-pdf-');
  const jobs = [
    ['gantt', { paper: 'A4', landscape: true, wide: '1', columns: 'shown' }, [842, 595]],
    ['gantt', { paper: 'A4', landscape: true, wide: 'screen', columns: 'basic', rows: [0, 1, 2, 3, 4, 5, 6, 7] }, [842, 595]],
    ['gantt', { paper: 'A3', landscape: true, wide: '2', columns: 'none' }, [1191, 842]],
    ['tracking', { paper: 'Letter', landscape: true, wide: '2', columns: 'shown' }, [792, 612]],
    ['network', { paper: 'A4', landscape: true, wide: 'auto' }, [842, 595]],
    ['network', { paper: 'A4', landscape: true, wide: '1' }, [842, 595]],
    ['task-usage', { paper: 'A4', landscape: true }, [842, 595]],
    ['resource-usage', { paper: 'A4', landscape: false, rows: [1, 3] }, [595, 842]],
    ['resources', { paper: 'Legal', landscape: true }, [1008, 612]],
    ['graph', { paper: 'A4', landscape: true }, [842, 595]],
    ['reports', { paper: 'A4', landscape: false, report: 'overview' }, [595, 842]],
    ['reports', { paper: 'A4', landscape: false, report: 'cost' }, [595, 842]],
    ['reports', { paper: 'Letter', landscape: false, report: 'resources' }, [612, 792]],
  ];
  let k = 0;
  for (const [id, opts, size] of jobs) {
    const label = `${id} ${JSON.stringify(opts)}`;
    const res = await page.evaluate(async ([id, opts]) => {
      const P = window.insysProjects;
      P.app.setView(id);
      if (opts.report) { P.app.prefs.report = opts.report; P.app.render(); }
      const mod = await P.print();
      const o = { view: id, ...opts };
      mod.clearPrint();
      const planned = mod.countPages(o);
      const built = mod.layoutForPrint(o);
      const pages = [...document.querySelectorAll('#printRoot .ppage')];
      return { planned, built, pages: pages.length, over: pages.map((p) => { const b = p.querySelector('.pbody'); return b ? Math.max(0, b.scrollHeight - b.clientHeight) : 0; }), foot: pages.map((p) => (p.querySelector('.pfoot') || p).textContent.trim()).at(-1) };
    }, [id, opts]);
    assert.ok(res.built >= 1, label);
    assert.equal(res.planned, res.built, `${label}: the count shown in the dialog`);
    assert.equal(res.pages, res.built, label);
    assert.deepEqual(res.over.filter((n) => n > 1), [], `${label}: nothing runs off the foot of a page`);
    assert.match(res.foot, new RegExp(`Page ${res.built} of ${res.built}`), label);
    const pdf = `${dir}/job-${++k}.pdf`;
    await page.pdf({ path: pdf, preferCSSPageSize: true, printBackground: true });
    const info = execFileSync('pdfinfo', [pdf]).toString();
    assert.equal(Number(/Pages:\s+(\d+)/.exec(info)[1]), res.built, `${label}: pages in the PDF`);
    const [, w, h] = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info);
    assert.ok(Math.abs(w - size[0]) <= 1.5 && Math.abs(h - size[1]) <= 1.5, `${label}: page size ${w} x ${h}`);
    const words = execFileSync('pdftotext', ['-layout', pdf, '-']).toString();
    assert.match(words, /Office fit-out/, `${label}: the project's name is on the paper`);
    if (id === 'gantt' && opts.rows) { assert.match(words, /Strip out/); assert.doesNotMatch(words, /Partition walls/); }
    if (id === 'resource-usage') { assert.match(words, /Priya Nair/); assert.match(words, /Electricians/); assert.doesNotMatch(words, /Sam Rivers\s+\d/); }
    if (id === 'reports' && opts.report === 'cost') assert.match(words, /\$94,292/);
  }
  await page.evaluate(async () => { (await window.insysProjects.print()).clearPrint(); });
  assert.equal(await page.locator('#printRoot .ppage').count(), 0);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(s.errors, []);
});

test('printing more than 400 pages is refused before any paper is laid out', async () => {
  await fresh({ blank: '2026-03-09' });
  await page.evaluate(() => {
    const P = window.insysProjects;
    P.app.commit('Many tasks', (d) => { for (let n = 0; n < 6000; n++) P.ops.addTask(d, { name: `Task ${n + 1}`, duration: 480 }); });
  });
  await drawn(page);
  await page.keyboard.press('Control+p');
  await dialogOpen(page);
  await page.selectOption('#prWide', '4');
  const count = Number((await page.textContent('#prCount')).replace(/\D/g, ''));
  assert.ok(count > 400, `${count} pages`);
  await ok(page);
  assert.match(await page.textContent('#prError'), /That is [\d,]+ pages\. Print fewer rows or dates, or fit the width on fewer pages\./);
  await page.fill('#prRows', '1-20');
  await page.selectOption('#prWide', '1');
  assert.equal(await page.textContent('#prCount'), '1 page');
  await page.keyboard.press('Escape');
  await dialogGone(page);
  assert.deepEqual(s.errors, []);
});
