// Everything one song performance needs, loaded from the mod: the chart, the
// music (instrumental + vocals + countdown), and the cast with their sprite
// sheets. Nothing here touches three.js, so it can be tested on its own.

import { Conductor } from './conductor.js';
import { Performer } from './performer.js';
import { buildSpecials, chartEnd } from './timeline.js';
import { SongAudio } from '../audio/player.js';
import { loadCharacterAssets } from '../assets/character.js';
import { LoadError } from '../mods/model.js';
import { basename } from '../util/paths.js';

export const DEFAULT_CHARACTER = { player: 'bf', opponent: 'dad', gf: 'gf' };
export const SIDE_LABEL = { opponent: 'Opponent', player: 'Player', gf: 'Girlfriend', other: 'Extra' };

/**
 * @typedef {Object} Role
 * @property {string} id         'opponent' | 'player' | 'gf' | 'player#1' ...
 * @property {string} laneId
 * @property {string} side
 * @property {string} label
 * @property {string} chartName  character the chart asks for
 * @property {string} name       character that will be shown (user choice)
 * @property {{t:number,name:string}[]} changes
 * @property {boolean} hidden
 */

/**
 * Who stands where, from the chart and the user's picks.
 * @param {import('../mods/model.js').Chart} chart
 * @param {Record<string,string|null>} [choices]  role id -> character ('' hides the role)
 * @returns {Role[]}
 */
export function planCast(chart, choices = {}) {
  const { changes } = buildSpecials(chart);
  const roles = [];
  for (const lane of chart.lanes) {
    const names = lane.characters.length ? lane.characters : (DEFAULT_CHARACTER[lane.side] ? [DEFAULT_CHARACTER[lane.side]] : []);
    if (!names.length && !lane.notes.length) continue;
    names.forEach((chartName, i) => {
      const id = i === 0 ? lane.id : `${lane.id}#${i}`;
      const pick = choices[id];
      const sideLabel = SIDE_LABEL[lane.side] || SIDE_LABEL.other;
      roles.push({
        id,
        laneId: lane.id,
        side: lane.side,
        label: i === 0 ? sideLabel : `${sideLabel} ${i + 1}`,
        chartName: String(chartName),
        name: pick ? String(pick) : String(chartName),
        changes: i === 0 ? changes.filter((c) => c.lane === lane.id).map((c) => ({ t: c.t, name: c.name })) : [],
        hidden: pick === '',
      });
    });
  }
  // like the game: when GF herself is the opponent (Tutorial), the extra GF is hidden
  const opp = roles.find((r) => r.side === 'opponent');
  const gf = roles.find((r) => r.side === 'gf');
  const gfLane = gf && chart.lanes.find((l) => l.id === gf.laneId);
  if (opp && gf && gfLane && !gfLane.notes.length && choices[gf.id] === undefined) {
    const o = opp.name.toLowerCase();
    if (o === gf.name.toLowerCase() || /^gf/.test(o)) gf.hidden = true;
  }
  return roles;
}

/** In-game horizontal flip and left/right swap of a character in a role. */
export function roleOrientation(def, role, modEngine) {
  const isPlayer = role.side === 'player';
  // Psych, V-Slice, Codename and the base game all flip player characters
  const flipX = !!def.flipX !== isPlayer;
  let swapLR = false;
  if (def.engine === 'codename' && typeof def.isPlayerData === 'boolean') swapLR = def.isPlayerData !== isPlayer;
  else if (modEngine === 'legacy' && isPlayer && !/^bf/i.test(def.name)) swapLR = true;
  return { flipX, swapLR };
}

/** Which way the (flipped) sprite looks on screen: +1 right, -1 left, 0 at you. */
export function roleFacing(role) {
  if (role.side === 'opponent') return 1;
  if (role.side === 'player') return -1;
  return 0;
}

function aborted(signal) {
  if (signal && signal.aborted) throw new DOMException('Loading was cancelled.', 'AbortError');
}

/**
 * Load a song for playing.
 * @param {import('../mods/library.js').ModLibrary} library
 * @param {import('../mods/model.js').SongEntry} song
 * @param {{difficulty?:string, choices?:Record<string,string>, maxTextureSize?:number,
 *          onProgress?:(label:string, frac:number)=>void, signal?:AbortSignal}} opts
 */
