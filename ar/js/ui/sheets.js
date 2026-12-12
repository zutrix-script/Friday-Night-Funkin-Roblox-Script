// The "Sprite sheets" tab: every sprite sheet found in the opened mod
// folders, with thumbnails, and a viewer that plays each animation. Any
// sheet can be put into a song as the opponent, player or girlfriend.

import { h, clear, add } from '../util/dom.js';
import { whenVisible, toast, sizeControl } from './common.js';
import { sizeKey } from '../game/sizes.js';
import { loadSheetImage, posterFrame, drawPoster, drawFrame, sheetPrefixes, ThumbQueue } from '../assets/sheetview.js';
import { loadCharacterAssets } from '../assets/character.js';
import { loadAnimatePoster } from '../assets/animate.js';
import { Rig, autoAlignOffsets, PIXELS_PER_METER } from '../assets/animations.js';
import { sheetCharacter, sheetRef, charRef } from '../mods/sheets.js';

const FORMAT_LABEL = { sparrow: 'Sparrow XML', packer: 'Packer TXT', json: 'JSON atlas', animate: 'Adobe Animate atlas' };
const THUMB = 160;

function formatBytes(n) {
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1 << 10) return `${Math.round(n / (1 << 10))} KB`;
  return `${n} B`;
}

export class SheetBrowser {
  /**
   * @param {import('../mods/library.js').ModLibrary} library
   * @param {{ onUse(ref:string, side:string, label:string):void, onRender():void, sizes?: import('../game/sizes.js').CharacterSizes }} hooks
   */
  constructor(library, hooks) {
    this.library = library;
    this.hooks = hooks;
    this.filterMod = 'all';
    this.query = '';
    this.showOther = false;
    this.selected = null;
    this.queue = new ThumbQueue(2);
    this.thumbs = new Map(); // sheet id -> Promise<{url, frames}>
    this.cards = new Map();
    this.view = null; // the open viewer
    library.addEventListener('change', () => this.forgetGone());
  }

  forgetGone() {
    const live = new Set(this.library.mods.map((m) => m.id));
    for (const [id, p] of this.thumbs) {
      if (live.has(id.split(':')[0])) continue;
      p.then((t) => t.url && URL.revokeObjectURL(t.url), () => {});
      this.thumbs.delete(id);
    }
    if (this.selected && !live.has(this.selected.mod.id)) { this.selected = null; this.stop(); }
  }

  mods() { return this.library.mods.filter((m) => this.library.sheets(m).length > 0); }

  /** Sheets shown with the current filters. */
  visible() {
    const q = this.query;
    const out = [];
    for (const m of this.mods()) {
      if (this.filterMod !== 'all' && m.id !== this.filterMod) continue;
      for (const s of this.library.sheets(m)) {
        if (!this.showOther && !s.character && !s.usedBy.length) continue;
        if (q && !`${s.rel} ${m.name} ${s.usedBy.join(' ')}`.toLowerCase().includes(q)) continue;
        out.push(s);
      }
    }
    return out;
  }

  counts() {
    let chars = 0; let other = 0;
    for (const m of this.mods()) {
      if (this.filterMod !== 'all' && m.id !== this.filterMod) continue;
      for (const s of this.library.sheets(m)) { if (s.character || s.usedBy.length) chars++; else other++; }
    }
    return { chars, other };
  }

  renderChips(box) {
    const mods = this.mods();
    if (this.filterMod !== 'all' && !mods.some((m) => m.id === this.filterMod)) this.filterMod = 'all';
    const total = mods.reduce((n, m) => n + this.library.sheets(m).length, 0);
    const chip = (id, label, count) => h('button', {
      class: 'chip', type: 'button', role: 'tab', 'aria-selected': String(this.filterMod === id),
      onclick: () => { this.filterMod = id; this.hooks.onRender(); },
    }, label, h('b', null, String(count)));
    box.append(chip('all', 'All mods', total));
    for (const m of mods) box.append(chip(m.id, m.name, this.library.sheets(m).length));
  }

