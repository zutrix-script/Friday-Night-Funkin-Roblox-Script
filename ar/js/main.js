// Funkin' AR: app shell. Modes, song picking, HUD and the render loop.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { XREstimatedLight } from 'three/addons/webxr/XREstimatedLight.js';
import { AudioEngine } from './audio.js';
import { SONGS, compileSong, CHARACTER_INFO } from './songs.js';
import { makeCast } from './characters.js';
import { makeStage, SLOTS } from './stage.js';
import { Lighting } from './lighting.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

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
const cast = makeCast();
const BLOB = { kiko: 0.75, nova: 0.8, snapz: 1.0, unit7: 0.7 };
for (const [id, ch] of Object.entries(cast)) {
  stage.root.add(ch.rig.root);
  ch.blob = stage.blob(BLOB[id]);
  ch.rig.root.add(ch.blob);
}

// Placement reticle for WebXR: a ring the size of the stage footprint.
const reticle = new THREE.Group();
reticle.matrixAutoUpdate = false;
reticle.visible = false;
const retRing = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 }));
const retDot = new THREE.Mesh(new THREE.CircleGeometry(0.06, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2fe05a }));
reticle.add(retRing, retDot);
scene.add(reticle);

// ------------------------------------------------------------------ state
const audio = new AudioEngine();
const compiled = SONGS.map(compileSong);
const app = {
  mode: null, // 'xr' | 'camera' | 'preview'
  songIndex: 0,
  view: 'stage',
  placed: false,
  scale: 0.28,
  stageLights: false,
  beat: 0,
  turn: 'Intro',
  spinning: true,
};
const beatInfo = { playing: false, phase: 0, t: 0, bpm: 120 };
let controls = null;
let xrSession = null;
let hitSource = null;
let camStream = null;
let gyro = null;

// ------------------------------------------------------------------ layout
function slotFor(id, song) {
  if (id === 'kiko') return 'kiko';
  if (id === 'unit7') return 'dj';
  const i = song.cast.indexOf(id);
  if (i >= 0) return song.cast.length === 1 ? 'opp' : (i === 0 ? 'oppA' : 'oppB');
  return id === 'snapz' ? 'benchL' : 'benchR';
}

function place(ch, slotName) {
  const slot = SLOTS[slotName];
  const r = ch.rig.root;
  stage.root.add(r);
  r.visible = true;
  r.rotation.set(0, slot.ry, 0);
  ch.danceMode = false;
  if (slot.seat) {
    ch.setSitting(true);
    r.position.set(slot.p[0], slot.p[1] - ch.rig.d.hipY, slot.p[2]);
    ch.blob.position.set(0, 1.201 - r.position.y, 0);
    ch.blob.scale.set(BLOB[ch.id] * 0.8, BLOB[ch.id] * 0.8, 1);
  } else {
    ch.setSitting(false);
    r.position.fromArray(slot.p);
    ch.blob.position.set(0, 0.002, 0);
    ch.blob.scale.set(BLOB[ch.id], BLOB[ch.id], 1);
  }
}

function song() { return compiled[app.songIndex]; }

function layoutStage() {
  stage.props.visible = true;
  stage.pedestal.visible = false;
  for (const [id, ch] of Object.entries(cast)) place(ch, slotFor(id, song()));
}

function showSolo(id) {
  stage.props.visible = false;
  stage.pedestal.visible = true;
  stage.pedestal.scale.setScalar(1.4);
  for (const [cid, ch] of Object.entries(cast)) ch.rig.root.visible = cid === id;
  const ch = cast[id];
  const r = ch.rig.root;
  stage.turn.add(r);
  r.position.set(0, 0, 0);
  r.rotation.set(0, 0, 0);
  stage.turn.rotation.y = 0;
  ch.setSitting(false);
  ch.blob.position.set(0, 0.002, 0);
  ch.blob.scale.set(BLOB[id], BLOB[id], 1);
  ch.danceMode = !(id === 'kiko' || song().cast.includes(id));
  ch.setTarget(ch.basePose());
  stage.pedRingMat.emissive.set(CHARACTER_INFO[id].color);
}

