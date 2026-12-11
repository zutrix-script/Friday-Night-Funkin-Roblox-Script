// Song preview on the song selection screen (streams the instrumental with a
// short fade, like Freeplay).

export class Preview {
  constructor() {
    this.audio = null;
    this.url = null;
    this.key = null;
    this.fadeRaf = 0;
    this.volume = 0.8;
  }

  get playingKey() { return this.audio && !this.audio.paused ? this.key : null; }

  async play(key, blob, startFraction = 0.0) {
    this.stop(true);
    this.key = key;
    this.url = URL.createObjectURL(blob);
    const a = new Audio();
    a.src = this.url;
    a.loop = true;
    a.volume = 0;
    a.preload = 'auto';
    this.audio = a;
    await new Promise((resolve, reject) => {
      a.addEventListener('loadedmetadata', resolve, { once: true });
      a.addEventListener('error', () => reject(new Error('This audio file cannot be played by your browser.')), { once: true });
    });
    if (this.audio !== a) return;
    if (startFraction > 0 && Number.isFinite(a.duration)) a.currentTime = a.duration * startFraction;
    await a.play();
    this.fade(this.volume, 600);
  }

  fade(to, ms, then) {
    cancelAnimationFrame(this.fadeRaf);
    const a = this.audio;
    if (!a) return;
    const from = a.volume;
    const t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      a.volume = Math.max(0, Math.min(1, from + (to - from) * k));
      if (k < 1) this.fadeRaf = requestAnimationFrame(step);
      else if (then) then();
    };
    step();
  }

  stop(immediate = false) {
    const a = this.audio;
    const url = this.url;
    this.audio = null;
    this.url = null;
    this.key = null;
    if (!a) return;
    const end = () => {
      a.pause();
      a.removeAttribute('src');
      a.load();
      if (url) URL.revokeObjectURL(url);
    };
    if (immediate) { cancelAnimationFrame(this.fadeRaf); end(); return; }
    const from = a.volume;
    const t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / 250);
      a.volume = from * (1 - k);
      if (k < 1) requestAnimationFrame(step); else end();
    };
    step();
  }
}
