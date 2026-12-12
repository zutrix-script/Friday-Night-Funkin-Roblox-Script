// Loads everything a character needs from the mod: its definition, sprite
// sheet image(s) and atlas data, and builds the animation clips.

import { parseSparrow, parsePacker, parseJsonAtlas } from './atlas.js';
import { buildClips, guessAnimations } from './animations.js';
import { decodeImage, analyzeFeet } from './images.js';
import { loadAnimateCharacter } from './animate.js';
import { LoadError } from '../mods/model.js';
import { joinPath } from '../util/paths.js';

/**
 * @typedef {Object} CharacterAssets
 * @property {object} def
 * @property {import('./atlas.js').AtlasFrame[]} frames
 * @property {{bitmap: ImageBitmap, width:number, height:number, origWidth:number, origHeight:number, k:number, path:string}[]} images
 * @property {Map<string, import('./animations.js').Clip>} clips
 * @property {string[]} warnings
 * @property {{bottom:number,left:number,right:number,center:number,top:number}} feet  normalized in the rest frame
 */

/**
 * @param {import('../mods/model.js').ModInfo} mod
 * @param {object} def CharacterDef
 * @param {{maxTextureSize:number, bakeBudget?:number, allLabels?:boolean}} opts
 * @returns {Promise<CharacterAssets>}
 */
export async function loadCharacterAssets(mod, def, opts) {
  const r = mod.resolver;
  const warnings = [];
  const frames = [];
  const images = [];

  // Adobe Animate texture atlas: a folder with Animation.json + spritemaps
  const animDir = findAnimateDir(mod, def);
  if (animDir) return loadAnimateAssets(mod, def, animDir, opts);
  if (def.renderType === 'animate') {
    throw new LoadError(`The Adobe Animate atlas of "${def.name}" is missing.`, `Expected a folder ${def.imagePaths[0]}/ with Animation.json and spritemap files (from ${def.sourcePath}).`, def.imagePaths[0]);
  }

  for (let t = 0; t < def.imagePaths.length; t++) {
    const base = def.imagePaths[t];
    const png = r.fileExt(base, ['png', 'webp', 'jpg', 'jpeg']);
    if (!png) {
      if (t === 0) throw new LoadError(`Sprite sheet for "${def.name}" is missing.`, `Expected ${base}.png (from ${def.sourcePath}).`, base);
      warnings.push(`Extra sprite sheet ${base}.png is missing.`);
      continue;
    }
    const xml = r.fileExt(base, ['xml']);
    const txt = !xml && r.fileExt(base, ['txt']);
    const json = !xml && !txt && r.fileExt(base, ['json']);
    let parsed;
    try {
      if (xml) parsed = parseSparrow(await mod.vfs.text(xml), images.length);
      else if (txt) parsed = parsePacker(await mod.vfs.text(txt), images.length);
      else if (json) parsed = parseJsonAtlas(await mod.vfs.text(json), images.length);
      else throw new Error(`No atlas file (${base}.xml / .txt / .json) next to the image.`);
    } catch (err) {
      throw new LoadError(`Could not read the sprite atlas of "${def.name}".`, err.message, xml || txt || json || base);
    }
    let img;
    try {
      img = await decodeImage(await mod.vfs.blob(png), opts.maxTextureSize, png);
    } catch (err) {
      throw new LoadError(`Could not load the sprite sheet of "${def.name}".`, err.message, png);
    }
    const k = img.width / img.origWidth;
    if (k < 0.999) warnings.push(`${png.split('/').pop()} is ${img.origWidth}×${img.origHeight}; it was scaled to ${img.width}×${img.height} to fit this device.`);
    images.push({ ...img, k, path: png });
    frames.push(...parsed.frames);
  }
  if (!frames.length) throw new LoadError(`"${def.name}" has no animation frames.`, '', def.sourcePath);

  if (def.autoMap || !def.animations.length) {
    def.animations = guessAnimations(frames);
    def.autoMap = true;
    // expected when a bare sprite sheet was picked on purpose
    if (!def.fromSheet) warnings.push(`No character file for "${def.name}"; animations were matched by name.`);
  }
  const { clips, missing } = buildClips(def, frames);
  return finish(def, frames, images, clips, missing, warnings);
}

/** The Animate atlas folder of a character, if it has one. */
function findAnimateDir(mod, def) {
  const base = def.imagePaths[0];
  if (!base) return null;
  const dir = mod.resolver.dir(base);
  if (!dir || !mod.vfs.exists(joinPath(dir, 'Animation.json'))) return null;
  // Psych checks for the atlas first; elsewhere a sheet next to it wins
  // unless the character file asks for the atlas
  if (def.renderType === 'animate' || def.engine === 'psych') return dir;
  return mod.resolver.fileExt(base, ['png', 'webp', 'jpg', 'jpeg']) ? null : dir;
}

async function loadAnimateAssets(mod, def, dir, opts) {
  const hadAnims = !def.autoMap && def.animations.length > 0;
  let res;
  try {
    res = await loadAnimateCharacter(mod.vfs, def, dir, { maxTextureSize: opts.maxTextureSize, budget: opts.bakeBudget, allLabels: opts.allLabels });
  } catch (err) {
    throw new LoadError(`Could not read the Adobe Animate atlas of "${def.name}".`, err.message || String(err), dir);
  }
  const warnings = [...res.warnings];
  if (def.imagePaths.length > 1) warnings.push(`"${def.name}" lists more than one atlas; only ${def.imagePaths[0]} was used.`);
  if (!hadAnims) {
    def.autoMap = true;
    if (!def.fromSheet) warnings.push(`No character file for "${def.name}"; animations were matched by frame label.`);
  }
  // frames already sit where the atlas places them: no automatic alignment
  def.aligned = true;
  def.atlasInfo = { labels: res.labels, symbols: res.symbolCount, spritemaps: res.spritemaps, scale: res.scale };
  if (!res.frames.length) {
    for (const img of res.images) img.bitmap.close();
    throw new LoadError(`None of the animations of "${def.name}" were found in its Animate atlas.`, `Missing: ${res.missing.join(', ')}. Frame labels: ${res.labels.join(', ') || 'none'}.`, dir);
  }
  return finish(def, res.frames, res.images, res.clips, res.missing, warnings);
}

function finish(def, frames, images, clips, missing, warnings) {
  // only report animations a battle actually uses (miss poses etc. are optional)
  const core = /^(idle|danceLeft|danceRight|sing(LEFT|DOWN|UP|RIGHT))(-alt)?\b/;
  const important = missing.filter((m) => core.test(m));
  if (important.length) warnings.push(`Animations not found in the sprite sheet: ${important.slice(0, 6).join(', ')}${important.length > 6 ? '…' : ''}`);
  if (!clips.size) throw new LoadError(`None of the animations of "${def.name}" match its sprite sheet.`, `Missing: ${missing.join(', ')}`, def.sourcePath);

  // where the feet are, for standing on the floor
  const rest = clips.get('idle') || clips.get('danceLeft') || clips.get('danceRight') || clips.values().next().value;
  const restFrame = frames[rest.frames[0]];
  let feet = { bottom: 1, left: 0.3, right: 0.7, center: 0.5, top: 0 };
  try {
    const img = images[restFrame.tex] || images[0];
    feet = analyzeFeet(img.bitmap, restFrame, img.k);
  } catch (_) { /* keep defaults */ }

  return { def, frames, images, clips, warnings, feet };
}