function setView(v) {
  app.view = v;
  if (v === 'stage') layoutStage(); else showSolo(v);
  $$('.cast button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === v)));
  const card = $('#char-card');
  if (v === 'stage') { card.hidden = true; return; }
  const info = CHARACTER_INFO[v];
  card.hidden = false;
  card.style.setProperty('--c', info.color);
  card.querySelector('b').textContent = info.name;
  card.querySelector('.role').textContent = info.role;
  card.querySelector('p').textContent = info.bio;
  card.querySelector('.voice').textContent = 'Voice: ' + info.voice;
}

// ------------------------------------------------------------------ audio <-> visuals
const tmpV = new THREE.Vector3();
const DANCE = ['L', 'D', 'U', 'R'];
const TURN_TEXT = {
  intro: () => 'Intro',
  call: (who) => `${CHARACTER_INFO[who]?.name || 'Opponent'}'s turn`,
  answer: () => "Kiko's turn",
  duet: () => 'Everyone sings',
  outro: () => 'Outro',
};

function visibleNow(id) { return app.view === 'stage' || app.view === id; }

function handleEvents(t) {
  const evs = audio.drain(audio.now);
  const beatDur = 60 / song().bpm;
  for (const e of evs) {
    stage.onEvent(e);
    if (e.type === 'vox') {
      const ch = cast[e.who];
      if (!ch || !visibleNow(e.who) || ch.danceMode) continue;
      ch.sing(e.dir, e.dur, t);
      ch.headTop.getWorldPosition(tmpV);
      stage.spawnArrow(e.dir, tmpV);
    } else if (e.type === 'beat') {
      app.beat++;
      for (const ch of Object.values(cast)) {
        if (!ch.danceMode || !ch.rig.root.visible) continue;
        if (app.beat % 2 === 0) {
          const dir = DANCE[(app.beat / 2) % 4];
          ch.sing(dir, beatDur * 0.9, t);
          ch.headTop.getWorldPosition(tmpV);
          stage.spawnArrow(dir, tmpV);
        }
      }
    } else if (e.type === 'section') {
      app.turn = (TURN_TEXT[e.name] || (() => ''))(e.who);
      $('#hud-turn').textContent = app.turn;
      const dj = cast.unit7;
      if (app.view === 'stage' && (e.name === 'duet' || e.name === 'intro')) dj.sing('U', beatDur * 2, t);
    }
  }
}

function playSong() {
  audio.play(song());
  app.turn = 'Intro';
  $('#hud-turn').textContent = app.turn;
}

function stopSong() {
  audio.stop();
}

function syncPlayButton(playing) {
  const b = $('#btn-play');
  b.classList.toggle('stopped', !playing);
  b.querySelector('span').textContent = playing ? 'Stop' : 'Play';
  b.setAttribute('aria-label', playing ? 'Stop the song' : 'Play the song');
  if (!playing) $('#hud-turn').textContent = app.mode === 'xr' && !app.placed ? 'Place the stage' : 'Stopped';
}
audio.onChange((playing) => syncPlayButton(playing));

function selectSong(i, { play = true } = {}) {
  app.songIndex = i;
  const s = song();
  beatInfo.bpm = s.bpm;
  $('#hud-title').textContent = s.title;
  $('#hud-vs').textContent = 'Kiko vs ' + s.cast.map((c) => CHARACTER_INFO[c].name).join(' & ');
  setView(app.view);
  $$('#song-sheet .song').forEach((el, idx) => el.setAttribute('aria-checked', String(idx === i)));
  if (play) playSong();
}

// ------------------------------------------------------------------ stage transform helpers
function applyScale() {
  stage.root.scale.setScalar(app.scale);
  retRing.scale.setScalar(2.7 * app.scale);
}

function activeCamera() {
  return renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
}

function faceViewer(pos) {
  const cam = activeCamera();
  cam.getWorldPosition(tmpV);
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
  if (gyro) {
    eul.set(gyro.b, gyro.a, -gyro.g, 'YXZ');
    gyroQ.setFromEuler(eul);
    gyroQ.multiply(qMinus90X);
    gyroQ.multiply(qScreen.setFromAxisAngle(zee, -screenAngle()));
    camera.quaternion.slerp(gyroQ, 0.6);
  }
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
  try { await v.play(); } catch (_) { /* autoplay with muted should work */ }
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
  // Give the gyroscope a moment, then drop the stage in front of you.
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
  showHint('Point your phone at the floor or a table');
  if (!session.domOverlayState) showHint('Tap the screen to place the stage');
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
    // The stage previews on the reticle until you tap.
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
  return !e.target.closest('button, a, .sheet, .panel, .char-card, .top, .bottom');
}
function resetGesture() {
  const pts = [...pointers.values()];
  if (pts.length === 1) gesture = { n: 1, x: pts[0].x, rot: app.view === 'stage' ? world.rotation.y : stage.turn.rotation.y };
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
    const r = gesture.rot + (pts[0].x - gesture.x) * 0.01;
    if (app.view === 'stage') world.rotation.y = r;
    else { stage.turn.rotation.y = r; app.spinning = false; }
  } else if (gesture.n === 2 && pts.length >= 2) {
    const [a, b] = pts;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    app.scale = THREE.MathUtils.clamp(gesture.scale * (d / gesture.d), 0.06, 1.6);
    applyScale();
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    world.rotation.y = gesture.rot - (ang - gesture.ang);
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
  const place = $('#btn-place');
  place.hidden = mode === 'preview';
  place.querySelector('span').textContent = mode === 'xr' ? 'Move' : 'Recenter';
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
  el.hidden = false;
}

function buildSongLists() {
  const boot = $('#songs');
  const sheet = $('#song-list');
  compiled.forEach((s, i) => {
    const vs = s.cast.map((c) => CHARACTER_INFO[c].name).join(' & ');
    const mins = Math.floor(s.durationSec / 60);
    const secs = String(Math.round(s.durationSec % 60)).padStart(2, '0');
    const html = `
      <span class="pips" aria-hidden="true">${[1, 2, 3].map((n) => `<i class="${n <= s.level ? 'on' : ''}"></i>`).join('')}</span>
      <span class="meta"><b>${s.title}</b><span>Kiko vs ${vs}</span></span>
      <span class="facts"><span>${s.difficulty}</span><span>${s.bpm} BPM · ${mins}:${secs}</span></span>`;
    for (const [list, cls] of [[boot, 'song card'], [sheet, 'song row']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(i === app.songIndex));
      b.dataset.level = s.level;
      b.innerHTML = html;
      b.addEventListener('click', () => {
        if (list === boot) {
          app.songIndex = i;
          $$('#songs .song').forEach((el, idx) => el.setAttribute('aria-checked', String(idx === i)));
          $('#start-song').textContent = s.title;
        } else {
          $('#song-sheet').hidden = true;
          selectSong(i, { play: true });
        }
      });
      list.appendChild(b);
    }
  });
  $('#start-song').textContent = compiled[app.songIndex].title;
}

function wireUI() {
  $('#start').addEventListener('click', () => start(caps.xr ? 'xr' : caps.camera ? 'camera' : 'preview'));
  $('#start-alt').addEventListener('click', () => start(caps.xr ? 'camera' : 'preview'));
  $('#start-3d').addEventListener('click', () => start('preview'));
  $('#btn-play').addEventListener('click', () => (audio.playing ? stopSong() : playSong()));
  $('#btn-songs').addEventListener('click', () => { $('#song-sheet').hidden = false; });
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
  $('#exit').addEventListener('click', () => {
    if (xrSession) xrSession.end(); else exitToBoot();
  });
  $('#light-chip').addEventListener('click', () => {
    const p = $('#light-panel');
    p.hidden = !p.hidden;
    $('#light-chip').setAttribute('aria-expanded', String(!p.hidden));
  });
  $$('.cast button').forEach((b) => b.addEventListener('click', () => { app.spinning = true; setView(b.dataset.view); }));
  // Taps on the HUD must not place the stage in AR.
  $('#hud').addEventListener('beforexrselect', (e) => {
    if (e.target.closest('button, a, .sheet, .panel, .char-card')) e.preventDefault();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden && audio.playing) stopSong(); });
  window.addEventListener('resize', onResize);
}

