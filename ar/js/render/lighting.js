// Real-world lighting for the characters.
//
// In AR (ARCore via WebXR "light-estimation") we get, every frame:
//   - spherical-harmonics ambient light (direction-dependent color/brightness)
//   - the main light's direction, color and intensity
//   - an HDR reflection cube map of the room
// These drive a THREE.LightProbe, a shadow-casting DirectionalLight and the
// sprites' reflections. Values are smoothed over time (no flicker), the main
// light is kept above the horizon, and overall exposure is matched to the
// camera's auto exposure while keeping the room's light ratios and color
// temperature. Without estimation a neutral indoor light is used, and the
// user can adjust everything by hand.

import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
const tmpV = new THREE.Vector3();
const tmpE = new THREE.Vector3();

/** Correlated color temperature (Kelvin) of a linear RGB color. */
export function colorTemperature(r, g, b) {
  const X = 0.4124 * r + 0.3576 * g + 0.1805 * b;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
  const s = X + Y + Z;
  if (s <= 1e-6) return 6500;
  const x = X / s;
  const y = Y / s;
  const n = (x - 0.332) / (0.1858 - y);
  return Math.max(1500, Math.min(15000, 449 * n ** 3 + 3525 * n ** 2 + 6823.3 * n + 5520.33));
}

/** Linear RGB tint for a color temperature (approximation, normalized). */
export function kelvinToRGB(k) {
  const t = k / 100;
  let r; let g; let b;
  if (t <= 66) { r = 255; g = 99.4708025861 * Math.log(t) - 161.1195681661; b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307; }
  else { r = 329.698727446 * (t - 60) ** -0.1332047592; g = 288.1221695283 * (t - 60) ** -0.0755148492; b = 255; }
  const c = new THREE.Color().setRGB(Math.min(255, Math.max(0, r)) / 255, Math.min(255, Math.max(0, g)) / 255, Math.min(255, Math.max(0, b)) / 255, THREE.SRGBColorSpace);
  const m = Math.max(c.r, c.g, c.b);
  return c.multiplyScalar(1 / m);
}

const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
// SH coefficients and irradiance are Vector3 (x, y, z = r, g, b) in three.js
const lumV = (v) => 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z;

/** Ambient SH (radiance) for "a + b*y" sky-ish lighting with a color. */
function gradientSH(sh, color, a, b, groundTint = 0.85) {
  sh.zero();
  // projection of L(w) = a + b*y onto SH (three's basis order)
  const c0 = a * 3.5449077;
  const c1 = b * 2.0466534;
  sh.coefficients[0].set(color.r, color.g, color.b).multiplyScalar(c0);
  sh.coefficients[1].set(color.r, color.g, color.b).multiplyScalar(c1 * groundTint);
  return sh;
}

export class LightingRig {
  /** @param {THREE.WebGLRenderer} renderer @param {THREE.Scene} scene */
  constructor(renderer, scene, { mobile = false } = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.probe = new THREE.LightProbe();
    scene.add(this.probe);

    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    const size = mobile ? 1024 : 2048;
    this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.01;
    this.sun.shadow.radius = 4;
    scene.add(this.sun, this.sun.target);

    // current (smoothed) and target values
    this.cur = { sh: new THREE.SphericalHarmonics3(), dir: new THREE.Vector3(0.35, 0.85, 0.4).normalize(), sun: new THREE.Color(1, 0.96, 0.9), sunI: 1.6 };
    this.tgt = { sh: new THREE.SphericalHarmonics3(), dir: this.cur.dir.clone(), sun: this.cur.sun.clone(), sunI: 1.6 };
    this.source = 'room'; // 'room' | 'xr' | 'camera'
    this.manual = { enabled: false, azimuth: 35, elevation: 55, intensity: 1, kelvin: 4200 };
    this.userExposure = 1;
    this.autoExposure = true;
    this.exposure = 1;
    this.shadowOpacity = 0.45;
    this.shadowSoftness = 0.5;
    this.envTexture = null;
    this.xr = null; // {probe, binding, probeSpace}
    this.lastEstimate = 0;
    this.listeners = new Set();
    this.setRoomDefault();
    this.cur.sh.copy(this.tgt.sh);
    this.apply();
  }

  /** Neutral indoor light: soft ceiling light + warm key from above-front. */
  setRoomDefault() {
    gradientSH(this.tgt.sh, new THREE.Color(1, 0.97, 0.93), 0.62, 0.28);
    this.tgt.dir.set(0.35, 0.85, 0.4).normalize();
    this.tgt.sun.setRGB(1, 0.95, 0.88);
    this.tgt.sunI = 1.5;
  }

  applyManual() {
    const m = this.manual;
    const az = THREE.MathUtils.degToRad(m.azimuth);
    const el = THREE.MathUtils.degToRad(m.elevation);
    const tint = kelvinToRGB(m.kelvin);
    gradientSH(this.tgt.sh, tint, 0.55 * m.intensity, 0.25 * m.intensity);
    this.tgt.dir.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    this.tgt.sun.copy(tint);
    this.tgt.sunI = 1.6 * m.intensity;
  }

