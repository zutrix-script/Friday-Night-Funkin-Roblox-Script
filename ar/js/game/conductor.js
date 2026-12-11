// Song time <-> beats, with BPM changes (like FNF's Conductor).

export class Conductor {
  /**
   * @param {number} bpm
   * @param {{time:number,bpm:number}[]} changes  later BPM changes (ms)
   */
  constructor(bpm, changes = []) {
    const segs = [{ time: 0, bpm: bpm > 0 ? bpm : 100, beat: 0 }];
    const sorted = [...changes].filter((c) => c.bpm > 0 && c.time > 0).sort((a, b) => a.time - b.time);
    for (const c of sorted) {
      const last = segs[segs.length - 1];
      if (c.bpm === last.bpm) continue;
      const beat = last.beat + (c.time - last.time) / (60000 / last.bpm);
      if (c.time === last.time) { last.bpm = c.bpm; continue; }
      segs.push({ time: c.time, bpm: c.bpm, beat });
    }
    this.segments = segs;
  }

  segAtTime(t) {
    const s = this.segments;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid].time <= t) lo = mid; else hi = mid - 1;
    }
    return s[lo];
  }

  segAtBeat(b) {
    const s = this.segments;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid].beat <= b) lo = mid; else hi = mid - 1;
    }
    return s[lo];
  }

  /** Fractional beat at a song time (negative during the countdown). */
  beatAt(t) {
    const s = this.segAtTime(t);
    return s.beat + (t - s.time) / (60000 / s.bpm);
  }

  timeAtBeat(b) {
    const s = this.segAtBeat(b);
    return s.time + (b - s.beat) * (60000 / s.bpm);
  }

  bpmAt(t) { return this.segAtTime(t).bpm; }

  /** ms per beat */
  crochetAt(t) { return 60000 / this.segAtTime(t).bpm; }

  /** ms per step (quarter beat) */
  stepCrochetAt(t) { return this.crochetAt(t) / 4; }
}
