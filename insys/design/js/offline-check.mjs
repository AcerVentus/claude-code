// A check for the desktop tests of every InSys app that uses offline.cjs: the app asks the internet
// for nothing, and (on Windows and Linux) its spelling checker works with the word lists that are
// inside the app. It starts the app afresh, with the engine's own record of its network activity
// switched on, types a misspelt word into a text box, asks the engine about it the way a right-click
// does, closes the app and reads the record.
//
//   import { checkOffline } from '../../design/js/offline-check.mjs';
//   test('...', { skip }, (t) => checkOffline(t, { electron, electronPath: require('electron'), root, env: (dir) => ({ INSYS_X_DATA: dir }) }));
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * electron: Playwright's `_electron`. electronPath: the Electron program for an app run from source.
 * root: the app's folder. exe: a packaged app's program (default: INSYS_APP_EXE). env(dir): extra
 * environment for the app, given a fresh folder. ready: what shows that the window is ready.
 * also({ app, win, languages }): more checks while the app is open.
 */
export async function checkOffline(t, { electron, electronPath, root, exe = process.env.INSYS_APP_EXE, env = () => ({}), ready = 'body[data-ready="1"]', also = null }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-offline-')));
  const netlog = path.join(dir, 'net.json');
  const extra = [`--log-net-log=${netlog}`, '--no-sandbox', `--user-data-dir=${path.join(dir, 'profile')}`];
  const launchEnv = { ...process.env, ...env(path.join(dir, 'home')) };
  const app = await electron.launch(exe ? { executablePath: path.resolve(exe), args: extra, env: launchEnv } : { executablePath: electronPath, args: [root, ...extra], cwd: root, env: launchEnv });
  const proc = app.process();
  const mac = process.platform === 'darwin';
  let found = null, spell = null, box = null, state = null, asks = 0;
  try {
    const win = await app.firstWindow();
    await win.waitForSelector(ready, { timeout: 30000 });
    spell = await app.evaluate(({ app, session }) => ({ languages: session.defaultSession.getSpellCheckerLanguages(), folder: app.getPath('userData') }));
    if (!mac) {
      const TYPED = 'speling is hard ';
      await win.evaluate(() => {
        const box = document.createElement('textarea');
        box.id = 'insysSpellBox'; box.spellcheck = true;
        box.style.cssText = 'position:fixed;left:40px;top:40px;width:400px;height:60px;z-index:2147483647;font:16px sans-serif;padding:2px';
        // what is typed here is for this box alone: the app's own keyboard shortcuts must not see it
        for (const type of ['keydown', 'keypress', 'keyup']) box.addEventListener(type, (e) => e.stopPropagation());
        document.body.append(box);
      });
      // The engine checks a little after the typing stops; ask until it has. On Windows it starts its
      // spelling checker only at the first words typed in a window, can answer for those words before
      // the checker is ready ("nothing misspelt"), and then keeps that answer for as long as the text
      // stays the same (Chromium 156: SpellCheckProvider::RequestTextChecking and SatisfyRequestFromCache).
      // It looks again when more is typed. So each ask that finds nothing is followed by one more word,
      // the way a person goes on typing.
      const started = Date.now();
      for (asks = 0; asks < 24 && !(found && found.word); asks++) {
        // An app that is still starting can take the keyboard for itself (its first card, its grid). Make sure
        // the words are in the box, and type them again if they are not: text is checked when it is typed.
        box = await win.evaluate(() => { const b = document.getElementById('insysSpellBox'); if (document.activeElement !== b) b.focus(); return { value: b.value, focused: document.activeElement === b }; });
        if (!box.value.startsWith(TYPED)) {
          await win.evaluate(() => { const b = document.getElementById('insysSpellBox'); b.value = ''; b.focus(); });
          await win.keyboard.type(TYPED);
        } else if (asks > 0) {
          // the right-click left the caret in the first word: go on typing at the end
          await win.evaluate(() => { const b = document.getElementById('insysSpellBox'); b.focus(); b.setSelectionRange(b.value.length, b.value.length); });
          await win.keyboard.type('so ');
        }
        await win.waitForTimeout(700);
        const answer = app.evaluate(({ BrowserWindow }) => new Promise((done) => {
          const wc = BrowserWindow.getAllWindows()[0].webContents;
          wc.removeAllListeners('context-menu'); // the app's own menu must not open over the test
          wc.once('context-menu', (_e, p) => done({ word: p.misspelledWord, suggestions: p.dictionarySuggestions, editable: p.isEditable }));
          setTimeout(() => done(null), 3000);
        }));
        await win.mouse.click(40 + 25, 40 + 14, { button: 'right' });
        found = await answer;
      }
      box = await win.evaluate(() => { const b = document.getElementById('insysSpellBox'); return { value: b.value, focused: document.activeElement === b, under: (document.elementFromPoint(65, 54) || {}).id || '' }; });
      state = await app.evaluate(({ session }) => ({ on: session.defaultSession.isSpellCheckerEnabled(), languages: session.defaultSession.getSpellCheckerLanguages() }));
      state.asks = asks; state.ms = Date.now() - started;
    } else await win.waitForTimeout(2500); // anything that fetches at startup has its chance
    if (also) await also({ app, win, languages: spell.languages });
  } finally {
    await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else try { proc.kill('SIGKILL'); } catch { /* already gone */ }
  }
  let urls = null;
  try { urls = [...new Set([...fs.readFileSync(netlog, 'utf8').matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]))]; } catch { /* no record was written */ }
  let lists = [];
  try { lists = fs.readdirSync(path.join(spell.folder, 'Dictionaries')).sort(); } catch { /* none */ }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  if (urls) assert.deepEqual(urls.filter((u) => /^(https?|wss?|ftp):/i.test(u)), [], 'the app asked the internet for nothing');
  else t.diagnostic('no network record was written on this system; the check for network requests did not run');
  if (mac) return; // on a Mac the system checks spelling, with its own word lists
  assert.deepEqual(lists.filter((f) => f.endsWith('.bdic')), ['en-GB-10-2.bdic', 'en-US-10-2.bdic'], 'the word lists inside the app were put where the engine looks for them');
  assert.equal(spell.languages.length, 1, `spelling is checked in one language (${spell.languages})`);
  assert.ok(['en-US', 'en-GB'].includes(spell.languages[0]), `spelling is checked in English (${spell.languages})`);
  assert.equal(found && found.word, 'speling', `the spelling checker knows a misspelt word without fetching anything (the text box: ${JSON.stringify(box)}; the engine's answer: ${JSON.stringify(found)}; spell check at the end: ${JSON.stringify(state)})`);
  if (asks > 1) t.diagnostic(`the misspelt word was known at ask ${asks}, after ${state.ms} ms`);
  assert.ok(found.suggestions.includes('spelling'), `and offers the right word (${found.suggestions})`);
}
