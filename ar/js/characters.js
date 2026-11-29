// Funkin' AR: original characters, built from primitives with physically based
// materials so they react to the real-world light estimate.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Materials that should show reflections of the (estimated) real environment.
export const reflectiveMaterials = new Set();

export function mat(color, rough = 0.6, metal = 0, opts = {}) {
  const { reflect, physical, ...rest } = opts;
  const M = physical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
  const m = new M({ color, roughness: rough, metalness: metal, ...rest });
  if (reflect || metal > 0.5) reflectiveMaterials.add(m);
  return m;
}

export function add(parent, geo, material, p = [0, 0, 0], r = [0, 0, 0], s = null, shadow = true) {
  const m = new THREE.Mesh(geo, material);
  m.position.fromArray(p);
  m.rotation.set(r[0], r[1], r[2]);
  if (s) m.scale.fromArray(s);
  m.castShadow = shadow;
  m.receiveShadow = shadow;
  parent.add(m);
  return m;
}
export const grp = (parent, p = [0, 0, 0]) => { const g = new THREE.Group(); g.position.fromArray(p); parent.add(g); return g; };
export const sph = (r, ws = 28, hs = 20) => new THREE.SphereGeometry(r, ws, hs);
export const cap = (r, l, cs = 8, rs = 16) => new THREE.CapsuleGeometry(r, l, cs, rs);
export const cyl = (rt, rb, h, s = 28, open = false) => new THREE.CylinderGeometry(rt, rb, h, s, 1, open);
export const rbox = (w, h, d, r = 0.02) => new RoundedBoxGeometry(w, h, d, 4, r);
export const cone = (r, h, s = 18) => new THREE.ConeGeometry(r, h, s);
export const torus = (R, t, arc = Math.PI * 2, rs = 12, ts = 48) => new THREE.TorusGeometry(R, t, rs, ts, arc);

const Z = new THREE.Vector3(0, 0, 1);
function onSphere(R, az, el) {
  return [R * Math.sin(az) * Math.cos(el), R * Math.sin(el), R * Math.cos(az) * Math.cos(el)];
}
// Place a face feature on a sphere of radius R (centre at origin of `parent`), facing outward.
function feature(parent, geo, material, R, az, el, scale) {
  const p = onSphere(R, az, el);
  const m = add(parent, geo, material, p, [0, 0, 0], scale);
  m.quaternion.setFromUnitVectors(Z, new THREE.Vector3(...p).normalize());
  return m;
}

// ---------------------------------------------------------------- textures
function tileNoise(size, period, rng) {
  const g = new Float32Array(period * period).map(() => rng());
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * period, fy = (y / size) * period;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const at = (i, j) => g[((j % period) * period) + (i % period)];
      const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
      out[y * size + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
    }
  }
  return out;
}

function heightToNormal(h, size, strength) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const H = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = H(x + 1, y) - H(x - 1, y);
      const dy = H(x, y + 1) - H(x, y - 1);
      let nx = -dx * strength, ny = dy * strength, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      const i = (y * size + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function seeded(a) {
  return () => { a = (a * 16807) % 2147483647; return (a - 1) / 2147483646; };
}

let fabricNormal, scaleNormal, brushedNormal;
function textures() {
  if (fabricNormal) return;
  const S = 128;
  const rng = seeded(7);
  const n1 = tileNoise(S, 32, rng), n2 = tileNoise(S, 8, rng);
  const fab = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const weave = (Math.sin(x * Math.PI / 2) * Math.sin(y * Math.PI / 2)) * 0.25;
    fab[y * S + x] = n1[y * S + x] * 0.6 + n2[y * S + x] * 0.4 + weave;
  }
  fabricNormal = heightToNormal(fab, S, 1.6);
  fabricNormal.repeat.set(3, 3);

  // Reptile scales: raised cells with grooves (tileable Voronoi).
  const cells = 7;
  const pts = [];
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    pts.push([(i + 0.15 + rng() * 0.7) / cells, (j + 0.15 + rng() * 0.7) / cells]);
  }
  const sc = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    let d1 = 9, d2 = 9;
    for (const [px, py] of pts) {
      let dx = Math.abs(u - px); dx = Math.min(dx, 1 - dx);
      let dy = Math.abs(v - py); dy = Math.min(dy, 1 - dy);
      const d = Math.hypot(dx, dy);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    const edge = Math.min(1, ((d2 - d1) * cells) / 0.35);
    sc[y * S + x] = Math.sqrt(edge) * (1 - d1 * cells * 0.35);
  }
  scaleNormal = heightToNormal(sc, S, 3.2);
  scaleNormal.repeat.set(2, 2);

  const br = new Float32Array(S * S);
  const row = Array.from({ length: S }, () => rng());
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) br[y * S + x] = row[y] * 0.5 + n1[y * S + x] * 0.08;
  brushedNormal = heightToNormal(br, S, 0.8);
}

// ---------------------------------------------------------------- rig + poses
const KEYS = ['sx', 'sy', 'sz', 'nx', 'ny', 'nz', 'alf', 'ala', 'alt', 'el', 'arf', 'ara', 'art', 'er', 'llf', 'lla', 'kl', 'lrf', 'lra', 'kr', 'y'];

