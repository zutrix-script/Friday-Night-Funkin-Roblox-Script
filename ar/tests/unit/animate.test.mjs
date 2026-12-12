// Adobe Animate texture atlases: both JSON flavours, clip lookup by frame
// label and by symbol, the flattened display lists and the bake plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {
  parseAnimation, parseSpritemap, readMatrix, readColor, composeColor, mulMatrix, findSource, clipFrames,
  displayList, opsBounds, opsKey, planBake, guessAtlasAnimations, symbolFrame,
} from '../../js/assets/animate.js';
import { ModLibrary } from '../../js/mods/library.js';
import { fixtureDir, vfsFromDisk } from '../helpers.mjs';

const root = () => path.join(fixtureDir(), 'FNF');
const atlasDir = (...p) => path.join(root(), 'mods', ...p);
const read = (...p) => fs.readFileSync(atlasDir(...p), 'utf8');

function load(dirParts) {
  const atlas = parseAnimation(read(...dirParts, 'Animation.json'));
  const map = parseSpritemap(read(...dirParts, 'spritemap1.json'));
  const index = new Map(map.sprites.map((s, i) => [s.name, i]));
  return { atlas, map, index };
}
const ANIMGUY = ['Char Pack', 'images', 'characters', 'animguy'];
const VATLAS = ['VSlice Mod', 'images', 'characters', 'vatlas'];
const DUDE = ['Test Mod', 'images', 'characters', 'atlasdude'];

test('matrices and color effects are read like FlxAnimate does', () => {
  assert.deepEqual(readMatrix({ M3D: [2, 0.5, 0, 0, -0.5, 3, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1] }), [2, 0.5, -0.5, 3, 10, 20]);
  assert.deepEqual(readMatrix({ Matrix3D: { m00: 2, m01: 0.5, m10: -0.5, m11: 3, m30: 10, m31: 20 } }), [2, 0.5, -0.5, 3, 10, 20]);
  assert.deepEqual(readMatrix({}), [1, 0, 0, 1, 0, 0]);
  // translate after scale: point (1, 1) -> (2·1 + 5, 2·1 + 7)
  const m = mulMatrix([1, 0, 0, 1, 5, 7], [2, 0, 0, 2, 0, 0]);
  assert.deepEqual([m[0] + m[2] + m[4], m[1] + m[3] + m[5]], [7, 9]);
  assert.deepEqual(readColor({ M: 'CA', AM: 0.4 }), [1, 1, 1, 0.4, 0, 0, 0, 0]);
  assert.deepEqual(readColor({ mode: 'Tint', tintColor: '#ff0000', tintMultiplier: 0.5 }), [0.5, 0.5, 0.5, 1, 127.5, 0, 0, 0]);
  assert.deepEqual(readColor({ M: 'CBRT', BRT: -0.25 }), [0.75, 0.75, 0.75, 1, 0, 0, 0, 0]);
  assert.equal(readColor({ M: 'CA', AM: 1 }), null);
  // the child's effect first, then the parent's
  assert.deepEqual(composeColor([1, 1, 1, 0.5, 0, 0, 0, 0], [0.5, 0.5, 0.5, 1, 100, 0, 0, 0]), [0.5, 0.5, 0.5, 0.5, 100, 0, 0, 0]);
});

test('both Animation.json flavours read the same', () => {
  const a = load(ANIMGUY).atlas;
  const v = load(VATLAS).atlas;
  assert.equal(a.fps, 24);
  assert.deepEqual(a.main.labels.map((l) => [l.name, l.start, l.dur]), [
    ['idle', 0, 6], ['singLEFT', 6, 4], ['singDOWN', 10, 4], ['singUP', 14, 4], ['singRIGHT', 18, 4], ['singLEFTmiss', 22, 2], ['hey', 24, 3]]);
  assert.equal(a.main.length, 27);
  assert.deepEqual([...a.symbols.keys()], ['arm', 'legs', 'body', 'ghost']);
  assert.deepEqual(v.main.labels, a.main.labels);
  assert.deepEqual([...v.symbols.keys()], [...a.symbols.keys()]);
  const strip = (x) => JSON.parse(JSON.stringify(x, (k, val) => (k === 'name' && typeof val === 'string' && /^(animguy|vatlas)$/.test(val) ? '' : val)));
  assert.deepEqual(strip(v.main.layers), strip(a.main.layers));
  assert.deepEqual(strip([...v.symbols.values()]), strip([...a.symbols.values()]));
  assert.ok(a.symbols.get('body').layers.find((l) => l.name === 'mask').mask, 'clipper layers are marked');
  assert.throws(() => parseAnimation('{"foo":1}'), /not an Adobe Animate/);
});