  // ------------------------------------------------------------------ WebXR

  /** Start light estimation for an AR session (no-op if unsupported). */
  async startXR(session) {
    this.stopXR();
    if (!session.requestLightProbe) return false;
    try {
      const fmt = session.preferredReflectionFormat;
      const probe = await session.requestLightProbe(fmt ? { reflectionFormat: fmt } : undefined);
      const gl = this.renderer.getContext();
      let binding = null;
      if (typeof XRWebGLBinding !== 'undefined') {
        try {
          if (fmt === 'rgba16f') gl.getExtension('EXT_color_buffer_half_float');
          binding = new XRWebGLBinding(session, gl);
        } catch (_) { binding = null; }
      }
      this.xr = { probe, binding, session, gotEstimate: false };
      if (binding && binding.getReflectionCubeMap) {
        const rt = new THREE.WebGLCubeRenderTarget(16);
        this.envTexture = rt.texture;
        this.envRT = rt;
        const onReflection = () => this.updateReflection();
        probe.addEventListener('reflectionchange', onReflection);
        this.xr.onReflection = onReflection;
      }
      return true;
    } catch (err) {
      console.warn('Light estimation unavailable:', err);
      this.xr = null;
      return false;
    }
  }

  updateReflection() {
    if (!this.xr || !this.xr.binding || !this.envTexture) return;
    try {
      const cube = this.xr.binding.getReflectionCubeMap(this.xr.probe);
      if (cube) {
        const props = this.renderer.properties.get(this.envTexture);
        props.__webglTexture = cube;
        props.__webglInit = true;
        this.envTexture.needsPMREMUpdate = true;
        this.notify();
      }
    } catch (err) {
      console.warn('Reflection map failed', err);
    }
  }

  stopXR() {
    if (this.xr && this.xr.onReflection) this.xr.probe.removeEventListener('reflectionchange', this.xr.onReflection);
    this.xr = null;
    if (this.envRT) {
      // the WebGL texture belongs to the XR session; just drop our wrapper
      this.renderer.properties.remove(this.envTexture);
      this.envRT = null;
    }
    this.envTexture = null;
    if (this.source === 'xr') { this.source = 'room'; this.setRoomDefault(); }
    this.notify();
  }

