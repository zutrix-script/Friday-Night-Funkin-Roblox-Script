// Psych Engine (0.4 - 1.0) and legacy base-game / Kade charts.
//   weeks/*.json                  week list with songs, icons, colors
//   data/<song>/<song>[-diff].json chart ({ song: {...} } or psych_v1 root)
//   data/<song>/events.json       separate events
//   songs/<song>/Inst.ogg, Voices.ogg, Voices-Player.ogg, Voices-Opponent.ogg
//   characters/<name>.json        character definition
//   images/<image>.png + .xml     Sparrow atlas (or .txt packer / .json)

import { LoadError, PSYCH_DEFAULT_NOTE_TYPES, AUDIO_EXTS } from './model.js';
import { formatSongPath, formatSongPathAll, stripExt, basename, prettifyId, joinPath } from '../util/paths.js';

const NON_SONG_DATA_DIRS = new Set(['songs', 'characters', 'levels', 'stages', 'weeks', 'notetypes', 'events', 'players', 'freeplay', 'config', 'dialogue', 'ui', 'notestyles', 'scripts']);
const DIFF_LABEL = (d) => d.replace(/\b\w/g, (c) => c.toUpperCase());

function rgbToHex(c) {
  if (!Array.isArray(c) || c.length < 3) return null;
  return '#' + c.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(+v || 0))).toString(16).padStart(2, '0')).join('');
}

/** Read weeks (ordered by weekList.txt when present). */
async function readWeeks(mod) {
  const r = mod.resolver;
  const vfs = mod.vfs;
  const weeks = [];
  for (const root of mod.ownRoots) {
    const dir = joinPath(root, 'weeks');
    if (!vfs.isDir(dir)) continue;
    let files = vfs.listFiles(dir, 'json');
    const listPath = vfs.resolve(joinPath(dir, 'weekList.txt'));
    if (listPath) {
      try {
        const order = (await vfs.text(listPath)).split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean);
        files.sort((a, b) => {
          const ia = order.indexOf(stripExt(a.name).toLowerCase());
          const ib = order.indexOf(stripExt(b.name).toLowerCase());
          return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
        });
      } catch (_) { /* ignore */ }
    }
    for (const f of files) {
      try {
        const j = await vfs.json(f.path);
        if (!Array.isArray(j.songs)) continue;
        weeks.push({ id: stripExt(f.name), json: j });
      } catch (err) {
        mod.issues?.push({ level: 'warning', message: `Could not read week file ${f.name}`, detail: err.message, path: f.path });
      }
    }
  }
  void r;
  return weeks;
}

function chartDifficulties(vfs, dir, key) {
  const out = [];
  const files = vfs.listFiles(dir, 'json');
  const k = key.toLowerCase();
  for (const f of files) {
    const n = stripExt(f.name).toLowerCase();
    if (n === 'events' || n.endsWith('-metadata') || n === 'meta' || n.endsWith('-chart')) continue;
    let id;
    if (n === k) id = 'normal';
    else if (n.startsWith(k + '-')) id = n.slice(k.length + 1);
    else id = n;
    if (out.some((d) => d.id === id)) continue;
    out.push({ id, label: DIFF_LABEL(id), chart: f.path });
  }
  const rank = { easy: 0, normal: 1, hard: 2, erect: 3, nightmare: 4 };
  out.sort((a, b) => (rank[a.id] ?? 10) - (rank[b.id] ?? 10) || a.id.localeCompare(b.id));
  return out;
}

/**
 * Find all Psych/legacy songs in a mod.
 * @param {import('./model.js').ModInfo} mod
 */
