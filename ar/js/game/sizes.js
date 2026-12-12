// Remembered character sizes: one size multiplier per character, kept in
// this browser. The song details panel, the sprite sheet viewer and the
// in-game Characters panel all read and change the same value, so a
// character you resize keeps that size in every song.
//
// Characters are keyed by mod name + character (or sheet) name, which stay
// the same when the folder is opened again (mod ids do not).

import { parseRef } from '../mods/sheets.js';

export const SIZE_MIN = 0.2;
export const SIZE_MAX = 4;
const STORE_KEY = 'fnf-ar-sizes';
const MAX_ENTRIES = 1000;

export const clampSize = (v) => {
  const n = +v;
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, n)) * 100) / 100;
};

/** "1.25×" */
export const formatSize = (v) => `${(Math.round(v * 100) / 100).toFixed(2).replace(/0$/, '')}×`;

/**
 * Sliders move on a log scale so 1× sits near the middle and halving and
 * doubling take the same distance.
 */
export const sizeToSlider = (v) => Math.log2(clampSize(v));
export const sliderToSize = (x) => clampSize(2 ** +x);
export const SLIDER_MIN = Math.log2(SIZE_MIN);
export const SLIDER_MAX = Math.log2(SIZE_MAX);

/**
 * Stable key of a role's character.
 * @param {{modById(id:string): ({name:string}|null)}} library
 * @param {{name:string}} songMod  the mod plain character names belong to
 * @param {string} ref  plain name, char:<mod>:<name> or sheet:<mod>:<rel>
 */
export function sizeKey(library, songMod, ref) {
  const r = parseRef(String(ref || ''));
  if (r.kind === 'name') return `${songMod?.name || ''}|char|${r.name}`.toLowerCase();
  const mod = library.modById(r.modId);
  return `${mod ? mod.name : r.modId}|${r.kind}|${r.value}`.toLowerCase();
}

export class CharacterSizes extends EventTarget {
  /** @param {Storage|null} [storage] */
  constructor(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    super();
    this.storage = storage;
    this.map = new Map();
    try {
      const raw = JSON.parse(storage?.getItem(STORE_KEY) || '{}');
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'number') this.map.set(k, clampSize(v));
    } catch (_) { /* unreadable: start fresh */ }
  }

  /** Size of a character (1 when never changed). */
  get(key) {
    return this.map.get(key) ?? 1;
  }

  set(key, value) {
    if (!key) return 1;
    const v = clampSize(value);
    const old = this.get(key);
    this.map.delete(key); // re-insert: most recently changed last
    if (Math.abs(v - 1) >= 0.005) this.map.set(key, v);
    while (this.map.size > MAX_ENTRIES) this.map.delete(this.map.keys().next().value);
    this.save();
    if (v !== old) this.dispatchEvent(new CustomEvent('change', { detail: { key, value: v } }));
    return v;
  }

  save() {
    try { this.storage?.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(this.map))); } catch (_) { /* private mode / full */ }
  }
}
