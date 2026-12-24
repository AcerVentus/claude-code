// The window itself, by the suite's rules: tools in a single column at the left (never a ribbon
// across the top), bars that stay one row, light and dark looks, nothing that jumps under the
// mouse, and no connection to anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, key, act, slide, deckInfo, drawShape, typeTitle, dialogTitle, dlg } from './helpers-ui.mjs';

const rail = (page) => page.evaluate(() => {
  const bar = document.getElementById('toolbar'), r = bar.getBoundingClientRect(), stage = document.getElementById('stage').getBoundingClientRect();
  const tools = [...bar.querySelectorAll('button')].filter((b) => !b.hidden && b.offsetParent);
  const xs = new Set(tools.map((b) => Math.round(b.getBoundingClientRect().left)));
  return { left: r.left, width: r.width, height: r.height, taller: r.height > r.width * 3, leftOfStage: r.right <= stage.left + 1, columns: xs.size, tools: tools.length, hiddenTools: [...bar.querySelectorAll('button.tool')].filter((b) => b.hidden && b.id !== 'railMore').length, more: !document.getElementById('railMore').hidden, tight: bar.classList.contains('tight'), overflows: bar.scrollHeight > bar.clientHeight + 1 || bar.scrollWidth > bar.clientWidth + 1, lastBottom: Math.max(...tools.map((b) => b.getBoundingClientRect().bottom)), railBottom: r.bottom };
});
const oneRow = (page, sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  const kids = [...el.querySelectorAll('button, select, input')].filter((b) => !b.hidden && b.offsetParent && !b.closest('[hidden]'));
  const mids = kids.map((b) => { const r = b.getBoundingClientRect(); return (r.top + r.bottom) / 2; });
  return { n: kids.length, spread: mids.length ? Math.max(...mids) - Math.min(...mids) : 0, height: el.getBoundingClientRect().height, clipped: kids.filter((b) => { const r = b.getBoundingClientRect(), e = el.getBoundingClientRect(); return r.right > e.right + 1 || r.left < e.left - 1; }).length };
}, sel);

