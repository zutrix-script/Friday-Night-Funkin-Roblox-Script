// Funkin' AR: app shell. Modes, song picking, characters, HUD and the render loop.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { XREstimatedLight } from 'three/addons/webxr/XREstimatedLight.js';
import { AudioEngine } from './audio.js';
import { SONGS, compileSong, CHARACTER_INFO } from './songs.js';
import { buildCastSprite } from './cast2d.js';
import { SpriteCharacter } from './sprites.js';
import { analyzeTempo, detectVocalOnsets } from './tempo.js';
import { ImportDialog, store, defFromRecord } from './importer.js';
import { makeStage, SLOTS } from './stage.js';
import { Lighting } from './lighting.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const esc = (s) => String(s).replace(/[<&>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// ------------------------------------------------------------------ renderer
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.xr.enabled = true;
renderer.setClearColor(0x000000, 0);
renderer.domElement.id = 'gl';
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.01, 60);
const lighting = new Lighting(renderer, scene);
const xrLight = new XREstimatedLight(renderer, true);
xrLight.addEventListener('estimationstart', () => lighting.onXREstimationStart());
xrLight.addEventListener('estimationend', () => lighting.onXREstimationEnd());

const world = new THREE.Group();
scene.add(world);
const stage = makeStage();
world.add(stage.root);

// Placement reticle for WebXR: a ring the size of the stage footprint.
const reticle = new THREE.Group();
reticle.matrixAutoUpdate = false;
reticle.visible = false;
const retRing = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 }));
const retDot = new THREE.Mesh(new THREE.CircleGeometry(0.06, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2fe05a }));
reticle.add(retRing, retDot);
scene.add(reticle);

// ------------------------------------------------------------------ characters
const chars = {};
const info = {};
const assigned = { player: null, opponent: null, dj: null }; // ids of imported characters per spot
const SLOT_LABEL = { player: 'Player', opponent: 'Opponent', dj: 'DJ' };

function addChar(ch, inf) {
  chars[ch.id] = ch;
  info[ch.id] = inf;
  stage.root.add(ch.root);
  ch.blob = stage.blob(0.35 + 0.3 * ch.heightM);
  ch.root.add(ch.blob);
  ch.root.visible = false;
}
function removeChar(id) {
  const ch = chars[id];
  if (!ch) return;
  ch.root.removeFromParent();
  ch.dispose();
  delete chars[id];
  delete info[id];
}
for (const id of ['kiko', 'nova', 'snapz', 'unit7']) {
  const def = buildCastSprite(id);
  addChar(new SpriteCharacter(def), CHARACTER_INFO[id]);
  // Thumbnail of the idle pose on the start screen.
  const slot = document.querySelector(`.who[data-id="${id}"] .dot`);
  if (slot) {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 160;
    c.getContext('2d').drawImage(def.image, 0, 0, 320, 400, 0, 0, 128, 160);
    c.setAttribute('aria-hidden', 'true');
    slot.replaceWith(c);
  }
}

function useImported(rec, def) {
  const id = def.id;
  removeChar(id);
  addChar(new SpriteCharacter(def), {
    name: rec.name,
    role: `Your character · ${SLOT_LABEL[rec.slot]}`,
    color: '#ffd23f',
    bio: 'Loaded from your own spritesheet. Real-world light shades it, and it casts a shadow like the rest of the cast.',
    voice: rec.slot === 'dj' ? 'Dances on the beat' : 'Sings the ' + (rec.slot === 'player' ? "player's" : "opponent's") + ' lines',
  });
  assigned[rec.slot] = id;
}

// ------------------------------------------------------------------ state
const audio = new AudioEngine();
const compiled = SONGS.map(compileSong);
let customSong = null;
const app = {
  mode: null,
  songIndex: 0,
  view: 'stage',
  placed: false,
  scale: 0.28,
  stageLights: false,
  beat: 0,
  lastSinger: null,
};
const beatInfo = { playing: false, phase: 0, t: 0, bpm: 120 };
let controls = null;
let xrSession = null;
let hitSource = null;
let camStream = null;
let gyro = null;

function songList() { return customSong ? [...compiled, customSong] : compiled; }
function song() { return songList()[app.songIndex] || compiled[0]; }

function roster() {
  const s = song();
  const opps = (s.custom ? ['nova'] : s.cast).slice();
  if (assigned.opponent) opps[0] = assigned.opponent;
  return { player: assigned.player || 'kiko', opps, dj: assigned.dj || 'unit7' };
}

