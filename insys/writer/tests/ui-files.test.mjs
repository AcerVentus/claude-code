// Files in the real window: templates, saving and opening Word documents, other formats,
// several documents in tabs, and what happens when something cannot be opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, drawn, settle, ev, act, docJson, paras, texts, markers, select, toEnd, typeLines, key, tab, tool, pick, dlg, dialogTitle, field, ok, download, choose, openFiles, pages, bigPng } from './helpers-ui.mjs';
import { tmp, cleanup, python, noPython, schemas, noOffice, convert, noPdfText, pdfText } from './helpers-core.mjs';
import { canon } from './sample.mjs';

let app, page;
before(async () => { app = await launch({ doc: null }); page = app.page; });
after(async () => { await app.close(); cleanup(); });
const closeAll = async () => {
  for (let i = 0; i < 4 && await page.locator('#dialogs .backdrop, #menus .menu').count(); i++) await page.keyboard.press('Escape');
  await ev(page, async () => { if (window.insys.app.session) window.insys.docs.closeSession(); for (const d of [...window.insys.app.docs]) { d.dirty = false; await window.insys.docs.closeDoc(d); } });
  await drawn(page);
};
async function fresh(lines = [], template = 'blank') {
  await closeAll();
  await ev(page, (t) => window.insys.docs.newDoc(t), template);
  await page.waitForSelector('.docscroll:not([hidden]) .ProseMirror');
  await settle(page);
  await page.click('#rtabs [data-tab="home"]');
  await ev(page, () => window.insys.mainEd().focus());
  if (lines.length) await typeLines(page, lines);
  await settle(page);
}
const save = (name) => download(page, () => key(page, 'Mod+s')).then((f) => { const file = path.join(tmp, name || f.name); fs.writeFileSync(file, f.data); return { ...f, file }; });
const tabsShown = () => page.evaluate(() => [...document.querySelectorAll('#doctabs .ix-doctab')].map((t) => `${t.querySelector('.name, span') ? t.querySelector('.name, span').textContent : t.textContent}${t.classList.contains('active') ? ' *' : ''}`));
/** What matters of a document for comparing two of them: the text with its formatting, not the ids and dates. */
const essence = (json) => JSON.stringify(canon(json.content)).replace(/"id":"c[^"]*"/g, '"id":"c"').replace(/"date":"[^"]*"/g, '"date":"d"');

test('the first screen: a blank document, the templates, and opening a file', async () => {
  assert.equal(await page.isVisible('#welcome'), true);
  assert.equal(await page.title(), 'InSys Writer');
  const names = await page.locator('#wTemplates [data-template]').evaluateAll((els) => els.map((e) => e.dataset.template));
  assert.deepEqual(names, ['letter', 'resume', 'report', 'meeting', 'essay']);
  assert.equal(await page.isHidden('#doctabs'), true, 'no row of tabs until a document is open');
  assert.equal(await page.isDisabled('#btnSave'), true);
  await choose(page, () => page.click('#wOpen'), []);
  assert.equal(await page.isVisible('#welcome'), true, 'backing out of Open changes nothing');
});

test('every template opens as a new document that can be saved as a sound Word file', { skip: noPython }, async () => {
  for (const [id, first, minWords] of [['letter', null, 40], ['resume', null, 60], ['report', 'Report title', 100], ['meeting', null, 30], ['essay', null, 60]]) {
    await closeAll();
    await page.click(`#wTemplates [data-template="${id}"]`);
    await page.waitForSelector('.docscroll:not([hidden]) .ProseMirror');
    await settle(page);
    const t = await texts(page);
    if (first) assert.ok(t.includes(first), `${id} has “${first}”`);
    const words = t.join(' ').split(/\s+/).filter(Boolean).length;
    assert.ok(words >= minWords, `${id}: ${words} words of sample text`);
    assert.ok((await pages(page)).total >= 1);
    assert.equal(await page.title(), 'Document ' + (await page.title()).match(/\d+/)[0] + ' - InSys Writer', 'a template starts as an unsaved document, with no changes to lose');
    const f = await save(`${id}.docx`);
    assert.match(f.name, /^Document \d+\.docx$/);
    const check = python('validate_docx.py', schemas || '-', f.file);
    assert.ok(check.ok, `${id}: ${check.out}`);
  }
});

