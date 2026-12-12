// Image decoding for sprite sheets: read the size from the file header,
// shrink sheets that are larger than the GPU allows, and keep alpha
// premultiplied so edges filter cleanly (no dark fringes).

import { frameCorners } from './atlas.js';

/** Width/height from a PNG/JPEG/WebP header without decoding. */
export async function imageSize(blob) {
  const head = new Uint8Array(await blob.slice(0, 64 * 1024).arrayBuffer());
  const dv = new DataView(head.buffer);
  // PNG
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
    return { width: dv.getUint32(16), height: dv.getUint32(20), type: 'png' };
  }
  // JPEG: scan for SOFn
  if (head[0] === 0xff && head[1] === 0xd8) {
    let p = 2;
    while (p + 9 < head.length) {
      if (head[p] !== 0xff) { p++; continue; }
      const marker = head[p + 1];
      const len = dv.getUint16(p + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { width: dv.getUint16(p + 7), height: dv.getUint16(p + 5), type: 'jpeg' };
      }
      p += 2 + len;
    }
  }
  // WebP (VP8X / VP8 / VP8L)
  if (head[0] === 0x52 && head[1] === 0x49 && head[8] === 0x57 && head[9] === 0x45) {
    const chunk = String.fromCharCode(head[12], head[13], head[14], head[15]);
    if (chunk === 'VP8X') return { width: 1 + (head[24] | (head[25] << 8) | (head[26] << 16)), height: 1 + (head[27] | (head[28] << 8) | (head[29] << 16)), type: 'webp' };
    if (chunk === 'VP8L') { const b = dv.getUint32(21, true); return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1, type: 'webp' }; }
    if (chunk === 'VP8 ') return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff, type: 'webp' };
  }
  return null;
}

/**
 * Decode an image blob into an ImageBitmap no larger than maxSize.
 * @returns {Promise<{bitmap: ImageBitmap, width:number, height:number, origWidth:number, origHeight:number}>}
 */
export async function decodeImage(blob, maxSize = 4096, name = 'image') {
  let size = await imageSize(blob).catch(() => null);
  const opts = { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' };
  let bitmap;
  try {
    if (size && (size.width > maxSize || size.height > maxSize)) {
      const k = maxSize / Math.max(size.width, size.height);
      bitmap = await createImageBitmap(blob, { ...opts, resizeWidth: Math.max(1, Math.floor(size.width * k)), resizeHeight: Math.max(1, Math.floor(size.height * k)), resizeQuality: 'high' });
    } else {
      bitmap = await createImageBitmap(blob, opts);
      if (!size) size = { width: bitmap.width, height: bitmap.height };
      if (bitmap.width > maxSize || bitmap.height > maxSize) {
        const k = maxSize / Math.max(bitmap.width, bitmap.height);
        const small = await createImageBitmap(bitmap, { ...opts, resizeWidth: Math.floor(bitmap.width * k), resizeHeight: Math.floor(bitmap.height * k), resizeQuality: 'high' });
        bitmap.close();
        bitmap = small;
      }
    }
  } catch (err) {
    throw new Error(`Could not decode ${name}${size ? ` (${size.width}×${size.height})` : ''}: ${err.message || err}. The file may be damaged, or too large for this device's memory.`);
  }
  return { bitmap, width: bitmap.width, height: bitmap.height, origWidth: size.width, origHeight: size.height };
}

export function make2D(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

/**
 * Draw one atlas frame upright into a canvas (handles rotation/flip).
 * @param {ImageBitmap} bitmap
 * @param {import('./atlas.js').AtlasFrame} f
 * @param {number} k  bitmap pixels per original atlas pixel
 */
export function frameToCanvas(bitmap, f, k, maxDim = 0) {
  let s = 1;
  if (maxDim > 0) s = Math.min(1, maxDim / Math.max(f.cw, f.ch));
  const W = Math.max(1, Math.round(f.cw * s));
  const H = Math.max(1, Math.round(f.ch * s));
  const c = make2D(W, H);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  const [tl, tr, bl] = frameCorners(f);
  // affine map: display (0,0)->tl, (W,0)->tr, (0,H)->bl in atlas pixels; we need the inverse
  // canvas transform maps atlas px -> display px
  const ax = (tr[0] - tl[0]) / W; const ay = (tr[1] - tl[1]) / W; // d atlas / d dispX
  const bx = (bl[0] - tl[0]) / H; const by = (bl[1] - tl[1]) / H; // d atlas / d dispY
  const det = ax * by - bx * ay;
  // inverse of [[ax bx],[ay by]]
  const ia = by / det; const ib = -bx / det; const ic = -ay / det; const id = ax / det;
  // display = M^-1 (atlas - tl); scale atlas by 1/k since bitmap is resized
  g.setTransform(ia / k, ic / k, ib / k, id / k, -(ia * tl[0] + ib * tl[1]), -(ic * tl[0] + id * tl[1]));
  g.drawImage(bitmap, 0, 0);
  return c;
}

/**
 * Where the feet are in a frame: normalized (0..1) content coordinates of the
 * lowest solid row and the horizontal extent / center of the bottom pixels.
 */
export function analyzeFeet(bitmap, frame, k) {
  const c = frameToCanvas(bitmap, frame, k, 256);
  const g = c.getContext('2d', { willReadFrequently: true });
  const { width: W, height: H } = c;
  const data = g.getImageData(0, 0, W, H).data;
  let bottom = -1;
  for (let y = H - 1; y >= 0 && bottom < 0; y--) {
    let n = 0;
    for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 40) n++;
    if (n >= Math.max(2, W * 0.01)) bottom = y;
  }
  if (bottom < 0) return { bottom: 1, left: 0.3, right: 0.7, center: 0.5, top: 0 };
  let top = 0;
  for (let y = 0; y < H; y++) {
    let any = false;
    for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 40) { any = true; break; }
    if (any) { top = y; break; }
  }
  const band = Math.max(2, Math.round((bottom - top) * 0.06));
  let left = W; let right = -1; let sum = 0; let cnt = 0;
  for (let y = Math.max(0, bottom - band); y <= bottom; y++) {
    for (let x = 0; x < W; x++) {
      if (data[(y * W + x) * 4 + 3] > 40) {
        if (x < left) left = x;
        if (x > right) right = x;
        sum += x; cnt++;
      }
    }
  }
  if (right < left) { left = 0; right = W - 1; }
  return { bottom: (bottom + 1) / H, top: top / H, left: left / W, right: (right + 1) / W, center: cnt ? (sum / cnt + 0.5) / W : 0.5 };
}

