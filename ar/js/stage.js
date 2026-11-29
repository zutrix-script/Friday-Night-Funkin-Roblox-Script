// Funkin' AR: the stage, DJ booth, speakers, shadows, note arrows and showcase pedestal.

import * as THREE from 'three';
import { add, grp, mat, cyl, rbox, torus, sph, reflectiveMaterials } from './characters.js';

export const ARROW_COLORS = { L: 0xc24b99, D: 0x00c2ff, U: 0x2fe05a, R: 0xf9393f };
const ARROW_ROT = { L: Math.PI / 2, D: Math.PI, U: 0, R: -Math.PI / 2 };

// Stage-local slots, in metres at life size. The viewer is on +Z.
export const SLOTS = {
  kiko: { p: [1.1, 0.1, 0.45], ry: -0.55 },
  opp: { p: [-1.1, 0.1, 0.45], ry: 0.55 },
  oppA: { p: [-0.72, 0.1, 0.9], ry: 0.6 },
  oppB: { p: [-1.6, 0.1, 0.05], ry: 0.5 },
  dj: { p: [0, 0.1, -1.42], ry: 0 },
  benchL: { p: [-1.75, 1.23, -0.88], ry: 0.4, seat: true },
  benchR: { p: [1.75, 1.23, -0.88], ry: -0.4, seat: true },
};

function radialTexture(inner = 'rgba(0,0,0,0.85)', outer = 'rgba(0,0,0,0)') {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, inner);
  g.addColorStop(0.55, 'rgba(0,0,0,0.35)');
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function stageTopTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#1a1626';
  x.fillRect(0, 0, 512, 512);
  x.strokeStyle = 'rgba(255,255,255,0.06)';
  x.lineWidth = 3;
  for (let r = 60; r < 256; r += 48) { x.beginPath(); x.arc(256, 256, r, 0, Math.PI * 2); x.stroke(); }
  x.strokeStyle = 'rgba(255,255,255,0.035)';
  for (let a = 0; a < 16; a++) {
    x.beginPath();
    x.moveTo(256, 256);
    x.lineTo(256 + Math.cos((a / 16) * Math.PI * 2) * 256, 256 + Math.sin((a / 16) * Math.PI * 2) * 256);
    x.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function arrowGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, 0.5);
  s.lineTo(0.46, 0.04);
  s.lineTo(0.19, 0.04);
  s.lineTo(0.19, -0.46);
  s.lineTo(-0.19, -0.46);
  s.lineTo(-0.19, 0.04);
  s.lineTo(-0.46, 0.04);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 2 });
  g.center();
  return g;
}

