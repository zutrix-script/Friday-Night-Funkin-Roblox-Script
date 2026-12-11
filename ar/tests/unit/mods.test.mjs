import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ModLibrary } from '../../js/mods/library.js';
import { LoadError } from '../../js/mods/model.js';
import { parseSparrow } from '../../js/assets/atlas.js';
import { buildClips, Rig } from '../../js/assets/animations.js';
import { fixtureDir, vfsFromDisk } from '../helpers.mjs';

async function openLibrary() {
  const lib = new ModLibrary();
  const summary = await lib.addSource(vfsFromDisk(path.join(fixtureDir(), 'FNF'), 'FNF'));
  return { lib, summary };
}
const song = (lib, name) => lib.songs.find((s) => s.name === name);

test('scanner finds the base game and every mod with its engine', async () => {
  const { lib, summary } = await openLibrary();
  const byName = Object.fromEntries(lib.mods.map((m) => [m.name, m]));
  assert.ok(byName['Base Game']?.isBase);
  assert.equal(byName['Test Mod'].engine, 'psych');
  assert.equal(byName['VSlice Mod'].engine, 'vslice');
  assert.equal(byName['Codename Mod'].engine, 'codename');
  assert.deepEqual(lib.songs.map((s) => s.name).sort(), ['Code Duel', 'Pixel Clash', 'Rap Test', 'Tutorial Test']);
  assert.equal(summary.songs, 4);
  const rap = song(lib, 'Rap Test');
  assert.equal(rap.week, 'Test Week');
  assert.equal(rap.icon, 'rapper');
  assert.deepEqual(rap.difficulties.map((d) => d.id).sort(), ['easy', 'hard', 'normal']);
  assert.deepEqual(song(lib, 'Pixel Clash').difficulties.map((d) => d.id), ['easy', 'normal', 'hard']);
});

test('song metadata (characters, BPM) is read lazily', async () => {
  const { lib } = await openLibrary();
  for (const s of lib.songs) await lib.ensureMeta(s);
  assert.deepEqual(song(lib, 'Rap Test').characters, { player: 'bf', opponent: 'rapper', gf: 'gf', extras: [] });
  assert.equal(song(lib, 'Pixel Clash').characters.opponent, 'vrapper');
  assert.equal(song(lib, 'Code Duel').characters.opponent, 'crapper');
  assert.equal(song(lib, 'Rap Test').bpm, 120);
});

test('Psych chart: lanes, sustains, alt and Hey! notes, events', async () => {
  const { lib } = await openLibrary();
  const c = await lib.loadChart(song(lib, 'Rap Test'), 'hard');
  const lane = (id) => c.lanes.find((l) => l.id === id);
  assert.equal(lane('opponent').notes.length, 12);
  assert.equal(lane('player').notes.length, 12);
  assert.equal(lane('gf').notes.length, 0);
  const first = lane('opponent').notes[0];
  assert.deepEqual([first.t, first.d], [0, 0]);
  const held = lane('opponent').notes.find((n) => n.t === 1500);
  assert.equal(held.len, 500); // 4 steps at 120 BPM
  assert.equal(lane('opponent').notes.find((n) => n.t === 2500).suffix, '-alt');
  assert.ok(lane('player').notes.find((n) => n.t === 6500).hey);
  const names = c.events.map((e) => e.name).sort();
  assert.deepEqual(names, ['Alt Idle Animation', 'Hey!', 'Play Animation']);
  assert.equal(c.sustainStyle, 'retrigger');
});

test('V-Slice and Codename charts', async () => {
  const { lib } = await openLibrary();
  const v = await lib.loadChart(song(lib, 'Pixel Clash'), 'hard');
  assert.equal(v.lanes.find((l) => l.id === 'player').notes.length, 12);
  assert.equal(v.lanes.find((l) => l.id === 'opponent').notes.length, 12);
  assert.equal(v.sustainStyle, 'hold');
  assert.equal(v.events[0].name, 'Play Animation');
  const c = await lib.loadChart(song(lib, 'Code Duel'), 'hard');
  assert.deepEqual(c.lanes.map((l) => [l.id, l.characters[0], l.notes.length]), [['opponent', 'crapper', 12], ['player', 'bf', 12], ['gf', 'gf', 0]]);
});

test('music files are found for every engine', async () => {
  const { lib } = await openLibrary();
  for (const s of lib.songs) await lib.ensureMeta(s);
  const files = async (name) => {
    const s = song(lib, name);
    const chart = await lib.loadChart(s, s.difficulties[s.difficulties.length - 1].id);
    return lib.findAudio(s, chart, {});
  };
  const rap = await files('Rap Test');
  assert.match(rap.inst, /Test Mod\/songs\/rap-test\/Inst\.ogg$/);
  assert.deepEqual(rap.vocals.map((v) => v.lane), ['all']);
  const pix = await files('Pixel Clash');
  assert.deepEqual(pix.vocals.map((v) => [v.lane, v.path.split('/').pop()]).sort(), [['opponent', 'Voices-vrapper.ogg'], ['player', 'Voices-bf.ogg']]);
  const cd = await files('Code Duel');
  assert.match(cd.inst, /code-duel\/song\/Inst\.ogg$/);
  const tut = await files('Tutorial Test');
  assert.match(tut.inst, /assets\/songs\/tutorial-test\/Inst\.ogg$/);
});

test('characters resolve from each format, with built-in fallbacks', async () => {
  const { lib } = await openLibrary();
  const mod = (n) => lib.mods.find((m) => m.name === n);
  const rapper = await lib.resolveCharacter(mod('Test Mod'), 'rapper');
  assert.equal(rapper.engine, 'psych');
  assert.equal(rapper.animations.find((a) => a.name === 'singLEFT').offset[0], 10);
  const bf = await lib.resolveCharacter(mod('Test Mod'), 'bf');
  assert.equal(bf.engine, 'builtin');
  assert.equal(bf.flipX, true);
  const vr = await lib.resolveCharacter(mod('VSlice Mod'), 'vrapper');
  assert.equal(vr.engine, 'vslice');
  assert.equal(vr.singDuration, 8);
  const cr = await lib.resolveCharacter(mod('Codename Mod'), 'crapper');
  assert.equal(cr.engine, 'codename');
  assert.equal(cr.isPlayerData, false);
  await assert.rejects(lib.resolveCharacter(mod('Test Mod'), 'nobody-here'), LoadError);
  assert.ok(lib.listCharacters(mod('Test Mod')).includes('rapper'));
});

test('sprite atlas + animation clips, Flixel offsets', async () => {
  const { lib } = await openLibrary();
  const m = lib.mods.find((x) => x.name === 'Test Mod');
  const def = await lib.resolveCharacter(m, 'rapper');
  const xml = await m.vfs.text(m.resolver.fileExt('images/characters/rapper', ['xml']));
  const { frames } = parseSparrow(xml, 0);
  assert.equal(frames.length, 23);
  const { clips, missing } = buildClips(def, frames);
  assert.deepEqual(missing, []);
  assert.equal(clips.get('idle').frames.length, 8);
  assert.equal(clips.get('singLEFT-alt').frames.length, 3);
  const rig = new Rig(def, frames, clips, false);
  const idle = rig.quad(clips.get('idle'), clips.get('idle').frames[0]);
  const left = rig.quad(clips.get('singLEFT'), clips.get('singLEFT').frames[0]);
  // the trimmed content sits where frameX/frameY say, minus the anim offset
  assert.equal(idle.x0, 47);
  assert.equal(left.x0 - (frames[clips.get('singLEFT').frames[0]].ox), -10);
});
