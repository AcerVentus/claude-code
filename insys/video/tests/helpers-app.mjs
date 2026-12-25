// Starts the real desktop app for a test and makes the small films the tests edit.
// The films are made inside the app itself (its own encoder), so the tests need no other
// program: every frame carries its number as a row of black and white blocks, and the sound
// is a short beep at the start of every second, so a test can tell exactly which frame and
// which moment of sound it was given.
// Set INSYS_APP_EXE to the program of a packaged build to test that build.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '..');

// On Linux the app needs a display; run under xvfb-run on a machine without one.
export const skip = process.platform === 'linux' && !process.env.DISPLAY ? 'no display (use: xvfb-run -a npm test)' : false;

/** The size of the page every test session starts with (the app's own size for a new window). */
const WINDOW = [1440, 900];

/** Start the app with its own empty settings folder. `gpu: 'off'` draws without the graphics card. */
export async function launch({ files = [], gpu = 'auto', tmp = null, env = {} } = {}) {
  const dir = tmp || fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-video-test-')));
  const home = path.join(dir, 'home'), profile = path.join(dir, 'profile');
  const exe = process.env.INSYS_APP_EXE;
  const fullEnv = { ...process.env, INSYS_VIDEO_DATA: home, INSYS_VIDEO_GPU: gpu, ...env };
  const app = await electron.launch(exe
    ? { executablePath: exe, args: ['--no-sandbox', `--user-data-dir=${profile}`, ...files], env: fullEnv }
    : { executablePath: require('electron'), args: [root, '--no-sandbox', `--user-data-dir=${profile}`, ...files], cwd: root, env: fullEnv });
  // if the app does not come up as expected it is closed again, so that no test leaves one running
  let page;
  const problems = [];
  try {
    page = await app.firstWindow();
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    // The tests work the window at one size. On a small screen (GitHub's Windows machines have 1024 × 768)
    // the system opens the window smaller than the app asks for, and clips on the timeline are then out of
    // the mouse's reach. A size set after the window is open is honoured, so it is set here every time.
    // (On a Mac it is honoured only because the app, given a test home, allows a window larger than the screen.)
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), WINDOW);
    await page.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, WINDOW, { timeout: 15000 }).catch(async () => {
      const got = await page.evaluate(() => `${window.innerWidth} × ${window.innerHeight}`);
      throw new Error(`The tests need a window of ${WINDOW.join(' × ')} and this screen gave ${got}.`);
    });
  } catch (err) {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await app.close().catch(() => {});
    throw err;
  }

  const session = {
    app, page, dir, home, problems,
    /** Where the app keeps its settings, proxies and recovery copy during a test. */
    data: path.join(home, 'data'),
    /** Run a function in the page. */
    state: (fn, arg) => page.evaluate(fn, arg),
    /** Wait for two redraws, so what the last action changed is on screen. */
    drawn: () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))),
    /** Run one of the app's commands by name, as a menu item or a key would. */
    run: (action, arg) => page.evaluate(({ action, arg }) => window.insysApp.run(action, arg), { action, arg }),
    /** Make the next system file dialog answer with these paths, without showing it. */
    answerDialog: (kind, file) => app.evaluate(({ dialog }, { kind, file }) => {
      if (kind === 'save') dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      else dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [].concat(file) });
    }, { kind, file }),
    /** Make every message box answer with the button at this position, and note what was asked. */
    answerBoxes: (button) => app.evaluate(({ dialog }, button) => {
      globalThis.insysBoxes = [];
      dialog.showMessageBox = async (...args) => { globalThis.insysBoxes.push(args[args.length - 1]); return { response: button }; };
    }, button),
    menuClick: (labels) => app.evaluate(({ Menu, BrowserWindow }, labels) => {
      let items = Menu.getApplicationMenu().items, item;
      for (const label of labels) {
        item = items.find((i) => i.label === label);
        if (!item) throw new Error(`No menu item "${label}" among: ${items.map((i) => i.label).join(', ')}`);
        items = item.submenu ? item.submenu.items : [];
      }
      item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
    }, labels),
    /** Make a test film (see makeFilmInPage) and write it to disk; returns its path. */
    async film(name, options = {}) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return file;
      const b64 = await page.evaluate(makeFilmInPage, { container: /\.webm$/.test(name) ? 'webm' : 'mp4', ...options });
      fs.writeFileSync(file, Buffer.from(b64, 'base64'));
      return file;
    },
    /** Bring files in through the Import dialog and wait until they are in the bin. */
    async importFiles(paths) {
      const before = await page.evaluate(() => window.insysApp.app.project.media.length);
      await session.answerDialog('open', paths);
      await page.evaluate(() => window.insysApp.run('import'));
      await page.waitForFunction((n) => window.insysApp.app.project.media.length === n, before + [].concat(paths).length, { timeout: 60000 });
      await page.waitForFunction(() => !document.querySelector('#busy:not([hidden])'), null, { timeout: 60000 });
      return page.evaluate(() => window.insysApp.app.project.media.map((m) => m.id));
    },
    /** The picture the engine draws for a timeline frame, exactly as an export would draw it. */
    exact: (frame, options = {}) => page.evaluate(async ({ frame, options }) => {
      const { app, engine } = window.insysApp;
      const s = app.project.settings;
      const width = options.width || s.width, height = options.height || s.height;
      const px = await engine.call('exact', { frame, width, height, backend: options.backend || 'auto', view: options.view || 'timeline' });
      const at = (x, y) => { const i = (y * width + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };
      let number = 0;
      const k = width / 640;                   // the films are 640 wide; a scaled picture scales the blocks
      for (let b = 0; b < 16; b++) { const p = at(Math.round((16 + b * 24 + 12) * k), Math.round(28 * k)); if (p[0] + p[1] + p[2] > 380) number |= 1 << b; }
      return { width, height, number, centre: at(width >> 1, height >> 1), corner: at(4, height - 4), points: (options.points || []).map(([x, y]) => at(x, y)) };
    }, { frame, options }),
    /** Stop the app at once (closing the window would ask about unsaved changes). */
    async quit({ keep = false } = {}) {
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await app.close().catch(() => {});
      if (!keep && !tmp) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
  return session;
}

/**
 * Runs in the page. Makes a film of `n` frames: frame i is a plain colour whose hue is
 * i × hueStep, with i written as 16 blocks (white = 1) at the top left and as a number.
 * The sound is a 1 kHz beep in the first tenth of every second, at half level; in even
 * seconds it is on the left only. `rotation` (90, 180, 270) stores the film turned, as phones
 * do. Returns the file as base64.
 */
export async function makeFilmInPage({ codec = 'avc', acodec = 'opus', w = 640, h = 360, fps = 30, n = 90, container = 'mp4', hueStep = 4, sound = true, picture = true, key = 15, rotation = 0, marked = false } = {}) {
  const MB = await import('/vendor/mediabunny.js');
  // `marked`: the frames go to the encoder the way the app's Export hands them over, as YUV marked BT.709
  const yuv = marked ? await import('/js/core/yuv.js') : null;
  const SR = 48000;
  const format = container === 'webm' ? new MB.WebMOutputFormat() : container === 'wav' ? new MB.WavOutputFormat() : container === 'mov' ? new MB.MovOutputFormat() : new MB.Mp4OutputFormat();
  const output = new MB.Output({ format, target: new MB.BufferTarget() });
  let vs = null, as = null;
  if (picture) { vs = new MB.VideoSampleSource({ codec, bitrate: 4e6, keyFrameInterval: key / fps }); output.addVideoTrack(vs, rotation ? { rotation } : { frameRate: fps }); }
  if (sound) { as = new MB.AudioSampleSource(container === 'wav' ? { codec: 'pcm-s16' } : { codec: acodec, bitrate: 128000 }); output.addAudioTrack(as); }
  await output.start();
  if (vs) {
    const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d');
    const k = w / 640;
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = `hsl(${(i * hueStep) % 360} 60% 40%)`; ctx.fillRect(0, 0, w, h);
      for (let b = 0; b < 16; b++) { ctx.fillStyle = (i >> b) & 1 ? '#fff' : '#000'; ctx.fillRect((16 + b * 24) * k, 16 * k, 24 * k, 24 * k); }
      ctx.fillStyle = '#fff'; ctx.font = `${64 * k}px sans-serif`; ctx.fillText(String(i), 40 * k, 200 * k);
      let s;
      if (yuv) {
        const frame = new VideoFrame(yuv.rgbaToI420(ctx.getImageData(0, 0, w, h).data, w, h), { format: 'I420', codedWidth: w, codedHeight: h, layout: yuv.i420Layout(w, h), colorSpace: yuv.EXPORT_COLOR, timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
        s = new MB.VideoSample(frame);
      } else s = new MB.VideoSample(canvas, { timestamp: i / fps, duration: 1 / fps });
      await vs.add(s); s.close();
    }
  }
  if (as) {
    const total = Math.round((n / fps) * SR), data = new Float32Array(total * 2);
    for (let i = 0; i < total; i++) {
      const v = (i % SR) < SR / 10 ? Math.sin((2 * Math.PI * 1000 * i) / SR) * 0.5 : 0;
      data[i * 2] = v; data[i * 2 + 1] = Math.floor(i / SR) % 2 ? v : 0;
    }
    const a = new MB.AudioSample({ data, format: 'f32', numberOfChannels: 2, sampleRate: SR, timestamp: 0 });
    await as.add(a); a.close();
  }
  await output.finalize();
  const bytes = new Uint8Array(output.target.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

/**
 * Runs in the page. Reads one frame of each film with each way of decoding this computer offers
 * (its own choice, the computer's decoder, the program's decoder) and says what the frame is
 * marked as and which colour its middle has: turned to RGB by the browser as it stands, and with
 * the engine's "own colours" step first (see ownColours in engine/media.js); each also sent through
 * the graphics card the way the fast drawing does. One line of words for each, for the test's notes.
 */
export async function decodersInPage({ films, frame = 4, fps = 30 }) {
  const MB = await import('/vendor/mediabunny.js');
  const { ownColours } = await import('/js/engine/media.js');
  let device = null;
  try { const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null; device = adapter ? await adapter.requestDevice() : null; } catch { device = null; }
  const read = async (f, w, h) => { const out = new Uint8Array(w * h * 4); await f.copyTo(out, { format: 'RGBX' }); return out; };
  const viaCard = async (f, w, h) => {
    if (!device) return null;
    try {
      const tex = device.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      device.queue.copyExternalImageToTexture({ source: f }, { texture: tex, premultipliedAlpha: true }, [w, h]);
      const row = Math.ceil((w * 4) / 256) * 256;
      const buffer = device.createBuffer({ size: row * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: tex }, { buffer, bytesPerRow: row, rowsPerImage: h }, [w, h]);
      device.queue.submit([enc.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      const from = new Uint8Array(buffer.getMappedRange()), out = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) out.set(from.subarray(y * row, y * row + w * 4), y * w * 4);
      buffer.unmap(); buffer.destroy(); tex.destroy();
      return out;
    } catch { return null; }
  };
  const middle = (px, w, h) => { if (!px) return 'not possible'; const i = ((h >> 1) * w + (w >> 1)) * 4; return `${px[i]},${px[i + 1]},${px[i + 2]}`; };
  const apart = (a, b) => {
    if (!a || !b) return 'not compared';
    let far = 0, worst = 0;
    for (let i = 0; i < a.length; i++) { if ((i & 3) === 3) continue; const d = Math.abs(a[i] - b[i]); if (d > worst) worst = d; if (d > 3) far++; }
    return `${((far / (a.length * 0.75)) * 100).toFixed(2)}% apart by over 3, worst ${worst}`;
  };
  const rows = [];
  for (const { name, b64 } of films) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    for (const mode of ['no-preference', 'prefer-hardware', 'prefer-software']) {
      const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BufferSource(bytes) });
      try {
        const vt = await input.getPrimaryVideoTrack();
        const config = await vt.getDecoderConfig();
        if (!(await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: mode })).supported) { rows.push(`${name}, ${mode}: not offered here`); continue; }
        const sink = new MB.VideoSampleSink(vt, { hardwareAcceleration: mode });
        const sample = await sink.getSample((await vt.getFirstTimestamp()) + (frame + 0.5) / fps);
        const f = sample.toVideoFrame();
        const w = f.visibleRect.width, h = f.visibleRect.height, cs = f.colorSpace;
        const asIs = await read(f, w, h), asIsCard = await viaCard(f, w, h);
        const kept = await ownColours(f.clone(), true);
        const own = await read(kept, w, h), ownCard = await viaCard(kept, w, h);
        rows.push(`${name}, ${mode}: ${f.format}, marked ${cs.primaries}/${cs.transfer}/${cs.matrix}/${cs.fullRange ? 'full' : 'limited'}; as it stands ${middle(asIs, w, h)} (through the card ${middle(asIsCard, w, h)}, ${apart(asIsCard, asIs)}); with its own colours ${middle(own, w, h)} (through the card ${middle(ownCard, w, h)}, ${apart(ownCard, own)}); the two ${apart(own, asIs)}`);
        kept.close(); f.close(); sample.close();
      } catch (err) { rows.push(`${name}, ${mode}: ${String((err && err.message) || err)}`); } finally { input.dispose(); }
    }
  }
  if (device) device.destroy();
  return rows;
}

/** The colour the films give frame i, as [r, g, b] (hsl(i × step, 60%, 40%)). */
export function filmColour(i, hueStep = 4) {
  const h = ((i * hueStep) % 360) / 360, s = 0.6, l = 0.4;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255));
}
