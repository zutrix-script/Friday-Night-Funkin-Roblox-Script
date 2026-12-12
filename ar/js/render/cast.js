// The cast: only the characters, standing on the real floor (no stage, no
// scenery). Keeps where each one stands, an invisible floor that only shows
// their shadows, and the per-frame updates (animation pose, facing, shadows).
//
//   root      placed in the room (AR anchor / hit test pose)
//    └─ content   overall turn + size of the group
//        ├─ catcher   invisible; receives the characters' shadows only
//        └─ slot groups (one per role: opponent, player, gf, ...)
//             └─ actor groups (one per character that can appear there)

import * as THREE from 'three';
import { createShadowCatcherMaterial } from './materials.js';

const _c = new THREE.Vector3();
const _s = new THREE.Vector3();

/**
 * @typedef {Object} Slot
 * @property {string} id
 * @property {string} side          opponent | player | gf | other
 * @property {string} label
 * @property {THREE.Group} group
 * @property {Map<string, {name:string, actor:import('./actor.js').Actor, performer:import('../game/performer.js').Performer}>} entries
 * @property {string} initial
 * @property {{t:number,name:string}[]} changes
 * @property {object|null} active
 * @property {THREE.Vector3} base
 * @property {{dx:number,dz:number,yaw:number,scale:number}} user
 * @property {boolean} hidden
 * @property {Slot|null} rival
 */

