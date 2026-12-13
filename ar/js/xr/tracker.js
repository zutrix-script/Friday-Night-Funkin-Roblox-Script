// Floor tracking for camera mode: follows your steps by watching the floor
// in the camera picture, so the characters stay put while you walk around
// them - the way camera apps' world effects work, without WebXR (Safari on
// iPhone has none). The gyroscope gives the phone's rotation; this finds
// where the phone is.
//
// Each frame (grayscale, about 320 px on the long side):
//   1. floor points seen before are followed with pyramidal Lucas-Kanade
//      optical flow, starting where the gyroscope says they should be, and
//      checked by tracking them back;
//   2. the camera pose that best explains where they are now is found:
//      RANSAC over pairs of points for the position (the rotation is the
//      gyroscope's), then a least-squares refinement of the whole pose with
//      the gyroscope's rotation as a prior;
//   3. new corners (Shi-Tomasi) are added where the picture shows floor,
//      and placed on the floor plane (y = 0) from the current pose.
// The scale comes from the assumed phone height, like the rest of camera
// mode. Plain JavaScript without the DOM: runs in a worker or in tests.
//
// Conventions: quaternions [x, y, z, w] rotate camera to world (three.js:
// y up, the camera looks down -z); pixel (x, y) has y going down.

import { qmul, qrotate, qnormalize } from './motion.js';

export const TRACK_LONG = 320;   // processing size: long side in pixels
const LEVELS = 3;                // image pyramid levels
const WIN = 4;                   // optical flow window half size (9 x 9)
const NWIN = (2 * WIN + 1) ** 2;
const MAX_ITER = 12;
const TARGET = 100;              // floor points to keep
const CELL = 26;                 // one new point per grid cell at most
const MIN_EIG = 4;               // corner strength (gradient^2 per pixel)
const FB_MAX = 0.7;              // forward-backward check (px)
const RANSAC_PX = 4;
const INLIER_PX = 2;
const MIN_INLIERS = 10;
const MAX_RANGE = 6;             // m: points farther away are too imprecise
const MIN_DOWN = Math.sin((7 * Math.PI) / 180); // at least this far below the horizon
const ROT_SIGMA = 0.03;          // rad: how far the picture may correct the gyroscope

/** Processing size and camera intrinsics for a video of vw x vh with this long-side field of view. */
export function trackIntrinsics(vw, vh, fovLong) {
  const k = TRACK_LONG / Math.max(vw, vh);
  const w = Math.max(16, Math.round(vw * k));
  const h = Math.max(16, Math.round(vh * k));
  const f = (Math.max(w, h) / 2) / Math.tan((fovLong * Math.PI) / 360);
  return { w, h, fx: f, fy: f, cx: (w - 1) / 2, cy: (h - 1) / 2 };
}

// ------------------------------------------------------------ images

function blur121(src, w, h) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const a = src[r + (x > 0 ? x - 1 : 0)];
      const c = src[r + (x < w - 1 ? x + 1 : x)];
      tmp[r + x] = (a + 2 * src[r + x] + c) * 0.25;
    }
  }
  for (let y = 0; y < h; y++) {
    const up = (y > 0 ? y - 1 : 0) * w;
    const dn = (y < h - 1 ? y + 1 : y) * w;
    const r = y * w;
    for (let x = 0; x < w; x++) out[r + x] = (tmp[up + x] + 2 * tmp[r + x] + tmp[dn + x]) * 0.25;
  }
  return out;
}

function half(lv) {
  const w = lv.w >> 1;
  const h = lv.h >> 1;
  const d = new Float32Array(w * h);
  const s = lv.d;
  const W = lv.w;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * 2 * W + x * 2;
      d[y * w + x] = (s[i] + s[i + 1] + s[i + W] + s[i + W + 1]) * 0.25;
    }
  }
  return { w, h, d: blur121(d, w, h) };
}

function gradients(lv) {
  const { w, h, d } = lv;
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      // Scharr, scaled to intensity per pixel
      gx[i] = (3 * (d[i - w + 1] - d[i - w - 1]) + 10 * (d[i + 1] - d[i - 1]) + 3 * (d[i + w + 1] - d[i + w - 1])) / 32;
      gy[i] = (3 * (d[i + w - 1] - d[i - w - 1]) + 10 * (d[i + w] - d[i - w]) + 3 * (d[i + w + 1] - d[i - w + 1])) / 32;
    }
  }
  lv.gx = gx;
  lv.gy = gy;
}