test('a document with a bit of everything is saved, read by other programs, and opens again the same', { skip: noPython }, async () => {
  await fresh(['Field notes', 'Introduction', 'Plain, bold and italic words.', 'first item', 'second item', 'After the list.']);
  await select(page, 'Field notes', { collapse: 'end' }); await tool(page, 'style'); await page.click('.stylemenu [data-style="Title"]');
  await select(page, 'Introduction', { collapse: 'end' }); await key(page, 'Mod+Alt+1');
  await select(page, 'bold'); await key(page, 'Mod+b');
  await select(page, 'italic'); await key(page, 'Mod+i');
  await select(page, 'words'); await tool(page, 'color-more'); await page.click('.colormenu [data-color="#C0392B"]');
  await select(page, 'first item'); await page.keyboard.down('Shift'); await page.keyboard.press('ArrowDown'); await page.keyboard.up('Shift'); await tool(page, 'numbers');
  // a table, a picture, a comment, a tracked change, a footnote, a header and page numbers
  await toEnd(page); await page.keyboard.press('Enter');
  await act(page, 'table'); await field(page, 'rows', 2); await field(page, 'cols', 2); await ok(page);
  for (const t of ['North', '12', 'South', '30']) { await page.keyboard.type(t); if (t !== '30') await page.keyboard.press('Tab'); }
  await toEnd(page); await page.keyboard.press('ArrowDown'); await toEnd(page);
  await ev(page, () => { const ed = window.insys.mainEd(); ed.goTo(ed.doc.content.size); });
  if ((await paras(page)).at(-1).text !== '') { await page.keyboard.press('Enter'); }
  const png = await bigPng(page);
  await choose(page, () => act(page, 'insert-picture'), [{ name: 'chart.png', type: 'image/png', data: png }]);
  await page.waitForSelector('.pmdoc .flow .imgbox img');
  await select(page, 'After the list', { collapse: 'end' });
  await key(page, 'Mod+Alt+f'); await page.waitForSelector('.noteedit'); await page.keyboard.type('A footnote.'); await page.keyboard.press('Escape'); await settle(page);
  await select(page, 'Plain');
  await key(page, 'Mod+Alt+m'); await page.fill('#draftText', 'Check this.'); await page.click('#postComment'); await drawn(page);
  await act(page, 'track');
  await select(page, 'After the list', { collapse: 'start' }); await page.keyboard.type('New. ');
  await act(page, 'track');
  await act(page, 'header'); await page.waitForSelector('.hfedit'); await page.keyboard.type('Running head'); await page.keyboard.press('Escape'); await settle(page);
  await act(page, 'pagenum-bottom'); await settle(page);
  await act(page, 'properties'); await field(page, 'title', 'Field notes'); await field(page, 'subject', 'Testing'); await ok(page);
  const before = await docJson(page);

  const f = await save('everything.docx');
  assert.equal(await page.title(), `${f.name.replace(/\.docx$/, '')} - InSys Writer`, 'once saved, the mark for unsaved changes goes');
  assert.equal(f.data[0], 0x50); assert.equal(f.data[1], 0x4b);
  // 1. the Office schemas and python-docx
  const check = python('validate_docx.py', schemas || '-', f.file);
  assert.ok(check.ok, check.out);
  const read = JSON.parse(python('read_docx.py', f.file).out);
  assert.equal(read.title, 'Field notes');
  assert.equal(read.author, 'Test Writer');
  const byText = Object.fromEntries(read.paragraphs.map((p) => [p.text, p]));
  assert.equal(byText['Field notes'].style, 'Title');
  assert.equal(byText.Introduction.style, 'Heading 1');
  assert.deepEqual(byText['Plain, bold and italic words.'].bold, ['bold']);
  assert.deepEqual(byText['Plain, bold and italic words.'].italic, ['italic']);
  assert.deepEqual(read.tables, [[['North', '12'], ['South', '30']]]);
  assert.equal(read.pictures, 1);
  assert.deepEqual(read.sections[0].header, ['Running head']);
  // 2. the app itself: open the file again and compare
  await openFiles(page, [f.file]);
  assert.equal(await ev(page, () => window.insys.app.docs.length), 2);
  const after = await docJson(page);
  assert.equal(essence(after), essence(before));
  assert.deepEqual(Object.values(after.attrs.comments).map((c) => [c.author, c.text]), [['Test Writer', 'Check this.']]);
  assert.equal(after.attrs.meta.subject, 'Testing');
  assert.deepEqual(await markers(page).then((m) => m.filter(Boolean)), ['1.', '2.']);
  assert.equal(await page.locator('.pmdoc:visible .flow ins.trk').first().textContent(), 'New. ');
  assert.equal(await page.locator('.docscroll:not([hidden]) .sheet .hdr').first().innerText(), 'Running head');
  assert.equal(await page.title(), 'everything - InSys Writer');
});

