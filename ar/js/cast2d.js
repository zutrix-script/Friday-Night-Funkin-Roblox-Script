// Funkin' AR: the original cast drawn as 2D sprite art (flat colours, thick
// outlines), rendered into a small spritesheet at startup.
// Frames: idle0, idle1 (bop), L, D, U, R.

export const FRAME_W = 320;
export const FRAME_H = 400;
const GROUND = 388;
const OL = 6;
const INK = '#130a1c';

// ------------------------------------------------------------ drawing helpers
function rrPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function finish(ctx, fill, ol = OL) {
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (ol) { ctx.lineWidth = ol; ctx.strokeStyle = INK; ctx.lineJoin = 'round'; ctx.stroke(); }
}
function poly(ctx, pts, fill, ol = OL) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  finish(ctx, fill, ol);
}
function ell(ctx, x, y, rx, ry, fill, ol = OL, rot = 0) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
  finish(ctx, fill, ol);
}
function rr(ctx, x, y, w, h, r, fill, ol = OL) { rrPath(ctx, x, y, w, h, r); finish(ctx, fill, ol); }
function line(ctx, pts, w, color) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = w;
  ctx.strokeStyle = color;
  ctx.stroke();
}
// A rounded limb with an outline: ink pass, then colour pass.
function limb(ctx, pts, w, fill, ol = OL) {
  line(ctx, pts, w + ol * 2, INK);
  line(ctx, pts, w, fill);
}
function ik(hx, hy, fx, fy, l1, l2) {
  const dx = fx - hx, dy = fy - hy;
  const d = Math.min(Math.hypot(dx, dy), l1 + l2 - 0.01);
  const a = Math.atan2(dy, dx);
  const b = Math.acos(Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))));
  return [hx + Math.cos(a - b) * l1, hy + Math.sin(a - b) * l1];
}
// Arm from the shoulder: angles are measured from straight down, positive toward the front (+x).
function armPts(sx, sy, a1, a2, l1, l2, mirror = 1) {
  const ex = sx + Math.sin(a1) * l1 * mirror, ey = sy + Math.cos(a1) * l1;
  const b = a1 + a2;
  return { pts: [[sx, sy], [ex, ey], [ex + Math.sin(b) * l2 * mirror, ey + Math.cos(b) * l2]], dir: [Math.sin(b) * mirror, Math.cos(b)] };
}
function eye(ctx, x, y, rx, ry, look = 3) {
  ell(ctx, x, y, rx, ry, '#ffffff', 4);
  ell(ctx, x + look, y + 1, rx * 0.58, ry * 0.68, INK, 0);
  ell(ctx, x + look + rx * 0.2, y - ry * 0.28, rx * 0.2, rx * 0.2, '#ffffff', 0);
}
function mic(ctx, hand, dir, ball) {
  const [hx, hy] = hand, [dx, dy] = dir;
  limb(ctx, [[hx - dx * 6, hy - dy * 6], [hx + dx * 20, hy + dy * 20]], 9, '#25222b', 4);
  ell(ctx, hx + dx * 29, hy + dy * 29, 12, 12, ball, 5);
  line(ctx, [[hx + dx * 29 - 6, hy + dy * 29 - 2], [hx + dx * 29 + 6, hy + dy * 29 - 2]], 2, 'rgba(0,0,0,.35)');
}

// ------------------------------------------------------------ poses
const POSES = {
  idle0: {},
  idle1: { dy: 9, squash: 0.035, head: 0.07 },
  L: { lean: -0.2, dx: -8, head: -0.14, armB: [-1.55, -0.12], mouth: 1, spread: 14 },
  D: { dy: 30, lean: 0.24, head: 0.22, armB: [0.55, 0.25], mouth: 1, spread: 12 },
  U: { dy: -6, stretch: 0.03, head: -0.3, armB: [-2.1, -0.7], mouth: 1, flame: 1 },
  R: { lean: 0.16, dx: 8, head: 0.12, armF: [1.55, 0.12], mouth: 1, spread: 14 },
};
const ORDER = ['idle0', 'idle1', 'L', 'D', 'U', 'R'];