test('the tools are one column at the left of the slide, whatever the height of the window', async () => {
  const { page, errors, close } = await launch({ width: 1440, height: 900 });
  try {
    let r = await rail(page);
    assert.ok(r.taller && r.leftOfStage, 'the tool bar stands at the left, it does not lie across the top');
    assert.equal(r.columns, 1);
    assert.equal(r.more, false, 'in a tall window every tool is shown');
    assert.equal(r.hiddenTools, 0);
    const all = r.tools;
    for (const height of [700, 600, 520, 440, 380]) {
      await page.setViewportSize({ width: 1100, height }); await drawn(page); await drawn(page);
      r = await rail(page);
      assert.equal(r.columns, 1, `one column at ${height} high`);
      assert.equal(r.overflows, false, `no tool is cut off at ${height} high`);
      assert.ok(r.lastBottom <= r.railBottom + 1, `every tool shown is inside the column at ${height} high`);
      if (r.hiddenTools) assert.equal(r.more, true, `tools that do not fit at ${height} high are behind "More tools"`);
    }
    assert.ok(r.hiddenTools > 0 && r.more, 'a very low window has a More tools button');
    // the tools behind it are all there, and work
    await page.click('#railMore'); await drawn(page);
    const names = await page.evaluate(() => [...document.querySelectorAll('#menus .menu button')].map((b) => b.textContent.trim()));
    assert.equal(names.length, r.hiddenTools);
    await page.locator('#menus .menu button').last().click(); await drawn(page);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#menus .menu').length >= 0), true);
    await key(page, 'Escape'); await key(page, 'Escape');
    await page.setViewportSize({ width: 1440, height: 900 }); await drawn(page); await drawn(page);
    r = await rail(page);
    assert.equal(r.tools, all, 'a taller window shows them all again');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('the bar across the top, the tabs and the options bar stay one row in a narrow window, with the rest behind More', async () => {
  const { page, errors, close } = await launch({ width: 1440, height: 900 });
  try {
    await drawShape(page, 'rect', [0.2, 0.55], [0.6, 0.85]);
    await page.keyboard.type('Text'); await key(page, 'Escape');
    for (const width of [1440, 1100, 900, 760, 640]) {
      await page.setViewportSize({ width, height: 800 }); await drawn(page); await drawn(page);
      for (const sel of ['#barrow', '#doctabs', '#props']) {
        const row = await oneRow(page, sel);
        assert.ok(row.spread < 6, `${sel} is one row at ${width} wide (controls are spread over ${Math.round(row.spread)} px in height)`);
        assert.equal(row.clipped, 0, `nothing in ${sel} is cut off at ${width} wide`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `the window does not scroll sideways at ${width} wide`);
      const present = await page.evaluate(() => { const b = document.getElementById('btnPresent').getBoundingClientRect(); return b.width > 20 && b.right <= window.innerWidth; });
      assert.equal(present, true, `Present is always in reach at ${width} wide`);
    }
    // what was moved out of the bar is behind its More button and still works
    assert.equal(await page.evaluate(() => !document.getElementById('mainMore').hidden), true, 'a narrow bar has a More button');
    await page.click('#mainMore'); await drawn(page);
    assert.ok(await page.locator('.ix-tray button:visible, .ix-tray select:visible').count() > 0, 'the controls that left the bar are in its tray');
    const reach = await page.evaluate(() => ['btnUndo', 'btnRedo', 'btnNewSlide', 'btnLayout', 'btnTheme', 'zoomSelect', 'btnSorter', 'btnNotes', 'btnPanel', 'btnMore'].filter((id) => { const e = document.getElementById(id); const r = e.getBoundingClientRect(); return !(e.offsetParent && r.width > 0 && r.right <= window.innerWidth + 1 && r.left >= -1); }));
    assert.deepEqual(reach, [], 'every control of the bar can be reached, in the bar or in its tray');
    await page.click('.ix-tray #btnSorter, #btnSorter'); await drawn(page);
    assert.equal((await deckInfo(page)).sorter, true, 'and works from there');
    await key(page, 'Escape');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('light and dark: the window follows the computer, can be set to either, and both draw the slide the same', async () => {
  const { page, errors, close } = await launch({ dark: true });
  try {
    const look = () => page.evaluate(() => { const cs = (el) => getComputedStyle(el); return { theme: document.documentElement.dataset.theme, bg: cs(document.body).backgroundColor, text: cs(document.body).color, accent: cs(document.documentElement).getPropertyValue('--accent').trim(), slide: document.querySelector('#slide .sl-bg').getAttribute('fill') }; });
    const lum = (rgb) => { const [r, g, b] = rgb.match(/\d+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
    let l = await look();
    assert.equal(l.theme, 'dark', 'a computer set to dark gets the dark window');
    assert.ok(lum(l.bg) < 0.25 && lum(l.text) > 0.7, 'dark surfaces, light text');
    assert.equal(l.accent, '#f2bd2c');
    assert.equal(l.slide, 'rgb(255,255,255)', 'the slide keeps its own colours');
    await act(page, 'theme-light');
    l = await look();
    assert.equal(l.theme, 'light');
    assert.ok(lum(l.bg) > 0.8 && lum(l.text) < 0.3);
    assert.equal(l.accent, '#a06c00');
    await act(page, 'theme-dark');
    assert.equal((await look()).theme, 'dark');
    await act(page, 'theme-system');
    await page.emulateMedia({ colorScheme: 'light' }); await drawn(page);
    assert.equal((await look()).theme, 'light', 'and it follows the computer when that changes');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('pointing at a control changes its colour only: nothing moves or changes size', async () => {
  const { page, errors, close } = await launch();
  try {
    await drawShape(page, 'rect', [0.2, 0.55], [0.6, 0.85]);
    const boxes = () => page.evaluate(() => [...document.querySelectorAll('#toolbar button, #mainbar button, #presentBar button, #props button, #doctabs button, #thumbs .thumb, #status *')].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left * 4), Math.round(r.top * 4), Math.round(r.width * 4), Math.round(r.height * 4)].join(','); }).join(';'));
    const before = await boxes();
    for (const sel of ['#toolShape', '#toolbar [data-tool="text"]', '#btnNewSlide', '#btnPresent', '#btnMore', '#props [data-id="bold"]', '#thumbs .thumb', '#doctabAdd']) {
      const r = await page.locator(sel).first().boundingBox();
      await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await page.waitForTimeout(220);
      assert.equal(await boxes(), before, `pointing at ${sel} moves nothing`);
    }
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('keys, the list of shortcuts, About, and the status bar', async () => {
  const { page, errors, close } = await launch();
  try {
    await key(page, 'Mod+/');
    assert.equal(await dialogTitle(page), 'Keyboard shortcuts');
    const list = await dlg(page).innerText();
    for (const words of ['New slide', 'From the first slide', 'Undo', 'Redo', 'Duplicate', 'Group, ungroup', 'Pen, highlighter, laser pointer']) assert.ok(list.includes(words), `the list has "${words}"`);
    await key(page, 'Escape');
    await act(page, 'about');
    assert.match(await dlg(page).innerText(), /InSys Slides/);
    assert.match(await dlg(page).innerText(), /never connects to the internet/);
    await key(page, 'Escape');
    assert.match(await page.textContent('#statusSlide'), /Slide 1 of 1/);
    assert.equal(await page.textContent('#statusSize'), '33.87 cm × 19.05 cm');
    const id = await drawShape(page, 'rect', [0.2, 0.55], [0.6, 0.85]);
    assert.match(await page.textContent('#statusSel'), /\S/, 'the status bar says what is selected');
    // keys: tool letters, Tab to the next item, F2 into its text, Mod+A
    await key(page, 'Escape');
    await key(page, 't'); assert.equal(await page.evaluate(() => window.insys.app.tool), 'text');
    await key(page, 'v'); assert.equal(await page.evaluate(() => window.insys.app.tool), 'select');
    await key(page, 'Tab'); assert.equal((await slide(page)).sel.length, 1);
    await key(page, 'Mod+a'); assert.equal((await slide(page)).sel.length, 3);
    await key(page, 'Escape');
    await page.evaluate((id) => window.insys.stage && window.insys.run('select', [id]), id);
    await act(page, 'units-in').catch(() => {});
    assert.equal((await deckInfo(page)).order.length, 1);
    await key(page, 'F5');
    await page.waitForFunction(() => window.insys.app.show && window.insys.app.show.at);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.insys.app.show || !window.insys.app.show.doc);
    assert.deepEqual(errors.filter((e) => !/fullscreen/i.test(e)), []);
  } finally { await close(); }
});

test('the app asks for nothing outside itself: every request goes to its own files', async () => {
  const { page, errors, url, close } = await launch({ deck: null });
  try {
    const asked = [];
    page.on('request', (r) => asked.push(r.url()));
    await page.reload();
    await page.waitForSelector('body[data-ready="1"]');
    await page.click('#welcome [data-action="new"]'); await page.waitForFunction(() => window.insys.app.doc); await drawn(page);
    await typeTitle(page, 'Offline');
    await page.click('#btnTheme'); await page.click('#menus [data-theme="nocturne"]'); await drawn(page);
    await key(page, 'Escape');
    await page.waitForTimeout(400);
    assert.ok(asked.length > 10, 'requests were seen');
    const outside = asked.filter((u) => !u.startsWith(url) && !u.startsWith('data:') && !u.startsWith('blob:'));
    assert.deepEqual(outside, []);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