/** Gaussian pyramid with gradients of a grayscale picture. */
export function buildPyramid(gray, w, h, levels = LEVELS) {
  const base = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) base[i] = gray[i];
  const pyr = [{ w, h, d: blur121(base, w, h) }];
  for (let l = 1; l < levels; l++) pyr.push(half(pyr[l - 1]));
  for (const lv of pyr) gradients(lv);
  return pyr;
}

const fits = (lv, x, y) => x >= WIN && y >= WIN && x < lv.w - WIN - 1 && y < lv.h - WIN - 1;

/** Bilinear samples of the window around (x, y) (caller checks it fits). */
function patch(d, w, x, y, out) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const ax = x - xi;
  const ay = y - yi;
  const w00 = (1 - ax) * (1 - ay);
  const w10 = ax * (1 - ay);
  const w01 = (1 - ax) * ay;
  const w11 = ax * ay;
  let k = 0;
  for (let j = -WIN; j <= WIN; j++) {
    let i = (yi + j) * w + xi - WIN;
    for (let n = -WIN; n <= WIN; n++, k++, i++) out[k] = d[i] * w00 + d[i + 1] * w10 + d[i + w] * w01 + d[i + w + 1] * w11;
  }
}

const T = new Float32Array(NWIN);
const TX = new Float32Array(NWIN);
const TY = new Float32Array(NWIN);
const J = new Float32Array(NWIN);

/**
 * Pyramidal Lucas-Kanade: where did the point (px, py) of `prev` go in `next`?
 * @returns {{x:number, y:number, err:number}|null}
 */
export function lkTrack(prev, next, px, py, guessX = px, guessY = py) {
  // start at the coarsest level with room around the point (near the edges, a finer one)
  let top = prev.length - 1;
  while (top > 0 && !fits(prev[top], px / (1 << top), py / (1 << top))) top--;
  let dx = (guessX - px) / (1 << top);
  let dy = (guessY - py) / (1 << top);
  let err = 0;
  for (let L = top; L >= 0; L--) {
    const P = prev[L];
    const Q = next[L];
    const s = 1 / (1 << L);
    const x0 = px * s;
    const y0 = py * s;
    if (!fits(P, x0, y0)) return null;
    patch(P.d, P.w, x0, y0, T);
    patch(P.gx, P.w, x0, y0, TX);
    patch(P.gy, P.w, x0, y0, TY);
    let a = 0; let b = 0; let c = 0;
    for (let k = 0; k < NWIN; k++) { a += TX[k] * TX[k]; b += TX[k] * TY[k]; c += TY[k] * TY[k]; }
    const det = a * c - b * b;
    const minEig = ((a + c) - Math.sqrt((a - c) * (a - c) + 4 * b * b)) / (2 * NWIN);
    if (det < 1e-9 || minEig < 0.05) return null;
    for (let it = 0; it < MAX_ITER; it++) {
      const x = x0 + dx;
      const y = y0 + dy;
      if (!fits(Q, x, y)) return null;
      patch(Q.d, Q.w, x, y, J);
      let bx = 0; let by = 0; err = 0;
      for (let k = 0; k < NWIN; k++) {
        const diff = T[k] - J[k];
        bx += diff * TX[k];
        by += diff * TY[k];
        err += diff < 0 ? -diff : diff;
      }
      const ux = (c * bx - b * by) / det;
      const uy = (a * by - b * bx) / det;
      dx += ux;
      dy += uy;
      if (ux * ux + uy * uy < 1e-4) break;
    }
    if (L > 0) { dx *= 2; dy *= 2; }
  }
  return { x: px + dx, y: py + dy, err: err / NWIN };
}

/**
 * Strong corners (Shi-Tomasi), at most one per empty grid cell.
 * @param {(x:number, y:number) => boolean} accept  where points may go
 */
