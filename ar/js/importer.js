// Funkin' AR: load your own spritesheet characters (Sparrow XML + PNG) from
// this device. Nothing is uploaded; saved characters live in IndexedDB.

import { parseSparrow, guessMapping, loadImageFile, fitImage, computeAnchors, defFromSparrow, drawFrame } from './sprites.js';

const $ = (s) => document.querySelector(s);

// ------------------------------------------------------------ storage
const DB = 'funkin-ar';
function db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('chars', { keyPath: 'slot' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('chars', mode);
    const r = fn(t.objectStore('chars'));
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
  });
}
export const store = {
  async list() { try { return (await tx('readonly', (s) => s.getAll())) || []; } catch (_) { return []; } },
  async save(rec) { try { await tx('readwrite', (s) => s.put(rec)); return true; } catch (_) { return false; } },
  async remove(slot) { try { await tx('readwrite', (s) => s.delete(slot)); } catch (_) { /* ignore */ } },
};

// Turn a saved record into a sprite definition.
export async function defFromRecord(rec) {
  const { image, scale } = await loadImageFile(rec.png);
  const parsed = parseSparrow(rec.xml);
  const anchors = computeAnchors(image, scale, parsed.frames, parsed.animations);
  return defFromSparrow({
    id: 'custom-' + rec.slot, name: rec.name, image, scale, parsed,
    mapping: rec.mapping, facing: rec.facing, sizeMul: rec.size, anchors,
  });
}

// ------------------------------------------------------------ dialog
export class ImportDialog {
  constructor(onSave) {
    this.onSave = onSave;
    this.png = null;
    this.xml = null;
    this.parsed = null;
    this.image = null;
    this.raf = 0;
    $('#imp-png').addEventListener('change', (e) => this.pickPng(e.target.files[0]));
    $('#imp-xml').addEventListener('change', (e) => this.pickXml(e.target.files[0]));
    $('#imp-close').addEventListener('click', () => this.close());
    $('#imp-save').addEventListener('click', () => this.save());
    $('#imp-slot').addEventListener('change', () => {
      $('#imp-facing').value = $('#imp-slot').value === 'opponent' ? 'right' : 'left';
    });
    for (const k of ['idle', 'L', 'D', 'U', 'R']) {
      const sel = $(`#imp-map-${k}`);
      sel.addEventListener('change', () => this.preview(sel.value));
      sel.addEventListener('focus', () => this.preview(sel.value));
    }
  }

  open(slot = 'player') {
    $('#import-sheet').hidden = false;
    $('#imp-slot').value = slot;
    $('#imp-facing').value = slot === 'opponent' ? 'right' : 'left';
    this.error('');
  }

  close() {
    $('#import-sheet').hidden = true;
    cancelAnimationFrame(this.raf);
  }

  error(msg) {
    const e = $('#imp-err');
    e.textContent = msg;
    e.hidden = !msg;
  }

  async pickPng(file) {
    if (!file) return;
    this.error('');
    try {
      this.png = file;
      const { image, scale } = await loadImageFile(file);
      this.image = image;
      this.scale = scale;
      $('#imp-png-name').textContent = file.name;
      if (!$('#imp-name').value) $('#imp-name').value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 24);
      this.ready();
    } catch (err) {
      this.png = null;
      this.error('That image could not be opened. Pick a PNG spritesheet.');
    }
  }

  async pickXml(file) {
    if (!file) return;
    this.error('');
    try {
      const text = await file.text();
      this.parsed = parseSparrow(text);
      this.xml = text;
      $('#imp-xml-name').textContent = `${file.name} · ${this.parsed.animations.length} animations`;
      this.ready();
    } catch (err) {
      this.xml = null;
      this.parsed = null;
      this.error(err.message || 'That XML could not be read.');
    }
  }

  ready() {
    if (!this.image || !this.parsed) return;
    const names = this.parsed.animations.map((a) => a.name);
    const guess = guessMapping(this.parsed.animations);
    for (const k of ['idle', 'L', 'D', 'U', 'R']) {
      const sel = $(`#imp-map-${k}`);
      sel.innerHTML = names.map((n) => `<option>${n.replace(/[<&>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</option>`).join('');
      sel.value = guess[k] || names[0];
    }
    this.anchors = computeAnchors(this.image, this.scale, this.parsed.frames, this.parsed.animations);
    $('#imp-body').hidden = false;
    this.preview(guess.idle || names[0]);
  }

  preview(animName) {
    cancelAnimationFrame(this.raf);
    const a = this.parsed.animations.find((x) => x.name === animName);
    if (!a) return;
    const cv = $('#imp-preview');
    const ctx = cv.getContext('2d');
    const frames = a.frames.map((i) => this.parsed.frames[i]);
    // Fit the whole animation in the preview box.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const f of frames) {
      minX = Math.min(minX, -f.fx); minY = Math.min(minY, -f.fy);
      maxX = Math.max(maxX, -f.fx + f.dw); maxY = Math.max(maxY, -f.fy + f.dh);
    }
    const k = Math.min((cv.width - 16) / (maxX - minX), (cv.height - 16) / (maxY - minY));
    const t0 = performance.now();
    const draw = () => {
      const i = Math.floor(((performance.now() - t0) / 1000) * 24) % frames.length;
      const f = frames[i];
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.save();
      ctx.translate(8 + (-f.fx - minX) * k, 8 + (-f.fy - minY) * k);
      ctx.scale(k / this.scale, k / this.scale);
      drawFrame(ctx, this.image, f, this.scale, 0, 0);
      ctx.restore();
      $('#imp-anim-label').textContent = `${animName} · ${frames.length} frame${frames.length > 1 ? 's' : ''}`;
      this.raf = requestAnimationFrame(draw);
    };
    draw();
  }

  async save() {
    if (!this.png || !this.parsed) { this.error('Pick both the PNG and the XML first.'); return; }
    const mapping = {};
    for (const k of ['idle', 'L', 'D', 'U', 'R']) mapping[k] = $(`#imp-map-${k}`).value;
    const rec = {
      slot: $('#imp-slot').value,
      name: ($('#imp-name').value || 'Custom').slice(0, 24),
      facing: $('#imp-facing').value,
      size: parseFloat($('#imp-size').value) || 1,
      mapping,
      png: this.png,
      xml: this.xml,
      created: Date.now(),
    };
    const btn = $('#imp-save');
    btn.disabled = true;
    try {
      const def = defFromSparrow({
        id: 'custom-' + rec.slot, name: rec.name, image: this.image, scale: this.scale, parsed: this.parsed,
        mapping, facing: rec.facing, sizeMul: rec.size, anchors: this.anchors,
      });
      const saved = await store.save(rec);
      await this.onSave(rec, def, saved);
      this.close();
    } catch (err) {
      this.error('Could not use this spritesheet: ' + (err.message || err));
    } finally {
      btn.disabled = false;
    }
  }
}

export { fitImage };