export async function prepareBattle(library, song, opts = {}) {
  const progress = opts.onProgress || (() => {});
  const signal = opts.signal;
  const mod = song.mod;
  const warnings = [];

  progress('Reading the chart…', 0.02);
  await library.ensureMeta(song);
  const chart = await library.loadChart(song, opts.difficulty);
  aborted(signal);
  const conductor = new Conductor(chart.bpm, chart.bpmChanges);
  const { specials } = buildSpecials(chart);
  const roles = planCast(chart, opts.choices || {});

  // ---- characters (each distinct name loaded once) ----
  const wanted = new Map(); // lower name -> display name
  for (const r of roles) {
    if (r.hidden) continue;
    for (const n of [r.name, ...r.changes.map((c) => c.name)]) if (!wanted.has(n.toLowerCase())) wanted.set(n.toLowerCase(), n);
  }
  /** @type {Map<string, Promise<import('../assets/character.js').CharacterAssets>>} */
  const jobs = new Map();
  const loadChar = (name) => {
    const k = name.toLowerCase();
    if (!jobs.has(k)) {
      jobs.set(k, (async () => {
        // a plain name from the song's mod, or another mod's character / sprite sheet
        const { mod: from, def } = await library.resolveRef(mod, name);
        aborted(signal);
        // the definition may be shared (cache): give each load its own copy
        const own = { ...def, animations: def.animations.map((a) => ({ ...a })) };
        const assets = await loadCharacterAssets(from, own, { maxTextureSize: opts.maxTextureSize || 4096 });
        assets.mod = from;
        return assets;
      })());
    }
    return jobs.get(k);
  };

  let charDone = 0;
  const charTotal = Math.max(1, wanted.size);
  const tickChar = () => { charDone++; progress('Loading characters…', 0.08 + 0.42 * (charDone / charTotal)); };
  progress('Loading characters…', 0.08);
  /** @type {Map<string, Map<string, {name:string, assets:object}>>} role id -> loaded characters */
  const cast = new Map();
  const results = new Map();
  await Promise.all([...wanted.values()].map((n) => loadChar(n).then(
    (a) => { results.set(n.toLowerCase(), { ok: true, assets: a }); tickChar(); },
    (e) => { results.set(n.toLowerCase(), { ok: false, error: e }); tickChar(); },
  )));
  aborted(signal);

  const describe = (e) => (e instanceof LoadError ? `${e.message}${e.detail ? ` ${e.detail}` : ''}` : (e?.message || String(e)));
  for (const r of roles) {
    const loaded = new Map();
    cast.set(r.id, loaded);
    if (r.hidden) continue;
    let main = results.get(r.name.toLowerCase());
    if (!main.ok) {
      // fall back: the chart's own pick, then the base game character for this side
      const tries = [r.chartName, DEFAULT_CHARACTER[r.side]].filter((n) => n && n.toLowerCase() !== r.name.toLowerCase());
      let used = null;
      for (const n of tries) {
        try {
          const a = await loadChar(n);
          used = n;
          main = { ok: true, assets: a };
          break;
        } catch (_) { /* next */ }
      }
      if (used) {
        warnings.push(`${r.label}: couldn't load "${library.refLabel(r.name)}" (${describe(results.get(r.name.toLowerCase()).error)}). Showing "${used}" instead.`);
        r.name = used;
      } else {
        warnings.push(`${r.label}: couldn't load "${library.refLabel(r.name)}". ${describe(results.get(r.name.toLowerCase()).error)}`);
        r.hidden = true;
        continue;
      }
    }
    loaded.set(r.name.toLowerCase(), { name: r.name, label: main.assets.def.name, assets: main.assets });
    for (const w of main.assets.warnings) warnings.push(`${main.assets.def.name}: ${w}`);
    for (const c of r.changes) {
      const res = results.get(c.name.toLowerCase());
      if (res && res.ok) loaded.set(c.name.toLowerCase(), { name: c.name, label: res.assets.def.name, assets: res.assets });
      else if (res && !loaded.has(c.name.toLowerCase())) warnings.push(`Character change to "${c.name}" skipped: ${describe(res.error)}`);
    }
  }
  if (!roles.some((r) => !r.hidden)) {
    throw new LoadError(`None of the characters of "${song.name}" could be loaded.`, warnings.join('\n'));
  }

  // ---- music ----
  progress('Loading the music…', 0.5);
  const defOf = (side) => {
    const r = roles.find((x) => x.side === side);
    return r ? cast.get(r.id)?.get(r.name.toLowerCase())?.assets.def : null;
  };
  const files = library.findAudio(song, chart, { player: defOf('player'), opponent: defOf('opponent') });
  if (!files.inst) {
    throw new LoadError(`The music of "${song.name}" is missing.`, `Expected songs/${files.folder}/Inst.ogg in "${mod.name}".`, `songs/${files.folder}`);
  }
  const vfs = mod.vfs;
  const read = async (path) => ({ blob: await vfs.blob(path), name: basename(path), path });
  const inst = await read(files.inst);
  const vocals = [];
  for (const v of files.vocals) {
    try { vocals.push({ ...(await read(v.path)), lane: v.lane }); } catch (err) { warnings.push(`Vocals ${basename(v.path)} could not be read: ${err.message}`); }
  }
  if (!files.vocals.length && chart.needsVoices !== false) warnings.push('No vocal track found; playing the instrumental only.');
  const sfx = {};
  for (const n of ['intro3', 'intro2', 'intro1', 'introGo']) {
    const p = library.findSound(mod, n);
    if (p) { try { sfx[n] = await read(p); } catch (_) { /* optional */ } }
  }
  aborted(signal);
  const audio = new SongAudio();
  audio.chartOffset = chart.offset || 0;
  try {
    const w = await audio.load({ inst, vocals, sfx }, (f) => progress('Decoding the music…', 0.55 + 0.4 * f));
    warnings.push(...w);
  } catch (err) {
    audio.dispose();
    throw new LoadError(`The music of "${song.name}" can't be played on this device.`, err.message, files.inst);
  }
  if (signal?.aborted) { audio.dispose(); aborted(signal); }

  // countdown pictures (ready / set / go) if the mod has them
  const countdown = {};
  for (const n of ['ready', 'set', 'go']) {
    const p = mod.resolver.fileExt(`images/${n}`, ['png']);
    if (p) { try { countdown[n] = URL.createObjectURL(await vfs.blob(p)); } catch (_) { /* optional */ } }
  }

  const end = Math.max(1000, audio.duration || chartEnd(chart));
  progress('Ready', 1);
  return {
    song, chart, conductor, specials, roles, cast, audio, warnings, end, countdown,
    difficulty: chart.difficulty || opts.difficulty,
    crochet: conductor.crochetAt(0),
    /** song time to start at, with the 3-2-1-Go countdown */
    startTime: -conductor.crochetAt(0) * 5,
    audioFiles: { inst: files.inst, vocals: files.vocals.map((v) => v.path) },
    dispose() {
      audio.dispose();
      for (const u of Object.values(countdown)) URL.revokeObjectURL(u);
      for (const m of cast.values()) for (const e of m.values()) for (const img of e.assets.images) { try { img.bitmap.close(); } catch (_) { /* ignore */ } }
    },
  };
}

/** The animation driver for one character in one role. */
export function createPerformer(battle, role, assets, modEngine) {
  const clips = assets.clips;
  const anims = {
    has: (n) => clips.has(n),
    info: (n) => {
      const c = clips.get(n);
      return c ? { frames: c.frames.length, fps: c.fps, loop: c.loop } : null;
    },
  };
  const def = assets.def;
  const { swapLR } = roleOrientation(def, role, modEngine);
  const p = new Performer({
    anims,
    conductor: battle.conductor,
    style: battle.chart.sustainStyle,
    holdFactor: battle.chart.holdFactor,
    singDuration: def.singDuration,
    danceEvery: def.danceEvery,
    swapLR,
    isGF: role.side === 'gf',
  });
  const lane = battle.chart.lanes.find((l) => l.id === role.laneId);
  p.setTimeline(lane ? lane.notes : [], battle.specials.get(role.laneId) || []);
  return p;
}
