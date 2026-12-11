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

  // 9. exit back to the songs; everything released
  await page.locator('#hud-exit').click();
  await page.waitForSelector('#home:not([hidden]) .song');
  assert.equal(await page.evaluate(() => window.fnfAR.world.battle), null);

  // 10. the Sprite sheets tab: every sheet of the opened mods
  await page.locator('#tab-sheets').click();
  await page.waitForSelector('#sheet-grid:not([hidden]) .sheet');
  let sheetNames = await page.locator('#sheet-grid .sheet .nm').allTextContents();
  for (const n of ['rapper', 'sheetguy', 'packchar', 'pixelpal', 'animguy', 'BOYFRIEND', 'GF_assets', 'vrapper', 'crapper']) assert.ok(sheetNames.includes(n), `sheet ${n} listed`);
  assert.ok(!sheetNames.includes('noteSplashes'), 'non-character sheets are folded away');
  // thumbnails load as cards scroll into view
  await page.waitForFunction(() => [...document.querySelectorAll('#sheet-grid .sheet:not(.unsupported) .thumb')].filter((i) => i.src && i.complete).length >= 3, null, { timeout: 20000 });
  await page.waitForFunction(() => [...document.querySelectorAll('#sheet-grid .sheet')].some((c) => /Used by rapper/.test(c.textContent)));
  for (const card of await page.locator('#sheet-grid .sheet:not(.unsupported)').all()) await card.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => [...document.querySelectorAll('#sheet-grid .sheet:not(.unsupported) .thumb')].every((i) => i.src && i.complete), null, { timeout: 20000 });
  await page.locator('#sheet-grid').evaluate((g) => { g.scrollTop = 0; });
  assert.equal(await page.locator('#sheet-grid .sheet.broken').count(), 0);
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

  const real = errors.filter((e) => !/favicon|service worker|serviceWorker/i.test(e));
  assert.deepEqual(real, [], 'no errors in the page');
  console.log('preview e2e: all checks passed');
} finally {
  await browser.close();
  server.close();
}
