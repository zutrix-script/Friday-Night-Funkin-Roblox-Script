// The mod library: every opened folder/zip, the mods found in it and all of
// their songs. Song details that need a chart read (characters, BPM) are
// filled in lazily in the background so huge mod packs open quickly.

import { scanContentRoots } from './scanner.js';
import * as psych from './psych.js';
import * as vslice from './vslice.js';
import * as codename from './codename.js';
import { builtinCharacter, autoCharacter } from './builtin.js';
import { listSheets, parseRef, sheetCharacter } from './sheets.js';
import { LoadError, Issue } from './model.js';

const ENGINES = { psych, vslice, codename };
export const ENGINE_LABEL = { psych: 'Psych Engine', vslice: 'V-Slice', codename: 'Codename', legacy: 'Classic', builtin: 'Built-in', auto: 'Auto' };

let songCounter = 0;

export class ModLibrary extends EventTarget {
  constructor() {
    super();
    /** @type {import('../vfs/vfs.js').VFS[]} */
    this.sources = [];
    /** @type {import('./model.js').ModInfo[]} */
    this.mods = [];
    /** @type {import('./model.js').SongEntry[]} */
    this.songs = [];
    /** @type {Issue[]} */
    this.issues = [];
    this.metaQueue = [];
    this.metaRunning = 0;
    this.charCache = new Map();
    this.sheetCache = new Map(); // mod id -> SheetInfo[]
    this.usersCache = new Map(); // mod id -> Promise (character files -> sheets)
  }

  get empty() { return this.songs.length === 0 && this.sheetCount === 0; }

  /** Add a folder/zip. Returns a summary. */
  async addSource(vfs) {
    // replace a source with the same label (re-opening the same folder)
    const old = this.sources.find((s) => s.label === vfs.label && s.kind === vfs.kind);
    if (old) this.removeSource(old);
    this.sources.push(vfs);
    const { mods, notes } = await scanContentRoots(vfs);
    for (const n of notes) this.issues.push(new Issue('info', n, '', vfs.label));
    let added = 0;
    for (const mod of mods) {
      mod.issues = [];
      const found = [];
      const engines = mod.engine === 'legacy' ? ['psych'] : [mod.engine, ...Object.keys(ENGINES).filter((e) => e !== mod.engine)];
      const seen = new Set();
      for (const e of engines) {
        try {
          const list = await ENGINES[e].discoverSongs(mod);
          for (const s of list) {
            const k = s.key.toLowerCase();
            if (seen.has(k)) continue;
            seen.add(k);
            found.push(s);
          }
        } catch (err) {
          mod.issues.push(new Issue('warning', `Could not list ${ENGINE_LABEL[e]} songs in ${mod.name}`, err.message || String(err)));
        }
      }
      mod.songCount = found.length;
      mod.sheetCount = this.sheets(mod).length;
      for (const s of found) {
        s.id = `s${++songCounter}`;
        s.mod = mod;
        s.characters = s.characters || null;
        s.metaState = s.characters ? 'ready' : 'pending';
        this.songs.push(s);
        if (s.metaState === 'pending') this.metaQueue.push(s);
      }
      added += found.length;
      this.mods.push(mod);
      for (const i of mod.issues) this.issues.push(i instanceof Issue ? i : new Issue(i.level, i.message, i.detail, i.path));
    }
    this.pumpMeta();
    this.dispatchEvent(new Event('change'));
    const sheets = mods.reduce((n, m) => n + m.sheetCount, 0);
    const characterSheets = mods.reduce((n, m) => n + this.sheets(m).filter((x) => x.character).length, 0);
    return { mods: mods.length, songs: added, playableMods: mods.filter((m) => m.songCount > 0).length, sheets, characterSheets };
  }

  removeSource(vfs) {
    this.sources = this.sources.filter((s) => s !== vfs);
    const gone = new Set(this.mods.filter((m) => m.vfs === vfs));
    this.mods = this.mods.filter((m) => !gone.has(m));
    this.songs = this.songs.filter((s) => !gone.has(s.mod));
    this.metaQueue = this.metaQueue.filter((s) => !gone.has(s.mod));
    const goneIds = new Set([...gone].map((m) => m.id));
    for (const k of [...this.charCache.keys()]) if (goneIds.has(k.split('|')[0])) this.charCache.delete(k);
    for (const id of goneIds) { this.sheetCache.delete(id); this.usersCache.delete(id); }
    this.dispatchEvent(new Event('change'));
  }

