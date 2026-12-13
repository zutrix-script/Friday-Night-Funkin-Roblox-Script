// A synthetic patterned floor (and a wall), rendered from any camera pose:
// test pictures for the floor tracker (unit tests and the camera e2e video).

import { rayWorld, expq } from '../js/xr/tracker.js';
import { qmul } from '../js/xr/motion.js';

const DEG = Math.PI / 180;

// value noise: a floor with detail at a few sizes (like carpet, wood grain, tiles)
function hash(i, j) {
  let n = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
export function vnoise(x, y) {
  const xi = Math.floor(x); const yi = Math.floor(y);
  let fx = x - xi; let fy = y - yi;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi); const b = hash(xi + 1, yi); const c = hash(xi, yi + 1); const d = hash(xi + 1, yi + 1);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
export const floorTex = (x, z) => 30 + 90 * vnoise(x * 3, z * 3) + 70 * vnoise(x * 9 + 17, z * 9) + 50 * vnoise(x * 24, z * 24 + 5);
const wallTex = (x, y) => 60 + 120 * vnoise(x * 6 + 40, y * 6);
export const WALL_Z = -4;

/** The picture a camera at (q, t) sees: floor, and a wall ahead (not on the floor: must be ignored). */
export function render(intr, q, t) {
  const img = new Uint8Array(intr.w * intr.h);
  const offs = [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]];
  for (let y = 0; y < intr.h; y++) {
    for (let x = 0; x < intr.w; x++) {
      let v = 0;
      for (const [ox, oy] of offs) {
        const d = rayWorld(q, intr, x + ox, y + oy);
        let s = d[1] < -1e-4 ? -t[1] / d[1] : Infinity;
        const sw = d[2] < -1e-4 ? (WALL_Z - t[2]) / d[2] : Infinity;
        if (sw < s) s = sw;
        if (!Number.isFinite(s)) { v += 200; continue; }
        const P = [t[0] + s * d[0], t[1] + s * d[1], t[2] + s * d[2]];
        v += s === sw ? wallTex(P[0], P[1]) : floorTex(P[0], P[2]);
      }
      img[y * intr.w + x] = Math.max(0, Math.min(255, Math.round(v / 4)));
    }
  }
  return img;
}

/** Phone upright, tilted down by `pitch` degrees, turned left by `yaw` degrees, rolled by `roll`. */
export const phone = (pitch, yaw = 0, roll = 0) => qmul(qmul(expq([0, yaw * DEG, 0]), expq([pitch * DEG, 0, 0])), expq([0, 0, roll * DEG]));
