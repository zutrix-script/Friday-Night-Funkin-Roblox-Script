// Feeds camera frames to the floor tracker (in a worker) and keeps its
// latest answer: where the phone is, how sure it is, and how far the
// gyroscope's heading has drifted from what the picture shows.
//
// Frames are taken as the camera delivers them (requestVideoFrameCallback),
// each with the gyroscope's rotation at the moment it was taken. The
// picture on screen is a little behind the gyroscope; `lag` estimates by
// how much, so the 3D view can be drawn with the matching rotation.

import { trackIntrinsics, logq } from './tracker.js';
import { qmul } from './motion.js';

const CAPTURE_DELAY = 30; // ms from capture to the frame being presented, when the browser doesn't say

export class FloorFollower extends EventTarget {
  constructor() {
    super();
    this.state = 'off';       // off | starting | ok | weak
    this.position = null;     // [x, y, z] of the camera, the last good estimate
    this.points = 0;
    this.inliers = 0;
    this.yawFix = 0;          // radians added to the gyroscope's heading
    this.lag = 50;            // ms the picture on screen is behind the gyroscope
    this.worker = null;
    this.inline = null;       // tracker on the main thread, if workers can't be used
    this.busy = false;
    this.gen = 0;
    this.buffers = [];
    this.video = null;
    this.rotationAt = null;   // (time) => quaternion | null
    this.running = false;
    this.lastFrameTime = 0;
    this.sentQ = null;
    this.onFrame = this.onFrame.bind(this);
    this.onMessage = this.onMessage.bind(this);
  }

  get active() { return this.running && this.state !== 'off'; }