test('LibreOffice reads the saved file and lays out the same text', { skip: noOffice || noPdfText || noPython }, async () => {
  const pdf = convert(path.join(tmp, 'everything.docx'), 'pdf');
  const text = pdfText(pdf).replace(/\s+/g, ' ');
  for (const part of ['Field notes', 'Introduction', 'Plain, bold and italic words.', '1. first item', '2. second item', 'North', 'South', 'Running head', 'A footnote.']) assert.ok(text.includes(part), `the PDF from LibreOffice has “${part}”`);
});

test('a Word file made by another program opens with its formatting', { skip: noPython }, async () => {
  const file = path.join(tmp, 'fixture.docx');
  const made = python('make_fixture.py', file);
  assert.ok(made.ok, made.out);
  await closeAll();
  await openFiles(page, [file]);
  assert.equal(await page.title(), 'fixture - InSys Writer');
  const p = await paras(page);
  const by = Object.fromEntries(p.map((x) => [x.text, x]));
  assert.equal(by['Made by python-docx'].style, 'Title');
  assert.equal(by['First part'].style, 'Heading1');
  const mixed = by['Plain then bold then italic green and underlined'];
  assert.ok(mixed.runs.find((r) => r.text === 'bold').marks.bold);
  const green = mixed.runs.find((r) => r.text === 'italic green').marks;
  assert.ok(green.italic); assert.equal(green.color.c, '#008000'); assert.equal(green.size.pt, 14);
  assert.ok(mixed.runs.find((r) => r.text === 'underlined').marks.underline);
  assert.equal(by['Centred line'].pPr.align, 'center');
  const m = await markers(page);
  const at = (t) => m[p.findIndex((x) => x.text === t)];
  assert.deepEqual([at('Apples'), at('Pears'), at('Step one'), at('Step two')], ['•', '•', '1.', '2.']);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.pmdoc .flow table tr')].map((tr) => [...tr.children].map((td) => td.textContent))), [['r1c1', 'r1c2', 'r1c3'], ['r2c1', 'r2c2', 'r2c3']]);
  assert.equal(await page.locator('.pmdoc .flow .imgbox img').count(), 1);
  const info = await pages(page);
  assert.equal(info.sections.length, 2);
  assert.deepEqual([info.sections[1].w, info.sections[1].h], [1056, 816], 'the second section is landscape');
  assert.ok(info.total >= 3, 'a page break and a section break make three pages');
  assert.equal(await page.locator('.pmdoc .sheet .hdr').first().innerText(), 'Fixture header');
  assert.equal((await docJson(page)).attrs.meta.title, 'Fixture title');
  assert.equal(await page.locator('#toasts .toast.error').count(), 0);
});

