// Remembered character sizes: stable keys, clamping, persistence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CharacterSizes, sizeKey, clampSize, formatSize, sizeToSlider, sliderToSize, SIZE_MIN, SIZE_MAX } from '../../js/game/sizes.js';

class MemStorage {
  constructor() { this.d = new Map(); }
  getItem(k) { return this.d.has(k) ? this.d.get(k) : null; }
  setItem(k, v) { this.d.set(k, String(v)); }
}

const lib = { modById: (id) => ({ m1: { name: 'Char Pack' }, m2: { name: 'Test Mod' } })[id] || null };

test('keys use mod names, so they survive opening the folder again', () => {
  const song = { name: 'Test Mod' };
  assert.equal(sizeKey(lib, song, 'rapper'), 'test mod|char|rapper');
  assert.equal(sizeKey(lib, song, 'char:m2:Rapper'), 'test mod|char|rapper', 'a plain name and a char ref of the same character match');
  assert.equal(sizeKey(lib, song, 'sheet:m1:characters/animguy'), 'char pack|sheet|characters/animguy');
  assert.equal(sizeKey({ modById: () => ({ name: 'Char Pack' }) }, song, 'sheet:m9:characters/animguy'), 'char pack|sheet|characters/animguy', 'the mod id itself is not part of the key');
});

test('sizes are clamped, remembered and stored', () => {
  const store = new MemStorage();
  const a = new CharacterSizes(store);
  assert.equal(a.get('x'), 1);
  let changes = 0;
  a.addEventListener('change', () => changes++);
  assert.equal(a.set('x', 1.234), 1.23);
  assert.equal(a.set('y', 99), SIZE_MAX);
  assert.equal(a.set('z', 0.01), SIZE_MIN);
  assert.equal(changes, 3);
  a.set('x', 1.23);
  assert.equal(changes, 3, 'no event when nothing changed');
  const b = new CharacterSizes(store);
  assert.deepEqual([b.get('x'), b.get('y'), b.get('z')], [1.23, SIZE_MAX, SIZE_MIN]);
  b.set('x', 1);
  assert.equal(JSON.parse(store.getItem('fnf-ar-sizes')).x, undefined, 'normal size is not stored');
  // broken storage: still works in memory
  const bad = new CharacterSizes({ getItem: () => '{nope', setItem: () => { throw new Error('full'); } });
  assert.equal(bad.set('q', 2), 2);
  assert.equal(bad.get('q'), 2);
  assert.equal(new CharacterSizes(null).get('q'), 1);
});

test('slider scale and labels', () => {
  assert.equal(clampSize('abc'), 1);
  assert.equal(sliderToSize(sizeToSlider(1.5)), 1.5);
  assert.equal(sizeToSlider(1), 0);
  assert.equal(sliderToSize(1), 2);
  assert.equal(formatSize(1), '1.0×');
  assert.equal(formatSize(1.25), '1.25×');
  assert.equal(formatSize(0.5), '0.5×');
});