async function detect() {
  caps.camera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext;
  if (navigator.xr && navigator.xr.isSessionSupported) {
    try { caps.xr = await navigator.xr.isSessionSupported('immersive-ar'); } catch (_) { caps.xr = false; }
  }
  const start = $('#start');
  const alt = $('#start-alt');
  const note = $('#mode-note');
  if (caps.xr) {
    start.querySelector('span').textContent = 'Start AR';
    alt.hidden = false;
    alt.textContent = 'Use camera view instead';
    note.textContent = 'Full AR: the stage locks to your floor, and ARCore measures the real light in your room.';
  } else if (caps.camera) {
    start.querySelector('span').textContent = 'Start camera AR';
    alt.hidden = true;
    note.textContent = 'This browser has no WebXR AR, so the stage is placed over your camera feed. Lighting is estimated from what the camera sees, and the gyroscope keeps the stage in place.';
  } else {
    start.querySelector('span').textContent = 'Start 3D view';
    alt.hidden = true;
    $('#start-3d').hidden = true;
    note.textContent = window.isSecureContext ? 'No camera found, so the stage opens in a 3D view with studio lighting.' : 'The camera needs a secure (https) page, so the stage opens in a 3D view.';
  }
  start.disabled = false;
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
  const cam = activeCamera();
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(new THREE.Quaternion()));
  const camAz = THREE.MathUtils.radToDeg(Math.atan2(f.x, f.z));
  const rel = i.azimuth - camAz;
  $('#lp-compass i').style.transform = `rotate(${rel + 180}deg)`;
  $('#lp-elev').textContent = `${Math.round(i.elevation)}° up`;
  const cov = $('#lp-cov-row');
  cov.hidden = lighting.mode !== 'camera';
  $('#lp-cov').style.width = `${Math.round(i.coverage * 100)}%`;
}

