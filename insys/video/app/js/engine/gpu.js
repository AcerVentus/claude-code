// Drawing on the graphics card (WebGPU). The sums are those of core/raster.js, which draws the same
// plan one pixel at a time in plain JavaScript; the tests compare the two. This file is the fast one.
//
// A frame is built in half-float pictures (colour premultiplied by opacity), layer by layer from the
// bottom track up, and comes out as ordinary RGBA bytes: the viewer shows them, the export encodes them.
import { placement, hexColor, WIPE_SOFT } from '../core/raster.js';

const TRI = `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(p[i], 0, 1);
}`;

// One part of a layer: a picture placed, turned, cropped and faded, or a flat colour.
const PART = `${TRI}
struct U {
  a: vec4f,      // k, cx, cy, size
  b: vec4f,      // cos, sin, flipX, flipY
  c: vec4f,      // shown width, shown height, stored width, stored height (before any averaging down)
  d: vec4f,      // crop left, top, right, bottom
  e: vec4f,      // edge, opacity, shrink, quarter turns
  f: vec4f,      // wipe (0 none, 1 keeps the old picture, 2 the new), wipe direction, wipe progress, flat colour (1)
  g: vec4f,      // output width, output height, texture width, texture height
  color: vec4f,
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var tex: texture_2d<f32>;
fn texel(x: f32, y: f32) -> vec4f {
  return textureLoad(tex, vec2i(i32(clamp(x, 0, u.g.z - 1)), i32(clamp(y, 0, u.g.w - 1))), 0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var cover = u.e.y;
  if (u.f.x > 0.5) {
    let w = pos.xy / u.g.xy;
    var along = w.x;
    if (u.f.y > 2.5) { along = 1 - w.y; } else if (u.f.y > 1.5) { along = w.y; } else if (u.f.y > 0.5) { along = 1 - w.x; }
    let shown = clamp((u.f.z * (1 + ${WIPE_SOFT}) - along) / ${WIPE_SOFT}, 0, 1);
    cover *= select(1 - shown, shown, u.f.x > 1.5);
  }
  if (u.f.w > 0.5) { return vec4f(u.color.rgb * cover, cover); }
  let d = pos.xy / u.a.x - u.a.yz;
  let q = vec2f((d.x * u.b.x + d.y * u.b.y) / u.a.w * u.b.z, (-d.x * u.b.y + d.y * u.b.x) / u.a.w * u.b.w);
  let uv = q / u.c.xy + 0.5;
  let inside = min(min(uv.x - u.d.x, 1 - u.d.z - uv.x) * u.c.x, min(uv.y - u.d.y, 1 - u.d.w - uv.y) * u.c.y) * u.e.x;
  cover *= clamp(inside + 0.5, 0, 1);
  if (cover <= 0) { discard; }
  var t = uv;
  if (u.e.w > 2.5) { t = vec2f(1 - uv.y, uv.x); } else if (u.e.w > 1.5) { t = vec2f(1 - uv.x, 1 - uv.y); } else if (u.e.w > 0.5) { t = vec2f(uv.y, 1 - uv.x); }
  let p = t * u.c.zw / u.e.z - 0.5;
  let p0 = floor(p);
  let fr = p - p0;
  let top = mix(texel(p0.x, p0.y), texel(p0.x + 1, p0.y), fr.x);
  let bottom = mix(texel(p0.x, p0.y + 1), texel(p0.x + 1, p0.y + 1), fr.x);
  return mix(top, bottom, fr.y) * cover;
}`;

// A picture averaged down by a whole factor, for drawing it much smaller than it is.
const SHRINK = `${TRI}
struct U { n: vec4f }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var tex: texture_2d<f32>;
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let n = u32(u.n.x);
  let last = vec2u(u32(u.n.y) - 1, u32(u.n.z) - 1);
  let at = vec2u(pos.xy) * n;
  var sum = vec4f(0);
  for (var j: u32 = 0; j < n; j++) { for (var i: u32 = 0; i < n; i++) { sum += textureLoad(tex, vec2i(min(at + vec2u(i, j), last)), 0); } }
  return sum / f32(n * n);
}`;

