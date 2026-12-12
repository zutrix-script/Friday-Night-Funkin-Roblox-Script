// Adobe Animate texture atlases: a folder with Animation.json plus one or
// more spritemap*.json + .png pairs, as written by Animate's "Generate
// texture atlas" and read by FlxAnimate (Psych Engine 0.7+, V-Slice,
// Codename Engine).
//
// An Animate character is made of symbols: nested timelines of transformed
// sprite pieces, with layers and color effects. Each frame an animation
// needs is composited once, at load time, into ordinary texture pages. The
// result is the same frames / images / clips data a Sparrow sheet gives, so
// everything downstream (3D actors, normal maps, shadows, the sheet viewer)
// is shared.
//
// Both JSON flavours are read: the optimized one with short keys (AN, SD,
// TL, L, FR, E, SI, ASI, M3D…) and the one with full key names (ANIMATION,
// SYMBOL_DICTIONARY, TIMELINE, LAYERS, Frames, elements…).
//
// Animations are found the way the engines look them up: a frame label on
// the main timeline (V-Slice, Codename), else a symbol name (Psych's
// addBySymbol), else the whole main timeline for an empty name. Frame
// indices count from the start of that label or symbol.

import { parseJSONLenient } from '../util/json.js';
import { guessAnimations } from './animations.js';
import { decodeImage, drawFrame, frameToCanvas, make2D } from './images.js';

/**
 * @typedef {{kind:'sprite', name:string, m:number[]}} SpriteElement
 * @typedef {{kind:'symbol', name:string, m:number[], type:'graphic'|'movieclip'|'button', ff:number, loop:'loop'|'playonce'|'single', ct:number[]|null}} SymbolElement
 * @typedef {{start:number, dur:number, elements:(SpriteElement|SymbolElement)[]}} Keyframe
 * @typedef {{name:string, mask:boolean, frames:Keyframe[]}} AnimLayer
 * @typedef {{name:string, layers:AnimLayer[], length:number, labels:{name:string,start:number,dur:number}[]}} Timeline
 * @typedef {{name:string, main:Timeline, symbols:Map<string,Timeline>, fps:number}} AnimateAtlas
 * @typedef {{s:number, m:number[], ct:number[]|null}} DrawOp  one sprite piece, its matrix and color transform
 */

/** a, b, c, d, tx, ty: x' = a·x + c·y + tx, y' = b·x + d·y + ty */
export const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);