// Generic side-view (facing right) character.
function drawSide(ctx, c, p) {
  const dx = p.dx || 0, dy = p.dy || 0;
  const hipX = 156 + dx + (c.shift || 0);
  const hipY = GROUND - c.footH - c.thigh - c.shin + 6 + dy;
  ctx.save();
  const sq = p.squash || 0, st = p.stretch || 0, k = c.scale || 1;
  ctx.translate(160, GROUND);
  ctx.scale(k * (1 + sq - st * 0.5), k * (1 - sq + st));
  ctx.translate(-160, -GROUND);
  if (c.behind) c.behind(ctx, hipX, hipY, p);
  const spread = p.spread || 0;
  const feet = [[hipX - 14 - spread, GROUND - c.footH], [hipX + 16 + spread, GROUND - c.footH]];
  feet.forEach(([fx, fy], i) => {
    const hx = hipX + (i ? 8 : -8);
    c.leg(ctx, [[hx, hipY], ik(hx, hipY, fx, fy, c.thigh, c.shin), [fx, fy]], i === 1, p);
  });
  ctx.save();
  ctx.translate(hipX, hipY);
  ctx.rotate(p.lean || 0);
  const shY = -c.torso + c.shDrop;
  const aB = p.armB || c.armB, aF = p.armF || c.armF;
  c.arm(ctx, armPts(-c.shX, shY, aB[0], aB[1], c.upper, c.fore), false, p);
  c.body(ctx, p);
  ctx.save();
  ctx.translate(c.headX, -c.torso - c.neck + (p.dy ? p.dy * 0.1 : 0));
  ctx.rotate(p.head || 0);
  c.head(ctx, p);
  ctx.restore();
  c.arm(ctx, armPts(c.shX, shY, aF[0], aF[1], c.upper, c.fore), true, p);
  ctx.restore();
  ctx.restore();
}