export class Cast {
  /** @param {import('./lighting.js').LightingRig} lighting */
  constructor(lighting) {
    this.lighting = lighting;
    this.root = new THREE.Group();
    this.root.name = 'cast-root';
    this.content = new THREE.Group();
    this.root.add(this.content);
    // XY plane laid flat by the mesh rotation: the radial fade reads position.xy
    this.catcher = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), createShadowCatcherMaterial());
    this.catcher.rotation.x = -Math.PI / 2;
    this.catcher.receiveShadow = true;
    this.catcher.renderOrder = 1;
    this.catcher.position.y = 0.001;
    this.content.add(this.catcher);
    /** @type {Slot[]} */
    this.slots = [];
    this.scale = 1;
    this.yaw = 0;
    this.radius = 2;
    /** @type {Slot|null} */
    this.selected = null;
    this.showShadows = true;
  }

  clear() {
    for (const s of this.slots) {
      for (const e of s.entries.values()) e.actor.dispose();
      this.content.remove(s.group);
    }
    this.slots = [];
    this.selected = null;
  }

  /**
   * @param {{id:string, side:string, label?:string, hidden?:boolean}} role
   * @param {string} initialName
   * @param {{t:number,name:string}[]} changes  "Change Character" schedule
   */
  addSlot(role, initialName, changes = []) {
    const group = new THREE.Group();
    group.name = `slot:${role.id}`;
    this.content.add(group);
    /** @type {Slot} */
    const slot = {
      id: role.id, side: role.side, label: role.label || role.id, group, entries: new Map(),
      initial: initialName, changes: [...changes].sort((a, b) => a.t - b.t), active: null,
      base: new THREE.Vector3(), user: { dx: 0, dz: 0, yaw: 0, scale: 1 }, hidden: !!role.hidden, rival: null,
    };
    this.slots.push(slot);
    return slot;
  }

  /** @param {number} [size] the character's remembered size */
  addActor(slot, name, actor, performer, size = 1) {
    slot.entries.set(name.toLowerCase(), { name, actor, performer, size });
    slot.group.add(actor.group);
    actor.setVisible(false);
  }

  /** Arrange the characters like the game: opponent left, player right, GF behind. */
  layout() {
    const widthOf = (s) => {
      let w = 0;
      for (const e of s.entries.values()) w = Math.max(w, e.actor.widthM * (e.size || 1));
      return w || 1;
    };
    const firstOf = (side) => this.slots.find((x) => x.side === side && x.entries.size) || null;
    const opp = firstOf('opponent');
    const ply = firstOf('player');
    const sep = THREE.MathUtils.clamp(((opp ? widthOf(opp) : 1) + (ply ? widthOf(ply) : 1)) / 2 + 0.9, 1.9, 4.2);
    const count = { opponent: 0, player: 0, gf: 0, other: 0 };
    for (const s of this.slots) {
      const side = count[s.side] === undefined ? 'other' : s.side;
      const k = count[side]++;
      if (side === 'opponent') s.base.set(-sep / 2 - k * 0.8, 0, -k * 0.45);
      else if (side === 'player') s.base.set(sep / 2 + k * 0.8, 0, -k * 0.45);
      else if (side === 'gf') s.base.set(k * 0.9, 0, -0.95 - k * 0.2);
      else {
        const dir = k % 2 === 0 ? -1 : 1;
        s.base.set(dir * (sep / 2 + 0.95 + Math.floor(k / 2) * 0.8), 0, -0.6);
      }
      // rivals face each other
      s.rival = side === 'opponent' ? ply : side === 'player' ? opp : null;
    }
    for (const s of this.slots) this.applySlot(s);
    this.updateCatcher();
  }

  applySlot(s) {
    s.group.position.set(s.base.x + s.user.dx, 0, s.base.z + s.user.dz);
    s.group.rotation.y = s.user.yaw;
    s.group.scale.setScalar(s.user.scale);
  }

  /** Back to the game's arrangement (sizes are kept: they belong to the characters). */
  resetUser() {
    for (const s of this.slots) { s.user = { dx: 0, dz: 0, yaw: 0, scale: s.user.scale }; this.applySlot(s); }
    this.updateCatcher();
  }

  /** Change a slot's size (and its showing character's). */
  setSlotSize(s, size) {
    s.user.scale = size;
    const e = s.active || this.entryAt(s, 0);
    if (e) e.size = size;
    this.applySlot(s);
    this.updateCatcher();
  }

  updateCatcher() {
    let r = 1.2;
    for (const s of this.slots) {
      if (s.hidden) continue;
      let w = 0;
      for (const e of s.entries.values()) w = Math.max(w, e.actor.widthM, e.actor.heightM);
      r = Math.max(r, Math.hypot(s.group.position.x, s.group.position.z) + w * s.user.scale * 1.2);
    }
    // the plane is 2x2: scale so it reaches past every character, fading out at the edge
    this.catcher.scale.set(r * 1.5, r * 1.5, 1);
    this.radius = r;
  }

  setScale(s) {
    this.scale = THREE.MathUtils.clamp(s, 0.05, 3);
    this.content.scale.setScalar(this.scale);
  }

  setYaw(y) {
    this.yaw = y;
    this.content.rotation.y = y;
  }

  /** Name of the character a slot shows at time t ("Change Character" events). */
  nameAt(slot, t) {
    let name = slot.initial;
    for (const c of slot.changes) { if (c.t <= t) name = c.name; else break; }
    return name;
  }

  entryAt(slot, t) {
    const want = this.nameAt(slot, t).toLowerCase();
    return slot.entries.get(want) || slot.entries.get(String(slot.initial).toLowerCase()) || slot.entries.values().next().value || null;
  }

  /**
   * Per-frame update.
   * @param {number} t song time (ms)
   * @param {THREE.Camera} camera
   */
  update(t, camera) {
    const lightDir = this.lighting.cur.dir;
    const contact = this.showShadows ? 0.35 + 0.4 * this.lighting.shadowSoftness : 0;
    this.content.updateWorldMatrix(true, true);
    for (const s of this.slots) {
      const entry = this.entryAt(s, t);
      if (!entry) continue;
      if (s.active !== entry) {
        if (s.active) s.active.actor.setVisible(false);
        s.active = entry;
        // each character keeps its own size ("Change Character" events)
        if (entry.size && entry.size !== s.user.scale) { s.user.scale = entry.size; this.applySlot(s); this.updateCatcher(); }
      }
      entry.actor.setVisible(!s.hidden);
      if (s.hidden) continue;
      entry.performer.update(t);
      const fr = entry.performer.frameAt(t);
      if (fr) entry.actor.setPose(fr.name, fr.index);
      const lookAt = s.rival && !s.rival.hidden ? s.rival.group.position : null;
      entry.actor.updateView(camera, lightDir, this.content, lookAt);
      entry.actor.setShadowStrength(contact);
      entry.actor.caster.castShadow = this.showShadows;
      entry.actor.setSelected(this.selected === s);
    }
    this.catcher.visible = this.showShadows;
    this.catcher.material.opacity = this.lighting.shadowOpacity;
    // shadow camera around the characters (world space)
    _c.set(0, 0, 0).applyMatrix4(this.content.matrixWorld);
    this.content.getWorldScale(_s);
    this.lighting.fitShadow(_c, (this.radius + 0.3) * _s.x);
  }

  /** Slot whose character is under the ray. */
  pick(raycaster) {
    let best = null;
    let bestD = Infinity;
    for (const s of this.slots) {
      if (!s.active || s.hidden) continue;
      const hits = raycaster.intersectObject(s.active.actor.mesh, false);
      if (hits.length && hits[0].distance < bestD) { bestD = hits[0].distance; best = s; }
    }
    return best;
  }

  /** World-space box around the visible characters. */
  worldBounds() {
    const box = new THREE.Box3();
    for (const s of this.slots) {
      if (!s.active || s.hidden) continue;
      const m = s.active.actor.mesh;
      m.geometry.computeBoundingBox();
      box.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
    }
    return box;
  }

  /** Half the width of the line-up, from its center (meters, before the group scale). */
  get halfWidth() {
    let w = 0.5;
    for (const s of this.slots) {
      if (s.hidden) continue;
      let cw = 0;
      for (const e of s.entries.values()) cw = Math.max(cw, e.actor.widthM);
      w = Math.max(w, Math.abs(s.group.position.x) + (cw * s.user.scale) / 2);
    }
    return w;
  }

  /** Height of the tallest character (meters, before the group scale). */
  get tallest() {
    let h = 0;
    for (const s of this.slots) for (const e of s.entries.values()) h = Math.max(h, e.actor.heightM * (e === s.active ? s.user.scale : e.size || 1));
    return h || 1.5;
  }
}
