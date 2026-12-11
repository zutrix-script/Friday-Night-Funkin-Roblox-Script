// Friday Night Funkin' V-Slice (0.3+) and Polymod mods.
//   data/songs/<id>/<id>-metadata[-variation].json
//   data/songs/<id>/<id>-chart[-variation].json
//   data/levels/*.json             weeks (song order)
//   data/characters/<id>.json      character definition
//   songs/<id>/Inst[-variation].ogg, Voices-<char>[-variation].ogg

import { LoadError, AUDIO_EXTS } from './model.js';
import { joinPath, stripExt, prettifyId, stripLibrary } from '../util/paths.js';

const DIFF_LABEL = (d) => d.replace(/\b\w/g, (c) => c.toUpperCase());
const RANK = { easy: 0, normal: 1, hard: 2, erect: 3, nightmare: 4 };

async function readLevels(mod) {
  const order = new Map();
  const vfs = mod.vfs;
  let i = 0;
  for (const root of mod.ownRoots) {
    const dir = joinPath(root, 'data/levels');
    for (const f of vfs.listFiles(dir, 'json')) {
      try {
        const j = await vfs.json(f.path);
        const name = j.name || prettifyId(stripExt(f.name));
        for (const s of j.songs || []) if (!order.has(String(s).toLowerCase())) order.set(String(s).toLowerCase(), { week: name, i: i++ });
      } catch (_) { /* ignore broken level */ }
    }
  }
  return order;
}