  clear() {
    this.sources = [];
    this.mods = [];
    this.songs = [];
    this.issues = [];
    this.metaQueue = [];
    this.charCache.clear();
    this.sheetCache.clear();
    this.usersCache.clear();
    this.dispatchEvent(new Event('change'));
  }

  /** Move a song to the front of the metadata queue (e.g. it was selected). */
  prioritize(song) {
    if (song.metaState !== 'pending') return;
    const i = this.metaQueue.indexOf(song);
    if (i > 0) { this.metaQueue.splice(i, 1); this.metaQueue.unshift(song); }
    this.pumpMeta();
  }

  pumpMeta() {
    while (this.metaRunning < 3 && this.metaQueue.length) {
      const song = this.metaQueue.shift();
      if (song.metaState !== 'pending') continue;
      song.metaState = 'loading';
      this.metaRunning++;
      this.loadMeta(song).finally(() => {
        this.metaRunning--;
        this.dispatchEvent(new CustomEvent('songmeta', { detail: song }));
        this.pumpMeta();
      });
    }
  }

  async loadMeta(song) {
    try {
      const eng = ENGINES[song.engine];
      const meta = await eng.songMeta(song.mod, song);
      song.characters = meta.characters;
      song.bpm = meta.bpm || song.bpm;
      song.stage = meta.stage;
      if (!song.icon && meta.characters?.opponent) song.icon = null;
      song.metaState = 'ready';
    } catch (err) {
      song.metaState = 'error';
      song.metaError = err.message || String(err);
    }
  }

  /** Wait for a song's metadata (used before showing details). */
  async ensureMeta(song) {
    if (song.metaState === 'ready' || song.metaState === 'error') return song;
    if (song.metaState === 'pending') {
      this.metaQueue = this.metaQueue.filter((s) => s !== song);
      song.metaState = 'loading';
      await this.loadMeta(song);
      this.dispatchEvent(new CustomEvent('songmeta', { detail: song }));
      return song;
    }
    // loading elsewhere: poll
    while (song.metaState === 'loading') await new Promise((r) => setTimeout(r, 30));
    return song;
  }

  async loadChart(song, diffId) {
    return ENGINES[song.engine].loadChart(song.mod, song, diffId);
  }

  findAudio(song, chart, chars) {
    return ENGINES[song.engine].findAudio(song.mod, song, chart, chars);
  }

  /**
   * Find a character definition the way the song's engine would, with
   * fallbacks to other engines' formats, the built-in base game characters
   * and finally a guess from a bare sprite sheet.
   * @returns {Promise<object>} CharacterDef
   */
  async resolveCharacter(mod, name) {
    const key = `${mod.id}|${String(name).toLowerCase()}`;
    if (this.charCache.has(key)) return this.charCache.get(key);
    const p = (async () => {
      const order = [mod.engine, 'psych', 'vslice', 'codename'].filter((e, i, a) => ENGINES[e] && a.indexOf(e) === i);
      let lastErr = null;
      for (const e of order) {
        try {
          const def = await ENGINES[e].loadCharacter(mod, name);
          if (def) return def;
        } catch (err) {
          lastErr = err;
        }
      }
      const b = builtinCharacter(mod, name);
      if (b) return b;
      const a = autoCharacter(mod, name);
      if (a) return a;
      if (lastErr) throw lastErr;
      throw new LoadError(`Character "${name}" was not found.`, `Looked for characters/${name}.json, data/characters/${name}.json, data/characters/${name}.xml and images/characters/${name}.png in "${mod.name}"${mod.isBase ? '' : ' and the base game'}.`);
    })();
    this.charCache.set(key, p);
    p.catch(() => this.charCache.delete(key));
    return p;
  }

  modById(id) { return this.mods.find((m) => m.id === id) || null; }

  /** Sprite sheets of a mod (from the folder index; cached). */
  sheets(mod) {
    let list = this.sheetCache.get(mod.id);
    if (!list) { list = listSheets(mod); this.sheetCache.set(mod.id, list); }
    return list;
  }

  get sheetCount() { return this.mods.reduce((n, m) => n + this.sheets(m).length, 0); }

