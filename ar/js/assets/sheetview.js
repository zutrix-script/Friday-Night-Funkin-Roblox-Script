// Sprite sheet previews on a 2D canvas: thumbnails for the sheet list and
// the animated viewer. Frames are drawn exactly like the 3D characters
// (trimmed frames, 90° rotated regions, per-frame and per-clip flips).

import { parseSparrow, parsePacker, parseJsonAtlas, frameCorners } from './atlas.js';
import { guessAnimations, framesByPrefix, framesByIndices, frameGroups } from './animations.js';
import { decodeImage } from './images.js';

/** Read a sheet's atlas and image (scaled to fit maxSize). */
export async function loadSheetImage(sheet, maxSize = 1024) {
  const vfs = sheet.mod.vfs;
  const text = await vfs.text(sheet.atlas);
  const parsed = sheet.format === 'sparrow' ? parseSparrow(text) : sheet.format === 'packer' ? parsePacker(text) : parseJsonAtlas(text);
  const img = await decodeImage(await vfs.blob(sheet.image), maxSize, sheet.image.split('/').pop());
  return { frames: parsed.frames, image: { ...img, k: img.width / img.origWidth } };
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

/** The frame that best shows what a sheet is: first idle frame, else the first. */
export function posterFrame(frames) {
  const idle = guessAnimations(frames).find((a) => a.name === 'idle' || a.name === 'danceLeft');
  if (idle) {
    const list = idle.indices ? framesByIndices(frames, idle.prefix, idle.indices) : framesByPrefix(frames, idle.prefix);
    if (list.length) return frames[list[0]];
  }
  return frames[0];
}

/** Draw a frame centred and scaled to fit a canvas (for thumbnails). */
export function drawPoster(canvas, image, frame, pad = 6) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!frame) return;
  const w = frame.cw; const h = frame.ch;
  const s = Math.min((canvas.width - pad * 2) / w, (canvas.height - pad * 2) / h);
  const dw = w * s; const dh = h * s;
  const x0 = (canvas.width - dw) / 2; const y0 = canvas.height - pad - dh;
  ctx.imageSmoothingEnabled = s < 2;
  drawFrame(ctx, image, frame, x0, y0, x0 + dw, y0 + dh, false, false);
}

/** Every animation in a sheet (frames grouped by name), as {prefix, frames:number[]}. */
export function sheetPrefixes(frames) {
  return frameGroups(frames).filter((g) => g.frames.length);
}

/** Make thumbnails a few at a time (each needs the whole sheet decoded). */
export class ThumbQueue {
  constructor(concurrency = 2) {
    this.concurrency = concurrency;
    this.running = 0;
    this.jobs = [];
  }

  add(job) {
    return new Promise((resolve, reject) => {
      this.jobs.push({ job, resolve, reject });
      this.pump();
    });
  }

  clear() { this.jobs.length = 0; }

  pump() {
    while (this.running < this.concurrency && this.jobs.length) {
      const { job, resolve, reject } = this.jobs.shift();
      this.running++;
      Promise.resolve().then(job).then(resolve, reject).finally(() => { this.running--; this.pump(); });
    }
  }
}
