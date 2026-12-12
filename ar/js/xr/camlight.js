// Room light from the camera image, for camera mode (no ARCore light
// estimation there). Small samples of the live picture are spread over a
// coarse map of directions around you, so the estimate gets better as you
// look around: the map's average gives the ambient light (as spherical
// harmonics, the same form ARCore reports), a bright patch (a window, a
// lamp) gives the main light's direction, color and strength.
//
// Also the geometry that matches the 3D camera to the video on screen
// (the video fills the screen like CSS object-fit: cover).

/** sRGB byte -> linear 0..1 */
const LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LUT[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
export const srgbToLinear = (byte) => LUT[byte];

/** Part of the video (in video pixels) that is visible on a sw x sh screen. */
export function coverCrop(vw, vh, sw, sh) {
  const s = Math.max(sw / vw, sh / vh);
  const w = Math.min(vw, sw / s);
  const h = Math.min(vh, sh / s);
  return { x: (vw - w) / 2, y: (vh - h) / 2, w, h, scale: s };
}

/**
 * Vertical field of view (degrees) of the visible picture.
 * @param {number} fovLong  the camera's field of view across the long side of its video (degrees)
 */
export function coverFov(fovLong, vw, vh, sw, sh) {
  const f = (Math.max(vw, vh) / 2) / Math.tan((fovLong * Math.PI) / 360);
  const crop = coverCrop(vw, vh, sw, sh);
  return (2 * Math.atan((crop.h / 2) / f) * 180) / Math.PI;
}

// three.js SphericalHarmonics3 basis (same order and constants)
function shBasis(x, y, z, out) {
  out[0] = 0.282095;
  out[1] = 0.488603 * y;
  out[2] = 0.488603 * z;
  out[3] = 0.488603 * x;
  out[4] = 1.092548 * x * y;
  out[5] = 1.092548 * y * z;
  out[6] = 0.315392 * (3 * z * z - 1);
  out[7] = 1.092548 * x * z;
  out[8] = 0.546274 * (x * x - y * y);
  return out;
}

const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// A typical room picture averages about middle grey (0.18 linear) after the
// camera's auto exposure; that should light the characters like the app's
// default indoor light (ambient 0.62).
export const AMBIENT_SCALE = 0.62 / 0.18;

export class RoomLightEstimator {
  /** @param {{az?:number, el?:number}} [o]  map resolution (azimuth x elevation bins) */
  constructor({ az = 36, el = 18 } = {}) {
    this.nAz = az;
    this.nEl = el;
    const n = az * el;
    this.color = new Float32Array(n * 3);
    this.weight = new Float32Array(n);  // how much we've seen of each direction (0..1)
    this.dirs = new Float32Array(n * 3);
    this.solid = new Float32Array(n);   // solid angle of each bin
    for (let j = 0; j < el; j++) {
      const e0 = -Math.PI / 2 + (j / el) * Math.PI;
      const e1 = -Math.PI / 2 + ((j + 1) / el) * Math.PI;
      const ec = (e0 + e1) / 2;
      for (let i = 0; i < az; i++) {
        const a = ((i + 0.5) / az) * Math.PI * 2;
        const k = j * az + i;
        this.dirs[k * 3] = Math.cos(ec) * Math.sin(a);
        this.dirs[k * 3 + 1] = Math.sin(ec);
        this.dirs[k * 3 + 2] = Math.cos(ec) * Math.cos(a);
        this.solid[k] = ((Math.PI * 2) / az) * (Math.sin(e1) - Math.sin(e0));
      }
    }
    this.samples = 0;
    this.acc = new Float32Array(n * 4); // per-sample accumulation (r, g, b, count)
  }

  reset() {
    this.color.fill(0);
    this.weight.fill(0);
    this.samples = 0;
  }

  /** Bin index for a unit direction. */
  bin(x, y, z) {
    const el = Math.asin(Math.max(-1, Math.min(1, y)));
    let a = Math.atan2(x, z);
    if (a < 0) a += Math.PI * 2;
    const i = Math.min(this.nAz - 1, Math.floor((a / (Math.PI * 2)) * this.nAz));
    const j = Math.min(this.nEl - 1, Math.max(0, Math.floor(((el + Math.PI / 2) / Math.PI) * this.nEl)));
    return j * this.nAz + i;
  }

  /**
   * Add one small picture.
   * @param {Uint8ClampedArray} rgba  W*H*4 sRGB pixels
   * @param {number} W
   * @param {number} H
   * @param {(u:number, v:number) => number[]} dirAt  world direction (unit) through
   *   picture point (u, v), both 0..1 from the top left
   * @param {number} [rate]  how fast new pictures replace what was seen (0..1)
   */
  addSample(rgba, W, H, dirAt, rate = 0.35) {
    const acc = this.acc;
    acc.fill(0);
    // directions of a coarse grid, interpolated in between (cheap)
    const G = 6;
    const grid = [];
    for (let gy = 0; gy <= G; gy++) for (let gx = 0; gx <= G; gx++) grid.push(dirAt(gx / G, gy / G));
    for (let y = 0; y < H; y++) {
      const v = ((y + 0.5) / H) * G;
      const gy = Math.min(G - 1, Math.floor(v));
      const fy = v - gy;
      for (let x = 0; x < W; x++) {
        const u = ((x + 0.5) / W) * G;
        const gx = Math.min(G - 1, Math.floor(u));
        const fx = u - gx;
        const a = grid[gy * (G + 1) + gx];
        const b = grid[gy * (G + 1) + gx + 1];
        const c = grid[(gy + 1) * (G + 1) + gx];
        const d = grid[(gy + 1) * (G + 1) + gx + 1];
        const dx = (a[0] * (1 - fx) + b[0] * fx) * (1 - fy) + (c[0] * (1 - fx) + d[0] * fx) * fy;
        const dy = (a[1] * (1 - fx) + b[1] * fx) * (1 - fy) + (c[1] * (1 - fx) + d[1] * fx) * fy;
        const dz = (a[2] * (1 - fx) + b[2] * fx) * (1 - fy) + (c[2] * (1 - fx) + d[2] * fx) * fy;
        const l = Math.hypot(dx, dy, dz) || 1;
        const k = this.bin(dx / l, dy / l, dz / l);
        const p = (y * W + x) * 4;
        acc[k * 4] += LUT[rgba[p]];
        acc[k * 4 + 1] += LUT[rgba[p + 1]];
        acc[k * 4 + 2] += LUT[rgba[p + 2]];
        acc[k * 4 + 3] += 1;
      }
    }
    const n = this.nAz * this.nEl;
    for (let k = 0; k < n; k++) {
      const cnt = acc[k * 4 + 3];
      if (!cnt) continue;
      const w = this.weight[k];
      // the first look at a direction counts fully, later looks blend in
      const t = w > 0 ? rate : 1;
      for (let ch = 0; ch < 3; ch++) {
        this.color[k * 3 + ch] += (acc[k * 4 + ch] / cnt - this.color[k * 3 + ch]) * t;
      }
      this.weight[k] = Math.min(1, w + 0.5);
    }
    this.samples++;
  }

  /**
   * The light estimate, or null before the first sample.
   * @returns {{sh:Float32Array, dir:number[], color:number[], intensity:number, mean:number[], coverage:number, contrast:number}|null}
   */
  estimate() {
    if (!this.samples) return null;
    const n = this.nAz * this.nEl;
    // average of what was seen; unseen directions are filled with a guess:
    // a bit brighter above (ceiling lights), darker below (floor)
    let seen = 0;
    let total = 0;
    const mean = [0, 0, 0];
    for (let k = 0; k < n; k++) {
      if (!this.weight[k]) continue;
      const s = this.solid[k];
      seen += s;
      for (let ch = 0; ch < 3; ch++) mean[ch] += this.color[k * 3 + ch] * s;
    }
    total = Math.PI * 4;
    for (let ch = 0; ch < 3; ch++) mean[ch] /= Math.max(seen, 1e-6);
    const meanL = Math.max(lum(mean[0], mean[1], mean[2]), 1e-4);

    // bright patch: the brightest of the directions seen so far (about 8% of them)
    const order = [];
    for (let k = 0; k < n; k++) if (this.weight[k]) order.push(k);
    order.sort((a, b) => lum(this.color[b * 3], this.color[b * 3 + 1], this.color[b * 3 + 2]) - lum(this.color[a * 3], this.color[a * 3 + 1], this.color[a * 3 + 2]));
    let area = 0;
    const kd = [0, 0, 0];
    const kc = [0, 0, 0];
    let kl = 0;
    for (const k of order) {
      const s = this.solid[k];
      const c = [this.color[k * 3], this.color[k * 3 + 1], this.color[k * 3 + 2]];
      const l = lum(c[0], c[1], c[2]);
      const ex = Math.max(0, l - meanL) * s;
      for (let ch = 0; ch < 3; ch++) { kd[ch] += this.dirs[k * 3 + ch] * ex; kc[ch] += c[ch] * s; }
      kl += l * s;
      area += s;
      if (area > seen * 0.08) break;
    }
    const peakL = kl / Math.max(area, 1e-6);
    const contrast = peakL / meanL; // 1 = flat, big = one strong light
    let dir = [kd[0], kd[1], kd[2]];
    let dl = Math.hypot(dir[0], dir[1], dir[2]);
    if (dl < 1e-6 || contrast < 1.4) { dir = [0.2, 0.9, 0.35]; dl = Math.hypot(0.2, 0.9, 0.35); }
    dir = dir.map((v) => v / dl);
    // lights are above us; a bright floor patch (sunlit spot) still means light from above
    dir[1] = Math.max(Math.abs(dir[1]), 0.42);
    dl = Math.hypot(dir[0], dir[1], dir[2]);
    dir = dir.map((v) => v / dl);
    const km = Math.max(kc[0], kc[1], kc[2], 1e-6);
    const color = contrast < 1.4 ? mean.map((v) => v / Math.max(mean[0], mean[1], mean[2], 1e-6)) : kc.map((v) => v / km);

    // ambient spherical harmonics from the map (the main light keeps part of it)
    const sh = new Float32Array(27);
    const basis = new Float32Array(9);
    for (let k = 0; k < n; k++) {
      const x = this.dirs[k * 3]; const y = this.dirs[k * 3 + 1]; const z = this.dirs[k * 3 + 2];
      let c0; let c1; let c2;
      if (this.weight[k]) {
        c0 = this.color[k * 3]; c1 = this.color[k * 3 + 1]; c2 = this.color[k * 3 + 2];
      } else {
        const g = y > 0 ? 1 + 0.35 * y : 1 + 0.45 * y;
        c0 = mean[0] * g; c1 = mean[1] * g; c2 = mean[2] * g;
      }
      shBasis(x, y, z, basis);
      const s = this.solid[k] * AMBIENT_SCALE;
      for (let i = 0; i < 9; i++) {
        sh[i * 3] += c0 * basis[i] * s;
        sh[i * 3 + 1] += c1 * basis[i] * s;
        sh[i * 3 + 2] += c2 * basis[i] * s;
      }
    }
    // a soft key light even in flat light (shading reads better); strong with contrast
    const intensity = Math.min(2.4, 0.6 + Math.max(0, contrast - 1) * 0.5) * (meanL / 0.18);
    return { sh, dir, color, intensity, mean, coverage: seen / total, contrast };
  }
}