// Map a singer from the song data to a character on stage.
function whoToId(who) {
  const r = roster();
  if (who === 'kiko' || who === 'player') return r.player;
  if (who === 'opp') return r.opps[0];
  const i = (song().cast || []).indexOf(who);
  return i >= 0 ? r.opps[i] : null;
}

// ------------------------------------------------------------------ layout
function place(id, slotName, facing) {
  const ch = chars[id];
  if (!ch) return;
  const slot = SLOTS[slotName];
  stage.root.add(ch.root);
  ch.root.position.fromArray(slot.p);
  ch.root.rotation.set(0, 0, 0);
  ch.root.visible = true;
  ch.face(facing);
  ch.danceMode = false;
}

function layoutStage() {
  stage.props.visible = true;
  stage.pedestal.visible = false;
  for (const ch of Object.values(chars)) ch.root.visible = false;
  const r = roster();
  place(r.player, 'kiko', 'left');
  if (r.opps.length === 1) place(r.opps[0], 'opp', 'right');
  else { place(r.opps[0], 'oppA', 'right'); place(r.opps[1], 'oppB', 'right'); }
  place(r.dj, 'dj', 'front');
}

function showSolo(id) {
  const ch = chars[id];
  if (!ch) return setView('stage');
  stage.props.visible = false;
  stage.pedestal.visible = true;
  stage.pedestal.scale.setScalar(1.4);
  for (const c of Object.values(chars)) c.root.visible = false;
  stage.turn.add(ch.root);
  ch.root.position.set(0, 0, 0);
  ch.root.visible = true;
  ch.face('front');
  const r = roster();
  ch.danceMode = !(id === r.player || r.opps.includes(id));
  stage.pedRingMat.emissive.set(info[id].color);
}

function setView(v) {
  if (v !== 'stage' && !chars[v]) v = 'stage';
  app.view = v;
  if (v === 'stage') layoutStage(); else showSolo(v);
  $$('.cast button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === v)));
  const card = $('#char-card');
  if (v === 'stage') { card.hidden = true; return; }
  const i = info[v];
  card.hidden = false;
  card.style.setProperty('--c', i.color);
  card.querySelector('b').textContent = i.name;
  card.querySelector('.role').textContent = i.role;
  card.querySelector('p').textContent = i.bio;
  card.querySelector('.voice').textContent = i.voice ? 'Voice: ' + i.voice : '';
}

function buildCastTabs() {
  const el = $('#cast-tabs');
  const ids = Object.keys(chars);
  el.innerHTML = `<button type="button" role="tab" data-view="stage" style="--c:#fff"><i></i>Stage</button>` +
    ids.map((id) => `<button type="button" role="tab" data-view="${esc(id)}" style="--c:${esc(info[id].color)}"><i></i>${esc(info[id].name)}</button>`).join('');
  el.classList.toggle('many', ids.length > 4);
  $$('.cast button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  $$('.cast button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === app.view)));
}

// ------------------------------------------------------------------ audio <-> visuals
const tmpV = new THREE.Vector3();
const DANCE = ['L', 'D', 'U', 'R'];

function nameOf(id) { return (info[id] && info[id].name) || 'Opponent'; }
function turnText(e) {
  switch (e.name) {
    case 'intro': return 'Intro';
    case 'call': return `${nameOf(whoToId(e.who))}'s turn`;
    case 'answer': return `${nameOf(roster().player)}'s turn`;
    case 'duet': return 'Everyone sings';
    case 'outro': return 'Outro';
    default: return '';
  }
}
function setTurn(text) {
  if (!text) return;
  $('#hud-turn').textContent = text;
}

function visibleNow(id) { return app.view === 'stage' || app.view === id; }

function popArrow(ch, dir) {
  ch.headTop.getWorldPosition(tmpV);
  stage.spawnArrow(dir, tmpV);
}

function handleEvents(t) {
  const evs = audio.drain(audio.now);
  const beatDur = 60 / song().bpm;
  for (const e of evs) {
    stage.onEvent(e);
    if (e.type === 'vox') {
      const id = whoToId(e.who);
      const ch = chars[id];
      if (song().custom && id && app.lastSinger !== id) { app.lastSinger = id; setTurn(`${nameOf(id)}'s turn`); }
      if (!ch || !visibleNow(id) || ch.danceMode) continue;
      ch.sing(e.dir, e.dur, t);
      popArrow(ch, e.dir);
    } else if (e.type === 'beat') {
      app.beat++;
      for (const ch of Object.values(chars)) {
        if (!ch.root.visible) continue;
        if (ch.danceMode && app.beat % 2 === 0) {
          const dir = DANCE[(app.beat / 2) % 4];
          ch.sing(dir, beatDur * 0.9, t);
          popArrow(ch, dir);
        } else {
          ch.beat();
        }
      }
    } else if (e.type === 'section') {
      setTurn(turnText(e));
      const dj = chars[roster().dj];
      if (dj && app.view === 'stage' && (e.name === 'duet' || e.name === 'intro')) dj.sing('U', beatDur * 2, t);
    }
  }
}

