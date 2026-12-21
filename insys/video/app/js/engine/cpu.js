// Drawing without a graphics card: the reference renderer of core/raster.js behind the same doors
// as engine/gpu.js. Slow and exact; used when WebGPU is not there, and by the tests as the yardstick.
import { renderPlan } from '../core/raster.js';

export class CpuRenderer {
  kind = 'cpu';
  info = { vendor: '', architecture: '', description: 'No graphics card in use', software: true };
  upload = 'bytes';
  maxSize = 8192;
  lost = false;
  sourceFromBytes(w, h, bytes, turn = 0) {
    return { w, h, turn, data: bytes, bytes: w * h * 4 };
  }
  async sourceFromFrame(frame, turn = 0) {
    const rect = frame.visibleRect || { width: frame.codedWidth, height: frame.codedHeight };
    const bytes = new Uint8Array(rect.width * rect.height * 4);
    await frame.copyTo(bytes, { format: 'RGBX' });
    return this.sourceFromBytes(rect.width, rect.height, bytes, turn);
  }
  release(source) { if (source) source.data = null; }
  async render(plan, outW, outH, sourceOf) {
    return renderPlan(plan, outW, outH, (part) => { const s = sourceOf(part); return s && s.data ? s : null; });
  }
}
