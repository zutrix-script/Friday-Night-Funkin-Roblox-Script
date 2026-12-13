// End to end through the real AR code path, in Chromium with an emulated
// WebXR device (Meta's IWER runtime + its Synthetic Environment Module for
// hit testing). A floor plane sits 1.6 m below the headset, which looks
// down at it: the app has to find the floor, show the reticle and the live
// preview, place the characters on the floor where you tap, anchor them,
// start the song and keep the characters animating in time with the music.
//
//   IWER=path/to/iwer.js IWER_SEM=path/to/iwer-sem.js node tests/e2e/ar.e2e.mjs [screenshot-dir]
//
// Without IWER / IWER_SEM, `iwer` and `@iwer/sem` are resolved from
// node_modules (npm install --no-save iwer @iwer/sem).

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';
import { fixtureDir } from '../helpers.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch (_) { playwright = require('/opt/node-tools/node_modules/playwright'); }

function find(envName, spec) {
  if (process.env[envName]) return process.env[envName];
  try { return require.resolve(spec); } catch (_) {
    console.error(`Set ${envName} to the file, or install it: npm install --no-save iwer @iwer/sem`);
    process.exit(2);
  }
}
const iwerFile = find('IWER', 'iwer/build/iwer.js');
const semFile = find('IWER_SEM', '@iwer/sem/build/iwer-sem.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '../..');
const shots = process.argv[2] || null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const FLOOR = {
  spatialEntities: [{
    uuid: 'floor',
    semanticLabel_META: 'FLOOR',
    // turned over (180° about x) so the plane's front face points up
    locatable_META: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 1, y: 0, z: 0, w: 0 } },
    bounded2D_META: { offset: { x: -6, y: -6 }, extent: { width: 12, height: 12 } },
  }],
};

const { server, url } = await serve(appRoot);
const browser = await playwright.chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

// The emulated device must exist before the app checks navigator.xr.
await page.addInitScript({ path: iwerFile });
await page.addInitScript({ path: semFile });
await page.addInitScript((floor) => {
  const device = new IWER.XRDevice(IWER.metaQuest3);
  device.installRuntime({ forceInstall: true }); // headless Chromium has its own (VR-only) WebXR
  device.installSEM(IWER_SEM.SyntheticEnvironmentModule);
  device.sem.loadEnvironment(floor);
  device.stereoEnabled = false; // one view, like a phone
  device.position.set(0, 1.6, 0);
  const a = -0.62; // look about 35° down at the floor
  device.quaternion.set(Math.sin(a / 2), 0, 0, Math.cos(a / 2));
  window.__xrDevice = device;
}, FLOOR);

const frames = (n = 2) => page.evaluate((k) => new Promise((r) => { const step = () => (k-- <= 0 ? r() : requestAnimationFrame(step)); step(); }), n);

