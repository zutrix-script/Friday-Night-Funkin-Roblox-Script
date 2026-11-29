// Funkin' AR: original songs, written as patterns and compiled into a step grid.
// Each song is a call-and-response battle: the opponent sings a phrase,
// then Kiko answers it, and everyone sings together near the end.

import { VOICES } from './audio.js';

const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
};

export const SONGS = [
  {
    id: 'neon-alley',
    title: 'Neon Alley',
    bpm: 108,
    difficulty: 'Easy',
    level: 1,
    cast: ['nova'],
    bench: 'snapz',
    blurb: 'A late-night synth groove under buzzing signs.',
    key: 57, // A
    scale: 'minor',
    chords: [0, 5, 2, 6], // Am F C G
    swing: 0,
    seed: 11,
    verses: 6,
    drums: {
      kick: 'x.....x...x.....',
      snare: '....x.......x...',
      hat: 'x.o.x.o.x.o.x.o.',
      ohat: '..............x.',
    },
    bassTone: { wave: 'triangle', cut: 900, q: 2, sub: 0.8 },
    bass: [[0, 0, 3], [3, 0, 1], [6, 0, 2], [8, 4, 2], [10, 0, 2], [12, 7, 2], [14, 4, 2]],
    arp: 'intro',
    rhythms: [
      [[0, 2], [2, 2], [4, 2], [6, 2], [8, 4], [12, 4], [16, 2], [18, 2], [20, 2], [22, 2], [24, 6]],
      [[0, 3], [3, 3], [6, 2], [8, 2], [10, 2], [12, 4], [16, 2], [18, 2], [20, 4], [24, 4], [28, 4]],
      [[2, 2], [4, 2], [6, 2], [8, 6], [16, 2], [18, 2], [20, 2], [22, 2], [24, 2], [26, 6]],
      [[0, 4], [4, 2], [6, 2], [8, 4], [12, 2], [14, 2], [16, 4], [20, 4], [24, 8]],
    ],
  },
  {
    id: 'swamp-static',
    title: 'Swamp Static',
    bpm: 132,
    difficulty: 'Normal',
    level: 2,
    cast: ['snapz'],
    bench: 'nova',
    blurb: 'Gritty, swung bass straight out of the bayou.',
    key: 50, // D
    scale: 'dorian',
    chords: [0, 3, 0, 4], // Dm G Dm Am
    swing: 0.16,
    seed: 23,
    verses: 6,
    drums: {
      kick: 'x..x..x...x..x..',
      snare: '....x.......x...',
      hat: 'x.xox.xox.xox.xo',
      ohat: '',
    },
    bassTone: { wave: 'sawtooth', cut: 520, q: 7, sub: 1 },
    bass: [[0, 0, 2], [3, 0, 1], [6, 7, 1], [7, 0, 2], [10, 2, 1], [11, 3, 2], [14, 4, 2]],
    arp: '',
    rhythms: [
      [[0, 1], [1, 1], [3, 2], [6, 2], [8, 1], [10, 2], [12, 4], [16, 1], [17, 1], [19, 2], [22, 2], [24, 2], [26, 2], [28, 4]],
      [[0, 2], [3, 1], [4, 2], [6, 1], [7, 3], [12, 2], [14, 2], [16, 2], [19, 1], [20, 2], [22, 2], [24, 8]],
      [[2, 1], [3, 1], [4, 2], [6, 2], [8, 2], [10, 2], [11, 1], [12, 4], [18, 2], [20, 2], [22, 1], [23, 1], [24, 4], [28, 2], [30, 2]],
    ],
  },
  {
    id: 'full-voltage',
    title: 'Full Voltage',
    bpm: 160,
    difficulty: 'Hard',
    level: 3,
    cast: ['nova', 'snapz'],
    bench: null,
    blurb: 'Tag-team finale. Nova and Snapz trade lines against Kiko.',
    key: 52, // E
    scale: 'minor',
    chords: [0, 5, 6, 4], // Em C D Bm
    swing: 0,
    seed: 37,
    verses: 8,
    drums: {
      kick: 'x...x...x...x...',
      snare: '....x.......x...',
      clap: '....x.......x...',
      hat: 'xoxoxoxoxoxoxoxo',
      ohat: '..x...x...x...x.',
    },
    bassTone: { wave: 'sawtooth', cut: 800, q: 6, sub: 0.7 },
    bass: [[0, 0, 1], [2, 7, 1], [4, 0, 1], [6, 7, 1], [8, 0, 1], [10, 7, 1], [12, 0, 1], [14, 7, 1]],
    arp: 'all',
    rhythms: [
      [[0, 1], [1, 1], [2, 2], [4, 1], [5, 1], [6, 2], [8, 2], [10, 2], [12, 4], [16, 1], [17, 1], [18, 2], [20, 1], [21, 1], [22, 2], [24, 2], [26, 2], [28, 4]],
      [[0, 2], [2, 1], [3, 1], [4, 2], [6, 2], [8, 1], [9, 1], [10, 1], [11, 1], [12, 4], [16, 2], [18, 2], [20, 2], [22, 2], [24, 8]],
      [[0, 2], [2, 2], [4, 1], [5, 1], [6, 1], [7, 1], [8, 4], [14, 2], [16, 1], [17, 1], [18, 1], [19, 1], [20, 4], [24, 2], [26, 2], [28, 4]],
    ],
  },
];