  /**
   * @param {HTMLVideoElement} video
   * @param {{fov:number, position:number[], rotationAt:(t:number)=>number[]|null}} o
   */
  start(video, o) {
    this.stop();
    this.video = video;
    this.fov = o.fov;
    this.rotationAt = o.rotationAt;
    this.position = o.position.slice();
    this.state = 'starting';
    this.running = true;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.intr = null;
    this.intrKey = '';
    try {
      this.worker = new Worker(new URL('./trackworker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = this.onMessage;
      this.worker.onerror = (e) => { e.preventDefault?.(); this.useInline(); };
    } catch (_) {
      this.useInline();
    }
    this.ensureIntrinsics();
    if (typeof video.requestVideoFrameCallback === 'function') this.handle = video.requestVideoFrameCallback(this.onFrame);
  }

  /** Workers unavailable (or failed to load): track on the main thread. */
  async useInline() {
    if (this.inline || !this.running) return;
    try { this.worker?.terminate(); } catch (_) { /* ignore */ }
    this.worker = null;
    this.busy = false;
    const { FloorTracker } = await import('./tracker.js');
    if (!this.running) return;
    this.Inline = FloorTracker;
    this.intrKey = ''; // (re)start the tracker on the next frame
  }

  stop() {
    this.running = false;
    if (this.video && this.handle != null && this.video.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.handle);
    this.handle = null;
    try { this.worker?.terminate(); } catch (_) { /* ignore */ }
    this.worker = null;
    this.inline = null;
    this.Inline = null;
    this.busy = false;
    this.state = 'off';
    this.buffers = [];
  }

  post(msg, transfer) {
    if (this.worker) this.worker.postMessage(msg, transfer || []);
  }

  /** Processing size and intrinsics follow the video (it turns with the phone) and the camera angle. */
  ensureIntrinsics() {
    const v = this.video;
    if (!v || !v.videoWidth) return false;
    const key = `${v.videoWidth}x${v.videoHeight}/${this.fov}`;
    if (key === this.intrKey) return true;
    const first = !this.intrKey;
    this.intrKey = key;
    this.intr = trackIntrinsics(v.videoWidth, v.videoHeight, this.fov);
    this.canvas.width = this.intr.w;
    this.canvas.height = this.intr.h;
    this.buffers = [];
    this.gen++;
    if (this.Inline) {
      this.inline = new this.Inline(this.intr, this.position);
    } else {
      // a new picture size or camera angle: the floor points start again from here
      this.post({ type: first ? 'init' : 'intrinsics', intr: this.intr, position: this.position });
    }
    return true;
  }

  setFov(fov) {
    this.fov = fov;
    this.ensureIntrinsics();
  }

  /** Forget the floor points (start again from the current position). */
  reset(position = this.position) {
    if (position) this.position = position.slice();
    this.gen++;
    this.post({ type: 'reset', position: this.position });
    this.inline?.reset(this.position);
  }

  /** The phone height changed: the floor map scales with it. */
  rescale(k) {
    if (this.position) this.position = this.position.map((v) => v * k);
    this.gen++;
    this.post({ type: 'rescale', k });
    this.inline?.rescale(k);
  }

  /** The gyroscope's rotation with the heading drift taken out. */
  correct(q) {
    if (!q || !this.yawFix) return q;
    const a = this.yawFix / 2;
    return qmul([0, Math.sin(a), 0, Math.cos(a)], q);
  }

  /** For browsers without requestVideoFrameCallback: called every animation frame. */
  poll() {
    if (!this.running || this.handle != null || !this.video) return;
    const t = this.video.currentTime;
    if (t === this.lastVideoTime) return;
    this.lastVideoTime = t;
    this.grab(performance.now() - this.lag);
  }

  onFrame(now, meta) {
    if (!this.running) return;
    this.handle = this.video.requestVideoFrameCallback(this.onFrame);
    let frameTime = performance.now() - this.lag;
    if (meta) {
      if (typeof meta.captureTime === 'number' && meta.captureTime > 0) frameTime = meta.captureTime;
      else if (typeof meta.presentationTime === 'number' && meta.presentationTime > 0) frameTime = meta.presentationTime - CAPTURE_DELAY;
      if (typeof meta.expectedDisplayTime === 'number' && meta.expectedDisplayTime > 0) {
        const lag = Math.min(250, Math.max(0, meta.expectedDisplayTime - frameTime));
        this.lag += (lag - this.lag) * 0.05;
      }
    }
    this.grab(frameTime);
  }

  /** Copy the frame as a small grayscale picture and send it to the tracker. */
  grab(frameTime) {
    if (this.busy || !this.rotationAt) return;
    if (!this.ensureIntrinsics()) return;
    if (!this.worker && !this.inline) return;
    const q0 = this.rotationAt(frameTime);
    if (!q0) return; // no rotation: can't track
    const q = this.correct(q0);
    const { w, h } = this.intr;
    let px;
    try {
      this.ctx.drawImage(this.video, 0, 0, w, h);
      px = this.ctx.getImageData(0, 0, w, h).data;
    } catch (_) {
      return;
    }
    let buf = this.buffers.pop();
    if (!buf || buf.byteLength !== w * h) buf = new ArrayBuffer(w * h);
    const g = new Uint8Array(buf);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
    this.busy = true;
    this.sentQ = q;
    this.lastFrameTime = frameTime;
    if (this.worker) {
      this.post({ type: 'frame', gray: buf, q, time: frameTime, gen: this.gen }, [buf]);
    } else {
      const gen = this.gen;
      let r;
      try { r = this.inline.track(g, q, frameTime); } catch (err) { r = { error: String(err) }; }
      this.onMessage({ data: { type: 'pose', gen, q0: q, gray: buf, ...r } });
    }
  }

  onMessage(e) {
    const r = e.data;
    if (r.type !== 'pose') return;
    this.busy = false;
    if (r.gray && r.gray.byteLength) this.buffers.push(r.gray);
    if (r.error) { console.warn('Floor tracking:', r.error); return; }
    if (r.gen !== this.gen || !this.running || !r.state) return;
    const was = this.state;
    this.state = r.state === 'starting' ? 'starting' : r.state;
    this.points = r.points;
    this.inliers = r.inliers;
    if (r.state === 'ok') {
      this.position = r.position;
      // the gyroscope's heading slowly drifts; the floor shows by how much (heading only:
      // its sense of "down" comes from gravity and is reliable)
      if (r.inliers >= 25) {
        const err = logq(qmul(r.q, [-r.q0[0], -r.q0[1], -r.q0[2], r.q0[3]]))[1];
        this.yawFix += Math.max(-0.02, Math.min(0.02, err)) * 0.08;
        this.yawFix = Math.max(-0.35, Math.min(0.35, this.yawFix));
      }
    }
    if (was !== this.state) this.dispatchEvent(new CustomEvent('state', { detail: this.state }));
    this.dispatchEvent(new Event('pose'));
  }
}
