// Codename Engine mods.
//   songs/<song>/meta.json          name, bpm, icon, color, difficulties
//   songs/<song>/charts/<diff>.json strumLines (any number of characters!)
//   songs/<song>/song/Inst.ogg, Voices[suffix].ogg
//   data/characters/<name>.xml      character definition
//   data/freeplaySonglist.txt       song order

import { LoadError, AUDIO_EXTS } from './model.js';
import { joinPath, stripExt, prettifyId } from '../util/paths.js';
import { parseXML, findAll, attr } from '../util/xml.js';

const RANK = { easy: 0, normal: 1, hard: 2, erect: 3, nightmare: 4 };
const DIFF_LABEL = (d) => d.replace(/\b\w/g, (c) => c.toUpperCase());

/** @param {import('./model.js').ModInfo} mod */
export async function discoverSongs(mod) {
  const vfs = mod.vfs;
  const songs = [];
  let order = [];
  for (const root of mod.ownRoots) {
    const list = vfs.resolve(joinPath(root, 'data/freeplaySonglist.txt'));
    if (list) {
      try { order = (await vfs.text(list)).split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter((s) => s && !s.startsWith('#')); } catch (_) { /* ignore */ }
    }
    for (const d of vfs.listDirs(joinPath(root, 'songs'))) {
      const chartsDir = joinPath(d.path, 'charts');
      const charts = vfs.listFiles(chartsDir, 'json');
      if (!charts.length) continue;
      let meta = {};
      const metaPath = vfs.resolve(joinPath(d.path, 'meta.json'));
      if (metaPath) {
        try { meta = await vfs.json(metaPath); } catch (err) {
          mod.issues?.push({ level: 'warning', message: `Broken meta.json for "${d.name}"`, detail: err.message, path: metaPath });
        }
      }
      const difficulties = charts.map((f) => {
        const id = stripExt(f.name).toLowerCase();
        return { id, label: DIFF_LABEL(id), chart: f.path };
      }).sort((a, b) => (RANK[a.id] ?? 9) - (RANK[b.id] ?? 9) || a.id.localeCompare(b.id));
      const idx = order.indexOf(d.name.toLowerCase());
      songs.push({
        key: d.name,
        name: meta.displayName || meta.name || prettifyId(d.name),
        artist: meta.author || meta.artist || '',
        engine: 'codename',
        difficulties,
        week: null,
        icon: meta.icon || null,
        color: typeof meta.color === 'string' ? meta.color : null,
        order: idx >= 0 ? idx : 1e6 + songs.length,
        bpm: +meta.bpm || null,
        data: { dir: d.path, meta },
      });
    }
  }
  songs.sort((a, b) => a.order - b.order);
  return songs;
}

function laneSide(type, position) {
  const p = String(position || '').toLowerCase();
  if (p === 'girlfriend' || p === 'gf') return 'gf';
  if (type === 1) return 'player';
  if (type === 0) return 'opponent';
  return 'other';
}

export async function songMeta(mod, song) {
  const diff = song.difficulties.find((d) => d.id === 'hard') || song.difficulties.find((d) => d.id === 'normal') || song.difficulties[0];
  const j = await mod.vfs.json(diff.chart);
  const chars = { player: null, opponent: null, gf: null, extras: [] };
  for (const sl of j.strumLines || []) {
    const side = laneSide(+sl.type, sl.position);
    const names = (sl.characters || []).map(String);
    if (side === 'player' && !chars.player) chars.player = names[0];
    else if (side === 'opponent' && !chars.opponent) chars.opponent = names[0];
    else if (side === 'gf' && !chars.gf) chars.gf = names[0];
    else chars.extras.push(...names);
    if (names.length > 1) chars.extras.push(...names.slice(1));
  }
  return { name: song.name, bpm: +(j.meta?.bpm ?? song.data.meta?.bpm) || song.bpm, characters: chars, stage: j.stage || null };
}

export function parseChart(json, meta) {
  if (!json || !Array.isArray(json.strumLines)) throw new LoadError('Not a Codename chart (no "strumLines").');
  const m = { ...(meta || {}), ...(json.meta || {}) };
  const bpm = +m.bpm || 100;
  const noteTypes = Array.isArray(json.noteTypes) ? json.noteTypes.map(String) : [];
  const lanes = [];
  json.strumLines.forEach((sl, i) => {
    const side = laneSide(+sl.type, sl.position);
    const lane = {
      id: side === 'other' ? `lane${i}` : (lanes.some((l) => l.id === side) ? `${side}${i}` : side),
      side,
      characters: (sl.characters || []).map(String),
      notes: [],
      vocalsSuffix: sl.vocalsSuffix ? String(sl.vocalsSuffix) : '',
      index: i,
    };
    for (const n of sl.notes || []) {
      if (!n || !Number.isFinite(+n.time)) continue;
      const tIdx = Math.floor(+n.type || 0);
      const type = tIdx > 0 ? (noteTypes[tIdx - 1] || '') : '';
      if (/hurt|mine/i.test(type) && side === 'player') continue;
      lane.notes.push({
        t: +n.time,
        d: Math.floor(+n.id || 0) % 4,
        len: Math.max(0, +n.sLen || 0),
        type,
        suffix: /alt/i.test(type) ? '-alt' : '',
        noAnim: /no.?anim/i.test(type),
        hey: /hey/i.test(type),
      });
    }
    lane.notes.sort((a, b) => a.t - b.t);
    lanes.push(lane);
  });
  const events = [];
  const bpmChanges = [];
  for (const e of json.events || []) {
    if (!e || !Number.isFinite(+e.time)) continue;
    const params = Array.isArray(e.params) ? e.params : [];
    if (e.name === 'BPM Change' && +params[0] > 0) { bpmChanges.push({ time: +e.time, bpm: +params[0] }); continue; }
    if (e.name === 'Play Animation') {
      const lane = lanes.find((l) => l.index === Math.floor(+params[0] || 0));
      events.push({ t: +e.time, name: 'Play Animation', v1: String(params[1] ?? ''), v2: lane ? lane.id : 'opponent', force: params[2] !== false });
      continue;
    }
    if (e.name === 'Alt Animation Toggle') {
      const lane = lanes.find((l) => l.index === Math.floor(+params[2] || 0));
      events.push({ t: +e.time, name: 'Alt Idle Animation', v1: lane ? lane.id : 'opponent', v2: params[1] ? '-alt' : '', singAlt: !!params[0] });
      continue;
    }
    events.push({ t: +e.time, name: String(e.name || ''), v1: params[0], v2: params[1] });
  }
  bpmChanges.sort((a, b) => a.time - b.time);
  events.sort((a, b) => a.t - b.t);
  return {
    format: 'codename',
    title: m.displayName || m.name || '',
    bpm,
    bpmChanges,
    speed: +json.scrollSpeed || 1,
    lanes,
    events,
    offset: 0,
    sustainStyle: 'retrigger',
    holdFactor: 1,
    stage: json.stage || null,
    needsVoices: m.needsVoices !== false,
  };
}

