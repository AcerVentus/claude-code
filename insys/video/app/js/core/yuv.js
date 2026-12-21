// Turning a finished RGBA picture into the form video encoders take (planar Y, Cb, Cr with
// colour at half size, "I420"), in the standard for high-definition video: BT.709, limited
// range (black is 16, white is 235). The export does this itself, rather than leaving it to
// the encoder, so that every computer writes the same, plainly labelled colours and every
// player shows them alike.

/** Labels that go on every exported frame. */
export const EXPORT_COLOR = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };

// fixed point, 16 fractional bits
const YR = Math.round(0.2126 * (219 / 255) * 65536), YG = Math.round(0.7152 * (219 / 255) * 65536), YB = Math.round(0.0722 * (219 / 255) * 65536);
const UR = Math.round((-0.2126 / 1.8556) * (224 / 255) * 65536), UG = Math.round((-0.7152 / 1.8556) * (224 / 255) * 65536), UB = Math.round((0.9278 / 1.8556) * (224 / 255) * 65536);
const VR = Math.round((0.7874 / 1.5748) * (224 / 255) * 65536), VG = Math.round((-0.7152 / 1.5748) * (224 / 255) * 65536), VB = Math.round((-0.0722 / 1.5748) * (224 / 255) * 65536);

/**
 * RGBA bytes (width × height, both even) to one I420 buffer: the Y plane, then Cb, then Cr.
 * Each colour sample is the average of the four pixels it covers.
 */
export function rgbaToI420(rgba, width, height, out = null) {
  if (width % 2 || height % 2) throw new Error('A film picture needs an even width and height.');
  const ySize = width * height, cw = width >> 1, ch = height >> 1, cSize = cw * ch;
  const yuv = out && out.length === ySize + 2 * cSize ? out : new Uint8Array(ySize + 2 * cSize);
  for (let i = 0, p = 0; i < ySize; i++, p += 4) {
    yuv[i] = 16 + ((YR * rgba[p] + YG * rgba[p + 1] + YB * rgba[p + 2] + 32768) >> 16);
  }
  let u = ySize, v = ySize + cSize;
  for (let y = 0; y < height; y += 2) {
    let p = y * width * 4, q = p + width * 4;
    for (let x = 0; x < cw; x++, p += 8, q += 8) {
      const r = rgba[p] + rgba[p + 4] + rgba[q] + rgba[q + 4];
      const g = rgba[p + 1] + rgba[p + 5] + rgba[q + 1] + rgba[q + 5];
      const b = rgba[p + 2] + rgba[p + 6] + rgba[q + 2] + rgba[q + 6];
      // the sums are four pixels, so two more bits come off; 128 is added before the shift to keep it exact
      yuv[u++] = (UR * r + UG * g + UB * b + (128 << 18) + (1 << 17)) >> 18;
      yuv[v++] = (VR * r + VG * g + VB * b + (128 << 18) + (1 << 17)) >> 18;
    }
  }
  return yuv;
}

/** The layout WebCodecs wants for that buffer. */
export function i420Layout(width, height) {
  const ySize = width * height, cw = width >> 1, cSize = cw * (height >> 1);
  return [{ offset: 0, stride: width }, { offset: ySize, stride: cw }, { offset: ySize + cSize, stride: cw }];
}

/** One Y, Cb, Cr value back to [r, g, b], the way a player turns it back (for tests). */
export function yuvToRgb(y, cb, cr) {
  const Y = (y - 16) / 219, U = (cb - 128) / 224, V = (cr - 128) / 224;
  const r = Y + 1.5748 * V, b = Y + 1.8556 * U, g = (Y - 0.2126 * r - 0.0722 * b) / 0.7152;
  return [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x * 255))));
}