// A finished layer put onto the layers under it, with a blend mode.
const BLEND = `${TRI}
struct U { mode: vec4f }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var under: texture_2d<f32>;
@group(0) @binding(2) var over: texture_2d<f32>;
fn blend(mode: i32, b: vec3f, s: vec3f) -> vec3f {
  switch mode {
    case 1 { return min(vec3f(1), b + s); }
    case 2 { return b * s; }
    case 3 { return b + s - b * s; }
    case 4 { return select(1 - 2 * (1 - b) * (1 - s), 2 * b * s, b <= vec3f(0.5)); }
    case 5 { return min(b, s); }
    case 6 { return max(b, s); }
    case 7 { return abs(b - s); }
    default { return s; }
  }
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let at = vec2i(pos.xy);
  let d = textureLoad(under, at, 0);
  let s = min(textureLoad(over, at, 0), vec4f(1));
  let mode = i32(u.mode.x);
  if (mode == 0) { return s + d * (1 - s.a); }
  var sc = vec3f(0);
  var dc = vec3f(0);
  if (s.a > 0) { sc = s.rgb / s.a; }
  if (d.a > 0) { dc = d.rgb / d.a; }
  return vec4f(s.rgb * (1 - d.a) + d.rgb * (1 - s.a) + s.a * d.a * blend(mode, dc, sc), s.a + d.a * (1 - s.a));
}`;

// The built frame over the background colour, as ordinary 8-bit colour.
const FINISH = `${TRI}
struct U { bg: vec4f }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var acc: texture_2d<f32>;
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = textureLoad(acc, vec2i(pos.xy), 0);
  return vec4f(c.rgb + u.bg.rgb * (1 - c.a), 1);
}`;

const MODES = { normal: 0, add: 1, multiply: 2, screen: 3, overlay: 4, darken: 5, lighten: 6, difference: 7 };
const WIPE_DIR = { right: 0, left: 1, down: 2, up: 3 };
const FLOAT = 'rgba16float';

export class GpuRenderer {
  kind = 'gpu';
  /** Returns a renderer, or null when this computer offers no usable graphics card (or software stand-in). */
  static async create() {
    if (typeof navigator === 'undefined' || !navigator.gpu) return null;
    let adapter = null;
    try { adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); } catch { /* none */ }
    if (!adapter) { try { adapter = await navigator.gpu.requestAdapter(); } catch { /* none */ } }
    if (!adapter) return null;
    let device;
    try { device = await adapter.requestDevice(); } catch { return null; }
    const r = new GpuRenderer(device, adapter);
    try { await r.#probe(); } catch (err) { r.note = String(err && err.message || err); r.upload = 'bytes'; }
    return r;
  }