export function detectCorners(lv, existing, accept, maxNew, cell = CELL) {
  const { w, h, gx, gy } = lv;
  const W1 = w + 1;
  const sxx = new Float64Array(W1 * (h + 1));
  const sxy = new Float64Array(W1 * (h + 1));
  const syy = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rxx = 0; let rxy = 0; let ryy = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      rxx += gx[i] * gx[i]; rxy += gx[i] * gy[i]; ryy += gy[i] * gy[i];
      const o = (y + 1) * W1 + x + 1;
      sxx[o] = sxx[o - W1] + rxx; sxy[o] = sxy[o - W1] + rxy; syy[o] = syy[o - W1] + ryy;
    }
  }
  const R = 3;
  const area = (2 * R + 1) ** 2;
  const box = (s, x, y) => s[(y + R + 1) * W1 + x + R + 1] - s[(y - R) * W1 + x + R + 1] - s[(y + R + 1) * W1 + x - R] + s[(y - R) * W1 + x - R];
  const nx = Math.ceil(w / cell);
  const ny = Math.ceil(h / cell);
  const used = new Uint8Array(nx * ny);
  for (const f of existing) {
    const cx = Math.floor(f.x / cell); const cy = Math.floor(f.y / cell);
    if (cx >= 0 && cy >= 0 && cx < nx && cy < ny) used[cy * nx + cx] = 1;
  }
  const out = [];
  const m = WIN + 5;
  for (let cy = 0; cy < ny; cy++) {
    for (let cx = 0; cx < nx; cx++) {
      if (used[cy * nx + cx]) continue;
      let best = MIN_EIG; let bx = -1; let by = -1;
      const y1 = Math.min(h - m, (cy + 1) * cell);
      const x1 = Math.min(w - m, (cx + 1) * cell);
      for (let y = Math.max(m, cy * cell); y < y1; y += 2) {
        for (let x = Math.max(m, cx * cell); x < x1; x += 2) {
          const a = box(sxx, x, y) / area;
          const b = box(sxy, x, y) / area;
          const c = box(syy, x, y) / area;
          const e = ((a + c) - Math.sqrt((a - c) * (a - c) + 4 * b * b)) / 2;
          if (e > best && accept(x, y)) { best = e; bx = x; by = y; }
        }
      }
      if (bx >= 0) out.push({ x: bx, y: by, score: best });
    }
  }
  out.sort((p, q) => q.score - p.score);
  return out.slice(0, Math.max(0, maxNew));
}

// ------------------------------------------------------------ geometry

const conj = (q) => [-q[0], -q[1], -q[2], q[3]];

/** Unit world direction through pixel (x, y). */
export function rayWorld(q, intr, x, y) {
  const c = [(x - intr.cx) / intr.fx, -(y - intr.cy) / intr.fy, -1];
  const d = qrotate(q, c);
  const l = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** Pixel where world point X appears, or null behind the camera. */
export function project(X, q, t, intr) {
  const c = qrotate(conj(q), [X[0] - t[0], X[1] - t[1], X[2] - t[2]]);
  if (c[2] > -0.02) return null;
  return [intr.cx + (intr.fx * c[0]) / -c[2], intr.cy - (intr.fy * c[1]) / -c[2]];
}

/** Rotation vector -> quaternion. */
export function expq(v) {
  const a = Math.hypot(v[0], v[1], v[2]);
  if (a < 1e-9) return qnormalize([v[0] / 2, v[1] / 2, v[2] / 2, 1]);
  const s = Math.sin(a / 2) / a;
  return [v[0] * s, v[1] * s, v[2] * s, Math.cos(a / 2)];
}

/** Quaternion -> rotation vector. */
export function logq(q) {
  let [x, y, z, w] = q;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return [2 * x, 2 * y, 2 * z];
  const a = 2 * Math.atan2(s, w);
  return [(x / s) * a, (y / s) * a, (z / s) * a];
}

function solve3(A, b) {
  const [a, bb, c, d, e, f, g, h, i] = A;
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-12) return null;
  const inv = [
    e * i - f * h, c * h - bb * i, bb * f - c * e,
    f * g - d * i, a * i - c * g, c * d - a * f,
    d * h - e * g, bb * g - a * h, a * e - bb * d,
  ];
  return [
    (inv[0] * b[0] + inv[1] * b[1] + inv[2] * b[2]) / det,
    (inv[3] * b[0] + inv[4] * b[1] + inv[5] * b[2]) / det,
    (inv[6] * b[0] + inv[7] * b[1] + inv[8] * b[2]) / det,
  ];
}

