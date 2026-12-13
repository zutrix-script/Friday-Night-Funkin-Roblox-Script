// End to end in Chromium: open the app, load the generated FNF zip, pick a
// song, press PLAY (3D view, since headless Chromium has no AR) and check
// that the music plays and the characters animate in time with the chart.
//
//   node tests/e2e/preview.e2e.mjs [screenshot-dir]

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

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '../..');
const shots = process.argv[2] || null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const { server, url } = await serve(appRoot);
const browser = await playwright.chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

try {
  await page.goto(url);
  // 1. opens on song selection, nothing playing, camera not started
  await page.waitForSelector('#connect:not([hidden])');
  assert.equal(await page.locator('#view-ui').isHidden(), true);
  if (shots) await page.screenshot({ path: path.join(shots, '1-connect.png') });

  // 2. open the zip
  await page.setInputFiles('#inp-zip', path.join(fixtureDir(), 'FNF.zip'));
  await page.waitForSelector('#library:not([hidden]) .song');
  const names = await page.locator('.song .name').allTextContents();
  assert.deepEqual([...names].sort(), ['Code Duel', 'Pixel Clash', 'Rap Test', 'Tutorial Test']);
  const chips = await page.locator('.chip').allTextContents();
  assert.ok(chips.some((c) => c.startsWith('Test Mod')));

  // 3. select a song: details with characters
  await page.locator('.song', { hasText: 'Rap Test' }).click();
  await page.waitForSelector('.castcard select');
  const cast = await page.locator('.castcard select').evaluateAll((s) => s.map((x) => x.value));
  assert.deepEqual(cast, ['rapper', 'bf', 'gf']);
  await page.waitForFunction(() => document.querySelectorAll('.hicon[style*="blob:"]').length >= 3);
  if (shots) await page.screenshot({ path: path.join(shots, '2-songs.png') });

  // 4. play in the 3D view
  assert.equal(await page.locator('.modes button', { hasText: '3D view' }).getAttribute('aria-pressed'), 'true');
  await page.locator('.btn.play').click();
  await page.waitForFunction(() => window.fnfAR.show.battle && window.fnfAR.show.started, null, { timeout: 30000 });
  assert.equal(await page.locator('#hud-loading').isHidden(), true);
  const info = await page.evaluate(() => {
    const w = window.fnfAR.world;
    return {
      slots: w.cast.slots.map((s) => ({ id: s.id, hidden: s.hidden, names: [...s.entries.keys()] })),
      playing: w.battle.audio.playing,
      vocals: w.battle.audio.vocals.length,
      warnings: w.battle.warnings,
      normalMaps: [...w.textures.values()].every((t) => t.every((x) => x.normal)),
    };
  });
  assert.deepEqual(info.slots.map((s) => s.id), ['opponent', 'player', 'gf']);
  assert.equal(info.playing, true);
  assert.equal(info.vocals, 1);
  assert.equal(info.normalMaps, true);

  // 5. countdown then the opponent sings the first note (beat 0)
  const poseAt = (ms) => page.waitForFunction((t) => window.fnfAR.world.songTime() >= t, ms, { timeout: 20000 }).then(() => page.evaluate(() => {
    const w = window.fnfAR.world;
    return Object.fromEntries(w.cast.slots.map((s) => [s.id, s.active.actor.lastKey.split('|')[0]]));
  }));
  const p0 = await poseAt(-1500);
  assert.equal(p0.opponent, 'idle');
  if (shots) await page.screenshot({ path: path.join(shots, '3-countdown.png') });
  const p1 = await poseAt(60);
  assert.equal(p1.opponent, 'singLEFT');
  assert.match(p1.gf, /^dance(Left|Right)$/);
  const p2 = await poseAt(4060); // player's first note
  assert.equal(p2.player, 'singLEFT');
  if (shots) await page.screenshot({ path: path.join(shots, '4-battle.png') });

  // 6. audio clock and visuals agree
  const drift = await page.evaluate(() => {
    const a = window.fnfAR.world.battle.audio;
    return Math.abs(a.position - (a.heardAudioMs() + a.chartOffset - a.userOffset));
  });
  assert.ok(drift < 45, `animation clock drifts ${drift} ms from the audio`);

  // 7. pause, seek, resume, restart
  await page.locator('#hud-play').click();
  assert.equal(await page.evaluate(() => window.fnfAR.world.battle.audio.playing), false);
  await page.evaluate(() => window.fnfAR.show.seekTo(9010));
  const p3 = await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(window.fnfAR.world.cast.slots.find((s) => s.id === 'player').active.actor.lastKey)))));
  assert.match(p3, /^hey\|/); // "Play Animation" event at beat 18
  await page.locator('#hud-play').click();
  assert.equal(await page.evaluate(() => window.fnfAR.world.battle.audio.playing), true);

  // 8. panels
  await page.locator('#hud-light').click();
  await page.waitForSelector('#panel:not([hidden]) h3');
  if (shots) await page.screenshot({ path: path.join(shots, '5-light-panel.png') });
  await page.locator('#hud-cast').click();
  await page.waitForSelector('#panel .castrow');
  assert.equal(await page.locator('#panel .castrow').count(), 3);

  await page.locator('#hud-cast').click(); // close the panel

  // 9. record until the song ends: the recording stops by itself and is offered
  await page.locator('#hud-rec').click();
  await page.waitForFunction(() => window.fnfAR.show.recorder?.recording);
  const rec = await page.evaluate(() => {
    const r = window.fnfAR.show.recorder;
    const gl = window.fnfAR.world.canvas;
    return { size: [r.canvas.width, r.canvas.height], gl: [gl.width, gl.height], audio: r.stream.getAudioTracks().length };
  });
  assert.deepEqual(rec.size, rec.gl.map((v) => 2 * Math.round(v / 2)));
  assert.equal(rec.audio, 1, 'the song is recorded');
  await page.waitForTimeout(800);
  await page.evaluate(() => window.fnfAR.show.seekTo(window.fnfAR.show.battle.end - 1500));
  await page.waitForSelector('.modal h2:text("Your video")', { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.fnfAR.show.recorder.recording), false);
  assert.equal(await page.locator('#hud-rec').getAttribute('aria-label'), 'Record');
  // the video plays, at the screen's size, over the 3D view's backdrop (not black)
  const vid = await page.evaluate(() => new Promise((resolve, reject) => {
    const v = document.querySelector('.rec-preview');
    v.muted = true;
    const grab = () => {
      const c = document.createElement('canvas');
      c.width = v.videoWidth; c.height = v.videoHeight;
      const g = c.getContext('2d');
      g.drawImage(v, 0, 0);
      resolve({ size: [v.videoWidth, v.videoHeight], corner: [...g.getImageData(4, 4, 1, 1).data].slice(0, 3) });
    };
    v.addEventListener('error', () => reject(new Error(`the video doesn't play: ${v.error?.message}`)));
    v.addEventListener('timeupdate', function onTime() { if (v.currentTime > 0.3) { v.removeEventListener('timeupdate', onTime); v.pause(); grab(); } });
    v.play().catch(reject);
  }));
  assert.deepEqual(vid.size, rec.size);
  assert.ok(vid.corner.every((c) => c > 35 && c < 110), `the backdrop's gray (${vid.corner})`);
  if (shots) await page.screenshot({ path: path.join(shots, '6-recording.png') });
  await page.locator('.modal button', { hasText: 'Done' }).click();
  assert.equal(await page.locator('.modal').count(), 0);

  // 10. exit back to the songs; everything released
  await page.locator('#hud-exit').click();
  await page.waitForSelector('#home:not([hidden]) .song');
  assert.equal(await page.evaluate(() => window.fnfAR.world.battle), null);

  // 10. the Sprite sheets tab: every sheet of the opened mods
  await page.locator('#tab-sheets').click();
  await page.waitForSelector('#sheet-grid:not([hidden]) .sheet');
  let sheetNames = await page.locator('#sheet-grid .sheet .nm').allTextContents();
  for (const n of ['rapper', 'sheetguy', 'packchar', 'pixelpal', 'animguy', 'atlasdude', 'vatlas', 'BOYFRIEND', 'GF_assets', 'vrapper', 'crapper']) assert.ok(sheetNames.includes(n), `sheet ${n} listed`);
  assert.ok(!sheetNames.includes('noteSplashes'), 'non-character sheets are folded away');
  // thumbnails load as cards scroll into view
  await page.waitForFunction(() => [...document.querySelectorAll('#sheet-grid .sheet .thumb')].filter((i) => i.src && i.complete).length >= 3, null, { timeout: 20000 });
  await page.waitForFunction(() => [...document.querySelectorAll('#sheet-grid .sheet')].some((c) => /Used by rapper/.test(c.textContent)));
  for (const card of await page.locator('#sheet-grid .sheet').all()) await card.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => [...document.querySelectorAll('#sheet-grid .sheet .thumb')].every((i) => i.src && i.complete), null, { timeout: 20000 });
  await page.locator('#sheet-grid').evaluate((g) => { g.scrollTop = 0; });
  assert.equal(await page.locator('#sheet-grid .sheet.broken').count(), 0);
  assert.equal(await page.locator('#sheet-grid .sheet.atlas').count(), 3, 'Animate atlases are listed with thumbnails');
  if (shots) await page.screenshot({ path: path.join(shots, '7-sheets.png') });
  await page.locator('.sheet-more button').click();
  await page.waitForFunction(() => [...document.querySelectorAll('#sheet-grid .sheet .nm')].some((n) => n.textContent === 'noteSplashes'));

  // the viewer plays the sheet's animations
  await page.locator('#sheet-grid .sheet', { hasText: 'sheetguy' }).click();
  await page.waitForSelector('#details .sv-anims .chip');
  const anims = await page.locator('#details .sv-anims .chip').evaluateAll((els) => els.map((e) => [e.firstChild.textContent, +e.querySelector('b').textContent]));
  const am = Object.fromEntries(anims);
  assert.equal(am.idle, 6);
  assert.equal(am.singLEFT, 3, 'sing left without the miss frames');
  assert.equal(am['SheetGuy NOTE LEFT MISS'], 2, 'the other animations are listed too');
  await page.locator('#details .sv-anims .chip', { hasText: 'singLEFT' }).click();
  await page.waitForTimeout(200);
  const drawn = await page.evaluate(() => {
    const c = document.querySelector('.sv-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 200) n++;
    return n;
  });
  assert.ok(drawn > 2000, `the animation is drawn (${drawn} px)`);
  if (shots) await page.screenshot({ path: path.join(shots, '8-sheet-viewer.png') });

  // a sheet from a character pack (no character file) goes into a song
  await page.locator('#sheet-grid .sheet', { hasText: 'packchar' }).click();
  await page.waitForSelector('#details .sv-anims .chip');
  await page.locator('.sv-use .btn', { hasText: 'As opponent' }).click();
  await page.waitForSelector('#song-list:not([hidden]) .song.sel');
  const oppPick = await page.locator('.castcard select').first().inputValue();
  assert.match(oppPick, /^sheet:m\d+:characters\/packchar$/);
  await page.locator('.btn.play').click();
  await page.waitForFunction(() => window.fnfAR.show.started, null, { timeout: 30000 });
  const opp = await page.evaluate(() => {
    const s = window.fnfAR.world.cast.slots.find((x) => x.id === 'opponent');
    return { name: s.active.actor.assets.def.name, hidden: s.hidden, auto: s.active.actor.assets.def.autoMap };
  });
  assert.deepEqual(opp, { name: 'packchar', hidden: false, auto: true });
  const pk = await poseAt(60);
  assert.equal(pk.opponent, 'singLEFT');
  if (shots) await page.screenshot({ path: path.join(shots, '9-sheet-in-song.png') });
  await page.locator('#hud-exit').click();
  await page.waitForSelector('#home:not([hidden]) .song');

  // an Adobe Animate atlas: composited frames in the viewer, a remembered
  // size, then into a song at that size
  const setRange = (loc, v) => loc.evaluate((el, x) => { el.value = String(x); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  await page.locator('#tab-sheets').click();
  await page.locator('#sheet-grid .sheet', { hasText: 'animguy' }).click();
  await page.waitForSelector('#details .sv-anims .chip');
  const aa = Object.fromEntries(await page.locator('#details .sv-anims .chip').evaluateAll((els) => els.map((e) => [e.firstChild.textContent, +e.querySelector('b').textContent])));
  assert.deepEqual([aa.idle, aa.singLEFT, aa.singUP, aa.hey, aa.singLEFTmiss], [6, 4, 4, 3, 2], JSON.stringify(aa));
  assert.match(await page.locator('#details .facts').textContent(), /Frame labels\s*7.*Symbols\s*4/);
  await page.locator('#details .sv-anims .chip', { hasText: /^singLEFT4$/ }).click();
  await page.waitForTimeout(200);
  const atlasDrawn = await page.evaluate(() => {
    const c = document.querySelector('.sv-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 200) n++;
    return n;
  });
  assert.ok(atlasDrawn > 2000, `the atlas animation is drawn (${atlasDrawn} px)`);
  const heightBefore = await page.locator('.sv-height b').textContent();
  await setRange(page.locator('.sv-size input[type=range]'), Math.log2(1.5));
  assert.equal(await page.locator('.sv-size .sz-val').textContent(), '1.5×');
  const heightAfter = await page.locator('.sv-height b').textContent();
  assert.ok(Math.abs(parseFloat(heightAfter) - parseFloat(heightBefore) * 1.5) < 0.02, `${heightBefore} -> ${heightAfter}`);
  assert.equal(await page.evaluate(() => window.fnfAR.sizes.get('char pack|sheet|characters/animguy')), 1.5);
  if (shots) await page.screenshot({ path: path.join(shots, '10-atlas-viewer.png') });
  await page.locator('.sv-use .btn', { hasText: 'As opponent' }).click();
  await page.waitForSelector('#song-list:not([hidden]) .song.sel');
  assert.equal(await page.locator('.castcard').first().locator('.sz-val').textContent(), '1.5×', 'the song panel shows the same size');
  await page.locator('.btn.play').click();
  await page.waitForFunction(() => window.fnfAR.show.started, null, { timeout: 30000 });
  const ao = await page.evaluate(() => {
    const s = window.fnfAR.world.cast.slots.find((x) => x.id === 'opponent');
    const d = s.active.actor.assets.def;
    return { name: d.name, aligned: d.aligned, labels: d.atlasInfo.labels.length, scale: s.user.scale, group: s.group.scale.x, warnings: window.fnfAR.world.battle.warnings };
  });
  assert.deepEqual([ao.name, ao.aligned, ao.labels, ao.scale, ao.group], ['animguy', true, 7, 1.5, 1.5], JSON.stringify(ao));
  const ap = await poseAt(60);
  assert.equal(ap.opponent, 'singLEFT');
  if (shots) await page.screenshot({ path: path.join(shots, '11-atlas-in-song.png') });
  // the in-game size slider changes the same remembered size
  await page.locator('#hud-cast').click();
  await page.waitForSelector('#panel .castrow .sizectl');
  await setRange(page.locator('#panel .castrow').first().locator('input[type=range]'), Math.log2(0.8));
  assert.equal(await page.evaluate(() => window.fnfAR.world.cast.slots.find((x) => x.id === 'opponent').group.scale.x), 0.8);
  assert.equal(await page.evaluate(() => window.fnfAR.sizes.get('char pack|sheet|characters/animguy')), 0.8);
  await page.locator('#panel button', { hasText: 'Reset positions' }).click();
  assert.equal(await page.evaluate(() => window.fnfAR.world.cast.slots.find((x) => x.id === 'opponent').user.scale), 0.8, 'reset positions keeps sizes');
  await page.locator('#hud-exit').click();
  await page.waitForSelector('#home:not([hidden]) .song');
  assert.equal(await page.locator('.castcard').first().locator('.sz-val').textContent(), '0.8×');
  await page.locator('.castcard').first().locator('.sz-reset').click();
  assert.equal(await page.evaluate(() => window.fnfAR.sizes.get('char pack|sheet|characters/animguy')), 1);

  // a Psych character drawn from an atlas by symbol name, as the player
  await page.locator('.song', { hasText: 'Rap Test' }).click();
  await page.locator('.castcard select').nth(1).selectOption('atlasdude');
  await page.locator('.btn.play').click();
  await page.waitForFunction(() => window.fnfAR.show.started, null, { timeout: 30000 });
  const ad = await page.evaluate(() => {
    const a = window.fnfAR.world.cast.slots.find((x) => x.id === 'player').active.actor.assets;
    return { name: a.def.name, labels: a.def.atlasInfo.labels.length, clips: Object.fromEntries([...a.clips].map(([k, c]) => [k, c.frames.length])), warnings: a.warnings };
  });
  assert.equal(ad.name, 'atlasdude');
  assert.equal(ad.labels, 0);
  assert.deepEqual(ad.clips, { idle: 6, singLEFT: 4, singDOWN: 4, singUP: 4, singRIGHT: 4, hey: 3 }, JSON.stringify(ad));
  assert.deepEqual(ad.warnings, []);
  const dp = await poseAt(4060);
  assert.equal(dp.player, 'singLEFT');
  await page.locator('#hud-exit').click();
  await page.waitForSelector('#home:not([hidden]) .song');
  await page.locator('.castcard select').nth(1).selectOption({ index: 0 });

  // 11. a V-Slice and a Codename song also play
  for (const name of ['Pixel Clash', 'Code Duel', 'Tutorial Test']) {
    await page.locator('.song', { hasText: name }).click();
    await page.waitForSelector('.castcard select');
    await page.locator('.btn.play').click();
    await page.waitForFunction(() => window.fnfAR.show.started, null, { timeout: 30000 });
    const r = await page.evaluate(() => ({ slots: window.fnfAR.world.cast.slots.map((s) => [s.id, s.hidden, s.active?.name]), playing: window.fnfAR.world.battle.audio.playing, warnings: window.fnfAR.world.battle.warnings }));
    assert.equal(r.playing, true, name);
    if (name === 'Tutorial Test') assert.deepEqual(r.slots.find((s) => s[0] === 'gf')[1], true);
    if (name === 'Pixel Clash') assert.equal(r.slots.find((s) => s[0] === 'opponent')[2], 'vrapper');
    if (name === 'Code Duel') assert.equal(r.slots.find((s) => s[0] === 'opponent')[2], 'crapper');
    await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: path.join(shots, `6-${name.replace(/\s/g, '-').toLowerCase()}.png`) });
    await page.locator('#hud-exit').click();
    await page.waitForSelector('#home:not([hidden]) .song');
  }

  // a V-Slice character drawn from an atlas with full key names
  await page.locator('.song', { hasText: 'Pixel Clash' }).click();
  await page.locator('.castcard select').first().selectOption('vatlas');
  await page.locator('.btn.play').click();
  await page.waitForFunction(() => window.fnfAR.show.started, null, { timeout: 30000 });
  const va = await page.evaluate(() => {
    const a = window.fnfAR.world.cast.slots.find((x) => x.id === 'opponent').active.actor.assets;
    return { name: a.def.name, renderType: a.def.renderType, up: a.clips.get('singUP').frames.length, miss: a.clips.get('singLEFTmiss').frames.length, warnings: a.warnings };
  });
  assert.deepEqual(va, { name: 'vatlas', renderType: 'animate', up: 2, miss: 2, warnings: [] });
  await page.waitForTimeout(300);
  if (shots) await page.screenshot({ path: path.join(shots, '12-vslice-atlas.png') });
  await page.locator('#hud-exit').click();
  await page.waitForSelector('#home:not([hidden]) .song');

  const real = errors.filter((e) => !/favicon|service worker|serviceWorker/i.test(e));
  assert.deepEqual(real, [], 'no errors in the page');
  console.log('preview e2e: all checks passed');
} finally {
  await browser.close();
  server.close();
}