test('Markdown, plain text and web pages open as documents', async () => {
  await closeAll();
  const md = '# Trip plan\n\nPack **light** and *early*.\n\n- tent\n- stove\n\n1. drive\n2. hike\n\n| Day | Place |\n| --- | --- |\n| 1 | Lake |\n\n[Map](https://example.com/map)\n';
  await openFiles(page, [{ name: 'plan.md', data: md }]);
  let p = await paras(page);
  assert.equal(p[0].text, 'Trip plan'); assert.equal(p[0].style, 'Heading1');
  const line = p.find((x) => x.text === 'Pack light and early.');
  assert.ok(line.runs.find((r) => r.text === 'light').marks.bold && line.runs.find((r) => r.text === 'early').marks.italic);
  assert.deepEqual((await markers(page)).filter(Boolean), ['•', '•', '1.', '2.']);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.pmdoc:not([hidden]) .flow table tr')].map((tr) => [...tr.children].map((td) => td.textContent))), [['Day', 'Place'], ['1', 'Lake']]);
  assert.equal(p.find((x) => x.text === 'Map').runs[0].marks.link.href, 'https://example.com/map');
  assert.equal(await page.title(), 'plan - InSys Writer');

  await openFiles(page, [{ name: 'notes.txt', data: 'First line\n\tindented with a tab\n\nLast line\n' }]);
  p = await paras(page);
  assert.deepEqual(p.map((x) => x.text), ['First line', 'indented with a tab', '', 'Last line']);
  assert.equal(p[1].runs[0].text, '[tab]');

  await openFiles(page, [{ name: 'page.html', data: '<html><head><title>Web title</title><style>p{color:red}</style><script>window.hacked = 1</script></head><body><h1>Big</h1><p>Some <u>text</u> here.</p><ol><li>a</li><li>b</li></ol></body></html>' }]);
  p = await paras(page);
  assert.deepEqual(p.map((x) => [x.text, x.style]).slice(0, 2), [['Big', 'Heading1'], ['Some text here.', 'Normal']]);
  assert.equal((await docJson(page)).attrs.meta.title, 'Web title');
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  assert.equal(await ev(page, () => window.insys.app.docs.length), 3);
  assert.equal(await ev(page, () => window.insys.app.docs.every((d) => !d.dirty)), true, 'a file that was just opened has nothing to save');
});