const pick = (o, ...keys) => {
  if (!o || typeof o !== 'object') return undefined;
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};
const num = (v, d = 0) => {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : d;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The 2D part of an element's Matrix3D (or 2D matrix). */
export function readMatrix(el) {
  const m3 = pick(el, 'M3D', 'Matrix3D');
  if (Array.isArray(m3) && m3.length >= 14) return [num(m3[0], 1), num(m3[1]), num(m3[4]), num(m3[5], 1), num(m3[12]), num(m3[13])];
  if (m3 && typeof m3 === 'object') return [num(m3.m00, 1), num(m3.m01), num(m3.m10), num(m3.m11, 1), num(m3.m30), num(m3.m31)];
  const mx = pick(el, 'MX', 'Matrix');
  if (Array.isArray(mx) && mx.length >= 6) return [num(mx[0], 1), num(mx[1]), num(mx[2]), num(mx[3], 1), num(mx[4]), num(mx[5])];
  if (mx && typeof mx === 'object') return [num(mx.a, 1), num(mx.b), num(mx.c), num(mx.d, 1), num(mx.tx), num(mx.ty)];
  return IDENTITY;
}

/** parent ∘ child: child space -> parent's parent space. */
export function mulMatrix(p, c) {
  return [
    p[0] * c[0] + p[2] * c[1],
    p[1] * c[0] + p[3] * c[1],
    p[0] * c[2] + p[2] * c[3],
    p[1] * c[2] + p[3] * c[3],
    p[0] * c[4] + p[2] * c[5] + p[4],
    p[1] * c[4] + p[3] * c[5] + p[5],
  ];
}

function parseHex(v) {
  if (typeof v === 'number') return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  const m = String(v || '').trim().match(/^(?:#|0x)?([0-9a-f]{6})/i);
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const isIdentityColor = (ct) => ct[0] === 1 && ct[1] === 1 && ct[2] === 1 && ct[3] === 1 && !ct[4] && !ct[5] && !ct[6] && !ct[7];

/**
 * An element's color effect as a Flash color transform
 * [rMul, gMul, bMul, aMul, rOff, gOff, bOff, aOff] (offsets 0..255), or null.
 */
export function readColor(c) {
  if (!c || typeof c !== 'object') return null;
  const k = {};
  for (const [key, v] of Object.entries(c)) k[key.toLowerCase()] = v;
  const get = (...names) => {
    for (const n of names) if (k[n] !== undefined) return num(k[n], NaN);
    return NaN;
  };
  const mode = String(k.m ?? k.mode ?? '').toLowerCase();
  let ct;
  if (mode === 'ca' || mode === 'alpha') {
    const a = get('am', 'alphamultiplier');
    ct = [1, 1, 1, Number.isFinite(a) ? clamp(a, 0, 1) : 1, 0, 0, 0, 0];
  } else if (mode === 'cbrt' || mode === 'brightness') {
    const b = clamp(get('brt', 'brightness') || 0, -1, 1);
    ct = b < 0 ? [1 + b, 1 + b, 1 + b, 1, 0, 0, 0, 0] : [1 - b, 1 - b, 1 - b, 1, 255 * b, 255 * b, 255 * b, 0];
  } else if (mode === 't' || mode === 'tint') {
    const tm = clamp(get('tm', 'tintmultiplier') || 0, 0, 1);
    const [r, g, b] = parseHex(k.tc ?? k.tintcolor);
    ct = [1 - tm, 1 - tm, 1 - tm, 1, r * tm, g * tm, b * tm, 0];
  } else if (mode === 'ad' || mode === 'advanced') {
    ct = [get('rm', 'redmultiplier'), get('gm', 'greenmultiplier'), get('bm', 'bluemultiplier'), get('am', 'alphamultiplier'),
      get('ro', 'redoffset'), get('go', 'greenoffset'), get('bo', 'blueoffset'), get('ao', 'alphaoffset')]
      .map((v, i) => (Number.isFinite(v) ? v : i < 4 ? 1 : 0));
  } else {
    return null;
  }
  return isIdentityColor(ct) ? null : ct;
}

/** The child's color transform, then the parent's. */
export function composeColor(parent, child) {
  if (!child) return parent;
  if (!parent) return child;
  return [
    child[0] * parent[0], child[1] * parent[1], child[2] * parent[2], child[3] * parent[3],
    child[4] * parent[0] + parent[4], child[5] * parent[1] + parent[5], child[6] * parent[2] + parent[6], child[7] * parent[3] + parent[7],
  ];
}

function normElement(e) {
  const si = pick(e, 'SI', 'SYMBOL_Instance');
  if (si) {
    const st = String(pick(si, 'ST', 'symbolType') ?? 'G').toLowerCase();
    const type = st === 'mc' || st.startsWith('movie') ? 'movieclip' : st === 'b' || st.startsWith('button') ? 'button' : 'graphic';
    const lp = String(pick(si, 'LP', 'loop') ?? 'LP').toLowerCase().replace(/[\s_]/g, '');
    const loop = lp === 'po' || lp === 'playonce' ? 'playonce' : lp === 'sf' || lp === 'singleframe' ? 'single' : 'loop';
    return {
      kind: 'symbol',
      name: String(pick(si, 'SN', 'SYMBOL_name') ?? ''),
      m: readMatrix(si),
      type,
      ff: Math.max(0, Math.floor(num(pick(si, 'FF', 'firstFrame')))),
      loop,
      ct: readColor(pick(si, 'C', 'color')),
    };
  }
  const asi = pick(e, 'ASI', 'ATLAS_SPRITE_instance');
  if (asi) return { kind: 'sprite', name: String(pick(asi, 'N', 'name') ?? ''), m: readMatrix(asi) };
  return null;
}

function normTimeline(tl, name) {
  const layers = [];
  const labels = [];
  let length = 0;
  for (const L of pick(tl, 'L', 'LAYERS') || []) {
    const type = String(pick(L, 'LT', 'Layer_type') ?? '').toLowerCase();
    const frames = [];
    for (const F of pick(L, 'FR', 'Frames') || []) {
      const start = Math.max(0, Math.floor(num(pick(F, 'I', 'index'))));
      const dur = Math.max(1, Math.floor(num(pick(F, 'DU', 'duration'), 1)));
      const elements = [];
      for (const e of pick(F, 'E', 'elements') || []) {
        const el = normElement(e);
        if (el) elements.push(el);
      }
      frames.push({ start, dur, elements });
      const label = pick(F, 'N', 'name');
      if (label !== undefined && String(label) !== '' && !labels.some((l) => l.name === String(label))) {
        labels.push({ name: String(label), start, dur });
      }
      length = Math.max(length, start + dur);
    }
    frames.sort((a, b) => a.start - b.start);
    layers.push({
      name: String(pick(L, 'LN', 'Layer_name') ?? ''),
      // mask layers only clip what is under them: not drawn themselves
      mask: type === 'clp' || type === 'clipper' || type === 'mask',
      frames,
    });
  }
  labels.sort((a, b) => a.start - b.start);
  return { name, layers, length, labels };
}

/**
 * Read Animation.json (either flavour).
 * @returns {AnimateAtlas}
 */
export function parseAnimation(src) {
  const j = typeof src === 'string' ? parseJSONLenient(src) : src;
  const an = pick(j, 'AN', 'ANIMATION');
  if (!an) throw new Error('This is not an Adobe Animate Animation.json (no "AN" or "ANIMATION" section).');
  const tl = pick(an, 'TL', 'TIMELINE');
  if (!tl) throw new Error('Animation.json has no timeline.');
  const name = String(pick(an, 'SN', 'SYMBOL_name') ?? pick(an, 'N', 'name') ?? '');
  const symbols = new Map();
  const sd = pick(j, 'SD', 'SYMBOL_DICTIONARY');
  for (const S of pick(sd, 'S', 'Symbols') || []) {
    const sn = String(pick(S, 'SN', 'SYMBOL_name') ?? '');
    const stl = pick(S, 'TL', 'TIMELINE');
    if (sn && stl && !symbols.has(sn)) symbols.set(sn, normTimeline(stl, sn));
  }
  const md = pick(j, 'MD', 'metadata');
  return { name, main: normTimeline(tl, name), symbols, fps: num(pick(md, 'FRT', 'framerate'), 24) || 24 };
}

/**
 * Read a spritemap*.json. Regions follow Flixel's rotated-frame convention
 * (like Sparrow), and `resolution` < 1 means the pieces were exported
 * smaller than the symbols they belong to.
 * @returns {{sprites: (import('./atlas.js').AtlasFrame & {dw:number, dh:number})[], resolution:number, image:string}}
 */
export function parseSpritemap(src, tex = 0) {
  const j = typeof src === 'string' ? parseJSONLenient(src) : src;
  const list = pick(pick(j, 'ATLAS', 'atlas'), 'SPRITES', 'sprites');
  if (!Array.isArray(list)) throw new Error('This is not an Adobe Animate spritemap (no "ATLAS.SPRITES" list).');
  const resolution = num(j?.meta?.resolution, 1) > 0 ? num(j?.meta?.resolution, 1) : 1;
  const sprites = list.map((it) => {
    const s = it.SPRITE || it;
    const w = num(s.w);
    const h = num(s.h);
    const rotated = s.rotated === true || String(s.rotated).toLowerCase() === 'true';
    const cw = rotated ? h : w;
    const ch = rotated ? w : h;
    return {
      name: String(s.name ?? ''), tex, x: num(s.x), y: num(s.y), w, h, rotated,
      ox: 0, oy: 0, cw, ch, sw: cw, sh: ch, flipX: false, flipY: false,
      dw: cw / resolution, dh: ch / resolution,
    };
  });
  return { sprites, resolution, image: String(j?.meta?.image || '') };
}

/**
 * Where an animation's frames come from.
 * @returns {{tl: Timeline, start:number, length:number, kind:'label'|'symbol'|'timeline'}|null}
 */
export function findSource(atlas, prefix) {
  const p = String(prefix ?? '');
  const main = atlas.main;
  const whole = (tl, kind) => (tl.length ? { tl, start: 0, length: tl.length, kind } : null);
  if (!p) return whole(main, 'timeline');
  const lower = p.toLowerCase();
  const byLabel = (tl) => tl.labels.find((l) => l.name === p) || tl.labels.find((l) => l.name.toLowerCase() === lower);
  const asLabel = (tl, l) => ({ tl, start: l.start, length: Math.max(1, Math.min(l.dur, tl.length - l.start)), kind: 'label' });
  let l = byLabel(main);
  if (l) return asLabel(main, l);
  if (main.name && (main.name === p || main.name.toLowerCase() === lower) && !atlas.symbols.has(p)) return whole(main, 'timeline');
  const names = [...atlas.symbols.keys()];
  const base = (n) => n.split('/').pop();
  const hit = names.find((n) => n === p)
    ?? names.find((n) => base(n) === p)
    ?? names.find((n) => n.startsWith(p))
    ?? names.find((n) => n.toLowerCase() === lower || base(n).toLowerCase() === lower)
    ?? names.find((n) => n.toLowerCase().startsWith(lower));
  if (hit !== undefined) {
    const s = whole(atlas.symbols.get(hit), 'symbol');
    if (s) return s;
  }
  for (const tl of atlas.symbols.values()) {
    l = byLabel(tl);
    if (l) return asLabel(tl, l);
  }
  return null;
}

/** Timeline frame numbers of a clip (indices are offsets into the source; missing ones are skipped, like Flixel). */
export function clipFrames(src, indices) {
  const out = [];
  if (indices && indices.length) {
    for (const i of indices) if (i >= 0 && i < src.length) out.push(src.start + i);
  } else {
    for (let i = 0; i < src.length; i++) out.push(src.start + i);
  }
  return out;
}

function keyframeAt(frames, f) {
  let lo = 0;
  let hi = frames.length - 1;
  let hit = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].start <= f) { hit = frames[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return hit && f < hit.start + hit.dur ? hit : null;
}

/** The frame a symbol instance shows when its parent is `offset` frames into the keyframe. */
export function symbolFrame(el, offset, length) {
  if (length <= 0) return 0;
  if (el.type === 'button') return 0; // the "up" state
  if (el.loop === 'single') return Math.min(el.ff, length - 1);
  if (el.loop === 'playonce') return Math.min(el.ff + offset, length - 1);
  return (el.ff + offset) % length; // loop (movie clips loop on their own too)
}

/**
 * Flatten one frame of a timeline into sprite draws, bottom first.
 * @param {AnimateAtlas} atlas
 * @param {Timeline} tl
 * @param {number} frame
 * @param {Map<string, number>} spriteIndex  sprite name -> index
 * @returns {DrawOp[]}
 */
export function displayList(atlas, tl, frame, spriteIndex) {
  const ops = [];
  const walk = (t, f, m, ct, depth) => {
    if (depth > 32) return;
    // layers are listed top first
    for (let li = t.layers.length - 1; li >= 0; li--) {
      const layer = t.layers[li];
      if (layer.mask) continue;
      const kf = keyframeAt(layer.frames, f);
      if (!kf) continue;
      for (const el of kf.elements) {
        const mm = mulMatrix(m, el.m);
        if (el.kind === 'sprite') {
          const s = spriteIndex.get(el.name);
          if (s !== undefined) ops.push({ s, m: mm, ct });
          continue;
        }
        const sym = atlas.symbols.get(el.name);
        if (!sym || !sym.length) continue;
        const cct = composeColor(ct, el.ct);
        if (cct && cct[3] <= 0.002 && cct[7] <= 0) continue; // fully transparent
        walk(sym, symbolFrame(el, f - kf.start, sym.length), mm, cct, depth + 1);
      }
    }
  };
  walk(tl, frame, IDENTITY, null, 0);
  return ops;
}

/** Bounds of the draws in atlas units, or null when nothing is drawn. */
export function opsBounds(ops, sprites) {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const op of ops) {
    const sp = sprites[op.s];
    const [a, b, c, d, tx, ty] = op.m;
    for (const [u, v] of [[0, 0], [sp.dw, 0], [0, sp.dh], [sp.dw, sp.dh]]) {
      const x = a * u + c * v + tx;
      const y = b * u + d * v + ty;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}

const r3 = (v) => Math.round(v * 1000) / 1000;

/** Identical draws give identical keys (held frames bake once). */
export function opsKey(ops) {
  return ops.map((o) => `${o.s}:${o.m.map(r3).join(',')}${o.ct ? `:${o.ct.map(r3).join(',')}` : ''}`).join('|');
}

/**
 * Choose the bake scale (pixels per atlas unit) and shelf-pack the frame
 * rectangles into texture pages.
 * @param {{x0:number,y0:number,x1:number,y1:number}[]} boxes  in atlas units
 * @param {{maxScale:number, budget:number, pageSize:number, pad?:number}} o
 */
export function planBake(boxes, o) {
  const pad = o.pad ?? 2;
  let area = 0;
  let maxDim = 1;
  for (const b of boxes) {
    const w = b.x1 - b.x0;
    const hgt = b.y1 - b.y0;
    area += w * hgt;
    maxDim = Math.max(maxDim, w, hgt);
  }
  let scale = Math.min(o.maxScale, Math.sqrt(o.budget / Math.max(1, area)), (o.pageSize - pad * 2 - 2) / maxDim);
  scale = Math.max(0.02, scale);
  const rects = boxes.map((b, i) => {
    const px0 = Math.floor(b.x0 * scale);
    const py0 = Math.floor(b.y0 * scale);
    return { i, px0, py0, pw: Math.max(1, Math.ceil(b.x1 * scale) - px0), ph: Math.max(1, Math.ceil(b.y1 * scale) - py0), page: 0, x: 0, y: 0 };
  });
  const pages = [];
  let page = null;
  const newPage = () => { page = { w: 0, h: 0, x: 0, shelfY: 0, shelfH: 0 }; pages.push(page); };
  newPage();
  for (const r of [...rects].sort((a, b) => b.ph - a.ph || b.pw - a.pw)) {
    const rw = r.pw + pad * 2;
    const rh = r.ph + pad * 2;
    if (page.x + rw > o.pageSize) { page.shelfY += page.shelfH; page.shelfH = 0; page.x = 0; }
    if (page.shelfY + rh > o.pageSize) newPage();
    r.page = pages.length - 1;
    r.x = page.x + pad;
    r.y = page.shelfY + pad;
    page.x += rw;
    page.shelfH = Math.max(page.shelfH, rh);
    page.w = Math.max(page.w, page.x);
    page.h = Math.max(page.h, page.shelfY + page.shelfH);
  }
  return { scale, pad, rects, pages: pages.map((p) => ({ w: Math.max(1, p.w), h: Math.max(1, p.h) })) };
}

/**
 * Guess the standard animations from frame labels (or symbol names) when
 * there is no character file.
 */
export function guessAtlasAnimations(atlas) {
  const fromNames = (names) => guessAnimations(names.map((n) => ({ name: `${n} 0000` })))
    .map((a) => ({ ...a, prefix: a.prefix.endsWith(' ') ? a.prefix.slice(0, -1) : a.prefix, indices: null }));
  const labels = atlas.main.labels.map((l) => l.name);
  if (labels.length) return fromNames(labels);
  // symbols are mostly body parts: keep only names that look like animations
  const anims = fromNames([...atlas.symbols.keys()]).filter((a) => /idle|dance|stand|bop|sing|note|pose|hey|cheer|\b(left|down|up|right)\b/i.test(a.prefix));
  if (!anims.some((a) => a.name === 'idle' || a.name === 'danceLeft')) {
    anims.unshift({ name: 'idle', prefix: '', indices: null, fps: 24, loop: false, offset: [0, 0], atlas: null, flipX: false, flipY: false });
  }
  return anims;
}

/**
 * Read an atlas folder: the animation data, the sprite pieces and their
 * images (decoded no larger than maxTextureSize).
 * @param {import('../vfs/vfs.js').VFS} vfs
 */
export async function readAnimateAtlas(vfs, dir, maxTextureSize = 4096) {
  const files = vfs.listFiles(dir);
  const animFile = files.find((f) => f.name.toLowerCase() === 'animation.json');
  if (!animFile) throw new Error(`There is no Animation.json in ${dir}.`);
  const atlas = parseAnimation(await vfs.text(animFile.path));
  const maps = files.filter((f) => /^spritemap\d*\.json$/i.test(f.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!maps.length) throw new Error('There is no spritemap .json file next to Animation.json.');
  const sprites = [];
  const spriteIndex = new Map();
  const images = [];
  try {
    for (const f of maps) {
      const sm = parseSpritemap(await vfs.text(f.path), images.length);
      const stem = f.name.replace(/\.json$/i, '').toLowerCase();
      const want = sm.image.split('/').pop().toLowerCase();
      const imgFile = (want && files.find((x) => x.name.toLowerCase() === want))
        || files.find((x) => [`${stem}.png`, `${stem}.webp`].includes(x.name.toLowerCase()));
      if (!imgFile) throw new Error(`${f.name} needs ${sm.image || `${stem}.png`}, which is missing.`);
      const img = await decodeImage(await vfs.blob(imgFile.path), maxTextureSize, imgFile.name);
      const k = img.width / img.origWidth;
      images.push({ ...img, k, path: imgFile.path });
      for (const sp of sm.sprites) {
        sp.density = k * sm.resolution; // bitmap pixels per atlas unit
        if (!spriteIndex.has(sp.name)) spriteIndex.set(sp.name, sprites.length);
        sprites.push(sp);
      }
    }
  } catch (err) {
    for (const i of images) i.bitmap.close();
    throw err;
  }
  return { atlas, sprites, spriteIndex, images, path: animFile.path, dir };
}

export function releaseAtlasImages(src) {
  for (const i of src.images) { try { i.bitmap.close(); } catch (_) { /* ignore */ } }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A sprite piece with a color transform applied (upright, at its own size). */
function tintedPiece(img, sp, ct) {
  const c = frameToCanvas(img.bitmap, sp, img.k);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.setTransform(1, 0, 0, 1, 0, 0); // frameToCanvas leaves its own transform set
  const [rm, gm, bm, am, ro, go, bo, ao] = ct;
  if (Math.abs(rm - gm) < 1e-3 && Math.abs(rm - bm) < 1e-3 && rm < 0.9999 && !ao) {
    // c·m + o == mix(c, o / (1 - m), 1 - m): a tint, done with one fill
    const tc = [ro, go, bo].map((o) => o / (1 - rm));
    if (tc.every((v) => v >= -0.5 && v <= 255.5)) {
      g.globalCompositeOperation = 'source-atop';
      g.globalAlpha = 1 - rm;
      g.fillStyle = `rgb(${tc.map((v) => Math.round(clamp(v, 0, 255))).join(',')})`;
      g.fillRect(0, 0, c.width, c.height);
      return c;
    }
  }
  const id = g.getImageData(0, 0, c.width, c.height);
  const p = id.data; // Uint8ClampedArray clamps for us
  for (let i = 0; i < p.length; i += 4) {
    p[i] = p[i] * rm + ro;
    p[i + 1] = p[i + 1] * gm + go;
    p[i + 2] = p[i + 2] * bm + bo;
    if (ao) p[i + 3] = p[i + 3] * am + ao;
  }
  g.putImageData(id, 0, 0);
  return c;
}

function drawOp(g, op, sprites, images, tints) {
  const sp = sprites[op.s];
  const img = images[sp.tex];
  if (!img) return;
  const ct = op.ct;
  g.save();
  g.transform(op.m[0], op.m[1], op.m[2], op.m[3], op.m[4], op.m[5]);
  if (ct && !ct[7]) g.globalAlpha = clamp(ct[3], 0, 1);
  const plain = !ct || (ct[0] === 1 && ct[1] === 1 && ct[2] === 1 && !ct[4] && !ct[5] && !ct[6] && !ct[7]);
  if (plain) {
    drawFrame(g, img, sp, 0, 0, sp.dw, sp.dh);
  } else {
    const key = `${op.s}|${ct.join(',')}`;
    let t = tints.get(key);
    if (!t) { t = tintedPiece(img, sp, ct); tints.set(key, t); }
    g.drawImage(t, 0, 0, sp.dw, sp.dh);
  }
  g.restore();
}

function defaultBudget() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const mobile = !!nav && (nav.userAgentData?.mobile || /Android|iPhone|iPad|Mobile/i.test(nav.userAgent || ''));
  return mobile ? 20e6 : 48e6;
}

/**
 * Composite the frames of the given animations into texture pages.
 * @param {Awaited<ReturnType<typeof readAnimateAtlas>>} src
 * @param {{name:string, prefix:string, indices:number[]|null, fps:number, loop:boolean, offset:number[], flipX?:boolean, flipY?:boolean}[]} animations
 * @param {{budget?:number, pageSize?:number, smooth?:boolean}} [opts]
 */
export async function bakeAnimate(src, animations, opts = {}) {
  const { atlas, sprites, spriteIndex } = src;
  const clips = new Map();
  const missing = [];
  const perTimeline = new Map(); // timeline -> frame -> bake index
  const byKey = new Map();
  const bakes = [];
  const bakeOf = (tl, f, name) => {
    let m = perTimeline.get(tl);
    if (!m) { m = new Map(); perTimeline.set(tl, m); }
    let idx = m.get(f);
    if (idx !== undefined) return idx;
    const ops = displayList(atlas, tl, f, spriteIndex);
    const key = opsKey(ops);
    idx = byKey.get(key);
    if (idx === undefined) {
      idx = bakes.length;
      bakes.push({ ops, box: opsBounds(ops, sprites) || { x0: 0, y0: 0, x1: 1, y1: 1 }, name });
      byKey.set(key, idx);
    }
    m.set(f, idx);
    return idx;
  };
  for (const a of animations) {
    const s = findSource(atlas, a.prefix);
    const list = s ? clipFrames(s, a.indices) : [];
    if (!list.length) { missing.push(`${a.name} ("${a.prefix}")`); continue; }
    const label = a.prefix || a.name;
    const frames = list.map((f, i) => bakeOf(s.tl, f, `${label}${String(i).padStart(4, '0')}`));
    clips.set(a.name, { name: a.name, frames, fps: a.fps > 0 ? a.fps : 24, loop: !!a.loop, offset: a.offset || [0, 0], flipX: !!a.flipX, flipY: !!a.flipY });
  }
  if (!bakes.length) return { frames: [], images: [], clips, missing, scale: 1, maxScale: 1 };

  // no sharper than the source pieces
  let maxScale = 0;
  for (const b of bakes) for (const op of b.ops) maxScale = Math.max(maxScale, sprites[op.s].density || 1);
  maxScale = clamp(maxScale || 1, 0.05, 2);
  const pageSize = Math.max(256, Math.min(opts.pageSize || 4096, 4096));
  const plan = planBake(bakes.map((b) => b.box), { maxScale, budget: opts.budget || defaultBudget(), pageSize });
  const s = plan.scale;

  let ux0 = Infinity; let uy0 = Infinity; let ux1 = -Infinity; let uy1 = -Infinity;
  for (const r of plan.rects) {
    ux0 = Math.min(ux0, r.px0); uy0 = Math.min(uy0, r.py0);
    ux1 = Math.max(ux1, r.px0 + r.pw); uy1 = Math.max(uy1, r.py0 + r.ph);
  }
  // every frame shares one untrimmed frame: the union of all of them, so
  // the pieces keep their positions relative to each other
  const sw = (ux1 - ux0) / s;
  const sh = (uy1 - uy0) / s;
  const frames = plan.rects.map((r) => ({
    name: bakes[r.i].name, tex: r.page,
    x: r.x / s, y: r.y / s, w: r.pw / s, h: r.ph / s, rotated: false,
    ox: (r.px0 - ux0) / s, oy: (r.py0 - uy0) / s, cw: r.pw / s, ch: r.ph / s, sw, sh,
    flipX: false, flipY: false,
  }));

  const canvases = plan.pages.map((p) => make2D(p.w, p.h));
  const ctxs = canvases.map((c) => {
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = opts.smooth !== false;
    g.imageSmoothingQuality = 'high';
    return g;
  });
  const tints = new Map();
  let n = 0;
  for (const r of plan.rects) {
    const g = ctxs[r.page];
    g.setTransform(s, 0, 0, s, r.x - r.px0, r.y - r.py0);
    for (const op of bakes[r.i].ops) drawOp(g, op, sprites, src.images, tints);
    if (++n % 24 === 0) await tick(); // keep the page responsive
  }
  const images = [];
  try {
    for (let i = 0; i < canvases.length; i++) {
      const c = canvases[i];
      const bitmap = await createImageBitmap(c, { premultiplyAlpha: 'premultiply' });
      c.width = 1; c.height = 1; // free the canvas memory now
      images.push({ bitmap, width: bitmap.width, height: bitmap.height, origWidth: bitmap.width / s, origHeight: bitmap.height / s, k: s, path: `${src.path}#${i + 1}` });
    }
  } catch (err) {
    for (const im of images) im.bitmap.close();
    throw err;
  }
  return { frames, images, clips, missing, scale: s, maxScale };
}

/**
 * Load an Animate atlas folder as a character's frames, images and clips.
 * With `allLabels`, every frame label also becomes a clip (marked raw), for
 * the sheet viewer.
 * @param {import('../vfs/vfs.js').VFS} vfs
 * @param {object} def  CharacterDef (its animations are guessed when it has none)
 * @param {{maxTextureSize?:number, budget?:number, allLabels?:boolean}} [opts]
 */
export async function loadAnimateCharacter(vfs, def, dir, opts = {}) {
  const src = await readAnimateAtlas(vfs, dir, opts.maxTextureSize || 4096);
  try {
    let guessed = false;
    if (def.autoMap || !def.animations.length) {
      def.animations = guessAtlasAnimations(src.atlas);
      guessed = true;
    }
    const anims = [...def.animations];
    const extra = new Set();
    if (opts.allLabels) {
      const taken = new Set(anims.flatMap((a) => [a.name.toLowerCase(), String(a.prefix).toLowerCase()]));
      for (const l of src.atlas.main.labels) {
        if (taken.has(l.name.toLowerCase())) continue;
        taken.add(l.name.toLowerCase());
        extra.add(l.name);
        anims.push({ name: l.name, prefix: l.name, indices: null, fps: src.atlas.fps, loop: true, offset: [0, 0], atlas: null, flipX: false, flipY: false });
      }
    }
    const out = await bakeAnimate(src, anims, { budget: opts.budget, pageSize: opts.maxTextureSize, smooth: def.antialiasing !== false });
    for (const name of extra) { const c = out.clips.get(name); if (c) c.raw = true; }
    const warnings = [];
    if (out.images.length && out.scale < out.maxScale * 0.98) {
      warnings.push(`The Animate atlas frames of "${def.name}" were drawn at ${Math.round((out.scale / out.maxScale) * 100)}% size to fit this device's memory.`);
    }
    return { ...out, guessed, warnings, labels: src.atlas.main.labels.map((l) => l.name), symbolCount: src.atlas.symbols.size, spritemaps: src.images.map((i) => ({ path: i.path, width: i.origWidth, height: i.origHeight })) };
  } finally {
    releaseAtlasImages(src);
  }
}

/** A small poster (first idle frame) for the sheet list. */
export async function loadAnimatePoster(vfs, dir, maxTextureSize = 1024) {
  const src = await readAnimateAtlas(vfs, dir, maxTextureSize);
  try {
    const guess = guessAtlasAnimations(src.atlas);
    const idle = guess.find((a) => a.name === 'idle' || a.name === 'danceLeft') || { name: 'idle', prefix: '', indices: null };
    let out = await bakeAnimate(src, [{ ...idle, indices: [0] }], { budget: 0.5e6, pageSize: 1024 });
    if (!out.frames.length) out = await bakeAnimate(src, [{ name: 'idle', prefix: '', indices: [0], fps: 24, loop: false, offset: [0, 0] }], { budget: 0.5e6, pageSize: 1024 });
    const labels = src.atlas.main.labels.length;
    return { frame: out.frames[0] || null, image: out.images[0] || null, labels, symbols: src.atlas.symbols.size, width: src.images[0]?.origWidth || 0, height: src.images[0]?.origHeight || 0 };
  } finally {
    releaseAtlasImages(src);
  }
}
