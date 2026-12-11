// Finds the playable content in a picked folder / zip:
//   - the game's own "assets" folder (base game songs and characters)
//   - every mod in "mods/" (Psych Engine, V-Slice/Polymod) or "addons/" (Codename)
//   - or, when a single mod folder (or a "mods" folder) was picked, that.
// Each content root becomes a ModInfo with an asset lookup chain that
// mirrors how the engines resolve files.

import { Resolver } from './model.js';
import { joinPath, basename, prettifyId } from '../util/paths.js';

const CONTENT_DIRS = new Set(['data', 'songs', 'characters', 'weeks', 'images', 'stages', 'music', 'sounds']);
const CONTENT_FILES = new Set(['pack.json', '_polymod_meta.json', 'meta.json']);
const ASSET_LIBS = new Set(['shared', 'preload', 'songs', 'music', 'sounds']);

/** @param {import('../vfs/vfs.js').VFS} vfs */
export function looksLikeContent(vfs, dir) {
  const kids = vfs.list(dir);
  let score = 0;
  for (const k of kids) {
    const n = k.name.toLowerCase();
    if (k.isDir && CONTENT_DIRS.has(n)) score += n === 'images' || n === 'music' || n === 'sounds' ? 1 : 2;
    if (k.isFile && CONTENT_FILES.has(n)) score += 2;
  }
  return score >= 2;
}

function looksLikeAssets(vfs, dir) {
  if (looksLikeContent(vfs, dir)) return true;
  return vfs.listDirs(dir).some((d) => ASSET_LIBS.has(d.name.toLowerCase()));
}

/** Base lookup chain for an "assets" folder: shared, root, preload, then other libraries. */
export function baseChain(vfs, assetsDir) {
  const chain = [joinPath(assetsDir, 'shared'), assetsDir, joinPath(assetsDir, 'preload')];
  for (const d of vfs.listDirs(assetsDir)) {
    const n = d.name.toLowerCase();
    if (n === 'shared' || n === 'preload') continue;
    // libraries like week1/, week2/ contain images/, data/, sounds/ ...
    if (looksLikeContent(vfs, d.path)) chain.push(d.path);
  }
  return chain.filter((p) => vfs.isDir(p));
}

/**
 * Detect which engine a content root was made for.
 * @returns {'vslice'|'codename'|'psych'|'legacy'}
 */
export function detectEngine(vfs, roots) {
  const r = new Resolver(vfs, roots);
  if (r.file('_polymod_meta.json')) return 'vslice';
  for (const d of r.dirsIn('data/songs')) {
    if (vfs.listFiles(d.path, 'json').some((f) => /-metadata(-[^.]*)?\.json$/i.test(f.name))) return 'vslice';
  }
  for (const d of r.dirsIn('songs')) {
    if (vfs.isDir(joinPath(d.path, 'charts'))) return 'codename';
  }
  if (r.filesIn('data/characters', 'xml').length) return 'codename';
  if (r.filesIn('data/characters', 'json').length && r.dir('data/levels')) return 'vslice';
  if (r.file('pack.json') || r.dir('characters') || r.dir('weeks')) return 'psych';
  return 'legacy';
}

/**
 * Walk the top of the tree for "assets" / "mods" / "addons" folders.
 * @returns {{ assets: string[], mods: string[] }}
 */
function findTopDirs(vfs) {
  const assets = [];
  const mods = [];
  const queue = [['', 0]];
  while (queue.length) {
    const [dir, depth] = queue.shift();
    for (const d of vfs.listDirs(dir)) {
      const n = d.name.toLowerCase();
      if (n === 'assets' && looksLikeAssets(vfs, d.path)) { assets.push(d.path); continue; }
      if ((n === 'mods' || n === 'addons') && vfs.listDirs(d.path).length) { mods.push(d.path); continue; }
      if (CONTENT_DIRS.has(n)) continue; // don't dig into content
      if (depth < 4) queue.push([d.path, depth + 1]);
    }
  }
  // prefer the shallowest assets folder (e.g. ignore export/release/.../assets duplicates)
  assets.sort((a, b) => a.split('/').length - b.split('/').length);
  const minDepth = assets.length ? assets[0].split('/').length : 0;
  return { assets: assets.filter((a) => a.split('/').length === minDepth), mods };
}