function playSong() {
  app.lastSinger = null;
  audio.play(song());
  setTurn(song().custom ? 'Playing' : 'Intro');
}
function stopSong() { audio.stop(); }

function syncPlayButton(playing) {
  const b = $('#btn-play');
  b.classList.toggle('stopped', !playing);
  b.querySelector('span').textContent = playing ? 'Stop' : 'Play';
  b.setAttribute('aria-label', playing ? 'Stop the song' : 'Play the song');
  if (!playing) $('#hud-turn').textContent = app.mode === 'xr' && !app.placed ? 'Place the stage' : 'Stopped';
}
audio.onChange((playing) => syncPlayButton(playing));

function vsText() {
  const r = roster();
  return `${nameOf(r.player)} vs ${r.opps.map(nameOf).join(' & ')}`;
}

function selectSong(i, { play = true } = {}) {
  app.songIndex = i;
  const s = song();
  beatInfo.bpm = s.bpm;
  $('#hud-title').textContent = s.title;
  $('#hud-vs').textContent = vsText();
  setView(app.view);
  buildSheetSongs();
  if (play) playSong();
}

// ------------------------------------------------------------------ stage transform helpers
function applyScale() {
  stage.root.scale.setScalar(app.scale);
  retRing.scale.setScalar(2.7 * app.scale);
}
function activeCamera() { return renderer.xr.isPresenting ? renderer.xr.getCamera() : camera; }
function faceViewer(pos) {
  activeCamera().getWorldPosition(tmpV);
  world.rotation.set(0, Math.atan2(tmpV.x - pos.x, tmpV.z - pos.z), 0);
}

// ------------------------------------------------------------------ mode: 3D preview
function startPreview() {
  app.mode = 'preview';
  document.body.className = 'live mode-preview';
  lighting.useStudio();
  world.position.set(0, 0, 0);
  world.rotation.set(0, 0, 0);
  world.visible = true;
  app.scale = 1;
  applyScale();
  camera.fov = 38;
  camera.near = 0.05;
  camera.position.set(0, 2.1, 7.2);
  onResize();
  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.85, 0);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 2;
  controls.maxDistance = 14;
  controls.enablePan = false;
  controls.update();
  app.placed = true;
  showHint('Drag to orbit, pinch or scroll to zoom', 3500);
  setControlsFor('preview');
  playSong();
}

// ------------------------------------------------------------------ mode: camera passthrough
const zee = new THREE.Vector3(0, 0, 1);
const qMinus90X = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
const qScreen = new THREE.Quaternion();
const eul = new THREE.Euler();
const gyroQ = new THREE.Quaternion();

