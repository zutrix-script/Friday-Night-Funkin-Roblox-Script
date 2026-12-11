// Real-world occlusion from the phone's depth sensing (ARCore Depth API via
// WebXR "depth-sensing"). Every frame the depth image is resampled into a
// small screen-aligned grid of meters, smoothed over time and uploaded as a
// texture; sprite pixels behind a real surface (a table, a chair, your hand)
// are hidden.
//
// Orientation of the depth image differs between devices and browser
// versions, so it is self-calibrated: once the stage is placed we know where
// the floor is, and the mapping whose depths best match the floor wins.

import * as THREE from 'three';

const GW = 48;
const GH = 64;

// candidate mappings from normalized view coords (top-left origin) to the API's
const CANDIDATES = [
  (x, y) => [x, y],
  (x, y) => [x, 1 - y],
  (x, y) => [1 - x, y],
  (x, y) => [1 - x, 1 - y],
];

const tmp = new THREE.Vector3();
const ray = new THREE.Ray();
const vcam = new THREE.Camera();

/** A camera matching an XRView (world = the XR reference space). */
function viewCamera(view) {
  vcam.matrixWorld.fromArray(view.transform.matrix);
  vcam.matrixWorldInverse.copy(vcam.matrixWorld).invert();
  vcam.projectionMatrix.fromArray(view.projectionMatrix);
  vcam.projectionMatrixInverse.copy(vcam.projectionMatrix).invert();
  return vcam;
}

export class DepthOcclusion {
  constructor() {
    this.grid = new Float32Array(GW * GH);
    this.half = new Uint16Array(GW * GH);
    this.texture = new THREE.DataTexture(this.half, GW, GH, THREE.RedFormat, THREE.HalfFloatType);
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.flipY = false;
    this.texture.needsUpdate = true;
    this.enabled = true;
    this.available = false;
    this.active = false;
    this.mapping = null;           // index into CANDIDATES once calibrated
    this.errors = new Float64Array(CANDIDATES.length);
    this.samples = 0;
    this.direct = null;            // fast path after verification
    this.frameCount = 0;
    this.floorY = null;
  }

  reset() {
    this.mapping = null;
    this.errors.fill(0);
    this.samples = 0;
    this.direct = null;
    this.active = false;
    this.grid.fill(0);
  }

  /** The placed stage gives a known floor height for calibration. */
  setFloor(y) {
    if (this.floorY !== null && Math.abs(this.floorY - y) <= 0.02) return;
    this.floorY = y;
    if (this.mapping === null) { this.errors.fill(0); this.samples = 0; }
  }

  /**
   * @param {XRFrame} frame
   * @param {XRView} view   (its transform is in the same space as the scene)
   */
  update(frame, view) {
    this.active = false;
    if (!this.enabled || !frame.getDepthInformation) return false;
    let depth = null;
    try { depth = frame.getDepthInformation(view); } catch (_) { depth = null; }
    if (!depth || !depth.width) return false;
    this.available = true;

    if (this.mapping === null) {
      this.calibrate(depth, viewCamera(view));
      return false;
    }
    this.frameCount++;
    const map = CANDIDATES[this.mapping];
    const read = this.direct ? this.makeDirect(depth) : (x, y) => depth.getDepthInMeters(x, y);
    const g = this.grid;
    const a = 0.5; // temporal smoothing
    for (let j = 0; j < GH; j++) {
      const ny = (j + 0.5) / GH;
      for (let i = 0; i < GW; i++) {
        const [x, y] = map((i + 0.5) / GW, ny);
        let d;
        try { d = read(x, y); } catch (_) { d = 0; }
        if (!(d > 0) || !Number.isFinite(d)) d = 0;
        const k = j * GW + i;
        g[k] = g[k] > 0 && d > 0 ? g[k] + (d - g[k]) * a : d;
        this.half[k] = THREE.DataUtils.toHalfFloat(g[k]);
      }
    }
    this.texture.needsUpdate = true;
    this.active = true;
    return true;
  }

  /** Build a fast reader using the documented transform; verified against getDepthInMeters. */
  makeDirect(depth) {
    const m = depth.normDepthBufferFromNormView.matrix;
    const w = depth.width;
    const h = depth.height;
    const scale = depth.rawValueToMeters;
    const buf = depth.data;
    const view = this.direct === 'f32' ? new Float32Array(buf) : new Uint16Array(buf);
    return (x, y) => {
      const u = m[0] * x + m[4] * y + m[12];
      const v = m[1] * x + m[5] * y + m[13];
      const c = Math.min(w - 1, Math.max(0, Math.floor(u * w)));
      const r = Math.min(h - 1, Math.max(0, Math.floor(v * h)));
      return view[r * w + c] * scale;
    };
  }

  calibrate(depth, camera) {
    if (this.floorY === null) return;
    // sample points in the lower part of the view, where the floor usually is
    const pts = [[0.2, 0.85], [0.5, 0.9], [0.8, 0.85], [0.3, 0.7], [0.7, 0.7], [0.5, 0.6], [0.15, 0.55], [0.85, 0.55]];
    const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const viewInv = camera.matrixWorldInverse;
    let used = 0;
    for (const [nx, ny] of pts) {
      // ray through this pixel
      tmp.set(nx * 2 - 1, 1 - ny * 2, 0.5).unproject(camera);
      ray.set(camPos, tmp.sub(camPos).normalize());
      if (ray.direction.y > -0.05) continue;
      const t = (this.floorY - camPos.y) / ray.direction.y;
      if (!(t > 0.2 && t < 6)) continue;
      const hit = ray.at(t, new THREE.Vector3());
      const expected = -hit.applyMatrix4(viewInv).z;
      used++;
      CANDIDATES.forEach((f, i) => {
        let d = 0;
        try { const [x, y] = f(nx, ny); d = depth.getDepthInMeters(x, y); } catch (_) { d = 0; }
        const err = d > 0 ? Math.min(2, Math.abs(d - expected)) : 2;
        this.errors[i] += err;
      });
    }
    if (!used) return;
    this.samples += used;
    if (this.samples < 80) return;
    let best = 0;
    for (let i = 1; i < CANDIDATES.length; i++) if (this.errors[i] < this.errors[best]) best = i;
    const sorted = [...this.errors].sort((a, b) => a - b);
    const meanBest = sorted[0] / this.samples;
    // need a clear winner that actually matches the floor
    if (meanBest < 0.25 && sorted[1] > sorted[0] * 1.5) {
      this.mapping = best;
      this.verifyDirect(depth);
    } else if (this.samples > 600) {
      // no clear answer (e.g. floor not visible): keep looking
      this.errors.fill(0);
      this.samples = 0;
    }
  }

  verifyDirect(depth) {
    const fmt = depth.data && depth.data.byteLength === depth.width * depth.height * 4 ? 'f32' : 'u16';
    this.direct = fmt;
    try {
      const reader = this.makeDirect(depth);
      for (let i = 0; i < 24; i++) {
        const x = 0.05 + ((i * 0.37) % 0.9);
        const y = 0.05 + ((i * 0.61) % 0.9);
        const a = reader(x, y);
        const b = depth.getDepthInMeters(x, y);
        if (Math.abs(a - b) > 0.002) { this.direct = null; return; }
      }
    } catch (_) {
      this.direct = null;
    }
  }

  get calibrated() { return this.mapping !== null; }
}