  renderList(list, empty) {
    const scroll = list.scrollTop;
    clear(list);
    this.cards.clear();
    // which character files use which sheet: read once per mod, then refresh once
    const pending = this.mods().filter((m) => !this.library.usersCache.has(m.id));
    if (pending.length) Promise.allSettled(pending.map((m) => this.library.sheetUsers(m))).then(() => this.hooks.onRender());
    const { chars, other } = this.counts();
    if (!chars && other && !this.showOther) this.showOther = true; // nothing but other sheets: show them
    const sheets = this.visible();
    empty.hidden = sheets.length > 0;
    if (!sheets.length) empty.textContent = this.query ? `No sprite sheets match "${this.query}".` : 'No sprite sheets here.';
    let lastGroup = null;
    for (const s of sheets) {
      const group = `${this.filterMod === 'all' ? `${s.mod.name} · ` : ''}${s.character || s.usedBy.length ? 'Characters' : 'Other sprite sheets'}`;
      if (group !== lastGroup) {
        list.append(h('li', { class: 'sheet-head', 'aria-hidden': 'true' }, group));
        lastGroup = group;
      }
      const img = h('img', { class: 'thumb', alt: '', width: String(THUMB), height: String(THUMB), decoding: 'async' });
      const sub = s.usedBy.length ? `Used by ${s.usedBy.join(', ')}` : s.format === 'animate' ? 'Animate atlas' : (s.folder ? `${s.folder}/` : 'images/');
      const card = h('li', {
        class: `sheet${this.selected === s ? ' sel' : ''}${s.format === 'animate' ? ' atlas' : ''}`,
        tabindex: '0', role: 'option', 'aria-selected': String(this.selected === s), title: `images/${s.rel}`,
        onclick: () => this.select(s),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.select(s); } },
      }, h('div', { class: 'tbox' }, img, s.format === 'animate' ? h('span', { class: 'tbadge' }, 'ATLAS') : null), h('div', { class: 'nm' }, s.name), h('div', { class: 'sub' }, sub));
      whenVisible(img, () => this.fillThumb(s, img, card));
      this.cards.set(s.id, card);
      list.append(card);
    }
    list.scrollTop = scroll;
    if (other && (chars || this.query)) {
      list.append(h('li', { class: 'sheet-more' }, h('button', {
        class: 'btn small ghost', type: 'button',
        onclick: () => { this.showOther = !this.showOther; this.hooks.onRender(); },
      }, this.showOther ? 'Show only character sheets' : `Show ${other} other sprite sheet${other === 1 ? '' : 's'} (UI, notes, stage props…)`)));
    }
  }

  thumb(sheet) {
    let p = this.thumbs.get(sheet.id);
    if (!p) {
      p = this.queue.add(async () => {
        if (sheet.format === 'animate') return this.atlasThumb(sheet);
        const { frames, image } = await loadSheetImage(sheet, 1024);
        try {
          const c = document.createElement('canvas');
          c.width = THUMB; c.height = THUMB;
          drawPoster(c, image, posterFrame(frames));
          const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
          return { url: blob ? URL.createObjectURL(blob) : null, frames: frames.length, width: image.origWidth, height: image.origHeight };
        } finally {
          image.bitmap.close();
        }
      });
      this.thumbs.set(sheet.id, p);
    }
    return p;
  }

  /** Thumbnail of an Animate atlas: its first idle frame, composited. */
  async atlasThumb(sheet) {
    const dir = sheet.atlas.slice(0, sheet.atlas.lastIndexOf('/'));
    const { frame, image, width, height } = await loadAnimatePoster(sheet.mod.vfs, dir, 1024);
    if (!image) return { url: null, frames: 0, width, height };
    try {
      const c = document.createElement('canvas');
      c.width = THUMB; c.height = THUMB;
      drawPoster(c, image, frame);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      return { url: blob ? URL.createObjectURL(blob) : null, frames: 0, width, height };
    } finally {
      image.bitmap.close();
    }
  }

  fillThumb(sheet, img, card) {
    this.thumb(sheet).then((t) => { if (t.url) img.src = t.url; }, (err) => {
      card.classList.add('broken');
      card.title = `Can't read this sheet: ${err.message || err}`;
    });
  }

  select(sheet) {
    if (this.selected === sheet) return;
    const prev = this.selected && this.cards.get(this.selected.id);
    if (prev) { prev.classList.remove('sel'); prev.setAttribute('aria-selected', 'false'); }
    this.selected = sheet;
    const card = this.cards.get(sheet.id);
    if (card) { card.classList.add('sel'); card.setAttribute('aria-selected', 'true'); }
    this.renderDetails(document.querySelector('#details'));
  }

  close() {
    const prev = this.selected && this.cards.get(this.selected.id);
    if (prev) prev.classList.remove('sel');
    this.selected = null;
    this.renderDetails(document.querySelector('#details'));
  }

  /** Stop the viewer and free its images. */
  stop() {
    const v = this.view;
    this.view = null;
    if (!v) return;
    v.alive = false;
    cancelAnimationFrame(v.raf);
    v.ro?.disconnect();
    if (v.assets) for (const img of v.assets.images) { try { img.bitmap.close(); } catch (_) { /* ignore */ } }
  }

  renderDetails(box) {
    this.stop();
    clear(box);
    const s = this.selected;
    box.hidden = false;
    box.classList.toggle('empty', !s);
    if (!s) {
      box.append(h('div', { class: 'd-empty' }, 'Pick a sprite sheet to see its animations'));
      return;
    }
    const canvas = h('canvas', { class: 'sv-canvas', 'aria-label': `${s.name} animation preview` });
    const status = h('div', { class: 'sv-status' }, s.format === 'animate' ? 'Building the atlas frames…' : 'Loading…');
    const anims = h('div', { class: 'sv-anims', role: 'group', 'aria-label': 'Animations' });
    const facts = h('div', { class: 'facts' });
    const notes = h('div', { class: 'sv-notes' });
    const sizeBox = h('div', { class: 'sv-size' });
    box.append(
      h('button', { class: 'btn small ghost d-back', type: 'button', onclick: () => this.close() }, '‹ Sprite sheets'),
      h('div', { class: 'd-head' },
        h('h2', null, s.name),
        h('div', { class: 'd-mod' }, `${s.mod.name} · images/${s.rel}${s.image ? `.${s.image.split('.').pop()}` : '/'}`)),
      h('div', { class: 'sv-stage' }, canvas, status),
    );
    const playBtn = h('button', { class: 'btn small alt', type: 'button', 'aria-pressed': 'true' }, '❚❚ Pause');
    const flipBtn = h('button', { class: 'btn small ghost', type: 'button', 'aria-pressed': 'false' }, '⇆ Flip');
    box.append(
      h('div', null, h('div', { class: 'd-label' }, 'Animations'), anims, h('div', { class: 'sv-controls' }, playBtn, flipBtn)),
      sizeBox, facts, notes,
      h('div', null,
        h('div', { class: 'd-label' }, 'Put in a song'),
        h('div', { class: 'sv-use' }, ...[['opponent', 'As opponent'], ['player', 'As player'], ['gf', 'As girlfriend']].map(([side, label]) => h('button', {
          class: 'btn small', type: 'button',
          onclick: () => this.hooks.onUse(this.refFor(s), side, s.usedBy[0] || s.name),
        }, label)))),
    );

    const v = { alive: true, sheet: s, raf: 0, assets: null, clip: null, t: 0, playing: true, flip: false, rigs: new Map(), canvas };
    this.view = v;
    playBtn.onclick = () => { v.playing = !v.playing; playBtn.textContent = v.playing ? '❚❚ Pause' : '▶ Play'; playBtn.setAttribute('aria-pressed', String(v.playing)); };
    flipBtn.onclick = () => { v.flip = !v.flip; flipBtn.setAttribute('aria-pressed', String(v.flip)); };
    this.load(v, { anims, facts, notes, status, sizeBox });
  }

  /** What to store as the role's character for this sheet. */
  refFor(sheet) {
    // a sheet that a character file uses: use that file (real offsets / animations)
    if (sheet.usedBy.length) return charRef(sheet.mod, sheet.usedBy[0]);
    return sheetRef(sheet);
  }

  async load(v, { anims, facts, notes, status, sizeBox }) {
    const s = v.sheet;
    let assets;
    try {
      await this.library.sheetUsers(s.mod);
      let def;
      if (s.usedBy.length) {
        const d = await this.library.resolveCharacter(s.mod, s.usedBy[0]);
        def = { ...d, animations: d.animations.map((a) => ({ ...a })) };
      } else {
        def = sheetCharacter(s.mod, s.rel);
      }
      assets = await loadCharacterAssets(s.mod, def, { maxTextureSize: 2048, bakeBudget: 16e6, allLabels: true });
    } catch (err) {
      if (!v.alive) return;
      status.textContent = `Can't show this sheet: ${err.message || err}${err.detail ? ` ${err.detail}` : ''}`;
      status.classList.add('err');
      return;
    }
    if (!v.alive) { for (const img of assets.images) img.bitmap.close(); return; }
    v.assets = assets;
    status.textContent = '';

    // named animations (from the character file, or matched by name) ...
    const clips = new Map(assets.clips);
    if (assets.def.autoMap && !assets.def.aligned) autoAlignOffsets(new Rig(assets.def, assets.frames, clips, false));
    const named = [...clips.keys()].filter((n) => !clips.get(n).raw);
    // ... plus every other animation in the sheet
    const used = new Set();
    for (const c of clips.values()) for (const f of c.frames) used.add(f);
    for (const p of sheetPrefixes(assets.frames)) {
      if (p.frames.every((f) => used.has(f))) continue;
      const name = p.prefix.trim() || `frames ${p.frames[0]}`;
      if (clips.has(name)) continue;
      clips.set(name, { name, frames: p.frames, fps: 24, loop: true, offset: [0, 0], flipX: false, flipY: false, raw: true });
    }
    v.clips = clips;
    v.named = named;

    const buttons = new Map();
    const pick = (name) => {
      v.clip = clips.get(name);
      v.t = 0;
      for (const [n, b] of buttons) b.setAttribute('aria-pressed', String(n === name));
    };
    for (const [name, c] of clips) {
      const b = h('button', { class: `chip${c.raw ? ' raw' : ''}`, type: 'button', title: `${c.frames.length} frames · ${c.fps} fps`, onclick: () => pick(name) }, name, h('b', null, String(c.frames.length)));
      buttons.set(name, b);
      anims.append(b);
    }
    pick(named.includes('idle') ? 'idle' : named.includes('danceLeft') ? 'danceLeft' : clips.keys().next().value);

    this.renderSize(v, sizeBox);

    const img0 = assets.images[0];
    const ai = assets.def.atlasInfo;
    add(facts,
      ai ? h('span', null, h('b', null, 'Frame labels '), String(ai.labels.length)) : h('span', null, h('b', null, 'Frames '), String(assets.frames.length)),
      ai ? h('span', null, h('b', null, 'Symbols '), String(ai.symbols)) : null,
      ai ? h('span', null, h('b', null, ai.spritemaps.length > 1 ? `Spritemaps (${ai.spritemaps.length}) ` : 'Spritemap '), `${ai.spritemaps[0].width}×${ai.spritemaps[0].height}`)
        : h('span', null, h('b', null, 'Image '), `${img0.origWidth}×${img0.origHeight}`),
      h('span', null, h('b', null, 'Atlas '), FORMAT_LABEL[s.format] || s.format),
      s.size ? h('span', null, h('b', null, 'Size '), formatBytes(s.size)) : null,
      s.usedBy.length ? h('span', null, h('b', null, 'Character file '), s.usedBy.join(', ')) : null);
    if (!s.usedBy.length) {
      notes.append(h('p', { class: 'note' }, s.format === 'animate'
        ? 'No character file uses this atlas, so its idle and sing animations were matched by their frame labels. You can still put it in any song.'
        : 'No character file uses this sheet, so its idle and sing animations were matched by their names. You can still put it in any song.'));
    }
    const warn = assets.warnings.filter((w) => !/^No character file/.test(w));
    if (warn.length) notes.append(h('p', { class: 'note warn' }, warn.join(' ')));

    this.animate(v);
  }

  /** The character's remembered size, with how tall that is in AR at life size. */
  renderSize(v, box) {
    const sizes = this.hooks.sizes;
    if (!sizes) return;
    const s = v.sheet;
    const key = sizeKey(this.library, s.mod, this.refFor(s));
    const rig = new Rig(v.assets.def, v.assets.frames, v.clips, false);
    const rest = rig.restClip();
    const q = rig.quad(rest, rest.frames[0]);
    const f = v.assets.feet;
    const baseM = Math.max(0.2, ((f.bottom - f.top) * (q.y1 - q.y0)) / PIXELS_PER_METER);
    const height = h('div', { class: 'sv-height' });
    const say = (size) => { height.replaceChildren('About ', h('b', null, `${(baseM * size).toFixed(2)} m`), ' tall in AR at life size'); };
    const ctl = sizeControl({ value: sizes.get(key), name: s.usedBy[0] || s.name, onInput: (x) => { say(sizes.set(key, x)); } });
    say(sizes.get(key));
    box.append(h('div', { class: 'd-label' }, 'Size in songs'), ctl, height);
  }

  rig(v) {
    const key = v.flip ? 'f' : 'n';
    let r = v.rigs.get(key);
    if (!r) { r = new Rig(v.assets.def, v.assets.frames, v.clips, v.flip); v.rigs.set(key, r); }
    return r;
  }

  animate(v) {
    const canvas = v.canvas;
    const ctx = canvas.getContext('2d');
    const fit = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(200, canvas.clientWidth);
      const hgt = Math.max(200, canvas.clientHeight);
      if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
      if (canvas.height !== Math.round(hgt * dpr)) canvas.height = Math.round(hgt * dpr);
    };
    v.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    v.ro?.observe(canvas);
    let last = performance.now();
    const step = (now) => {
      if (!v.alive) return;
      v.raf = requestAnimationFrame(step);
      // the first frame's timestamp can be a little before performance.now()
      const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
      last = now;
      if (v.playing) v.t += dt;
      fit();
      this.draw(v, ctx);
    };
    v.raf = requestAnimationFrame(step);
  }

  draw(v, ctx) {
    const { canvas } = v;
    const clip = v.clip;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!clip || !clip.frames.length) return;
    const rig = this.rig(v);
    // frame: loop, or hold the last frame a moment and replay
    const n = clip.frames.length;
    const fps = clip.fps || 24;
    let i = Math.max(0, Math.floor(v.t * fps));
    if (clip.loop || clip.raw) i %= n;
    else { const cycle = n + Math.round(fps * 0.6); i %= cycle; if (i >= n) i = n - 1; }
    // frame the character steadily: the named animations' bounds (and this clip's)
    const key = `${v.flip}|${clip.name}`;
    if (v.boundsKey !== key) {
      let b = null;
      const list = clip.raw ? [clip] : v.named.map((nm) => v.clips.get(nm));
      for (const c of list) {
        const cb = rig.clipBounds(c);
        b = b ? { x0: Math.min(b.x0, cb.x0), y0: Math.min(b.y0, cb.y0), x1: Math.max(b.x1, cb.x1), y1: Math.max(b.y1, cb.y1) } : cb;
      }
      v.bounds = b;
      v.boundsKey = key;
    }
    const b = v.bounds;
    const pad = 16 * (canvas.width / Math.max(1, canvas.clientWidth));
    const bw = Math.max(1, b.x1 - b.x0); const bh = Math.max(1, b.y1 - b.y0);
    const s = Math.min((canvas.width - pad * 2) / bw, (canvas.height - pad * 2) / bh);
    const ox = (canvas.width - bw * s) / 2 - b.x0 * s;
    const oy = canvas.height - pad - b.y1 * s;
    // floor shadow
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.ellipse(canvas.width / 2, canvas.height - pad, Math.min(canvas.width * 0.3, bw * s * 0.45), pad * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.setTransform(s, 0, 0, s, ox, oy);
    ctx.imageSmoothingEnabled = v.assets.def.antialiasing !== false;
    const q = rig.quad(clip, clip.frames[i]);
    const img = v.assets.images[q.frame.tex] || v.assets.images[0];
    drawFrame(ctx, img, q.frame, q.x0, q.y0, q.x1, q.y1, q.flipX, q.flipY);
  }
}