function onOrientation(e) {
  if (e.alpha == null && e.beta == null) return;
  gyro = { a: THREE.MathUtils.degToRad(e.alpha || 0), b: THREE.MathUtils.degToRad(e.beta || 0), g: THREE.MathUtils.degToRad(e.gamma || 0) };
}
function screenAngle() {
  const a = (screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0;
  return THREE.MathUtils.degToRad(a || 0);
}
function updateCameraPose() {
  if (!gyro) return;
  eul.set(gyro.b, gyro.a, -gyro.g, 'YXZ');
  gyroQ.setFromEuler(eul);
  gyroQ.multiply(qMinus90X);
  gyroQ.multiply(qScreen.setFromAxisAngle(zee, -screenAngle()));
  camera.quaternion.slerp(gyroQ, 0.6);
}

function placeInFront() {
  camera.updateMatrixWorld();
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  f.y = 0;
  if (f.lengthSq() < 1e-4) f.set(0, 0, -1);
  f.normalize();
  const dist = 1.8;
  const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
  app.scale = THREE.MathUtils.clamp((0.92 * 2 * dist * tanH) / 4.6, 0.12, 0.3);
  applyScale();
  const pos = f.multiplyScalar(dist).add(new THREE.Vector3(0, -1.0, 0));
  world.position.copy(pos);
  faceViewer(pos);
  world.visible = true;
  app.placed = true;
}

function videoFov() {
  const v = $('#cam');
  if (!v.videoWidth) return 60;
  const T = Math.tan(THREE.MathUtils.degToRad(65 / 2));
  const vw = v.videoWidth, vh = v.videoHeight;
  const tanV = vh >= vw ? T : (T * vh) / vw;
  const s = Math.max(window.innerWidth / vw, window.innerHeight / vh);
  const visible = window.innerHeight / (vh * s);
  return THREE.MathUtils.radToDeg(2 * Math.atan(tanV * visible));
}

async function startCamera(gesturePromises) {
  const { orientP, camP } = gesturePromises;
  let stream;
  try {
    stream = await camP;
  } catch (err) {
    showBootError('Camera access was blocked, so the 3D view opened instead.');
    return startPreview();
  }
  camStream = stream;
  const v = $('#cam');
  v.srcObject = stream;
  v.hidden = false;
  try { await v.play(); } catch (_) { /* muted autoplay should work */ }
  try { await orientP; } catch (_) { /* no gyro permission */ }
  window.addEventListener('deviceorientation', onOrientation, true);

  app.mode = 'camera';
  document.body.className = 'live mode-camera';
  camera.position.set(0, 0, 0);
  camera.near = 0.01;
  camera.rotation.set(-0.5, 0, 0);
  app.scale = 0.3;
  applyScale();
  lighting.useCamera(v, () => camera.quaternion, 65);
  v.addEventListener('loadedmetadata', onResize, { once: true });
  onResize();
  setTimeout(() => { updateCameraPose(); placeInFront(); }, gyro ? 0 : 350);
  setControlsFor('camera');
  showHint(gyroAvailable() ? 'Look around: the stage stays put. Drag to turn it, pinch to resize.' : 'Drag to turn the stage, pinch or scroll to resize.', 5000);
  playSong();
}
function gyroAvailable() { return 'DeviceOrientationEvent' in window && /Android|iPhone|iPad/i.test(navigator.userAgent); }

// ------------------------------------------------------------------ mode: WebXR AR
async function startXR(sessionPromise) {
  let session;
  try {
    session = await sessionPromise;
  } catch (err) {
    $('#hud').hidden = true;
    showBootError('AR could not start (' + (err.message || err.name) + '). Trying the camera view instead.');
    return startCamera(cameraGesturePromises());
  }
  xrSession = session;
  app.mode = 'xr';
  document.body.className = 'live mode-xr';
  app.scale = 0.25;
  applyScale();
  lighting.useXR(xrLight);
  renderer.xr.setReferenceSpaceType('local');
  await renderer.xr.setSession(session);
  session.addEventListener('end', onXREnd);
  session.addEventListener('select', onXRSelect);
  try {
    const viewer = await session.requestReferenceSpace('viewer');
    hitSource = await session.requestHitTestSource({ space: viewer });
  } catch (_) {
    hitSource = null;
  }
  app.placed = false;
  world.visible = false;
  setControlsFor('xr');
  syncPlayButton(audio.playing);
  showHint('Point your phone at the floor or a table');
}

function onXRSelect() {
  if (app.placed || !reticle.visible) return;
  app.placed = true;
  reticle.visible = false;
  world.visible = true;
  showHint('Pinch to resize, drag to turn', 3500);
  if (!audio.playing) playSong();
}
function onXREnd() {
  hitSource = null;
  xrSession = null;
  reticle.visible = false;
  exitToBoot();
}
function xrFrame(frame) {
  if (!hitSource || app.placed) return;
  const ref = renderer.xr.getReferenceSpace();
  const hits = frame.getHitTestResults(hitSource);
  if (hits.length) {
    const pose = hits[0].getPose(ref);
    reticle.visible = true;
    reticle.matrix.fromArray(pose.transform.matrix);
    world.position.setFromMatrixPosition(reticle.matrix);
    faceViewer(world.position);
    world.visible = true;
    showHint('Tap to place the stage');
  } else {
    reticle.visible = false;
    world.visible = false;
    showHint('Point your phone at the floor or a table');
  }
}

// ------------------------------------------------------------------ gestures (camera + AR)
const pointers = new Map();
let gesture = null;
function gestureAllowed(e) {
  if (!(app.mode === 'camera' || app.mode === 'xr') || !app.placed) return false;
  return !e.target.closest('button, a, input, select, .sheet, .panel, .char-card, .top, .bottom');
}
function resetGesture() {
  const pts = [...pointers.values()];
  if (pts.length === 1) gesture = { n: 1, x: pts[0].x, rot: world.rotation.y };
  else if (pts.length >= 2) {
    const [a, b] = pts;
    gesture = { n: 2, d: Math.hypot(a.x - b.x, a.y - b.y), ang: Math.atan2(b.y - a.y, b.x - a.x), scale: app.scale, rot: world.rotation.y };
  } else gesture = null;
}
window.addEventListener('pointerdown', (e) => {
  if (!gestureAllowed(e)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  resetGesture();
});
window.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !gesture) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const pts = [...pointers.values()];
  if (gesture.n === 1 && pts.length === 1) {
    world.rotation.y = gesture.rot + (pts[0].x - gesture.x) * 0.01;
  } else if (gesture.n === 2 && pts.length >= 2) {
    const [a, b] = pts;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    app.scale = THREE.MathUtils.clamp(gesture.scale * (d / gesture.d), 0.06, 1.6);
    applyScale();
    world.rotation.y = gesture.rot - (Math.atan2(b.y - a.y, b.x - a.x) - gesture.ang);
  }
});
const endPointer = (e) => { if (pointers.delete(e.pointerId)) resetGesture(); };
window.addEventListener('pointerup', endPointer);
window.addEventListener('pointercancel', endPointer);
window.addEventListener('wheel', (e) => {
  if (app.mode !== 'camera' || !app.placed) return;
  app.scale = THREE.MathUtils.clamp(app.scale * Math.exp(-e.deltaY * 0.001), 0.06, 1.6);
  applyScale();
}, { passive: true });