export const CHARACTER_INFO = {
  kiko: {
    name: 'Kiko',
    role: 'The challenger',
    color: '#ff7a1a',
    bio: 'Fox-hood kid with oversized headphones and zero stage fright. Answers every line note for note.',
    voice: 'Bright square-wave chirps',
  },
  nova: {
    name: 'Nova',
    role: 'Orbit-pop diva',
    color: '#ff3fae',
    bio: 'Came back from a moon tour still wearing the suit. Her glass helmet reflects the room you are in.',
    voice: 'Airy triangle-wave melodies',
  },
  snapz: {
    name: 'Snapz',
    role: 'Bayou boss',
    color: '#3fa34d',
    bio: 'Gold chain, mirror shades, a bassline you feel in your teeth. Never takes the shades off.',
    voice: 'Gritty, overdriven growl',
  },
  unit7: {
    name: 'Unit-7',
    role: 'Resident DJ',
    color: '#19c3c3',
    bio: 'Retired arcade cabinet turned DJ. Its screen face reacts to every beat, and its glow lights the booth.',
    voice: 'Drum machine and turntables',
  },
};

// Small, fast seeded PRNG so songs come out the same every time.
function mulberry32(a) {
  return function rand() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }

function genPhrase(rng, rhythm, chordA, chordB, lo, hi, startNear) {
  const notes = [];
  let prev = startNear;
  rhythm.forEach(([st, len], i) => {
    const root = st < 16 ? chordA : chordB;
    const tones = [];
    for (const d of [root, root + 2, root + 4]) {
      for (const o of [-7, 0, 7]) {
        const x = d + o;
        if (x >= lo && x <= hi) tones.push(x);
      }
    }
    const last = i === rhythm.length - 1;
    const strong = st % 4 === 0 || len >= 4;
    let deg;
    if (last) {
      const res = tones.filter((x) => ((x - root) % 7 + 7) % 7 === 0 || ((x - root) % 7 + 7) % 7 === 2);
      deg = res.reduce((a, b) => (Math.abs(b - prev) < Math.abs(a - prev) ? b : a), res[0]);
    } else if (strong) {
      const scored = tones
        .map((x) => ({ x, d: Math.abs(x - prev) }))
        .filter((o) => o.d <= 4)
        .sort((a, b) => a.d - b.d);
      const pool = scored.length ? scored.slice(0, 3) : [{ x: tones[0] }];
      deg = pick(rng, pool).x;
      if (deg === prev && pool.length > 1 && rng() < 0.6) deg = pool[1].x;
    } else {
      deg = prev + pick(rng, [-2, -1, -1, 1, 1, 2, 0, 1]);
      deg = Math.max(lo, Math.min(hi, deg));
    }
    notes.push({ st, len, deg });
    prev = deg;
  });
  return notes;
}

