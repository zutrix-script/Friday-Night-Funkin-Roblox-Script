// What a character is doing at any moment of the song. It reproduces the
// engines' character logic (Psych Engine's Character.hx / PlayState, and
// V-Slice's BaseCharacter) as a deterministic simulation over song time, so
// animations are locked to the music and seeking/restarting is exact.
//
//  - sing<DIR>[-alt] on every note hit (forced restart)
//  - Psych: every sustain step re-hits the note ("retrigger"); V-Slice holds
//  - return to idle after stepCrochet * holdFactor * singDuration
//  - idle / danceLeft+danceRight on beats (every 1 or 2 beats)
//  - Hey!, Play Animation, Alt Idle Animation events; "-loop" follow-ups

const DIRS = ['LEFT', 'DOWN', 'UP', 'RIGHT'];
const SWAP = ['RIGHT', 'DOWN', 'UP', 'LEFT'];

/**
 * @typedef {{has:(n:string)=>boolean, info:(n:string)=>({frames:number,fps:number,loop:boolean}|null)}} AnimSource
 */

export class Performer {
  /**
   * @param {object} o
   * @param {AnimSource} o.anims
   * @param {import('./conductor.js').Conductor} o.conductor
   * @param {'retrigger'|'hold'} [o.style]
   * @param {number} [o.holdFactor]
   * @param {number} [o.singDuration]
   * @param {number|null} [o.danceEvery]
   * @param {boolean} [o.swapLR]
   * @param {boolean} [o.isGF]
   */
  constructor(o) {
    this.anims = o.anims;
    this.conductor = o.conductor;
    this.style = o.style || 'retrigger';
    this.holdFactor = o.holdFactor ?? 1.1;
    this.singDuration = o.singDuration || 4;
    this.danceEveryOverride = o.danceEvery || null;
    this.swapLR = !!o.swapLR;
    this.isGF = !!o.isGF;
    this.timeline = [];
    this.startTime = -10000;
    this.reset(this.startTime);
  }

  /**
   * @param {{t:number,d:number,len:number,suffix:string,noAnim:boolean,hey:boolean}[]} notes
   * @param {{t:number,kind:string}[]} specials
   */
  setTimeline(notes, specials = []) {
    const tl = [];
    for (const n of notes) {
      tl.push({ t: n.t, kind: 'sing', d: n.d, suffix: n.suffix || '', noAnim: !!n.noAnim, hey: !!n.hey, len: n.len || 0 });
      if (this.style === 'retrigger' && n.len > 0 && !n.noAnim) {
        const step = this.conductor.stepCrochetAt(n.t);
        const ticks = Math.floor(n.len / step);
        for (let k = 1; k <= ticks; k++) tl.push({ t: n.t + step * k, kind: 'sing', d: n.d, suffix: n.suffix || '', noAnim: false, hey: false, len: 0, tick: true });
      }
    }
    for (const s of specials) tl.push({ ...s });
    // stable order: specials after notes at the same time
    tl.sort((a, b) => a.t - b.t || (a.kind === 'sing' ? 0 : 1) - (b.kind === 'sing' ? 0 : 1));
    this.timeline = tl;
    this.reset(this.startTime);
  }

  get danceIdle() {
    return this.anims.has(`danceLeft${this.idleSuffix}`) && this.anims.has(`danceRight${this.idleSuffix}`);
  }

  get danceEvery() {
    const base = this.danceEveryOverride || (this.danceIdle ? 1 : 2);
    return Math.max(1, Math.round(base * (this.isGF ? this.gfSpeed : 1)));
  }

  /** Rewind to the very beginning (before the countdown). */
  reset(t) {
    this.cur = null;
    this.specialAnim = false;
    this.heyUntil = Infinity;
    this.lastSing = -Infinity;
    this.holdUntil = -Infinity;
    this.singActive = false;
    this.danced = false;
    this.idleSuffix = '';
    this.gfSpeed = 1;
    this.idx = 0;
    this.t = t;
    this.lastBeat = Math.floor(this.conductor.beatAt(t)) - 1;
    this.lastFinishHandled = null;
    this.dance(t);
  }

  clipEnd(c) { return c.start + (c.frames * 1000) / c.fps; }

  play(name, force, t) {
    const info = this.anims.info(name);
    if (!info) return false;
    if (!force && this.cur && this.cur.name === name && (this.cur.loop || t < this.clipEnd(this.cur))) return true;
    this.cur = { name, start: t, frames: info.frames, fps: info.fps, loop: info.loop };
    return true;
  }

  dance(t) {
    if (this.specialAnim) return;
    const sfx = this.idleSuffix;
    if (this.danceIdle) {
      this.danced = !this.danced;
      this.play(`${this.danced ? 'danceRight' : 'danceLeft'}${sfx}`, false, t);
    } else if (!this.play(`idle${sfx}`, false, t)) {
      this.play('idle', false, t);
    }
  }