  /**
   * Read this frame's estimate.
   * @param {XRFrame} frame
   * @param {XRReferenceSpace} refSpace
   */
  updateXR(frame, refSpace) {
    if (!this.xr || this.manual.enabled) return;
    let est = null;
    try { est = frame.getLightEstimate(this.xr.probe); } catch (_) { est = null; }
    if (!est) return;
    // probe space orientation (normally aligned with the world)
    let q = null;
    try {
      const pose = frame.getPose(this.xr.probe.probeSpace, refSpace);
      if (pose) {
        const o = pose.transform.orientation;
        q = new THREE.Quaternion(o.x, o.y, o.z, o.w);
        if (Math.abs(q.w) > 0.99999) q = null;
      }
    } catch (_) { q = null; }

    const sh = this.tgt.sh;
    sh.fromArray(est.sphericalHarmonicsCoefficients);
    if (q) {
      // rotate the linear band (exact) - the quadratic band is left as is
      const l1 = [sh.coefficients[3], sh.coefficients[1], sh.coefficients[2]]; // x, y, z
      const rot = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(q));
      for (const ch of ['x', 'y', 'z']) {
        tmpV.set(l1[0][ch], l1[1][ch], l1[2][ch]).applyMatrix3(rot);
        l1[0][ch] = tmpV.x; l1[1][ch] = tmpV.y; l1[2][ch] = tmpV.z;
      }
    }
    const d = est.primaryLightDirection;
    tmpV.set(d.x, d.y, d.z);
    if (q) tmpV.applyQuaternion(q);
    if (tmpV.lengthSq() > 1e-6) this.tgt.dir.copy(tmpV.normalize());
    const I = est.primaryLightIntensity;
    const m = Math.max(I.x, I.y, I.z, 1e-6);
    this.tgt.sun.setRGB(I.x / m, I.y / m, I.z / m);
    this.tgt.sunI = m;
    this.source = 'xr';
    if (!this.xr.gotEstimate) { this.xr.gotEstimate = true; this.notify(); }
    this.lastEstimate = performance.now();
  }

  /**
   * Estimate from the camera picture (camera mode, see xr/camlight.js).
   * @param {{sh:ArrayLike<number>, dir:number[], color:number[], intensity:number}} est
   */
  setFromEstimate(est) {
    if (this.manual.enabled || this.source === 'xr' || !est) return;
    this.tgt.sh.fromArray(est.sh);
    this.tgt.dir.set(est.dir[0], est.dir[1], est.dir[2]).normalize();
    this.tgt.sun.setRGB(est.color[0], est.color[1], est.color[2]);
    this.tgt.sunI = est.intensity;
    if (this.source !== 'camera') { this.source = 'camera'; this.notify(); }
    this.lastEstimate = performance.now();
  }

  /** Back to the default light after camera mode. */
  stopCamera() {
    if (this.source === 'camera') { this.source = 'room'; this.setRoomDefault(); this.notify(); }
  }

  // ------------------------------------------------------------------ per frame

  /** Smooth toward the targets and push values into three.js lights. */
  update(dt) {
    if (this.manual.enabled) this.applyManual();
    const k = 1 - Math.exp(-dt / 0.35);
    const cs = this.cur.sh.coefficients;
    const ts = this.tgt.sh.coefficients;
    for (let i = 0; i < 9; i++) cs[i].lerp(ts[i], k);
    // keep the key light at least ~14° above the horizon so shadows stay on the stage
    tmpV.copy(this.tgt.dir);
    if (tmpV.y < 0.25) { tmpV.y = 0.25; tmpV.normalize(); }
    this.cur.dir.lerp(tmpV, k).normalize();
    this.cur.sun.lerp(this.tgt.sun, k);
    this.cur.sunI += (this.tgt.sunI - this.cur.sunI) * k;
    this.apply();
  }

  /** Irradiance (luminance) arriving at a surface facing n. */
  irradianceAt(n) {
    const e = this.cur.sh.getIrradianceAt(n, tmpE);
    const amb = lumV(e);
    const sun = lum(this.cur.sun) * this.cur.sunI * Math.max(0, n.dot(this.cur.dir));
    return { amb, sun };
  }

  apply() {
    // how bright is a character facing a horizontal direction, on average
    let amb = 0;
    let sun = 0;
    const dirs = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
    for (const [x, y, z] of dirs) {
      const r = this.irradianceAt(tmpV.set(x, y + 0.2, z).normalize());
      amb += r.amb / dirs.length;
      sun += r.sun / dirs.length;
    }
    const total = Math.max(amb + sun, 1e-4);
    // the camera auto-exposes, so a dim room still looks normal on screen:
    // normalize most (not all) of the absolute level
    const target = Math.PI * 0.92;
    let exposure = this.autoExposure ? Math.pow(target / total, 0.85) : 1;
    exposure = THREE.MathUtils.clamp(exposure, 0.15, 6) * this.userExposure;
    this.exposure = exposure;

    this.probe.sh.copy(this.cur.sh);
    this.probe.intensity = exposure;
    this.sun.color.copy(this.cur.sun);
    this.sun.intensity = this.cur.sunI * exposure;

    // how directional is the light? (strong key = dark, crisp shadows)
    const directional = sun / total;
    this.shadowOpacity = THREE.MathUtils.clamp(0.18 + directional * 0.75, 0.18, 0.78);
    this.shadowSoftness = THREE.MathUtils.clamp(1 - directional, 0.15, 1);
    this.sun.shadow.radius = 2 + this.shadowSoftness * 7;
  }

  /** Fit the shadow camera tightly around the stage. */
  fitShadow(center, radius) {
    const r = Math.max(radius, 0.05);
    this.sun.target.position.copy(center);
    this.sun.position.copy(center).addScaledVector(this.cur.dir, r * 4);
    const cam = this.sun.shadow.camera;
    cam.left = -r * 1.3; cam.right = r * 1.3; cam.top = r * 1.3; cam.bottom = -r * 1.3;
    cam.near = r * 0.5; cam.far = r * 8;
    cam.updateProjectionMatrix();
    this.sun.target.updateMatrixWorld();
  }

  /** Grain amount for the sprites: dimmer rooms give noisier camera images. */
  grainAmount() {
    const e = this.irradianceAt(UP);
    const brightness = Math.min(1, (e.amb + e.sun) / (Math.PI * 1.2));
    return 0.012 + (1 - brightness) * 0.03;
  }

  info() {
    const e = this.cur.sh.getIrradianceAt(UP, new THREE.Vector3());
    const amb = new THREE.Color(e.x, e.y, e.z);
    const sun = this.cur.sun.clone().multiplyScalar(this.cur.sunI);
    const mix = amb.clone().add(sun);
    const az = (THREE.MathUtils.radToDeg(Math.atan2(this.cur.dir.x, this.cur.dir.z)) + 360) % 360;
    const el = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(this.cur.dir.y, -1, 1)));
    return {
      source: this.manual.enabled ? 'manual' : this.source,
      kelvin: Math.round(colorTemperature(mix.r, mix.g, mix.b) / 50) * 50,
      azimuth: Math.round(az),
      elevation: Math.round(el),
      exposure: this.exposure,
      reflections: !!this.envTexture,
      shadowOpacity: this.shadowOpacity,
    };
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  notify() { for (const fn of this.listeners) fn(); }
}