// ------------------------------------------------------------------ boot + UI
const caps = { xr: false, camera: false };

function cameraGesturePromises() {
  let orientP = Promise.resolve();
  if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
    orientP = DeviceOrientationEvent.requestPermission().catch(() => 'denied');
  }
  const camP = navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
    audio: false,
  });
  return { orientP, camP };
}

function enterLive() {
  $('#boot').hidden = true;
  $('#hud').hidden = false;
  $('#boot-error').hidden = true;
  buildCastTabs();
  selectSong(app.songIndex, { play: false });
  setView('stage');
  syncPlayButton(audio.playing);
}

function start(kind) {
  // Everything that needs the tap's user activation happens synchronously here.
  audio.unlock();
  enterLive();
  if (kind === 'xr') {
    const p = navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'light-estimation', 'local-floor'],
      domOverlay: { root: $('#hud') },
    });
    startXR(p);
  } else if (kind === 'camera') {
    startCamera(cameraGesturePromises());
  } else {
    startPreview();
  }
}

function exitToBoot() {
  stopSong();
  if (controls) { controls.dispose(); controls = null; }
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  window.removeEventListener('deviceorientation', onOrientation, true);
  gyro = null;
  const v = $('#cam');
  v.srcObject = null;
  v.hidden = true;
  app.mode = null;
  app.placed = false;
  document.body.className = '';
  $('#hud').hidden = true;
  $('#song-sheet').hidden = true;
  $('#light-panel').hidden = true;
  $('#boot').hidden = false;
  world.visible = false;
  lighting.useStudio();
  onResize();
}

function setControlsFor(mode) {
  const btn = $('#btn-place');
  btn.hidden = mode === 'preview';
  btn.querySelector('span').textContent = mode === 'xr' ? 'Move' : 'Recenter';
}

let hintTimer = 0;
let hintText = '';
function showHint(text, ms = 0) {
  if (text === hintText && !ms) return;
  hintText = text;
  const h = $('#hint');
  h.textContent = text;
  h.hidden = !text;
  clearTimeout(hintTimer);
  if (ms) hintTimer = setTimeout(() => { h.hidden = true; hintText = ''; }, ms);
}
function showBootError(msg) {
  const el = $('#boot-error');
  el.textContent = msg;
  el.hidden = !msg;
}

// ---------- song lists
function songCardHTML(s) {
  const mins = Math.floor(s.durationSec / 60);
  const secs = String(Math.round(s.durationSec % 60)).padStart(2, '0');
  const vs = s.custom ? 'From your files' : 'vs ' + s.cast.map((c) => CHARACTER_INFO[c].name).join(' & ');
  return `
    <span class="pips" aria-hidden="true">${[1, 2, 3].map((n) => `<i class="${n <= s.level ? 'on' : ''}"></i>`).join('')}</span>
    <span class="meta"><b>${esc(s.title)}</b><span>${esc(vs)}</span></span>
    <span class="facts"><span>${esc(s.difficulty)}</span><span>${Math.round(s.bpm)} BPM · ${mins}:${secs}</span></span>`;
}

function buildBootSongs() {
  const list = $('#songs');
  list.innerHTML = '';
  compiled.forEach((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'song card';
    b.setAttribute('role', 'radio');
    b.dataset.level = s.level;
    b.innerHTML = songCardHTML(s);
    b.addEventListener('click', () => pickBootSong(i));
    list.appendChild(b);
  });
  const own = document.createElement('button');
  own.type = 'button';
  own.className = 'song card own';
  own.id = 'own-card';
  own.setAttribute('role', 'radio');
  list.appendChild(own);
  own.addEventListener('click', () => {
    if (!customSong) { audio.unlock(); $('#music-files').click(); } else pickBootSong(compiled.length);
  });
  renderOwnCard();
  markBootSong();
}

