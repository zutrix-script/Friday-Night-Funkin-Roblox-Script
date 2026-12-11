// Song playback with Web Audio. The instrumental and every vocal track are
// decoded and started on the same audio-clock tick, so they can never drift
// apart. The song position is read from the audio output timestamp (what is
// actually coming out of the speaker right now, including output latency),
// which keeps animations in sync with what you hear - even on Bluetooth.

let sharedCtx = null;

/** One AudioContext for the whole app; create/resume it from a user gesture. */
export function audioContext() {
  if (!sharedCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    sharedCtx = new AC({ latencyHint: 'interactive' });
  }
  if (sharedCtx.state === 'suspended') sharedCtx.resume().catch(() => {});
  return sharedCtx;
}

export class AudioDecodeError extends Error {
  constructor(name, cause) {
    super(`Could not play ${name}: ${cause?.message || cause || 'unsupported audio format'}`);
    this.name = 'AudioDecodeError';
    this.file = name;
  }
}

export async function decodeBlob(ctx, blob, name) {
  const buf = await blob.arrayBuffer();
  try {
    return await new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(buf, resolve, reject);
      if (p && p.then) p.then(resolve, reject);
    });
  } catch (err) {
    throw new AudioDecodeError(name, err);
  }
}

export class SongAudio extends EventTarget {
  constructor() {
    super();
    this.ctx = audioContext();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.inst = null;
    this.vocals = []; // {buffer, lane, gain}
    this.sfx = new Map();
    this.sources = [];
    this.playing = false;
    this.startCtxTime = 0;   // context time when audio position == startPos
    this.startPos = 0;       // audio ms at startCtxTime
    this.pausedPos = 0;      // audio ms while paused
    this.chartOffset = 0;    // chart time = audio time + chartOffset
    this.userOffset = 0;     // calibration, ms (positive = visuals later)
    this.smooth = { t: null, perf: 0 };
    this.durationMs = 0;
    this.endTimer = null;
  }

  /**
   * @param {{inst:{blob:Blob,name:string}, vocals:{blob:Blob,name:string,lane:string}[], sfx?:Record<string,{blob:Blob,name:string}>}} files
   */
  async load(files, onProgress) {
    const jobs = [];
    let done = 0;
    const total = 1 + files.vocals.length + Object.keys(files.sfx || {}).length;
    const tick = () => { done++; if (onProgress) onProgress(done / total); };
    jobs.push(decodeBlob(this.ctx, files.inst.blob, files.inst.name).then((b) => { this.inst = b; tick(); }));
    for (const v of files.vocals) {
      jobs.push(decodeBlob(this.ctx, v.blob, v.name).then((b) => { tick(); return { buffer: b, lane: v.lane, name: v.name }; }));
    }
    for (const [k, s] of Object.entries(files.sfx || {})) {
      jobs.push(decodeBlob(this.ctx, s.blob, s.name).then((b) => { this.sfx.set(k, b); tick(); }).catch(() => tick()));
    }
    const results = await Promise.allSettled(jobs);
    const instErr = results[0].status === 'rejected' ? results[0].reason : null;
    if (instErr) throw instErr;
    const warnings = [];
    results.slice(1, 1 + files.vocals.length).forEach((r) => {
      if (r.status === 'fulfilled') {
        const g = this.ctx.createGain();
        g.connect(this.master);
        this.vocals.push({ ...r.value, gain: g });
      } else warnings.push(r.reason?.message || String(r.reason));
    });
    this.durationMs = this.inst.duration * 1000;
    return warnings;
  }

  /** Song length in chart time. */
  get duration() { return this.durationMs + this.chartOffset; }

  setVolume(v) { this.master.gain.value = v; }

