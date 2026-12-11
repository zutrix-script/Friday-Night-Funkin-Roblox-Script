// 3D preview: just the characters (and their shadows) with an orbit camera,
// for devices without AR (desktop, iPhone) and for trying a song before AR.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CastGestures } from './gestures.js';

export class PreviewMode {
  /**
   * @param {import('../render/world.js').World} world
   * @param {HTMLElement} el  element receiving input (the canvas)
   * @param {{onSelect?:Function, onChange?:Function}} [hooks]
   */
  constructor(world, el, hooks = {}) {
    this.world = world;
    this.el = el;
    this.hooks = hooks;
    this.controls = null;
    this.gestures = null;
    this.active = false;
  }

  start() {
    const w = this.world;
    const cast = w.cast;
    cast.root.position.set(0, 0, 0);
    cast.root.quaternion.identity();
    cast.root.visible = true;
    cast.root.updateMatrixWorld(true);
    if (!w.lighting.manual.enabled) w.lighting.setRoomDefault();
    // gestures first so a drag on a character can stop the orbit camera
    this.gestures = new CastGestures(this.el, {
      world: w,
      camera: () => w.camera,
      moveGroup: false,
      onSelect: this.hooks.onSelect,
      onChange: this.hooks.onChange,
      onCapture: (on) => { if (this.controls) this.controls.enabled = !on; },
    });
    const c = new OrbitControls(w.camera, this.el);
    c.enableDamping = true;
    c.dampingFactor = 0.08;
    c.maxPolarAngle = Math.PI * 0.49;
    c.minDistance = 0.6;
    c.maxDistance = 14;
    c.enablePan = true;
    c.screenSpacePanning = false;
    this.controls = c;
    this.frame();
    w.onFrame = (dt) => this.controls.update(dt);
    this.active = true;
  }

  /** Point the camera at the whole cast. */
  frame() {
    const w = this.world;
    const cast = w.cast;
    const s = cast.scale;
    const h = cast.tallest * s;
    const span = (cast.radius || 2) * 2 * s;
    const fov = THREE.MathUtils.degToRad(w.camera.fov);
    const dist = Math.max(h / Math.tan(fov / 2) * 0.75, span / (2 * Math.tan(fov / 2) * Math.max(0.6, w.camera.aspect)) * 1.1, 1.5);
    const target = new THREE.Vector3(0, h * 0.45, -0.2 * s);
    w.camera.position.set(0, h * 0.62 + dist * 0.12, dist);
    this.controls.target.copy(target);
    this.controls.update();
  }

  stop() {
    this.active = false;
    this.world.onFrame = null;
    this.controls?.dispose();
    this.controls = null;
    this.gestures?.dispose();
    this.gestures = null;
  }
}
