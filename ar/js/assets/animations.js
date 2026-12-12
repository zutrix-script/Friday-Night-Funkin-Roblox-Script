// Animation clips and frame placement, matching HaxeFlixel so characters
// animate exactly as they do in the engines:
//  - addByPrefix: frames whose name starts with the prefix, sorted by the
//    number after the prefix
//  - addByIndices: frames "<prefix><n><postfix>" picked by n
//  - per-animation offsets, sprite scale around the first frame's center,
//    flipX within each frame, Psych (unscaled) vs V-Slice/Codename (scaled)
//    offsets.

/**
 * @typedef {import('./atlas.js').AtlasFrame} AtlasFrame
 * @typedef {{ name:string, frames:number[], fps:number, loop:boolean, offset:[number,number], flipX:boolean, flipY:boolean }} Clip
 */

/** Character pixels per meter in the world (FNF characters are ~300-450 px tall). */
export const PIXELS_PER_METER = 340;

const numAfter = (name, prefixLen, postfixLen) => {
  const mid = name.substring(prefixLen, name.length - postfixLen);
  const m = mid.match(/^\s*(-?\d+)/);
  return m ? parseInt(m[1], 10) : NaN;
};

/** Flixel FlxAnimationController.addByPrefix frame selection. */
export function framesByPrefix(frames, prefix, onlyTex = null) {
  const hits = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (onlyTex !== null && f.tex !== onlyTex) continue;
    if (f.name.startsWith(prefix)) hits.push(i);
  }
  if (!hits.length) return hits;
  const first = frames[hits[0]].name;
  const dot = first.indexOf('.', prefix.length);
  const postLen = dot < 0 ? 0 : first.length - dot;
  const keyed = hits.map((i, order) => ({ i, order, n: numAfter(frames[i].name, prefix.length, postLen) }));
  keyed.sort((a, b) => {
    const an = Number.isNaN(a.n) ? Infinity : a.n;
    const bn = Number.isNaN(b.n) ? Infinity : b.n;
    return an - bn || a.order - b.order;
  });
  return keyed.map((k) => k.i);
}

/** Flixel addByIndices frame selection (missing indices are skipped). */
export function framesByIndices(frames, prefix, indices, postfix = '', onlyTex = null) {
  const out = [];
  for (const idx of indices) {
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      if (onlyTex !== null && f.tex !== onlyTex) continue;
      const n = f.name;
      if (n.startsWith(prefix) && n.endsWith(postfix) && numAfter(n, prefix.length, postfix.length) === idx) {
        out.push(i);
        break;
      }
    }
  }
  return out;
}

/**
 * Build clips from a character definition.
 * @returns {{ clips: Map<string, Clip>, missing: string[] }}
 */
export function buildClips(def, frames) {
  const clips = new Map();
  const missing = [];
  for (const a of def.animations) {
    const tex = a.atlas !== null && a.atlas !== undefined && a.atlas >= 0 ? a.atlas : null;
    let list = a.indices ? framesByIndices(frames, a.prefix, a.indices, '', tex) : framesByPrefix(frames, a.prefix, tex);
    if (!list.length && tex !== null) list = a.indices ? framesByIndices(frames, a.prefix, a.indices) : framesByPrefix(frames, a.prefix);
    if (!list.length) { missing.push(`${a.name} ("${a.prefix}")`); continue; }
    clips.set(a.name, { name: a.name, frames: list, fps: a.fps > 0 ? a.fps : 24, loop: !!a.loop, offset: a.offset || [0, 0], flipX: !!a.flipX, flipY: !!a.flipY });
  }
  return { clips, missing };
}

/**
 * Frames grouped by name without the frame number ("BF idle dance0003" ->
 * "BF idle dance"), each group in frame-number order.
 * @returns {{prefix:string, frames:number[], numbers:number[]}[]}
 */
export function frameGroups(frames) {
  const groups = new Map();
  frames.forEach((f, i) => {
    const m = f.name.match(/^(.*?)(\d+)(\.\w+)?$/);
    const key = m ? m[1] : f.name;
    let g = groups.get(key);
    if (!g) { g = { prefix: key, items: [] }; groups.set(key, g); }
    g.items.push({ i, n: m ? parseInt(m[2], 10) : NaN });
  });
  return [...groups.values()].map((g) => {
    g.items.sort((a, b) => (Number.isNaN(a.n) ? Infinity : a.n) - (Number.isNaN(b.n) ? Infinity : b.n) || a.i - b.i);
    return { prefix: g.prefix, frames: g.items.map((x) => x.i), numbers: g.items.map((x) => x.n) };
  });
}

/** Group frame names into prefixes ("BF idle dance0003" -> "BF idle dance"). */
export function framePrefixes(frames) {
  return frameGroups(frames).map((g) => g.prefix);
}

