// Sprite sheet previews on a 2D canvas: thumbnails for the sheet list and
// the animated viewer. Frames are drawn exactly like the 3D characters
// (trimmed frames, 90° rotated regions, per-frame and per-clip flips).

import { parseSparrow, parsePacker, parseJsonAtlas } from './atlas.js';
import { guessAnimations, framesByPrefix, framesByIndices, frameGroups } from './animations.js';
import { decodeImage, drawFrame } from './images.js';

export { drawFrame };

/** Read a sheet's atlas and image (scaled to fit maxSize). */
export async function loadSheetImage(sheet, maxSize = 1024) {
  const vfs = sheet.mod.vfs;
  const text = await vfs.text(sheet.atlas);
  const parsed = sheet.format === 'sparrow' ? parseSparrow(text) : sheet.format === 'packer' ? parsePacker(text) : parseJsonAtlas(text);
  const img = await decodeImage(await vfs.blob(sheet.image), maxSize, sheet.image.split('/').pop());
  return { frames: parsed.frames, image: { ...img, k: img.width / img.origWidth } };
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
