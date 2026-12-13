// A still "camera picture" of a room for the camera-mode test, written as a
// Y4M file that Chromium's fake camera plays in a loop
// (--use-file-for-fake-video-capture). It is rendered from a known pose -
// a portrait phone held 1.4 m above the floor, tilted 35 degrees down, with a
// 64 degree camera - so the app's virtual floor should line up with the
// floor in the picture. A bright window on the back wall (left of center)
// lights the room.
//
// writeWalkVideo: the same room filmed while walking from side to side
// (constant heading and tilt), over a patterned rug, for the floor tracking.

import fs from 'node:fs';
import { vnoise } from '../synthfloor.mjs';

export const ROOM_POSE = { height: 1.4, pitch: -35, fovLong: 64, width: 540, height_px: 960 };

function render(W, H, { camX = 0, rug = false, frame = 0 } = {}) {
  const { height: camY, pitch, fovLong } = ROOM_POSE;
  const tv = Math.tan((fovLong * Math.PI) / 360); // long side is vertical (portrait)
  const th = tv * (W / H);
  const p = (pitch * Math.PI) / 180;
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const rgb = new Float32Array(W * H * 3);
  const WALL_Z = -4.5; const LEFT_X = -2.6; const RIGHT_X = 3.2;
  const WIN = { x0: -1.5, x1: -0.5, y0: 0.25, y1: 2.2 };
  let seed = 7 + frame * 7919; // sensor noise changes every frame
  const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const cx = (((i + 0.5) / W) * 2 - 1) * th;
      const cy = (1 - ((j + 0.5) / H) * 2) * tv;
      // camera -> world: pitch around x
      const dx = cx;
      const dy = cy * cp - -1 * sp;
      const dz = cy * sp + -1 * cp;
      let t = Infinity; let hit = '';
      const test = (tt, what) => { if (tt > 0 && tt < t) { t = tt; hit = what; } };
      if (dy < 0) test(-camY / dy, 'floor');
      if (dz < 0) test((WALL_Z - 0) / dz, 'back');
      if (dx < 0) test((LEFT_X - camX) / dx, 'left');
      if (dx > 0) test((RIGHT_X - camX) / dx, 'right');
      const x = camX + dx * t; const y = camY + dy * t; const z = dz * t;
      let c;
      if (hit === 'floor') {
        // warm wooden boards, lit by the window (a sunny patch in front of it)
        const board = Math.floor(x / 0.18);
        const tone = 0.85 + 0.15 * Math.sin(board * 12.9898) * Math.sin(board * 78.233);
        const sun = x > -1.9 && x < -0.6 && z > WALL_Z && z < WALL_Z + 1.6 - (x + 1.9) * 0.2 ? 1.9 : 1;
        const fall = 0.55 + 0.6 * Math.exp(-Math.hypot(x + 1, z - WALL_Z) / 2.5);
        const k = tone * sun * fall;
        c = [0.36 * k, 0.22 * k, 0.12 * k];
        if (rug && Math.abs(x) < 2.2 && z > -4.2 && z < 0.5) {
          // a patterned rug: detail at a few sizes, like a real one
          const n = 0.35 + 0.35 * vnoise(x * 3, z * 3) + 0.3 * vnoise(x * 9 + 17, z * 9) + 0.25 * vnoise(x * 24, z * 24 + 5);
          c = [0.42 * n * fall * sun, 0.16 * n * fall * sun, 0.14 * n * fall * sun];
        }
      } else if (hit === 'back' && x > WIN.x0 && x < WIN.x1 && y > WIN.y0 && y < WIN.y1) {
        const frame = Math.min(x - WIN.x0, WIN.x1 - x, y - WIN.y0, WIN.y1 - y) < 0.04 || Math.abs(x - (WIN.x0 + WIN.x1) / 2) < 0.02;
        c = frame ? [0.75, 0.75, 0.72] : [1, 0.97, 0.9];
      } else {
        // off-white walls with a baseboard, a little brighter near the window
        const near = 0.75 + 0.35 * Math.exp(-Math.hypot(x + 1, y - 1.2, z - WALL_Z) / 2);
        c = y < 0.1 ? [0.55 * near, 0.53 * near, 0.5 * near] : hit === 'back' ? [0.62 * near, 0.6 * near, 0.56 * near] : [0.5 * near, 0.48 * near, 0.45 * near];
      }
      const n = 1 + noise() * 0.04;
      const o = (j * W + i) * 3;
      rgb[o] = Math.min(1, c[0] * n); rgb[o + 1] = Math.min(1, c[1] * n); rgb[o + 2] = Math.min(1, c[2] * n);
    }
  }
  return rgb;
}