/** @param {import('./model.js').ModInfo} mod */
export async function discoverSongs(mod) {
  const vfs = mod.vfs;
  const levels = await readLevels(mod);
  const songs = [];
  for (const root of mod.ownRoots) {
    for (const d of vfs.listDirs(joinPath(root, 'data/songs'))) {
      const id = d.name;
      const files = vfs.listFiles(d.path, 'json');
      const metas = files.filter((f) => new RegExp(`^${escapeRe(id)}-metadata(-[^.]+)?\\.json$`, 'i').test(f.name));
      if (!metas.length) continue;
      const difficulties = [];
      let name = prettifyId(id);
      let artist = '';
      let characters = null;
      let bpm = null;
      const variations = [];
      for (const m of metas) {
        const vm = m.name.match(/-metadata(?:-([^.]+))?\.json$/i);
        const variation = vm && vm[1] ? vm[1] : 'default';
        let meta;
        try { meta = await vfs.json(m.path); } catch (err) {
          mod.issues?.push({ level: 'warning', message: `Broken metadata for "${id}" (${variation})`, detail: err.message, path: m.path });
          continue;
        }
        const chartName = variation === 'default' ? `${id}-chart.json` : `${id}-chart-${variation}.json`;
        const chart = vfs.resolve(joinPath(d.path, chartName));
        if (!chart) continue;
        variations.push({ id: variation, meta, metaPath: m.path, chart });
        if (variation === 'default' || !characters) {
          name = meta.songName || name;
          artist = meta.artist || '';
          const c = meta.playData?.characters || {};
          characters = { player: c.player || 'bf', opponent: c.opponent || 'dad', gf: c.girlfriend || 'gf', extras: [] };
          bpm = meta.timeChanges?.[0]?.bpm || null;
        }
        for (const diff of meta.playData?.difficulties || []) {
          const did = String(diff);
          const label = variation === 'default' ? DIFF_LABEL(did) : `${DIFF_LABEL(did)} (${DIFF_LABEL(variation)})`;
          const uid = variation === 'default' ? did : `${variation}:${did}`;
          if (!difficulties.some((x) => x.id === uid)) difficulties.push({ id: uid, label, chart, variation, diff: did });
        }
      }
      if (!difficulties.length) continue;
      difficulties.sort((a, b) => (a.variation === 'default' ? 0 : 1) - (b.variation === 'default' ? 0 : 1) || (RANK[a.diff] ?? 9) - (RANK[b.diff] ?? 9));
      const lvl = levels.get(id.toLowerCase());
      songs.push({
        key: id,
        name,
        artist,
        engine: 'vslice',
        difficulties,
        week: lvl ? lvl.week : null,
        icon: characters?.opponent || null,
        color: null,
        order: lvl ? lvl.i : 1e6 + songs.length,
        characters,
        bpm,
        data: { dir: d.path, variations },
      });
    }
  }
  songs.sort((a, b) => a.order - b.order);
  return songs;
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

export async function songMeta(mod, song) {
  return { name: song.name, bpm: song.bpm, characters: song.characters, stage: null };
}

/**
 * @param {object} chartJson   <id>-chart.json
 * @param {object} meta        <id>-metadata.json
 * @param {string} diff        difficulty id inside the variation
 */
export function parseChart(chartJson, meta, diff) {
  const notesByDiff = chartJson?.notes || {};
  let list = notesByDiff[diff];
  if (!Array.isArray(list)) {
    const key = Object.keys(notesByDiff).find((k) => k.toLowerCase() === String(diff).toLowerCase());
    list = key ? notesByDiff[key] : null;
  }
  if (!Array.isArray(list)) throw new LoadError(`The chart has no "${diff}" difficulty.`);
  const tc = Array.isArray(meta?.timeChanges) && meta.timeChanges.length ? meta.timeChanges : [{ t: 0, bpm: 100 }];
  const bpm = +tc[0].bpm || 100;
  const bpmChanges = tc.slice(1).map((c) => ({ time: +c.t || 0, bpm: +c.bpm || bpm })).filter((c) => c.time > 0);
  const c = meta?.playData?.characters || {};
  const lanes = [
    { id: 'opponent', side: 'opponent', characters: [c.opponent || 'dad'], notes: [], vocalsSuffix: '' },
    { id: 'player', side: 'player', characters: [c.player || 'bf'], notes: [], vocalsSuffix: '' },
    { id: 'gf', side: 'gf', characters: [c.girlfriend || 'gf'], notes: [], vocalsSuffix: '' },
  ];
  for (const n of list) {
    if (!n || !Number.isFinite(+n.t)) continue;
    const data = Math.floor(+n.d);
    if (!(data >= 0)) continue;
    const lane = Math.floor(data / 4) === 0 ? lanes[1] : Math.floor(data / 4) === 1 ? lanes[0] : null;
    if (!lane) continue;
    const kind = n.k ? String(n.k) : '';
    if (/hurt|mine|bomb/i.test(kind) && lane === lanes[1]) continue;
    lane.notes.push({
      t: +n.t,
      d: data % 4,
      len: Math.max(0, +n.l || 0),
      type: kind,
      suffix: kind && kind !== 'normal' && !/hurt|mine|bomb/i.test(kind) ? `-${kind}` : '',
      noAnim: /noanim/i.test(kind),
      hey: false,
    });
  }
  const events = [];
  for (const e of chartJson?.events || []) {
    if (!e || !Number.isFinite(+e.t)) continue;
    const v = e.v;
    if (e.e === 'PlayAnimation' && v && typeof v === 'object') {
      events.push({ t: +e.t, name: 'Play Animation', v1: v.anim || '', v2: v.target || 'bf', force: !!v.force });
    } else {
      events.push({ t: +e.t, name: String(e.e || ''), v1: v, v2: null });
    }
  }
  for (const l of lanes) l.notes.sort((a, b) => a.t - b.t);
  events.sort((a, b) => a.t - b.t);
  const speed = typeof chartJson?.scrollSpeed === 'object' ? (+chartJson.scrollSpeed[diff] || +chartJson.scrollSpeed.default || 1) : 1;
  return {
    format: 'vslice',
    title: meta?.songName || '',
    bpm,
    bpmChanges,
    speed,
    lanes,
    events,
    offset: +(meta?.offsets?.instrumental) || 0,
    sustainStyle: 'hold',
    holdFactor: 1,
    stage: meta?.playData?.stage || null,
    needsVoices: true,
    meta,
  };
}

export async function loadChart(mod, song, diffId) {
  const diff = song.difficulties.find((d) => d.id === diffId) || song.difficulties[0];
  const v = song.data.variations.find((x) => x.id === diff.variation);
  if (!v) throw new LoadError(`Missing metadata for ${diff.label}.`);
  let json;
  try { json = await mod.vfs.json(v.chart); } catch (err) {
    throw new LoadError(`Could not read the chart of "${song.name}".`, err.message, v.chart);
  }
  const chart = parseChart(json, v.meta, diff.diff);
  chart.difficulty = diff.id;
  chart.variation = diff.variation;
  return chart;
}

export function findAudio(mod, song, chart) {
  const r = mod.resolver;
  const variation = chart?.variation && chart.variation !== 'default' ? chart.variation : '';
  const sfx = variation ? `-${variation}` : '';
  const chars = chart?.meta?.playData?.characters || {};
  const instId = chars.instrumental ? `-${chars.instrumental}` : sfx;
  const id = song.key;
  const inst = r.fileExt(`songs/${id}/Inst${instId}`, AUDIO_EXTS) || r.fileExt(`songs/${id}/Inst${sfx}`, AUDIO_EXTS) || r.fileExt(`songs/${id}/Inst`, AUDIO_EXTS);
  const vocals = [];
  const pick = (ids, lane) => {
    for (const cid of ids) {
      const p = r.fileExt(`songs/${id}/Voices-${cid}${sfx}`, AUDIO_EXTS) || (sfx ? r.fileExt(`songs/${id}/Voices-${cid}`, AUDIO_EXTS) : null);
      if (p) { vocals.push({ path: p, lane }); return true; }
    }
    return false;
  };
  const playerIds = [...(Array.isArray(chars.playerVocals) ? chars.playerVocals : []), chars.player || 'bf'];
  const oppIds = [...(Array.isArray(chars.opponentVocals) ? chars.opponentVocals : []), chars.opponent || 'dad'];
  const gotP = pick(playerIds, 'player');
  const gotO = pick(oppIds, 'opponent');
  if (!gotP && !gotO) {
    const v = r.fileExt(`songs/${id}/Voices${sfx}`, AUDIO_EXTS) || r.fileExt(`songs/${id}/Voices`, AUDIO_EXTS);
    if (v) vocals.push({ path: v, lane: 'all' });
  }
  return { inst, vocals, folder: id };
}

/** V-Slice character JSON -> normalized CharacterDef. */
export async function loadCharacter(mod, name) {
  const path = mod.resolver.file(`data/characters/${name}.json`);
  if (!path) return null;
  let j;
  try { j = await mod.vfs.json(path); } catch (err) {
    throw new LoadError(`Character "${name}" has a broken file.`, err.message, path);
  }
  if (!Array.isArray(j.animations)) return null;
  const renderType = String(j.renderType || 'sparrow').toLowerCase();
  const assetPath = stripLibrary(String(j.assetPath || `characters/${name}`));
  const atlasPaths = [assetPath];
  for (const a of j.animations) if (a.assetPath) {
    const p = stripLibrary(String(a.assetPath));
    if (!atlasPaths.includes(p)) atlasPaths.push(p);
  }
  return {
    name,
    engine: 'vslice',
    sourcePath: path,
    imagePaths: atlasPaths.map((p) => `images/${p}`),
    renderType: renderType.includes('animate') ? 'animate' : renderType.includes('packer') ? 'packer' : 'auto',
    scale: +j.scale || 1,
    flipX: !!j.flipX,
    isPlayerData: null,
    antialiasing: !j.isPixel,
    singDuration: +j.singTime || 8,
    danceEvery: +j.danceEvery || 1,
    offsetsScaled: true,
    position: Array.isArray(j.offsets) ? j.offsets.map(Number) : [0, 0],
    healthIcon: j.healthIcon?.id || name,
    healthColor: null,
    vocalsFile: '',
    animations: j.animations.map((a) => ({
      name: String(a.name ?? ''),
      prefix: String(a.prefix ?? ''),
      indices: Array.isArray(a.frameIndices) && a.frameIndices.length ? a.frameIndices.map((v) => Math.floor(+v)) : null,
      fps: +a.frameRate || 24,
      loop: !!a.looped,
      offset: Array.isArray(a.offsets) ? [+a.offsets[0] || 0, +a.offsets[1] || 0] : [0, 0],
      atlas: a.assetPath ? atlasPaths.indexOf(stripLibrary(String(a.assetPath))) : null,
      flipX: !!a.flipX,
      flipY: !!a.flipY,
    })).filter((a) => a.name),
  };
}

