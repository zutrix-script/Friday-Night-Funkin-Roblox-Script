// Texture atlas parsing: Sparrow v2 XML (Adobe Animate / FNF standard),
// Sparrow-style packer TXT ("name = x y w h"), and TexturePacker / Aseprite
// JSON (hash or array). Frames follow HaxeFlixel's semantics.

import { parseXML, findAll, attr } from '../util/xml.js';
import { parseJSONLenient } from '../util/json.js';

/**
 * @typedef {Object} AtlasFrame
 * @property {string} name
 * @property {number} tex      index of the texture (multi-atlas characters)
 * @property {number} x        region in the atlas image (pixels, as stored)
 * @property {number} y
 * @property {number} w
 * @property {number} h
 * @property {boolean} rotated stored rotated 90° clockwise in the atlas
 * @property {number} ox       content offset inside the untrimmed frame
 * @property {number} oy
 * @property {number} cw       content size as displayed
 * @property {number} ch
 * @property {number} sw       untrimmed ("source") frame size
 * @property {number} sh
 * @property {boolean} flipX
 * @property {boolean} flipY
 */

const num = (v, d = 0) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : d;
};

/** @returns {{frames: AtlasFrame[], imagePath: string}} */
export function parseSparrow(text, tex = 0) {
  const root = parseXML(text);
  const subs = findAll(root, 'SubTexture');
  if (!subs.length) throw new Error('No <SubTexture> frames in this XML. Is it a Sparrow atlas?');
  const atlas = findAll(root, 'TextureAtlas')[0];
  const frames = subs.map((s) => {
    const w = num(attr(s, 'width'));
    const h = num(attr(s, 'height'));
    const rotated = String(attr(s, 'rotated', 'false')).toLowerCase() === 'true';
    const cw = rotated ? h : w;
    const ch = rotated ? w : h;
    const hasFrame = attr(s, 'frameX') !== undefined;
    let sw = hasFrame ? num(attr(s, 'frameWidth'), cw) : cw;
    let sh = hasFrame ? num(attr(s, 'frameHeight'), ch) : ch;
    if (sw <= 0) sw = cw;
    if (sh <= 0) sh = ch;
    return {
      name: attr(s, 'name', ''),
      tex,
      x: num(attr(s, 'x')),
      y: num(attr(s, 'y')),
      w,
      h,
      rotated,
      ox: hasFrame ? -num(attr(s, 'frameX')) : 0,
      oy: hasFrame ? -num(attr(s, 'frameY')) : 0,
      cw,
      ch,
      sw,
      sh,
      flipX: String(attr(s, 'flipX', 'false')).toLowerCase() === 'true',
      flipY: String(attr(s, 'flipY', 'false')).toLowerCase() === 'true',
    };
  });
  return { frames, imagePath: atlas ? attr(atlas, 'imagePath', '') : '' };
}

/** Spritesheet packer: "name = x y w h" per line (used by pixel characters). */
export function parsePacker(text, tex = 0) {
  const frames = [];
  for (const line of String(text).split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const name = line.slice(0, eq).trim();
    const nums = line.slice(eq + 1).trim().split(/\s+/).map(Number);
    if (nums.length < 4 || nums.some((n) => !Number.isFinite(n))) continue;
    const [x, y, w, h] = nums;
    frames.push({ name, tex, x, y, w, h, rotated: false, ox: 0, oy: 0, cw: w, ch: h, sw: w, sh: h, flipX: false, flipY: false });
  }
  if (!frames.length) throw new Error('No frames in this packer .txt file.');
  return { frames, imagePath: '' };
}

/** TexturePacker JSON (hash/array) and Aseprite exports. */
export function parseJsonAtlas(textOrObj, tex = 0) {
  const j = typeof textOrObj === 'string' ? parseJSONLenient(textOrObj) : textOrObj;
  const list = [];
  if (Array.isArray(j?.frames)) {
    for (const f of j.frames) list.push([f.filename ?? f.name ?? '', f]);
  } else if (j?.frames && typeof j.frames === 'object') {
    for (const [k, f] of Object.entries(j.frames)) list.push([k, f]);
  } else {
    throw new Error('Not a TexturePacker/Aseprite JSON atlas (no "frames").');
  }
  const frames = list.map(([name, f]) => {
    const fr = f.frame || {};
    const rotated = !!f.rotated;
    const cw = num(fr.w);
    const ch = num(fr.h);
    // in TexturePacker JSON the frame size is the unrotated size
    const w = rotated ? ch : cw;
    const h = rotated ? cw : ch;
    const sss = f.spriteSourceSize || { x: 0, y: 0 };
    const ss = f.sourceSize || { w: cw, h: ch };
    return {
      name: String(name), tex, x: num(fr.x), y: num(fr.y), w, h, rotated,
      ox: num(sss.x), oy: num(sss.y), cw, ch, sw: num(ss.w, cw) || cw, sh: num(ss.h, ch) || ch,
      flipX: false, flipY: false,
    };
  });
  return { frames, imagePath: j?.meta?.image || '' };
}

/**
 * Texture coordinates (in atlas pixels) of a frame's 4 display corners:
 * [topLeft, topRight, bottomLeft, bottomRight], each [px, py].
 * Handles 90° rotated regions and per-frame flips.
 */
export function frameCorners(f) {
  const corner = (u, v) => {
    if (f.flipX) u = 1 - u;
    if (f.flipY) v = 1 - v;
    if (f.rotated) return [f.x + (1 - v) * f.w, f.y + u * f.h];
    return [f.x + u * f.w, f.y + v * f.h];
  };
  return [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1)];
}
