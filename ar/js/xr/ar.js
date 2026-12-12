// The AR session (WebXR "immersive-ar", backed by ARCore on Android):
// finds the floor with hit testing, shows a placement reticle with a live
// preview of the characters, anchors them where you tap, and feeds the
// renderer with real-world light estimation and depth for occlusion.

import * as THREE from 'three';
import { spriteGlobals } from '../render/materials.js';

/** Can this browser start an AR session? The reason says why not, in plain words. */
export async function checkARSupport() {
  const ua = navigator.userAgent;
  const iOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  if (!window.isSecureContext) {
    return { ok: false, reason: 'Full AR needs the page to be opened over https:// (or localhost).' };
  }
  if (!navigator.xr) {
    return {
      ok: false,
      reason: iOS ? 'iPhone and iPad browsers don\'t support WebXR AR (Apple hasn\'t added it to Safari).'
        : android ? 'This browser has no WebXR AR. Open the page in Chrome for full AR.'
          : 'This browser has no WebXR AR. Full AR works in Chrome on an ARCore Android phone.',
    };
  }
  try {
    const ok = await navigator.xr.isSessionSupported('immersive-ar');
    if (ok) return { ok: true };
    return {
      ok: false,
      reason: android ? 'Chrome can\'t start AR on this phone: it may not support ARCore, or "Google Play Services for AR" is missing or out of date (update it in the Play Store).'
        : 'This device can\'t start AR sessions. Full AR works in Chrome on an ARCore Android phone.',
    };
  } catch (err) {
    return { ok: false, reason: `AR check failed: ${err.message || err}` };
  }
}

const UP = new THREE.Vector3(0, 1, 0);

/** The placement marker: a flat ring on the floor where the characters will stand. */
export function makeReticle() {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.11, 0.135, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false }));
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.025, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff3fa4, depthTest: false }));
  const fill = new THREE.Mesh(new THREE.CircleGeometry(0.11, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x31d6ff, transparent: true, opacity: 0.18, depthTest: false }));
  for (const m of [fill, ring, dot]) { m.renderOrder = 50; g.add(m); }
  g.matrixAutoUpdate = false;
  return g;
}

export class ARMode extends EventTarget {
  /**
   * @param {import('../render/world.js').World} world
   * @param {HTMLElement} overlay  DOM overlay root (HUD) shown over the camera
   */
  constructor(world, overlay) {
    super();
    this.kind = 'ar';
    this.world = world;
    this.overlay = overlay;
    this.session = null;
    this.state = 'off'; // off | starting | scanning | placing | placed
    this.hitSource = null;
    this.refSpace = null;
    this.viewerSpace = null;
    this.anchor = null;
    this.anchorRequest = null;
    this.anchorPaused = false;
    this.reticle = makeReticle();
    this.reticle.visible = false;
    world.scene.add(this.reticle);
    this.hitPose = new THREE.Matrix4();
    this.hitPos = new THREE.Vector3();
    this.floorY = Infinity;
    this.lastHitTime = 0;
    this.sizeMode = 'auto'; // auto | life | table
    this.features = {};
    this.onEnd = this.onEnd.bind(this);
    this.onSelect = this.onSelect.bind(this);
    this.onVisibility = this.onVisibility.bind(this);
  }

  /** The camera the user sees through (for picking characters with a tap). */
  get camera() { return this.world.renderer.xr.getCamera(); }

  get sizeLabel() { return { auto: 'Size: Auto', life: 'Size: Life', table: 'Size: Tabletop' }[this.sizeMode] || 'Size: Auto'; }

  setState(s, detail = {}) {
    if (this.state === s && !detail.force) return;
    this.state = s;
    this.dispatchEvent(new CustomEvent('state', { detail: { state: s, ...detail } }));
  }

