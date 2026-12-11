// The window on a narrow screen: the options of a view are one row, and the ones that do not
// fit are under "More options", never off the edge of the window.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, view, toastText } from './helpers-ui.mjs';

let s, page;
after(async () => { await s?.close(); });
async function open(width, height) {
  await s?.close();
  s = await launch({ width, height });
  page = s.page;
}
const row = () => page.evaluate(() => {
  const o = document.getElementById('viewopts'), more = document.getElementById('optsMore'), tray = o.querySelector('.ix-tray');
  const bar = document.getElementById('toolbar'), edge = Math.min(bar.getBoundingClientRect().right, innerWidth) + 0.5;
  const name = (e) => e.id || (e.querySelector('[id]') || {}).id || e.dataset.action || e.title || e.className;
  const inRow = [...o.children].filter((e) => e !== more && e !== tray);
  const hangs = (e) => { const b = e.getBoundingClientRect(); return b.width && (b.left < 0 || b.right > edge); };
  return {
    more: !more.hidden, open: !tray.hidden, inRow: inRow.map(name), away: [...tray.children].map(name),
    cut: [...inRow, more, ...bar.children].filter(hangs).map(name), bar: bar.offsetHeight, top: document.getElementById('topbar').offsetHeight,
  };
});
const VIEWS = ['overview', 'list', 'board', 'timeline', 'calendar', 'sprints', 'workload', 'reports'];

test('on a wide window every option of every view is in the row', async () => {
  await open(1440, 900);
  for (const v of VIEWS) {
    await view(page, v);
    const r = await row();
    assert.deepEqual([r.more, r.away, r.cut], [false, [], []], v);
  }
  assert.deepEqual(s.errors, []);
});

test('on the smallest window no option of any view is off the edge: the ones that do not fit are under "More options"', async () => {
  // 880 is the smallest window; on Windows its frame leaves about 864 for the page
  await open(1440, 900);
  const wide = {};
  for (const v of VIEWS) { await view(page, v); wide[v] = await row(); }
  for (const width of [880, 864]) {
    await page.setViewportSize({ width, height: 540 });
    for (const v of VIEWS) {
      await view(page, v);
      await drawn(page);
      const r = await row();
      assert.deepEqual(r.cut, [], `${v} at ${width} pixels wide`);
      assert.equal(r.bar, wide[v].bar, `${v}: the tool row keeps its height`);
      assert.equal(r.top, wide[v].top);
      assert.deepEqual([...r.inRow, ...r.away], wide[v].inRow, `${v}: no option is lost, and they keep their order`);
      assert.equal(r.inRow[0], 'scopeTitle', 'the name of the place always stays');
      if (wide[v].inRow.includes('filterBox')) assert.equal(r.inRow[1], 'filterBox', `${v}: the filter box always stays`);
    }
  }
  assert.equal((await row()).more, true, 'Reports has more options than the smallest window shows');
  assert.deepEqual(s.errors, []);
});

test('the options under "More options" work, and typing in the filter box is not interrupted', async () => {
  await open(864, 540);
  await view(page, 'list');
  let r = await row();
  assert.ok(r.away.includes('optGroup') && r.away.includes('optDone'), r.away.join(', '));
  await page.click('#optsMore');
  assert.equal((await row()).open, true);
  const box = await page.locator('#viewopts .ix-tray').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 864 && box.y + box.height <= 540, 'the tray lies inside the window');
  // a list in the tray regroups the tasks
  await page.selectOption('#viewopts .ix-tray #optGroup', 'assignee');
  await drawn(page);
  assert.equal(await page.evaluate(() => document.querySelector('#optGroup').value), 'assignee');
  assert.ok(await page.locator('#view .list').count());
  // a tick box in the tray
  if (!(await row()).open) await page.click('#optsMore');
  const before = await page.locator('#view .list .row[data-key]').count();
  await page.check('#viewopts .ix-tray #optDone');
  await drawn(page);
  assert.ok(await page.locator('#view .list .row[data-key]').count() > before, 'finished tasks are now listed');
  // typing in the filter box keeps the cursor in it while the list redraws
  await page.click('#filterBox');
  await page.keyboard.type('budget', { delay: 60 });
  await page.waitForTimeout(400);
  assert.equal(await page.inputValue('#filterBox'), 'budget');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'filterBox');
  r = await row();
  assert.deepEqual(r.cut, []);
  assert.deepEqual(r.inRow.slice(0, 2), ['scopeTitle', 'filterBox']);
  assert.ok([...r.inRow, ...r.away].includes('save-filter'), 'a filter that is typed can be saved');
  // Escape closes the tray
  await page.click('#optsMore');
  assert.equal((await row()).open, true);
  await page.keyboard.press('Escape');
  assert.equal((await row()).open, false);
  assert.equal(await toastText(page).then((t) => /wrong/i.test(t)), false);
  assert.deepEqual(s.errors, []);
});