export async function discoverSongs(mod) {
  const vfs = mod.vfs;
  const songs = [];
  const seen = new Set();
  const weeks = await readWeeks(mod);

  // data folders that hold charts
  const dataDirs = new Map(); // lower key -> path
  for (const root of mod.ownRoots) {
    const dataRoot = joinPath(root, 'data');
    for (const d of vfs.listDirs(dataRoot)) {
      const n = d.name.toLowerCase();
      if (NON_SONG_DATA_DIRS.has(n)) continue;
      if (!vfs.listFiles(d.path, 'json').length) continue;
      if (!dataDirs.has(n)) dataDirs.set(n, d.path);
    }
  }

  const add = (displayName, key, extra) => {
    const dir = dataDirs.get(key.toLowerCase());
    if (!dir || seen.has(key.toLowerCase())) return;
    const diffs = chartDifficulties(vfs, dir, basename(dir));
    if (!diffs.length) return;
    seen.add(key.toLowerCase());
    songs.push({
      key: basename(dir),
      name: displayName,
      artist: '',
      engine: 'psych',
      difficulties: diffs,
      week: extra.week || null,
      icon: extra.icon || null,
      color: extra.color || null,
      order: songs.length,
      data: { dataDir: dir },
    });
  };

  weeks.forEach((w) => {
    const weekName = w.json.weekName || w.json.storyName || prettifyId(w.id);
    for (const s of w.json.songs) {
      const name = Array.isArray(s) ? s[0] : s;
      if (!name) continue;
      const icon = Array.isArray(s) ? s[1] : null;
      const color = Array.isArray(s) ? rgbToHex(s[2]) : null;
      const key = [formatSongPath(name), formatSongPathAll(name), String(name).toLowerCase()].find((k) => dataDirs.has(k.toLowerCase()));
      if (key) add(String(name), key, { week: weekName, icon, color });
    }
  });
  // songs that are not listed in any week
  for (const [k, dir] of dataDirs) {
    if (!seen.has(k)) add(prettifyId(basename(dir)), k, {});
  }
  return songs;
}

/** Pull the song object out of a Psych / legacy chart file. */
export function unwrapSong(json) {
  if (json && typeof json.song === 'object' && json.song !== null) return json.song;
  return json;
}

export function looksLikePsychChart(json) {
  const s = unwrapSong(json);
  return !!s && Array.isArray(s.notes) && (typeof s.bpm === 'number' || typeof s.bpm === 'string');
}

/** Quick metadata for the song list (characters, bpm). */
export async function songMeta(mod, song) {
  const diff = song.difficulties.find((d) => d.id === 'hard') || song.difficulties.find((d) => d.id === 'normal') || song.difficulties[0];
  const json = await mod.vfs.json(diff.chart);
  const s = unwrapSong(json);
  if (!looksLikePsychChart(json)) throw new LoadError(`"${basename(diff.chart)}" is not a chart this app understands.`, '', diff.chart);
  return {
    name: s.song && typeof s.song === 'string' ? s.song : song.name,
    bpm: +s.bpm || null,
    characters: {
      player: s.player1 || 'bf',
      opponent: s.player2 || 'dad',
      gf: s.gfVersion || s.player3 || s.gf || 'gf',
      extras: [],
    },
    stage: s.stage || null,
  };
}

function noteTypeName(t) {
  if (t === undefined || t === null) return '';
  if (typeof t === 'number') return PSYCH_DEFAULT_NOTE_TYPES[t] || '';
  return String(t);
}

/**
 * Parse a Psych / legacy chart into the normalized Chart.
 * @param {object} json
 * @param {object|null} eventsJson  data/<song>/events.json
 */
