// Funkin' AR: real-world lighting.
//
// Three sources, best first:
//  1. WebXR light estimation (ARCore): spherical-harmonics ambient light, the
//     main light's direction/colour/intensity, and a reflection cube map.
//  2. Camera estimate: the camera feed is projected into a world-space
//     environment map as you look around (using the gyroscope). From it we take
//     spherical-harmonics ambient light, pull out the dominant light for
//     direction and shadows, and build a reflection map for shiny parts.
//  3. Studio: a neutral, soft room light when no camera is available.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { reflectiveMaterials } from './characters.js';

const SRGB_TO_LIN = new Float32Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});
const linToSrgb8 = (v) => {
  v = Math.max(0, Math.min(1, v));
  const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
};

export function colorTemperature(r, g, b) {
  const X = 0.4124 * r + 0.3576 * g + 0.1805 * b;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Zc = 0.0193 * r + 0.1192 * g + 0.9505 * b;
  const s = X + Y + Zc;
  if (s <= 1e-6) return 6500;
  const x = X / s, y = Y / s;
  const n = (x - 0.332) / (0.1858 - y);
  const cct = 449 * n ** 3 + 3525 * n ** 2 + 6823.3 * n + 5520.33;
  return Math.max(1500, Math.min(12000, cct));
}

const EW = 64, EH = 32; // environment map resolution (equirectangular)
const Y00 = 0.282095;

export class Lighting {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;
    this.pmrem = new THREE.PMREMGenerator(renderer);

    this.probe = new THREE.LightProbe();
    this.probe.intensity = 0;
    scene.add(this.probe);

    this.key = new THREE.DirectionalLight(0xffffff, 0);
    this.key.castShadow = true;
    const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
    this.key.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
    this.key.shadow.radius = 4;
    this.key.shadow.bias = -0.0005;
    scene.add(this.key, this.key.target);

    this.shTarget = new THREE.SphericalHarmonics3();
    this.keyDir = new THREE.Vector3(0.4, 1, 0.5).normalize();
    this.keyDirTarget = this.keyDir.clone();
    this.keyColor = new THREE.Color(1, 1, 1);
    this.keyColorTarget = new THREE.Color(1, 1, 1);
    this.keyE = 0;
    this.keyETarget = 0;
    this.directness = 0.5;
    this.focus = new THREE.Vector3();
    this.radius = 1;
    this.mode = 'studio';
    this.info = { source: 'Studio light', detail: '', cct: 5600, brightness: 0.6, azimuth: 0, elevation: 55, directness: 0.5, coverage: 0, color: '#ffffff' };
    this.reflectionTex = null;