  constructor(device, adapter) {
    this.device = device;
    const info = adapter.info || {};
    this.info = { vendor: info.vendor || '', architecture: info.architecture || '', description: info.description || '', software: !!info.isFallbackAdapter || /swiftshader|llvmpipe|software/i.test(`${info.architecture} ${info.description} ${info.device}`) };
    this.maxSize = device.limits.maxTextureDimension2D;
    this.lost = false;
    device.lost.then(() => { this.lost = true; });
    const make = (code, targets) => {
      const module = device.createShaderModule({ code });
      return device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets } });
    };
    const over = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const plus = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } };
    this.partOver = make(PART, [{ format: FLOAT, blend: over }]);
    this.partPlus = make(PART, [{ format: FLOAT, blend: plus }]);
    this.shrink = make(SHRINK, [{ format: FLOAT }]);
    this.blend = make(BLEND, [{ format: FLOAT }]);
    this.finish = make(FINISH, [{ format: 'rgba8unorm' }]);
    this.targets = new Map();     // "w x h" -> pictures to draw into, kept for the sizes in use
    this.uniforms = [];           // small buffers, reused from frame to frame
    this.used = 0;
    this.upload = 'bytes';        // how a decoded frame reaches the card: 'external' (straight from the decoder) or 'bytes'
    this.checks = 3;              // the first frames sent the fast way are checked for errors
    this.blank = this.#texture(1, 1, 'rgba8unorm');
  }

  #texture(w, h, format, extra = 0) {
    return this.device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | extra });
  }

  /** Can a decoded frame go straight to the card here? Try it with a frame of a known colour and look at what arrives. */
  async #probe() {
    const w = 64, h = 64, bytes = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) bytes.set([200, 100, 50, 255], i * 4);
    const frame = new VideoFrame(bytes, { format: 'RGBA', codedWidth: w, codedHeight: h, timestamp: 0 });
    const tex = this.#texture(w, h, 'rgba8unorm', GPUTextureUsage.COPY_SRC);
    try {
      this.device.pushErrorScope('validation');
      let threw = false;
      try { this.device.queue.copyExternalImageToTexture({ source: frame }, { texture: tex, premultipliedAlpha: true }, [w, h]); } catch { threw = true; }
      const err = await this.device.popErrorScope();
      if (threw || err) return;
      const px = await this.#readTexture(tex, w, h);
      const o = (32 * w + 32) * 4;
      if (Math.abs(px[o] - 200) <= 6 && Math.abs(px[o + 1] - 100) <= 6 && Math.abs(px[o + 2] - 50) <= 6) this.upload = 'external';
    } finally { frame.close(); tex.destroy(); }
  }

  /** A picture from premultiplied RGBA bytes. `turn` is the quarter turns (in degrees) it needs to stand upright. */
  sourceFromBytes(w, h, bytes, turn = 0) {
    const tex = this.#texture(w, h, 'rgba8unorm');
    this.device.queue.writeTexture({ texture: tex }, bytes, { bytesPerRow: w * 4, rowsPerImage: h }, [w, h]);
    return { w, h, turn, tex, shrunk: new Map(), bytes: w * h * 4 };
  }

  /**
   * A picture from a decoded frame of film. The frame is not closed here. `exact` takes the frame
   * as bytes, the way the drawing without a graphics card does, even where frames can go straight
   * to the card: the two ways turn YUV into RGB a little differently (colour at half size is
   * spread differently along sharp edges, and a flat colour came out up to five levels apart in tests),
   * and an exported film has to be the same film on every computer.
   */
  async sourceFromFrame(frame, turn = 0, { exact = false } = {}) {
    const rect = frame.visibleRect || { width: frame.codedWidth, height: frame.codedHeight };
    const w = rect.width, h = rect.height;
    if (this.upload === 'external' && !exact) {
      const tex = this.#texture(w, h, 'rgba8unorm');
      try {
        const check = this.checks > 0;
        if (check) { this.checks--; this.device.pushErrorScope('validation'); }
        let failed = false;
        try { this.device.queue.copyExternalImageToTexture({ source: frame }, { texture: tex, premultipliedAlpha: true }, [w, h]); } catch { failed = true; }
        if (check && (await this.device.popErrorScope())) failed = true;
        if (!failed) return { w, h, turn, tex, shrunk: new Map(), bytes: w * h * 4 };
      } catch { /* fall through to the other way */ }
      tex.destroy();
      this.upload = 'bytes';
    }
    const bytes = new Uint8Array(w * h * 4);
    await frame.copyTo(bytes, { format: 'RGBX' });
    return this.sourceFromBytes(w, h, bytes, turn);
  }

  release(source) {
    if (!source || !source.tex) return;
    source.tex.destroy();
    for (const t of source.shrunk.values()) t.destroy();
    source.shrunk.clear();
    source.tex = null;
  }

  #targetsFor(w, h) {
    const key = `${w}x${h}`;
    let t = this.targets.get(key);
    if (t) { this.targets.delete(key); this.targets.set(key, t); return t; }
    if (this.targets.size >= 3) { const [oldKey, old] = this.targets.entries().next().value; for (const x of [old.a, old.b, old.temp, old.out]) x.destroy(); old.read.destroy(); this.targets.delete(oldKey); }
    const row = Math.ceil((w * 4) / 256) * 256;
    t = {
      a: this.#texture(w, h, FLOAT), b: this.#texture(w, h, FLOAT), temp: this.#texture(w, h, FLOAT),
      out: this.#texture(w, h, 'rgba8unorm', GPUTextureUsage.COPY_SRC), row,
      read: this.device.createBuffer({ size: row * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
    };
    this.targets.set(key, t);
    return t;
  }

  #uniform(values) {
    let buffer = this.uniforms[this.used];
    if (!buffer) { buffer = this.device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); this.uniforms.push(buffer); }
    this.used++;
    const data = new Float32Array(32);
    data.set(values);
    this.device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }
  #bind(pipeline, buffer, ...textures) {
    return this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }, ...textures.map((t, i) => ({ binding: i + 1, resource: t.createView() }))] });
  }
  #pass(encoder, target, clear) {
    return encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: clear ? 'clear' : 'load', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
  }

  /** The texture to read a part's picture from: the picture itself, or a copy averaged down for a small drawing. */
  #shrunk(encoder, source, n) {
    if (n <= 1) return { tex: source.tex, w: source.w, h: source.h };
    const w = Math.ceil(source.w / n), h = Math.ceil(source.h / n);
    let tex = source.shrunk.get(n);
    if (!tex) {
      tex = this.#texture(w, h, FLOAT);
      source.shrunk.set(n, tex);
      const pass = this.#pass(encoder, tex, true);
      pass.setPipeline(this.shrink);
      pass.setBindGroup(0, this.#bind(this.shrink, this.#uniform([n, source.w, source.h, 0]), source.tex));
      pass.draw(3);
      pass.end();
    }
    return { tex, w, h };
  }

  /** Draw a plan at outW by outH and return its RGBA bytes. `sourceOf(part)` gives the picture of a part, or null. */
  async render(plan, outW, outH, sourceOf) {
    const t = this.#targetsFor(outW, outH);
    const k = outW / plan.width;
    this.used = 0;
    const encoder = this.device.createCommandEncoder();
    // what each part needs is worked out first, because a picture may have to be averaged down before it is drawn
    const ready = plan.layers.map((layer) => ({
      blend: layer.blend,
      parts: layer.parts.map((part) => {
        if (part.kind === 'solid') {
          const [r, g, b] = hexColor(part.color);
          const w = part.wipe;
          return { tex: this.blank, values: [k, 0, 0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 1, part.opacity, 1, 0, w ? (w.keep === 'new' ? 2 : 1) : 0, w ? WIPE_DIR[w.dir] || 0 : 0, w ? w.p : 0, 1, outW, outH, 1, 1, r, g, b, 1] };
        }
        const source = sourceOf(part);
        if (!source || !source.tex) return null;
        const g = placement(part, plan, source, k);
        const s = this.#shrunk(encoder, source, g.shrink);
        const w = part.wipe;
        return { tex: s.tex, values: [k, g.cx, g.cy, g.size, g.cos, g.sin, g.flipX, g.flipY, g.sw, g.sh, g.tw, g.th, g.cropL, g.cropT, g.cropR, g.cropB, g.edge, part.opacity, g.shrink, g.turn4, w ? (w.keep === 'new' ? 2 : 1) : 0, w ? WIPE_DIR[w.dir] || 0 : 0, w ? w.p : 0, 0, outW, outH, s.w, s.h, 0, 0, 0, 0] };
      }).filter(Boolean),
    })).filter((layer) => layer.parts.length);

    let acc = t.a, other = t.b;
    this.#pass(encoder, acc, true).end();
    for (const layer of ready) {
      const direct = layer.parts.length === 1 && layer.blend === 'normal';
      const pipeline = direct ? this.partOver : this.partPlus;
      const pass = this.#pass(encoder, direct ? acc : t.temp, !direct);
      pass.setPipeline(pipeline);
      for (const part of layer.parts) { pass.setBindGroup(0, this.#bind(pipeline, this.#uniform(part.values), part.tex)); pass.draw(3); }
      pass.end();
      if (direct) continue;
      const mix = this.#pass(encoder, other, true);
      mix.setPipeline(this.blend);
      mix.setBindGroup(0, this.#bind(this.blend, this.#uniform([MODES[layer.blend] || 0]), acc, t.temp));
      mix.draw(3);
      mix.end();
      [acc, other] = [other, acc];
    }
    const last = encoder.beginRenderPass({ colorAttachments: [{ view: t.out.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    last.setPipeline(this.finish);
    last.setBindGroup(0, this.#bind(this.finish, this.#uniform([...hexColor(plan.background), 1]), acc));
    last.draw(3);
    last.end();
    encoder.copyTextureToBuffer({ texture: t.out }, { buffer: t.read, bytesPerRow: t.row, rowsPerImage: outH }, [outW, outH]);
    this.device.queue.submit([encoder.finish()]);
    return this.#unpack(t.read, t.row, outW, outH);
  }

  async #unpack(buffer, row, w, h) {
    await buffer.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(buffer.getMappedRange());
    const out = new Uint8ClampedArray(w * h * 4);
    if (row === w * 4) out.set(mapped.subarray(0, w * h * 4));
    else for (let y = 0; y < h; y++) out.set(mapped.subarray(y * row, y * row + w * 4), y * w * 4);
    buffer.unmap();
    return out;
  }
  async #readTexture(tex, w, h) {
    const row = Math.ceil((w * 4) / 256) * 256;
    const buffer = this.device.createBuffer({ size: row * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = this.device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: tex }, { buffer, bytesPerRow: row, rowsPerImage: h }, [w, h]);
    this.device.queue.submit([encoder.finish()]);
    const out = await this.#unpack(buffer, row, w, h);
    buffer.destroy();
    return out;
  }
}