  singName(d, suffix) {
    const dir = (this.swapLR ? SWAP : DIRS)[d & 3];
    const a = `sing${dir}${suffix}`;
    if (this.anims.has(a)) return a;
    if (suffix && this.anims.has(`sing${dir}`)) return `sing${dir}`;
    return null;
  }

  holdLen(t) { return this.conductor.stepCrochetAt(t) * this.holdFactor * this.singDuration; }

  isSinging() { return !!this.cur && this.cur.name.startsWith('sing'); }

  /** Next time something changes on its own (timers / clip ends). */
  nextAuto() {
    let best = Infinity;
    let kind = null;
    if (this.singActive && this.isSinging() && !this.specialAnim) {
      const te = Math.max(this.lastSing, this.holdUntil) + this.holdLen(this.lastSing);
      if (te < best) { best = te; kind = 'holdEnd'; }
    }
    if (this.heyUntil < best) { best = this.heyUntil; kind = 'heyEnd'; }
    if (this.cur && !this.cur.loop) {
      const end = this.clipEnd(this.cur);
      if (this.lastFinishHandled !== this.cur && end < best) {
        const n = this.cur.name;
        const wantsFinish = (this.specialAnim && this.heyUntil === Infinity)
          || this.anims.has(`${n}-loop`)
          || (this.style === 'hold' && n.startsWith('sing') && end < this.holdUntil && this.anims.has(`${n}-hold`));
        if (wantsFinish) { best = end; kind = 'finish'; }
      }
    }
    return { t: best, kind };
  }

  /** Advance the simulation to song time t. Seeking backwards replays from the start. */
  update(t) {
    if (t < this.t) this.reset(this.startTime);
    for (let guard = 0; guard < 100000; guard++) {
      const ev = this.timeline[this.idx];
      const tEv = ev ? ev.t : Infinity;
      const tBeat = this.conductor.timeAtBeat(this.lastBeat + 1);
      const auto = this.nextAuto();
      const tm = Math.min(tEv, tBeat, auto.t);
      if (tm > t) break;
      if (tEv === tm) { this.idx++; this.handleEvent(ev); continue; }
      if (auto.t === tm) { this.handleAuto(auto.kind, tm); continue; }
      this.lastBeat++;
      this.onBeat(this.lastBeat, tBeat);
    }
    this.t = t;
    return this.cur;
  }

  onBeat(beat, t) {
    const every = this.danceEvery;
    if ((((beat % every) + every) % every) === 0 && !this.isSinging()) this.dance(t);
  }

  handleAuto(kind, t) {
    if (kind === 'holdEnd') {
      this.singActive = false;
      this.lastSing = -Infinity;
      this.holdUntil = -Infinity;
      this.dance(t);
    } else if (kind === 'heyEnd') {
      this.heyUntil = Infinity;
      if (this.specialAnim) { this.specialAnim = false; this.dance(t); }
    } else if (kind === 'finish') {
      const c = this.cur;
      this.lastFinishHandled = c;
      if (this.specialAnim) { this.specialAnim = false; this.dance(t); return; }
      if (this.anims.has(`${c.name}-loop`)) { this.play(`${c.name}-loop`, false, t); return; }
      if (this.anims.has(`${c.name}-hold`)) this.play(`${c.name}-hold`, false, t);
    }
  }

  handleEvent(ev) {
    const t = ev.t;
    switch (ev.kind) {
      case 'sing': {
        if (ev.noAnim) return;
        if (ev.hey) {
          const a = this.isGF ? 'cheer' : 'hey';
          if (this.play(this.anims.has(a) ? a : 'hey', true, t)) { this.specialAnim = true; this.heyUntil = t + 600; }
          return;
        }
        const name = this.singName(ev.d, ev.suffix);
        if (!name) return;
        this.play(name, true, t);
        this.specialAnim = false;
        this.heyUntil = Infinity;
        this.lastSing = t;
        this.singActive = true;
        this.holdUntil = this.style === 'hold' ? Math.max(this.holdUntil, t + ev.len) : t;
        this.lastFinishHandled = null;
        return;
      }
      case 'play': {
        if (this.play(ev.anim, true, t)) { this.specialAnim = true; this.heyUntil = Infinity; this.lastFinishHandled = null; }
        return;
      }
      case 'hey': {
        const a = this.isGF ? 'cheer' : 'hey';
        const name = this.anims.has(a) ? a : (this.anims.has('hey') ? 'hey' : null);
        if (name && this.play(name, true, t)) { this.specialAnim = true; this.heyUntil = t + (ev.duration || 600); }
        return;
      }
      case 'idleSuffix':
        this.idleSuffix = ev.suffix || '';
        return;
      case 'gfSpeed':
        this.gfSpeed = Math.max(1, Math.round(+ev.speed || 1));
        return;
      default:
    }
  }

  /** Clip name and frame index to draw at time t (call after update). */
  frameAt(t) {
    const c = this.cur;
    if (!c) return null;
    let i = Math.floor(((t - c.start) * c.fps) / 1000);
    if (i < 0) i = 0;
    if (c.loop) i %= c.frames;
    else if (i >= c.frames) i = c.frames - 1;
    return { name: c.name, index: i };
  }
}
