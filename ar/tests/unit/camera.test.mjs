// Camera mode math: phone orientation -> 3D camera, video -> field of view,
// camera picture -> room light.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  qmul, qrotate, orientationToQuaternion, sensorToQuaternion, viewPitch, viewYaw,
} from '../../js/xr/motion.js';
import { coverCrop, coverFov, RoomLightEstimator, AMBIENT_SCALE, srgbToLinear } from '../../js/xr/camlight.js';

const close = (a, b, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const closeV = (a, b, eps = 1e-6, msg = '') => a.forEach((v, i) => close(v, b[i], eps, `${msg}[${i}]`));
const DEG = Math.PI / 180;
const axis = (x, y, z, deg) => { const s = Math.sin((deg * DEG) / 2); return [x * s, y * s, z * s, Math.cos((deg * DEG) / 2)]; };
const forward = (q) => qrotate(q, [0, 0, -1]);
const up = (q) => qrotate(q, [0, 1, 0]);

test('deviceorientation readings point the camera where the phone\'s back camera looks', () => {
  // flat on a table, screen up: the back camera looks at the floor
  closeV(forward(orientationToQuaternion(0, 0, 0)), [0, -1, 0], 1e-9, 'flat');
  // held upright in portrait: looking straight ahead, picture upright
  closeV(forward(orientationToQuaternion(0, 90, 0)), [0, 0, -1], 1e-9, 'upright');
  closeV(up(orientationToQuaternion(0, 90, 0)), [0, 1, 0], 1e-9, 'upright up');
  // alpha grows counter-clockwise seen from above: turning left
  closeV(forward(orientationToQuaternion(90, 90, 0)), [-1, 0, 0], 1e-9, 'turned left');
  // tilted down 30 degrees
  close(viewPitch(orientationToQuaternion(0, 60, 0)), -30, 1e-9, 'pitch');
  close(viewYaw(orientationToQuaternion(40, 70, 0)), 40 * DEG, 1e-9, 'yaw');
  // landscape (phone turned counter-clockwise, screen angle 90), facing the same way as
  // alpha 0 upright: top edge points left, right edge points up
  const q = orientationToQuaternion(90, 0, -90, 90);
  closeV(forward(q), [0, 0, -1], 1e-9, 'landscape forward');
  closeV(up(q), [0, 1, 0], 1e-9, 'landscape up');
});

test('the orientation sensor and the deviceorientation event agree', () => {
  // deviceorientation angles describe device -> earth as Rz(alpha) Rx(beta) Ry(gamma) (earth z up);
  // the sensor's quaternion (screen frame, screen not turned) is that same rotation
  for (const [a, b, g] of [[0, 0, 0], [30, 80, 10], [200, 45, -60], [-90, 120, 35], [10, -20, 80]]) {
    const sensor = qmul(qmul(axis(0, 0, 1, a), axis(1, 0, 0, b)), axis(0, 1, 0, g));
    const s = sensorToQuaternion(sensor);
    const e = orientationToQuaternion(a, b, g, 0);
    closeV(forward(s), forward(e), 1e-9, `forward ${a},${b},${g}`);
    closeV(up(s), up(e), 1e-9, `up ${a},${b},${g}`);
  }
});

test('the 3D camera matches the video as it fills the screen', () => {
  // portrait phone, landscape video: the sides are cut off
  const c = coverCrop(1920, 1080, 390, 844);
  close(c.h, 1080, 1e-9);
  close(c.w, 390 / (844 / 1080), 1e-9);
  close(c.x, (1920 - c.w) / 2, 1e-9);
  // same shape: the whole long side is visible
  close(coverFov(64, 1080, 1920, 1080, 1920), 64, 1e-9, 'portrait video, portrait screen');
  // 16:9 landscape: vertical angle from the horizontal one
  const v = 2 * Math.atan(Math.tan(32 * DEG) * 9 / 16) / DEG;
  close(coverFov(64, 1920, 1080, 1920, 1080), v, 1e-9, 'landscape');
  // portrait screen showing a landscape video: the picture's height is the video's short side
  close(coverFov(64, 1920, 1080, 390, 844), v, 1e-9, 'cropped');
  // wider screen than the video: top and bottom are cut, so less is visible vertically
  assert.ok(coverFov(64, 1440, 1080, 1920, 1080) < coverFov(64, 1440, 1080, 1440, 1080));
});

// a picture of everything around you (equirectangular), to feed the estimator in one go
function panorama(W, H, colorAt) {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b] = colorAt((x + 0.5) / W, (y + 0.5) / H);
      const p = (y * W + x) * 4;
      px[p] = r; px[p + 1] = g; px[p + 2] = b; px[p + 3] = 255;
    }
  }
  return px;
}
const sphereDir = (u, v) => {
  const a = u * Math.PI * 2;
  const el = Math.PI / 2 - v * Math.PI;
  return [Math.cos(el) * Math.sin(a), Math.sin(el), Math.cos(el) * Math.cos(a)];
};
// sRGB byte for a linear value
const byte = (lin) => { let best = 0; for (let i = 0; i < 256; i++) if (Math.abs(srgbToLinear(i) - lin) < Math.abs(srgbToLinear(best) - lin)) best = i; return best; };

