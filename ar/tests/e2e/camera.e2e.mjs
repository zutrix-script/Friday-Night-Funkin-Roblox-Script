// End to end through camera mode (phones without WebXR AR), in Chromium
// emulating an Android phone:
//   - the camera is Chromium's fake camera playing a rendered room picture
//     (tests/e2e/roomvideo.mjs), taken from a known pose;
//   - the gyroscope is a virtual RelativeOrientationSensor driven through the
//     DevTools protocol, and in a second run the deviceorientation event
//     (sensor permission refused, as some browsers do).
// Checks: Camera is the default on a phone without AR, the 3D camera matches
// the video and the phone's tilt (characters land on the picture's floor),
// they stay put when the phone turns, the light is estimated from the
// picture, the presets and sliders work, exiting closes the camera, and a
// refused camera offers the 3D view. Those runs use a still picture, so they
// turn off following your steps (a still picture while the phone turns can't
// happen). A last run plays a video of the room filmed while walking side to
// side and checks that the 3D camera walks with it and the characters stay on
// their spot.
//
//   node tests/e2e/camera.e2e.mjs [screenshot-dir]

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';
import { fixtureDir } from '../helpers.mjs';
import { writeRoomVideo, writeWalkVideo, ROOM_POSE, WALK } from './roomvideo.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch (_) { playwright = require('/opt/node-tools/node_modules/playwright'); }

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '../..');
const shots = process.argv[2] || null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fnf-cam-'));
const video = writeRoomVideo(path.join(tmp, 'room.y4m'));
const walkVideo = writeWalkVideo(path.join(tmp, 'walk.y4m'));

const PHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
  reducedMotion: 'reduce',
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};
const DEG = Math.PI / 180;
// phone held upright, tilted forward (beta), turned left by yaw: as the sensor's quaternion
// (device -> earth, earth z up) = Rz(yaw) * Rx(beta)
function phoneQuat(beta, yaw = 0) {
  const a = [0, 0, Math.sin((yaw * DEG) / 2), Math.cos((yaw * DEG) / 2)];
  const b = [Math.sin((beta * DEG) / 2), 0, 0, Math.cos((beta * DEG) / 2)];
  return {
    x: a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    y: a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    z: a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    w: a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  };
}
const TILT = 90 + ROOM_POSE.pitch; // 55 degrees forward = looking 35 degrees down

const { server, url } = await serve(appRoot);
const browser = await playwright.chromium.launch({
  args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
});
const errors = [];
const watch = (page) => {
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
};
const frames = (page, n = 2) => page.evaluate((k) => new Promise((r) => { const step = () => (k-- <= 0 ? r() : requestAnimationFrame(step)); step(); }), n);

async function openSong(page, name = 'Rap Test') {
  await page.goto(url);
  await page.waitForSelector('#connect:not([hidden])');
  await page.setInputFiles('#inp-zip', path.join(fixtureDir(), 'FNF.zip'));
  await page.waitForSelector('#library:not([hidden]) .song');
  await page.locator('.song', { hasText: name }).click();
  await page.waitForSelector('.castcard select');
}

// still picture: no step following (unless a test turns it on)
const stillPicture = (ctx) => ctx.addInitScript(() => {
  if (!localStorage.getItem('fnf-ar-settings')) localStorage.setItem('fnf-ar-settings', JSON.stringify({ cameraTrack: false }));
});

const state = (page) => page.evaluate(() => {
  const { world, show } = window.fnfAR;
  const cam = world.camera;
  const v = document.getElementById('cam-video');
  return {
    kind: show.ar?.kind, state: show.ar?.state, motion: show.ar?.motion.state, source: show.ar?.motion.source,
    video: v ? [v.videoWidth, v.videoHeight, getComputedStyle(v).display] : null,
    fov: cam.fov, camPos: cam.position.toArray(),
    root: world.cast.root.position.toArray(), rootVisible: world.cast.root.visible,
    reticle: show.ar?.reticle.visible, started: show.started, playing: !!world.battle?.audio.playing,
    light: world.lighting.info().source, grain: !!world.passthrough,
    body: [...document.body.classList], fit: show.ar?.fitDistance(), scale: world.cast.scale,
  };
});

