// Records the battle as a video: the camera picture with the characters drawn
// over it, exactly as on screen (without the buttons), and the song. Each
// frame the camera picture and the 3D canvas are drawn into a recording
// canvas right after the 3D view is rendered; the canvas's stream and the
// song's audio output go to a MediaRecorder. iPhone Safari records MP4,
// other browsers MP4 or WebM.
//
// Full AR (WebXR) can't be recorded: the browser keeps the camera picture
// private there.

import { coverCrop } from '../xr/camlight.js';

// best first: MP4 (H.264 + AAC) plays everywhere and saves to the iPhone's Photos
const TYPES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

/** The first video type the browser can record ('' = let it choose). */
export function pickVideoType(isSupported) {
  return TYPES.find((t) => { try { return isSupported(t); } catch (_) { return false; } }) || '';
}

/** File extension for a recorded type. */
export function videoExtension(type) {
  return /mp4/i.test(type || '') ? 'mp4' : 'webm';
}

/** The recording size for a w x h view: the same shape, at most maxLong pixels on the long side, even numbers (encoders need them). */
export function recordSize(w, h, maxLong = 1920) {
  const s = Math.min(1, maxLong / Math.max(w, h));
  return [Math.max(2, 2 * Math.round((w * s) / 2)), Math.max(2, 2 * Math.round((h * s) / 2))];
}

/** Can this browser record? */
export function recordingSupport() {
  if (typeof window.MediaRecorder !== 'function') return { ok: false, reason: 'This browser can\'t record video.' };
  if (typeof HTMLCanvasElement.prototype.captureStream !== 'function') return { ok: false, reason: 'This browser can\'t record the 3D view.' };
  const type = typeof MediaRecorder.isTypeSupported === 'function' ? pickVideoType((t) => MediaRecorder.isTypeSupported(t)) : '';
  return { ok: true, type };
}

export const MAX_SECONDS = 10 * 60;

export class Recorder extends EventTarget {
  /** @param {import('../render/world.js').World} world */
  constructor(world) {
    super();
    this.world = world;
    this.state = 'off'; // off | recording | stopping
    this.chunks = [];
    this.t0 = 0;
  }

  get recording() { return this.state === 'recording'; }
  /** seconds recorded so far */
  get elapsed() { return this.recording ? (performance.now() - this.t0) / 1000 : 0; }

  /**
   * Start recording.
   * @param {{video?:HTMLVideoElement|null, audio?:{ctx:AudioContext, node:AudioNode}|null}} src
   *   the camera picture (none in the 3D view), and the node the song plays through
   */
  start({ video = null, audio = null } = {}) {
    if (this.state !== 'off') return;
    const sup = recordingSupport();
    if (!sup.ok) throw new Error(sup.reason);
    const gl = this.world.canvas;
    const [w, h] = recordSize(gl.width, gl.height);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.className = 'rec-canvas'; // kept in the page (some browsers only stream canvases that are), but invisible
    canvas.setAttribute('aria-hidden', 'true');
    document.body.append(canvas);
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.video = video;
    this.draw();

    const stream = canvas.captureStream(30);
    if (audio && typeof audio.ctx.createMediaStreamDestination === 'function') {
      this.dest = audio.ctx.createMediaStreamDestination();
      this.audioNode = audio.node;
      audio.node.connect(this.dest);
      for (const t of this.dest.stream.getAudioTracks()) stream.addTrack(t);
    }
    this.stream = stream;
    const opts = { videoBitsPerSecond: 6e6, audioBitsPerSecond: 128e3 };
    if (sup.type) opts.mimeType = sup.type;
    let mr;
    try {
      mr = new MediaRecorder(stream, opts);
    } catch (_) {
      mr = new MediaRecorder(stream); // the browser's own choice
    }
    this.type = mr.mimeType || sup.type || 'video/webm';
    this.chunks = [];
    mr.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
    mr.onerror = (e) => this.dispatchEvent(new CustomEvent('error', { detail: e.error || e }));
    this.mr = mr;
    mr.start(1000);
    this.world.afterRender = () => this.draw();
    this.t0 = performance.now();
    this.state = 'recording';
    this.dispatchEvent(new Event('state'));
  }

  /** One frame: the camera picture as it fills the screen, then the characters. */
  draw() {
    const g = this.g;
    if (!g) return;
    const { width: W, height: H } = g.canvas;
    const v = this.video;
    if (v && v.videoWidth && v.readyState >= 2) {
      const c = coverCrop(v.videoWidth, v.videoHeight, W, H);
      g.drawImage(v, c.x, c.y, c.w, c.h, 0, 0, W, H);
    } else {
      // the 3D view's backdrop (a CSS gradient behind the canvas on screen)
      const bg = g.createRadialGradient(W / 2, H * 0.3, 0, W / 2, H * 0.3, Math.max(W, H) * 0.8);
      bg.addColorStop(0, '#8d8a99');
      bg.addColorStop(0.55, '#5f5c6c');
      bg.addColorStop(1, '#3b3946');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
    }
    g.drawImage(this.world.canvas, 0, 0, W, H);
  }

  /** Stop; resolves with the video ({blob, type, seconds}), or null if nothing was recorded. */
  stop() {
    if (this.state !== 'recording') return Promise.resolve(null);
    const seconds = this.elapsed;
    this.state = 'stopping';
    const mr = this.mr;
    const done = new Promise((resolve) => {
      mr.onstop = () => resolve();
      setTimeout(resolve, 3000); // a recorder that never says it stopped
    });
    try { mr.stop(); } catch (_) { /* already stopped */ }
    if (this.world.afterRender) this.world.afterRender = null;
    return done.then(() => {
      this.cleanup();
      const chunks = this.chunks;
      this.chunks = [];
      this.state = 'off';
      this.dispatchEvent(new Event('state'));
      if (!chunks.length) return null;
      const blob = new Blob(chunks, { type: this.type.split(';')[0] });
      return { blob, type: blob.type, seconds };
    });
  }

  cleanup() {
    if (this.audioNode && this.dest) { try { this.audioNode.disconnect(this.dest); } catch (_) { /* gone */ } }
    this.audioNode = null;
    this.dest = null;
    for (const t of this.stream?.getTracks() || []) t.stop();
    this.stream = null;
    this.canvas?.remove();
    this.canvas = null;
    this.g = null;
    this.video = null;
    this.mr = null;
  }
}
