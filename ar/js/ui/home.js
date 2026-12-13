// Song selection: the first screen. Lists every song of every mod found in
// the connected folders, with a details panel (difficulty, characters,
// preview, PLAY). A second tab lists the mods' sprite sheets.

import { $, h, clear } from '../util/dom.js';
import { ENGINE_LABEL } from '../mods/library.js';
import { fillIcon, whenVisible, rgbColor, toast, sizeControl } from './common.js';
import { sizeKey } from '../game/sizes.js';
import { DEFAULT_CHARACTER } from '../game/battle.js';
import { SheetBrowser } from './sheets.js';
import { charRef, sheetRef } from '../mods/sheets.js';
import { OPEN_IN_BROWSER } from '../util/browser.js';

const ROLE_LABEL = { opponent: 'Opponent', player: 'Player', gf: 'Girlfriend' };

export class HomeScreen {
  /**
   * @param {import('../mods/library.js').ModLibrary} library
   * @param {object} hooks  { onPlay(song, opts), onPreview(song), stopPreview(), arStatus(), cameraStatus(),
   *   viewMode(), setViewMode(mode), sizes }
   */
  constructor(library, hooks) {
    this.library = library;
    this.hooks = hooks;
    this.filterMod = 'all';
    this.query = '';
    this.selected = null;
    this.difficulty = new Map(); // song id -> diff id
    this.choices = new Map();    // song id -> {role: name}
    this.rows = new Map();
    this.tab = 'songs';          // 'songs' | 'sheets'
    this.pendingPick = null;     // {ref, side, label}: put in the next song picked
    this.sheetsUI = new SheetBrowser(library, {
      sizes: hooks.sizes,
      onUse: (ref, side, label) => this.usePick(ref, side, label),
      onRender: () => { if (this.tab === 'sheets') { this.renderChips(); this.renderList(); } },
    });
    $('#tab-songs').addEventListener('click', () => this.setTab('songs'));
    $('#tab-sheets').addEventListener('click', () => this.setTab('sheets'));
    $('#search').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      if (this.tab === 'sheets') this.sheetsUI.query = q; else this.query = q;
      this.renderList();
    });
    $('#song-list').addEventListener('keydown', (e) => this.onKey(e));
    library.addEventListener('change', () => this.render());
    library.addEventListener('songmeta', (e) => this.onMeta(e.detail));
  }

  show() {
    document.body.classList.remove('in-view', 'in-ar', 'in-camera');
    $('#home').hidden = false;
    $('#view-ui').hidden = true;
    this.render();
  }

  render() {
    const songs = this.library.songs.length;
    const sheets = this.library.sheetCount;
    const has = songs > 0 || sheets > 0;
    $('#connect').hidden = has;
    $('#library').hidden = !has;
    $('#btn-add').hidden = !has;
    $('#btn-mods').hidden = this.library.mods.length === 0;
    if (!has) { this.sheetsUI.stop(); this.tab = 'songs'; this.renderDetails(); return; }
    if (this.tab === 'songs' && !songs) this.tab = 'sheets';
    if (this.tab === 'sheets' && !sheets) this.tab = 'songs';
    $('#n-songs').textContent = String(songs);
    $('#n-sheets').textContent = String(sheets);
    $('#tab-songs').disabled = !songs;
    this.renderTabs();
    this.renderChips();
    this.renderList();
    this.renderDetails();
    const mods = this.library.mods.filter((m) => m.songCount > 0 || m.sheetCount > 0).length;
    $('#lib-status').textContent = `${songs} song${songs === 1 ? '' : 's'} · ${sheets} sprite sheet${sheets === 1 ? '' : 's'} · ${mods} mod${mods === 1 ? '' : 's'}`;
  }

  setTab(tab) {
    if (this.tab === tab) return;
    this.tab = tab;
    if (tab !== 'sheets') this.sheetsUI.stop();
    this.render();
  }

  renderTabs() {
    for (const t of ['songs', 'sheets']) $(`#tab-${t}`).setAttribute('aria-selected', String(this.tab === t));
    const sheets = this.tab === 'sheets';
    $('#song-list').hidden = sheets;
    $('#sheet-grid').hidden = !sheets;
    const search = $('#search');
    search.placeholder = sheets ? 'Search sprite sheets' : 'Search songs, mods, characters';
    search.setAttribute('aria-label', sheets ? 'Search sprite sheets' : 'Search songs');
    const q = sheets ? this.sheetsUI.query : this.query;
    if (search.value.trim().toLowerCase() !== q) search.value = q;
  }

  /** "Put in a song" from the sprite sheet viewer. */
  usePick(ref, side, label) {
    const role = ROLE_LABEL[side].toLowerCase();
    const song = this.selected;
    if (song) {
      this.applyPick(song, ref, side);
      this.setTab('songs');
      toast(`${label} is now the ${role} in ${song.name}.`);
    } else {
      this.pendingPick = { ref, side, label };
      this.setTab('songs');
      toast(`Now pick a song: ${label} will be the ${role}.`);
    }
  }

  applyPick(song, ref, side) {
    const picks = { ...(this.choices.get(song.id) || {}) };
    picks[side] = ref;
    this.choices.set(song.id, picks);
  }

  renderChips() {
    const box = clear($('#mod-chips'));
    if (this.tab === 'sheets') { this.sheetsUI.renderChips(box); return; }
    const mods = this.library.mods.filter((m) => m.songCount > 0);
    if (this.filterMod !== 'all' && !mods.some((m) => m.id === this.filterMod)) this.filterMod = 'all';
    const chip = (id, label, count) => h('button', {
      class: 'chip', type: 'button', role: 'tab', 'aria-selected': String(this.filterMod === id),
      onclick: () => { this.filterMod = id; this.renderChips(); this.renderList(); },
    }, label, h('b', null, String(count)));
    box.append(chip('all', 'All mods', this.library.songs.length));
    for (const m of mods) box.append(chip(m.id, m.name, m.songCount));
  }

  visibleSongs() {
    const q = this.query;
    return this.library.songs.filter((s) => {
      if (this.filterMod !== 'all' && s.mod.id !== this.filterMod) return false;
      if (!q) return true;
      const chars = s.characters ? Object.values(s.characters).flat().join(' ') : '';
      return `${s.name} ${s.mod.name} ${s.week || ''} ${s.artist || ''} ${chars}`.toLowerCase().includes(q);
    });
  }

  renderList() {
    if (this.tab === 'sheets') { this.sheetsUI.renderList($('#sheet-grid'), $('#lib-empty')); return; }
    const list = clear($('#song-list'));
    this.rows.clear();
    const songs = this.visibleSongs();
    $('#lib-empty').hidden = songs.length > 0;
    if (!songs.length) $('#lib-empty').textContent = this.query ? `No songs match "${this.query}".` : 'No songs here.';
    let lastGroup = null;
    for (const s of songs) {
      const group = this.filterMod === 'all' ? s.mod.name : (s.week || '');
      if (group && group !== lastGroup) {
        list.append(h('li', { class: 'week-head', 'aria-hidden': 'true' }, group));
        lastGroup = group;
      }
      const icon = h('div', { class: 'hicon' });
      const row = h('li', {
        class: `song${this.selected === s ? ' sel' : ''}`, tabindex: '0', role: 'option',
        'aria-selected': String(this.selected === s),
        style: { '--c': rgbColor(s.color) || 'var(--purple)' },
        onclick: () => this.select(s),
      },
      icon,
      h('div', { class: 'txt' },
        h('div', { class: 'name' }, s.name),
        h('div', { class: 'sub' }, this.filterMod === 'all' ? (s.week ? `${s.week}` : ENGINE_LABEL[s.engine] || '') : (s.artist || ENGINE_LABEL[s.engine] || ''))),
      h('div', { class: 'meta' }, `${s.difficulties.length} diff${s.difficulties.length === 1 ? '' : 's'}`));
      whenVisible(icon, () => {
        const id = s.icon || s.characters?.opponent || null;
        fillIcon(icon, this.library, s.mod, id, rgbColor(s.color));
      });
      this.rows.set(s.id, row);
      list.append(row);
    }
  }

  onKey(e) {
    const songs = this.visibleSongs();
    if (!songs.length) return;
    let i = songs.indexOf(this.selected);
    if (e.key === 'ArrowDown') i = Math.min(songs.length - 1, i + 1);
    else if (e.key === 'ArrowUp') i = Math.max(0, i - 1);
    else if (e.key === 'Enter' && this.selected) { this.play(); return; }
    else return;
    e.preventDefault();
    this.select(songs[i]);
    this.rows.get(songs[i].id)?.focus();
  }

  onMeta(song) {
    if (song === this.selected) this.renderDetails();
  }

  select(song) {
    if (this.selected === song) return;
    const prev = this.selected;
    this.selected = song;
    if (prev) { const r = this.rows.get(prev.id); if (r) { r.classList.remove('sel'); r.setAttribute('aria-selected', 'false'); } }
    const r = this.rows.get(song.id);
    if (r) { r.classList.add('sel'); r.setAttribute('aria-selected', 'true'); }
    this.hooks.stopPreview();
    this.library.prioritize(song);
    if (this.pendingPick) {
      const { ref, side, label } = this.pendingPick;
      this.pendingPick = null;
      this.applyPick(song, ref, side);
      toast(`${label} is the ${ROLE_LABEL[side].toLowerCase()} in ${song.name}.`);
    }
    this.renderDetails();
  }

  closeDetails() {
    const prev = this.selected;
    this.selected = null;
    if (prev) this.rows.get(prev.id)?.classList.remove('sel');
    this.hooks.stopPreview();
    this.renderDetails();
  }

  /** Characters per role for the selected song (chart defaults + user picks). */
  castFor(song) {
    const c = song.characters || {};
    const picks = this.choices.get(song.id) || {};
    const roles = [];
    for (const side of ['opponent', 'player', 'gf']) {
      const def = c[side] || DEFAULT_CHARACTER[side];
      roles.push({ side, chart: def, name: picks[side] !== undefined ? picks[side] : def });
    }
    return roles;
  }

  renderDetails() {
    if (this.tab === 'sheets') { this.sheetsUI.renderDetails($('#details')); return; }
    const box = clear($('#details'));
    const s = this.selected;
    box.hidden = !this.library.songs.length;
    box.classList.toggle('empty', !s);
    if (!s) {
      box.append(h('div', { class: 'd-empty' }, 'Pick a song from the list'));
      return;
    }
    const color = rgbColor(s.color) || 'var(--purple)';
    const diffId = this.difficulty.get(s.id) || (s.difficulties.find((d) => /^hard$/i.test(d.id)) || s.difficulties.find((d) => /normal/i.test(d.id)) || s.difficulties[0])?.id;
    this.difficulty.set(s.id, diffId);
    const cast = this.castFor(s);
    const opp = cast.find((r) => r.side === 'opponent');
    const ply = cast.find((r) => r.side === 'player');

    const iconO = h('div', { class: 'hicon' });
    const iconP = h('div', { class: 'hicon', style: { transform: 'scaleX(-1)' } });
    const lib = this.library;
    fillIcon(iconO, lib, lib.refMod(s.mod, opp.name), opp.name ? lib.refLabel(opp.name) : s.icon, color);
    fillIcon(iconP, lib, lib.refMod(s.mod, ply.name), ply.name ? lib.refLabel(ply.name) : 'bf', color);

    box.append(
      h('button', { class: 'btn small ghost d-back', type: 'button', onclick: () => this.closeDetails() }, '‹ Songs'),
      h('div', { class: 'd-head', style: { '--c': color } },
        h('div', { class: 'd-icons' }, iconO, h('span', { class: 'vs' }, 'VS'), iconP),
        h('h2', null, s.name),
        h('div', { class: 'd-mod' }, `${s.mod.name} · ${ENGINE_LABEL[s.engine] || s.engine}${s.week ? ` · ${s.week}` : ''}`)),
    );

    // difficulty
    box.append(h('div', null,
      h('div', { class: 'd-label' }, 'Difficulty'),
      h('div', { class: 'diffs' }, s.difficulties.map((d) => h('button', {
        class: 'diff', type: 'button', 'aria-pressed': String(d.id === diffId),
        onclick: () => { this.difficulty.set(s.id, d.id); this.renderDetails(); },
      }, d.label)))));

    // characters
    const castBox = h('div', { class: 'cast' });
    if (s.metaState === 'pending' || s.metaState === 'loading') {
      castBox.append(h('div', { class: 'note' }, 'Reading the chart…'));
    } else {
      const groups = this.characterOptions(s);
      for (const r of cast) {
        const icon = h('div', { class: 'hicon' });
        fillIcon(icon, lib, lib.refMod(s.mod, r.name || r.chart), lib.refLabel(r.name || r.chart), color);
        const sel = h('select', {
          'aria-label': `${ROLE_LABEL[r.side]} character`,
          onchange: (e) => {
            const picks = { ...(this.choices.get(s.id) || {}) };
            const v = e.target.value;
            if (v === r.chart) delete picks[r.side]; else picks[r.side] = v;
            this.choices.set(s.id, picks);
            this.renderDetails();
          },
        });
        const opt = (value, label) => h('option', { value, selected: value === r.name ? true : undefined }, label);
        const own = [...new Set([r.chart, ...groups.own])];
        for (const n of own) sel.append(opt(n, n === r.chart ? `${n} (song)` : n));
        const listed = new Set(own);
        for (const g of groups.more) {
          const og = h('optgroup', { label: g.label });
          for (const [value, label] of g.items) { og.append(opt(value, label)); listed.add(value); }
          sel.append(og);
        }
        if (r.name && !listed.has(r.name)) sel.append(opt(r.name, lib.refLabel(r.name))); // picked from "Other sprite sheets"
        if (r.side === 'gf') sel.append(opt('', '— nobody —'));
        const ref = r.name; // '' = nobody
        const sizes = this.hooks.sizes;
        const size = ref && sizes ? sizeControl({
          value: sizes.get(sizeKey(lib, s.mod, ref)), name: lib.refLabel(ref),
          onInput: (v) => sizes.set(sizeKey(lib, s.mod, ref), v),
        }) : null;
        castBox.append(h('div', { class: 'castcard' }, h('div', { class: 'role' }, ROLE_LABEL[r.side]), icon, sel, size));
      }
    }
    box.append(h('div', null, h('div', { class: 'd-label' }, 'Characters'), castBox));

    // facts
    const facts = h('div', { class: 'facts' });
    if (s.bpm) facts.append(h('span', null, h('b', null, 'BPM '), String(Math.round(s.bpm * 100) / 100)));
    if (s.artist) facts.append(h('span', null, h('b', null, 'By '), s.artist));
    if (s.characters?.extras?.length) facts.append(h('span', null, h('b', null, 'Also '), s.characters.extras.join(', ')));
    if (s.metaState === 'error') facts.append(h('span', { class: 'note warn' }, `Chart problem: ${s.metaError}`));
    if (facts.childNodes.length) box.append(facts);

    // mode + play
    const ar = this.hooks.arStatus();
    const cam = this.hooks.cameraStatus();
    const mode = this.mode;
    const pick = (m) => { this.hooks.setViewMode(m); this.renderDetails(); };
    const modeBtn = (m, label, sub, ok, why) => h('button', {
      type: 'button', 'aria-pressed': String(mode === m), disabled: ok ? undefined : true, title: ok ? sub : why, onclick: () => pick(m),
    }, label, h('span', { class: 'm-sub' }, sub));
    const modes = h('div', { class: 'modes has-sub', role: 'group', 'aria-label': 'View mode' },
      modeBtn('ar', 'Full AR', cam.ios ? 'Android only' : 'tracks your room', ar.ok, ar.reason),
      modeBtn('camera', 'Camera', 'follows the floor', cam.ok, cam.reason),
      modeBtn('preview', '3D view', 'no camera', true, ''));
    const about = {
      ar: 'The characters stand on your real floor and stay put while you walk around them.',
      camera: cam.ios
        ? 'This is the AR for iPhone: your camera with the characters on your floor, and you can walk around them. Press PLAY, tap Allow for motion and for the camera, then point at the floor. It follows your steps by watching the floor, so it works best on a floor with some pattern, in good light.'
        : 'Your camera with the characters on your floor: walk around them. The app follows your steps by watching the floor, so it works best on a floor with some pattern, in good light.',
      preview: 'Just the characters, no camera: drag to look around.',
    }[mode];
    box.append(h('div', null, h('div', { class: 'd-label' }, 'Watch in'), modes,
      h('div', { class: 'note', style: { marginTop: '6px' } }, about),
      // (on iPhone, camera mode is the AR: no warning about full AR)
      !ar.ok && ar.checked && mode !== 'preview' && !cam.ios ? h('div', { class: 'note warn', style: { marginTop: '4px' } }, `No full AR here: ${ar.reason}`) : null,
      cam.inApp && mode !== 'preview' ? h('div', { class: 'note warn', style: { marginTop: '4px' } }, OPEN_IN_BROWSER) : null,
      !cam.ok && mode === 'preview' && cam.phone ? h('div', { class: 'note warn', style: { marginTop: '4px' } }, `No camera mode: ${cam.reason}`) : null));

    const previewBtn = h('button', { class: 'btn alt', type: 'button', onclick: async () => {
      if (this.hooks.isPreviewing(s)) { this.hooks.stopPreview(); this.renderDetails(); return; }
      try {
        previewBtn.textContent = '…';
        await this.hooks.onPreview(s);
      } catch (err) {
        toast(err.message || String(err), 'err');
      }
      this.renderDetails();
    } }, this.hooks.isPreviewing(s) ? '■ Stop' : '♪ Listen');
    const play = h('button', { class: 'btn play', type: 'button', onclick: () => this.play() }, 'PLAY');
    box.append(h('div', { class: 'd-actions' }, previewBtn, play));
  }

  /**
   * Characters for the pickers: the song's mod first, then characters of
   * the other opened mods, then sprite sheets from characters folders.
   */
  characterOptions(song) {
    const lib = this.library;
    const own = lib.listCharacters(song.mod);
    const more = [];
    const reach = new Set(song.mod.resolver.roots);
    for (const m of lib.mods) {
      if (m === song.mod || m.ownRoots.every((r) => reach.has(r))) continue;
      const names = lib.ownCharacters(m);
      if (names.length) more.push({ label: `Characters · ${m.name}`, items: names.map((n) => [charRef(m, n), n]) });
    }
    const sheets = [];
    for (const m of lib.mods) {
      for (const x of lib.sheets(m)) {
        if (!x.character) continue;
        const kind = x.format === 'animate' ? 'atlas' : 'sheet';
        sheets.push([sheetRef(x), m === song.mod ? `${x.name} (${kind})` : `${x.name} (${kind} · ${m.name})`]);
      }
    }
    if (sheets.length) more.push({ label: 'Sprite sheets (animations matched by name)', items: sheets });
    return { own, more };
  }

  /** The view to open: your last pick if this device can do it, else the best one it can. */
  get mode() {
    const ar = this.hooks.arStatus();
    const cam = this.hooks.cameraStatus();
    const ok = { ar: ar.ok, camera: cam.ok, preview: true };
    const want = this.hooks.viewMode();
    if (want && ok[want]) return want;
    if (ar.ok) return 'ar';
    if (cam.ok && cam.phone) return 'camera';
    return 'preview';
  }

  play() {
    const s = this.selected;
    if (!s) return;
    const picks = this.choices.get(s.id) || {};
    this.hooks.stopPreview();
    this.hooks.onPlay(s, { difficulty: this.difficulty.get(s.id), choices: { ...picks }, mode: this.mode });
  }
}