/** A small upright thumbnail of a frame as a data URL (for menus). */
export async function frameThumbnail(bitmap, frame, k, size = 160) {
  const c = frameToCanvas(bitmap, frame, k, size);
  if (c.convertToBlob) {
    const b = await c.convertToBlob({ type: 'image/png' });
    return URL.createObjectURL(b);
  }
  return c.toDataURL('image/png');
}

/**
 * Draw one atlas frame into the display rectangle (x0,y0)-(x1,y1) of the
 * current canvas transform.
 */
export function drawFrame(ctx, image, frame, x0, y0, x1, y1, flipX = false, flipY = false) {
  const k = image.k;
  // atlas pixels of the display corners top-left, top-right, bottom-left
  const [p0, p1, p2] = frameCorners(frame);
  let q0 = [x0, y0]; let q1 = [x1, y0]; let q2 = [x0, y1];
  if (flipX) { q0 = [x1, q0[1]]; q1 = [x0, q1[1]]; q2 = [x1, q2[1]]; }
  if (flipY) { q0 = [q0[0], y1]; q1 = [q1[0], y1]; q2 = [q2[0], y0]; }
  // affine map from atlas pixels to display: A * (p - p0) + q0
  const e1 = [(p1[0] - p0[0]) * k, (p1[1] - p0[1]) * k];
  const e2 = [(p2[0] - p0[0]) * k, (p2[1] - p0[1]) * k];
  const det = e1[0] * e2[1] - e2[0] * e1[1];
  if (Math.abs(det) < 1e-9) return;
  const f1 = [q1[0] - q0[0], q1[1] - q0[1]];
  const f2 = [q2[0] - q0[0], q2[1] - q0[1]];
  // A = [f1 f2] * inverse([e1 e2])
  const i00 = e2[1] / det; const i01 = -e2[0] / det; const i10 = -e1[1] / det; const i11 = e1[0] / det;
  const a = f1[0] * i00 + f2[0] * i10;
  const b = f1[1] * i00 + f2[1] * i10;
  const c = f1[0] * i01 + f2[0] * i11;
  const d = f1[1] * i01 + f2[1] * i11;
  const px = p0[0] * k; const py = p0[1] * k;
  const e = q0[0] - (a * px + c * py);
  const f = q0[1] - (b * px + d * py);
  ctx.save();
  ctx.transform(a, b, c, d, e, f);
  const sx = frame.x * k; const sy = frame.y * k; const sw = frame.w * k; const sh = frame.h * k;
  if (sw > 0 && sh > 0) ctx.drawImage(image.bitmap, sx, sy, sw, sh, sx, sy, sw, sh);
  ctx.restore();
}
