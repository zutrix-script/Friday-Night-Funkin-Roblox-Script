// Funkin' AR: a small Web Audio synth and step sequencer, plus playback of
// music files the user loads from their own device.


export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// Vowel formants (F1, F2) in Hz, scaled per voice to sound cartoony.
const VOWELS = {
  a: [760, 1150],
  e: [520, 1850],
  i: [320, 2250],
  o: [560, 860],
  u: [340, 880],
};

export const VOICES = {
  kiko: { wave: 'square', oct: 12, formant: 1.28, vowels: 'aoeao', gain: 0.14, pan: 0.32, vib: 26, drive: 0, sub: 0.0, bright: 2600 },
  nova: { wave: 'triangle', oct: 12, formant: 1.42, vowels: 'aeiou', gain: 0.24, pan: -0.32, vib: 34, drive: 0, sub: 0.0, bright: 3600, shimmer: 0.05 },
  snapz: { wave: 'sawtooth', oct: 0, formant: 0.92, vowels: 'aoauo', gain: 0.12, pan: -0.32, vib: 16, drive: 0.55, sub: 0.35, bright: 1500 },
};

function makeDriveCurve(amount) {
  const n = 1024;
  const curve = new Float32Array(n);
  const k = amount * 60 + 1;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return curve;
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.song = null;
    this.playing = false;
    this.events = [];
    this.timer = null;
    this.bus = null;
    this.noteCounter = 0;
    this.listeners = new Set();
  }

  // Must be called from inside a user gesture (tap/click) the first time.
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
      } catch (_) { /* not supported */ }
      this.ctx = new AC({ latencyHint: 'interactive' });
      const c = this.ctx;
      this.comp = c.createDynamicsCompressor();
      this.comp.threshold.value = -15;
      this.comp.knee.value = 12;
      this.comp.ratio.value = 4;
      this.comp.attack.value = 0.004;
      this.comp.release.value = 0.2;
      this.out = c.createGain();
      this.out.gain.value = 0.82;
      this.comp.connect(this.out);
      this.out.connect(c.destination);

      this.noiseBuf = this.makeNoise(1.5);
      this.reverb = c.createConvolver();
      this.reverb.buffer = this.makeImpulse(1.8, 2.6);
      const revOut = c.createGain();
      revOut.gain.value = 0.8;
      this.reverb.connect(revOut);
      revOut.connect(this.comp);
      this.driveCurves = new Map();

      // A silent buffer helps iOS fully unlock output.
      const b = c.createBuffer(1, 1, 22050);
      const s = c.createBufferSource();
      s.buffer = b;
      s.connect(c.destination);
      s.start(0);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return true;
  }

  get latency() {
    if (!this.ctx) return 0;
    return (this.ctx.outputLatency || this.ctx.baseLatency || 0);
  }

  // Audio clock adjusted for output latency, so visuals line up with what you hear.
  get now() {
    return this.ctx ? this.ctx.currentTime - this.latency : 0;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emitChange() { for (const fn of this.listeners) fn(this.playing, this.song); }

  makeNoise(seconds) {
    const c = this.ctx;
    const len = Math.floor(c.sampleRate * seconds);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  makeImpulse(seconds, decay) {
    const c = this.ctx;
    const len = Math.floor(c.sampleRate * seconds);
    const buf = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  play(song) {
    if (song.custom) return this.playFile(song);
    if (!this.unlock()) return;
    this.stop(true);
    this.kind = 'synth';
    const c = this.ctx;
    const main = c.createGain();
    main.gain.value = 1;
    main.connect(this.comp);
    const mk = (g, dest = main) => { const n = c.createGain(); n.gain.value = g; n.connect(dest); return n; };
    const rev = mk(1, this.reverb);
    this.bus = { main, rev, drums: mk(0.9), music: mk(0.75), vox: mk(1.0) };

    this.song = song;
    this.stepDur = 60 / song.bpm / 4;
    this.startTime = c.currentTime + 0.15;
    this.absStep = 0;
    this.nextTime = this.startTime;
    this.playing = true;
    this.events.length = 0;
    this.tick();
    this.timer = setInterval(() => this.tick(), 25);
    this.emitChange();
  }

  stop(silent = false) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.bus && this.ctx) {
      const g = this.bus.main.gain;
      const t = this.ctx.currentTime;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(0, t + 0.08);
      const old = this.bus;
      setTimeout(() => { try { old.main.disconnect(); if (old.rev) old.rev.disconnect(); } catch (_) { /* gone */ } }, 250);
    }
    if (this.sources) {
      const t = this.ctx.currentTime + 0.1;
      for (const src of this.sources) { try { src.stop(t); } catch (_) { /* not started */ } }
      this.sources = null;
    }
    this.pending = [];
    this.bus = null;
    const was = this.playing;
    this.playing = false;
    this.events.length = 0;
    if (was && !silent) this.emitChange();
  }

  songStepFor(abs) {
    const s = this.song;
    if (abs < s.length) return abs;
    const loopLen = s.length - s.loopStart;
    return s.loopStart + ((abs - s.length) % loopLen);
  }

  // Position of what you are hearing right now.
  position() {
    if (!this.playing || !this.song) return null;
    if (this.kind === 'file') {
      const s = this.song;
      const el = this.now - this.startTime;
      if (el < 0) return { step: 0, beatFloat: 0, progress: 0, started: false };
      const inPass = el % s.duration;
      const bf = ((inPass - s.offset) * s.bpm) / 60;
      return { step: bf * 4, beatFloat: bf, progress: inPass / s.duration, started: true };
    }
    const el = (this.now - this.startTime) / this.stepDur;
    if (el < 0) return { step: 0, beatFloat: el / 4, progress: 0, started: false };
    const whole = Math.floor(el);
    const step = this.songStepFor(whole) + (el - whole);
    return { step, beatFloat: el / 4, progress: step / this.song.length, started: true };
  }

  drain(upTo) {
    const out = [];
    let i = 0;
    while (i < this.events.length && this.events[i].time <= upTo) i++;
    if (i) out.push(...this.events.splice(0, i));
    return out;
  }

  // ---------- user's own music files ----------
  async decode(file) {
    this.unlock();
    const data = await file.arrayBuffer();
    return new Promise((resolve, reject) => this.ctx.decodeAudioData(data, resolve, (e) => reject(e || new Error('decode failed'))));
  }

  // song: { custom: true, title, bpm, offset, duration,
  //         tracks: [{ buffer, role: 'music'|'opp'|'player'|'both', onsets: [{ t, dir, dur }] }] }
  playFile(song) {
    if (!this.unlock()) return;
    this.stop(true);
    const c = this.ctx;
    this.kind = 'file';
    this.song = song;
    this.stepDur = 60 / song.bpm / 4;
    const main = c.createGain();
    main.gain.value = 1;
    main.connect(c.destination);
    this.bus = { main, rev: null, drums: main, music: main, vox: main };
    this.trackNodes = song.tracks.map(() => { const g = c.createGain(); g.connect(main); return g; });
    this.sources = [];
    this.pending = [];
    this.startTime = c.currentTime + 0.12;
    this.nextPass = this.startTime;
    this.schedulePass();
    this.lastBeat = null;
    this.playing = true;
    this.events.length = 0;
    this.timer = setInterval(() => this.tick(), 25);
    this.emitChange();
  }

  schedulePass() {
    const c = this.ctx;
    const t = this.nextPass;
    this.song.tracks.forEach((tr, i) => {
      const src = c.createBufferSource();
      src.buffer = tr.buffer;
      src.connect(this.trackNodes[i]);
      src.start(t);
      src.onended = () => { if (this.sources) this.sources = this.sources.filter((x) => x !== src); };
      this.sources.push(src);
    });
    // Queue this pass's vocal hits on the audio clock.
    const s = this.song;
    const beatLen = 60 / s.bpm;
    s.tracks.forEach((tr) => {
      if (tr.role === 'music' || !tr.onsets) return;
      for (const o of tr.onsets) {
        const b = Math.floor(Math.max(0, o.t - s.offset) / beatLen);
        const who = tr.role === 'player' || tr.role === 'opp' ? tr.role : (Math.floor(b / 16) % 2 ? 'player' : 'opp');
        this.pending.push({ type: 'vox', time: t + o.t, who, dir: o.dir, dur: o.dur });
      }
    });
    this.pending.sort((a, b) => a.time - b.time);
    this.nextPass = t + this.song.duration;
  }

  tickFile() {
    const c = this.ctx;
    const s = this.song;
    const now = c.currentTime;
    if (now > this.nextPass - 0.3) this.schedulePass();
    const el = now - this.startTime;
    if (el < 0) return;
    const pass = Math.floor(el / s.duration);
    const inPass = el - pass * s.duration;
    const beatLen = 60 / s.bpm;
    const b = Math.floor((inPass - s.offset) / beatLen);
    if (b >= 0) {
      const key = pass * 100000 + b;
      if (key !== this.lastBeat) {
        this.lastBeat = key;
        const t = this.startTime + pass * s.duration + s.offset + b * beatLen;
        this.events.push({ type: 'beat', time: t, step: b * 4 });
        this.events.push({ type: 'kick', time: t });
        if (b % 2 === 1) this.events.push({ type: 'snare', time: t });
        this.events.push({ type: 'hat', time: t + beatLen / 2 });
      }
    }
    while (this.pending.length && this.pending[0].time < now + 0.15) this.events.push(this.pending.shift());
    this.events.sort((a, b2) => a.time - b2.time);
  }

  tick() {
    if (!this.playing) return;
    if (this.kind === 'file') { this.tickFile(); return; }
    const c = this.ctx;
    const ahead = c.currentTime + 0.16;
    const s = this.song;
    while (this.nextTime < ahead) {
      const step = this.songStepFor(this.absStep);
      let t = this.nextTime;
      if (s.swing && step % 2 === 1) t += s.swing * this.stepDur;
      const evs = s.steps[step];
      if (evs) for (const e of evs) this.trigger(e, t);
      if (step % 4 === 0) this.events.push({ type: 'beat', time: t, step });
      this.absStep++;
      this.nextTime += this.stepDur;
    }
  }

  trigger(e, t) {
    const sd = this.stepDur;
    switch (e.type) {
      case 'kick': this.kick(t, e.vel); this.events.push({ type: 'kick', time: t }); break;
      case 'snare': this.snare(t, e.vel); this.events.push({ type: 'snare', time: t }); break;
      case 'clap': this.clap(t, e.vel); this.events.push({ type: 'snare', time: t }); break;
      case 'hat': this.hat(t, e.vel, false); this.events.push({ type: 'hat', time: t }); break;
      case 'ohat': this.hat(t, e.vel, true); this.events.push({ type: 'hat', time: t }); break;
      case 'crash': this.crash(t, e.vel); this.events.push({ type: 'crash', time: t }); break;
      case 'bass': this.bass(t, e.note, e.len * sd, e.vel, this.song.bassTone); break;
      case 'pad': this.pad(t, e.notes, e.len * sd, e.vel); break;
      case 'arp': this.pluck(t, e.note, e.len * sd, e.vel); break;
      case 'vox':
        this.vox(t, e.note, e.len * sd, e.vel, VOICES[e.voice || e.who]);
        this.events.push({ type: 'vox', time: t, who: e.who, dir: e.dir, dur: e.len * sd });
        break;
      case 'section': this.events.push({ type: 'section', time: t, name: e.name, who: e.who }); break;
      default: break;
    }
  }

  // ---------- helpers ----------
  noise(t, dur) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const off = Math.random() * (this.noiseBuf.duration - dur - 0.01);
    src.start(t, Math.max(0, off), dur + 0.02);
    return src;
  }
  filter(type, freq, q = 0.7) {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }
  gain(v = 0) { const g = this.ctx.createGain(); g.gain.value = v; return g; }
  drive(amount) {
    const key = Math.round(amount * 100);
    if (!this.driveCurves.has(key)) this.driveCurves.set(key, makeDriveCurve(amount));
    const w = this.ctx.createWaveShaper();
    w.curve = this.driveCurves.get(key);
    w.oversample = '2x';
    return w;
  }

  // ---------- drums ----------
  kick(t, v = 1) {
    const c = this.ctx;
    const o = c.createOscillator();
    const g = this.gain();
    o.type = 'sine';
    o.frequency.setValueAtTime(155, t);
    o.frequency.exponentialRampToValueAtTime(52, t + 0.08);
    o.frequency.exponentialRampToValueAtTime(40, t + 0.35);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1.0 * v, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    o.connect(g); g.connect(this.bus.drums);
    o.start(t); o.stop(t + 0.42);
    const n = this.noise(t, 0.02);
    const hp = this.filter('highpass', 3000);
    const ng = this.gain();
    ng.gain.setValueAtTime(0.18 * v, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.018);
    n.connect(hp); hp.connect(ng); ng.connect(this.bus.drums);
  }

  snare(t, v = 1) {
    const c = this.ctx;
    const n = this.noise(t, 0.22);
    const bp = this.filter('bandpass', 2200, 0.6);
    const hp = this.filter('highpass', 900);
    const ng = this.gain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.exponentialRampToValueAtTime(0.55 * v, t + 0.003);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    n.connect(bp); bp.connect(hp); hp.connect(ng); ng.connect(this.bus.drums);
    ng.connect(this.bus.rev);
    const o = c.createOscillator();
    const og = this.gain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(200, t);
    o.frequency.exponentialRampToValueAtTime(150, t + 0.08);
    og.gain.setValueAtTime(0.42 * v, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(og); og.connect(this.bus.drums);
    o.start(t); o.stop(t + 0.12);
  }

  clap(t, v = 1) {
    const n = this.noise(t, 0.25);
    const bp = this.filter('bandpass', 1300, 1.6);
    const g = this.gain();
    g.gain.setValueAtTime(0.0001, t);
    for (let i = 0; i < 3; i++) {
      const tt = t + i * 0.011;
      g.gain.setValueAtTime(0.7 * v, tt);
      g.gain.exponentialRampToValueAtTime(0.08 * v, tt + 0.009);
    }
    g.gain.setValueAtTime(0.5 * v, t + 0.034);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    n.connect(bp); bp.connect(g); g.connect(this.bus.drums); g.connect(this.bus.rev);
  }

  hat(t, v = 1, open = false) {
    const dur = open ? 0.24 : 0.04;
    const n = this.noise(t, dur + 0.02);
    const hp = this.filter('highpass', open ? 6500 : 7800);
    const g = this.gain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime((open ? 0.16 : 0.2) * v, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(hp); hp.connect(g); g.connect(this.bus.drums);
  }

  crash(t, v = 1) {
    const n = this.noise(t, 1.4);
    const hp = this.filter('highpass', 4200);
    const g = this.gain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22 * v, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.35);
    n.connect(hp); hp.connect(g); g.connect(this.bus.drums); g.connect(this.bus.rev);
  }

  // ---------- tonal ----------
  bass(t, m, dur, v = 1, tone = {}) {
    const c = this.ctx;
    const f0 = midiToHz(m);
    const o = c.createOscillator();
    o.type = tone.wave || 'sawtooth';
    o.frequency.setValueAtTime(f0, t);
    const sub = c.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(f0 / 2, t);
    const lp = this.filter('lowpass', 200, tone.q || 5);
    const cut = tone.cut || 700;
    lp.frequency.setValueAtTime(cut * 3.2, t);
    lp.frequency.exponentialRampToValueAtTime(cut, t + 0.12);
    const g = this.gain();
    const sg = this.gain(0.0001);
    const end = t + Math.max(0.06, dur * 0.92);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.32 * v, t + 0.006);
    g.gain.setValueAtTime(0.26 * v, end - 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, end + 0.05);
    sg.gain.exponentialRampToValueAtTime(0.35 * v * (tone.sub ?? 1), t + 0.006);
    sg.gain.setValueAtTime(0.3 * v * (tone.sub ?? 1), end - 0.02);
    sg.gain.exponentialRampToValueAtTime(0.0001, end + 0.05);
    o.connect(lp); lp.connect(g); g.connect(this.bus.music);
    sub.connect(sg); sg.connect(this.bus.music);
    o.start(t); o.stop(end + 0.08);
    sub.start(t); sub.stop(end + 0.08);
  }

  pad(t, notes, dur, v = 1) {
    const c = this.ctx;
    const lp = this.filter('lowpass', 1300, 0.5);
    const g = this.gain();
    const end = t + dur;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.05 * v, t + Math.min(0.3, dur * 0.3));
    g.gain.setValueAtTime(0.05 * v, end - 0.05);
    g.gain.linearRampToValueAtTime(0.0001, end + 0.35);
    lp.connect(g); g.connect(this.bus.music); g.connect(this.bus.rev);
    for (const m of notes) {
      for (const det of [-8, 8]) {
        const o = c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = midiToHz(m);
        o.detune.value = det;
        o.connect(lp);
        o.start(t); o.stop(end + 0.4);
      }
    }
  }

  pluck(t, m, dur, v = 1) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.type = 'square';
    o.frequency.value = midiToHz(m);
    const lp = this.filter('lowpass', 600, 3);
    lp.frequency.setValueAtTime(4200, t);
    lp.frequency.exponentialRampToValueAtTime(500, t + 0.16);
    const g = this.gain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08 * v, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + Math.min(0.3, dur + 0.15));
    o.connect(lp); lp.connect(g); g.connect(this.bus.music); g.connect(this.bus.rev);
    o.start(t); o.stop(t + 0.35);
  }

  // A tiny formant "voice": the gibberish singing style of rhythm battles.
  vox(t, m, dur, v = 1, voice = VOICES.kiko) {
    const c = this.ctx;
    const f0 = midiToHz(m);
    const end = t + Math.max(0.07, dur * 0.9);
    const idx = this.noteCounter++;
    const vowel = VOWELS[voice.vowels[idx % voice.vowels.length]];

    const o = c.createOscillator();
    o.type = voice.wave;
    // Small scoop into the note, then vibrato on long notes.
    o.frequency.setValueAtTime(f0 * 0.965, t);
    o.frequency.exponentialRampToValueAtTime(f0, t + 0.045);
    if (dur > 0.24) {
      const lfo = c.createOscillator();
      lfo.frequency.value = 5.6;
      const lg = this.gain(0);
      const depth = f0 * (Math.pow(2, voice.vib / 1200) - 1);
      lg.gain.setValueAtTime(0, t + 0.12);
      lg.gain.linearRampToValueAtTime(depth, t + 0.3);
      lfo.connect(lg); lg.connect(o.frequency);
      lfo.start(t); lfo.stop(end + 0.1);
    }

    const sum = this.gain(1);
    const f1 = this.filter('bandpass', vowel[0] * voice.formant, 5);
    const f2 = this.filter('bandpass', vowel[1] * voice.formant, 7);
    const g1 = this.gain(1.0);
    const g2 = this.gain(0.6);
    const dry = this.filter('lowpass', voice.bright, 0.7);
    const gd = this.gain(0.22);
    o.connect(f1); f1.connect(g1); g1.connect(sum);
    o.connect(f2); f2.connect(g2); g2.connect(sum);
    o.connect(dry); dry.connect(gd); gd.connect(sum);

    let tail = sum;
    if (voice.drive) {
      const d = this.drive(voice.drive);
      const post = this.gain(0.6);
      sum.connect(d); d.connect(post);
      tail = post;
    }
    if (voice.sub) {
      const s = c.createOscillator();
      s.type = 'sine';
      s.frequency.setValueAtTime(f0 / 2, t);
      const sg = this.gain(voice.sub * 0.5);
      s.connect(sg); sg.connect(tail);
      s.start(t); s.stop(end + 0.1);
    }

    const env = this.gain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(voice.gain * v, t + 0.012);
    env.gain.setValueAtTime(voice.gain * v * 0.85, end - 0.02);
    env.gain.exponentialRampToValueAtTime(0.0001, end + 0.07);
    tail.connect(env);

    let out = env;
    if (c.createStereoPanner) {
      const p = c.createStereoPanner();
      p.pan.value = voice.pan;
      env.connect(p);
      out = p;
    }
    out.connect(this.bus.vox);
    const send = this.gain(0.35);
    out.connect(send); send.connect(this.bus.rev);

    // Consonant click at the start of each syllable.
    const n = this.noise(t, 0.03);
    const nb = this.filter('bandpass', 3200 * voice.formant, 1.2);
    const ng = this.gain();
    ng.gain.setValueAtTime(voice.gain * 0.5 * v, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.025);
    n.connect(nb); nb.connect(ng); ng.connect(out);

    if (voice.shimmer) {
      const o2 = c.createOscillator();
      o2.type = 'sine';
      o2.frequency.setValueAtTime(f0 * 2, t);
      const g3 = this.gain();
      g3.gain.setValueAtTime(0.0001, t);
      g3.gain.exponentialRampToValueAtTime(voice.shimmer * v, t + 0.02);
      g3.gain.exponentialRampToValueAtTime(0.0001, end + 0.05);
      o2.connect(g3); g3.connect(out);
      o2.start(t); o2.stop(end + 0.1);
    }

    o.start(t);
    o.stop(end + 0.1);
  }
}