const toByte = (lin) => Math.round(255 * (lin <= 0.0031308 ? lin * 12.92 : 1.055 * lin ** (1 / 2.4) - 0.055));

function yuv(rgb, W, H) {
  const Y = Buffer.alloc(W * H);
  const U = Buffer.alloc((W / 2) * (H / 2));
  const V = Buffer.alloc((W / 2) * (H / 2));
  const R = new Float32Array(W * H); const G = new Float32Array(W * H); const B = new Float32Array(W * H);
  for (let k = 0; k < W * H; k++) {
    R[k] = toByte(rgb[k * 3]); G[k] = toByte(rgb[k * 3 + 1]); B[k] = toByte(rgb[k * 3 + 2]);
    Y[k] = Math.max(0, Math.min(255, Math.round(0.299 * R[k] + 0.587 * G[k] + 0.114 * B[k])));
  }
  for (let j = 0; j < H / 2; j++) {
    for (let i = 0; i < W / 2; i++) {
      let r = 0; let g = 0; let b = 0;
      for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const k = (j * 2 + dj) * W + i * 2 + di;
        r += R[k] / 4; g += G[k] / 4; b += B[k] / 4;
      }
      const k = j * (W / 2) + i;
      U[k] = Math.max(0, Math.min(255, Math.round(128 - 0.168736 * r - 0.331264 * g + 0.5 * b)));
      V[k] = Math.max(0, Math.min(255, Math.round(128 + 0.5 * r - 0.418688 * g - 0.081312 * b)));
    }
  }
  return [Y, U, V];
}

const header = (W, H) => Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg XYSCSS=420JPEG\n`);
const FRAME = Buffer.from('FRAME\n');

/** Write the room picture as a still 4:2:0 Y4M video (full-range BT.601). */
export function writeRoomVideo(file) {
  const W = ROOM_POSE.width; const H = ROOM_POSE.height_px;
  const [Y, U, V] = yuv(render(W, H), W, H);
  fs.writeFileSync(file, Buffer.concat([header(W, H), FRAME, Y, U, V, FRAME, Y, U, V]));
  return file;
}

export const WALK = { amplitude: 0.4, seconds: 4, fps: 30, width: 360, height: 640 };

/** Where the camera is in the walk video at time s (seconds): x = amplitude * sin(2 pi s / seconds). */
export const walkX = (s) => WALK.amplitude * Math.sin((2 * Math.PI * s) / WALK.seconds);

/** The room filmed walking left and right (a seamless loop), over a patterned rug. */
export function writeWalkVideo(file) {
  const { width: W, height: H, fps, seconds } = WALK;
  const fd = fs.openSync(file, 'w');
  fs.writeSync(fd, header(W, H));
  for (let k = 0; k < fps * seconds; k++) {
    const [Y, U, V] = yuv(render(W, H, { camX: walkX(k / fps), rug: true, frame: k }), W, H);
    fs.writeSync(fd, FRAME); fs.writeSync(fd, Y); fs.writeSync(fd, U); fs.writeSync(fd, V);
  }
  fs.closeSync(fd);
  return file;
}
