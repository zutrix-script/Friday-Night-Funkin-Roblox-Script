// Funkin' AR: 2D spritesheet characters standing in the 3D/AR scene.
//
// - Plays frame animations from an atlas (built-in cast, or a Sparrow XML + PNG
//   spritesheet the user loads from their own device).
// - Billboards to face the camera, so they read like flat stage cut-outs.
// - Gets a generated normal map, so real-world light shades them by direction.
// - Casts its silhouette as a shadow using a hidden card turned to face the light.

import * as THREE from 'three';

const MAX_TEX = 4096;

// ------------------------------------------------------------ Sparrow atlas
export function parseSparrow(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('That XML file could not be read.');
  const subs = Array.from(doc.getElementsByTagName('SubTexture'));
  if (!subs.length) throw new Error('No frames found. Pick the XML that came with the PNG (Sparrow / TextureAtlas format).');
  const num = (el, k, d = 0) => (el.hasAttribute(k) ? parseFloat(el.getAttribute(k)) : d);
  const frames = subs.map((s) => {
    const w = num(s, 'width'), h = num(s, 'height');
    const rot = s.getAttribute('rotated') === 'true';
    const dw = rot ? h : w, dh = rot ? w : h;
    return {
      name: s.getAttribute('name') || '',
      x: num(s, 'x'), y: num(s, 'y'), w, h, rot,
      dw, dh,
      fx: num(s, 'frameX'), fy: num(s, 'frameY'),
      fw: num(s, 'frameWidth', dw), fh: num(s, 'frameHeight', dh),
    };
  });
  // Group frames into animations by name prefix ("Name0003" -> "Name").
  const groups = new Map();
  frames.forEach((f, i) => {
    const m = f.name.match(/^(.*?)(\d+)$/);
    const key = (m ? m[1] : f.name).trim();
    const n = m ? parseInt(m[2], 10) : 0;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ i, n });
  });
  const animations = [];
  for (const [name, list] of groups) {
    list.sort((a, b) => a.n - b.n);
    animations.push({ name, frames: list.map((x) => x.i) });
  }
  return { frames, animations, imagePath: doc.documentElement.getAttribute('imagePath') || '' };
}

// Best guess at which animation is idle/left/down/up/right.
export function guessMapping(animations) {
  const names = animations.map((a) => a.name);
  const ok = (n) => !/miss|fail|hurt|death|dead/i.test(n);
  const find = (...res) => {
    for (const re of res) { const n = names.find((x) => re.test(x) && ok(x)); if (n) return n; }
    return '';
  };
  const dir = (d) => find(new RegExp(`(note|sing).*${d}|${d}.*(note|sing)`, 'i'), new RegExp(`\\b${d}\\b`, 'i'), new RegExp(d, 'i'));
  return {
    idle: find(/idle/i, /dance/i, /stand/i) || names[0] || '',
    L: dir('left'), D: dir('down'), U: dir('up'), R: dir('right'),
  };
}

// ------------------------------------------------------------ images
export async function loadImageFile(file) {
  const bmp = await createImageBitmap(file);
  return fitImage(bmp);
}

// Keep textures within what phones can handle; returns { image, scale }.
export function fitImage(img) {
  const w = img.width, h = img.height;
  const s = Math.min(1, MAX_TEX / Math.max(w, h));
  if (s === 1 && img instanceof HTMLCanvasElement) return { image: img, scale: 1 };
  const c = document.createElement('canvas');
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return { image: c, scale: s };
}

// Feet-centred anchor for each animation, so poses line up on the stage.
export function computeAnchors(image, scale, frames, animations) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const out = {};
  for (const a of animations) {
    const f = frames[a.frames[0]];
    const bottom = -f.fy + f.dh;
    let cx = -f.fx + f.dw / 2;
    try {
      const band = Math.max(2, Math.round(f.dh * 0.12));
      c.width = Math.max(1, Math.round(f.dw * scale));
      c.height = Math.max(1, Math.round(band * scale));
      ctx.clearRect(0, 0, c.width, c.height);
      drawFrame(ctx, image, f, scale, 0, -(f.dh - band) * scale);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let sx = 0, n = 0;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        if (d[(y * c.width + x) * 4 + 3] > 60) { sx += x; n++; }
      }
      if (n > 10) cx = -f.fx + sx / n / scale;
    } catch (_) { /* keep frame centre */ }
    out[a.name] = { ax: cx, ay: bottom };
  }
  return out;
}

// Draw one (possibly rotated) atlas frame, untrimmed-local, at (ox, oy).
function drawFrame(ctx, image, f, scale, ox, oy) {
  ctx.save();
  ctx.translate(ox, oy);
  if (f.rot) {
    ctx.translate(0, f.dh * scale);
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(image, f.x * scale, f.y * scale, f.w * scale, f.h * scale, 0, 0, f.w * scale, f.h * scale);
  } else {
    ctx.drawImage(image, f.x * scale, f.y * scale, f.w * scale, f.h * scale, 0, 0, f.dw * scale, f.dh * scale);
  }
  ctx.restore();
}
export { drawFrame };