try {
  // ------------------------------------------------------------ gyroscope (sensor) run
  const ctx = await browser.newContext(PHONE);
  await ctx.grantPermissions(['camera', 'accelerometer', 'gyroscope']);
  await stillPicture(ctx);
  const page = await ctx.newPage();
  watch(page);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setSensorOverrideEnabled', { enabled: true, type: 'relative-orientation' });
  const tilt = (beta, yaw = 0) => cdp.send('Emulation.setSensorOverrideReadings', { type: 'relative-orientation', reading: { quaternion: phoneQuat(beta, yaw) } });
  await tilt(TILT);

  await openSong(page);
  // no WebXR AR in this browser: Camera is the default, the reason is shown
  await page.waitForFunction(() => /Camera mode/.test(document.querySelector('#ar-status')?.textContent || ''));
  assert.equal(await page.locator('.modes button', { hasText: /^Camera/ }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.modes button', { hasText: 'Full AR' }).isDisabled(), true);
  assert.match(await page.locator('#details').textContent(), /No full AR here: Chrome can't start AR on this phone/);
  if (shots) {
    await page.waitForTimeout(500); // the song sheet slides in
    await page.locator('.modes').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, 'camera-0-home.png') });
  }

  // 1. PLAY: the camera opens, the view follows the phone, the floor is under the reticle
  await page.locator('.btn.play').click();
  await page.waitForFunction(() => window.fnfAR.show.ar?.state === 'placing' && window.fnfAR.show.battle && window.fnfAR.world.cast.slots.length === 3, null, { timeout: 30000 });
  await page.waitForSelector('#placebar:not([hidden])');
  const s1 = await state(page);
  assert.equal(s1.kind, 'camera');
  assert.deepEqual(s1.video, [ROOM_POSE.width, ROOM_POSE.height_px, 'block'], 'the camera picture fills the screen');
  assert.ok(s1.body.includes('in-camera'));
  assert.equal(s1.motion, 'tracking');
  assert.equal(s1.source, 'sensor');
  // portrait video on a portrait screen: the whole height is visible -> the camera's 64 degrees
  assert.ok(Math.abs(s1.fov - ROOM_POSE.fovLong) < 0.01, `fov ${s1.fov}`);
  assert.deepEqual(s1.camPos, [0, 1.4, 0]);
  assert.equal(s1.reticle, true);
  assert.equal(s1.rootVisible, true);
  assert.equal(s1.started, false, 'the song waits until the characters are placed');
  // looking 35 degrees down from 1.4 m: the floor point in the middle of the screen is 2 m
  // ahead - where the picture's floor is (the picture was taken from that pose)
  const floorAhead = ROOM_POSE.height / Math.tan(-ROOM_POSE.pitch * DEG);
  assert.ok(Math.abs(s1.root[1]) < 1e-6 && Math.abs(s1.root[0]) < 0.02 && Math.abs(s1.root[2] + floorAhead) < 0.03, `on the floor ahead (${s1.root})`);
  // a portrait picture is narrow: the line-up is wider than it at 2 m (hint: hold it sideways)
  assert.ok(s1.fit > floorAhead, `fit distance ${s1.fit}`);
  assert.equal(await page.locator('#hud-size').textContent(), 'Floor · standing');
  if (shots) await page.screenshot({ path: path.join(shots, 'camera-1-placing.png') });

  // 2. tap the screen to place: the song starts
  await page.locator('#touch-layer').click({ position: { x: 195, y: 600 } });
  await page.waitForFunction(() => window.fnfAR.show.ar.state === 'placed' && window.fnfAR.show.started, null, { timeout: 10000 });
  const poseAt = (ms) => page.waitForFunction((t) => window.fnfAR.world.songTime() >= t, ms, { timeout: 20000 }).then(() => page.evaluate(() => {
    const w = window.fnfAR.world;
    return Object.fromEntries(w.cast.slots.map((s) => [s.id, s.active.actor.lastKey.split('|')[0]]));
  }));
  assert.equal((await poseAt(60)).opponent, 'singLEFT');

  // 3. the light comes from the picture: the window is ahead and to the left
  await page.waitForFunction(() => window.fnfAR.world.lighting.source === 'camera', null, { timeout: 10000 });
  const light = await page.evaluate(() => {
    const L = window.fnfAR.world.lighting;
    return { dir: L.tgt.dir.toArray(), sun: L.tgt.sunI, shadow: L.shadowOpacity, grain: window.fnfAR.world.passthrough };
  });
  assert.ok(light.dir[0] < -0.05 && light.dir[2] < -0.3 && light.dir[1] > 0.3, `light from the window (${light.dir})`);
  assert.equal(light.grain, true, 'camera grain on the sprites');
  assert.match(await page.locator('.toast').last().textContent(), /Hold the phone sideways to see everyone/);
  await page.waitForTimeout(1500); // let the light settle
  if (shots) await page.screenshot({ path: path.join(shots, 'camera-2-battle.png') });

  // 4. turning the phone left: the characters stay where they are in the room,
  // so they move right on the screen
  const before = await page.evaluate(() => window.fnfAR.world.cast.root.position.toArray());
  await tilt(TILT, 25);
  await page.waitForFunction(() => {
    const w = window.fnfAR.world;
    return w.camera.getWorldDirection(new w.camera.position.constructor()).x < -0.3;
  }, null, { timeout: 5000 });
  const turned = await page.evaluate(() => {
    const w = window.fnfAR.world;
    const p = w.cast.root.position.clone();
    const ndc = p.clone().project(w.camera);
    return { root: p.toArray(), x: ndc.x };
  });
  assert.deepEqual(turned.root, before, 'characters stay put');
  assert.ok(turned.x > 0.5, `seen further right after turning left (${turned.x})`);
  await tilt(TILT);
  await frames(page, 4);

  // 5. pause / resume
  await page.locator('#hud-play').click();
  assert.equal(await page.evaluate(() => window.fnfAR.world.battle.audio.playing), false);
  await page.locator('#hud-play').click();
  assert.equal(await page.evaluate(() => window.fnfAR.world.battle.audio.playing), true);

  // 6. move them: sitting (phone lower), then over a table (tabletop size, close by)
  await page.locator('#hud-move').click();
  await page.waitForFunction(() => window.fnfAR.show.ar.state === 'placing');
  await page.locator('#hud-size').click();
  assert.equal(await page.locator('#hud-size').textContent(), 'Floor · sitting');
  await frames(page, 4);
  const sit = await state(page);
  assert.equal(sit.camPos[1], 1.0);
  assert.equal(sit.scale, 1);
  await page.locator('#hud-size').click();
  assert.equal(await page.locator('#hud-size').textContent(), 'On a table');
  await frames(page, 4);
  const table = await state(page);
  assert.equal(table.camPos[1], 0.4);
  assert.ok(table.scale < 0.3, `tabletop size (${table.scale})`);
  assert.ok(Math.abs(table.root[2] + 0.4 / Math.tan(35 * DEG)) < 0.03, `close, on the table (${table.root})`);
  if (shots) await page.screenshot({ path: path.join(shots, 'camera-3-table.png') });
  await page.locator('#hud-place').click();
  await page.waitForFunction(() => window.fnfAR.show.ar.state === 'placed');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fnf-ar-settings')).cameraPreset), 'table');

  // 7. the light panel has the camera settings
  await page.locator('#hud-light').click();
  await page.waitForSelector('#panel:not([hidden]) h4:text("Camera")');
  assert.match(await page.locator('#panel').textContent(), /TurningGyroscope.*WalkingOff/s);
  const height = page.locator('#panel input[aria-label="Phone height"]');
  await height.evaluate((el) => { el.value = '1.25'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await frames(page, 2);
  assert.equal(await page.evaluate(() => window.fnfAR.world.camera.position.y), 1.25);
  assert.equal(await page.evaluate(() => window.fnfAR.world.cast.scale), 1, 'that high it is the floor again: life size');
  const angle = page.locator('#panel input[aria-label="Camera angle"]');
  await angle.evaluate((el) => { el.value = '70'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await frames(page, 2);
  assert.ok(Math.abs(await page.evaluate(() => window.fnfAR.world.camera.fov) - 70) < 0.01);
  if (shots) await page.screenshot({ path: path.join(shots, 'camera-4-panel.png') });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('fnf-ar-settings')));
  assert.equal(saved.cameraHeight, 1.25);
  assert.equal(saved.cameraFov, 70);
  await angle.evaluate((el) => { el.value = '64'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#hud-light').click();

  // 8. exit: the camera is closed and the 3D camera is back to normal
  await page.locator('#hud-exit').click();
  await page.waitForSelector('#home:not([hidden]) .song');
  const end = await page.evaluate(() => {
    const w = window.fnfAR.world;
    return { video: !!document.getElementById('cam-video'), fov: w.camera.fov, passthrough: w.passthrough, body: [...document.body.classList], light: w.lighting.source, reticles: w.scene.children.filter((c) => c.type === 'Group' && !c.matrixAutoUpdate).length };
  });
  assert.deepEqual(end, { video: false, fov: 55, passthrough: false, body: [], light: 'room', reticles: 0 });
  await ctx.close();

  // ------------------------------------------------------------ deviceorientation run
  // a browser without the sensor API (Safari, Firefox): the deviceorientation event
  const ctx2 = await browser.newContext(PHONE);
  await ctx2.grantPermissions(['camera', 'accelerometer', 'gyroscope']);
  await ctx2.addInitScript(() => {
    delete window.RelativeOrientationSensor;
    // like Safari: the motion prompt can only be asked in a tap and is answered a
    // moment later; one prompt at a time, so the camera must be asked for after it
    window.__perm = { calls: [], mode: 'answer', camera: [] };
    DeviceOrientationEvent.requestPermission = () => {
      const call = { at: performance.now(), tap: navigator.userActivation.isActive };
      window.__perm.calls.push(call);
      if (window.__perm.mode === 'refuse-once') {
        window.__perm.mode = 'answer';
        return Promise.reject(new DOMException('Requesting device orientation access requires a user gesture to prompt', 'NotAllowedError'));
      }
      return new Promise((r) => setTimeout(() => { call.answered = performance.now(); r('granted'); }, 600));
    };
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => { window.__perm.camera.push(performance.now()); return gum(c); };
  });
  await stillPicture(ctx2);
  const page2 = await ctx2.newPage();
  watch(page2);
  const cdp2 = await ctx2.newCDPSession(page2);
  await cdp2.send('DeviceOrientation.setDeviceOrientationOverride', { alpha: 0, beta: TILT, gamma: 0 });
  await openSong(page2);
  await page2.locator('.btn.play').click();
  await page2.waitForFunction(() => window.fnfAR.show.ar?.state === 'placing' && window.fnfAR.world.cast.slots.length === 3, null, { timeout: 30000 });
  const e1 = await state(page2);
  const perm = await page2.evaluate(() => window.__perm);
  assert.equal(perm.calls.length, 1);
  assert.equal(perm.calls[0].tap, true, 'motion access is asked for inside the PLAY tap');
  assert.equal(perm.camera.length, 1);
  assert.ok(perm.camera[0] >= perm.calls[0].answered, 'the camera is asked for after the motion prompt is answered');
  assert.equal(e1.source, 'events');
  assert.equal(e1.motion, 'tracking');
  assert.ok(Math.abs(e1.root[2] + floorAhead) < 0.03 && Math.abs(e1.root[0]) < 0.02, `same floor point (${e1.root})`);
  // turning left with the event too
  await cdp2.send('DeviceOrientation.setDeviceOrientationOverride', { alpha: 30, beta: TILT, gamma: 0 });
  await page2.waitForFunction(() => window.fnfAR.world.cast.root.position.x < -0.5, null, { timeout: 5000 });
  await page2.locator('#hud-exit').click();
  await page2.waitForSelector('#home:not([hidden]) .song');
  // Safari couldn't ask (e.g. not in a tap): Try again asks in a new tap
  await cdp2.send('DeviceOrientation.setDeviceOrientationOverride', { alpha: 0, beta: TILT, gamma: 0 });
  await page2.evaluate(() => { window.__perm.mode = 'refuse-once'; window.__perm.calls = []; });
  await page2.locator('.btn.play').click();
  await page2.waitForSelector('.modal h2:text("Motion access is off")', { timeout: 15000 });
  assert.match(await page2.locator('.modal').textContent(), /couldn't ask for it\. Tap Try again, then Allow/);
  assert.equal(await page2.evaluate(() => window.fnfAR.show.ar.state === 'scanning' || window.fnfAR.show.ar.state === 'placing'), true, 'the camera runs meanwhile');
  await page2.locator('.modal button', { hasText: 'Try again' }).click();
  await page2.waitForFunction(() => window.fnfAR.show.ar.motion.state === 'tracking', null, { timeout: 5000 });
  const again = await page2.evaluate(() => window.__perm.calls);
  assert.equal(again.length, 2);
  assert.equal(again[1].tap, true, 'asked again inside the Try again tap');
  await page2.locator('#hud-exit').click();
  await page2.waitForSelector('#home:not([hidden]) .song');
  await ctx2.close();

  // ------------------------------------------------------------ motion refused, then camera refused
  const ctx3 = await browser.newContext(PHONE);
  await ctx3.grantPermissions(['camera']); // no motion sensor permission: the prompt says no
  await stillPicture(ctx3);
  const page3 = await ctx3.newPage();
  watch(page3);
  await openSong(page3);
  await page3.locator('.btn.play').click();
  await page3.waitForFunction(() => window.fnfAR.show.ar?.motion.state === 'denied', null, { timeout: 10000 });
  await page3.waitForSelector('.modal h2:text("Motion access is off")', { timeout: 10000 });
  assert.match(await page3.locator('.modal').textContent(), /Tap Try again and allow motion sensors|couldn't ask for it/);
  if (shots) await page3.screenshot({ path: path.join(shots, 'camera-5-motion-off.png') });
  await page3.locator('.modal button', { hasText: 'Continue without' }).click();
  // the camera still works, with a fixed view looking down at the floor
  await page3.waitForFunction(() => window.fnfAR.show.ar?.state === 'placing' && window.fnfAR.world.cast.slots.length === 3, null, { timeout: 30000 });
  const fixed = await state(page3);
  assert.ok(fixed.root[2] < -1.5 && fixed.root[2] > -2.5, `fixed view still finds the floor (${fixed.root})`);
  await page3.locator('#hud-exit').click();
  await page3.waitForSelector('#home:not([hidden]) .song');

  await page3.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')); });
  await page3.locator('.btn.play').click(); // the song's sheet is still open
  await page3.waitForSelector('.hl-error:not([hidden])');
  assert.match(await page3.locator('#hud-loading').textContent(), /The camera could not start.*Camera access was not allowed/s);
  if (shots) await page3.screenshot({ path: path.join(shots, 'camera-6-refused.png') });
  // Try again asks again (and is refused again here); no motion dialog over the error
  await page3.locator('#hud-loading button', { hasText: 'Try again' }).click();
  await page3.waitForFunction(() => window.fnfAR.show.active && !document.querySelector('.hl-error').hidden && window.fnfAR.show.arFailed, null, { timeout: 15000 });
  await page3.waitForTimeout(500);
  assert.equal(await page3.locator('.modal').count(), 0);
  await page3.locator('#hud-loading button', { hasText: 'Use 3D view' }).click();
  await page3.waitForFunction(() => window.fnfAR.show.preview?.active && window.fnfAR.show.started, null, { timeout: 30000 });
  const pv = await page3.evaluate(() => ({ body: [...document.body.classList], video: !!document.getElementById('cam-video'), fov: window.fnfAR.world.camera.fov }));
  assert.deepEqual(pv, { body: ['in-view'], video: false, fov: 55 });
  await page3.locator('#hud-exit').click();
  await ctx3.close();

  await walkingRun();

  const real = errors.filter((e) => !/favicon|service worker|serviceWorker/i.test(e));
  assert.deepEqual(real, [], 'no errors in the page');
  console.log('camera e2e: all checks passed');
} finally {
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ------------------------------------------------------------ walking run
// The fake camera plays the room filmed while walking 0.4 m left and right of
// the start, every 4 seconds, holding the phone still (the gyroscope doesn't
// change). Following the floor, the 3D camera must walk the same way, at the
// right scale, and the characters must stay on their spot.
async function walkingRun() {
  const browser2 = await playwright.chromium.launch({
    args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${walkVideo}`],
  });
  try {
    const ctx = await browser2.newContext(PHONE);
    await ctx.grantPermissions(['camera', 'accelerometer', 'gyroscope']);
    const page = await ctx.newPage();
    watch(page);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setSensorOverrideEnabled', { enabled: true, type: 'relative-orientation' });
    await cdp.send('Emulation.setSensorOverrideReadings', { type: 'relative-orientation', reading: { quaternion: phoneQuat(TILT) } });

    await openSong(page);
    await page.locator('.btn.play').click();
    await page.waitForFunction(() => window.fnfAR.show.ar?.state === 'placing' && window.fnfAR.world.cast.slots.length === 3, null, { timeout: 30000 });
    assert.deepEqual((await state(page)).video.slice(0, 2), [WALK.width, WALK.height]);
    // the floor is found and followed
    await page.waitForFunction(() => window.fnfAR.show.ar.walking === 'ok', null, { timeout: 20000 });
    await page.locator('#touch-layer').click({ position: { x: 195, y: 600 } });
    await page.waitForFunction(() => window.fnfAR.show.ar.state === 'placed' && window.fnfAR.show.started, null, { timeout: 10000 });
    assert.match(await page.locator('.toast').last().textContent(), /Walk around them!/);

    // watch the camera for 6 seconds (one and a half walks)
    const samples = await page.evaluate(() => new Promise((resolve) => {
      const { world, show } = window.fnfAR;
      const out = [];
      const t0 = performance.now();
      const id = setInterval(() => {
        const f = show.ar.follower;
        out.push({ t: (performance.now() - t0) / 1000, pos: world.camera.position.toArray(), root: world.cast.root.position.toArray(),
          state: f.state, inliers: f.inliers, yawFix: f.yawFix });
        if (out.length >= 60) { clearInterval(id); resolve(out); }
      }, 100);
    }));
    const ok = samples.filter((s) => s.state === 'ok').length / samples.length;
    const xs = samples.map((s) => s.pos[0]);
    const ys = samples.map((s) => s.pos[1]);
    const zs = samples.map((s) => s.pos[2]);
    const range = (a) => Math.max(...a) - Math.min(...a);
    // fit x = c + a sin(wt) + b cos(wt): the walk is a sine of 0.4 m every 4 s, started at an unknown moment
    const w = (2 * Math.PI) / WALK.seconds;
    const fit = (() => {
      const rows = samples.map((s) => [1, Math.sin(w * s.t), Math.cos(w * s.t)]);
      const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      const B = [0, 0, 0];
      rows.forEach((r, i) => { for (let a = 0; a < 3; a++) { B[a] += r[a] * xs[i]; for (let b = 0; b < 3; b++) A[a][b] += r[a] * r[b]; } });
      // 3x3 solve (Cramer)
      const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      const D = det(A);
      const c = [0, 1, 2].map((k) => det(A.map((row, i) => row.map((v, j) => (j === k ? B[i] : v)))) / D);
      const rms = Math.sqrt(rows.reduce((e, r, i) => e + (r[0] * c[0] + r[1] * c[1] + r[2] * c[2] - xs[i]) ** 2, 0) / rows.length);
      return { amplitude: Math.hypot(c[1], c[2]), rms };
    })();
    const info = `followed ${(ok * 100).toFixed(0)}%, x range ${range(xs).toFixed(3)}, amplitude ${fit.amplitude.toFixed(3)} (rms ${fit.rms.toFixed(3)}), y ${Math.min(...ys).toFixed(3)}..${Math.max(...ys).toFixed(3)}, z range ${range(zs).toFixed(3)}, yaw fix ${(samples.at(-1).yawFix * 180 / Math.PI).toFixed(2)} deg, points ${samples.at(-1).inliers}`;
    console.log(`walking: ${info}`);
    assert.ok(ok >= 0.8, `followed most of the time (${info})`);
    assert.ok(Math.abs(fit.amplitude - WALK.amplitude) < 0.1, `walks as far as the video (${info})`);
    assert.ok(fit.rms < 0.08, `in step with the video (${info})`);
    assert.ok(Math.min(...ys) > ROOM_POSE.height - 0.1 && Math.max(...ys) < ROOM_POSE.height + 0.1, `phone height kept (${info})`);
    assert.ok(range(zs) < 0.2, `no walking forward or back (${info})`);
    assert.ok(samples.every((s) => Math.abs(s.yawFix) < DEG), `no heading drift (${info})`);
    assert.ok(samples.every((s) => s.root.every((v, i) => v === samples[0].root[i])), 'the characters stay on their spot');
    if (shots) await page.screenshot({ path: path.join(shots, 'camera-7-walking.png') });

    // record: the camera picture with the characters over it, and the song
    await page.locator('#hud-rec').click();
    await page.waitForFunction(() => window.fnfAR.show.recorder?.recording);
    const rec = await page.evaluate(() => {
      const r = window.fnfAR.show.recorder;
      const gl = window.fnfAR.world.canvas;
      return { size: [r.canvas.width, r.canvas.height], gl: [gl.width, gl.height], audio: r.stream.getAudioTracks().length, label: document.getElementById('hud-rec').getAttribute('aria-label') };
    });
    assert.deepEqual(rec.size, rec.gl);
    assert.equal(rec.audio, 1, 'the song is recorded');
    assert.equal(rec.label, 'Stop recording');
    await page.waitForTimeout(2300);
    assert.match(await page.locator('#hud-rec .rec-time').textContent(), /^0:0[23]$/);
    if (shots) await page.screenshot({ path: path.join(shots, 'camera-8-recording.png') });
    // a recorded frame is the camera frame shown with it, plus the characters
    const frame = await page.evaluate(() => new Promise((resolve) => {
      const { world, show } = window.fnfAR;
      const r = show.recorder;
      const draw = world.afterRender;
      world.afterRender = () => {
        draw();
        world.afterRender = draw;
        const W = r.canvas.width;
        const H = r.canvas.height;
        const c = document.createElement('canvas');
        c.width = W; c.height = H;
        const g = c.getContext('2d');
        const v = show.ar.video;
        const s = Math.max(W / v.videoWidth, H / v.videoHeight);
        g.drawImage(v, (v.videoWidth - W / s) / 2, (v.videoHeight - H / s) / 2, W / s, H / s, 0, 0, W, H);
        const a = r.g.getImageData(0, 0, W, H).data;
        const b = g.getImageData(0, 0, W, H).data;
        let changed = 0;
        let same = 0;
        for (let i = 0; i < a.length; i += 4) {
          const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
          if (d > 60) changed++; else if (d < 12) same++;
        }
        resolve({ changed: changed / (W * H), same: same / (W * H) });
      };
    }));
    assert.ok(frame.changed > 0.01, `the characters are in the video (${JSON.stringify(frame)})`);
    assert.ok(frame.same > 0.5, `the camera picture is in the video (${JSON.stringify(frame)})`);
    await page.locator('#hud-rec').click();
    await page.waitForSelector('.modal h2:text("Your video")', { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.fnfAR.world.battle.audio.playing), false, 'the song pauses while you watch it');
    const vid = await page.evaluate(() => new Promise((resolve, reject) => {
      const v = document.querySelector('.rec-preview');
      v.muted = true;
      v.addEventListener('error', () => reject(new Error(`the video doesn't play: ${v.error?.message}`)));
      v.addEventListener('timeupdate', function onTime() {
        if (v.currentTime < 0.5) return;
        v.removeEventListener('timeupdate', onTime);
        v.pause();
        const c = document.createElement('canvas');
        c.width = v.videoWidth; c.height = v.videoHeight;
        const g = c.getContext('2d');
        g.drawImage(v, 0, 0);
        const top = g.getImageData(0, 0, c.width, Math.round(c.height * 0.06)).data;
        let sum = 0;
        for (let i = 0; i < top.length; i += 4) sum += top[i];
        resolve({ size: [v.videoWidth, v.videoHeight], top: sum / (top.length / 4) });
      });
      v.play().catch(reject);
    }));
    assert.deepEqual(vid.size, rec.size);
    assert.ok(vid.top > 120, `the room's bright wall at the top of the video (${vid.top})`);
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.modal button', { hasText: 'Download' }).click()]);
    assert.match(download.suggestedFilename(), /^fnf-ar-rap-test-[\d-]+\.(webm|mp4)$/);
    const file = path.join(tmp, download.suggestedFilename());
    await download.saveAs(file);
    assert.ok(fs.statSync(file).size > 20000, `video file ${fs.statSync(file).size} bytes`);
    if (shots) await page.screenshot({ path: path.join(shots, 'camera-9-video.png') });
    await page.locator('.modal button', { hasText: 'Done' }).click();
    assert.equal(await page.locator('.modal').count(), 0);

    await page.locator('#hud-light').click();
    await page.waitForSelector('#panel:not([hidden]) h4:text("Camera")');
    assert.match(await page.locator('#panel').textContent(), /WalkingFollowed \(\d+ floor points\)/);
    // turning following off keeps the camera where it is
    await page.locator('#panel input[aria-label="Follow my steps"]').evaluate((el) => { el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.equal(await page.evaluate(() => window.fnfAR.show.ar.walking), 'off');
    const p1 = await page.evaluate(() => window.fnfAR.world.camera.position.toArray());
    await page.waitForTimeout(800);
    assert.deepEqual(await page.evaluate(() => window.fnfAR.world.camera.position.toArray()), p1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fnf-ar-settings')).cameraTrack), false);
    await page.locator('#hud-light').click();
    await page.locator('#hud-exit').click();
    await page.waitForSelector('#home:not([hidden]) .song');
    await ctx.close();
  } finally {
    await browser2.close();
  }
}