async function readPack(vfs, dir) {
  const info = { name: '', description: '', color: null, runsGlobally: false, icon: null };
  const pack = vfs.resolve(joinPath(dir, 'pack.json'));
  if (pack) {
    try {
      const j = await vfs.json(pack);
      info.name = j.name || '';
      info.description = j.description || '';
      info.runsGlobally = !!j.runsGlobally;
      if (Array.isArray(j.color)) info.color = j.color;
    } catch (_) { /* ignore broken pack.json */ }
  }
  const poly = vfs.resolve(joinPath(dir, '_polymod_meta.json'));
  if (poly) {
    try {
      const j = await vfs.json(poly);
      info.name = info.name || j.title || '';
      info.description = info.description || j.description || '';
    } catch (_) { /* ignore */ }
  }
  // Codename: data/config/credits.xml etc. have no name; folder name is fine
  info.icon = vfs.resolve(joinPath(dir, 'pack.png')) || vfs.resolve(joinPath(dir, '_polymod_icon.png')) || null;
  return info;
}

let modCounter = 0;

/**
 * Scan a VFS for content.
 * @param {import('../vfs/vfs.js').VFS} vfs
 * @returns {Promise<{mods: import('./model.js').ModInfo[], notes: string[]}>}
 */
export async function scanContentRoots(vfs) {
  const notes = [];
  const { assets, mods } = findTopDirs(vfs);
  const base = assets.length ? baseChain(vfs, assets[0]) : [];
  const out = [];

  const makeMod = async (root, ownRoots, chain, isBase, globalRoot) => {
    const pack = await readPack(vfs, root);
    const engine = detectEngine(vfs, ownRoots);
    const fallbackName = isBase ? 'Base Game' : prettifyId(basename(root) || vfs.label);
    const lookup = [...ownRoots];
    if (globalRoot && globalRoot !== root && engine === 'psych') lookup.push(globalRoot);
    lookup.push(...chain.filter((c) => !lookup.includes(c)));
    return {
      id: `m${++modCounter}`,
      name: (pack.name || fallbackName).trim(),
      description: pack.description,
      engine,
      root,
      ownRoots,
      resolver: new Resolver(vfs, lookup),
      isBase,
      iconPath: pack.icon,
      color: pack.color,
      vfs,
      source: vfs.label,
    };
  };

  if (assets.length || mods.length) {
    if (base.length) out.push(await makeMod(assets[0], base, [], true, null));
    for (const m of mods) {
      if (looksLikeContent(vfs, m)) {
        // Psych lets you drop songs/characters straight into mods/
        const g = await makeMod(m, [m], base, false, null);
        g.name = 'Global mods folder';
        out.push(g);
      }
      for (const d of vfs.listDirs(m)) {
        if (!looksLikeContent(vfs, d.path)) continue;
        out.push(await makeMod(d.path, [d.path], base, false, m));
      }
    }
    if (!base.length) notes.push('No base game "assets" folder was found, so characters like bf and gf can only come from the mods themselves.');
  } else if (looksLikeContent(vfs, '')) {
    out.push(await makeMod('', [''], [], false, null));
  } else {
    // a folder of mods (e.g. the "mods" folder itself), possibly one level deeper
    const visit = async (dir, depth) => {
      for (const d of vfs.listDirs(dir)) {
        if (looksLikeContent(vfs, d.path)) out.push(await makeMod(d.path, [d.path], [], false, dir || null));
        else if (depth < 2) await visit(d.path, depth + 1);
      }
    };
    await visit('', 0);
  }

  // engines of base content inform the default for mods without own data
  const baseMod = out.find((m) => m.isBase);
  if (baseMod) for (const m of out) if (!m.isBase && m.engine === 'legacy') m.engine = baseMod.engine === 'legacy' ? 'psych' : baseMod.engine;
  return { mods: out, notes };
}