/** Guess the standard FNF animations from frame names (no character file). */
export function guessAnimations(frames) {
  const groups = frameGroups(frames);
  const prefixes = groups.map((g) => g.prefix);
  const bad = /miss|fail|hurt|death|dead|die|shoot|cut|transform|intro|game ?over|retry/i;
  const pick = (...res) => {
    for (const re of res) {
      const hit = prefixes.find((p) => re.test(p) && !bad.test(p));
      if (hit !== undefined) return hit;
    }
    return null;
  };
  const anims = [];
  const add = (name, prefix, loop = false) => {
    if (prefix === null) return;
    // "X NOTE LEFT" would also take "X NOTE LEFT MISS" frames (prefix match,
    // like Flixel): name its own frames by number instead
    let indices = null;
    if (prefixes.some((q) => q !== prefix && q.startsWith(prefix))) {
      const g = groups.find((x) => x.prefix === prefix);
      if (g && g.numbers.every((n) => !Number.isNaN(n))) indices = g.numbers;
    }
    anims.push({ name, prefix, indices, fps: 24, loop, offset: [0, 0], atlas: null, flipX: false, flipY: false });
  };
  const danceL = pick(/dance\s*left/i, /left\s*dance/i);
  const danceR = pick(/dance\s*right/i, /right\s*dance/i);
  if (danceL !== null && danceR !== null) { add('danceLeft', danceL); add('danceRight', danceR); }
  add('idle', pick(/idle/i, /dance/i, /stand/i, /bop/i));
  for (const d of ['LEFT', 'DOWN', 'UP', 'RIGHT']) {
    // "singLEFT" / "BF NOTE LEFT" / "left pose"; never "danceLeft"
    add(`sing${d}`, pick(new RegExp(`sing[\\s_-]*${d}`, 'i'), new RegExp(`(note|sing|pose).*\\b${d}\\b`, 'i'), new RegExp(`\\b${d}\\b.*(note|sing|pose)`, 'i'), new RegExp(`^(?!.*dance).*\\b${d}\\b`, 'i'), new RegExp(`^(?!.*dance).*${d}`, 'i')));
  }
  add('hey', pick(/\bhey\b/i, /cheer/i));
  if (!anims.some((a) => a.name === 'idle' || a.name === 'danceLeft') && prefixes.length) add('idle', prefixes[0]);
  return anims;
}

/**
 * Character rig: where each frame of each clip is drawn, in "character
 * pixels" (y down), exactly like FlxSprite drawing with offsets/scale/flip.
 * @param {{scale:number, offsetsScaled:boolean}} def
 * @param {AtlasFrame[]} frames
 * @param {Map<string,Clip>} clips
 * @param {boolean} flipX        in-game horizontal flip for the role
 */
export class Rig {
  constructor(def, frames, clips, flipX) {
    this.def = def;
    this.frames = frames;
    this.clips = clips;
    this.flipX = flipX;
    this.scale = def.scale || 1;
    const f0 = frames[0];
    // FlxSprite.centerOrigin() uses the first frame of the collection
    this.origin = [f0.sw / 2, f0.sh / 2];
    this._cache = new Map();
  }

  /** Quad of a clip frame: {x0,y0,x1,y1} in character pixels + frame. */
  quad(clip, frameIdx) {
    const key = `${clip.name}|${frameIdx}`;
    let q = this._cache.get(key);
    if (q) return q;
    const f = this.frames[frameIdx];
    const s = this.scale;
    const offScale = this.def.offsetsScaled ? s : 1;
    const offX = clip.offset[0] * offScale;
    const offY = clip.offset[1] * offScale;
    const flipX = this.flipX !== clip.flipX;
    const flipY = clip.flipY;
    // content rect inside the untrimmed frame, after flipping within the frame
    let x0 = flipX ? f.sw - f.ox - f.cw : f.ox;
    let y0 = flipY ? f.sh - f.oy - f.ch : f.oy;
    const [ox, oy] = this.origin;
    const tx = (x) => -offX + ox + s * (x - ox);
    const ty = (y) => -offY + oy + s * (y - oy);
    q = { x0: tx(x0), y0: ty(y0), x1: tx(x0 + f.cw), y1: ty(y0 + f.ch), frame: f, flipX, flipY };
    this._cache.set(key, q);
    return q;
  }

  /** Bounding box of a whole clip in character pixels. */
  clipBounds(clip) {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const fi of clip.frames) {
      const q = this.quad(clip, fi);
      x0 = Math.min(x0, q.x0); y0 = Math.min(y0, q.y0);
      x1 = Math.max(x1, q.x1); y1 = Math.max(y1, q.y1);
    }
    return { x0, y0, x1, y1 };
  }

  /** The clip that defines the resting pose. */
  restClip() {
    return this.clips.get('idle') || this.clips.get('danceLeft') || this.clips.get('danceRight') || this.clips.values().next().value;
  }
}

/**
 * For characters with guessed animations: offsets that keep the feet planted
 * (align each clip's first frame bottom-center with the idle's).
 */
export function autoAlignOffsets(rig) {
  const rest = rig.restClip();
  if (!rest) return;
  const rq = rig.quad(rest, rest.frames[0]);
  const rcx = (rq.x0 + rq.x1) / 2;
  const rby = rq.y1;
  for (const clip of rig.clips.values()) {
    if (clip === rest) continue;
    const q = rig.quad(clip, clip.frames[0]);
    const s = rig.def.offsetsScaled ? rig.scale : 1;
    clip.offset = [((q.x0 + q.x1) / 2 - rcx) / s, (q.y1 - rby) / s];
  }
  rig._cache.clear();
}
