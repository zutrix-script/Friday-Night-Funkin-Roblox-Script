// Read-only virtual file system over a mod folder, a zip archive or a list of
// files. Lookups are case-insensitive (mods are mostly made on Windows, where
// "BOYFRIEND.png" and "boyfriend.png" are the same file). Nothing here can
// write: the original mod files are never modified.

import { normPath, dirname, basename, extname } from '../util/paths.js';
import { parseJSONLenient } from '../util/json.js';

export class FileMissingError extends Error {
  constructor(path) {
    super(`File not found: ${path}`);
    this.name = 'FileMissingError';
    this.path = path;
  }
}

const lc = (s) => s.toLowerCase();

/**
 * @typedef {{ path: string, size: number, get: () => Promise<Blob> }} VfsEntry
 */
export class VFS {
  /** @param {string} label user-facing name (folder or zip name) */
  constructor(label, kind) {
    this.label = label;
    this.kind = kind; // 'folder' | 'zip' | 'files'
    /** @type {Map<string, VfsEntry>} */
    this.files = new Map();
    /** @type {Map<string, Map<string,string>>} lower dir -> (lower child -> child name) */
    this.dirs = new Map([['', new Map()]]);
    this.totalBytes = 0;
  }

  add(path, size, get) {
    path = normPath(path);
    if (!path) return;
    const key = lc(path);
    if (!this.files.has(key)) this.totalBytes += size || 0;
    this.files.set(key, { path, size: size || 0, get });
    // register parent directories
    let child = path;
    let dir = dirname(path);
    for (;;) {
      const dkey = lc(dir);
      let set = this.dirs.get(dkey);
      if (!set) { set = new Map(); this.dirs.set(dkey, set); }
      const name = basename(child);
      const existed = set.has(lc(name));
      set.set(lc(name), name);
      if (existed || dir === '') break;
      child = dir;
      dir = dirname(dir);
    }
  }

  get fileCount() { return this.files.size; }

  /** Canonical path of an existing file, or null. */
  resolve(path) {
    const e = this.files.get(lc(normPath(path)));
    return e ? e.path : null;
  }

  exists(path) { return this.files.has(lc(normPath(path))); }

  isDir(path) { return this.dirs.has(lc(normPath(path))); }

  entry(path) { return this.files.get(lc(normPath(path))) || null; }

  /** Immediate children of a directory. */
  list(dir = '') {
    const key = lc(normPath(dir));
    const set = this.dirs.get(key);
    if (!set) return [];
    const base = normPath(dir);
    const out = [];
    for (const [lname, name] of set) {
      const full = base ? `${base}/${name}` : name;
      const isDir = this.dirs.has(base ? `${key}/${lname}` : lname);
      out.push({ name, path: full, isDir, isFile: this.files.has(lc(full)) });
    }
    out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return out;
  }

  /** Files directly in a directory, optionally filtered by extension(s). */
  listFiles(dir, exts) {
    const want = exts ? new Set([].concat(exts).map(lc)) : null;
    return this.list(dir).filter((c) => c.isFile && (!want || want.has(extname(c.name))));
  }

  listDirs(dir) {
    return this.list(dir).filter((c) => c.isDir);
  }

  async blob(path) {
    const e = this.entry(path);
    if (!e) throw new FileMissingError(path);
    return e.get();
  }

  async text(path) {
    const b = await this.blob(path);
    return b.text();
  }

  async arrayBuffer(path) {
    const b = await this.blob(path);
    return b.arrayBuffer();
  }

  async json(path) {
    const t = await this.text(path);
    return parseJSONLenient(t, this.resolve(path) || path);
  }
}

/** Extensions worth indexing. Everything else in a mod folder is ignored. */
export const RELEVANT_EXT = new Set([
  'json', 'jsonc', 'xml', 'txt', 'png', 'jpg', 'jpeg', 'webp',
  'ogg', 'mp3', 'wav', 'm4a', 'opus', 'flac',
  'ttf', 'otf', 'woff', 'woff2', 'lua', 'hx', 'hxs', 'hscript', 'yaml', 'yml', 'ini',
]);

export const SKIP_DIRS = new Set(['.git', 'node_modules', '__macosx', '.haxelib', '.vscode', '.github', '.idea', '.ds_store']);
