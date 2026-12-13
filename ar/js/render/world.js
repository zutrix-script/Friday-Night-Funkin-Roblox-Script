// The 3D world: renderer, scene, lights and the characters. Nothing else is
// drawn - no stage, no scenery: in AR the characters stand in your room, in
// the 3D preview they stand over a plain backdrop. Only their shadows land
// on an invisible floor.

import * as THREE from 'three';
import { LightingRig } from './lighting.js';
import { Cast } from './cast.js';
import { Actor } from './actor.js';
import { DepthOcclusion } from './occlusion.js';
import { spriteGlobals } from './materials.js';
import { createCharacterTextures, disposeCharacterTextures } from './textures.js';
import { createPerformer, roleOrientation, roleFacing } from '../game/battle.js';

export const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  || (navigator.maxTouchPoints > 1 && matchMedia('(pointer: coarse)').matches);

export class World {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch (err) {
      throw new Error(`3D graphics (WebGL 2) are not available on this browser: ${err.message || err}`);
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 2 : 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap; // soft (uses shadow.radius) in this three.js version
    renderer.xr.enabled = true;
    renderer.setClearColor(0x000000, 0);
    this.renderer = renderer;
    this.maxTextureSize = Math.min(renderer.capabilities.maxTextureSize, isMobile ? 4096 : 8192);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.02, 200);
    this.camera.position.set(0, 1.4, 4.2);
    this.lighting = new LightingRig(renderer, this.scene, { mobile: isMobile });
    this.cast = new Cast(this.lighting);
    this.scene.add(this.cast.root);
    this.occlusion = new DepthOcclusion();
    spriteGlobals.uOccTex.value = this.occlusion.texture;


    this.textures = new Map(); // assets -> textures
    this.battle = null;
    this.clock = null;  // () => song time
    this.lastTime = 0;
    this.onFrame = null; // (dt, frame, camera) => void  (AR / preview controller)
    this.onTick = null;  // (songTime, dt) => void        (HUD)
    this.afterRender = null; // () => void, right after each frame is drawn (the recorder copies it)
    this.passthrough = false; // drawn over a live camera picture (AR or camera mode)
    this.viewSize = new THREE.Vector2(1, 1);
    this.resize = this.resize.bind(this);
    window.addEventListener('resize', this.resize);
    this.resize();
  }

  resize() {
    if (this.renderer.xr.isPresenting) return;
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Bring the characters of a loaded battle into the world.
   * @param {object} battle  from prepareBattle()
   * @param {(label:string, frac:number)=>void} [progress]
   * @param {{sizeOf?: (name:string) => number}} [opts]  remembered size of a role's character
   */
  async build(battle, progress = () => {}, opts = {}) {
    const sizeOf = opts.sizeOf || (() => 1);
    this.clearBattle();
    this.battle = battle;
    const engine = battle.song.mod.engine;
    const all = [];
    for (const r of battle.roles) for (const e of battle.cast.get(r.id).values()) all.push(e.assets);
    const unique = [...new Set(all)];
    let i = 0;
    for (const assets of unique) {
      progress('Preparing lighting for the sprites…', i / Math.max(1, unique.length));
      if (!this.textures.has(assets)) {
        this.textures.set(assets, createCharacterTextures(this.renderer, assets, { normalScale: isMobile ? 0.4 : 0.5 }));
      }
      i++;
      await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
    }
    for (const role of battle.roles) {
      const loaded = battle.cast.get(role.id);
      const main = loaded.get(role.name.toLowerCase());
      const slot = this.cast.addSlot(role, main ? main.name : role.name, role.changes);
      for (const { name, assets } of loaded.values()) {
        const { flipX } = roleOrientation(assets.def, role, engine);
        const actor = new Actor({ assets, textures: this.textures.get(assets), flipX, facing: roleFacing(role) });
        const performer = createPerformer(battle, role, assets, engine);
        this.cast.addActor(slot, name, actor, performer, sizeOf(name));
      }
      slot.user.scale = sizeOf(main ? main.name : role.name);
    }
    this.cast.layout();
    progress('Ready', 1);
  }

  clearBattle() {
    this.cast.clear();
    for (const t of this.textures.values()) disposeCharacterTextures(t);
    this.textures.clear();
    this.battle = null;
  }

  /** Song time to show right now. */
  songTime() {
    return this.clock ? this.clock() : 0;
  }

  start() {
    this.lastTime = performance.now();
    this.renderer.setAnimationLoop((time, frame) => this.tick(time, frame));
  }

  stop() {
    this.renderer.setAnimationLoop(null);
  }

  tick(time, frame) {
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - this.lastTime) / 1000));
    this.lastTime = now;
    const r = this.renderer;
    if (r.xr.isPresenting) {
      r.xr.updateCamera(this.camera);
      const layer = r.xr.getSession()?.renderState.baseLayer;
      if (layer) this.viewSize.set(layer.framebufferWidth, layer.framebufferHeight);
    } else {
      r.getDrawingBufferSize(this.viewSize);
    }
    const cam = r.xr.isPresenting ? r.xr.getCamera() : this.camera;
    if (this.onFrame) this.onFrame(dt, frame, cam);

    this.lighting.update(dt);
    if (this.scene.environment !== this.lighting.envTexture) this.scene.environment = this.lighting.envTexture;
    spriteGlobals.uTime.value = now / 1000;
    spriteGlobals.uGrain.value = r.xr.isPresenting || this.passthrough ? this.lighting.grainAmount() : 0;
    spriteGlobals.uViewSize.value.copy(this.viewSize);
    spriteGlobals.uOccOn.value = this.occlusion.active ? 1 : 0;

    const t = this.songTime();
    if (this.battle) this.cast.update(t, cam);
    r.render(this.scene, this.camera);
    if (this.afterRender) this.afterRender();
    if (this.onTick) this.onTick(t, dt);
  }

  dispose() {
    this.stop();
    this.clearBattle();
    window.removeEventListener('resize', this.resize);
    this.renderer.dispose();
  }
}