test('saving a file that came from Markdown makes a Word document; the other formats are exports', { skip: noPython }, async () => {
  await ev(page, () => window.insys.docs.switchTo(window.insys.app.docs[0]));
  await drawn(page);
  const f = await save();
  assert.equal(f.name, 'plan.docx');
  assert.ok(python('validate_docx.py', schemas || '-', f.file).ok);
  const mdOut = await download(page, () => act(page, 'export-md'));
  assert.equal(mdOut.name, 'plan.md');
  const md = mdOut.data.toString('utf8');
  assert.match(md, /^# Trip plan\n/);
  assert.match(md, /Pack \*\*light\*\* and \*early\*\./);
  assert.match(md, /^- tent\n- stove\n/m);
  assert.match(md, /^1\. drive\n2\. hike\n/m);
  assert.match(md, /\| Day \| Place \|\n\| --- \| --- \|\n\| 1 \| Lake \|/);
  assert.match(md, /\[Map\]\(https:\/\/example\.com\/map\)/);
  const txt = (await download(page, () => act(page, 'export-txt'))).data.toString('utf8');
  assert.match(txt, /^Trip plan\nPack light and early\.\n•\ttent\n•\tstove\n1\.\tdrive\n2\.\thike\nDay\tPlace\n1\tLake\nMap\n/);
  const htmlOut = await download(page, () => act(page, 'export-html'));
  assert.equal(htmlOut.name, 'plan.html');
  const html = htmlOut.data.toString('utf8');
  assert.match(html, /^<!DOCTYPE html>/i);
  assert.match(html, /<title>plan<\/title>|<title>Trip plan<\/title>/);
  assert.match(html, /<h1[^>]*>Trip plan<\/h1>/);
  assert.ok(!/<script/i.test(html), 'the web page carries no script');
  // the exported page shows the same text when a browser opens it
  const other = await app.context.newPage();
  await other.setContent(html);
  assert.equal(await other.locator('h1').textContent(), 'Trip plan');
  assert.equal(await other.locator('table tr').count(), 2);
  assert.equal(await other.locator('a[href="https://example.com/map"]').textContent(), 'Map');
  await other.close();
});

test('several documents sit in tabs; closing one with changes asks first', async () => {
  await closeAll();
  assert.equal(await page.isVisible('#welcome'), true, 'with nothing open the first screen is back');
  await page.click('#wNew'); await page.waitForFunction(() => window.insys.app.docs.length === 1); await settle(page);
  await page.keyboard.type('In the first');
  await key(page, 'Mod+n'); await page.waitForFunction(() => window.insys.app.docs.length === 2); await settle(page);
  await page.keyboard.type('In the second');
  await page.click('#tabNew');
  await page.waitForFunction(() => window.insys.app.docs.length === 3); await settle(page);
  const names = await ev(page, () => window.insys.app.docs.map((d) => d.name));
  assert.equal(await page.locator('#doctabs .ix-doctab').count(), 3);
  assert.equal(await page.locator('#doctabs .ix-doctab.active').count(), 1);
  assert.deepEqual(await texts(page), [''], 'the newest one is in front, and empty');
  // a click on a tab brings that document forward, with its own text, cursor and undo history
  await page.locator('#doctabs .ix-doctab').nth(0).click(); await drawn(page);
  assert.deepEqual(await texts(page), ['In the first']);
  assert.equal(await page.title(), `${names[0]} • - InSys Writer`);
  await page.waitForTimeout(700); // typing after a pause is a new step for Undo
  await page.keyboard.type('!'); await drawn(page);
  await key(page, 'Mod+z');
  assert.deepEqual(await texts(page), ['In the first']);
  await page.locator('#doctabs .ix-doctab').nth(1).click(); await drawn(page);
  assert.deepEqual(await texts(page), ['In the second']);
  // closing it: Cancel keeps it, Don't save drops it
  await key(page, 'Mod+w');
  assert.equal(await dialogTitle(page), 'Save your changes?');
  await dlg(page).locator('button', { hasText: 'Cancel' }).click(); await drawn(page);
  assert.equal(await ev(page, () => window.insys.app.docs.length), 3);
  await page.locator('#doctabs .ix-doctab').nth(1).hover(); // the dot for unsaved changes turns into the close button
  await page.locator('#doctabs .ix-doctab').nth(1).locator('.x').click();
  await dlg(page).locator('button', { hasText: "Don't save" }).click(); await drawn(page);
  assert.equal(await ev(page, () => window.insys.app.docs.length), 2);
  // Save in that question saves first, then closes
  await page.locator('#doctabs .ix-doctab').nth(0).click(); await drawn(page);
  await page.keyboard.type(' again'); await drawn(page);
  await key(page, 'Mod+w');
  const saved = await download(page, () => dlg(page).locator('button.primary').click());
  assert.match(saved.name, /^Document \d+\.docx$/);
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  // the untouched blank one closes without a question
  await key(page, 'Mod+w'); await drawn(page);
  assert.equal(await ev(page, () => window.insys.app.docs.length), 0);
  assert.equal(await page.isVisible('#welcome'), true);
});

test('a document can be saved as a template, and a template opens as a new copy', { skip: noPython }, async () => {
  await fresh(['Our letterhead', 'Dear …']);
  const t = await download(page, () => act(page, 'save-template'));
  assert.match(t.name, /\.dotx$/);
  const file = path.join(tmp, 'Letterhead.dotx'); fs.writeFileSync(file, t.data);
  assert.ok(python('validate_docx.py', '-', file).ok);
  assert.match(await page.title(), / • - InSys Writer$/, 'saving a template does not count as saving the document');
  await closeAll();
  await openFiles(page, [file]);
  assert.equal(await page.title(), 'Letterhead copy - InSys Writer');
  assert.deepEqual(await texts(page), ['Our letterhead', 'Dear …']);
  const f = await save();
  assert.equal(f.name, 'Letterhead copy.docx');
});

test('files that cannot be opened say so and leave everything as it was', async () => {
  await closeAll();
  await openFiles(page, [{ name: 'old.doc', data: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]) }]);
  assert.equal(await dialogTitle(page), 'This kind of file cannot be opened');
  await dlg(page).locator('button.primary, button').last().click(); await drawn(page);
  await openFiles(page, [{ name: 'broken.docx', data: Buffer.from('PK\u0003\u0004 this is not really a zip file at all') }]);
  assert.equal(await dialogTitle(page), 'The file could not be opened');
  assert.match(await dlg(page).innerText(), /broken\.docx/);
  await dlg(page).locator('button.primary, button').last().click(); await drawn(page);
  assert.equal(await ev(page, () => window.insys.app.docs.length), 0);
  assert.equal(await page.isVisible('#welcome'), true);
  app.errors.length = 0; // the reader's own report of the broken file is expected here
});