function makeRig(d) {
  const root = new THREE.Group();
  const body = grp(root);
  const hips = grp(body, [0, d.hipY, 0]);
  const spine = grp(hips);
  const neck = grp(spine, [0, d.neckY, 0]);
  const head = grp(neck);
  const shL = grp(spine, [d.shX, d.shY, 0]);
  const shR = grp(spine, [-d.shX, d.shY, 0]);
  const elL = grp(shL, [0, -d.upper, 0]);
  const elR = grp(shR, [0, -d.upper, 0]);
  const hipL = grp(hips, [d.legX, 0, 0]);
  const hipR = grp(hips, [-d.legX, 0, 0]);
  const knL = grp(hipL, [0, -d.thigh, 0]);
  const knR = grp(hipR, [0, -d.thigh, 0]);
  return { root, body, hips, spine, neck, head, shL, shR, elL, elR, hipL, hipR, knL, knR, d };
}

// A limb segment hanging down from its pivot.
function limb(pivot, r, len, material) {
  return add(pivot, cap(r, Math.max(0.001, len - r * 0.5)), material, [0, -len / 2, 0]);
}

export class Character {
  constructor(id, o) {
    this.id = id;
    Object.assign(this, o);
    this.cur = {};
    this.tgt = {};
    for (const k of KEYS) { this.cur[k] = 0; this.tgt[k] = 0; }
    this.state = 'idle';
    this.holdUntil = 0;
    this.mouthOpen = 0;
    this.blinkT = 1 + Math.random() * 3;
    this.blinking = 0;
    this.sitting = false;
    this.danceMode = false;
    this.seed = Math.random() * 10;
    this.lastDir = 'L';
    this.setTarget(this.basePose());
    Object.assign(this.cur, this.tgt);
  }

  setTarget(p) { for (const k of KEYS) this.tgt[k] = p[k] ?? 0; }

  basePose() {
    const p = this.idle();
    if (this.sitting) Object.assign(p, { llf: 1.5, lrf: 1.5, kl: 1.5, kr: 1.5, lla: 0.12, lra: 0.12, sx: 0.08 });
    return p;
  }

  setSitting(on) {
    this.sitting = on;
    this.state = 'idle';
    this.setTarget(this.basePose());
  }

  // Arm helpers: side 'L' is the character's left (+X), 'R' its right (-X).
  arm(p, side, flex, abd, bend, twist = 0) {
    if (side === 'L') Object.assign(p, { alf: flex, ala: abd, el: bend, alt: twist });
    else Object.assign(p, { arf: flex, ara: abd, er: bend, art: twist });
  }

  poseFor(dir) {
    const p = this.basePose();
    if (this.kind === 'dj' && !this.danceMode) return this.djPose(dir, p);
    const free = this.micSide === 'L' ? 'R' : 'L';
    const reach = dir === 'L' ? 'R' : dir === 'R' ? 'L' : free;
    const d = this.rig.d;
    switch (dir) {
      case 'L':
        Object.assign(p, { sz: 0.2, sy: -0.3, nz: 0.12, ny: -0.25 });
        this.arm(p, reach, 0.4, 1.45, 0.2);
        if (!this.sitting) p.lra = 0.22;
        break;
      case 'R':
        Object.assign(p, { sz: -0.2, sy: 0.3, nz: -0.12, ny: 0.25 });
        this.arm(p, reach, 0.4, 1.45, 0.2);
        if (!this.sitting) p.lla = 0.22;
        break;
      case 'U':
        Object.assign(p, { nx: -0.35, sx: -0.1 });
        if (!this.sitting) p.y = 0.025 * this.height;
        this.arm(p, reach, 0.25, 2.75, 0.15);
        break;
      case 'D': {
        Object.assign(p, { sx: 0.3, nx: 0.22 });
        if (!this.sitting) {
          const a = 0.6, k = 1.1;
          Object.assign(p, { llf: a, lrf: a, kl: k, kr: k });
          p.y = -(d.thigh * (1 - Math.cos(a)) + d.shin * (1 - Math.cos(k - a)));
        }
        this.arm(p, reach, 1.1, 0.4, 0.1);
        break;
      }
      default: break;
    }
    return p;
  }

  djPose(dir, p) {
    // While at the decks: small, readable reactions.
    if (dir === 'U') { this.arm(p, 'L', 0.3, 2.6, 0.3); this.arm(p, 'R', 0.3, 2.6, 0.3); p.nx = -0.3; }
    else if (dir === 'L') { this.arm(p, 'R', 0.5, 1.3, 0.3); p.sz = 0.12; p.ny = -0.3; }
    else if (dir === 'R') { this.arm(p, 'L', 0.5, 1.3, 0.3); p.sz = -0.12; p.ny = 0.3; }
    else { p.sx = 0.2; p.nx = 0.25; }
    return p;
  }

  sing(dir, dur, now) {
    this.state = 'sing';
    this.holdUntil = now + Math.max(0.2, Math.min(dur, 1.2) * 0.95);
    this.setTarget(this.poseFor(dir));
    this.mouthOpen = 1;
    this.lastDir = dir;
  }