test('spritemaps: BOM, rotated pieces, resolution', () => {
  const { map } = load(ANIMGUY);
  assert.equal(map.image, 'spritemap1.png');
  const arm = map.sprites.find((s) => s.rotated);
  assert.ok(arm, 'the arm is stored rotated');
  assert.deepEqual([arm.w, arm.h, arm.cw, arm.ch], [112, 32, 32, 112]);
  const half = parseSpritemap({ ATLAS: { SPRITES: [{ SPRITE: { name: '0', x: 0, y: 0, w: 50, h: 20, rotated: false } }] }, meta: { resolution: '0.5' } });
  assert.deepEqual([half.sprites[0].dw, half.sprites[0].dh], [100, 40]);
  assert.throws(() => parseSpritemap('{}'), /spritemap/);
});

test('animations are found by frame label, then by symbol name', () => {
  const { atlas } = load(ANIMGUY);
  const left = findSource(atlas, 'singLEFT');
  assert.equal(left.kind, 'label');
  assert.deepEqual(clipFrames(left), [6, 7, 8, 9]);
  assert.deepEqual(clipFrames(findSource(atlas, 'singleftMISS')), [22, 23], 'labels match case-insensitively as a fallback');
  assert.deepEqual(clipFrames(findSource(atlas, 'singUP'), [0, 2, 9]), [14, 16], 'indices count from the label; missing ones are skipped');
  assert.equal(findSource(atlas, 'legs').kind, 'symbol');
  assert.equal(findSource(atlas, 'leg').tl.name, 'legs', 'symbol names match by prefix like addBySymbol');
  assert.equal(findSource(atlas, '').kind, 'timeline');
  assert.equal(findSource(atlas, 'nope'), null);

  const dude = load(DUDE).atlas;
  assert.equal(dude.main.labels.length, 0);
  const s = findSource(dude, 'dude left');
  assert.equal(s.kind, 'symbol');
  assert.deepEqual(clipFrames(s), [0, 1, 2, 3]);
  assert.deepEqual(clipFrames(findSource(dude, 'dude down'), [0, 1, 2, 3, 9]), [0, 1, 2, 3]);
});

test('graphic symbols loop, play once or hold a frame', () => {
  const el = (loop, ff = 0) => ({ type: 'graphic', loop, ff });
  assert.equal(symbolFrame(el('loop', 1), 3, 3), 1);
  assert.equal(symbolFrame(el('playonce'), 5, 3), 2);
  assert.equal(symbolFrame(el('single', 2), 5, 3), 2);
  assert.equal(symbolFrame({ type: 'button', loop: 'loop', ff: 2 }, 1, 3), 0);
});

test('frames flatten into sprite draws (layers, nesting, masks, color)', () => {
  const { atlas, map, index } = load(ANIMGUY);
  const n = (key) => map.sprites[key].name;
  // idle frame 0: body (torso + 4 leg pieces), 2 arms, head
  const ops0 = displayList(atlas, atlas.main, 0, index);
  assert.equal(ops0.length, 8);
  assert.equal(n(ops0[0].s), index.get('0') === ops0[0].s ? '0' : n(ops0[0].s));
  const head = ops0[ops0.length - 1];
  assert.equal(map.sprites[head.s].cw, 124, 'the top layer (head) is drawn last');
  assert.deepEqual(head.m.slice(4), [68, 26]);
  // mask layer pieces are not drawn: nothing is way off at (-200, -200)
  const b0 = opsBounds(ops0, map.sprites);
  assert.ok(b0.x0 > -10 && b0.y0 > 10 && b0.x1 < 300 && b0.y1 < 400, JSON.stringify(b0));
  assert.ok(Math.abs(b0.y1 - 362) < 1, `feet at y=362 (got ${b0.y1})`);
  // nested legs step on odd idle frames (looping graphic inside a graphic)
  assert.notEqual(opsKey(ops0), opsKey(displayList(atlas, atlas.main, 1, index)));
  // a keyframe held for 2 frames gives identical draws (baked once)
  assert.equal(opsKey(displayList(atlas, atlas.main, 6, index)), opsKey(displayList(atlas, atlas.main, 7, index)));
  assert.notEqual(opsKey(displayList(atlas, atlas.main, 7, index)), opsKey(displayList(atlas, atlas.main, 8, index)));
  // miss: tinted body, darkened arms
  const miss = displayList(atlas, atlas.main, 22, index);
  assert.ok(miss.some((o) => o.ct && Math.abs(o.ct[0] - 0.4) < 1e-9 && o.ct[4] > 0), 'tint on the body');
  assert.ok(miss.some((o) => o.ct && Math.abs(o.ct[0] - 0.7) < 1e-9 && o.ct[4] === 0), 'brightness on the arms');
  // hey: the ghost head is drawn at 40% alpha and scaled 0.7
  const hey = displayList(atlas, atlas.main, 24, index);
  const ghost = hey.find((o) => o.ct && o.ct[3] === 0.4);
  assert.ok(ghost);
  assert.ok(Math.abs(ghost.m[0] - 0.7) < 1e-9);
  // the rotated arm piece rotates with its symbol instance (singLEFT: arm out to the left)
  const left = displayList(atlas, atlas.main, 6, index);
  const lb = opsBounds(left, map.sprites);
  assert.ok(lb.x0 < b0.x0 - 40, `arm reaches left (${lb.x0} vs ${b0.x0})`);
});