  /** Start AR. Must be called from a user gesture (tap). */
  async start() {
    const xr = navigator.xr;
    const base = {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'anchors', 'light-estimation', 'local-floor'],
      domOverlay: { root: this.overlay },
    };
    const withDepth = {
      ...base,
      optionalFeatures: [...base.optionalFeatures, 'depth-sensing'],
      depthSensing: { usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32'] },
    };
    this.setState('starting');
    let session;
    try {
      session = await xr.requestSession('immersive-ar', withDepth);
    } catch (err) {
      // older browsers reject unknown depth options: try again without depth
      if (err && (err.name === 'TypeError' || err.name === 'NotSupportedError')) {
        session = await xr.requestSession('immersive-ar', base);
      } else {
        this.setState('off');
        throw err;
      }
    }
    this.session = session;
    const enabled = session.enabledFeatures || [];
    this.features = {
      domOverlay: !!session.domOverlayState,
      anchors: typeof XRFrame !== 'undefined' && 'createAnchor' in XRFrame.prototype && (enabled.length === 0 || enabled.includes('anchors')),
      light: !!session.requestLightProbe && (enabled.length === 0 || enabled.includes('light-estimation')),
      depth: session.depthUsage === 'cpu-optimized' && (enabled.length === 0 || enabled.includes('depth-sensing')),
    };
    session.addEventListener('end', this.onEnd);
    session.addEventListener('select', this.onSelect);
    session.addEventListener('visibilitychange', this.onVisibility);

    const r = this.world.renderer;
    r.xr.setReferenceSpaceType('local');
    await r.xr.setSession(session);
    this.refSpace = r.xr.getReferenceSpace();
    this.viewerSpace = await session.requestReferenceSpace('viewer');
    try {
      this.hitSource = await session.requestHitTestSource({ space: this.viewerSpace });
    } catch (err) {
      await session.end().catch(() => {});
      throw new Error(`Surface detection failed to start: ${err.message || err}`);
    }
    if (this.features.light) this.features.light = await this.world.lighting.startXR(session);
    this.world.occlusion.reset();
    this.world.occlusion.floorY = null;
    this.world.cast.root.visible = false;
    this.world.onFrame = (dt, frame, cam) => this.frame(dt, frame, cam);
    this.setState('scanning');
    return this.features;
  }

  async end() {
    if (this.session) await this.session.end().catch(() => {});
  }

  onEnd() {
    const s = this.session;
    this.session = null;
    if (s) {
      s.removeEventListener('end', this.onEnd);
      s.removeEventListener('select', this.onSelect);
      s.removeEventListener('visibilitychange', this.onVisibility);
    }
    try { this.hitSource?.cancel(); } catch (_) { /* ignore */ }
    this.hitSource = null;
    try { this.anchor?.delete(); } catch (_) { /* ignore */ }
    this.anchor = null;
    this.anchorRequest = null;
    this.reticle.visible = false;
    this.world.lighting.stopXR();
    this.world.occlusion.reset();
    this.world.occlusion.active = false;
    this.world.onFrame = null;
    this.world.scene.environment = null;
    spriteGlobals.uDesat.value = 0;
    this.setState('off');
    this.dispatchEvent(new Event('end'));
    // back to normal canvas sizing
    setTimeout(() => this.world.resize(), 50);
  }

  onVisibility() {
    this.dispatchEvent(new CustomEvent('visibility', { detail: this.session?.visibilityState }));
  }

  /** XR "select" only fires without DOM overlay (the HUD handles taps otherwise). */
  onSelect() {
    if (this.state === 'placing') this.dispatchEvent(new Event('placerequest'));
    else if (this.state === 'placed') this.dispatchEvent(new Event('tap'));
  }

  /** Go back to placing mode to put the characters somewhere else. */
  replace() {
    if (!this.session) return;
    try { this.anchor?.delete(); } catch (_) { /* ignore */ }
    this.anchor = null;
    this.setState(this.lastHitTime ? 'placing' : 'scanning', { force: true });
  }

  /** Character size for the surface they stand on. */
  autoScale() {
    const cast = this.world.cast;
    const tall = cast.tallest;
    const onTable = this.hitPos.y > this.floorY + 0.4;
    if (this.sizeMode === 'table' || (this.sizeMode === 'auto' && onTable)) return Math.min(1, 0.32 / tall);
    return 1; // life size
  }

  /** Anchor the characters at the reticle. */
  place() {
    if (this.state !== 'placing') return false;
    const cast = this.world.cast;
    this.setRootFromHit();
    cast.root.visible = true;
    this.reticle.visible = false;
    this.world.occlusion.setFloor(cast.root.position.y);
    this.requestAnchor();
    this.setState('placed');
    return true;
  }