function uiTick(nowMs, pos) {
  if (pos) $('#hud-progress').style.transform = `scaleX(${Math.min(1, pos.progress)})`;
  if (nowMs - uiTimer < 250) return;
  uiTimer = nowMs;
  updateLightUI();
}

// ------------------------------------------------------------------ loop
const clock = new THREE.Clock();
const focus = new THREE.Vector3();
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
  beatInfo.phase = beatInfo.playing ? pos.beatFloat - Math.floor(pos.beatFloat) : 0;
  if (audio.playing) handleEvents(t);

  for (const ch of Object.values(cast)) if (ch.rig.root.visible) ch.update(dt, beatInfo);
  if (app.view !== 'stage' && app.spinning) stage.turn.rotation.y += dt * 0.35;

  const cam = activeCamera();
  stage.update(dt, beatInfo, cam, app.scale);

  world.updateMatrixWorld();
  stage.root.localToWorld(focus.set(0, 0.9, 0));
  lighting.setStageFocus(focus, 3.0 * app.scale);
  lighting.update(dt, nowMs);
  stage.catcherMat.opacity = lighting.shadowOpacity();
  cast.unit7.glowBase = 0.09 * app.scale * app.scale;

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
buildSongLists();
wireUI();
applyScale();
world.visible = false;
lighting.useStudio();
renderer.setAnimationLoop(frame);
detect();
window.__funkinAR = { app, audio, lighting, cast, stage, start, selectSong, setView, camera, renderer, scene };
document.documentElement.dataset.ready = '1';