function solveN(H, g, n) {
  // Gaussian elimination with partial pivoting (n is 6)
  const M = new Float64Array(n * (n + 1));
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) M[r * (n + 1) + c] = H[r * n + c];
    M[r * (n + 1) + n] = g[r];
  }
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * (n + 1) + c]) > Math.abs(M[p * (n + 1) + c])) p = r;
    if (Math.abs(M[p * (n + 1) + c]) < 1e-12) return null;
    if (p !== c) for (let k = 0; k <= n; k++) { const t = M[c * (n + 1) + k]; M[c * (n + 1) + k] = M[p * (n + 1) + k]; M[p * (n + 1) + k] = t; }
    for (let r = c + 1; r < n; r++) {
      const f = M[r * (n + 1) + c] / M[c * (n + 1) + c];
      for (let k = c; k <= n; k++) M[r * (n + 1) + k] -= f * M[c * (n + 1) + k];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r * (n + 1) + n];
    for (let k = r + 1; k < n; k++) s -= M[r * (n + 1) + k] * x[k];
    x[r] = s / M[r * (n + 1) + r];
  }
  return x;
}

/**
 * The point closest to every ray through the floor points: the camera
 * position, given the rays' world directions (least squares, weighted).
 */
function solvePosition(pts, weights, prior = null, wPrior = 0) {
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b = [0, 0, 0];
  for (let k = 0; k < pts.length; k++) {
    const { d, X } = pts[k];
    const w = weights ? weights[k] : 1;
    // P = I - d d^T
    const p00 = 1 - d[0] * d[0]; const p01 = -d[0] * d[1]; const p02 = -d[0] * d[2];
    const p11 = 1 - d[1] * d[1]; const p12 = -d[1] * d[2]; const p22 = 1 - d[2] * d[2];
    A[0] += w * p00; A[1] += w * p01; A[2] += w * p02;
    A[3] += w * p01; A[4] += w * p11; A[5] += w * p12;
    A[6] += w * p02; A[7] += w * p12; A[8] += w * p22;
    b[0] += w * (p00 * X[0] + p01 * X[1] + p02 * X[2]);
    b[1] += w * (p01 * X[0] + p11 * X[1] + p12 * X[2]);
    b[2] += w * (p02 * X[0] + p12 * X[1] + p22 * X[2]);
  }
  if (prior) {
    A[0] += wPrior; A[4] += wPrior; A[8] += wPrior;
    b[0] += wPrior * prior[0]; b[1] += wPrior * prior[1]; b[2] += wPrior * prior[2];
  }
  return solve3(A, b);
}

/** Sine of the angle between a point's ray and the direction from t to the point. */
function rayError(f, t) {
  const vx = f.X[0] - t[0]; const vy = f.X[1] - t[1]; const vz = f.X[2] - t[2];
  const l = Math.hypot(vx, vy, vz) || 1;
  const d = f.d;
  const cx = d[1] * vz - d[2] * vy;
  const cy = d[2] * vx - d[0] * vz;
  const cz = d[0] * vy - d[1] * vx;
  const dot = d[0] * vx + d[1] * vy + d[2] * vz;
  return dot <= 0 ? 1 : Math.hypot(cx, cy, cz) / l;
}

function reprojError(f, q, t, intr) {
  const p = project(f.X, q, t, intr);
  return p ? Math.hypot(p[0] - f.x, p[1] - f.y) : Infinity;
}

/**
 * Gauss-Newton on the reprojection error of the whole pose (rotation in the
 * camera's frame, position), keeping the rotation near the gyroscope's.
 */