export function parseChart(json, eventsJson = null) {
  const s = unwrapSong(json);
  if (!s || !Array.isArray(s.notes)) throw new LoadError('This chart has no note sections.');
  const fmt = typeof s.format === 'string' ? s.format : '';
  const absolute = fmt.startsWith('psych_v1') && !fmt.includes('convert');
  const bpm = +s.bpm || 100;
  const speed = +s.speed || 1;

  const bpmChanges = [];
  let curBPM = bpm;
  let pos = 0;
  const lanes = {
    opponent: { id: 'opponent', side: 'opponent', characters: [s.player2 || 'dad'], notes: [], vocalsSuffix: '' },
    player: { id: 'player', side: 'player', characters: [s.player1 || 'bf'], notes: [], vocalsSuffix: '' },
    gf: { id: 'gf', side: 'gf', characters: [s.gfVersion || s.player3 || s.gf || 'gf'], notes: [], vocalsSuffix: '' },
  };
  const events = [];

  s.notes.forEach((sec) => {
    if (!sec) return;
    if (sec.changeBPM && +sec.bpm > 0 && +sec.bpm !== curBPM) {
      curBPM = +sec.bpm;
      bpmChanges.push({ time: pos, bpm: curBPM });
    }
    let beats = +sec.sectionBeats;
    if (!Number.isFinite(beats) || beats <= 0) beats = sec.lengthInSteps ? sec.lengthInSteps / 4 : 4;
    const steps = Math.round(beats * 4);
    const mustHit = !!sec.mustHitSection;
    for (const n of sec.sectionNotes || []) {
      if (!Array.isArray(n)) continue;
      const t = +n[0];
      const data = Math.floor(+n[1]);
      if (!Number.isFinite(t)) continue;
      if (data < 0) {
        // old Psych event notes: [time, -1, name, v1, v2]
        if (typeof n[2] === 'string') events.push({ t, name: n[2], v1: n[3] ?? '', v2: n[4] ?? '' });
        continue;
      }
      const column = data % 4;
      const gottaHit = absolute ? data < 4 : (data > 3 ? !mustHit : mustHit);
      const type = noteTypeName(n[3]);
      const len = Math.max(0, +n[2] || 0);
      const gfNote = (!!sec.gfSection && gottaHit === mustHit) || type === 'GF Sing';
      const alt = type === 'Alt Animation' || (!gottaHit && !!sec.altAnim && !sec.gfSection);
      if (type === 'Hurt Note' && gottaHit) continue; // the bot never hits hurt notes
      const note = { t, d: column, len, type, suffix: alt ? '-alt' : '', noAnim: type === 'No Animation', hey: type === 'Hey!' };
      (gfNote ? lanes.gf : gottaHit ? lanes.player : lanes.opponent).notes.push(note);
    }
    pos += (60000 / curBPM / 4) * steps;
  });

  const addEvents = (list) => {
    if (!Array.isArray(list)) return;
    for (const e of list) {
      if (!Array.isArray(e)) continue;
      const t = +e[0];
      if (Array.isArray(e[1])) {
        for (const sub of e[1]) if (Array.isArray(sub)) events.push({ t, name: String(sub[0] ?? ''), v1: sub[1] ?? '', v2: sub[2] ?? '' });
      } else if (typeof e[1] === 'string') {
        events.push({ t, name: e[1], v1: e[2] ?? '', v2: e[3] ?? '' });
      }
    }
  };
  addEvents(s.events);
  if (eventsJson) {
    const es = unwrapSong(eventsJson);
    addEvents(es?.events);
    // events.json may also store old-style event notes in sections
    if (Array.isArray(es?.notes)) {
      for (const sec of es.notes) for (const n of sec?.sectionNotes || []) {
        if (Array.isArray(n) && +n[1] < 0 && typeof n[2] === 'string') events.push({ t: +n[0], name: n[2], v1: n[3] ?? '', v2: n[4] ?? '' });
      }
    }
  }

  for (const l of Object.values(lanes)) l.notes.sort((a, b) => a.t - b.t);
  events.sort((a, b) => a.t - b.t);

  return {
    format: absolute ? 'psych_v1' : (fmt || 'legacy'),
    title: typeof s.song === 'string' ? s.song : '',
    bpm,
    bpmChanges,
    speed,
    lanes: [lanes.opponent, lanes.player, lanes.gf],
    events,
    offset: 0,
    sustainStyle: 'retrigger',
    holdFactor: 1.1,
    stage: s.stage || null,
    needsVoices: s.needsVoices !== false,
  };
}

/** @param {import('./model.js').ModInfo} mod */
export async function loadChart(mod, song, diffId) {
  const diff = song.difficulties.find((d) => d.id === diffId) || song.difficulties[0];
  if (!diff) throw new LoadError(`"${song.name}" has no charts.`);
  let json;
  try {
    json = await mod.vfs.json(diff.chart);
  } catch (err) {
    throw new LoadError(`Could not read the ${diff.label} chart of "${song.name}".`, err.message, diff.chart);
  }
  if (!looksLikePsychChart(json)) throw new LoadError(`"${basename(diff.chart)}" is not a Psych/FNF chart.`, 'Expected a "song" object with "notes" and "bpm".', diff.chart);
  let events = null;
  const evPath = mod.vfs.resolve(joinPath(song.data.dataDir, 'events.json'));
  if (evPath) {
    try { events = await mod.vfs.json(evPath); } catch (_) { events = null; }
  }
  const chart = parseChart(json, events);
  chart.difficulty = diff.id;
  return chart;
}