// ------------------------------------------------------------ normal maps
// Builds a "puffy" normal map from the sprite itself: each region bounded by
// transparency or dark outline lines bulges like a soft cushion, so a light from
// the left brightens left-facing edges, and so on.
export function makeNormalMap(image, opts = {}) {
  const maxSide = opts.maxSide || 1024;
  const s = Math.min(1, maxSide / Math.max(image.width, image.height));
  const W = Math.max(1, Math.round(image.width * s)), H = Math.max(1, Math.round(image.height * s));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, W, H);
  const src = ctx.getImageData(0, 0, W, H);
  const d = src.data;
  const N = W * H;
  const INF = 1e6;
  const dist = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = d[i * 4 + 3];
    const lum = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255;
    const edge = a < 128 || (opts.outlines !== false && lum < 0.11);
    dist[i] = edge ? 0 : INF;
  }
  // Two-pass chamfer distance transform (3-4 metric).
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    let v = dist[i];
    if (v === 0) continue;
    if (x > 0) v = Math.min(v, dist[i - 1] + 3);
    if (y > 0) {
      v = Math.min(v, dist[i - W] + 3);
      if (x > 0) v = Math.min(v, dist[i - W - 1] + 4);
      if (x < W - 1) v = Math.min(v, dist[i - W + 1] + 4);
    }
    dist[i] = v;
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x;
    let v = dist[i];
    if (v === 0) continue;
    if (x < W - 1) v = Math.min(v, dist[i + 1] + 3);
    if (y < H - 1) {
      v = Math.min(v, dist[i + W] + 3);
      if (x < W - 1) v = Math.min(v, dist[i + W + 1] + 4);
      if (x > 0) v = Math.min(v, dist[i + W - 1] + 4);
    }
    dist[i] = v;
  }
  const R = Math.max(3, (opts.radius || 16) * s);
  const hgt = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const t = Math.min(dist[i] / 3, R) / R;
    hgt[i] = R * Math.sqrt(1 - (1 - t) * (1 - t));
  }
  const out = ctx.createImageData(W, H);
  const o = out.data;
  const k = opts.strength || 0.5;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const hx = (x < W - 1 ? hgt[i + 1] : hgt[i]) - (x > 0 ? hgt[i - 1] : hgt[i]);
    const hy = (y < H - 1 ? hgt[i + W] : hgt[i]) - (y > 0 ? hgt[i - W] : hgt[i]);
    let nx = -hx * 0.5 * k, ny = hy * 0.5 * k, nz = 1;
    const l = Math.hypot(nx, ny, nz);
    nx /= l; ny /= l; nz /= l;
    o[i * 4] = (nx * 0.5 + 0.5) * 255;
    o[i * 4 + 1] = (ny * 0.5 + 0.5) * 255;
    o[i * 4 + 2] = (nz * 0.5 + 0.5) * 255;
    o[i * 4 + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

// ------------------------------------------------------------ sprite character
const SWAP = { L: 'R', R: 'L', U: 'U', D: 'D' };
const tmpV = new THREE.Vector3();

export class SpriteCharacter {
  // def: { id, name, image, scale (image px per atlas px), frames, anims: {idle,L,D,U,R}: {frames, fps, ax, ay},
  //        pxPerMeter, facing: 'left'|'right'|'front', normal (optional texture) }
  constructor(def) {
    this.id = def.id;
    this.def = def;
    this.root = new THREE.Group();
    this.pivot = new THREE.Group();
    this.root.add(this.pivot);

    const tex = new THREE.CanvasTexture(def.image);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this.texture = tex;
    this.normal = def.normal || makeNormalMap(def.image, { radius: (def.normalRadius || 16) * (def.scale || 1), outlines: true, maxSide: def.normalMaxSide || 1024 });

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(8), 2));
    geo.setIndex([0, 2, 1, 2, 3, 1]);
    this.geo = geo;

    this.material = new THREE.MeshStandardMaterial({
      map: tex, normalMap: this.normal, roughness: 0.82, metalness: 0,
      alphaTest: 0.5, side: THREE.DoubleSide, alphaToCoverage: true,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.pivot.add(this.mesh);

    // Hidden card that only casts the silhouette shadow, turned toward the light.
    this.card = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, colorWrite: false, depthWrite: false }));
    this.card.castShadow = true;
    this.card.receiveShadow = false;
    this.root.add(this.card);

    this.headTop = new THREE.Object3D();
    this.root.add(this.headTop);

    this.sizeMul = def.sizeMul || 1;
    this.flip = false;
    this.anim = 'idle';
    this.frameIdx = 0;
    this.animTime = 0;
    this.state = 'idle';
    this.holdUntil = 0;
    this.hit = 0;
    this.danceMode = false;
    this.lastDir = 'L';
    this.curFrame = -1;
    this.heightM = 1;
    this.play('idle', true);
    this.measure();
  }

  get mPerPx() { return this.sizeMul / this.def.pxPerMeter; }

  measure() {
    const a = this.def.anims.idle;
    const f = this.def.frames[a.frames[0]];
    const px = this.def.contentPx || (a.ay + f.fy);
    this.heightM = px * this.mPerPx;
    this.headTop.position.set(0, this.heightM + 0.12, 0);
  }

  setSize(mul) { this.sizeMul = mul; this.curFrame = -1; this.measure(); }

  // Make the character face screen-left or screen-right (or as drawn).
  face(dir) {
    const f = this.def.facing;
    this.flip = (dir === 'left' && f === 'right') || (dir === 'right' && f === 'left');
    this.curFrame = -1;
  }

  play(name, restart = false) {
    const anims = this.def.anims;
    if (!anims[name] || !anims[name].frames.length) name = 'idle';
    if (!restart && this.anim === name) return;
    this.anim = name;
    this.animTime = 0;
    this.frameIdx = 0;
  }

  sing(dir, dur, now) {
    this.state = 'sing';
    this.holdUntil = now + Math.max(0.22, Math.min(dur, 1.2));
    const d = this.flip ? SWAP[dir] : dir;
    this.play(d, true);
    this.hit = 1;
    this.lastDir = dir;
  }

  beat() {
    if (this.state !== 'sing') this.play('idle', true);
  }

  setFrame(index, animName) {
    const key = `${animName}:${index}:${this.flip}`;
    if (key === this.curFrame) return;
    this.curFrame = key;
    const def = this.def;
    const f = def.frames[index];
    const a = def.anims[animName];
    const s = def.scale || 1;
    const W = def.image.width, H = def.image.height;
    const m = this.mPerPx;
    // Trimmed rect relative to the animation's feet anchor (y down in px).
    const left = (-f.fx - a.ax) * m;
    const right = left + f.dw * m;
    const top = -(-f.fy - a.ay) * m;
    const bottom = top - f.dh * m;
    const L = this.flip ? -left : left, Rr = this.flip ? -right : right;
    const p = this.geo.attributes.position.array;
    p.set([L, top, 0, Rr, top, 0, L, bottom, 0, Rr, bottom, 0]);
    this.geo.attributes.position.needsUpdate = true;
    const u0 = (f.x * s) / W, u1 = ((f.x + f.w) * s) / W;
    const v0 = 1 - (f.y * s) / H, v1 = 1 - ((f.y + f.h) * s) / H; // v0 = top edge
    const uv = this.geo.attributes.uv.array;
    if (!f.rot) {
      uv.set([u0, v0, u1, v0, u0, v1, u1, v1]);
    } else {
      // Stored rotated 90° clockwise: display TL = stored TR, TR = BR, BL = TL, BR = BL.
      uv.set([u1, v0, u1, v1, u0, v0, u0, v1]);
    }
    this.geo.attributes.uv.needsUpdate = true;
    this.geo.computeBoundingSphere();
  }

  // camLocal / lightLocal are in the parent's (stage's) coordinate space.
  update(dt, beat, camLocal, lightLocal) {
    const now = beat.t;
    if (this.state === 'sing' && now > this.holdUntil) {
      this.state = 'idle';
      this.play('idle', true);
    }
    const a = this.def.anims[this.anim] || this.def.anims.idle;
    this.animTime += dt;
    const n = a.frames.length;
    this.frameIdx = Math.min(n - 1, Math.floor(this.animTime * (a.fps || 24)));
    this.setFrame(a.frames[this.frameIdx], this.def.anims[this.anim] ? this.anim : 'idle');

    // Face the camera (upright billboard) and turn the shadow card to the light.
    const r = this.root;
    tmpV.copy(camLocal).sub(r.position);
    this.pivot.rotation.y = Math.atan2(tmpV.x, tmpV.z) - r.rotation.y;
    if (lightLocal) this.card.rotation.y = Math.atan2(lightLocal.x, lightLocal.z) - r.rotation.y;

    // A little squash on each note hit, like a rhythm game sprite.
    this.hit = Math.max(0, this.hit - dt * 8);
    const bop = beat.playing && this.state !== 'sing' ? Math.exp(-beat.phase * 8) * 0.02 : 0;
    this.pivot.scale.set(1 + this.hit * 0.04, 1 - this.hit * 0.05 - bop, 1);
  }

  dispose() {
    this.geo.dispose();
    this.material.dispose();
    this.card.material.dispose();
    this.texture.dispose();
    this.normal.dispose();
  }
}

// Turn an imported Sparrow sheet + mapping into a sprite definition.
export function defFromSparrow({ id, name, image, scale, parsed, mapping, facing, sizeMul, anchors }) {
  const byName = new Map(parsed.animations.map((a) => [a.name, a]));
  const anims = {};
  for (const key of ['idle', 'L', 'D', 'U', 'R']) {
    const a = byName.get(mapping[key]) || byName.get(mapping.idle) || parsed.animations[0];
    const anc = anchors[a.name] || { ax: 0, ay: 0 };
    anims[key] = { frames: a.frames, fps: 24, ax: anc.ax, ay: anc.ay };
  }
  return {
    id, name, image, scale, frames: parsed.frames, anims,
    pxPerMeter: 300, sizeMul: sizeMul || 1, facing: facing || 'right', normalRadius: 18, normalMaxSide: 2048,
  };
}
