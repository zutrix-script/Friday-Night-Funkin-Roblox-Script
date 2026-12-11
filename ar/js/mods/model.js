// Shared data shapes for mods, songs, charts and characters, plus the
// resolver that finds a file the way the engines do (mod folder first, then
// shared/base folders).

import { joinPath, normPath, extname } from '../util/paths.js';

/** A problem found while reading a mod. level: 'error' | 'warning' | 'info' */
export class Issue {
  constructor(level, message, detail = '', path = '') {
    this.level = level;
    this.message = message;
    this.detail = detail;
    this.path = path;
  }
}

export class LoadError extends Error {
  constructor(message, detail = '', path = '') {
    super(message);
    this.name = 'LoadError';
    this.detail = detail;
    this.path = path;
  }
}

export const DIRECTIONS = ['LEFT', 'DOWN', 'UP', 'RIGHT'];
export const SING_ANIMS = DIRECTIONS.map((d) => `sing${d}`);

// Psych Engine's legacy numeric note types (Week 7 / Psych 0.1-0.3 charts)
export const PSYCH_DEFAULT_NOTE_TYPES = ['', 'Alt Animation', 'Hey!', 'Hurt Note', 'GF Sing', 'No Animation'];

export const AUDIO_EXTS = ['ogg', 'mp3', 'wav', 'm4a', 'opus', 'flac'];
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp'];

/**
 * Ordered list of directories to search, like Psych's Paths.getPath /
 * Polymod's asset overlay.
 */
export class Resolver {
  /** @param {import('../vfs/vfs.js').VFS} vfs @param {string[]} roots */
  constructor(vfs, roots) {
    this.vfs = vfs;
    this.roots = [...new Set(roots.map(normPath))];
  }

  /** First existing file for a path relative to any root. */
  file(rel) {
    for (const r of this.roots) {
      const p = this.vfs.resolve(joinPath(r, rel));
      if (p) return p;
    }
    return null;
  }

  /** Try a path with several extensions. */
  fileExt(relNoExt, exts) {
    for (const r of this.roots) {
      for (const e of exts) {
        const p = this.vfs.resolve(joinPath(r, `${relNoExt}.${e}`));
        if (p) return p;
      }
    }
    return null;
  }

  dir(rel) {
    for (const r of this.roots) {
      const p = joinPath(r, rel);
      if (this.vfs.isDir(p)) return p;
    }
    return null;
  }

  /** All directories with this relative path across roots. */
  dirs(rel) {
    return this.roots.map((r) => joinPath(r, rel)).filter((p) => this.vfs.isDir(p));
  }

  /** Union of files in rel dir across roots (first root wins on name clash). */
  filesIn(rel, exts) {
    const seen = new Map();
    for (const d of this.dirs(rel)) {
      for (const f of this.vfs.listFiles(d, exts)) {
        const k = f.name.toLowerCase();
        if (!seen.has(k)) seen.set(k, f);
      }
    }
    return [...seen.values()];
  }

  /** Union of subdirectories of rel across roots. */
  dirsIn(rel) {
    const seen = new Map();
    for (const d of this.dirs(rel)) {
      for (const f of this.vfs.listDirs(d)) {
        const k = f.name.toLowerCase();
        if (!seen.has(k)) seen.set(k, f);
      }
    }
    return [...seen.values()];
  }

  with(extraRootsFirst) {
    return new Resolver(this.vfs, [...extraRootsFirst, ...this.roots]);
  }
}

export const isAudio = (p) => AUDIO_EXTS.includes(extname(p));

/**
 * @typedef {Object} ModInfo
 * @property {string} id
 * @property {string} name
 * @property {string} description
 * @property {string} engine          'psych' | 'vslice' | 'codename' | 'legacy'
 * @property {string} root            content folder inside the vfs
 * @property {string[]} ownRoots      where this mod's songs live
 * @property {Resolver} resolver      where its assets are looked up
 * @property {boolean} isBase
 * @property {string|null} iconPath
 * @property {import('../vfs/vfs.js').VFS} vfs
 */

/**
 * @typedef {Object} SongEntry
 * @property {string} id               unique across the library
 * @property {string} key              folder / song id
 * @property {string} name             display name
 * @property {string} artist
 * @property {ModInfo} mod
 * @property {string} engine
 * @property {{id:string,label:string,chart:string,variation?:string}[]} difficulties
 * @property {string|null} week
 * @property {number} order
 * @property {string|null} icon        health icon id
 * @property {string|null} color       freeplay color
 * @property {Object|null} characters  {player, opponent, gf, extras}
 * @property {number|null} bpm
 * @property {Object} data             engine specific
 */

/**
 * Normalized chart.
 * @typedef {Object} Chart
 * @property {number} bpm
 * @property {{time:number,bpm:number}[]} bpmChanges
 * @property {number} speed
 * @property {Lane[]} lanes
 * @property {ChartEvent[]} events
 * @property {number} offset           ms added to audio time to get chart time
 * @property {'retrigger'|'hold'} sustainStyle
 * @property {number} holdFactor       hold time multiplier (Psych uses 1.1)
 * @property {string|null} stage
 *
 * @typedef {Object} Lane
 * @property {string} id               'opponent' | 'player' | 'gf' | 'lane3'...
 * @property {'opponent'|'player'|'gf'|'other'} side
 * @property {string[]} characters
 * @property {Note[]} notes
 * @property {string} vocalsSuffix
 *
 * @typedef {{t:number,d:number,len:number,type:string,suffix:string,noAnim:boolean,hey:boolean}} Note
 * @typedef {{t:number,name:string,v1:any,v2:any}} ChartEvent
 */