// ------------------------------------------------------------ Kiko
const K = { orange: '#ff7a1a', orangeD: '#d4560a', cream: '#ffe4c4', skin: '#f2b48a', hair: '#3b2418', jeans: '#3156a3', jeansD: '#243f7a', teal: '#19c3c3', tealD: '#0d8c90' };
const kiko = {
  thigh: 58, shin: 56, footH: 16, torso: 92, neck: 2, shX: 14, shDrop: 14, upper: 42, fore: 40, headX: 6,
  armF: [0.45, 2.3], armB: [-0.18, -0.45],
  leg(ctx, pts, front) {
    limb(ctx, pts, 28, front ? K.jeans : K.jeansD);
    const [fx, fy] = pts[2];
    rr(ctx, fx - 16, fy - 10, 46, 24, 11, '#f7f7f7');
    rr(ctx, fx - 15, fy + 6, 44, 7, 3, K.orange, 0);
  },
  body(ctx) {
    const T = this.torso;
    poly(ctx, [[-38, 10], [42, 10], [40, -40], [32, -T + 4], [-28, -T + 4], [-38, -40]], K.orange);
    rr(ctx, -40, -6, 84, 18, 9, K.orangeD);
    rr(ctx, -4, -44, 42, 24, 7, K.orangeD, 4);
    limb(ctx, [[22, -T + 12], [24, -T + 36]], 4, '#ffffff', 3);
    limb(ctx, [[32, -T + 10], [34, -T + 32]], 4, '#ffffff', 3);
  },
  head(ctx, p) {
    const cy = -52;
    poly(ctx, [[-46, cy - 24], [-38, cy - 82], [-8, cy - 44]], K.orange);
    poly(ctx, [[-38, cy - 34], [-35, cy - 66], [-18, cy - 44]], K.cream, 0);
    poly(ctx, [[2, cy - 48], [26, cy - 94], [38, cy - 36]], K.orange);
    poly(ctx, [[10, cy - 48], [25, cy - 80], [30, cy - 44]], K.cream, 0);
    ell(ctx, 0, cy, 58, 55, K.orange);
    ell(ctx, 14, cy + 6, 47, 46, K.orangeD);
    ell(ctx, 18, cy + 9, 40, 39, K.skin, 0);
    poly(ctx, [[-14, cy - 24], [-6, cy - 4], [2, cy - 22], [12, cy - 2], [18, cy - 24], [30, cy - 6], [36, cy - 28], [14, cy - 40], [-6, cy - 38]], K.hair, 4);
    eye(ctx, 12, cy + 6, 8, 12);
    eye(ctx, 38, cy + 4, 10, 14);
    limb(ctx, [[2, cy - 8], [18, cy - 12]], 3, K.hair, 2);
    limb(ctx, [[30, cy - 14], [48, cy - 12]], 3, K.hair, 2);
    ell(ctx, 52, cy + 22, 7, 4, '#ff8f8f', 0);
    if (p.mouth) {
      ell(ctx, 36, cy + 30, 12, 11, '#5a1222', 4);
      ell(ctx, 36, cy + 36, 7, 4, '#ff6f86', 0);
    } else {
      ctx.beginPath();
      ctx.arc(36, cy + 22, 10, 0.25 * Math.PI, 0.8 * Math.PI);
      ctx.lineWidth = 4; ctx.strokeStyle = INK; ctx.lineCap = 'round'; ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(-6, cy - 2, 62, Math.PI * 1.08, Math.PI * 1.78);
    ctx.lineCap = 'round';
    ctx.lineWidth = 18; ctx.strokeStyle = INK; ctx.stroke();
    ctx.lineWidth = 10; ctx.strokeStyle = K.teal; ctx.stroke();
    ell(ctx, -42, cy + 6, 17, 24, K.teal);
    ell(ctx, -42, cy + 6, 8, 13, K.tealD, 3);
  },
  arm(ctx, a, front) {
    limb(ctx, a.pts, 24, front ? K.orange : K.orangeD);
    const h = a.pts[2];
    const [dx, dy] = a.dir;
    limb(ctx, [[h[0] - dx * 10, h[1] - dy * 10], [h[0] - dx * 6, h[1] - dy * 6]], 22, K.orangeD, 4);
    if (front) mic(ctx, h, a.dir, '#c9ced6');
    ell(ctx, h[0], h[1], 12, 12, K.skin, 5);
  },
};

// ------------------------------------------------------------ Nova
const N = { white: '#f4f4f8', grey: '#c9ccd6', greyD: '#8f96a6', mag: '#ff3fae', magD: '#c41f82', skin: '#a8714b', navy: '#24306a', glass: '#cfe8ff' };
const nova = {
  thigh: 50, shin: 48, footH: 20, torso: 84, neck: 4, shX: 14, shDrop: 14, upper: 38, fore: 36, headX: 4,
  armF: [0.45, 2.3], armB: [-0.18, -0.45],
  leg(ctx, pts, front) {
    limb(ctx, pts, 32, front ? N.white : N.grey);
    const [fx, fy] = pts[2];
    rr(ctx, fx - 18, fy - 14, 46, 28, 10, N.greyD);
    rr(ctx, fx - 17, fy + 6, 44, 7, 3, N.mag, 0);
  },
  body(ctx, p) {
    const T = this.torso;
    rr(ctx, -64, -T + 2, 36, 76, 10, N.greyD);
    rr(ctx, -60, -T + 20, 28, 12, 4, N.mag, 0);
    if (p.flame) {
      poly(ctx, [[-56, -T + 80], [-40, -T + 80], [-48, -T + 128]], '#ffb347', 4);
      poly(ctx, [[-52, -T + 82], [-44, -T + 82], [-48, -T + 108]], '#fff3b0', 0);
    }
    rr(ctx, -54, -T + 76, 16, 10, 3, '#5b6170', 4);
    rr(ctx, -36, -T, 74, T + 12, 28, N.white);
    rr(ctx, -38, -12, 78, 16, 7, N.mag);
    rr(ctx, 4, -T + 24, 30, 22, 6, N.grey, 4);
    ell(ctx, 11, -T + 35, 3.5, 3.5, '#ff3355', 0);
    ell(ctx, 19, -T + 35, 3.5, 3.5, '#ffd23f', 0);
    ell(ctx, 27, -T + 35, 3.5, 3.5, '#3dff7a', 0);
  },
  head(ctx, p) {
    const cy = -54;
    rr(ctx, -32, -10, 66, 16, 8, '#dfe3ea');
    ell(ctx, 2, cy, 62, 60, N.glass);
    ell(ctx, -30, cy - 30, 16, 16, N.navy, 4);
    ell(ctx, 20, cy - 40, 14, 14, N.navy, 4);
    ell(ctx, -2, cy - 6, 40, 38, N.navy, 4);
    ell(ctx, 10, cy + 6, 32, 32, N.skin, 4);
    poly(ctx, [[-20, cy - 20], [10, cy - 30], [40, cy - 16], [20, cy - 22], [-4, cy - 12]], N.navy, 0);
    eye(ctx, 6, cy + 4, 7, 10);
    eye(ctx, 26, cy + 2, 8, 11);
    limb(ctx, [[18, cy - 12], [32, cy - 14]], 2, N.navy, 2);
    if (p.mouth) {
      ell(ctx, 24, cy + 24, 9, 9, '#4a0f1e', 4);
      ell(ctx, 24, cy + 28, 5, 3, '#ff6f86', 0);
    } else {
      ctx.beginPath(); ctx.arc(24, cy + 18, 8, 0.25 * Math.PI, 0.8 * Math.PI);
      ctx.lineWidth = 3.5; ctx.strokeStyle = INK; ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(2, cy, 50, Math.PI * 1.1, Math.PI * 1.45);
    ctx.lineWidth = 7; ctx.strokeStyle = '#ffffff'; ctx.lineCap = 'round'; ctx.stroke();
    ell(ctx, 2, cy, 62, 60, null);
    limb(ctx, [[26, cy - 56], [36, cy - 84]], 4, '#dfe3ea', 3);
    ell(ctx, 37, cy - 90, 8, 8, N.mag, 4);
  },
  arm(ctx, a, front) {
    limb(ctx, a.pts, 26, front ? N.white : N.grey);
    const h = a.pts[2];
    if (front) mic(ctx, h, a.dir, '#e8ebf0');
    ell(ctx, h[0], h[1], 14, 14, front ? N.mag : N.magD, 5);
  },
};

// ------------------------------------------------------------ Snapz
const S = { green: '#43a84f', greenD: '#2f7f3a', belly: '#cdd77f', tank: '#22212a', tan: '#c99d5f', gold: '#f2b230', goldD: '#b77d10', tooth: '#fffbef' };
const snapz = {
  thigh: 72, shin: 70, footH: 18, torso: 116, neck: 4, shX: 18, shDrop: 18, upper: 62, fore: 58, headX: 4, scale: 0.86, shift: -14,
  armF: [0.5, 2.25], armB: [-0.15, -0.5],
  behind(ctx, hx, hy) {
    const pts = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      pts.push([hx - 10 - t * 120, hy + 10 + t * t * 90 - Math.sin(t * Math.PI) * 10]);
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < pts.length - 1; i++) {
        const w = 34 - i * 2.8;
        line(ctx, [pts[i], pts[i + 1]], pass ? w : w + OL * 2, pass ? S.greenD : INK);
      }
    }
  },
  leg(ctx, pts, front) {
    const col = front ? S.green : S.greenD;
    limb(ctx, pts, 28, col);
    const [hx, hy] = pts[0], [kx, ky] = pts[1];
    limb(ctx, [[hx, hy], [hx + (kx - hx) * 0.75, hy + (ky - hy) * 0.75]], 44, front ? S.tan : '#a98247');
    const [fx, fy] = pts[2];
    for (const cx of [26, 34, 41]) poly(ctx, [[fx + cx - 6, fy + 4], [fx + cx + 4, fy + 8], [fx + cx - 4, fy + 12]], S.tooth, 3);
    ell(ctx, fx + 8, fy + 2, 28, 13, col);
  },
  body(ctx) {
    const T = this.torso;
    ell(ctx, 2, -T / 2, 48, T / 2 + 10, S.green);
    poly(ctx, [[-42, 6], [46, 6], [44, -T + 30], [30, -T + 6], [20, -T + 28], [-10, -T + 28], [-24, -T + 6], [-42, -T + 30]], S.tank);
    rr(ctx, -46, -14, 94, 28, 12, S.tan);
    limb(ctx, [[-6, -T + 22], [10, -T + 52], [34, -T + 22]], 7, S.gold, 4);
    ell(ctx, 12, -T + 60, 12, 12, S.gold, 5);
    ell(ctx, 12, -T + 60, 5, 5, S.goldD, 0);
  },
  head(ctx, p) {
    const cy = -40;
    if (p.mouth) ell(ctx, 62, cy + 12, 46, 12, '#5a1222', 4);
    ctx.save();
    ctx.translate(16, cy + 6);
    ctx.rotate(p.mouth ? 0.36 : 0.03);
    rr(ctx, -6, -2, 98, 22, 10, S.belly);
    for (let x = 22; x < 90; x += 16) poly(ctx, [[x, 0], [x + 6, -10], [x + 12, 0]], S.tooth, 3);
    ctx.restore();
    ell(ctx, 0, cy, 44, 40, S.green);
    rr(ctx, 6, cy - 24, 106, 34, 15, S.green);
    ell(ctx, 18, cy - 6, 22, 16, S.green, 0);
    for (let x = 30; x < 104; x += 16) poly(ctx, [[x, cy + 9], [x + 6, cy + 21], [x + 12, cy + 9]], S.tooth, 3);
    ell(ctx, 104, cy - 16, 4, 3, INK, 0);
    ell(ctx, -6, cy - 30, 19, 15, S.green);
    ell(ctx, 28, cy - 32, 17, 14, S.green);
    ctx.lineWidth = 4;
    ell(ctx, -6, cy - 28, 16, 12, '#0b0a12');
    ell(ctx, 28, cy - 30, 15, 11, '#0b0a12');
    for (const [x, r] of [[-6, 16], [28, 15]]) {
      ctx.beginPath(); ctx.ellipse(x, cy - 29, r - 3, r * 0.72, 0, 0, Math.PI * 2);
      ctx.lineWidth = 3; ctx.strokeStyle = S.gold; ctx.stroke();
      line(ctx, [[x - 6, cy - 34], [x + 1, cy - 37]], 3, 'rgba(255,255,255,.7)');
    }
    line(ctx, [[9, cy - 30], [14, cy - 30]], 4, S.gold);
  },
  arm(ctx, a, front) {
    limb(ctx, a.pts, 26, front ? S.green : S.greenD);
    const h = a.pts[2];
    if (!front) limb(ctx, [[h[0] - a.dir[0] * 14, h[1] - a.dir[1] * 14], [h[0] - a.dir[0] * 10, h[1] - a.dir[1] * 10]], 26, S.gold, 4);
    if (front) mic(ctx, h, a.dir, S.gold);
    ell(ctx, h[0], h[1], 15, 14, front ? S.green : S.greenD, 5);
    poly(ctx, [[h[0] + 8, h[1] - 6], [h[0] + 20, h[1] - 2], [h[0] + 9, h[1] + 2]], S.tooth, 3);
  },
};

