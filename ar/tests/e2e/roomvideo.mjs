// A still "camera picture" of a room for the camera-mode test, written as a
// Y4M file that Chromium's fake camera plays in a loop
// (--use-file-for-fake-video-capture). It is rendered from a known pose -
// a portrait phone held 1.4 m above the floor, tilted 35 degrees down, with a
// 64 degree camera - so the app's virtual floor should line up with the
// floor in the picture. A bright window on the back wall (left of center)
// lights the room.

import fs from 'node:fs';

export const ROOM_POSE = { height: 1.4, pitch: -35, fovLong: 64, width: 540, height_px: 960 };

function render(W, H) {
  const { height: camY, pitch, fovLong } = ROOM_POSE;
  const tv = Math.tan((fovLong * Math.PI) / 360); // long side is vertical (portrait)
  const th = tv * (W / H);
  const p = (pitch * Math.PI) / 180;
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const rgb = new Float32Array(W * H * 3);
  const WALL_Z = -4.5; const LEFT_X = -2.6; const RIGHT_X = 3.2;
  const WIN = { x0: -1.5, x1: -0.5, y0: 0.25, y1: 2.2 };
  let seed = 7;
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
      if (dx < 0) test((LEFT_X - 0) / dx, 'left');
      if (dx > 0) test((RIGHT_X - 0) / dx, 'right');
      const x = dx * t; const y = camY + dy * t; const z = dz * t;
      let c;
      if (hit === 'floor') {
        // warm wooden boards, lit by the window (a sunny patch in front of it)
        const board = Math.floor(x / 0.18);
        const tone = 0.85 + 0.15 * Math.sin(board * 12.9898) * Math.sin(board * 78.233);
        const sun = x > -1.9 && x < -0.6 && z > WALL_Z && z < WALL_Z + 1.6 - (x + 1.9) * 0.2 ? 1.9 : 1;
        const fall = 0.55 + 0.6 * Math.exp(-Math.hypot(x + 1, z - WALL_Z) / 2.5);
        const k = tone * sun * fall;
        c = [0.36 * k, 0.22 * k, 0.12 * k];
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

/** Write the room picture as a one-frame 4:2:0 Y4M file (full-range BT.601). */
export function writeRoomVideo(file) {
  const W = ROOM_POSE.width; const H = ROOM_POSE.height_px;
  const rgb = render(W, H);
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
  const header = Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg XYSCSS=420JPEG\n`);
  const frame = Buffer.from('FRAME\n');
  fs.writeFileSync(file, Buffer.concat([header, frame, Y, U, V, frame, Y, U, V]));
  return file;
}