try {
  await page.goto(url);
  await page.waitForSelector('#connect:not([hidden])');
  await page.waitForFunction(() => /AR ready/.test(document.querySelector('#ar-status')?.textContent || ''));

  await page.setInputFiles('#inp-zip', path.join(fixtureDir(), 'FNF.zip'));
  await page.waitForSelector('#library:not([hidden]) .song');
  await page.locator('.song', { hasText: 'Rap Test' }).click();
  await page.waitForSelector('.castcard select');

  // AR is the default mode when the device supports it
  assert.equal(await page.locator('.modes button', { hasText: 'Full AR' }).getAttribute('aria-pressed'), 'true');
  await page.locator('.btn.play').click();

  // 1. the session starts and the floor is found: live preview on the reticle
  await page.waitForFunction(() => window.fnfAR.show.ar?.state === 'placing', null, { timeout: 30000 });
  await page.waitForFunction(() => window.fnfAR.show.battle && window.fnfAR.world.cast.slots.length === 3, null, { timeout: 30000 });
  await page.waitForSelector('#placebar:not([hidden])');
  const preview = await page.evaluate(() => {
    const { world, show } = window.fnfAR;
    const r = world.cast.root;
    return {
      session: !!world.renderer.xr.getSession(),
      features: show.ar.features,
      started: show.started,
      playing: world.battle.audio.playing,
      reticle: show.ar.reticle.visible,
      rootVisible: r.visible,
      root: r.position.toArray(),
      floorY: show.ar.floorY,
    };
  });
  assert.equal(preview.session, true);
  assert.equal(preview.reticle, true);
  assert.equal(preview.rootVisible, true);
  assert.equal(preview.started, false, 'the song waits until the characters are placed');
  assert.equal(preview.playing, false);
  assert.ok(Math.abs(preview.root[1] + 1.6) < 0.03, `characters stand on the floor (y ${preview.root[1]})`);
  assert.ok(preview.root[2] < -1, 'the reticle is in front of the camera');
  if (shots) await page.screenshot({ path: path.join(shots, 'ar-1-placing.png') });

  // 2. tap "Place characters here": placed, anchored, song starts
  await page.locator('#hud-place').dispatchEvent('click');
  await page.waitForFunction(() => window.fnfAR.show.ar.state === 'placed' && window.fnfAR.show.started, null, { timeout: 10000 });
  await page.waitForFunction(() => !!window.fnfAR.show.ar.anchor, null, { timeout: 10000 });
  // full AR can't be recorded (the camera picture is private): the button says what to do
  await page.locator('#hud-rec').dispatchEvent('click');
  await page.waitForSelector('.toast.err:text("Full AR can\'t be recorded here")');
  assert.equal(await page.evaluate(() => !!window.fnfAR.show.recorder?.recording), false);
  const placed = await page.evaluate(() => {
    const { world, show } = window.fnfAR;
    return {
      playing: world.battle.audio.playing,
      reticle: show.ar.reticle.visible,
      root: world.cast.root.position.toArray(),
      scale: world.cast.content.scale.x,
      occlusionFloor: world.occlusion.floorY,
    };
  });
  assert.equal(placed.playing, true);
  assert.equal(placed.reticle, false);
  assert.equal(placed.scale, 1, 'life size on the floor');
  assert.ok(Math.abs(placed.root[1] + 1.6) < 0.03);

  // 3. walking around: the characters stay put (anchored), mirror to keep facing each other
  const before = placed.root;
  await page.evaluate(() => window.__xrDevice.position.set(0.8, 1.6, 0.3));
  await frames(6);
  const after = await page.evaluate(() => window.fnfAR.world.cast.root.position.toArray());
  assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]) < 0.01, 'characters stay where they were placed');

  // 4. the battle animates in time with the chart
  const poseAt = (ms) => page.waitForFunction((t) => window.fnfAR.world.songTime() >= t, ms, { timeout: 20000 }).then(() => page.evaluate(() => {
    const w = window.fnfAR.world;
    return Object.fromEntries(w.cast.slots.map((s) => [s.id, s.active.actor.lastKey.split('|')[0]]));
  }));
  const p1 = await poseAt(60);
  assert.equal(p1.opponent, 'singLEFT');
  const p2 = await poseAt(4060);
  assert.equal(p2.player, 'singLEFT');
  const shadows = await page.evaluate(() => {
    const w = window.fnfAR.world;
    return { sun: w.lighting.sun.castShadow, casters: w.cast.slots.every((s) => s.active.actor.caster.castShadow), catcher: w.cast.catcher.visible };
  });
  assert.deepEqual(shadows, { sun: true, casters: true, catcher: true });
  if (shots) await page.screenshot({ path: path.join(shots, 'ar-2-battle.png') });

  // 5. pause / resume. (The emulated headset has no DOM overlay, so its XR
  // canvas covers the page: HUD buttons get their clicks directly.)
  await page.locator('#hud-play').dispatchEvent('click');
  assert.equal(await page.evaluate(() => window.fnfAR.world.battle.audio.playing), false);
  await page.locator('#hud-play').dispatchEvent('click');
  assert.equal(await page.evaluate(() => window.fnfAR.world.battle.audio.playing), true);

  // 6. "Move characters": back to placing, then place again somewhere else
  await page.locator('#hud-move').dispatchEvent('click');
  await page.waitForFunction(() => window.fnfAR.show.ar.state === 'placing');
  await page.evaluate(() => {
    const d = window.__xrDevice;
    d.position.set(0, 1.6, 0);
    const a = -0.9;
    d.quaternion.set(Math.sin(a / 2), 0, 0, Math.cos(a / 2));
  });
  await frames(6);
  await page.locator('#hud-place').dispatchEvent('click');
  await page.waitForFunction(() => window.fnfAR.show.ar.state === 'placed');
  const moved = await page.evaluate(() => window.fnfAR.world.cast.root.position.toArray());
  assert.ok(moved[2] > before[2] + 0.3, 'placed closer when looking further down');

  // 7. exit AR: the session ends and the song list is back
  await page.locator('#hud-exit').dispatchEvent('click');
  await page.waitForSelector('#home:not([hidden]) .song');
  const end = await page.evaluate(() => ({ session: !!window.fnfAR.world?.renderer.xr.getSession(), battle: window.fnfAR.world?.battle ?? null }));
  assert.deepEqual(end, { session: false, battle: null });

  const real = errors.filter((e) => !/favicon|service worker|serviceWorker/i.test(e));
  assert.deepEqual(real, [], 'no errors in the page');
  console.log('AR e2e: all checks passed');
} finally {
  await browser.close();
  server.close();
}