  /**
   * Which character files use which sheet (reads the mod's own character
   * files once). Fills sheet.usedBy and returns the mod's sheets.
   */
  sheetUsers(mod) {
    let p = this.usersCache.get(mod.id);
    if (!p) {
      p = (async () => {
        const sheets = this.sheets(mod);
        const byPath = new Map(sheets.map((x) => [`images/${x.rel}`.toLowerCase(), x]));
        for (const name of this.ownCharacters(mod)) {
          try {
            const def = await this.resolveCharacter(mod, name);
            for (const ip of def.imagePaths || []) {
              const sh = byPath.get(String(ip).toLowerCase());
              if (sh && !sh.usedBy.includes(name)) sh.usedBy.push(name);
            }
          } catch (_) { /* broken character file: the sheet is still listed */ }
        }
        return sheets;
      })();
      this.usersCache.set(mod.id, p);
    }
    return p;
  }

  /** Character files that live in the mod's own folders. */
  ownCharacters(mod) {
    const names = new Map();
    for (const root of mod.ownRoots) {
      for (const [dir, exts] of [['characters', ['json']], ['data/characters', ['json', 'xml']]]) {
        const d = root ? `${root}/${dir}` : dir;
        for (const f of mod.vfs.listFiles(d, exts)) {
          const n = f.name.replace(/\.(json|xml)$/i, '');
          names.set(n.toLowerCase(), n);
        }
      }
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }

  /**
   * Resolve a role's character: a plain name (looked up from the song's mod)
   * or a reference to another mod's character or a bare sprite sheet.
   * @returns {Promise<{mod: object, def: object}>}
   */
  async resolveRef(songMod, ref) {
    const r = parseRef(ref);
    if (r.kind === 'name') return { mod: songMod, def: await this.resolveCharacter(songMod, r.name) };
    const mod = this.modById(r.modId);
    if (!mod) throw new LoadError(`"${this.refLabel(ref)}" is from a folder that is no longer open.`, 'Open that folder again, or pick another character.');
    if (r.kind === 'char') return { mod, def: await this.resolveCharacter(mod, r.value) };
    const sheet = this.sheets(mod).find((x) => x.rel.toLowerCase() === r.value.toLowerCase());
    if (!sheet) throw new LoadError(`Sprite sheet images/${r.value}.png was not found in "${mod.name}".`);
    if (sheet.format === 'animate') throw new LoadError(`"${sheet.name}" is an Adobe Animate texture atlas, which this app can't draw yet.`, 'Pick a different character for this role.', sheet.atlas);
    return { mod, def: sheetCharacter(mod, sheet.rel) };
  }

  /** Short display name of a character reference. */
  refLabel(ref) {
    const r = parseRef(ref);
    if (r.kind === 'name') return r.name;
    if (r.kind === 'char') return r.value;
    return r.value.split('/').pop();
  }

  /** Mod a reference points to (for icons). */
  refMod(songMod, ref) {
    const r = parseRef(ref);
    return (r.kind !== 'name' && this.modById(r.modId)) || songMod;
  }

  /** All character ids available to a mod (for the character picker). */
  listCharacters(mod) {
    const names = new Map();
    const r = mod.resolver;
    for (const f of r.filesIn('characters', 'json')) names.set(f.name.replace(/\.json$/i, '').toLowerCase(), f.name.replace(/\.json$/i, ''));
    for (const f of r.filesIn('data/characters', ['json', 'xml'])) names.set(f.name.replace(/\.(json|xml)$/i, '').toLowerCase(), f.name.replace(/\.(json|xml)$/i, ''));
    for (const b of ['bf', 'gf', 'dad', 'spooky', 'pico', 'mom']) {
      if (!names.has(b) && builtinCharacter(mod, b)) names.set(b, b);
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }

  /** Path of a health icon image, or null. */
  findIcon(mod, icon) {
    if (!icon) return null;
    const r = mod.resolver;
    return r.fileExt(`images/icons/icon-${icon}`, ['png']) || r.fileExt(`images/icons/${icon}`, ['png']) || r.fileExt(`images/icons/icon-${String(icon).split('-')[0]}`, ['png']) || null;
  }

  /** Optional sounds (countdown) from the mod/base. */
  findSound(mod, name) {
    return mod.resolver.fileExt(`sounds/${name}`, ['ogg', 'mp3', 'wav']);
  }
}