  update(dt, beat) {
    const now = beat.t;
    if (this.state === 'sing' && now > this.holdUntil) {
      this.state = 'idle';
      this.setTarget(this.basePose());
    }
    const k = this.state === 'sing' ? 32 : 8;
    const a = 1 - Math.exp(-k * dt);
    const c = this.cur;
    for (const key of KEYS) c[key] += (this.tgt[key] - c[key]) * a;

    const r = this.rig;
    r.spine.rotation.set(c.sx, c.sy, c.sz);
    r.neck.rotation.set(c.nx, c.ny, c.nz);
    r.shL.rotation.set(-c.alf, c.alt, c.ala);
    r.shR.rotation.set(-c.arf, -c.art, -c.ara);
    r.elL.rotation.x = -c.el;
    r.elR.rotation.x = -c.er;
    r.hipL.rotation.set(-c.llf, 0, c.lla);
    r.hipR.rotation.set(-c.lrf, 0, -c.lra);
    r.knL.rotation.x = c.kl;
    r.knR.rotation.x = c.kr;

    const bop = beat.playing ? Math.exp(-beat.phase * 7) : 0;
    const breathe = Math.sin(now * 2.1 + this.seed) * 0.5 + 0.5;
    r.body.position.y = c.y - bop * 0.02 * this.height + breathe * 0.004 * this.height;
    r.body.scale.set(1 + bop * 0.022, 1 - bop * 0.03 + breathe * 0.004, 1 + bop * 0.022);
    r.neck.rotation.x += bop * 0.13;

    // Mouth and blinking
    this.mouthOpen = Math.max(0, this.mouthOpen - dt * (this.state === 'sing' ? 1.4 : 7));
    const open = this.state === 'sing' ? 0.35 + this.mouthOpen * 0.65 * (0.85 + 0.15 * Math.sin(now * 38)) : 0;
    if (this.jaw) this.jaw.rotation.x = open * 0.5;
    if (this.mouth) this.mouth.scale.y = this.mouthClosed + open * (this.mouthOpenMax - this.mouthClosed);

    this.blinkT -= dt;
    if (this.blinkT <= 0) { this.blinking = 0.12; this.blinkT = 2.2 + Math.random() * 3.5; }
    if (this.blinking > 0) this.blinking -= dt;
    const sy = this.blinking > 0 ? 0.12 : 1;
    if (this.eyes) for (const e of this.eyes) e.scale.y = e.userData.sy * sy;

    if (this.extra) this.extra(dt, beat, this);
  }
}

// ---------------------------------------------------------------- shared bits
function mic(parent, y0, black, grille) {
  const g = grp(parent, [0, y0, 0.0]);
  add(g, cyl(0.016, 0.012, 0.11, 16), black, [0, -0.04, 0]);
  add(g, cyl(0.02, 0.02, 0.012, 20), grille, [0, -0.1, 0]);
  add(g, sph(0.034, 20, 14), grille, [0, -0.125, 0]);
  return g;
}

function cartoonEyes(head, R, spread, el, opts) {
  const white = mat(0xffffff, 0.35, 0);
  const black = mat(0x0b0b10, 0.18, 0, { reflect: true });
  const shine = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const eyes = [];
  for (const s of [1, -1]) {
    if (opts.sclera) {
      const w = feature(head, sph(opts.size, 20, 16), white, R - opts.size * 0.25, s * spread, el, [0.85, 1.15, 0.45]);
      w.userData.sy = 1.15;
      eyes.push(w);
    }
    const pupil = feature(head, sph(opts.size * (opts.sclera ? 0.62 : 1), 20, 16), black, R - opts.size * 0.05, s * spread * 0.97, el - 0.01, [0.85, 1.2, 0.5]);
    pupil.userData.sy = 1.2;
    eyes.push(pupil);
    const hl = feature(head, sph(opts.size * 0.22, 10, 8), shine, R + opts.size * 0.12, s * spread * 0.92 - s * 0.03, el + 0.06, null);
    hl.castShadow = false;
    hl.userData.sy = 1;
    eyes.push(hl);
  }
  return eyes;
}