export async function loadChart(mod, song, diffId) {
  const diff = song.difficulties.find((d) => d.id === diffId) || song.difficulties[0];
  let json;
  try { json = await mod.vfs.json(diff.chart); } catch (err) {
    throw new LoadError(`Could not read the ${diff.label} chart of "${song.name}".`, err.message, diff.chart);
  }
  const chart = parseChart(json, song.data.meta);
  chart.difficulty = diff.id;
  return chart;
}

export function findAudio(mod, song, chart) {
  const vfs = mod.vfs;
  const dir = joinPath(song.data.dir, 'song');
  const r = mod.resolver;
  const diff = chart?.difficulty || '';
  const find = (base) => {
    for (const e of AUDIO_EXTS) {
      const p = vfs.resolve(joinPath(dir, `${base}.${e}`));
      if (p) return p;
    }
    return null;
  };
  const inst = (diff && find(`Inst-${diff}`)) || find('Inst') || r.fileExt(`songs/${song.key}/song/Inst`, AUDIO_EXTS);
  const vocals = [];
  if (chart?.needsVoices !== false) {
    const suffixes = new Set((chart?.lanes || []).map((l) => l.vocalsSuffix).filter(Boolean));
    for (const s of suffixes) {
      const p = (diff && find(`Voices${s}-${diff}`)) || find(`Voices${s}`);
      const lane = chart.lanes.find((l) => l.vocalsSuffix === s);
      if (p) vocals.push({ path: p, lane: lane ? lane.id : 'all' });
    }
    const main = (diff && find(`Voices-${diff}`)) || find('Voices');
    if (main) vocals.push({ path: main, lane: 'all' });
  }
  return { inst, vocals, folder: song.key };
}

/** Parse "0..14" or "0,1,2" index lists. */
export function parseIndices(s) {
  if (!s) return null;
  const out = [];
  for (const part of String(s).split(',')) {
    const p = part.trim();
    const m = p.match(/^(-?\d+)\s*\.\.\s*(-?\d+)$/);
    if (m) {
      const a = +m[1]; const b = +m[2];
      const step = a <= b ? 1 : -1;
      for (let i = a; step > 0 ? i <= b : i >= b; i += step) out.push(i);
    } else if (p !== '' && Number.isFinite(+p)) out.push(Math.floor(+p));
  }
  return out.length ? out : null;
}

const bool = (v, d = false) => (v === undefined ? d : String(v).toLowerCase() === 'true');

/** Codename character XML -> normalized CharacterDef. */
export async function loadCharacter(mod, name) {
  const path = mod.resolver.file(`data/characters/${name}.xml`);
  if (!path) return null;
  let root;
  try {
    root = parseXML(await mod.vfs.text(path));
  } catch (err) {
    throw new LoadError(`Character "${name}" has a broken XML file.`, err.message, path);
  }
  const c = findAll(root, 'character')[0];
  if (!c) throw new LoadError(`"${name}.xml" has no <character> element.`, '', path);
  const sprite = attr(c, 'sprite', name);
  const anims = findAll(c, 'anim').map((a) => ({
    name: attr(a, 'name', ''),
    prefix: attr(a, 'anim', ''),
    indices: parseIndices(attr(a, 'indices')),
    fps: +attr(a, 'fps', 24) || 24,
    loop: bool(attr(a, 'loop')),
    offset: [+attr(a, 'x', 0) || 0, +attr(a, 'y', 0) || 0],
    atlas: null,
    flipX: false,
    flipY: false,
  })).filter((a) => a.name);
  return {
    name,
    engine: 'codename',
    sourcePath: path,
    imagePaths: [`images/characters/${sprite}`],
    renderType: 'auto',
    scale: +attr(c, 'scale', 1) || 1,
    flipX: bool(attr(c, 'flipX')),
    isPlayerData: bool(attr(c, 'isPlayer')),
    antialiasing: bool(attr(c, 'antialiasing'), true),
    singDuration: +attr(c, 'holdTime', 4) || 4,
    danceEvery: +attr(c, 'interval', 0) || null,
    offsetsScaled: true,
    position: [+attr(c, 'x', 0) || 0, +attr(c, 'y', 0) || 0],
    healthIcon: attr(c, 'icon', name),
    healthColor: attr(c, 'color', null),
    vocalsFile: '',
    animations: anims,
  };
}