  setRootFromHit() {
    const cast = this.world.cast;
    const cam = this.world.renderer.xr.getCamera();
    const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    cast.root.position.copy(this.hitPos);
    // the characters' front (+z) faces you
    const yaw = Math.atan2(camPos.x - this.hitPos.x, camPos.z - this.hitPos.z);
    cast.root.quaternion.setFromAxisAngle(UP, yaw);
    cast.root.updateMatrixWorld(true);
  }

  /** Ask for an anchor at the group's current pose (used after moving it). */
  requestAnchor() {
    if (!this.features.anchors) return;
    const root = this.world.cast.root;
    this.anchorRequest = { p: root.position.clone(), q: root.quaternion.clone() };
  }

  frame(dt, frame, cam) {
    if (!frame || !this.session) return;
    const ref = this.refSpace;
    const cast = this.world.cast;

    // surface detection
    if (this.hitSource && this.state !== 'placed') {
      let found = false;
      const hits = frame.getHitTestResults(this.hitSource);
      for (const h of hits) {
        const pose = h.getPose(ref);
        if (!pose) continue;
        this.hitPose.fromArray(pose.transform.matrix);
        const normal = new THREE.Vector3(0, 1, 0).transformDirection(this.hitPose);
        if (normal.y < 0.8) continue; // walls and slopes: not a place to stand
        this.hitPos.setFromMatrixPosition(this.hitPose);
        found = true;
        break;
      }
      if (found) {
        this.lastHitTime = performance.now();
        this.floorY = Math.min(this.floorY, this.hitPos.y);
        // flat reticle that turns with the camera
        const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
        const yaw = Math.atan2(camPos.x - this.hitPos.x, camPos.z - this.hitPos.z);
        this.reticle.matrix.compose(this.hitPos, new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(1, 1, 1));
        this.reticle.visible = true;
        // live preview of the characters where they will stand
        cast.setScale(this.autoScale());
        this.setRootFromHit();
        cast.root.visible = true;
        spriteGlobals.uDesat.value = 0.35;
        if (this.state === 'scanning') this.setState('placing');
      } else if (performance.now() - this.lastHitTime > 600) {
        this.reticle.visible = false;
        cast.root.visible = false;
        if (this.state === 'placing') this.setState('scanning');
      }
    } else {
      spriteGlobals.uDesat.value = Math.max(0, spriteGlobals.uDesat.value - dt * 1.5);
    }

    // anchors keep the characters locked to the room as tracking improves
    if (this.anchorRequest && frame.createAnchor) {
      const { p, q } = this.anchorRequest;
      this.anchorRequest = null;
      try {
        const old = this.anchor;
        frame.createAnchor(new XRRigidTransform({ x: p.x, y: p.y, z: p.z }, { x: q.x, y: q.y, z: q.z, w: q.w }), ref).then((a) => {
          try { old?.delete(); } catch (_) { /* ignore */ }
          if (this.state === 'placed' && this.session) this.anchor = a; else a.delete();
        }, () => { /* keep the fixed pose */ });
      } catch (_) { /* anchors not available */ }
    }
    if (this.anchor && !this.anchorPaused && this.state === 'placed') {
      const pose = frame.getPose(this.anchor.anchorSpace, ref);
      if (pose) {
        const m = new THREE.Matrix4().fromArray(pose.transform.matrix);
        const p = new THREE.Vector3().setFromMatrixPosition(m);
        const q = new THREE.Quaternion().setFromRotationMatrix(m);
        // keep only the heading (characters stay upright)
        const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
        const yaw = Math.atan2(fwd.x, fwd.z);
        cast.root.position.lerp(p, 0.5);
        cast.root.quaternion.slerp(new THREE.Quaternion().setFromAxisAngle(UP, yaw), 0.5);
        cast.root.updateMatrixWorld(true);
        this.world.occlusion.setFloor(cast.root.position.y);
      }
    }

    // real-world lighting
    this.world.lighting.updateXR(frame, ref);

    // real-world occlusion
    if (this.features.depth && this.state === 'placed') {
      const vp = frame.getViewerPose(ref);
      if (vp && vp.views.length) this.world.occlusion.update(frame, vp.views[0]);
    } else {
      this.world.occlusion.active = false;
    }
  }
}
