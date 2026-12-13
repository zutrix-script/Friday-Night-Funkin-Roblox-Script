// Camera mode: for phones without WebXR AR (iPhone, Android phones without
// ARCore, browsers without WebXR). The live rear camera fills the screen; the
// 3D camera turns with the phone (gyroscope) and follows your steps by
// watching the floor in the picture (floortrack.js), so the characters stay
// where you put them while you walk around them. The floor's height isn't
// measured: it is assumed to be your phone's height below the phone
// (standing, sitting, or a table you hold the phone over).
//
// Same interface as ARMode (states, events, place/replace), so the HUD
// works the same in both.

import * as THREE from 'three';
import { spriteGlobals } from '../render/materials.js';
import { makeReticle } from './ar.js';
import { OrientationTracker } from './motion.js';
import { RoomLightEstimator, coverCrop, coverFov } from './camlight.js';
import { FloorFollower } from './floortrack.js';
import { browserKind, OPEN_IN_BROWSER } from '../util/browser.js';

/** Can this browser show the camera behind the characters? (phone: a touch device, where it's the default) */
export function checkCameraSupport() {
  const { ios, inApp } = browserKind();
  const phone = ios || /Android|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && matchMedia('(pointer: coarse)').matches);
  if (!window.isSecureContext) {
    return { ok: false, phone, ios, inApp, reason: 'The camera needs the page to be opened over https:// (or localhost).' };
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return { ok: false, phone, ios, inApp, reason: `This browser can't use the camera.${inApp ? ` ${OPEN_IN_BROWSER}` : ''}` };
  }
  const motion = typeof window.DeviceOrientationEvent !== 'undefined' || typeof window.RelativeOrientationSensor === 'function';
  return { ok: true, phone, ios, inApp, motion };
}

// where you hold the phone: its height above the surface the characters stand on
export const CAMERA_PRESETS = {
  stand: { label: 'Floor · standing', height: 1.4, table: false },
  sit: { label: 'Floor · sitting', height: 1.0, table: false },
  table: { label: 'On a table', height: 0.4, table: true },
};
export const PRESET_ORDER = ['stand', 'sit', 'table'];
export const DEFAULT_FOV = 64; // degrees across the long side of a phone's main camera video

const UP = new THREE.Vector3(0, 1, 0);
const FLOOR = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const LOOK_DOWN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.6);

export class CameraMode extends EventTarget {
  /**
   * @param {import('../render/world.js').World} world
   * @param {{preset?:string, height?:number|null, fov?:number, track?:boolean, delay?:number|null}} [o]
   */
  constructor(world, o = {}) {
    super();
    this.kind = 'camera';
    this.world = world;
    this.state = 'off'; // off | starting | scanning | placing | placed
    this.preset = CAMERA_PRESETS[o.preset] ? o.preset : 'stand';
    this.customHeight = o.height || null; // metres, set with the slider
    this.fov = o.fov || DEFAULT_FOV;
    this.track = o.track !== false;    // follow your steps (floor tracking)
    this.delay = o.delay ?? null;      // ms the picture is behind the gyroscope (null: measured)
    this.features = { domOverlay: true, anchors: false, light: true, depth: false, camera: true };
    this.motion = new OrientationTracker();
    this.follower = new FloorFollower();
    this.follower.addEventListener('state', (e) => this.dispatchEvent(new CustomEvent('tracking', { detail: e.detail })));
    this.pos = new THREE.Vector3(0, this.height, 0); // where the phone is (the 3D camera)
    this.appliedHeight = this.height;
    this.light = new RoomLightEstimator();
    this.stream = null;
    this.video = null;
    this.reticle = makeReticle();
    this.reticle.visible = false;
    world.scene.add(this.reticle);
    this.hitPos = new THREE.Vector3();
    this.lastHitTime = 0;
    this.fitKey = '';
    this.sampleCanvas = null;
    this.lastSample = 0;
    this.saved = null;
    this.motion.addEventListener('state', (e) => this.dispatchEvent(new CustomEvent('motion', { detail: e.detail })));
    // phones pause the camera while you're in another app: resume when back
    this.onVisibility = () => {
      if (document.visibilityState === 'visible' && this.video && this.video.paused) this.video.play().catch(() => {});
      this.dispatchEvent(new CustomEvent('visibility', { detail: document.visibilityState }));
    };
    this.onTrackEnded = () => this.dispatchEvent(new CustomEvent('lost', { detail: 'The camera stopped (another app may be using it).' }));
  }