/**
 * Find the audio files for a song.
 * Psych 1.0 can split vocals per character (Voices-Player / Voices-<vocals_file>).
 */
export function findAudio(mod, song, chart, chars) {
  const r = mod.resolver;
  const folders = [song.key, formatSongPath(song.name), formatSongPathAll(song.name)];
  let inst = null;
  let folder = null;
  for (const f of folders) {
    inst = r.fileExt(`songs/${f}/Inst`, AUDIO_EXTS);
    if (inst) { folder = f; break; }
  }
  if (!inst) return { inst: null, vocals: [], folder: folders[0] };
  const vocals = [];
  const dir = inst.slice(0, inst.lastIndexOf('/'));
  const files = mod.vfs.listFiles(dir).filter((f) => /^voices/i.test(f.name) && AUDIO_EXTS.includes(f.name.split('.').pop().toLowerCase()));
  const byName = (n) => files.find((f) => stripExt(f.name).toLowerCase() === n.toLowerCase());
  const playerFile = (chars?.player?.vocalsFile) || 'Player';
  const oppFile = (chars?.opponent?.vocalsFile) || 'Opponent';
  const p = byName(`Voices-${playerFile}`) || byName('Voices-Player');
  const o = byName(`Voices-${oppFile}`) || byName('Voices-Opponent');
  if (p || o) {
    if (p) vocals.push({ path: p.path, lane: 'player' });
    if (o) vocals.push({ path: o.path, lane: 'opponent' });
  } else {
    const v = byName('Voices');
    if (v) vocals.push({ path: v.path, lane: 'all' });
    else if (files.length) vocals.push({ path: files[0].path, lane: 'all' });
  }
  if (chart && chart.needsVoices === false) vocals.length = 0;
  return { inst, vocals, folder };
}

/**
 * Psych character JSON -> normalized CharacterDef.
 * @param {import('./model.js').ModInfo} mod
 */
export async function loadCharacter(mod, name) {
  const r = mod.resolver;
  const path = r.file(`characters/${name}.json`);
  if (!path) return null;
  let j;
  try {
    j = await mod.vfs.json(path);
  } catch (err) {
    throw new LoadError(`Character "${name}" has a broken file.`, err.message, path);
  }
  if (!Array.isArray(j.animations)) throw new LoadError(`Character "${name}" is not a Psych character file.`, 'No "animations" list.', path);
  const images = String(j.image || `characters/${name}`).split(',').map((s) => s.trim()).filter(Boolean);
  return {
    name,
    engine: 'psych',
    sourcePath: path,
    imagePaths: images.map((i) => `images/${i}`),
    renderType: 'auto',
    scale: +j.scale || 1,
    flipX: !!j.flip_x,
    isPlayerData: null,
    antialiasing: !j.no_antialiasing,
    singDuration: +j.sing_duration || 4,
    danceEvery: null,
    offsetsScaled: false,
    position: Array.isArray(j.position) ? j.position.map(Number) : [0, 0],
    healthIcon: j.healthicon || name,
    healthColor: rgbToHex(j.healthbar_colors) || null,
    vocalsFile: j.vocals_file || '',
    animations: j.animations.map((a) => ({
      name: String(a.anim ?? ''),
      prefix: String(a.name ?? ''),
      indices: Array.isArray(a.indices) && a.indices.length ? a.indices.map((v) => Math.floor(+v)) : null,
      fps: +a.fps || 24,
      loop: !!a.loop,
      offset: Array.isArray(a.offsets) ? [+a.offsets[0] || 0, +a.offsets[1] || 0] : [0, 0],
      atlas: null,
      flipX: false,
      flipY: false,
    })).filter((a) => a.name),
  };
}
