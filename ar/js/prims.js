// Funkin' AR: small helpers for building the 3D stage from primitives.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Materials that should show reflections of the (estimated) real environment.
export const reflectiveMaterials = new Set();

export function mat(color, rough = 0.6, metal = 0, opts = {}) {
  const { reflect, physical, ...rest } = opts;
  const M = physical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
  const m = new M({ color, roughness: rough, metalness: metal, ...rest });
  if (reflect || metal > 0.5) reflectiveMaterials.add(m);
  return m;
}

export function add(parent, geo, material, p = [0, 0, 0], r = [0, 0, 0], s = null, shadow = true) {
  const m = new THREE.Mesh(geo, material);
  m.position.fromArray(p);
  m.rotation.set(r[0], r[1], r[2]);
  if (s) m.scale.fromArray(s);
  m.castShadow = shadow;
  m.receiveShadow = shadow;
  parent.add(m);
  return m;
}
export const grp = (parent, p = [0, 0, 0]) => { const g = new THREE.Group(); g.position.fromArray(p); parent.add(g); return g; };
export const sph = (r, ws = 28, hs = 20) => new THREE.SphereGeometry(r, ws, hs);
export const cap = (r, l, cs = 8, rs = 16) => new THREE.CapsuleGeometry(r, l, cs, rs);
export const cyl = (rt, rb, h, s = 28, open = false) => new THREE.CylinderGeometry(rt, rb, h, s, 1, open);
export const rbox = (w, h, d, r = 0.02) => new RoundedBoxGeometry(w, h, d, 4, r);
export const cone = (r, h, s = 18) => new THREE.ConeGeometry(r, h, s);
export const torus = (R, t, arc = Math.PI * 2, rs = 12, ts = 48) => new THREE.TorusGeometry(R, t, rs, ts, arc);
