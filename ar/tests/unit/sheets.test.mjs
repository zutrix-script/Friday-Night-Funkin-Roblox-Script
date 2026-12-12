import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ModLibrary } from '../../js/mods/library.js';
import { sheetRef, charRef, parseRef } from '../../js/mods/sheets.js';
import { parseSparrow, parsePacker } from '../../js/assets/atlas.js';
import { guessAnimations, buildClips } from '../../js/assets/animations.js';
import { planCast } from '../../js/game/battle.js';
import { fixtureDir, vfsFromDisk } from '../helpers.mjs';

async function openLibrary() {
  const lib = new ModLibrary();
  const summary = await lib.addSource(vfsFromDisk(path.join(fixtureDir(), 'FNF'), 'FNF'));
  return { lib, summary };
}
const modNamed = (lib, n) => lib.mods.find((m) => m.name === n);

test('every sprite sheet of a mod is listed, characters first', async () => {
  const { lib, summary } = await openLibrary();
  const test = lib.sheets(modNamed(lib, 'Test Mod'));
  assert.deepEqual(test.map((s) => [s.rel, s.format, s.character]), [
    ['characters/atlasdude', 'animate', true],
    ['characters/rapper', 'sparrow', true],
    ['characters/sheetguy', 'sparrow', true],
    ['noteSplashes', 'sparrow', false],
  ]);
  const pack = modNamed(lib, 'Char Pack');
  assert.equal(pack.songCount, 0, 'a character pack has no songs');
  assert.deepEqual(lib.sheets(pack).map((s) => [s.name, s.format]), [['animguy', 'animate'], ['packchar', 'sparrow'], ['pixelpal', 'packer']]);
  const base = lib.sheets(modNamed(lib, 'Base Game')).map((s) => s.name).sort();
  assert.deepEqual(base, ['BOYFRIEND', 'DADDY_DEAREST', 'GF_assets']);
  assert.equal(summary.sheets, lib.sheetCount);
  assert.ok(summary.characterSheets >= 8);
  assert.equal(lib.empty, false);
});

test('sheets know which character files use them', async () => {
  const { lib } = await openLibrary();
  const m = modNamed(lib, 'Test Mod');
  await lib.sheetUsers(m);
  const by = Object.fromEntries(lib.sheets(m).map((s) => [s.name, s.usedBy]));
  assert.deepEqual(by.rapper, ['rapper']);
  assert.deepEqual(by.sheetguy, []);
  const v = modNamed(lib, 'VSlice Mod');
  await lib.sheetUsers(v);
  assert.deepEqual(lib.sheets(v).find((s) => s.name === 'vrapper').usedBy, ['vrapper']);
});

test('a bare sheet becomes a character with animations matched by name', async () => {
  const { lib } = await openLibrary();
  const m = modNamed(lib, 'Test Mod');
  const sheet = lib.sheets(m).find((s) => s.name === 'sheetguy');
  const ref = sheetRef(sheet);
  assert.deepEqual(parseRef(ref), { kind: 'sheet', modId: m.id, value: 'characters/sheetguy' });
  assert.equal(lib.refLabel(ref), 'sheetguy');
  const { mod, def } = await lib.resolveRef(modNamed(lib, 'VSlice Mod'), ref);
  assert.equal(mod, m, 'loaded from the mod the sheet is in');
  assert.equal(def.autoMap, true);
  assert.deepEqual(def.imagePaths, ['images/characters/sheetguy']);
  const frames = parseSparrow(await m.vfs.text(sheet.atlas)).frames;
  const anims = guessAnimations(frames);
  const prefix = Object.fromEntries(anims.map((a) => [a.name, a.prefix]));
  assert.equal(prefix.idle, 'SheetGuy idle dance');
  assert.equal(prefix.singLEFT, 'SheetGuy NOTE LEFT', 'not the miss animation');
  const { clips } = buildClips({ animations: anims }, frames);
  assert.equal(clips.get('singLEFT').frames.length, 3);
  assert.equal(clips.get('idle').frames.length, 6);

  const pal = lib.sheets(modNamed(lib, 'Char Pack')).find((s) => s.name === 'pixelpal');
  const pf = parsePacker(await pal.mod.vfs.text(pal.atlas)).frames;
  assert.equal(pf.length, 8);
  assert.equal(guessAnimations(pf).find((a) => a.name === 'idle').prefix, 'idle');
});

test('characters of other mods and Animate atlases resolve (or fail) clearly', async () => {
  const { lib } = await openLibrary();
  const v = modNamed(lib, 'VSlice Mod');
  const t = modNamed(lib, 'Test Mod');
  const { mod, def } = await lib.resolveRef(t, charRef(v, 'vrapper'));
  assert.equal(mod, v);
  assert.equal(def.engine, 'vslice');
  const plain = await lib.resolveRef(t, 'rapper');
  assert.equal(plain.mod, t);
  const anim = lib.sheets(modNamed(lib, 'Char Pack')).find((s) => s.name === 'animguy');
  const atlas = await lib.resolveRef(t, sheetRef(anim));
  assert.equal(atlas.def.autoMap, true);
  assert.deepEqual(atlas.def.imagePaths, ['images/characters/animguy']);
  await assert.rejects(lib.resolveRef(t, 'sheet:m999:characters/x'), /no longer open/);
  assert.deepEqual(lib.ownCharacters(t), ['atlasdude', 'rapper']);
});

test('a sheet picked for a role replaces the chart character', async () => {
  const { lib } = await openLibrary();
  const song = lib.songs.find((s) => s.name === 'Rap Test');
  const chart = await lib.loadChart(song, 'hard');
  const sheet = lib.sheets(modNamed(lib, 'Char Pack')).find((s) => s.name === 'packchar');
  const roles = planCast(chart, { opponent: sheetRef(sheet) });
  const opp = roles.find((r) => r.side === 'opponent');
  assert.equal(opp.name, sheetRef(sheet));
  assert.equal(opp.chartName, 'rapper');
});
