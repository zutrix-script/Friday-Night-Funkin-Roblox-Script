// Funkin' AR: tempo detection for loaded songs, and live vocal onset detection
// so characters hit poses when someone sings.

function interp(a, x) {
  const i = Math.floor(x);
  const f = x - i;
  return (a[i] || 0) * (1 - f) + (a[i + 1] || 0) * f;
}

// Estimate BPM and the time of the first beat from decoded audio.
export function analyzeTempo(buffers) {
  const sr = buffers[0].sampleRate;
  const len = Math.min(Math.max(...buffers.map((b) => b.length)), sr * 90);
  const mono = new Float32Array(len);
  for (const b of buffers) {
    for (let ch = 0; ch < b.numberOfChannels; ch++) {
      const d = b.getChannelData(ch);
      const n = Math.min(len, d.length);
      for (let i = 0; i < n; i++) mono[i] += d[i];
    }
  }
  const FPS = 100;
  const hop = Math.round(sr / FPS);
  const frames = Math.floor(len / hop);
  const raw = new Float32Array(frames);
  let prev = 0;
  for (let f = 0; f < frames; f++) {
    let e = 0;
    const s = f * hop;
    for (let i = s + 1; i < s + hop; i++) { const v = mono[i] - mono[i - 1]; e += v * v; }
    const le = Math.log1p(e * 100);
    raw[f] = Math.max(0, le - prev);
    prev = le;
  }
  // Remove the local average so steady loudness doesn't count as rhythm.
  const env = new Float32Array(frames);
  const W = 16;
  let acc = 0;
  for (let f = 0; f < frames; f++) {
    acc += raw[f];
    if (f >= W) acc -= raw[f - W];
    env[f] = Math.max(0, raw[f] - acc / Math.min(f + 1, W));
  }

  let best = 120, bestScore = -1;
  for (let bpm = 70; bpm <= 200; bpm += 0.5) {
    const lag = (60 * FPS) / bpm;
    let sc = 0;
    for (let i = 0; i + 2 * lag + 1 < frames; i += 1) sc += env[i] * (interp(env, i + lag) + 0.5 * interp(env, i + 2 * lag));
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 125) / 0.75, 2));
    sc *= prior;
    if (sc > bestScore) { bestScore = sc; best = bpm; }
  }
  best = Math.round(best);
  const lag = (60 * FPS) / best;
  let bestO = 0, bestP = -1;
  for (let o = 0; o < lag; o += 1) {
    let s = 0;
    for (let k = o; k < frames; k += lag) s += interp(env, k);
    if (s > bestP) { bestP = s; bestO = o; }
  }
  return { bpm: best, offset: bestO / FPS };
}

// ------------------------------------------------------------ vocal onsets
// Radix-2 FFT, in place.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

// Find where singing starts in a vocal track, ahead of time, so poses land
// exactly on the audio clock whatever the frame rate.
// Returns [{ t (seconds), dir ('L'|'D'|'U'|'R'), dur (seconds) }].
export function detectVocalOnsets(buffer) {
  const sr0 = buffer.sampleRate;
  const f = Math.max(1, Math.round(sr0 / 11025));
  const sr = sr0 / f;
  const n = Math.floor(buffer.length / f);
  const x = new Float32Array(n);
  const chs = buffer.numberOfChannels;
  for (let ch = 0; ch < chs; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = 0; k < f; k++) s += d[i * f + k];
      x[i] += s / (f * chs);
    }
  }
  const N = 512, hop = 128;
  const frames = Math.max(0, Math.floor((n - N) / hop));
  const hz = sr / N;
  const lo = Math.floor(250 / hz), hi = Math.ceil(3500 / hz);
  const plo = Math.floor(140 / hz), phi = Math.ceil(1100 / hz);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const re = new Float32Array(N), im = new Float32Array(N);
  const prev = new Float32Array(N / 2);
  const flux = new Float32Array(frames), energy = new Float32Array(frames), pitch = new Float32Array(frames);
  for (let fr = 0; fr < frames; fr++) {
    const o = fr * hop;
    for (let i = 0; i < N; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let fl = 0, en = 0, pk = plo, pv = 0;
    for (let b = 1; b < N / 2; b++) {
      const m = Math.log1p(10 * Math.hypot(re[b], im[b]));
      if (b >= lo && b <= hi) { const dd = m - prev[b]; if (dd > 0) fl += dd; en += m; }
      if (b >= plo && b <= phi && m > pv) { pv = m; pk = b; }
      prev[b] = m;
    }
    flux[fr] = fl; energy[fr] = en; pitch[fr] = Math.log2(pk * hz);
  }
  const sorted = Array.from(energy).sort((a, b) => a - b);
  const eRef = sorted[Math.floor(sorted.length * 0.95)] || 1;
  const W = Math.round((0.5 * sr) / hop);
  const minGap = Math.round((0.11 * sr) / hop);
  const out = [];
  let last = -1e9;
  // Running mean of flux over a 1 s window.
  let sum = 0;
  const pre = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) { sum += flux[i]; pre[i + 1] = sum; }
  for (let i = 3; i < frames - 3; i++) {
    const a = Math.max(0, i - W), b = Math.min(frames, i + W);
    const mean = (pre[b] - pre[a]) / (b - a);
    const v = flux[i];
    if (v < mean * 1.6 + 0.5 || energy[i + 2] < eRef * 0.3 || i - last < minGap) continue;
    // A note start gets louder; a note ending (a click as it cuts off) does not.
    if (energy[i + 2] < energy[Math.max(0, i - 2)] * 1.15) continue;
    let peak = true;
    for (let k = -3; k <= 3; k++) if (k && flux[i + k] > v) { peak = false; break; }
    if (!peak) continue;
    last = i;
    // Hold until the level drops well below the onset level (or the next onset).
    const e0 = energy[i + 2];
    let j = i + 3;
    while (j < frames && energy[j] > e0 * 0.6 && j - i < (1.2 * sr) / hop) j++;
    out.push({ t: (i * hop + N * 0.5) / sr + 0.028, dur: Math.max(0.12, ((j - i) * hop) / sr), p: pitch[Math.min(frames - 1, i + 3)] });
  }
  // Spread arrows by pitch: lowest quarter = L, then D, U, highest = R.
  const ps = out.map((o) => o.p).sort((a, b) => a - b);
  const q = (r) => ps[Math.floor((ps.length - 1) * r)] || 0;
  const q1 = q(0.25), q2 = q(0.5), q3 = q(0.75);
  for (const o of out) {
    o.dir = o.p <= q1 ? 'L' : o.p <= q2 ? 'D' : o.p <= q3 ? 'U' : 'R';
    delete o.p;
  }
  return out;
}
