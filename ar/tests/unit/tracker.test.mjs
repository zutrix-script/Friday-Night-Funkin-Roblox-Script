// Floor tracking: pictures of a patterned floor are rendered from a known
// walk (with the gyroscope's rotation given, as on a phone), and the tracker
// has to find where the camera was.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FloorTracker, trackIntrinsics, buildPyramid, lkTrack, detectCorners, rayWorld, project, expq, logq,
} from '../../js/xr/tracker.js';
import { qmul } from '../../js/xr/motion.js';
import { render, phone } from '../synthfloor.mjs';

const DEG = Math.PI / 180;


test('optical flow finds a shifted picture to a fraction of a pixel', () => {
  const intr = trackIntrinsics(1080, 1920, 64);
  const a = render(intr, phone(-40), [0, 1.4, 0]);
  // the same floor, the camera moved 2 cm sideways and 1 cm back: about 2 px of motion
  const b = render(intr, phone(-40), [0.02, 1.4, 0.01]);
  const pa = buildPyramid(a, intr.w, intr.h);
  const pb = buildPyramid(b, intr.w, intr.h);
  let n = 0; let err = 0;
  const corners = detectCorners(pa[0], [], (x, y) => y > intr.h * 0.45, 40);
  assert.ok(corners.length >= 20, `${corners.length} corners`);
  for (const { x, y } of corners) {
    const r = lkTrack(pa, pb, x, y);
    assert.ok(r, `tracked ${x},${y}`);
    // where that floor point really is in the second picture
    const d = rayWorld(phone(-40), intr, x, y);
    const s = -1.4 / d[1];
    const X = [s * d[0], 0, s * d[2]];
    const p = project(X, phone(-40), [0.02, 1.4, 0.01], intr);
    err += Math.hypot(r.x - p[0], r.y - p[1]);
    n++;
  }
  assert.ok(err / n < 0.15, `mean error ${err / n} px`);
});

test('rotation helpers round-trip', () => {
  for (const v of [[0.1, -0.2, 0.3], [0, 0, 0], [1.2, 0.4, -0.7]]) {
    const back = logq(expq(v));
    v.forEach((c, i) => assert.ok(Math.abs(c - back[i]) < 1e-9));
  }
});

/** Walk along a path, giving the tracker each frame and the gyroscope's rotation. */
function walk(steps, poseAt, { gyroNoise = 0, startHeight = 1.4 } = {}) {
  const intr = trackIntrinsics(1080, 1920, 64);
  const tracker = new FloorTracker(intr, [0, startHeight, 0]);
  let seed = 3;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  const out = [];
  for (let k = 0; k <= steps; k++) {
    const { q, t } = poseAt(k / steps);
    const img = render(intr, q, t);
    const qg = gyroNoise ? qmul(q, expq([rnd() * gyroNoise, rnd() * gyroNoise, rnd() * gyroNoise])) : q;
    const r = tracker.track(img, qg, k * 33.3);
    out.push({ truth: t, est: r.position, state: r.state, inliers: r.inliers });
  }
  return out;
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('turning without walking: the position stays put', () => {
  const res = walk(30, (f) => ({ q: phone(-38 + 8 * Math.sin(f * 6), 25 * Math.sin(f * 3)), t: [0, 1.4, 0] }));
  for (const r of res) assert.ok(dist(r.est, r.truth) < 0.01, `drifted ${dist(r.est, r.truth)}`);
  assert.equal(res.at(-1).state, 'ok');
});

test('walking around while turning: the camera\'s path is found', () => {
  // 1 m to the right and 0.6 m forward in 2 seconds, turning to keep looking at the same spot
  const res = walk(60, (f) => {
    const t = [1.0 * f, 1.4 - 0.05 * Math.sin(f * Math.PI), -0.6 * f];
    const look = [0.2, 0, -2.2];
    const yaw = Math.atan2(-(look[0] - t[0]), -(look[2] - t[2])) / DEG;
    return { q: phone(-35 - 5 * f, yaw, 3 * Math.sin(f * 5)), t };
  }, { gyroNoise: 0.004 });
  const ok = res.filter((r) => r.state === 'ok').length;
  assert.ok(ok >= res.length - 2, `tracked ${ok}/${res.length} frames`);
  const end = res.at(-1);
  const travelled = dist(res[0].truth, end.truth);
  const e = dist(end.est, end.truth);
  assert.ok(e < 0.04 * travelled + 0.01, `end error ${e.toFixed(3)} m after ${travelled.toFixed(2)} m (${end.est.map((v) => v.toFixed(3))} vs ${end.truth.map((v) => v.toFixed(3))})`);
  for (const r of res) assert.ok(dist(r.est, r.truth) < 0.06, `error ${dist(r.est, r.truth).toFixed(3)} m`);
});

test('the scale follows the phone height', () => {
  // the same pictures, but the phone is assumed to be at 1.0 m instead of 1.4 m
  const res = walk(30, (f) => ({ q: phone(-40), t: [0.6 * f, 1.4, 0] }), { startHeight: 1.0 });
  const end = res.at(-1);
  assert.ok(Math.abs(end.est[0] - 0.6 * (1.0 / 1.4)) < 0.03, `scaled path ${end.est[0]}`);
  assert.ok(Math.abs(end.est[1] - 1.0) < 0.02);
});
