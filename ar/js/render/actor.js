// A character standing in the room.
//
//  group (on the stage, feet at the origin)
//   ├─ card     sprite quad, turned toward the camera around the vertical
//   │           axis and mirrored when needed so rivals always face each other
//   ├─ caster   invisible copy turned toward the light: casts the shadow
//   ├─ contact  soft occlusion blob on the floor under the feet
//   └─ ring     selection marker
//
// Real-world size: 340 sprite pixels = 1 meter at "life size" (BF is ~1.2 m,
// Daddy Dearest ~2 m tall).

import * as THREE from 'three';
import { Rig, autoAlignOffsets, PIXELS_PER_METER } from '../assets/animations.js';
import { frameCorners } from '../assets/atlas.js';
import { createSpriteMaterial, createCasterMaterial, createContactShadowMaterial } from './materials.js';

export { PIXELS_PER_METER };

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _inv = new THREE.Matrix4();
const _self = new THREE.Vector3();
const _selfL = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _ahead = new THREE.Vector3();

export class Actor {
  /**
   * @param {object} o
   * @param {import('../assets/character.js').CharacterAssets} o.assets
   * @param {{map:THREE.Texture, normal:THREE.Texture}[]} o.textures  one per sprite sheet
   * @param {boolean} o.flipX     in-game flip for this role
   * @param {number} o.facing     +1 faces stage right (+x), -1 faces left, 0 faces the audience
   */
  constructor(o) {
    this.assets = o.assets;
    this.name = o.assets.def.name;
    this.facing = o.facing;
    let clips = o.assets.clips;
    if (o.assets.def.autoMap && !o.assets.def.aligned) {
      // guessed animations: own copy of the clips with feet-aligned offsets
      clips = new Map([...clips].map(([k, c]) => [k, { ...c, offset: [...c.offset] }]));
    }
    this.rig = new Rig(o.assets.def, o.assets.frames, clips, o.flipX);
    if (o.assets.def.autoMap && !o.assets.def.aligned) autoAlignOffsets(this.rig);
    this.images = o.assets.images;

    // anchor = feet in the resting pose
    const rest = this.rig.restClip();
    const rq = this.rig.quad(rest, rest.frames[0]);
    const f = o.assets.feet;
    const fx = rq.flipX ? 1 - f.center : f.center;
    const qw = rq.x1 - rq.x0;
    const qh = rq.y1 - rq.y0;
    this.anchor = [rq.x0 + fx * qw, rq.y0 + f.bottom * qh];
    this.heightM = Math.max(0.2, (f.bottom - f.top) * qh / PIXELS_PER_METER);
    this.feetWidthM = Math.max(0.12, (f.right - f.left) * qw / PIXELS_PER_METER);
    const b = this.rig.clipBounds(rest);
    this.widthM = Math.max(0.2, (b.x1 - b.x0) / PIXELS_PER_METER);

    this.group = new THREE.Group();
    this.group.name = `actor:${this.name}`;

    // shared quad geometry (positions/uvs rewritten per frame)
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(8), 2));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    this.geometry = geo;

    this.materials = o.textures.map((t) => createSpriteMaterial(t.map, t.normal, { height: this.heightM }));
    this.casterMaterials = o.textures.map((t) => createCasterMaterial(t.map));

    this.card = new THREE.Group();
    this.mesh = new THREE.Mesh(geo, this.materials[0]);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.card.add(this.mesh);
    this.group.add(this.card);

    this.caster = new THREE.Mesh(geo, this.casterMaterials[0]);
    this.caster.castShadow = true;
    this.caster.frustumCulled = false;
    this.caster.renderOrder = -1;
    this.group.add(this.caster);

    const cw = Math.max(0.3, this.feetWidthM * 1.7);
    this.contact = new THREE.Mesh(new THREE.PlaneGeometry(cw, cw * 0.55).rotateX(-Math.PI / 2), createContactShadowMaterial());
    this.contact.position.y = 0.003;
    this.contact.renderOrder = 2;
    this.group.add(this.contact);

    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(cw * 0.62, cw * 0.62 + 0.03, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x31d6ff, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    this.ring.position.y = 0.006;
    this.ring.visible = false;
    this.ring.renderOrder = 3;
    this.group.add(this.ring);

    this.mirrored = false;
    this.lastKey = '';
    this.lastTex = 0;
    const first = rest.name;
    this.setPose(first, 0);
  }

  get clipNames() { return [...this.rig.clips.keys()]; }

  /** For the performer. */
  animSource() {
    const clips = this.rig.clips;
    return {
      has: (n) => clips.has(n),
      info: (n) => {
        const c = clips.get(n);
        return c ? { frames: c.frames.length, fps: c.fps, loop: c.loop } : null;
      },
    };
  }

  /** Show frame `index` of clip `name`. */
  setPose(name, index) {
    const key = `${name}|${index}`;
    if (key === this.lastKey) return;
    const clip = this.rig.clips.get(name);
    if (!clip) return;
    this.lastKey = key;
    const fi = clip.frames[Math.min(index, clip.frames.length - 1)];
    const q = this.rig.quad(clip, fi);
    const f = q.frame;
    const img = this.images[f.tex] || this.images[0];
    const ppm = PIXELS_PER_METER;
    const [ax, ay] = this.anchor;
    const x0 = (q.x0 - ax) / ppm;
    const x1 = (q.x1 - ax) / ppm;
    const yTop = (ay - q.y0) / ppm;
    const yBot = (ay - q.y1) / ppm;
    const pos = this.geometry.attributes.position.array;
    // TL, TR, BL, BR
    pos.set([x0, yTop, 0, x1, yTop, 0, x0, yBot, 0, x1, yBot, 0]);
    let [tl, tr, bl, br] = frameCorners(f);
    if (q.flipX) [tl, tr, bl, br] = [tr, tl, br, bl];
    if (q.flipY) [tl, tr, bl, br] = [bl, br, tl, tr];
    const sx = img.k / img.width;
    const sy = img.k / img.height;
    const uv = this.geometry.attributes.uv.array;
    uv.set([tl[0] * sx, tl[1] * sy, tr[0] * sx, tr[1] * sy, bl[0] * sx, bl[1] * sy, br[0] * sx, br[1] * sy]);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.uv.needsUpdate = true;
    this.geometry.computeBoundingSphere();
    if (f.tex !== this.lastTex && this.materials[f.tex]) {
      this.mesh.material = this.materials[f.tex];
      this.caster.material = this.casterMaterials[f.tex];
      this.lastTex = f.tex;
    }
  }

  /**
   * Turn toward the camera (vertical axis only), decide mirroring, and turn
   * the shadow caster toward the light.
   * @param {THREE.Camera} camera
   * @param {THREE.Vector3} lightDirWorld  direction toward the light
   * @param {THREE.Object3D} stageSpace    stage content group
   * @param {THREE.Vector3|null} lookAt    stage-space point this character faces (its rival)
   */
  updateView(camera, lightDirWorld, stageSpace, lookAt = null) {
    this.group.updateWorldMatrix(true, false);
    _inv.copy(this.group.matrixWorld).invert();
    // camera position in actor space
    _v.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_inv);
    this.card.rotation.y = Math.atan2(_v.x, _v.z);
    this.contact.rotation.y = this.card.rotation.y;

    // mirroring so rivals keep facing each other from any side
    let wantMirror = this.mirrored;
    if (this.facing !== 0) {
      // where this character should be looking, in stage space
      _self.set(0, this.heightM * 0.5, 0).applyMatrix4(this.group.matrixWorld);
      stageSpace.worldToLocal(_selfL.copy(_self));
      if (lookAt) _dir.set(lookAt.x - _selfL.x, 0, lookAt.z - _selfL.z);
      else _dir.set(this.facing, 0, 0);
      if (_dir.lengthSq() < 1e-6) _dir.set(this.facing, 0, 0);
      _dir.normalize();
      stageSpace.localToWorld(_ahead.copy(_selfL).addScaledVector(_dir, 0.6));
      // which way that is on screen; the unmirrored sprite looks toward sign(facing)
      const sx = _self.project(camera).x;
      const tx = _ahead.project(camera).x;
      const dx = tx - sx;
      if (Math.abs(dx) > 0.015) wantMirror = Math.sign(dx) !== Math.sign(this.facing);
    } else {
      // audience-facing characters flip when seen from behind the stage
      stageSpace.worldToLocal(_v2.setFromMatrixPosition(camera.matrixWorld));
      if (_v2.z < -0.15) wantMirror = true;
      else if (_v2.z > 0.15) wantMirror = false;
    }
    if (wantMirror !== this.mirrored) {
      this.mirrored = wantMirror;
      this.mesh.scale.x = wantMirror ? -1 : 1;
    }

    // caster faces the light (yaw only), so the silhouette is projected fully
    _v2.copy(lightDirWorld).transformDirection(_inv);
    if (Math.abs(_v2.x) + Math.abs(_v2.z) > 1e-4) this.caster.rotation.y = Math.atan2(_v2.x, _v2.z);
    this.caster.scale.x = this.mirrored ? -1 : 1;
  }

  setSelected(on) { this.ring.visible = on; }

  setShadowStrength(contact) {
    this.contact.material.uniforms.uStrength.value = contact;
  }

  setVisible(v) { this.group.visible = v; }

  dispose() {
    this.geometry.dispose();
    for (const m of this.materials) m.dispose();
    for (const m of this.casterMaterials) m.dispose();
    this.contact.geometry.dispose();
    this.contact.material.dispose();
    this.ring.geometry.dispose();
    this.ring.material.dispose();
  }
}