  /** Raw audio position (ms) of what is being heard right now. */
  heardAudioMs() {
    if (!this.playing) return this.pausedPos;
    const ctx = this.ctx;
    let heardCtx;
    const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
      heardCtx = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    } else {
      heardCtx = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    }
    return this.startPos + (heardCtx - this.startCtxTime) * 1000;
  }

  /**
   * Smoothed chart-time position for animation. Snaps when it drifts too far,
   * otherwise eases toward the audio clock so motion stays fluid.
   */
  get position() {
    const now = performance.now();
    const raw = this.heardAudioMs() + this.chartOffset - this.userOffset;
    if (!this.playing) { this.smooth.t = raw; this.smooth.perf = now; return raw; }
    const s = this.smooth;
    if (s.t === null) { s.t = raw; s.perf = now; return raw; }
    const predicted = s.t + (now - s.perf);
    const err = raw - predicted;
    s.t = Math.abs(err) > 40 ? raw : predicted + err * 0.12;
    s.perf = now;
    return s.t;
  }

  /**
   * Start playing from a chart time (may be negative for the countdown).
   * @param {number} chartMs
   * @param {{countdown?: boolean, crochet?: number}} [opts]
   */
  play(chartMs = null, opts = {}) {
    if (this.playing) this.stopSources();
    const ctx = this.ctx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const posAudio = (chartMs === null ? this.pausedPos : chartMs - this.chartOffset);
    const lead = 0.06; // schedule slightly ahead so all tracks start together
    const t0 = ctx.currentTime + lead;
    this.startCtxTime = t0;
    this.startPos = posAudio;
    const startAt = posAudio < 0 ? t0 - posAudio / 1000 : t0;
    const offset = Math.max(0, posAudio / 1000);
    const startTrack = (buffer, dest) => {
      if (offset >= buffer.duration) return;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(dest);
      src.start(startAt, offset);
      this.sources.push(src);
    };
    startTrack(this.inst, this.master);
    for (const v of this.vocals) startTrack(v.buffer, v.gain);
    if (opts.countdown && posAudio < 0 && opts.crochet) {
      // FNF countdown: "3", "2", "1", "Go!" on the 4 beats before the song
      const names = ['intro3', 'intro2', 'intro1', 'introGo'];
      names.forEach((n, i) => {
        const buf = this.sfx.get(n);
        const songMs = -opts.crochet * (4 - i) - this.chartOffset;
        const when = t0 + (songMs - posAudio) / 1000;
        if (buf && when >= ctx.currentTime) {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(this.master);
          src.start(when);
          this.sources.push(src);
        }
      });
    }
    this.playing = true;
    this.smooth.t = null;
    this.scheduleEnd();
    this.dispatchEvent(new Event('play'));
  }

  scheduleEnd() {
    clearTimeout(this.endTimer);
    const remaining = this.durationMs - this.heardAudioMs();
    this.endTimer = setTimeout(() => {
      if (!this.playing) return;
      if (this.heardAudioMs() >= this.durationMs - 5) {
        this.stopSources();
        this.playing = false;
        this.pausedPos = this.durationMs;
        this.dispatchEvent(new Event('ended'));
      } else this.scheduleEnd();
    }, Math.max(50, remaining + 30));
  }

  stopSources() {
    for (const s of this.sources) { try { s.stop(); } catch (_) { /* already stopped */ } s.disconnect(); }
    this.sources = [];
  }

  pause() {
    if (!this.playing) return;
    this.pausedPos = this.heardAudioMs();
    this.stopSources();
    this.playing = false;
    clearTimeout(this.endTimer);
    this.dispatchEvent(new Event('pause'));
  }

  /** Jump to a chart time, keeping the play state. */
  seek(chartMs) {
    const pos = Math.max(-1e9, Math.min(chartMs - this.chartOffset, this.durationMs));
    if (this.playing) this.play(pos + this.chartOffset);
    else { this.pausedPos = pos; this.smooth.t = null; }
    this.dispatchEvent(new Event('seek'));
  }

  dispose() {
    this.stopSources();
    clearTimeout(this.endTimer);
    this.playing = false;
    try { this.master.disconnect(); } catch (_) { /* ignore */ }
    this.inst = null;
    this.vocals = [];
    this.sfx.clear();
  }
}