  get camera() { return this.world.camera; }
  get height() { return this.customHeight || CAMERA_PRESETS[this.preset].height; }
  get sizeLabel() { return CAMERA_PRESETS[this.preset].label; }

  setState(s, detail = {}) {
    if (this.state === s && !detail.force) return;
    this.state = s;
    this.dispatchEvent(new CustomEvent('state', { detail: { state: s, ...detail } }));
  }

  /**
   * Start the camera and motion tracking. Must be called from the tap that
   * opens it: the permission prompts are requested before anything else.
   */
  async start() {
    this.setState('starting');
    // the motion prompt must be requested synchronously, inside the tap
    this.motion.start();
    // Safari shows one permission prompt at a time: the camera (which needs
    // no tap) is asked for once the motion prompt is answered
    await this.motion.answered();
    if (this.state !== 'starting') throw new DOMException('Cancelled', 'AbortError');
    let media;
    try {
      media = navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      });
    } catch (err) {
      media = Promise.reject(err);
    }
    let stream;
    try {
      stream = await media;
    } catch (err) {
      this.motion.stop();
      this.setState('off');
      throw err;
    }
    if (this.state !== 'starting') { stopStream(stream); throw new DOMException('Cancelled', 'AbortError'); }
    this.stream = stream;
    for (const t of stream.getVideoTracks()) t.addEventListener('ended', this.onTrackEnded);

    const video = document.getElementById('cam-video') || document.createElement('video');
    video.id = 'cam-video';
    video.setAttribute('playsinline', '');
    video.setAttribute('aria-hidden', 'true');
    video.muted = true;
    video.autoplay = true;
    if (!video.isConnected) document.body.insertBefore(video, document.getElementById('gl'));
    video.srcObject = stream;
    this.video = video;
    try { await video.play(); } catch (_) { /* autoplay: plays once metadata arrives */ }
    if (!video.videoWidth) await new Promise((r) => { video.addEventListener('loadedmetadata', r, { once: true }); setTimeout(r, 3000); });
    if (this.state !== 'starting') { this.cleanup(); throw new DOMException('Cancelled', 'AbortError'); }

    const w = this.world;
    const cam = w.camera;
    this.saved = { fov: cam.fov, pos: cam.position.clone(), quat: cam.quaternion.clone(), near: cam.near };
    this.pos.set(0, this.height, 0);
    this.appliedHeight = this.height;
    cam.position.copy(this.pos);
    cam.quaternion.copy(LOOK_DOWN);
    cam.near = 0.05;
    this.fitKey = '';
    this.fit();
    w.passthrough = true;
    w.cast.root.visible = false;
    w.cast.root.position.set(0, 0, 0);
    w.occlusion.active = false;
    this.light.reset();
    w.onFrame = (dt) => this.frame(dt);
    document.addEventListener('visibilitychange', this.onVisibility);
    if (this.track) this.startFollowing();
    this.setState('scanning');
    return this.features;
  }

  /** Follow your steps from the camera picture (needs the gyroscope for the rotation). */
  startFollowing() {
    if (!this.video) return;
    this.follower.start(this.video, {
      fov: this.fov,
      position: this.pos.toArray(),
      rotationAt: (t) => (this.motion.tracking ? this.motion.rotationAt(t) : null),
    });
  }

  /** Turn following your steps on or off. */
  setTracking(on) {
    this.track = !!on;
    if (!this.stream) return;
    if (on && !this.follower.running) this.startFollowing();
    else if (!on) { this.follower.stop(); this.dispatchEvent(new CustomEvent('tracking', { detail: 'off' })); }
  }

  /** Is the camera following your steps right now? */
  get walking() { return this.follower.running ? this.follower.state : 'off'; }

  /** ms the picture on screen is behind the gyroscope: the 3D view is drawn with the rotation from then. */
  get renderDelay() {
    if (this.delay != null) return this.delay;
    return THREE.MathUtils.clamp(this.follower.lag - 16, 0, 200);
  }

  async end() {
    const was = this.state;
    this.cleanup();
    if (was === 'off') return;
    this.setState('off');
    this.dispatchEvent(new Event('end'));
  }

  cleanup() {
    this.motion.stop();
    this.follower.stop();
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.stream) {
      for (const t of this.stream.getVideoTracks()) t.removeEventListener('ended', this.onTrackEnded);
      stopStream(this.stream);
    }
    this.stream = null;
    if (this.video) { this.video.srcObject = null; this.video.remove(); }
    this.video = null;
    this.reticle.visible = false;
    this.world.scene.remove(this.reticle);
    const w = this.world;
    w.passthrough = false;
    if (w.onFrame) w.onFrame = null;
    w.lighting.stopCamera();
    spriteGlobals.uDesat.value = 0;
    if (this.saved) {
      const cam = w.camera;
      cam.fov = this.saved.fov;
      cam.near = this.saved.near;
      cam.position.copy(this.saved.pos);
      cam.quaternion.copy(this.saved.quat);
      cam.updateProjectionMatrix();
      this.saved = null;
    }
  }

  /** Pick where you hold the phone (cycles standing / sitting / table). */
  setPreset(p) {
    if (!CAMERA_PRESETS[p]) return;
    this.preset = p;
    this.customHeight = null;
    this.applyHeight();
  }

  setHeight(m) {
    this.customHeight = THREE.MathUtils.clamp(m, 0.1, 2.5);
    this.applyHeight();
  }

  /**
   * The phone height sets the scale of everything seen through the camera:
   * scale the floor map, the phone's position and where the characters stand
   * with it, so they stay on the same spot of the picture at the new size.
   */
  applyHeight() {
    const k = this.height / this.appliedHeight;
    this.appliedHeight = this.height;
    if (Math.abs(k - 1) > 1e-6) {
      this.pos.multiplyScalar(k);
      this.camera.position.copy(this.pos);
      this.follower.rescale(k);
      if (this.state === 'placed') {
        const root = this.world.cast.root;
        root.position.x *= k;
        root.position.z *= k;
        root.updateMatrixWorld(true);
      }
    }
    if (this.state === 'placed') this.world.cast.setScale(this.autoScale());
  }

  setFov(deg) {
    this.fov = THREE.MathUtils.clamp(deg, 30, 120);
    this.fitKey = '';
    this.fit();
    this.follower.setFov(this.fov);
  }

  /** Match the 3D camera's field of view to the picture on screen. */
  fit() {
    const v = this.video;
    const c = this.world.canvas;
    const sw = c.clientWidth || window.innerWidth;
    const sh = c.clientHeight || window.innerHeight;
    if (!v || !v.videoWidth) return;
    const key = `${v.videoWidth}x${v.videoHeight}@${sw}x${sh}/${this.fov}`;
    if (key === this.fitKey) return;
    this.fitKey = key;
    const cam = this.camera;
    cam.fov = coverFov(this.fov, v.videoWidth, v.videoHeight, sw, sh);
    cam.aspect = sw / Math.max(1, sh);
    cam.updateProjectionMatrix();
  }

  /** Is the line-up wider than the picture where it stands? (portrait phones: hold it sideways) */
  get crowded() {
    const root = this.world.cast.root.position;
    const d = Math.hypot(root.x - this.camera.position.x, root.z - this.camera.position.z);
    return this.fitDistance() > d * 1.1;
  }

  /** Back to placing, to put the characters somewhere else. */
  replace() {
    if (!this.stream) return;
    this.setState(this.lastHitTime ? 'placing' : 'scanning', { force: true });
  }

  /** Character size for the surface: tabletop size over a table. */
  autoScale() {
    if (!CAMERA_PRESETS[this.preset].table || this.customHeight > 0.8) return 1;
    return Math.min(1, 0.32 / Math.max(0.1, this.world.cast.tallest));
  }

  place() {
    if (this.state !== 'placing') return false;
    this.setRoot();
    this.world.cast.root.visible = true;
    this.reticle.visible = false;
    this.setState('placed');
    return true;
  }

  requestAnchor() { /* nothing to anchor to without room tracking */ }

  setRoot() {
    const cast = this.world.cast;
    const camPos = this.camera.position;
    cast.root.position.copy(this.hitPos);
    const yaw = Math.atan2(camPos.x - this.hitPos.x, camPos.z - this.hitPos.z);
    cast.root.quaternion.setFromAxisAngle(UP, yaw);
    cast.root.updateMatrixWorld(true);
  }

  /** How far away the line-up must stand to fit across the screen (you can't step back in this mode). */
  fitDistance() {
    const cam = this.camera;
    const cast = this.world.cast;
    const half = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) * cam.aspect; // tan(horizontal fov / 2)
    return (cast.halfWidth * cast.scale + 0.15 * cast.scale) / Math.max(0.1, half);
  }

  /** Where the middle of the screen meets the floor, or null when looking too high. */
  floorHit() {
    const cam = this.camera;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const ray = new THREE.Ray(cam.position.clone(), dir);
    const p = ray.intersectPlane(FLOOR, new THREE.Vector3());
    const h = this.height;
    if (!p) return null;
    const flat = Math.hypot(p.x - cam.position.x, p.z - cam.position.z);
    const far = Math.max(3, h * 5.5);
    if (flat > far) return null; // too close to the horizon to be useful
    // looking down at your feet: keep them a little in front of you
    const min = h * 0.9;
    if (flat < min) {
      const f = new THREE.Vector3(dir.x, 0, dir.z);
      if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
      f.normalize();
      p.set(cam.position.x + f.x * min, 0, cam.position.z + f.z * min);
    }
    return p;
  }

  frame(dt) {
    if (!this.stream) return;
    const cam = this.camera;
    const cast = this.world.cast;
    this.fit();
    const f = this.follower;
    f.poll();
    if (this.motion.tracking) {
      // the rotation when the picture on screen was taken, heading drift taken out
      const q = f.correct(this.motion.rotationAt(performance.now() - this.renderDelay));
      cam.quaternion.set(q[0], q[1], q[2], q[3]);
    }
    // the phone's position: from the floor tracking while it's sure, else where it was last
    if (f.running && f.state === 'ok' && f.position) {
      const k = 1 - Math.exp(-dt / 0.05);
      this.pos.x += (f.position[0] - this.pos.x) * k;
      this.pos.y += (f.position[1] - this.pos.y) * k;
      this.pos.z += (f.position[2] - this.pos.z) * k;
    }
    cam.position.copy(this.pos);
    cam.updateMatrixWorld(true);

    if (this.state === 'scanning' || this.state === 'placing') {
      cast.setScale(this.autoScale());
      const p = this.floorHit();
      if (p) {
        this.hitPos.copy(p);
        this.lastHitTime = performance.now();
        const yaw = Math.atan2(cam.position.x - p.x, cam.position.z - p.z);
        this.reticle.matrix.compose(p, new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(1, 1, 1).multiplyScalar(THREE.MathUtils.clamp(this.height / 1.4, 0.35, 1.2)));
        this.reticle.visible = true;
        this.setRoot();
        cast.root.visible = true;
        spriteGlobals.uDesat.value = 0.35;
        if (this.state === 'scanning') this.setState('placing');
      } else if (performance.now() - this.lastHitTime > 300) {
        this.reticle.visible = false;
        cast.root.visible = false;
        if (this.state === 'placing') this.setState('scanning');
      }
    } else {
      spriteGlobals.uDesat.value = Math.max(0, spriteGlobals.uDesat.value - dt * 1.5);
    }

    const now = performance.now();
    if (now - this.lastSample > 250) {
      this.lastSample = now;
      this.sampleLight();
    }
  }

  /** Read a tiny copy of the visible picture into the room light estimate. */
  sampleLight() {
    const v = this.video;
    if (!v || !v.videoWidth || v.readyState < 2) return;
    const c = this.world.canvas;
    const sw = c.clientWidth || window.innerWidth;
    const sh = c.clientHeight || window.innerHeight;
    const crop = coverCrop(v.videoWidth, v.videoHeight, sw, sh);
    const W = 40;
    const H = Math.max(8, Math.round((W * crop.h) / crop.w));
    if (!this.sampleCanvas) {
      this.sampleCanvas = document.createElement('canvas');
      this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    const cv = this.sampleCanvas;
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    let px;
    try {
      this.sampleCtx.drawImage(v, crop.x, crop.y, crop.w, crop.h, 0, 0, W, H);
      px = this.sampleCtx.getImageData(0, 0, W, H).data;
    } catch (_) {
      return;
    }
    const cam = this.camera;
    cam.updateMatrixWorld(true);
    const inv = cam.projectionMatrixInverse;
    const tmp = new THREE.Vector3();
    const dirAt = (u, vv) => {
      tmp.set(u * 2 - 1, 1 - vv * 2, 0.5).applyMatrix4(inv).applyQuaternion(cam.quaternion).normalize();
      return [tmp.x, tmp.y, tmp.z];
    };
    this.light.addSample(px, W, H, dirAt);
    this.world.lighting.setFromEstimate(this.light.estimate());
  }
}

function stopStream(stream) {
  for (const t of stream.getTracks()) { try { t.stop(); } catch (_) { /* ignore */ } }
}