function assignArrows(notes) {
  const degs = notes.map((n) => n.deg);
  const lo = Math.min(...degs);
  const hi = Math.max(...degs);
  const span = Math.max(1, hi - lo + 1);
  let prevDir = -1;
  let prevDeg = null;
  for (const n of notes) {
    let d = Math.min(3, Math.floor(((n.deg - lo) / span) * 4));
    if (prevDeg !== null && n.deg === prevDeg && d === prevDir) d = d; // repeated note keeps its arrow
    n.dir = 'LDUR'[d];
    prevDir = d;
    prevDeg = n.deg;
  }
  return notes;
}

function pattern(str, step) {
  if (!str) return 0;
  const ch = str[step % str.length];
  if (ch === 'x') return 1;
  if (ch === 'o') return 0.55;
  return 0;
}

export function compileSong(def) {
  const scale = SCALES[def.scale];
  const degToMidi = (d, base) => base + scale[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
  const rng = mulberry32(def.seed);

  // Section plan
  const plan = [{ name: 'intro', bars: 4 }];
  for (let i = 0; i < def.verses; i++) {
    plan.push({ name: 'call', bars: 2, phrase: i, who: def.cast[i % def.cast.length] });
    plan.push({ name: 'answer', bars: 2, phrase: i, who: 'kiko' });
  }
  plan.push({ name: 'duet', bars: 4 });
  plan.push({ name: 'outro', bars: 2 });
  const totalBars = plan.reduce((a, s) => a + s.bars, 0);
  const length = totalBars * 16;
  const steps = Array.from({ length }, () => []);
  const add = (step, e) => { if (step >= 0 && step < length) steps[step].push(e); };
  const chordAt = (bar) => def.chords[bar % def.chords.length];

  // Phrases for each verse (2 bars each), generated over the chords they land on.
  const phraseCache = new Map();
  const phraseFor = (i, bar) => {
    if (!phraseCache.has(i)) {
      const rhythm = def.rhythms[i % def.rhythms.length];
      const start = i === 0 ? 4 : phraseCache.get(i - 1).at(-1).deg;
      const p = assignArrows(genPhrase(rng, rhythm, chordAt(bar), chordAt(bar + 1), -2, 7, start));
      phraseCache.set(i, p);
    }
    return phraseCache.get(i);
  };

  let bar = 0;
  const sections = [];
  for (const sec of plan) {
    const s0 = bar * 16;
    sections.push({ ...sec, start: s0, end: s0 + sec.bars * 16 });
    add(s0, { type: 'section', name: sec.name, who: sec.who || null });

    for (let b = 0; b < sec.bars; b++) {
      const gb = bar + b; // global bar
      const base = gb * 16;
      const chord = chordAt(gb);
      const lastBarOfSong = sec.name === 'outro' && b === sec.bars - 1;

      // ---- Drums ----
      const introSparse = sec.name === 'intro' && b < 2;
      const fill = (sec.name === 'answer' && b === 1 && sec.phrase % 2 === 1) || (sec.name === 'intro' && b === 3);
      for (let st = 0; st < 16; st++) {
        const s = base + st;
        if (lastBarOfSong) {
          if (st === 0) { add(s, { type: 'kick', vel: 1 }); add(s, { type: 'crash', vel: 0.8 }); }
          continue;
        }
        const k = pattern(def.drums.kick, st);
        if (k) add(s, { type: 'kick', vel: k });
        if (!introSparse) {
          if (fill && st >= 12) {
            add(s, { type: 'snare', vel: 0.45 + (st - 12) * 0.17 });
          } else {
            const sn = pattern(def.drums.snare, st);
            if (sn) add(s, { type: 'snare', vel: sn });
            const cl = pattern(def.drums.clap, st);
            if (cl && (sec.name !== 'intro')) add(s, { type: 'clap', vel: cl * 0.8 });
          }
        }
        const h = pattern(def.drums.hat, st);
        if (h) add(s, { type: 'hat', vel: h * (introSparse ? 0.7 : 1) });
        const oh = pattern(def.drums.ohat, st);
        if (oh && !introSparse) add(s, { type: 'ohat', vel: oh });
      }
      if ((sec.name === 'duet' || sec.name === 'outro') && b === 0) add(base, { type: 'crash', vel: 0.9 });
      if (sec.name === 'call' && b === 0 && sec.phrase === 0) add(base, { type: 'crash', vel: 0.7 });

      // ---- Bass ----
      if (!lastBarOfSong && !(sec.name === 'intro' && b === 0)) {
        for (const [st, iv, len] of def.bass) {
          add(base + st, { type: 'bass', note: degToMidi(chord + iv, def.key - 24), len, vel: 1 });
        }
      }

      // ---- Pad ----
      const padNotes = [chord, chord + 2, chord + 4].map((d) => degToMidi(d, def.key - 12));
      add(base, { type: 'pad', notes: padNotes, len: lastBarOfSong ? 24 : 16, vel: lastBarOfSong ? 1.3 : 1 });

      // ---- Arp ----
      const wantArp = def.arp === 'all' || (def.arp === 'intro' && (sec.name === 'intro' || sec.name === 'duet'));
      if (wantArp && !lastBarOfSong) {
        const seq = [0, 2, 4, 7, 4, 2, 0, 2];
        for (let st = 0; st < 16; st += 2) {
          const d = chord + seq[(st / 2) % seq.length];
          add(base + st, { type: 'arp', note: degToMidi(d, def.key + 12), len: 2, vel: def.arp === 'all' ? 0.55 : 0.8 });
        }
      }
    }

    // ---- Vocals ----
    if (sec.name === 'call' || sec.name === 'answer') {
      const phrase = phraseFor(sec.phrase, bar);
      const notes = sec.name === 'answer'
        ? phrase.map((n, idx) => (idx >= phrase.length - 2 && sec.phrase % 2 === 1 ? { ...n, deg: n.deg + 2 } : n))
        : phrase;
      const who = sec.who;
      for (const n of notes) {
        add(bar * 16 + n.st, {
          type: 'vox', who, voice: who, len: n.len, dir: n.dir,
          vel: n.st % 4 === 0 ? 1 : 0.85,
          note: degToMidi(n.deg, def.key + VOICES[who].oct),
        });
      }
    } else if (sec.name === 'duet') {
      const r = def.rhythms;
      const a = assignArrows(genPhrase(rng, r[0], chordAt(bar), chordAt(bar + 1), -1, 6, 4));
      const b2 = assignArrows(genPhrase(rng, r[1 % r.length], chordAt(bar + 2), chordAt(bar + 3), -1, 6, a.at(-1).deg));
      const both = [...a, ...b2.map((n) => ({ ...n, st: n.st + 32 }))];
      for (const n of both) {
        const s = bar * 16 + n.st;
        def.cast.forEach((who) => {
          add(s, { type: 'vox', who, voice: who, len: n.len, dir: n.dir, vel: 0.8, note: degToMidi(n.deg, def.key + VOICES[who].oct) });
        });
        add(s, { type: 'vox', who: 'kiko', voice: 'kiko', len: n.len, dir: n.dir, vel: 0.8, note: degToMidi(n.deg + 2, def.key + VOICES.kiko.oct) });
      }
    }

    bar += sec.bars;
  }

  return {
    ...def,
    length,
    loopStart: 4 * 16,
    steps,
    sections,
    durationSec: (length * 60) / def.bpm / 4,
  };
}

export function sectionAt(song, step) {
  for (const s of song.sections) if (step >= s.start && step < s.end) return s;
  return null;
}