// ================================================================ KIKO
export function makeKiko() {
  textures();
  const d = { hipY: 0.42, legX: 0.085, thigh: 0.2, shin: 0.17, neckY: 0.38, shX: 0.19, shY: 0.31, upper: 0.15, fore: 0.14 };
  const rig = makeRig(d);
  const orange = mat(0xff7a1a, 0.82, 0, { normalMap: fabricNormal, normalScale: new THREE.Vector2(0.35, 0.35) });
  const orangeDark = mat(0xd9560a, 0.85, 0, { normalMap: fabricNormal, normalScale: new THREE.Vector2(0.3, 0.3) });
  const cream = mat(0xffe7c9, 0.7);
  const skin = mat(0xe6a77d, 0.55, 0, { physical: true, sheen: 0.4, sheenColor: new THREE.Color(0xffc4a0), sheenRoughness: 0.6 });
  const denim = mat(0x28396a, 0.88, 0, { normalMap: fabricNormal, normalScale: new THREE.Vector2(0.5, 0.5) });
  const white = mat(0xf4f4f4, 0.5);
  const hair = mat(0x3a2418, 0.6);
  const teal = mat(0x16bcc0, 0.32, 0.0, { physical: true, clearcoat: 0.8, clearcoatRoughness: 0.2, reflect: true });
  const chrome = mat(0xdfe4ea, 0.22, 1.0);
  const black = mat(0x15151a, 0.4);
  const lip = mat(0x5a1220, 0.5);

  // Legs and shoes
  for (const [hip, kn] of [[rig.hipL, rig.knL], [rig.hipR, rig.knR]]) {
    limb(hip, 0.068, d.thigh, denim);
    limb(kn, 0.062, d.shin, denim);
    const shoe = grp(kn, [0, -d.shin - 0.01, 0.03]);
    add(shoe, rbox(0.13, 0.075, 0.21, 0.035), white, [0, 0, 0]);
    add(shoe, rbox(0.135, 0.022, 0.215, 0.01), orangeDark, [0, -0.033, 0]);
  }
  // Torso (hoodie)
  add(rig.spine, cap(0.17, 0.17), orange, [0, 0.19, 0], [0, 0, 0], [1.08, 1, 0.84]);
  add(rig.spine, torus(0.15, 0.03), orangeDark, [0, 0.04, 0], [Math.PI / 2, 0, 0], [1.08, 0.84, 1]);
  add(rig.spine, rbox(0.19, 0.075, 0.03, 0.012), orangeDark, [0, 0.13, 0.138], [-0.08, 0, 0]);
  for (const s of [1, -1]) add(rig.spine, cyl(0.006, 0.006, 0.09, 8), white, [s * 0.04, 0.28, 0.145], [0.1, 0, 0]);

  // Head
  const hc = grp(rig.head, [0, 0.17, 0]);
  add(hc, sph(0.205, 40, 30), skin, [0, 0, 0.01], [0, 0, 0], [1, 0.95, 0.96]);
  add(hc, sph(0.235, 40, 30), orange, [0, 0.012, -0.075], [0, 0, 0], [1.04, 1.0, 1.0]);
  add(hc, torus(0.168, 0.026, Math.PI * 2, 12, 48), orangeDark, [0, 0.0, 0.112], [0, 0, 0], [1.05, 1.02, 1]);
  for (const s of [1, -1]) {
    add(hc, cone(0.068, 0.14, 4), orange, [s * 0.13, 0.205, -0.07], [0, Math.PI / 4, -s * 0.38]);
    add(hc, cone(0.04, 0.09, 4), cream, [s * 0.128, 0.196, -0.035], [0, Math.PI / 4, -s * 0.38]);
  }
  for (const [x, y, z, rz] of [[-0.065, 0.135, 0.165, 0.25], [0, 0.145, 0.175, 0], [0.065, 0.135, 0.165, -0.25]]) {
    add(hc, cone(0.042, 0.1, 10), hair, [x, y, z], [2.55, 0, rz]);
  }
  const eyes = cartoonEyes(hc, 0.2, 0.3, 0.02, { size: 0.05, sclera: true });
  for (const s of [1, -1]) {
    const brow = add(hc, rbox(0.06, 0.014, 0.014, 0.006), hair, [s * 0.065, 0.098, 0.18], [0, s * 0.3, s * -0.14]);
    brow.castShadow = false;
    const blush = feature(hc, new THREE.CircleGeometry(0.025, 16), mat(0xff8a8a, 0.8, 0, { transparent: true, opacity: 0.55 }), 0.203, s * 0.52, -0.1, null);
    blush.castShadow = false;
  }
  feature(hc, sph(0.016, 10, 8), skin, 0.205, 0, -0.1, null);
  const mouth = feature(hc, sph(0.05, 20, 12), lip, 0.19, 0, -0.27, [1, 1, 0.45]);
  // Headphones
  add(hc, torus(0.248, 0.02, Math.PI, 10, 40), teal, [0, 0.0, -0.035], [0, 0, 0]);
  for (const s of [1, -1]) {
    add(hc, cyl(0.078, 0.078, 0.065, 28), teal, [s * 0.248, -0.015, -0.035], [0, 0, Math.PI / 2]);
    add(hc, cyl(0.05, 0.05, 0.07, 24), chrome, [s * 0.252, -0.015, -0.035], [0, 0, Math.PI / 2]);
  }

  // Arms
  for (const [sh, el, side] of [[rig.shL, rig.elL, 'L'], [rig.shR, rig.elR, 'R']]) {
    limb(sh, 0.056, d.upper, orange);
    limb(el, 0.05, d.fore, orange);
    add(el, torus(0.045, 0.014), orangeDark, [0, -d.fore + 0.02, 0], [Math.PI / 2, 0, 0]);
    add(el, sph(0.055, 20, 14), skin, [0, -d.fore - 0.03, 0]);
    if (side === 'R') mic(el, -d.fore - 0.02, black, chrome);
  }

  const headTop = grp(rig.head, [0, 0.52, 0]);
  const ch = new Character('kiko', {
    rig, height: 1.25, mouth, mouthClosed: 0.12, mouthOpenMax: 0.9, eyes, micSide: 'R', headTop, kind: 'singer',
    idle() {
      const p = {};
      this.arm(p, 'R', 0.55, 0.12, 2.15, 0.35);
      this.arm(p, 'L', 0.08, 0.22, 0.35);
      return p;
    },
  });
  return ch;
}