function refinePose(pts, q0, t0, intr, qPrior) {
  let q = q0.slice();
  let t = t0.slice();
  const eps = 1e-5;
  const pert = (k) => {
    if (k < 3) { const v = [0, 0, 0]; v[k] = eps; return [qmul(q, expq(v)), t]; }
    const tt = t.slice(); tt[k - 3] += eps; return [q, tt];
  };
  for (let it = 0; it < 4; it++) {
    const H = new Float64Array(36);
    const g = new Float64Array(6);
    const variants = [0, 1, 2, 3, 4, 5].map(pert);
    for (const f of pts) {
      const p = project(f.X, q, t, intr);
      if (!p) continue;
      const rx = f.x - p[0]; const ry = f.y - p[1];
      const e = Math.hypot(rx, ry);
      const wgt = e < 1.5 ? 1 : 1.5 / e; // Huber
      const jx = new Float64Array(6); const jy = new Float64Array(6);
      let ok = true;
      for (let k = 0; k < 6; k++) {
        const pk = project(f.X, variants[k][0], variants[k][1], intr);
        if (!pk) { ok = false; break; }
        jx[k] = (pk[0] - p[0]) / eps; jy[k] = (pk[1] - p[1]) / eps;
      }
      if (!ok) continue;
      for (let r = 0; r < 6; r++) {
        g[r] += wgt * (jx[r] * rx + jy[r] * ry);
        for (let c = r; c < 6; c++) H[r * 6 + c] += wgt * (jx[r] * jx[c] + jy[r] * jy[c]);
      }
    }
    for (let r = 0; r < 6; r++) for (let c = 0; c < r; c++) H[r * 6 + c] = H[c * 6 + r];
    // the gyroscope's rotation, with ROT_SIGMA radians of give (one pixel of error ~ one sigma)
    const wr = 1 / (ROT_SIGMA * ROT_SIGMA);
    const err = logq(qmul(conj(qPrior), q));
    for (let k = 0; k < 3; k++) { H[k * 6 + k] += wr; g[k] -= wr * err[k]; }
    const dlt = solveN(H, g, 6);
    if (!dlt) break;
    q = qnormalize(qmul(q, expq([dlt[0], dlt[1], dlt[2]])));
    t = [t[0] + dlt[3], t[1] + dlt[4], t[2] + dlt[5]];
    if (Math.abs(dlt[0]) + Math.abs(dlt[1]) + Math.abs(dlt[2]) < 1e-6 && Math.abs(dlt[3]) + Math.abs(dlt[4]) + Math.abs(dlt[5]) < 1e-5) break;
  }
  return { q, t };
}

// ------------------------------------------------------------ the tracker

export class FloorTracker {
  /**
   * @param {{w:number, h:number, fx:number, fy:number, cx:number, cy:number}} intr
   * @param {number[]} position  where the camera starts (x, phone height, z)
   */
  constructor(intr, position) {
    this.intr = intr;
    this.t = position.slice();
    this.q = [0, 0, 0, 1];
    this.points = [];
    this.prev = null;
    this.lastTime = null;
    this.seed = 12345;
    this.frames = 0;
    this.state = 'starting'; // starting | ok | weak
  }

  reset(position) {
    this.points = [];
    this.prev = null;
    this.lastTime = null;
    if (position) this.t = position.slice();
    this.state = 'starting';
  }

  /** The phone height changed: everything scales with it. */
  rescale(k) {
    for (const p of this.points) { p.X[0] *= k; p.X[2] *= k; }
    this.t = this.t.map((v) => v * k);
  }

  setIntrinsics(intr) {
    if (intr.w !== this.intr.w || intr.h !== this.intr.h) this.reset();
    this.intr = intr;
  }