// ------------------------------------------------------------ Unit-7 (front view)
const U = { metal: '#b4bcc8', metalD: '#7c8594', dark: '#3a3f4a', joint: '#262a32', cream: '#ebe2cb', creamD: '#c9bd9e', screen: '#061a1c', glow: '#3ff2e6', orange: '#ff7a1a' };
function unitFace(ctx, kind) {
  ctx.fillStyle = U.glow;
  const px = (x, y, w = 1, h = 1) => ctx.fillRect(-48 + x * 6, -94 + y * 6, w * 6, h * 6);
  if (kind === 'happy') { px(3, 4); px(4, 3, 2); px(6, 4); px(9, 4); px(10, 3, 2); px(12, 4); }
  else if (kind === 'beat') { px(3, 4, 4, 2); px(9, 4, 4, 2); }
  else { px(4, 2, 2, 4); px(10, 2, 2, 4); }
  if (kind === 'wow') { px(7, 8, 2); px(6, 9, 1, 2); px(9, 9, 1, 2); px(7, 11, 2); }
  else { px(4, 8); px(5, 9); px(6, 10, 4); px(10, 9); px(11, 8); }
  ctx.fillStyle = 'rgba(0,0,0,.3)';
  for (let y = 0; y < 14; y += 2) ctx.fillRect(-56, -98 + y * 6 + 3, 112, 2);
}
function drawUnit7(ctx, p, face) {
  const cx = 160 + (p.dx || 0);
  ctx.save();
  const sq = p.squash || 0, st = p.stretch || 0;
  ctx.translate(160, GROUND); ctx.scale(0.76 * (1 + sq - st * 0.5), 0.76 * (1 - sq + st)); ctx.translate(-160, -GROUND);
  poly(ctx, [[cx - 52, GROUND], [cx + 52, GROUND], [cx + 34, GROUND - 18], [cx - 34, GROUND - 18]], U.dark);
  rr(ctx, cx - 13, GROUND - 160, 26, 146, 8, U.metalD);
  const hipY = GROUND - 150 + (p.dy || 0);
  ctx.save();
  ctx.translate(cx, hipY);
  ctx.rotate((p.lean || 0) * 0.6);
  rr(ctx, -64, -122, 128, 112, 24, U.metal);
  rr(ctx, -64, -100, 128, 14, 0, U.orange, 4);
  ell(ctx, 0, -50, 26, 26, '#202329');
  ctx.beginPath(); ctx.arc(0, -50, 17, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = U.glow; ctx.stroke();
  rr(ctx, -16, -140, 32, 24, 6, U.joint);
  ctx.save();
  ctx.translate(0, -138);
  ctx.rotate((p.head || 0) * 0.7);
  limb(ctx, [[-24, -110], [-40, -150]], 4, U.metal, 3);
  limb(ctx, [[24, -110], [40, -150]], 4, U.metal, 3);
  ell(ctx, -41, -154, 7, 7, U.metal, 4);
  ell(ctx, 41, -154, 7, 7, '#ff3a48', 4);
  rr(ctx, -74, -116, 148, 118, 24, U.cream);
  rr(ctx, -60, -104, 120, 92, 14, U.screen, 5);
  unitFace(ctx, face);
  ell(ctx, 60, -6, 5, 5, U.creamD, 3);
  ctx.restore();
  const arm = (side, a) => {
    const s = side === 'L' ? -1 : 1;
    const r = armPts(66 * s, -104, a[0], a[1], 60, 56, s);
    limb(ctx, r.pts, 15, U.metal);
    for (const q of r.pts.slice(0, 2)) ell(ctx, q[0], q[1], 13, 13, U.joint, 5);
    const h = r.pts[2];
    rr(ctx, h[0] - 13, h[1] - 8, 26, 20, 6, U.joint, 5);
    limb(ctx, [[h[0] - 8, h[1] + 10], [h[0] - 9, h[1] + 24]], 5, U.metal, 3);
    limb(ctx, [[h[0] + 8, h[1] + 10], [h[0] + 9, h[1] + 24]], 5, U.metal, 3);
  };
  arm('L', p.armL || [0.42, 0.55]);
  arm('R', p.armR || [0.42, 0.55]);
  ctx.restore();
  ctx.restore();
}
const UNIT_POSES = {
  idle0: [{}, 'idle'],
  idle1: [{ dy: 7, squash: 0.03, head: 0.06 }, 'beat'],
  L: [{ lean: -0.16, head: -0.14, armL: [1.55, 0.15] }, 'happy'],
  D: [{ dy: 16, head: 0.16, armL: [0.15, 0.1], armR: [0.15, 0.1] }, 'happy'],
  U: [{ dy: -6, stretch: 0.03, armL: [2.6, 0.25], armR: [2.6, 0.25] }, 'wow'],
  R: [{ lean: 0.16, head: 0.14, armR: [1.55, 0.15] }, 'happy'],
};

// ------------------------------------------------------------ atlas builder
const BUILDERS = {
  kiko: { draw: (ctx, n) => drawSide(ctx, kiko, POSES[n]), height: 1.25, facing: 'right' },
  nova: { draw: (ctx, n) => drawSide(ctx, nova, POSES[n]), height: 1.2, facing: 'right' },
  snapz: { draw: (ctx, n) => drawSide(ctx, snapz, POSES[n]), height: 1.6, facing: 'right' },
  unit7: { draw: (ctx, n) => drawUnit7(ctx, UNIT_POSES[n][0], UNIT_POSES[n][1]), height: 1.5, facing: 'front' },
};

// Returns a sprite definition in the same shape as an imported spritesheet.
export function buildCastSprite(id) {
  const b = BUILDERS[id];
  const cols = 3, rows = 2;
  const canvas = document.createElement('canvas');
  canvas.width = FRAME_W * cols;
  canvas.height = FRAME_H * rows;
  const ctx = canvas.getContext('2d');
  const frames = [];
  let top = FRAME_H;
  ORDER.forEach((name, i) => {
    const x = (i % cols) * FRAME_W, y = Math.floor(i / cols) * FRAME_H;
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, FRAME_W, FRAME_H); ctx.clip();
    ctx.translate(x, y);
    b.draw(ctx, name);
    ctx.restore();
    frames.push({ name, x, y, w: FRAME_W, h: FRAME_H, dw: FRAME_W, dh: FRAME_H, fx: 0, fy: 0, fw: FRAME_W, fh: FRAME_H, rot: false });
  });
  // Measure the idle pose's height for scaling.
  const data = ctx.getImageData(0, 0, FRAME_W, FRAME_H).data;
  for (let y = 0; y < FRAME_H && top === FRAME_H; y++) {
    for (let x = 0; x < FRAME_W; x++) if (data[(y * FRAME_W + x) * 4 + 3] > 40) { top = y; break; }
  }
  const contentPx = GROUND - top;
  const anchor = { ax: FRAME_W / 2, ay: GROUND };
  const one = (i) => ({ frames: [i], fps: 24, ...anchor });
  return {
    id,
    image: canvas,
    frames,
    anims: { idle: { frames: [1, 1, 1, 0], fps: 24, ...anchor }, L: one(2), D: one(3), U: one(4), R: one(5) },
    pxPerMeter: contentPx / b.height,
    contentPx,
    facing: b.facing,
    outlineAware: true,
  };
}