// ================================================================ NOVA
export function makeNova() {
  textures();
  const d = { hipY: 0.37, legX: 0.095, thigh: 0.16, shin: 0.14, neckY: 0.35, shX: 0.205, shY: 0.28, upper: 0.13, fore: 0.12 };
  const rig = makeRig(d);
  const suit = mat(0xf1f1f4, 0.72, 0, { normalMap: fabricNormal, normalScale: new THREE.Vector2(0.4, 0.4) });
  const grey = mat(0x9ea5b3, 0.5, 0.2);
  const magenta = mat(0xff3fae, 0.45, 0, { physical: true, clearcoat: 0.6, clearcoatRoughness: 0.25 });
  const silver = mat(0xd9dde3, 0.2, 1.0);
  const skin = mat(0xa8714b, 0.55, 0, { physical: true, sheen: 0.35, sheenColor: new THREE.Color(0xe0a27a), sheenRoughness: 0.6 });
  const hair = mat(0x1f2a5c, 0.55);
  const lip = mat(0x4a0f1e, 0.5);
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.22,
    clearcoat: 1, clearcoatRoughness: 0.02, ior: 1.5, specularIntensity: 1, depthWrite: false,
  });
  reflectiveMaterials.add(glass);
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });

  for (const [hip, kn] of [[rig.hipL, rig.knL], [rig.hipR, rig.knR]]) {
    limb(hip, 0.078, d.thigh, suit);
    limb(kn, 0.072, d.shin, suit);
    const boot = grp(kn, [0, -d.shin - 0.02, 0.02]);
    add(boot, rbox(0.145, 0.1, 0.2, 0.04), grey, [0, 0, 0]);
    add(boot, rbox(0.15, 0.025, 0.205, 0.01), magenta, [0, -0.045, 0]);
  }
  add(rig.spine, cap(0.18, 0.12), suit, [0, 0.18, 0], [0, 0, 0], [1.05, 1, 0.9]);
  add(rig.spine, torus(0.17, 0.028), magenta, [0, 0.05, 0], [Math.PI / 2, 0, 0], [1.05, 0.9, 1]);
  add(rig.spine, rbox(0.17, 0.1, 0.04, 0.015), grey, [0, 0.22, 0.155], [-0.1, 0, 0]);
  const leds = [];
  [0xff3355, 0xffd23f, 0x3dff7a].forEach((c, i) => {
    const m = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: c, emissiveIntensity: 1.5, roughness: 0.3 });
    leds.push(m);
    add(rig.spine, sph(0.014, 10, 8), m, [-0.045 + i * 0.045, 0.225, 0.178]);
  });
  // Jetpack
  const pack = grp(rig.spine, [0, 0.2, -0.19]);
  add(pack, rbox(0.3, 0.32, 0.14, 0.04), suit, [0, 0, 0]);
  add(pack, rbox(0.22, 0.05, 0.145, 0.015), magenta, [0, 0.08, 0.002]);
  const flames = [];
  for (const s of [1, -1]) {
    add(pack, cyl(0.04, 0.05, 0.08, 18), silver, [s * 0.085, -0.19, -0.01]);
    const f = add(pack, cone(0.035, 0.16, 14), flameMat, [s * 0.085, -0.31, -0.01], [Math.PI, 0, 0], null, false);
    f.visible = false;
    flames.push(f);
  }

  // Head inside the helmet
  add(rig.neck, torus(0.13, 0.03), silver, [0, 0.0, 0], [Math.PI / 2, 0, 0]);
  const hc = grp(rig.head, [0, 0.17, 0]);
  add(hc, sph(0.155, 36, 28), skin, [0, -0.01, 0.01]);
  add(hc, sph(0.165, 36, 28), hair, [0, 0.03, -0.035], [0, 0, 0], [1.03, 1, 1]);
  for (const s of [1, -1]) add(hc, sph(0.068, 24, 18), hair, [s * 0.12, 0.12, -0.04]);
  const eyes = cartoonEyes(hc, 0.152, 0.32, 0.0, { size: 0.042, sclera: false });
  for (const s of [1, -1]) {
    const lash = add(hc, rbox(0.05, 0.01, 0.01, 0.004), hair, [s * 0.05, 0.05, 0.142], [0, s * 0.3, s * -0.25]);
    lash.castShadow = false;
  }
  const mouth = feature(hc, sph(0.038, 18, 12), lip, 0.142, 0, -0.32, [1, 1, 0.45]);
  const helmet = add(hc, sph(0.255, 48, 36), glass, [0, 0.0, 0.005], [0, 0, 0], null, false);
  helmet.renderOrder = 2;
  add(hc, cyl(0.006, 0.006, 0.11, 8), silver, [0.09, 0.27, -0.03], [0, 0, -0.35]);
  const tipMat = new THREE.MeshStandardMaterial({ color: 0x220011, emissive: 0xff3fae, emissiveIntensity: 2, roughness: 0.3 });
  add(hc, sph(0.02, 12, 10), tipMat, [0.112, 0.325, -0.03]);

  for (const [sh, el, side] of [[rig.shL, rig.elL, 'L'], [rig.shR, rig.elR, 'R']]) {
    limb(sh, 0.066, d.upper, suit);
    limb(el, 0.06, d.fore, suit);
    add(el, torus(0.055, 0.015), magenta, [0, -d.fore + 0.02, 0], [Math.PI / 2, 0, 0]);
    add(el, sph(0.062, 20, 14), magenta, [0, -d.fore - 0.03, 0]);
    if (side === 'L') mic(el, -d.fore - 0.02, mat(0x222228, 0.4), silver);
  }

  const headTop = grp(rig.head, [0, 0.5, 0]);
  return new Character('nova', {
    rig, height: 1.15, mouth, mouthClosed: 0.12, mouthOpenMax: 0.95, eyes, micSide: 'L', headTop, kind: 'singer',
    idle() {
      const p = {};
      this.arm(p, 'L', 0.55, 0.12, 2.15, 0.35);
      this.arm(p, 'R', 0.08, 0.25, 0.4);
      return p;
    },
    extra(dt, beat, self) {
      const t = beat.t;
      leds.forEach((m, i) => { m.emissiveIntensity = beat.playing ? (Math.floor(t * 4 + i) % 3 === 0 ? 2.2 : 0.3) : 0.8; });
      tipMat.emissiveIntensity = 1 + Math.sin(t * 5) * 0.8;
      const fly = self.state === 'sing' && self.lastDir === 'U';
      for (const f of flames) {
        f.visible = fly;
        if (fly) f.scale.set(1, 0.8 + Math.random() * 0.5, 1);
      }
    },
  });
}