  rand() {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /**
   * Follow one camera frame.
   * @param {Uint8Array|Uint8ClampedArray} gray  intr.w x intr.h pixels
   * @param {number[]} qGyro  the camera's rotation when the frame was taken
   * @param {number} time  ms
   * @returns {{position:number[], q:number[], state:string, inliers:number, points:number}}
   */
  track(gray, qGyro, time) {
    const intr = this.intr;
    const pyr = buildPyramid(gray, intr.w, intr.h);
    const tPrev = this.t;
    const dt = this.lastTime == null ? 1 / 30 : Math.min(0.5, Math.max(0.005, (time - this.lastTime) / 1000));

    // 1. follow the floor points into this frame
    if (this.prev && this.points.length) {
      const kept = [];
      for (const p of this.points) {
        const guess = project(p.X, qGyro, tPrev, intr);
        const gx = guess && guess[0] > 0 && guess[0] < intr.w && guess[1] > 0 && guess[1] < intr.h ? guess[0] : p.x;
        const gy = gx === p.x ? p.y : guess[1];
        const fw = lkTrack(this.prev, pyr, p.x, p.y, gx, gy);
        if (!fw) continue;
        const bw = lkTrack(pyr, this.prev, fw.x, fw.y, p.x, p.y);
        if (!bw || Math.hypot(bw.x - p.x, bw.y - p.y) > FB_MAX) continue;
        p.x = fw.x;
        p.y = fw.y;
        kept.push(p);
      }
      this.points = kept;
    }

    // 2. where is the camera?
    let inliers = [];
    let pose = null;
    if (this.prev && this.points.length >= MIN_INLIERS) pose = this.solve(qGyro, tPrev, dt);
    if (pose) {
      inliers = pose.inliers;
      this.t = pose.t;
      this.q = pose.q;
    } else {
      this.q = qGyro.slice();
    }
    const good = new Set(inliers);
    this.points = this.points.filter((p) => {
      p.bad = good.has(p) ? 0 : (p.bad || 0) + 1;
      return p.bad <= 3;
    });

    // 3. new floor points where there's room
    if (this.points.length < TARGET * 0.85 || this.frames % 6 === 0) this.addPoints(pyr[0]);

    this.prev = pyr;
    this.lastTime = time;
    this.frames++;
    this.state = pose ? 'ok' : this.frames <= 1 ? 'starting' : 'weak';
    return { position: this.t.slice(), q: this.q.slice(), state: this.state, inliers: inliers.length, points: this.points.length };
  }

  solve(qGyro, tPrev, dt) {
    const intr = this.intr;
    const P = this.points;
    for (const p of P) p.d = rayWorld(qGyro, intr, p.x, p.y);
    // RANSAC: two points fix the position; "didn't move" is a candidate too
    const thr = RANSAC_PX / intr.fx;
    const count = (t) => { let n = 0; for (const p of P) if (rayError(p, t) < thr) n++; return n; };
    let best = tPrev;
    let bestN = count(tPrev);
    const iters = Math.min(80, (P.length * (P.length - 1)) / 2);
    for (let it = 0; it < iters; it++) {
      const i = Math.floor(this.rand() * P.length);
      let j = Math.floor(this.rand() * (P.length - 1));
      if (j >= i) j++;
      const t = solvePosition([P[i], P[j]], null);
      if (!t || t[1] < 0.03 || Math.hypot(t[0] - tPrev[0], t[1] - tPrev[1], t[2] - tPrev[2]) > 0.08 + 4 * dt) continue;
      const n = count(t);
      if (n > bestN) { bestN = n; best = t; }
    }
    if (bestN < MIN_INLIERS) return null;
    let inl = P.filter((p) => rayError(p, best) < thr);
    // refine the position: errors as angles (far points count less)
    let t = best;
    for (let it = 0; it < 2; it++) {
      const ws = inl.map((p) => 1 / Math.max(0.05, (p.X[0] - t[0]) ** 2 + (p.X[1] - t[1]) ** 2 + (p.X[2] - t[2]) ** 2));
      const s = ws.reduce((a, b) => a + b, 0) / ws.length;
      const nt = solvePosition(inl, ws, tPrev, s * 0.02);
      if (nt) t = nt;
    }
    // the whole pose
    let r = refinePose(inl, qGyro, t, intr, qGyro);
    let fin = P.filter((p) => reprojError(p, r.q, r.t, intr) < INLIER_PX);
    if (fin.length >= MIN_INLIERS && fin.length >= inl.length * 0.5) {
      r = refinePose(fin, r.q, r.t, intr, qGyro);
      fin = P.filter((p) => reprojError(p, r.q, r.t, intr) < INLIER_PX);
    }
    if (fin.length < MIN_INLIERS) return null;
    if (Math.hypot(r.t[0] - tPrev[0], r.t[1] - tPrev[1], r.t[2] - tPrev[2]) > 0.08 + 4 * dt || r.t[1] < 0.03) return null;
    return { q: r.q, t: r.t, inliers: fin };
  }

  addPoints(lv0) {
    const intr = this.intr;
    const q = this.q;
    const t = this.t;
    const accept = (x, y) => {
      const d = rayWorld(q, intr, x, y);
      if (d[1] > -MIN_DOWN) return false;
      const s = -t[1] / d[1];
      return s * Math.hypot(d[0], d[2]) < MAX_RANGE;
    };
    const fresh = detectCorners(lv0, this.points, accept, TARGET - this.points.length);
    for (const c of fresh) {
      const d = rayWorld(q, intr, c.x, c.y);
      const s = -t[1] / d[1];
      this.points.push({ x: c.x, y: c.y, X: [t[0] + s * d[0], 0, t[2] + s * d[2]], bad: 0 });
    }
  }
}