test('a file dropped on the window opens; a picture dropped on the page goes into the text', async () => {
  await closeAll();
  const drop = (target, files) => page.evaluate(([sel, files]) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([new Uint8Array(f.data)], f.name, { type: f.type }));
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + 40 }));
  }, [target, files]);
  await drop('#welcome', [{ name: 'dropped.txt', type: 'text/plain', data: [...Buffer.from('Dropped in\nSecond line')] }]);
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await settle(page);
  assert.deepEqual(await texts(page), ['Dropped in', 'Second line']);
  assert.equal(await page.title(), 'dropped - InSys Writer');
  const png = await bigPng(page);
  await drop('.pmdoc .flow p', [{ name: 'pic.png', type: 'image/png', data: [...png] }]);
  await page.waitForSelector('.pmdoc .flow .imgbox img');
  assert.equal(await ev(page, () => window.insys.app.docs.length), 1, 'the picture went into the document, it did not open as one');
});

test('choices are remembered the next time the app starts', async () => {
  await fresh(['x']);
  await act(page, 'options');
  await field(page, 'author', 'Robin Example'); await field(page, 'paper', 'A4'); await field(page, 'units', 'cm');
  await ok(page);
  await act(page, 'theme-dark');
  await page.click('#zoomIn'); await settle(page);
  await ev(page, () => { for (const d of window.insys.app.docs) d.dirty = false; });
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.click('#wNew'); await page.waitForSelector('.docscroll:not([hidden]) .ProseMirror'); await settle(page);
  assert.equal(await page.textContent('#stZoom'), '110%');
  const box = await page.locator('.pmdoc .sheet').first().boundingBox();
  assert.equal(Math.round(box.width / 1.1), 794, 'new documents are A4 now');
  assert.equal((await docJson(page)).attrs.meta.author, 'Robin Example');
  await act(page, 'page-setup');
  assert.match(await dlg(page).innerText(), /Top \(cm\)/);
  assert.equal(await dlg(page).locator('[name="top"]').inputValue(), '2.54');
  await page.keyboard.press('Escape');
  await act(page, 'theme-light');
});

test('nothing went wrong in the page while all this was done', () => {
  assert.deepEqual(app.errors, []);
});