// ================================================================ SNAPZ
export function makeSnapz() {
  textures();
  const d = { hipY: 0.62, legX: 0.11, thigh: 0.27, shin: 0.27, neckY: 0.56, shX: 0.25, shY: 0.47, upper: 0.22, fore: 0.2 };
  const rig = makeRig(d);
  const green = mat(0x3d9c4a, 0.62, 0, { normalMap: scaleNormal, normalScale: new THREE.Vector2(0.9, 0.9) });
  const belly = mat(0xc9d47c, 0.65, 0, { normalMap: scaleNormal, normalScale: new THREE.Vector2(0.4, 0.4) });
  const tank = mat(0x1d1d24, 0.88, 0, { normalMap: fabricNormal, normalScale: new THREE.Vector2(0.4, 0.4) });
  const shorts = mat(0xc49a5e, 0.85, 0, { normalMap: fabricNormal, normalScale: new THREE.Vector2(0.5, 0.5) });
  const gold = mat(0xf2b230, 0.28, 1.0);
  const tooth = mat(0xfffbef, 0.35);
  const shade = mat(0x050507, 0.04, 0, { physical: true, clearcoat: 1, clearcoatRoughness: 0.02, reflect: true });
  const gum = mat(0x7a1e2c, 0.55);
  const dark = mat(0x101012, 0.6);

  for (const [hip, kn] of [[rig.hipL, rig.knL], [rig.hipR, rig.knR]]) {
    limb(hip, 0.075, d.thigh, green);
    add(hip, cap(0.088, 0.1), shorts, [0, -0.08, 0]);
    limb(kn, 0.072, d.shin, green);
    const foot = grp(kn, [0, -d.shin - 0.02, 0.05]);
    add(foot, rbox(0.16, 0.08, 0.28, 0.035), green, [0, 0, 0]);
    for (const x of [-0.05, 0, 0.05]) add(foot, cone(0.016, 0.05, 8), tooth, [x, -0.01, 0.15], [Math.PI / 2, 0, 0]);
  }
  add(rig.hips, rbox(0.39, 0.17, 0.3, 0.075), shorts, [0, 0.02, 0]);

  // Tail
  let parent = grp(rig.hips, [0, 0.0, -0.14]);
  const tail = [parent];
  const radii = [0.1, 0.08, 0.06, 0.04];
  radii.forEach((r, i) => {
    add(parent, cap(r, 0.12), green, [0, 0, -0.1], [Math.PI / 2, 0, 0]);
    if (i < radii.length - 1) { parent = grp(parent, [0, 0, -0.17]); tail.push(parent); }
  });
  add(parent, cone(0.04, 0.12, 12), green, [0, 0, -0.24], [-Math.PI / 2, 0, 0]);

  add(rig.spine, cap(0.2, 0.3), green, [0, 0.3, 0], [0, 0, 0], [1, 1, 0.82]);
  add(rig.spine, cap(0.208, 0.26), tank, [0, 0.3, 0], [0, 0, 0], [1.02, 1, 0.84]);
  add(rig.spine, torus(0.13, 0.016, Math.PI * 2, 10, 40), gold, [0, 0.47, 0.07], [1.25, 0, 0], [1, 1.25, 1]);
  add(rig.spine, cyl(0.055, 0.055, 0.016, 28), gold, [0, 0.36, 0.2], [Math.PI / 2 - 0.25, 0, 0]);

  // Head
  add(rig.neck, cap(0.085, 0.08), green, [0, 0.03, 0]);
  const hc = grp(rig.head, [0, 0.12, 0]);
  add(hc, sph(0.15, 32, 24), green, [0, 0, -0.03], [0, 0, 0], [1, 0.88, 1.05]);
  add(hc, rbox(0.2, 0.1, 0.3, 0.045), green, [0, 0.0, 0.17]);
  const jaw = grp(hc, [0, -0.04, 0.03]);
  add(jaw, rbox(0.18, 0.06, 0.29, 0.03), belly, [0, -0.02, 0.14]);
  add(jaw, rbox(0.15, 0.02, 0.25, 0.008), gum, [0, 0.012, 0.14], [0, 0, 0], null, false);
  const toothGeo = cone(0.013, 0.04, 6);
  for (const s of [1, -1]) {
    for (let i = 0; i < 4; i++) {
      add(hc, toothGeo, tooth, [s * 0.085, -0.055, 0.1 + i * 0.065], [Math.PI, 0, 0]);
      if (i % 2 === 0) add(jaw, toothGeo, tooth, [s * 0.075, 0.02, 0.13 + i * 0.06]);
    }
  }
  for (const s of [1, -1]) add(hc, sph(0.013, 10, 8), dark, [s * 0.04, 0.05, 0.315]);
  for (const s of [1, -1]) add(hc, sph(0.058, 20, 16), green, [s * 0.075, 0.105, 0.04]);
  // Mirror shades
  for (const s of [1, -1]) {
    add(hc, cyl(0.055, 0.055, 0.014, 32), shade, [s * 0.075, 0.115, 0.1], [Math.PI / 2 - 0.15, 0, 0]);
    add(hc, torus(0.056, 0.006, Math.PI * 2, 8, 32), gold, [s * 0.075, 0.115, 0.1], [-0.15, 0, 0]);
    add(hc, cyl(0.005, 0.005, 0.14, 6), gold, [s * 0.13, 0.12, 0.03], [Math.PI / 2, 0, 0]);
  }
  add(hc, cyl(0.005, 0.005, 0.04, 6), gold, [0, 0.12, 0.105], [0, 0, Math.PI / 2]);

  for (const [sh, el, side] of [[rig.shL, rig.elL, 'L'], [rig.shR, rig.elR, 'R']]) {
    limb(sh, 0.062, d.upper, green);
    limb(el, 0.056, d.fore, green);
    const hand = grp(el, [0, -d.fore - 0.035, 0]);
    add(hand, sph(0.062, 20, 14), green, [0, 0, 0], [0, 0, 0], [1, 0.9, 1]);
    for (const a of [-0.5, 0, 0.5]) add(hand, cap(0.018, 0.04), green, [Math.sin(a) * 0.04, -0.05, Math.cos(a) * 0.02 + 0.01], [0.3, 0, a]);
    if (side === 'R') add(el, torus(0.058, 0.012), gold, [0, -d.fore + 0.03, 0], [Math.PI / 2, 0, 0]);
    if (side === 'L') mic(el, -d.fore - 0.03, mat(0x111114, 0.4), gold);
  }

  const headTop = grp(rig.head, [0, 0.42, 0.05]);
  return new Character('snapz', {
    rig, height: 1.62, jaw, eyes: null, micSide: 'L', headTop, kind: 'singer',
    idle() {
      const p = { sx: 0.04 };
      this.arm(p, 'L', 0.6, 0.15, 2.05, 0.3);
      this.arm(p, 'R', 0.05, 0.3, 0.45);
      return p;
    },
    extra(dt, beat) {
      const t = beat.t;
      tail.forEach((g, i) => {
        g.rotation.y = Math.sin(t * 2.4 - i * 0.7) * (0.18 + i * 0.05);
        g.rotation.x = 0.18 + (i === 0 ? 0.25 : 0.05);
      });
    },
  });
}

