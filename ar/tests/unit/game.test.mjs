import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Conductor } from '../../js/game/conductor.js';
import { Performer } from '../../js/game/performer.js';
import { buildSpecials } from '../../js/game/timeline.js';
import { planCast, roleOrientation, roleFacing, createPerformer } from '../../js/game/battle.js';
import { ModLibrary } from '../../js/mods/library.js';
import { fixtureDir, vfsFromDisk } from '../helpers.mjs';

const anims = (names, frames = 4) => ({
  has: (n) => names.includes(n),
  info: (n) => (names.includes(n) ? { frames, fps: 24, loop: false } : null),
});

test('conductor with BPM changes', () => {
  const c = new Conductor(120, [{ time: 4000, bpm: 60 }]);
  assert.equal(c.beatAt(2000), 4);
  assert.equal(c.beatAt(4000), 8);
  assert.equal(c.beatAt(5000), 9);
  assert.equal(c.timeAtBeat(9), 5000);
  assert.equal(c.beatAt(-1000), -2);
  assert.equal(c.stepCrochetAt(100), 125);
});

test('performer: sing, hold timeout, idle on beats (Psych rules)', () => {
  const c = new Conductor(120);
  const p = new Performer({ anims: anims(['idle', 'singLEFT', 'singRIGHT', 'singUP', 'singDOWN']), conductor: c, style: 'retrigger', holdFactor: 1.1, singDuration: 4 });
  p.setTimeline([{ t: 1000, d: 0, len: 0, suffix: '' }, { t: 3000, d: 3, len: 500, suffix: '' }]);
  assert.equal(p.update(500).name, 'idle');
  assert.equal(p.update(1001).name, 'singLEFT');
  // hold = stepCrochet(125) * 1.1 * 4 = 550 ms after the hit; next beat after that dances
  assert.equal(p.update(1540).name, 'singLEFT');
  assert.equal(p.update(1600).name, 'idle');
  // sustain: re-hit every step (retrigger) keeps singing until the end + hold
  assert.equal(p.update(3200).name, 'singRIGHT');
  assert.equal(p.update(3200).start, 3125);
  assert.equal(p.update(3900).name, 'singRIGHT');
  assert.equal(p.update(4200).name, 'idle');
  // seeking back replays deterministically
  assert.equal(p.update(1100).name, 'singLEFT');
});

test('performer: GF dances left/right every beat, Hey! and alt suffix', () => {
  const c = new Conductor(120);
  const gf = new Performer({ anims: anims(['danceLeft', 'danceRight', 'cheer', 'singLEFT']), conductor: c, isGF: true });
  gf.setTimeline([], [{ t: 2000, kind: 'hey', duration: 600 }]);
  const a = gf.update(10).name;
  const b = gf.update(510).name;
  assert.notEqual(a, b);
  assert.ok(['danceLeft', 'danceRight'].includes(a));
  assert.equal(gf.update(2100).name, 'cheer');
  assert.ok(gf.update(2700).name.startsWith('dance'));
  const dad = new Performer({ anims: anims(['idle', 'singLEFT', 'singLEFT-alt']), conductor: c });
  dad.setTimeline([{ t: 100, d: 0, len: 0, suffix: '-alt' }, { t: 900, d: 0, len: 0, suffix: '-alt' }]);
  assert.equal(dad.update(150).name, 'singLEFT-alt');
  const noAlt = new Performer({ anims: anims(['idle', 'singLEFT']), conductor: c });
  noAlt.setTimeline([{ t: 100, d: 0, len: 0, suffix: '-alt' }]);
  assert.equal(noAlt.update(150).name, 'singLEFT');
});

test('V-Slice hold style keeps the pose for the whole sustain', () => {
  const c = new Conductor(120);
  const p = new Performer({ anims: anims(['idle', 'singUP']), conductor: c, style: 'hold', holdFactor: 1, singDuration: 8 });
  p.setTimeline([{ t: 0, d: 2, len: 2000, suffix: '' }]);
  assert.equal(p.update(1900).name, 'singUP');
  assert.equal(p.update(1900).start, 0);
  assert.equal(p.update(3200).name, 'idle');
});

test('frames advance with time and stop on the last frame', () => {
  const c = new Conductor(120);
  const p = new Performer({ anims: anims(['idle', 'singDOWN'], 3), conductor: c });
  p.setTimeline([{ t: 1000, d: 1, len: 0, suffix: '' }]);
  p.update(1000);
  assert.deepEqual(p.frameAt(1000), { name: 'singDOWN', index: 0 });
  p.update(1050);
  assert.deepEqual(p.frameAt(1050), { name: 'singDOWN', index: 1 });
  p.update(1400);
  assert.deepEqual(p.frameAt(1400), { name: 'singDOWN', index: 2 });
});

test('cast plan: roles, user picks, GF hidden when she is the opponent', async () => {
  const lib = new ModLibrary();
  await lib.addSource(vfsFromDisk(path.join(fixtureDir(), 'FNF'), 'FNF'));
  const s = (n) => lib.songs.find((x) => x.name === n);
  const tut = await lib.loadChart(s('Tutorial Test'), 'hard');
  const roles = planCast(tut);
  assert.equal(roles.find((r) => r.side === 'opponent').name, 'gf');
  assert.equal(roles.find((r) => r.side === 'gf').hidden, true);
  const rap = await lib.loadChart(s('Rap Test'), 'hard');
  const picked = planCast(rap, { player: 'dad', gf: '' });
  assert.equal(picked.find((r) => r.side === 'player').name, 'dad');
  assert.equal(picked.find((r) => r.side === 'gf').hidden, true);
  // rivals face each other; player characters are flipped like in the engines
  assert.equal(roleFacing({ side: 'opponent' }), 1);
  assert.equal(roleFacing({ side: 'player' }), -1);
  assert.deepEqual(roleOrientation({ flipX: true, engine: 'builtin', name: 'bf' }, { side: 'player' }, 'psych'), { flipX: false, swapLR: false });
  assert.deepEqual(roleOrientation({ flipX: false, engine: 'codename', isPlayerData: false, name: 'x' }, { side: 'player' }, 'codename'), { flipX: true, swapLR: true });
});

test('battle performers follow the chart lanes', async () => {
  const lib = new ModLibrary();
  await lib.addSource(vfsFromDisk(path.join(fixtureDir(), 'FNF'), 'FNF'));
  const rap = lib.songs.find((x) => x.name === 'Rap Test');
  const chart = await lib.loadChart(rap, 'hard');
  const conductor = new Conductor(chart.bpm, chart.bpmChanges);
  const { specials } = buildSpecials(chart);
  const battle = { chart, conductor, specials };
  const clips = new Map(['idle', 'singLEFT', 'singDOWN', 'singUP', 'singRIGHT', 'hey'].map((n) => [n, { name: n, frames: [0, 1, 2], fps: 24, loop: false }]));
  const assets = { clips, def: { name: 'bf', engine: 'builtin', flipX: true, singDuration: 4 } };
  const roles = planCast(chart);
  const player = createPerformer(battle, roles.find((r) => r.side === 'player'), assets, 'psych');
  assert.equal(player.update(4010).name, 'singLEFT'); // beat 8
  assert.equal(player.update(6510).name, 'hey');      // Hey! note at beat 13
  assert.equal(player.update(9010).name, 'hey');      // Play Animation event at beat 18
  const opp = createPerformer(battle, roles.find((r) => r.side === 'opponent'), assets, 'psych');
  assert.equal(opp.update(10).name, 'singLEFT');
  assert.equal(opp.update(4600).name, 'idle');  // last note at beat 7 + hold time
});