    // Precompute environment-map texel directions and solid angles.
    this.dirs = new Float32Array(EW * EH * 3);
    this.dOmega = new Float32Array(EW * EH);
    this.basis = new Float32Array(EW * EH * 9);
    const b = new Array(9).fill(0);
    const v = new THREE.Vector3();
    for (let y = 0; y < EH; y++) {
      const lat = (0.5 - (y + 0.5) / EH) * Math.PI;
      for (let x = 0; x < EW; x++) {
        const lon = ((x + 0.5) / EW - 0.5) * 2 * Math.PI;
        const j = y * EW + x;
        v.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon));
        this.dirs.set([v.x, v.y, v.z], j * 3);
        this.dOmega[j] = ((2 * Math.PI) / EW) * (Math.PI / EH) * Math.cos(lat);
        THREE.SphericalHarmonics3.getBasisAt(v, b);
        this.basis.set(b, j * 9);
      }
    }
  }

  // ------------------------------------------------------------ modes
  releaseCameraEnv() {
    if (this.envRT) { this.envRT.dispose(); this.envRT = null; }
    this.video = null;
  }

  useStudio() {
    this.releaseCameraEnv();
    this.mode = 'studio';
    if (!this.roomEnv) this.roomEnv = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.roomEnv;
    this.scene.environmentIntensity = 0.75;
    this.probe.intensity = 0;
    this.setReflection(null);
    this.keyDirTarget.set(0.45, 1, 0.6).normalize();
    this.keyDir.copy(this.keyDirTarget);
    this.keyColorTarget.setHex(0xfff1df);
    this.keyColor.copy(this.keyColorTarget);
    this.keyETarget = this.keyE = 2.6;
    this.directness = 0.6;
    Object.assign(this.info, { source: 'Studio light', detail: 'No camera, so a neutral soft-box is used.', cct: 5600, brightness: 0.6, coverage: 0 });
  }

  useCamera(video, getCameraQuaternion, longSideFovDeg = 65) {
    this.mode = 'camera';
    this.video = video;
    this.getCamQ = getCameraQuaternion;
    this.fovLong = longSideFovDeg;
    this.scene.environment = null;
    this.probe.intensity = 1;
    this.sampler = document.createElement('canvas');
    this.sctx = this.sampler.getContext('2d', { willReadFrequently: true });
    this.acc = new Float32Array(EW * EH * 3);
    this.conf = new Float32Array(EW * EH);
    this.env = new Float32Array(EW * EH * 3);
    this.envCanvas = document.createElement('canvas');
    this.envCanvas.width = EW; this.envCanvas.height = EH;
    this.envBig = document.createElement('canvas');
    this.envBig.width = 256; this.envBig.height = 128;
    this.envTex = new THREE.CanvasTexture(this.envBig);
    this.envTex.mapping = THREE.EquirectangularReflectionMapping;
    this.envTex.colorSpace = THREE.SRGBColorSpace;
    this.lastSample = 0;
    this.lastEnv = 0;
    this.firstSample = true;
    this.setNeutral(0.35);
    Object.assign(this.info, { source: 'Camera light estimate', detail: 'Look around slowly to capture more of the room.', coverage: 0 });
  }

  useXR(xrLight) {
    this.releaseCameraEnv();
    this.mode = 'xr';
    this.xrLight = xrLight;
    this.xrActive = false;
    this.scene.environment = null;
    this.probe.intensity = 1;
    this.setNeutral(0.45);
    this.xrStart = performance.now();
    Object.assign(this.info, { source: 'Waiting for light estimate', detail: 'Move your phone a little so ARCore can measure the light.', coverage: 0 });
  }

  onXREstimationStart() {
    this.xrActive = true;
    if (this.xrLight && this.xrLight.environment) this.setReflection(this.xrLight.environment);
    Object.assign(this.info, { source: 'Real-world light (ARCore)', detail: 'Ambient light, main light and reflections come from your room.' });
  }

  onXREstimationEnd() {
    this.xrActive = false;
    if (this.mode === 'xr') Object.assign(this.info, { source: 'Light estimate lost', detail: 'Using the last measured light.' });
  }

  setNeutral(L) {
    this.shTarget.zero();
    this.shTarget.coefficients[0].setScalar(L / Y00);
    this.probe.sh.copy(this.shTarget);
    this.keyDirTarget.set(0.3, 1, 0.4).normalize();
    this.keyColorTarget.setRGB(1, 1, 1);
    this.keyETarget = 1.2;
  }

  setReflection(tex) {
    this.reflectionTex = tex;
    for (const m of reflectiveMaterials) {
      if (m.envMap === tex) continue;
      const kindChanged = !m.envMap !== !tex || (m.envMap && tex && m.envMap.isCubeTexture !== tex.isCubeTexture);
      m.envMap = tex;
      if (kindChanged) m.needsUpdate = true;
    }
  }

  setStageFocus(center, radius) {
    this.focus.copy(center);
    this.radius = Math.max(0.05, radius);
  }

  // ------------------------------------------------------------ camera estimate
  sampleCamera() {
    const v = this.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return;
    const vw = v.videoWidth, vh = v.videoHeight;
    const W = 48, H = Math.max(16, Math.round((48 * vh) / vw));
    if (this.sampler.width !== W || this.sampler.height !== H) { this.sampler.width = W; this.sampler.height = H; }
    this.sctx.drawImage(v, 0, 0, W, H);
    let data;
    try { data = this.sctx.getImageData(0, 0, W, H).data; } catch (_) { return; }

    const T = Math.tan(THREE.MathUtils.degToRad(this.fovLong / 2));
    const tanH = vw >= vh ? T : (T * vw) / vh;
    const tanV = vh >= vw ? T : (T * vh) / vw;

    // Frame statistics for unseen directions: average of the top, middle and bottom of the frame.
    const band = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    for (let y = 0; y < H; y++) {
      const bi = Math.min(2, Math.floor((y / H) * 3));
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        band[bi][0] += SRGB_TO_LIN[data[i]];
        band[bi][1] += SRGB_TO_LIN[data[i + 1]];
        band[bi][2] += SRGB_TO_LIN[data[i + 2]];
        band[bi][3]++;
      }
    }
    for (const bnd of band) for (let k = 0; k < 3; k++) bnd[k] /= Math.max(1, bnd[3]);

    // World -> camera rotation
    const q = this.getCamQ().clone().invert();
    const m = new THREE.Matrix4().makeRotationFromQuaternion(q).elements;
    const rate = this.firstSample ? 1 : 0.3;
    this.firstSample = false;
    const { dirs, acc, conf, env } = this;
    for (let j = 0; j < EW * EH; j++) {
      const dx = dirs[j * 3], dy = dirs[j * 3 + 1], dz = dirs[j * 3 + 2];
      const cx = m[0] * dx + m[4] * dy + m[8] * dz;
      const cy = m[1] * dx + m[5] * dy + m[9] * dz;
      const cz = m[2] * dx + m[6] * dy + m[10] * dz;
      if (cz < -0.05) {
        const u = cx / -cz / tanH;
        const w = cy / -cz / tanV;
        if (u > -1 && u < 1 && w > -1 && w < 1) {
          const px = Math.min(W - 1, Math.round((u * 0.5 + 0.5) * (W - 1)));
          const py = Math.min(H - 1, Math.round((0.5 - w * 0.5) * (H - 1)));
          const i = (py * W + px) * 4;
          for (let k = 0; k < 3; k++) acc[j * 3 + k] += (SRGB_TO_LIN[data[i + k]] - acc[j * 3 + k]) * rate;
          conf[j] += (1 - conf[j]) * rate;
        }
      }
      // Fill: blend captured texels with a sky/horizon/ground guess from the current frame.
      const t = dy;
      const fb = t > 0 ? band[0] : band[2];
      const a = Math.min(1, Math.abs(t) * 1.6);
      const c = conf[j];
      for (let k = 0; k < 3; k++) {
        const guess = band[1][k] * (1 - a) + fb[k] * a;
        env[j * 3 + k] = acc[j * 3 + k] * c + guess * (1 - c);
      }
    }
    this.solveEnvironment(env, true);
  }

  // Split an environment into ambient (SH) + one dominant directional light.
  solveEnvironment(env, fromCamera) {
    const N = EW * EH;
    const { dirs, dOmega, basis } = this;
    let lumSum = 0, omegaSum = 0, maxLum = 0;
    for (let j = 0; j < N; j++) {
      const L = 0.2126 * env[j * 3] + 0.7152 * env[j * 3 + 1] + 0.0722 * env[j * 3 + 2];
      lumSum += L * dOmega[j];
      omegaSum += dOmega[j];
      if (L > maxLum) maxLum = L;
    }
    const mean = lumSum / omegaSum;
    const thr = Math.max(mean * 2.0, maxLum * 0.65, 0.02);

    const sh = this.shTarget;
    sh.zero();
    const kd = new THREE.Vector3();
    const kc = [0, 0, 0];
    let keyE = 0;
    let cov = 0;
    for (let j = 0; j < N; j++) {
      let r = env[j * 3], g = env[j * 3 + 1], b = env[j * 3 + 2];
      const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const w = dOmega[j];
      if (L > thr) {
        // LDR cameras clip bright lights; treat clipped texels as much brighter than they look.
        const clipped = Math.max(r, g, b) > 0.97;
        const excess = (L - thr) * (clipped ? 6 : 1.5) * w;
        keyE += excess;
        kd.x += dirs[j * 3] * excess; kd.y += dirs[j * 3 + 1] * excess; kd.z += dirs[j * 3 + 2] * excess;
        kc[0] += (r / L) * excess; kc[1] += (g / L) * excess; kc[2] += (b / L) * excess;
        const s = thr / L;
        r *= s; g *= s; b *= s;
      }
      for (let k = 0; k < 9; k++) {
        const y = basis[j * 9 + k] * w;
        const c = sh.coefficients[k];
        c.x += r * y; c.y += g * y; c.z += b * y;
      }
      if (fromCamera && this.conf[j] > 0.5) cov += w;
    }

    const ambientMean = sh.coefficients[0].x * Y00 * 0.2126 + sh.coefficients[0].y * Y00 * 0.7152 + sh.coefficients[0].z * Y00 * 0.0722;
    if (keyE > 1e-5 && kd.lengthSq() > 1e-10) {
      kd.normalize();
      // Keep a little light above the horizon so shadows land on the floor.
      if (kd.y < 0.25) { kd.y = 0.25; kd.normalize(); }
      this.keyDirTarget.copy(kd);
      const mx = Math.max(kc[0], kc[1], kc[2]) || 1;
      this.keyColorTarget.setRGB(kc[0] / mx, kc[1] / mx, kc[2] / mx);
    }
    // Directional strength: what was pulled out, capped to a plausible range.
    this.keyETarget = Math.min(keyE, Math.PI * ambientMean * 3.0);
    // A floor of soft directional light from above keeps form readable in flat light.
    this.keyETarget = Math.max(this.keyETarget, Math.PI * ambientMean * 0.25);

    if (fromCamera) {
      this.info.coverage = cov / (4 * Math.PI);
      this.writeEnvCanvas(env);
    }
  }

  writeEnvCanvas(env) {
    const ctx = this.envCanvas.getContext('2d');
    const img = ctx.createImageData(EW, EH);
    for (let j = 0; j < EW * EH; j++) {
      img.data[j * 4] = linToSrgb8(env[j * 3]);
      img.data[j * 4 + 1] = linToSrgb8(env[j * 3 + 1]);
      img.data[j * 4 + 2] = linToSrgb8(env[j * 3 + 2]);
      img.data[j * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    this.envDirty = true;
  }

  rebuildReflection() {
    if (!this.envDirty) return;
    this.envDirty = false;
    const big = this.envBig.getContext('2d');
    big.imageSmoothingEnabled = true;
    big.imageSmoothingQuality = 'high';
    big.drawImage(this.envCanvas, 0, 0, this.envBig.width, this.envBig.height);
    this.envTex.needsUpdate = true;
    const rt = this.pmrem.fromEquirectangular(this.envTex);
    const old = this.envRT;
    this.envRT = rt;
    this.setReflection(rt.texture);
    if (old) old.dispose();
  }

  // ------------------------------------------------------------ per frame
  update(dt, nowMs) {
    if (this.mode === 'camera') {
      if (nowMs - this.lastSample > 100) { this.lastSample = nowMs; this.sampleCamera(); }
      if (nowMs - this.lastEnv > 650) { this.lastEnv = nowMs; this.rebuildReflection(); }
    } else if (this.mode === 'xr' && !this.xrActive && nowMs - this.xrStart > 6000 && this.info.source.startsWith('Waiting')) {
      Object.assign(this.info, { source: 'Neutral light', detail: 'This device did not share a light estimate, so a neutral light is used.' });
    } else if (this.mode === 'xr' && this.xrActive && this.xrLight) {
      this.shTarget.copy(this.xrLight.lightProbe.sh);
      const dl = this.xrLight.directionalLight;
      if (dl.position.lengthSq() > 1e-6) this.keyDirTarget.copy(dl.position).normalize();
      this.keyColorTarget.copy(dl.color);
      this.keyETarget = dl.intensity;
      if (this.xrLight.environment && this.reflectionTex !== this.xrLight.environment) this.setReflection(this.xrLight.environment);
    }

    // Smooth everything so the light never flickers.
    const a = 1 - Math.exp(-dt * (this.mode === 'xr' ? 6 : 3));
    if (this.mode !== 'studio') {
      for (let k = 0; k < 9; k++) this.probe.sh.coefficients[k].lerp(this.shTarget.coefficients[k], a);
    }
    this.keyDir.lerp(this.keyDirTarget, a).normalize();
    this.keyColor.lerp(this.keyColorTarget, a);
    this.keyE += (this.keyETarget - this.keyE) * a;

    // Place the shadow-casting key light around the stage.
    const L = this.key;
    L.color.copy(this.keyColor);
    L.intensity = this.keyE;
    L.target.position.copy(this.focus);
    L.position.copy(this.focus).addScaledVector(this.keyDir, this.radius * 4);
    const cam = L.shadow.camera;
    const r = this.radius * 1.15;
    if (cam.right !== r) {
      cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
      cam.near = this.radius * 0.5; cam.far = this.radius * 8;
      cam.updateProjectionMatrix();
      L.shadow.normalBias = this.radius * 0.004;
    }

    // UI numbers
    let amb;
    if (this.mode === 'studio') {
      amb = new THREE.Color(0.55, 0.55, 0.55);
    } else {
      const c0 = this.probe.sh.coefficients[0];
      amb = new THREE.Color(c0.x * Y00, c0.y * Y00, c0.z * Y00);
    }
    const ambLum = 0.2126 * amb.r + 0.7152 * amb.g + 0.0722 * amb.b;
    const direct = this.keyE / Math.PI;
    this.directness = direct / (direct + ambLum + 1e-4);
    const total = new THREE.Color().copy(amb).add(this.keyColor.clone().multiplyScalar(direct));
    this.info.cct = colorTemperature(total.r, total.g, total.b);
    this.info.brightness = Math.min(1, Math.sqrt(ambLum + direct) / 0.9);
    this.info.directness = this.directness;
    this.info.elevation = THREE.MathUtils.radToDeg(Math.asin(Math.max(-1, Math.min(1, this.keyDir.y))));
    this.info.azimuth = THREE.MathUtils.radToDeg(Math.atan2(this.keyDir.x, this.keyDir.z));
    const disp = amb.clone().multiplyScalar(1 / Math.max(amb.r, amb.g, amb.b, 1e-4));
    this.info.color = '#' + disp.getHexString();
  }

  // Shadow darkness follows how direct the light is: hard sun = dark shadows, overcast = faint.
  shadowOpacity() {
    if (this.mode === 'studio') return 0.38;
    return 0.12 + this.directness * 0.55;
  }
}
