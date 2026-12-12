// Every sprite sheet in a mod: images/**.png (or .webp/.jpg) with a Sparrow
// .xml, packer .txt or TexturePacker .json atlas next to it. Listing only
// uses the folder index (nothing is read), so it is instant even for huge
// mods. Any sheet can stand in for a character: its animations are matched
// by frame name when no character file uses it.

import { joinPath, normPath } from '../util/paths.js';

const IMG = ['png', 'webp', 'jpg', 'jpeg'];
const ATLAS = ['xml', 'txt', 'json'];
const MAX_SHEETS = 4000;

/**
 * @typedef {Object} SheetInfo
 * @property {string} id        stable key: `${mod.id}:${rel}`
 * @property {object} mod       ModInfo it belongs to
 * @property {string} rel       path without extension, relative to images/ ("characters/BOYFRIEND")
 * @property {string} name      file name without extension ("BOYFRIEND")
 * @property {string} folder    folder inside images/ ("characters", "" for images/ itself)
 * @property {string} image     full vfs path of the image
 * @property {string|null} atlas full vfs path of the atlas file
 * @property {'sparrow'|'packer'|'json'|'animate'} format
 * @property {number} size      image file size in bytes
 * @property {boolean} character true when it sits in images/characters
 * @property {string[]} usedBy  character files that use this sheet (filled in later)
 */

/** Find the sprite sheets of one mod (its own folders only, not the base game's). */
export function listSheets(mod) {
  const vfs = mod.vfs;
  const out = new Map();
  const visit = (dir, relDir, depth) => {
    if (out.size >= MAX_SHEETS || depth > 6) return;
    const entries = vfs.list(dir);
    const files = new Map();
    for (const e of entries) if (e.isFile) files.set(e.name.toLowerCase(), e);
    // Adobe Animate texture atlas: a folder with Animation.json + spritemap
    if (files.has('animation.json') && [...files.keys()].some((k) => /^spritemap\d*\.json$/.test(k))) {
      const name = relDir.split('/').pop() || dir.split('/').pop();
      const id = `${mod.id}:${relDir}`;
      if (!out.has(id.toLowerCase())) {
        out.set(id.toLowerCase(), {
          id, mod, rel: relDir, name, folder: relDir.split('/').slice(0, -1).join('/'),
          image: null, atlas: joinPath(dir, files.get('animation.json').name), format: 'animate',
          size: entries.reduce((n, e) => n + (e.isFile && /^(animation|spritemap\d*)\.(json|png|webp)$/i.test(e.name) ? vfs.entry(e.path)?.size || 0 : 0), 0),
          character: /^characters(\/|$)/i.test(relDir), usedBy: [],
        });
      }
      return;
    }
    for (const e of entries) {
      if (e.isDir) { visit(e.path, relDir ? `${relDir}/${e.name}` : e.name, depth + 1); continue; }
      const m = e.name.match(/^(.*)\.([a-z0-9]+)$/i);
      if (!m || !IMG.includes(m[2].toLowerCase())) continue;
      const stem = m[1];
      let atlas = null;
      let format = null;
      for (const a of ATLAS) {
        const f = files.get(`${stem}.${a}`.toLowerCase());
        if (f) { atlas = f.path; format = a === 'xml' ? 'sparrow' : a === 'txt' ? 'packer' : 'json'; break; }
      }
      if (!atlas) continue;
      const rel = relDir ? `${relDir}/${stem}` : stem;
      const id = `${mod.id}:${rel}`;
      if (out.has(id.toLowerCase())) continue;
      out.set(id.toLowerCase(), {
        id, mod, rel, name: stem, folder: relDir,
        image: e.path, atlas, format, size: vfs.entry(e.path)?.size || 0,
        character: /^characters(\/|$)/i.test(relDir), usedBy: [],
      });
    }
  };
  for (const root of mod.ownRoots) {
    const dir = normPath(joinPath(root, 'images'));
    if (vfs.isDir(dir)) visit(dir, '', 0);
  }
  return [...out.values()].sort((a, b) => (b.character - a.character) || a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }));
}

// ---- character references ------------------------------------------------
// A song's role can hold a plain character name (looked up in the song's mod)
// or a reference to something in another mod / a bare sprite sheet:
//   char:<modId>:<name>     a character file of another mod
//   sheet:<modId>:<rel>     a sprite sheet (images/<rel>.png), animations guessed

export function sheetRef(sheet) { return `sheet:${sheet.mod.id}:${sheet.rel}`; }
export function charRef(mod, name) { return `char:${mod.id}:${name}`; }

/** @returns {{kind:'name', name:string} | {kind:'char'|'sheet', modId:string, value:string}} */
export function parseRef(ref) {
  const m = /^(char|sheet):([^:]+):(.+)$/.exec(String(ref));
  if (!m) return { kind: 'name', name: String(ref) };
  return { kind: m[1], modId: m[2], value: m[3] };
}

/** A character definition made from a bare sprite sheet. */
export function sheetCharacter(mod, rel) {
  const name = rel.split('/').pop();
  return {
    name,
    engine: 'auto',
    sourcePath: `images/${rel} (sprite sheet, animations matched by frame name)`,
    imagePaths: [`images/${rel}`],
    renderType: 'auto',
    scale: /pixel/i.test(rel) ? 6 : 1,
    flipX: false,
    isPlayerData: null,
    antialiasing: !/pixel/i.test(rel),
    singDuration: 4,
    danceEvery: null,
    offsetsScaled: false,
    position: [0, 0],
    healthIcon: name,
    healthColor: null,
    vocalsFile: '',
    animations: [],
    autoMap: true,
    fromSheet: true,
  };
}