function renderOwnCard() {
  const own = $('#own-card');
  if (!customSong) {
    own.innerHTML = `
      <span class="plus" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span>
      <span class="meta"><b>Your own music</b><span>Load audio files from this device (mp3, ogg, wav)</span></span>
      <span class="facts"><span>Any song</span><span>BPM detected</span></span>`;
    own.dataset.level = 0;
  } else {
    own.innerHTML = songCardHTML(customSong);
    own.dataset.level = 0;
  }
}

function markBootSong() {
  $$('#songs .song').forEach((el, idx) => el.setAttribute('aria-checked', String(idx === app.songIndex)));
  $('#start-song').textContent = song().title;
  $('#music-panel').hidden = !(customSong && app.songIndex === compiled.length);
}

function pickBootSong(i) {
  app.songIndex = i;
  markBootSong();
}

function buildSheetSongs() {
  const list = $('#song-list');
  list.innerHTML = '';
  songList().forEach((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'song row';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(i === app.songIndex));
    b.dataset.level = s.level;
    b.innerHTML = songCardHTML(s);
    b.addEventListener('click', () => { $('#song-sheet').hidden = true; selectSong(i, { play: true }); });
    list.appendChild(b);
  });
}

// ---------- your own music
const ROLE_LABEL = { music: 'Music only', opp: 'Opponent vocals', player: 'Player vocals', both: 'Both singers' };
function guessRole(name, count) {
  if (count === 1) return 'both';
  if (/inst/i.test(name)) return 'music';
  if (/opp|enemy|rival/i.test(name)) return 'opp';
  if (/player/i.test(name)) return 'player';
  if (/voice|vocal|vox/i.test(name)) return 'both';
  return 'music';
}

async function loadMusicFiles(files) {
  if (!files.length) return;
  const status = $('#music-status');
  $('#music-panel').hidden = false;
  status.hidden = false;
  status.textContent = 'Reading your files…';
  try {
    const tracks = [];
    for (const f of files) {
      const buffer = await audio.decode(f);
      tracks.push({ name: f.name, buffer, role: guessRole(f.name, files.length) });
    }
    status.textContent = 'Finding the beat and the vocals…';
    await new Promise((r) => setTimeout(r, 30));
    for (const t of tracks) t.onsets = detectVocalOnsets(t.buffer);
    const forTempo = tracks.filter((t) => t.role === 'music').map((t) => t.buffer);
    const tempo = analyzeTempo(forTempo.length ? forTempo : tracks.map((t) => t.buffer));
    const duration = Math.max(...tracks.map((t) => t.buffer.duration));
    const base = files[0].name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\b(inst|voices?|vocals?)\b/ig, '').trim();
    customSong = {
      custom: true, id: 'custom', title: base ? base.slice(0, 28) : 'Your music', difficulty: 'Yours', level: 0,
      bpm: tempo.bpm, offset: tempo.offset, duration, durationSec: duration, tracks, cast: [],
    };
    app.songIndex = compiled.length;
    renderOwnCard();
    renderMusicPanel();
    markBootSong();
    status.hidden = true;
  } catch (err) {
    status.textContent = 'Those files could not be played. Try mp3, ogg or wav.';
  }
}

function renderMusicPanel() {
  if (!customSong) return;
  $('#music-title').value = customSong.title;
  $('#music-bpm').value = customSong.bpm;
  const list = $('#music-tracks');
  list.innerHTML = customSong.tracks.map((t, i) => `
    <label class="track"><span>${esc(t.name)}</span>
      <select data-i="${i}">${Object.entries(ROLE_LABEL).map(([k, v]) => `<option value="${k}" ${k === t.role ? 'selected' : ''}>${v}</option>`).join('')}</select>
    </label>`).join('');
  list.querySelectorAll('select').forEach((s) => s.addEventListener('change', () => {
    customSong.tracks[+s.dataset.i].role = s.value;
  }));
}

// ---------- imported characters
function renderImported() {
  const list = $('#imported');
  const ids = Object.entries(assigned).filter(([, id]) => id);
  list.hidden = !ids.length;
  list.innerHTML = ids.map(([slot, id]) => `
    <div class="imp-row"><span class="dot" style="--c:#ffd23f"></span>
      <span><b>${esc(info[id].name)}</b><small>Replaces the ${SLOT_LABEL[slot].toLowerCase()}</small></span>
      <button type="button" class="linkish" data-slot="${slot}">Remove</button></div>`).join('');
  list.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
    const slot = b.dataset.slot;
    const id = assigned[slot];
    assigned[slot] = null;
    removeChar(id);
    await store.remove(slot);
    renderImported();
  }));
}