export function makeStage() {
  const root = new THREE.Group();
  root.name = 'stage';
  const props = grp(root);
  const blobTex = radialTexture();
  const blobMat = new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.55 });
  const blobGeo = new THREE.PlaneGeometry(1, 1);

  // Invisible floor that only shows shadows, so the stage sits on your real floor or table.
  const catcherMat = new THREE.ShadowMaterial({ opacity: 0.4 });
  const catcher = add(root, new THREE.PlaneGeometry(14, 14), catcherMat, [0, 0.001, 0], [-Math.PI / 2, 0, 0], null, false);
  catcher.receiveShadow = true;

  // Platform
  const platTop = mat(0x8a86a0, 0.34, 0.05, { map: stageTopTexture() });
  const platSide = mat(0x14111e, 0.5, 0.2);
  const plat = new THREE.Mesh(cyl(2.6, 2.7, 0.1, 72), [platSide, platTop, platSide]);
  plat.position.y = 0.05;
  plat.castShadow = true;
  plat.receiveShadow = true;
  props.add(plat);
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xc24b99, emissiveIntensity: 1.2, roughness: 0.4 });
  add(props, torus(2.62, 0.025, Math.PI * 2, 8, 128), rimMat, [0, 0.1, 0], [Math.PI / 2, 0, 0], null, false);
  const platBlob = add(root, blobGeo, new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.5 }), [0, 0.002, 0], [-Math.PI / 2, 0, 0], [6.6, 6.6, 1], false);
  props.add(platBlob);

  // DJ booth
  const booth = grp(props, [0, 0.1, -0.95]);
  const boothMat = mat(0x1c1a24, 0.5, 0.15);
  add(booth, rbox(1.5, 0.75, 0.6, 0.04), boothMat, [0, 0.375, 0]);
  add(booth, rbox(1.56, 0.04, 0.64, 0.015), mat(0x2b2e36, 0.35, 0.85), [0, 0.77, 0]);
  const eqBars = [];
  const eqGeo = new THREE.BoxGeometry(0.06, 0.3, 0.02);
  eqGeo.translate(0, 0.15, 0);
  const eqCols = [0xc24b99, 0xc24b99, 0x00c2ff, 0x00c2ff, 0x2fe05a, 0x2fe05a, 0xf9393f];
  for (let i = 0; i < 14; i++) {
    const c = eqCols[Math.floor((i / 14) * eqCols.length)];
    const m = new THREE.MeshStandardMaterial({ color: 0x050505, emissive: c, emissiveIntensity: 1.8, roughness: 0.4 });
    const bar = add(booth, eqGeo, m, [-0.59 + i * 0.09, 0.2, 0.305], [0, 0, 0], null, false);
    bar.scale.y = 0.1;
    eqBars.push({ mesh: bar, level: 0.1 });
  }
  const records = [];
  const vinyl = mat(0x0b0b0d, 0.18, 0, { physical: true, clearcoat: 0.7, clearcoatRoughness: 0.15, reflect: true });
  const platter = mat(0xc9ced6, 0.25, 1.0);
  const labelCols = [0xff7a1a, 0x19c3c3];
  for (const [i, s] of [[0, -1], [1, 1]]) {
    const tt = grp(booth, [s * 0.44, 0.79, -0.02]);
    add(tt, rbox(0.46, 0.04, 0.42, 0.015), mat(0x26282f, 0.45, 0.4), [0, 0.0, 0]);
    add(tt, cyl(0.18, 0.18, 0.025, 48), platter, [0, 0.03, 0]);
    const rec = grp(tt, [0, 0.046, 0]);
    add(rec, cyl(0.172, 0.172, 0.008, 48), vinyl, [0, 0, 0]);
    add(rec, cyl(0.055, 0.055, 0.01, 32), mat(labelCols[i], 0.6), [0, 0.001, 0]);
    add(rec, rbox(0.03, 0.012, 0.01, 0.004), mat(0xffffff, 0.6), [0.035, 0.006, 0], [0, 0, 0], null, false);
    records.push(rec);
    add(tt, rbox(0.02, 0.02, 0.22, 0.008), platter, [0.16, 0.07, 0.04], [0, 0.35, 0]);
  }
  const mixer = grp(booth, [0, 0.8, 0.0]);
  add(mixer, rbox(0.3, 0.04, 0.38, 0.012), mat(0x18191e, 0.5, 0.3), [0, 0, 0]);
  for (let i = 0; i < 6; i++) add(mixer, cyl(0.016, 0.016, 0.03, 12), mat(i % 2 ? 0xffffff : 0xc24b99, 0.4), [-0.08 + (i % 3) * 0.08, 0.03, -0.1 + Math.floor(i / 3) * 0.08]);
  const fader = add(mixer, rbox(0.06, 0.02, 0.025, 0.006), mat(0xf4f4f4, 0.4), [0, 0.03, 0.12]);

  // Speakers
  const speakers = [];
  const cabMat = mat(0x15131c, 0.62, 0.05);
  const rubber = mat(0x0c0c0e, 0.85);
  const dust = mat(0xb8bec8, 0.3, 0.9);
  for (const s of [-1, 1]) {
    const sp = grp(props, [s * 1.75, 0.1, -0.9]);
    sp.rotation.y = -s * 0.25;
    add(sp, rbox(0.72, 1.1, 0.56, 0.035), cabMat, [0, 0.55, 0]);
    const cones = [];
    for (const [y, r] of [[0.38, 0.25], [0.86, 0.12]]) {
      const cg = grp(sp, [0, y, 0.282]);
      add(cg, torus(r, r * 0.07, Math.PI * 2, 10, 40), dust, [0, 0, 0]);
      const cone = grp(cg);
      add(cone, cyl(r * 0.92, r * 0.35, r * 0.3, 32, true), rubber, [0, 0, -r * 0.13], [Math.PI / 2, 0, 0]);
      add(cone, sph(r * 0.32, 20, 12), dust, [0, 0, -r * 0.12], [0, 0, 0], [1, 1, 0.55]);
      cones.push(cone);
    }
    speakers.push({ group: sp, cones });
  }

  // Optional coloured stage lights (off by default so real lighting is untouched).
  const spots = [];
  for (const [s, col] of [[-1, 0xff4fd8], [1, 0x35d9ff]]) {
    const L = new THREE.SpotLight(col, 0, 0, 0.42, 0.65, 2);
    L.position.set(s * 1.4, 3.6, 2.6);
    L.target.position.set(s * 1.0, 0.6, 0.4);
    L.visible = false;
    root.add(L, L.target);
    spots.push(L);
  }

  // Showcase pedestal
  const pedestal = grp(root);
  pedestal.visible = false;
  add(pedestal, cyl(0.62, 0.68, 0.12, 64), mat(0x1a1626, 0.32, 0.25), [0, 0.06, 0]);
  const pedRingMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xff7a1a, emissiveIntensity: 1.4, roughness: 0.4 });
  add(pedestal, torus(0.63, 0.018, Math.PI * 2, 8, 96), pedRingMat, [0, 0.12, 0], [Math.PI / 2, 0, 0], null, false);
  add(pedestal, blobGeo, new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.5 }), [0, 0.002, 0], [-Math.PI / 2, 0, 0], [1.9, 1.9, 1], false);
  const turn = grp(pedestal, [0, 0.12, 0]);

  // Note arrows that pop above whoever is singing
  const arrowGeo = arrowGeometry();
  const arrows = [];
  for (let i = 0; i < 28; i++) {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.35, transparent: true });
    const mesh = new THREE.Mesh(arrowGeo, m);
    mesh.visible = false;
    mesh.castShadow = false;
    mesh.renderOrder = 3;
    root.add(mesh);
    arrows.push({ mesh, life: 0, dir: 'U', base: new THREE.Vector3() });
  }

  const state = { kick: 0, beatColor: 0 };
  const tmpQ = new THREE.Quaternion();
  const tmpQ2 = new THREE.Quaternion();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const tmpV = new THREE.Vector3();

  function blob(size) {
    const b = new THREE.Mesh(blobGeo, blobMat);
    b.rotation.x = -Math.PI / 2;
    b.scale.set(size, size, 1);
    b.renderOrder = 1;
    return b;
  }

  function onEvent(e) {
    if (e.type === 'kick') {
      state.kick = 1;
      for (let i = 0; i < 4; i++) eqBars[i].level = 0.75 + Math.random() * 0.25;
    } else if (e.type === 'snare') {
      for (let i = 4; i < 9; i++) eqBars[i].level = 0.6 + Math.random() * 0.4;
    } else if (e.type === 'hat') {
      for (let i = 9; i < 14; i++) eqBars[i].level = Math.max(eqBars[i].level, 0.35 + Math.random() * 0.35);
    } else if (e.type === 'vox') {
      for (let i = 3; i < 12; i++) if (Math.random() < 0.5) eqBars[i].level = Math.max(eqBars[i].level, 0.4 + Math.random() * 0.5);
    } else if (e.type === 'beat') {
      state.beatColor = (state.beatColor + 1) % 4;
      rimMat.emissive.setHex(ARROW_COLORS['LDUR'[state.beatColor]]);
    }
  }

  function spawnArrow(dir, worldPos) {
    const a = arrows.find((x) => x.life <= 0) || arrows[0];
    a.life = 1;
    a.dir = dir;
    root.updateMatrixWorld();
    a.base.copy(worldPos);
    root.worldToLocal(a.base);
    a.mesh.material.color.setHex(ARROW_COLORS[dir]);
    a.mesh.material.emissive.setHex(ARROW_COLORS[dir]);
    a.mesh.visible = true;
  }

  function update(dt, beat, camera, scale) {
    // EQ, records, speakers
    for (const b of eqBars) {
      b.level = Math.max(beat.playing ? 0.06 : 0.03, b.level - dt * 2.2);
      b.mesh.scale.y = b.level;
    }
    if (beat.playing) for (const r of records) r.rotation.y -= dt * 3.5;
    fader.position.x = beat.playing ? Math.sin(beat.t * 2.4) * 0.09 : 0;
    state.kick = Math.max(0, state.kick - dt * 7);
    for (const sp of speakers) {
      sp.cones[0].scale.z = 1 + state.kick * 0.9;
      sp.cones[0].position.z = state.kick * 0.012;
      sp.cones[1].scale.z = 1 + state.kick * 0.4;
    }
    rimMat.emissiveIntensity = beat.playing ? 0.6 + Math.exp(-beat.phase * 4) * 1.6 : 0.8;
    pedRingMat.emissiveIntensity = beat.playing ? 0.8 + Math.exp(-beat.phase * 4) * 1.4 : 1.2;

    // Stage lights scale with the stage (inverse-square falloff).
    const s2 = scale * scale;
    for (const L of spots) {
      L.intensity = L.visible ? 75 * s2 * (beat.playing ? 0.65 + 0.35 * Math.exp(-beat.phase * 4) : 0.8) : 0;
    }

    // Arrows: rise, then fade; always face the camera.
    root.getWorldQuaternion(tmpQ).invert();
    camera.getWorldQuaternion(tmpQ2);
    tmpQ.multiply(tmpQ2);
    for (const a of arrows) {
      if (a.life <= 0) continue;
      a.life -= dt * 1.5;
      if (a.life <= 0) { a.mesh.visible = false; continue; }
      const age = 1 - a.life;
      const pop = age < 0.15 ? age / 0.15 : 1;
      const sc = 0.2 * (0.6 + 0.4 * pop) * (1 + Math.exp(-age * 12) * 0.3);
      a.mesh.scale.setScalar(sc);
      tmpV.copy(a.base);
      tmpV.y += age * 0.35;
      a.mesh.position.copy(tmpV);
      a.mesh.quaternion.copy(tmpQ);
      a.mesh.rotateOnAxis(zAxis, ARROW_ROT[a.dir]);
      a.mesh.material.opacity = Math.min(1, a.life * 2.2);
    }
  }

  return {
    root, props, pedestal, turn, pedRingMat, spots, catcher, catcherMat,
    blob, onEvent, spawnArrow, update,
    setStageLights(on) { for (const L of spots) L.visible = on; },
  };
}

export { reflectiveMaterials };
