// Touch / mouse gestures for arranging the characters:
//   tap a character         select it (tap empty floor to deselect)
//   drag a character        walk it across the floor
//   drag empty floor        move all characters together (AR)
//   pinch                   resize the selected character, or all of them
//   two-finger twist        turn the group
//   mouse wheel (desktop)   resize the selected character

import * as THREE from 'three';

const raycaster = new THREE.Raycaster();
const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hit = new THREE.Vector3();

export class CastGestures {
  /**
   * @param {HTMLElement} el   element receiving the pointer events
   * @param {object} o
   * @param {import('../render/world.js').World} o.world
   * @param {() => THREE.Camera} o.camera
   * @param {boolean} o.moveGroup            allow dragging all characters at once
   * @param {(slot:object|null) => void} [o.onSelect]
   * @param {(kind:string) => void} [o.onChange]
   * @param {(active:boolean) => void} [o.onCapture]  a drag owns the input (disable orbit)
   * @param {() => boolean} [o.enabled]
   */
  constructor(el, o) {
    this.el = el;
    this.o = o;
    this.pointers = new Map();
    this.mode = null;
    this.target = null;
    this.prevLocal = null;
    this.prevWorld = null;
    this.pinch = null;
    this.moved = false;
    this.down = this.down.bind(this);
    this.move = this.move.bind(this);
    this.up = this.up.bind(this);
    this.wheel = this.wheel.bind(this);
    el.addEventListener('pointerdown', this.down);
    el.addEventListener('pointermove', this.move);
    el.addEventListener('pointerup', this.up);
    el.addEventListener('pointercancel', this.up);
    el.addEventListener('wheel', this.wheel, { passive: false });
  }

  get cast() { return this.o.world.cast; }

  ndc(e) {
    const r = this.el.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  ray(e) {
    const cam = this.o.camera();
    cam.updateMatrixWorld();
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    raycaster.setFromCamera(this.ndc(e), cam);
    return raycaster;
  }

  /** Point on the floor the characters stand on (world space), or null. */
  floorPoint(e) {
    const rc = this.ray(e);
    const y = this.cast.root.getWorldPosition(_hit).y;
    plane.constant = -y;
    const p = rc.ray.intersectPlane(plane, new THREE.Vector3());
    if (!p) return null;
    // ignore points too far away (pointer near the horizon)
    if (p.distanceTo(rc.ray.origin) > 25) return null;
    return p;
  }

  enabled() { return this.o.enabled ? this.o.enabled() : true; }

  down(e) {
    if (!this.enabled()) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() });
    try { this.el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    if (this.pointers.size === 1) {
      this.moved = false;
      const slot = this.cast.pick(this.ray(e));
      this.target = slot;
      if (slot) {
        this.mode = 'slot';
        this.prevWorld = this.floorPoint(e);
        if (this.o.onCapture) this.o.onCapture(true);
        e.preventDefault();
        e.stopImmediatePropagation();
      } else if (this.o.moveGroup) {
        this.mode = 'group';
        this.prevWorld = this.floorPoint(e);
      } else {
        this.mode = 'none';
      }
    } else if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = {
        d: Math.hypot(a.x - b.x, a.y - b.y),
        ang: Math.atan2(b.y - a.y, b.x - a.x),
        scale: this.cast.selected ? this.cast.selected.user.scale : this.cast.scale,
        yaw: this.cast.yaw,
        slot: this.cast.selected,
      };
      this.mode = 'pinch';
      this.moved = true;
      if (this.o.onCapture) this.o.onCapture(true);
    }
  }

  move(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (Math.hypot(p.x - p.sx, p.y - p.sy) > 8) this.moved = true;
    if (this.mode === 'slot' && this.target) {
      e.preventDefault();
      e.stopPropagation();
      const w = this.floorPoint(e);
      if (w && this.prevWorld) {
        const content = this.cast.content;
        const a = content.worldToLocal(this.prevWorld.clone());
        const b = content.worldToLocal(w.clone());
        const s = this.target;
        s.user.dx += b.x - a.x;
        s.user.dz += b.z - a.z;
        this.cast.applySlot(s);
        this.change('slot');
      }
      if (w) this.prevWorld = w;
    } else if (this.mode === 'group' && this.moved) {
      const w = this.floorPoint(e);
      if (w && this.prevWorld) {
        const root = this.cast.root;
        const d = w.clone().sub(this.prevWorld);
        root.position.x += d.x;
        root.position.z += d.z;
        root.updateMatrixWorld();
        this.change('group-move');
      }
      if (w) this.prevWorld = w;
    } else if (this.mode === 'pinch' && this.pointers.size >= 2 && this.pinch) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      const k = d / Math.max(10, this.pinch.d);
      if (this.pinch.slot) {
        this.pinch.slot.user.scale = THREE.MathUtils.clamp(this.pinch.scale * k, 0.2, 5);
        this.cast.applySlot(this.pinch.slot);
      } else {
        this.cast.setScale(this.pinch.scale * k);
      }
      let da = ang - this.pinch.ang;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      this.cast.setYaw(this.pinch.yaw - da);
      this.change('pinch');
    }
  }

  up(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    const quick = performance.now() - p.t < 450;
    if (this.pointers.size === 0) {
      if (!this.moved && quick && this.mode !== 'pinch') {
        const slot = this.cast.pick(this.ray(e));
        // tap a character to select it, tap it again (or the floor) to deselect
        this.cast.selected = slot && this.cast.selected !== slot ? slot : null;
        if (this.o.onSelect) this.o.onSelect(this.cast.selected);
      } else if (this.mode === 'slot' || this.mode === 'pinch' || this.mode === 'group') {
        this.cast.updateCatcher();
        this.change(`${this.mode}-end`);
      }
      this.mode = null;
      this.target = null;
      this.pinch = null;
      if (this.o.onCapture) this.o.onCapture(false);
    } else if (this.pointers.size === 1 && this.mode === 'pinch') {
      // keep pinching until both fingers lift; then nothing else
      this.pinch = null;
    }
  }

  wheel(e) {
    if (!this.enabled()) return;
    const sel = this.cast.selected;
    if (!sel) return; // let the orbit camera zoom
    e.preventDefault();
    e.stopImmediatePropagation();
    const k = Math.exp(-e.deltaY * 0.0015);
    sel.user.scale = THREE.MathUtils.clamp(sel.user.scale * k, 0.2, 5);
    this.cast.applySlot(sel);
    this.cast.updateCatcher();
    this.change('wheel');
  }

  change(kind) { if (this.o.onChange) this.o.onChange(kind); }

  dispose() {
    const el = this.el;
    el.removeEventListener('pointerdown', this.down);
    el.removeEventListener('pointermove', this.move);
    el.removeEventListener('pointerup', this.up);
    el.removeEventListener('pointercancel', this.up);
    el.removeEventListener('wheel', this.wheel);
  }
}