// ================================================================ UNIT-7
export function makeUnit7() {
  textures();
  const d = { hipY: 0.55, legX: 0.1, thigh: 0.2, shin: 0.2, neckY: 0.5, shX: 0.3, shY: 0.36, upper: 0.26, fore: 0.24 };
  const rig = makeRig(d);
  const metal = mat(0xaab3bf, 0.36, 0.9, { normalMap: brushedNormal, normalScale: new THREE.Vector2(0.25, 0.25) });
  const darkMetal = mat(0x3a3f48, 0.42, 0.85);
  const joint = mat(0x24262c, 0.5, 0.6);
  const cream = mat(0xe8dfc8, 0.48, 0, { physical: true, clearcoat: 0.3, clearcoatRoughness: 0.4 });
  const orange = mat(0xff7a1a, 0.5);

  // Pole base (mostly hidden behind the booth)
  add(rig.root, cyl(0.2, 0.24, 0.06, 32), darkMetal, [0, 0.03, 0]);
  add(rig.body, cyl(0.07, 0.09, 0.52, 20), darkMetal, [0, 0.29, 0]);

  add(rig.spine, rbox(0.48, 0.42, 0.3, 0.06), metal, [0, 0.24, 0]);
  add(rig.spine, rbox(0.49, 0.05, 0.305, 0.02), orange, [0, 0.36, 0]);
  const ringMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, emissive: 0x19c3c3, emissiveIntensity: 1, roughness: 0.4 });
  add(rig.spine, torus(0.08, 0.012), ringMat, [0, 0.2, 0.152]);
  add(rig.spine, cyl(0.075, 0.075, 0.01, 28), joint, [0, 0.2, 0.15], [Math.PI / 2, 0, 0]);
  for (let i = 0; i < 3; i++) add(rig.neck, cyl(0.065, 0.065, 0.028, 20), joint, [0, -0.04 + i * 0.035, 0]);

  // CRT head with a pixel-art face
  const hc = grp(rig.head, [0, 0.21, 0]);
  add(hc, rbox(0.44, 0.35, 0.33, 0.05), cream, [0, 0, 0]);
  add(hc, rbox(0.37, 0.28, 0.02, 0.02), mat(0x16161a, 0.5), [0, 0.0, 0.158]);
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = 32; faceCanvas.height = 24;
  const fctx = faceCanvas.getContext('2d');
  const faceTex = new THREE.CanvasTexture(faceCanvas);
  faceTex.magFilter = THREE.NearestFilter;
  faceTex.minFilter = THREE.NearestFilter;
  faceTex.generateMipmaps = false;
  faceTex.colorSpace = THREE.SRGBColorSpace;
  const screenMat = new THREE.MeshPhysicalMaterial({
    color: 0x050808, emissive: 0xffffff, emissiveMap: faceTex, emissiveIntensity: 1.6,
    roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05,
  });
  reflectiveMaterials.add(screenMat);
  add(hc, new THREE.PlaneGeometry(0.33, 0.245), screenMat, [0, 0, 0.17], [0, 0, 0], null, false);
  for (const s of [1, -1]) {
    add(hc, cyl(0.025, 0.025, 0.03, 16), darkMetal, [s * 0.225, -0.06, 0.05], [0, 0, Math.PI / 2]);
    add(hc, cyl(0.006, 0.006, 0.22, 8), metal, [s * 0.1, 0.27, -0.05], [0, 0, -s * 0.4]);
  }
  add(hc, sph(0.022, 12, 10), metal, [-0.145, 0.37, -0.05]);
  const blinkMat = new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff3040, emissiveIntensity: 2, roughness: 0.3 });
  add(hc, sph(0.022, 12, 10), blinkMat, [0.145, 0.37, -0.05]);

  // The screen casts a real (small) light on nearby surfaces.
  const glow = new THREE.PointLight(0x3ff2e6, 0.6, 0, 2);
  glow.position.set(0, 0, 0.3);
  hc.add(glow);

  for (const [sh, el] of [[rig.shL, rig.elL], [rig.shR, rig.elR]]) {
    add(sh, sph(0.065, 20, 16), joint, [0, 0, 0]);
    add(sh, cyl(0.042, 0.042, d.upper, 16), metal, [0, -d.upper / 2, 0]);
    add(el, sph(0.052, 18, 14), joint, [0, 0, 0]);
    add(el, cyl(0.036, 0.036, d.fore, 16), metal, [0, -d.fore / 2, 0]);
    const hand = grp(el, [0, -d.fore - 0.02, 0]);
    add(hand, rbox(0.07, 0.04, 0.07, 0.012), joint, [0, 0, 0]);
    for (const s of [1, -1]) add(hand, rbox(0.018, 0.06, 0.04, 0.008), metal, [s * 0.025, -0.045, 0]);
  }

  let expr = '';
  function drawFace(e) {
    if (e === expr) return;
    expr = e;
    const c = fctx;
    c.fillStyle = '#021012';
    c.fillRect(0, 0, 32, 24);
    c.fillStyle = '#3ff2e6';
    const R = (x, y, w, h) => c.fillRect(x, y, w, h);
    if (e === 'blink') { R(7, 9, 6, 1); R(19, 9, 6, 1); }
    else if (e === 'happy') { R(7, 9, 1, 1); R(8, 8, 1, 1); R(9, 7, 2, 1); R(11, 8, 1, 1); R(12, 9, 1, 1); R(19, 9, 1, 1); R(20, 8, 1, 1); R(21, 7, 2, 1); R(23, 8, 1, 1); R(24, 9, 1, 1); }
    else if (e === 'beat') { R(7, 8, 6, 3); R(19, 8, 6, 3); }
    else { R(8, 6, 4, 6); R(20, 6, 4, 6); c.fillStyle = '#021012'; R(10, 7, 1, 2); R(22, 7, 1, 2); c.fillStyle = '#3ff2e6'; }
    if (e === 'wow') { R(14, 15, 4, 1); R(13, 16, 1, 3); R(18, 16, 1, 3); R(14, 19, 4, 1); }
    else { R(10, 15, 1, 1); R(11, 16, 1, 1); R(12, 17, 8, 1); R(20, 16, 1, 1); R(21, 15, 1, 1); }
    c.fillStyle = 'rgba(0,0,0,0.35)';
    for (let y = 1; y < 24; y += 2) c.fillRect(0, y, 32, 1);
    faceTex.needsUpdate = true;
  }
  drawFace('idle');

  const headTop = grp(rig.head, [0, 0.62, 0]);
  const ch = new Character('unit7', {
    rig, height: 1.5, eyes: null, micSide: null, headTop, kind: 'dj',
    idle() {
      const p = {};
      if (this.danceMode) {
        this.arm(p, 'L', 0.15, 0.35, 0.6);
        this.arm(p, 'R', 0.15, 0.35, 0.6);
      } else {
        this.arm(p, 'L', 1.2, 0.12, 0.5, 0.2);
        this.arm(p, 'R', 1.2, 0.12, 0.5, 0.2);
      }
      return p;
    },
    extra(dt, beat, self) {
      const t = beat.t;
      let e = 'idle';
      if (self.blinking > 0) e = 'blink';
      else if (self.state === 'sing') e = self.lastDir === 'U' ? 'wow' : 'happy';
      else if (beat.playing && beat.phase < 0.18) e = 'beat';
      drawFace(e);
      blinkMat.emissiveIntensity = beat.playing ? (beat.phase < 0.25 ? 3 : 0.2) : 1;
      ringMat.emissiveIntensity = beat.playing ? 0.4 + Math.exp(-beat.phase * 5) * 2.2 : 0.6;
      screenMat.emissiveIntensity = 1.5 + (beat.playing ? Math.exp(-beat.phase * 6) * 0.5 : 0);
      glow.intensity = (self.glowBase || 0.6) * (0.85 + (beat.playing ? Math.exp(-beat.phase * 6) * 0.4 : 0));
      // Scratch the record and ride the fader while the music plays.
      if (beat.playing && !self.danceMode && self.state !== 'sing') {
        self.rig.elR.rotation.x += Math.sin(t * 15) * 0.18;
        self.rig.shR.rotation.y += Math.sin(t * 15) * 0.12;
        self.rig.shL.rotation.y += Math.sin(t * Math.PI * beat.bpm / 60) * 0.1;
      }
    },
  });
  ch.glowLight = glow;
  return ch;
}

export function makeCast() {
  return {
    kiko: makeKiko(),
    nova: makeNova(),
    snapz: makeSnapz(),
    unit7: makeUnit7(),
  };
}