const importer = new ImportDialog(async (rec, def, saved) => {
  useImported(rec, def);
  renderImported();
  showBootError(saved ? '' : 'Loaded for this visit. Your browser did not allow saving it for next time.');
});

async function restoreImported() {
  const recs = await store.list();
  for (const rec of recs) {
    try { useImported(rec, await defFromRecord(rec)); } catch (_) { await store.remove(rec.slot); }
  }
  renderImported();
}

// ---------- wiring
function wireUI() {
  $('#start').addEventListener('click', () => start(caps.xr ? 'xr' : caps.camera ? 'camera' : 'preview'));
  $('#start-alt').addEventListener('click', () => start(caps.xr ? 'camera' : 'preview'));
  $('#start-3d').addEventListener('click', () => start('preview'));
  $('#btn-play').addEventListener('click', () => (audio.playing ? stopSong() : playSong()));
  $('#btn-songs').addEventListener('click', () => { buildSheetSongs(); $('#song-sheet').hidden = false; });
  $('#sheet-close').addEventListener('click', () => { $('#song-sheet').hidden = true; });
  $('#btn-lights').addEventListener('click', (e) => {
    app.stageLights = !app.stageLights;
    stage.setStageLights(app.stageLights);
    e.currentTarget.setAttribute('aria-pressed', String(app.stageLights));
  });
  $('#btn-place').addEventListener('click', () => {
    if (app.mode === 'xr') { app.placed = false; showHint('Point at the floor, then tap to place'); }
    else if (app.mode === 'camera') { updateCameraPose(); placeInFront(); }
  });
  $('#exit').addEventListener('click', () => { if (xrSession) xrSession.end(); else exitToBoot(); });
  $('#light-chip').addEventListener('click', () => {
    const p = $('#light-panel');
    p.hidden = !p.hidden;
    $('#light-chip').setAttribute('aria-expanded', String(!p.hidden));
  });
  $('#hud').addEventListener('beforexrselect', (e) => {
    if (e.target.closest('button, a, input, select, .sheet, .panel, .char-card')) e.preventDefault();
  });
  $('#music-files').addEventListener('change', (e) => { loadMusicFiles(Array.from(e.target.files)); e.target.value = ''; });
  $('#music-change').addEventListener('click', () => { audio.unlock(); $('#music-files').click(); });
  $('#music-title').addEventListener('input', (e) => { if (customSong) { customSong.title = e.target.value || 'Your music'; renderOwnCard(); markBootSong(); } });
  $('#music-bpm').addEventListener('change', (e) => {
    const v = THREE.MathUtils.clamp(parseFloat(e.target.value) || 120, 40, 260);
    e.target.value = v;
    if (customSong) { customSong.bpm = v; renderOwnCard(); }
  });
  $('#bpm-half').addEventListener('click', () => { if (customSong) { customSong.bpm = Math.max(40, customSong.bpm / 2); renderMusicPanel(); renderOwnCard(); } });
  $('#bpm-double').addEventListener('click', () => { if (customSong) { customSong.bpm = Math.min(260, customSong.bpm * 2); renderMusicPanel(); renderOwnCard(); } });
  $('#import-open').addEventListener('click', () => importer.open('player'));
  document.addEventListener('visibilitychange', () => { if (document.hidden && audio.playing) stopSong(); });
  window.addEventListener('resize', onResize);
}

async function detect() {
  caps.camera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext;
  if (navigator.xr && navigator.xr.isSessionSupported) {
    try { caps.xr = await navigator.xr.isSessionSupported('immersive-ar'); } catch (_) { caps.xr = false; }
  }
  const btn = $('#start');
  const alt = $('#start-alt');
  const note = $('#mode-note');
  if (caps.xr) {
    btn.querySelector('span').textContent = 'Start AR';
    alt.hidden = false;
    alt.textContent = 'Use camera view instead';
    note.textContent = 'Full AR: the stage locks to your floor, and ARCore measures the real light in your room.';
  } else if (caps.camera) {
    btn.querySelector('span').textContent = 'Start camera AR';
    alt.hidden = true;
    note.textContent = 'This browser has no WebXR AR, so the stage is placed over your camera feed. Lighting is estimated from what the camera sees, and the gyroscope keeps the stage in place.';
  } else {
    btn.querySelector('span').textContent = 'Start 3D view';
    alt.hidden = true;
    $('#start-3d').hidden = true;
    note.textContent = window.isSecureContext ? 'No camera found, so the stage opens in a 3D view with studio lighting.' : 'The camera needs a secure (https) page, so the stage opens in a 3D view.';
  }
  btn.disabled = false;
}