test('room light: an evenly lit room gives soft ambient light like the default room', () => {
  const est = new RoomLightEstimator();
  assert.equal(est.estimate(), null);
  const g = byte(0.18);
  est.addSample(panorama(96, 48, () => [g, g, g]), 96, 48, sphereDir);
  const e = est.estimate();
  close(e.coverage, 1, 1e-6, 'coverage');
  close(e.contrast, 1, 0.05, 'contrast');
  // constant radiance L -> SH c0 = L * 4pi * 0.282095
  const L = srgbToLinear(g) * AMBIENT_SCALE;
  close(e.sh[0], L * 4 * Math.PI * 0.282095, 0.02, 'c0');
  for (let i = 3; i < 27; i++) close(e.sh[i], 0, 0.02, `sh ${i}`);
  // no clear light: comes from above, soft
  assert.ok(e.dir[1] > 0.8);
  assert.ok(e.intensity < 1);
});

test('room light: a bright window gives the light\'s direction and color', () => {
  const est = new RoomLightEstimator();
  const wall = byte(0.12);
  // warm window on the +x side, 35 degrees up
  const win = sphereDir(0.25, 0.5 - 35 / 180);
  const px = panorama(96, 48, (u, v) => {
    const d = sphereDir(u, v);
    const c = d[0] * win[0] + d[1] * win[1] + d[2] * win[2];
    return c > 0.93 ? [255, 236, 200] : [wall, wall, wall];
  });
  est.addSample(px, 96, 48, sphereDir);
  const e = est.estimate();
  assert.ok(e.contrast > 3, `contrast ${e.contrast}`);
  const dot = e.dir[0] * win[0] + e.dir[1] * win[1] + e.dir[2] * win[2];
  assert.ok(dot > 0.95, `direction ${e.dir}`);
  assert.ok(e.color[0] >= e.color[2], 'warm');
  assert.ok(e.intensity > 1.2, `intensity ${e.intensity}`);
  // the ambient light is brighter from the window's side
  const shX = e.sh[3 * 3 + 1];
  assert.ok(shX > 0, 'linear band points at the window');
});

test('room light: only what the camera saw is measured, the rest is a guess that fills in', () => {
  const est = new RoomLightEstimator();
  const g = byte(0.3);
  // a picture of a small patch straight ahead (-z)
  const view = (u, v) => {
    const x = (u - 0.5) * 0.6;
    const y = (0.5 - v) * 0.4;
    const l = Math.hypot(x, y, 1);
    return [x / l, y / l, -1 / l];
  };
  est.addSample(panorama(40, 30, () => [g, g, g]), 40, 30, view);
  const e = est.estimate();
  assert.ok(e.coverage > 0 && e.coverage < 0.1, `coverage ${e.coverage}`);
  close(e.mean[0], srgbToLinear(g), 1e-6, 'mean');
  // looking again replaces what was seen there, gradually
  const d = byte(0.05);
  est.addSample(panorama(40, 30, () => [d, d, d]), 40, 30, view, 0.5);
  const e2 = est.estimate();
  assert.ok(e2.mean[0] < e.mean[0] && e2.mean[0] > srgbToLinear(d));
});