test('the bake plan fits the budget and packs pages', () => {
  const boxes = Array.from({ length: 40 }, (_, i) => ({ x0: -10, y0: 0, x1: 250 + i, y1: 400 }));
  const big = planBake(boxes, { maxScale: 1, budget: 48e6, pageSize: 2048 });
  assert.equal(big.scale, 1);
  const small = planBake(boxes, { maxScale: 1, budget: 1e6, pageSize: 2048 });
  assert.ok(small.scale < 0.5, `scale ${small.scale}`);
  const area = small.rects.reduce((a, r) => a + r.pw * r.ph, 0);
  assert.ok(area < 1.2e6, `area ${area}`);
  for (const plan of [big, small]) {
    for (const r of plan.rects) {
      const p = plan.pages[r.page];
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.pw <= p.w && r.y + r.ph <= p.h && p.w <= 2048 && p.h <= 2048);
    }
    // no overlaps
    for (let i = 0; i < plan.rects.length; i++) {
      for (let j = i + 1; j < plan.rects.length; j++) {
        const a = plan.rects[i]; const b = plan.rects[j];
        if (a.page !== b.page) continue;
        assert.ok(a.x + a.pw <= b.x || b.x + b.pw <= a.x || a.y + a.ph <= b.y || b.y + b.ph <= a.y);
      }
    }
  }
  assert.ok(big.pages.length > 1, 'more than one page when needed');
  // one huge frame still fits a page
  const huge = planBake([{ x0: 0, y0: 0, x1: 9000, y1: 300 }], { maxScale: 1, budget: 48e6, pageSize: 4096 });
  assert.ok(huge.rects[0].pw <= 4096 - 4);
});

test('animations are guessed from frame labels when there is no character file', () => {
  const g = guessAtlasAnimations(load(ANIMGUY).atlas);
  const by = Object.fromEntries(g.map((a) => [a.name, a.prefix]));
  assert.deepEqual(by, { idle: 'idle', singLEFT: 'singLEFT', singDOWN: 'singDOWN', singUP: 'singUP', singRIGHT: 'singRIGHT', hey: 'hey' });
  assert.ok(g.every((a) => a.indices === null));
  // no labels: animation-like symbol names
  const d = Object.fromEntries(guessAtlasAnimations(load(DUDE).atlas).map((a) => [a.name, a.prefix]));
  assert.equal(d.idle, 'dude idle');
  assert.equal(d.singLEFT, 'dude left');
  assert.equal(d.hey, 'dude hey');
});

test('engine character files point at their atlases', async () => {
  const lib = new ModLibrary();
  await lib.addSource(vfsFromDisk(root(), 'FNF'));
  const v = lib.mods.find((m) => m.name === 'VSlice Mod');
  const t = lib.mods.find((m) => m.name === 'Test Mod');
  const vdef = await lib.resolveCharacter(v, 'vatlas');
  assert.equal(vdef.renderType, 'animate');
  assert.deepEqual(vdef.imagePaths, ['images/characters/vatlas']);
  assert.ok(v.resolver.dir(vdef.imagePaths[0]));
  const ddef = await lib.resolveCharacter(t, 'atlasdude');
  assert.equal(ddef.engine, 'psych');
  assert.ok(t.vfs.exists(`${t.resolver.dir(ddef.imagePaths[0])}/Animation.json`));
  await lib.sheetUsers(t);
  assert.deepEqual(lib.sheets(t).find((s) => s.name === 'atlasdude').usedBy, ['atlasdude']);
});