// ------------------------------------------------------------------ HUD readouts
let uiTimer = 0;
function updateLightUI() {
  const i = lighting.info;
  const k = Math.round(i.cct / 100) * 100;
  $('#light-text').textContent = `${i.source} · ${k.toLocaleString()} K`;
  $('#light-chip .sw').style.background = i.color;
  if ($('#light-panel').hidden) return;
  $('#lp-source').textContent = i.source;
  $('#lp-detail').textContent = i.detail;
  $('#lp-cct').textContent = `${k.toLocaleString()} K ${k < 4000 ? '(warm)' : k > 6000 ? '(cool)' : '(neutral)'}`;
  $('#lp-bright').style.width = `${Math.round(i.brightness * 100)}%`;
  $('#lp-hard').textContent = i.directness > 0.55 ? 'Hard, directional' : i.directness > 0.3 ? 'Mixed' : 'Soft, diffuse';
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(activeCamera().getWorldQuaternion(new THREE.Quaternion()));
  const camAz = THREE.MathUtils.radToDeg(Math.atan2(f.x, f.z));
  $('#lp-compass i').style.transform = `rotate(${i.azimuth - camAz + 180}deg)`;
  $('#lp-elev').textContent = `${Math.round(i.elevation)}° up`;
  $('#lp-cov-row').hidden = lighting.mode !== 'camera';
  $('#lp-cov').style.width = `${Math.round(i.coverage * 100)}%`;
}
function uiTick(nowMs, pos) {
  if (pos) $('#hud-progress').style.transform = `scaleX(${Math.min(1, Math.max(0, pos.progress))})`;
  if (nowMs - uiTimer < 250) return;
  uiTimer = nowMs;
  updateLightUI();
}

// ------------------------------------------------------------------ loop
const clock = new THREE.Clock();
const focus = new THREE.Vector3();
const camLocal = new THREE.Vector3();
const lightLocal = new THREE.Vector3();
const invStage = new THREE.Matrix4();
const invRot = new THREE.Quaternion();
function frame(time, xrFrameObj) {
  const dt = Math.min(0.05, clock.getDelta());
  const nowMs = performance.now();
  const t = nowMs / 1000;
  if (app.mode === 'xr' && xrFrameObj) xrFrame(xrFrameObj);
  if (app.mode === 'camera') updateCameraPose();
  if (controls) controls.update();

  const pos = audio.position();
  beatInfo.t = t;
  beatInfo.playing = !!(pos && pos.started);
  beatInfo.phase = beatInfo.playing ? ((pos.beatFloat % 1) + 1) % 1 : 0;
  if (audio.playing) handleEvents(t);

  // Camera and light direction in each sprite's parent space, for billboarding and shadows.
  const cam = activeCamera();
  world.updateMatrixWorld();
  cam.getWorldPosition(tmpV);
  for (const ch of Object.values(chars)) {
    if (!ch.root.visible) continue;
    const parent = ch.root.parent;
    invStage.copy(parent.matrixWorld).invert();
    camLocal.copy(tmpV).applyMatrix4(invStage);
    parent.getWorldQuaternion(invRot).invert();
    lightLocal.copy(lighting.keyDir).applyQuaternion(invRot);
    ch.update(dt, beatInfo, camLocal, lightLocal);
  }

  stage.update(dt, beatInfo, cam, app.scale);
  stage.root.localToWorld(focus.set(0, 0.9, 0));
  lighting.setStageFocus(focus, 3.0 * app.scale);
  lighting.update(dt, nowMs);
  stage.catcherMat.opacity = lighting.shadowOpacity();

  if (app.mode) renderer.render(scene, camera);
  uiTick(nowMs, pos);
}

function onResize() {
  if (renderer.xr.isPresenting) return;
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  if (app.mode === 'camera') camera.fov = videoFov();
  camera.updateProjectionMatrix();
}

// ------------------------------------------------------------------ go
buildBootSongs();
wireUI();
applyScale();
world.visible = false;
lighting.useStudio();
renderer.setAnimationLoop(frame);
detect();
restoreImported();
window.__funkinAR = { app, audio, lighting, chars, stage, start, selectSong, setView, camera, renderer, scene, assigned, useImported, get customSong() { return customSong; } };
document.documentElement.dataset.ready = '1';
