// One performance: loads the song, opens AR, camera mode or the 3D view,
// lets you place the characters, then plays the battle with the HUD
// (play/pause, seek, restart, exit, character and lighting panels).
// `this.ar` is the camera-based controller: ARMode (WebXR, room tracking)
// or CameraMode (live camera + gyroscope, for phones without WebXR AR).

import { $, h, add, clear, formatTime, formatBytes } from '../util/dom.js';
import { prepareBattle, SIDE_LABEL } from '../game/battle.js';
import { audioContext } from '../audio/player.js';
import { ARMode } from '../xr/ar.js';
import { CameraMode, PRESET_ORDER, CAMERA_PRESETS, DEFAULT_FOV } from '../xr/camera.js';
import { browserKind, OPEN_IN_BROWSER } from '../util/browser.js';
import { PreviewMode } from '../xr/preview.js';
import { CastGestures } from '../xr/gestures.js';
import { LoadError } from '../mods/model.js';
import { ENGINE_LABEL } from '../mods/library.js';
import { setIcon } from './icons.js';
import { fillIcon, toast, modal, sizeControl } from './common.js';
import { sizeKey } from '../game/sizes.js';
import { Recorder, recordingSupport, videoExtension, MAX_SECONDS } from './recorder.js';

export class Show {
  /**
   * @param {() => import('../render/world.js').World} getWorld
   * @param {object} o  { library, settings, saveSettings(), sizes, onExit() }
   */
  constructor(getWorld, o) {
    this.getWorld = getWorld;
    this.o = o;
    this.ui = $('#view-ui');
    this.active = false;
    this.ui.addEventListener('beforexrselect', (e) => e.preventDefault());
    setIcon($('#hud-exit'), 'close');
    setIcon($('#hud-cast'), 'cast');
    setIcon($('#hud-light'), 'light');
    setIcon($('#hud-restart'), 'restart');
    setIcon($('#hud-move'), 'move');
    setIcon($('#hud-play'), 'pause');
    $('#hud-exit').addEventListener('click', () => this.exit());
    $('#hud-play').addEventListener('click', () => this.togglePlay());
    $('#hud-restart').addEventListener('click', () => this.restart());
    $('#hud-move').addEventListener('click', () => this.moveCharacters());
    $('#hud-cast').addEventListener('click', () => this.togglePanel('cast'));
    $('#hud-light').addEventListener('click', () => this.togglePanel('light'));
    $('#hud-place').addEventListener('click', () => this.place());
    $('#hud-size').addEventListener('click', () => this.cycleSize());
    $('#hud-rec').addEventListener('click', () => this.toggleRecord());
    const seek = $('#hud-seek');
    seek.addEventListener('input', () => { this.seeking = true; this.showTime(this.seekValue()); });
    seek.addEventListener('change', () => { this.seeking = false; this.seekTo(this.seekValue()); });
    $('#touch-layer').addEventListener('click', () => { if (this.ar && this.ar.state === 'placing') this.place(); });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      // the page stops drawing in the background: end the video there
      if (this.recorder?.recording) this.stopRecording();
      if (this.audio?.playing) this.pause();
    });
  }

  get audio() { return this.battle?.audio || null; }

  seekValue() {
    const v = +$('#hud-seek').value / 1000;
    return v * (this.battle ? this.battle.end : 0);
  }

  /**
   * Start a song. Called from the PLAY tap: AR must be requested before any await.
   * @param {object} song
   * @param {{difficulty:string, choices:object, mode:'ar'|'camera'|'preview'}} opts
   */
  begin(song, opts) {
    if (this.active) return;
    this.active = true;
    this.song = song;
    this.opts = opts;
    this.battle = null;
    this.started = false;
    this.ended = false;
    this.seeking = false;
    this.lastShown = null;
    this.lastCountdown = null;
    audioContext(); // unlock audio inside the tap
    this.motionTries = 0;
    this.motionPending = false;
    this.updateRecButton();

    const world = this.getWorld();
    this.world = world;
    document.body.classList.add('in-view');
    document.body.classList.toggle('in-ar', opts.mode === 'ar');
    document.body.classList.toggle('in-camera', opts.mode === 'camera');
    $('#home').hidden = true;
    this.ui.hidden = false;
    $('#endcard').hidden = true;
    this.closePanel();
    $('#hud-song').textContent = song.name;
    const diff = song.difficulties.find((d) => d.id === opts.difficulty);
    $('#hud-sub').textContent = `${song.mod.name}${diff ? ` · ${diff.label}` : ''}`;
    $('#transport').hidden = true;
    $('#placebar').hidden = true;
    $('#hud-cast').hidden = true;
    $('#hud-move').title = opts.mode === 'preview' ? 'Re-center view' : 'Move characters';
    $('#hud-move').setAttribute('aria-label', $('#hud-move').title);
    this.setLoading(`Loading ${song.name}`, 'Reading the chart…', 0);
    world.clock = null;
    world.onTick = (t, dt) => this.tick(t, dt);
    world.start();

    let arStart = null;
    const st = this.o.settings;
    if (opts.mode === 'ar' || opts.mode === 'camera') {
      if (opts.mode === 'ar') {
        this.ar = new ARMode(world, this.ui);
        this.ar.sizeMode = st.sizeMode || 'auto';
      } else {
        this.ar = new CameraMode(world, { preset: st.cameraPreset, height: st.cameraHeight, fov: st.cameraFov, track: st.cameraTrack !== false, delay: st.cameraDelay });
        this.ar.addEventListener('motion', (e) => this.onMotion(e.detail));
        this.ar.addEventListener('tracking', () => this.onTracking());
        this.ar.addEventListener('lost', (e) => {
          this.pause();
          this.showError({ title: 'The camera stopped', message: e.detail, detail: 'You can watch the battle in the 3D view instead, or go back and press PLAY again.' }, true);
        });
      }
      this.ar.addEventListener('state', (e) => this.onARState(e.detail.state));
      this.ar.addEventListener('end', () => { if (this.active) this.exit(true); });
      this.ar.addEventListener('visibility', (e) => { if (e.detail === 'hidden' && this.audio?.playing) this.pause(); });
      this.ar.addEventListener('tap', () => this.togglePlay());
      this.ar.addEventListener('placerequest', () => this.place());
      arStart = this.ar.start(); // asks for the camera right now (needs the tap)
      this.gestures = new CastGestures($('#touch-layer'), {
        world,
        camera: () => this.ar.camera,
        moveGroup: true,
        enabled: () => this.ar && this.ar.state === 'placed',
        onSelect: () => this.refreshPanel(),
        onChange: (kind) => this.onArrange(kind),
      });
    } else {
      this.ar = null;
    }

    this.abort = new AbortController();
    const load = prepareBattle(this.o.library, song, {
      difficulty: opts.difficulty,
      choices: opts.choices,
      maxTextureSize: world.maxTextureSize,
      signal: this.abort.signal,
      onProgress: (label, f) => this.setLoading(null, label, f * 0.9),
    });

    if (arStart) {
      const mode = this.ar;
      arStart.then((features) => {
        if (!features.domOverlay) toast('This browser shows no buttons in AR: tap to place, tap again to pause, use Back to exit.');
      }, (err) => {
        if (!this.active || this.ar !== mode) return;
        this.arFailed = true;
        this.abort.abort();
        this.showError(mode.kind === 'camera' ? cameraError(err) : {
          title: 'AR could not start',
          message: err.name === 'NotAllowedError' ? 'Camera access was not allowed, or AR was cancelled.' : (err.message || String(err)),
          detail: 'You can watch the battle in the 3D view instead.',
        }, true);
      });
    }

    load.then(async (battle) => {
      if (!this.active || this.arFailed) { battle.dispose(); return; }
      this.battle = battle;
      battle.audio.userOffset = this.o.settings.offset || 0;
      this.updateRecButton();
      battle.audio.setVolume(this.o.settings.volume ?? 1);
      battle.audio.addEventListener('ended', () => this.onEnded());
      await world.build(battle, (label, f) => this.setLoading(null, label, 0.9 + f * 0.1), {
        sizeOf: (name) => this.o.sizes.get(sizeKey(this.o.library, battle.song.mod, name)),
      });
      if (!this.active) return;
      world.clock = () => this.idleTime();
      $('#hud-cast').hidden = false;
      if (battle.warnings.length) {
        console.warn('Song warnings:\n' + battle.warnings.join('\n'));
        toast(`${battle.warnings.length} warning${battle.warnings.length > 1 ? 's' : ''} while loading (see Characters panel).`);
      }
      this.hideLoading();
      if (this.ar) {
        this.onARState(this.ar.state);
      } else {
        this.preview = new PreviewMode(world, world.canvas, { onSelect: () => this.refreshPanel(), onChange: (k) => this.onArrange(k) });
        this.preview.start();
        this.startSong();
      }
    }, (err) => {
      if (!this.active || this.arFailed) return;
      if (err && err.name === 'AbortError') return;
      console.error(err);
      this.showError(err instanceof LoadError
        ? { title: 'This song can\'t be loaded', message: err.message, detail: err.detail, path: err.path }
        : { title: 'Something went wrong', message: err.message || String(err) });
    });
  }

  /** Loops the first beats so the characters idle-dance while you place them. */
  idleTime() {
    const b = this.battle;
    const loop = b.crochet * 4;
    return b.startTime - b.crochet * 8 + (performance.now() % loop);
  }

  // ---------------------------------------------------------------- loading / errors

  setLoading(title, label, f) {
    const box = $('#hud-loading');
    box.hidden = false;
    if (title) $('.hl-title', box).textContent = title;
    if (label) $('.hl-label', box).textContent = label;
    $('.bar i', box).style.width = `${Math.round(Math.max(0, Math.min(1, f)) * 100)}%`;
    $('.hl-error', box).hidden = true;
    $('.bar', box).hidden = false;
    $('.hl-label', box).hidden = false;
  }

  hideLoading() { $('#hud-loading').hidden = true; }

  showError(e, offerPreview = false) {
    const box = $('#hud-loading');
    box.hidden = false;
    $('.hl-title', box).textContent = e.title;
    $('.bar', box).hidden = true;
    $('.hl-label', box).hidden = true;
    const err = clear($('.hl-error', box));
    err.hidden = false;
    add(err,
      h('p', null, e.message),
      e.detail ? h('p', null, e.detail) : null,
      e.path ? h('p', { class: 'path' }, `File: ${e.path}`) : null,
      h('div', { class: 'row' },
        e.retry ? h('button', { class: 'btn', type: 'button', onclick: () => this.retry() }, 'Try again') : null,
        offerPreview ? h('button', { class: e.retry ? 'btn alt' : 'btn', type: 'button', onclick: () => this.retryInPreview() }, 'Use 3D view') : null,
        h('button', { class: 'btn ghost', type: 'button', onclick: () => this.exit() }, 'Back to songs')),
    );
    $('#hud-hint').hidden = true;
  }

  /** Start the same song again in the same mode (asks for the camera again). */
  async retry() {
    const { song, opts } = this;
    await this.exit(true, true);
    this.begin(song, opts);
  }

  async retryInPreview() {
    const { song, opts } = this;
    await this.exit(true, true);
    this.begin(song, { ...opts, mode: 'preview' });
  }

  // ---------------------------------------------------------------- AR flow

  onARState(state) {
    if (this.motionPending && state !== 'starting' && state !== 'off') this.motionDenied();
    const hint = $('#hud-hint');
    delete hint.dataset.kind;
    clearTimeout(this.trackTimer);
    const ready = !!this.battle && !!this.world.cast.slots.length;
    const camera = this.ar?.kind === 'camera';
    $('#placebar').hidden = !(state === 'placing' && ready);
    if (this.ar) $('#hud-size').textContent = this.ar.sizeLabel;
    if (state === 'starting') {
      hint.hidden = false;
      hint.innerHTML = camera ? '<span class="spin"></span>Starting the camera… tap Allow when asked' : '<span class="spin"></span>Starting the camera…';
    } else if (state === 'scanning') {
      hint.hidden = false;
      if (camera) hint.textContent = 'Point your phone down at the floor';
      else hint.innerHTML = '<span class="spin"></span>Point at the floor and move your phone slowly';
    } else if (state === 'placing') {
      hint.hidden = false;
      hint.textContent = ready ? 'Tap to put the characters here' : 'Floor found! Loading the characters…';
    } else if (state === 'placed') {
      hint.hidden = true;
      $('#transport').hidden = !this.battle;
      if (camera && !this.cameraTipShown) {
        this.cameraTipShown = true;
        const sideways = this.ar.crowded && innerHeight > innerWidth ? ' Hold the phone sideways to see everyone.' : '';
        toast(!this.ar.motion.tracking ? `Drag the floor to move everyone, pinch to resize.${sideways}`
          : this.ar.track ? `Walk around them! Move smoothly and keep some floor in view.${sideways}`
            : `Turn your phone to look around.${sideways} Drag the floor to move everyone.`, '', 7000);
      }
      this.onTracking();
      if (this.battle && !this.started) this.startSong();
    }
  }

  /** Camera mode: the floor tracking got sure or unsure of where you are. */
  onTracking() {
    clearTimeout(this.trackTimer);
    const cam = this.ar?.kind === 'camera' ? this.ar : null;
    const hint = $('#hud-hint');
    const lost = cam && cam.state === 'placed' && cam.walking === 'weak';
    if (!lost) {
      if (hint.dataset.kind === 'tracking') { hint.hidden = true; delete hint.dataset.kind; }
    } else {
      // only if it stays lost for a moment (a quick swing of the phone is fine)
      this.trackTimer = setTimeout(() => {
        if (!this.ar || this.ar.walking !== 'weak' || this.ar.state !== 'placed') return;
        hint.hidden = false;
        hint.dataset.kind = 'tracking';
        hint.textContent = 'Point at the floor: it needs a little pattern and light to follow your steps';
      }, 1500);
    }
    if (this.panel === 'light') this.refreshPanel();
  }

  /** Camera mode: motion access was refused. Explain, and offer to ask again (in a new tap). */
  motionDenied() {
    const cam = this.ar;
    if (!cam || cam.kind !== 'camera' || this.motionModal?.el.isConnected || this.arFailed) return;
    // once the camera runs (not over the camera prompt, nor if the camera fails)
    if (cam.state === 'starting' || cam.state === 'off') { this.motionPending = true; return; }
    this.motionPending = false;
    const { ios } = browserKind();
    const first = !this.motionTries;
    const how = cam.motion.blocked && first
      ? `${ios ? 'Safari' : 'The browser'} couldn't ask for it. Tap Try again, then Allow.`
      : ios
        ? 'Tap Try again, then Allow. If Safari doesn\'t ask: close this tab, open the page again, press PLAY and tap Allow. Still not asking? In Settings › Apps › Safari › Advanced › Website Data, delete this site, then open the page again.'
        : 'Tap Try again and allow motion sensors. If the browser doesn\'t ask, allow Motion sensors in the site settings (the icon next to the address).';
    this.motionModal = modal('Motion access is off', [
      h('p', null, 'Motion access lets the view turn with your phone and follow your steps. Without it, the camera and the characters still work, but the view stays fixed.'),
      h('p', null, how),
    ], [
      // the motion prompt must be requested inside this tap
      { label: 'Try again', onClick: () => { this.motionModal = null; this.motionTries++; if (this.ar === cam) cam.motion.start(); } },
      { label: 'Continue without', cls: 'small ghost', onClick: () => { this.motionModal = null; } },
    ]);
  }

  /** Camera mode: the phone's motion sensors answered. */
  onMotion(state) {
    if (state === 'denied') {
      this.motionDenied();
    } else if (state === 'unavailable') {
      toast('No motion sensor found, so the view won\'t turn with your phone. The camera and characters still work.', '', 6000);
    }
    if (this.panel === 'light') this.refreshPanel();
  }

  place() {
    if (!this.ar || !this.battle || !this.world.cast.slots.length) return;
    this.ar.place();
  }

  cycleSize() {
    if (!this.ar) return;
    if (this.ar.kind === 'camera') {
      this.ar.setPreset(PRESET_ORDER[(PRESET_ORDER.indexOf(this.ar.preset) + 1) % PRESET_ORDER.length]);
      this.o.settings.cameraPreset = this.ar.preset;
      delete this.o.settings.cameraHeight;
    } else {
      const order = ['auto', 'life', 'table'];
      this.ar.sizeMode = order[(order.indexOf(this.ar.sizeMode) + 1) % order.length];
      this.o.settings.sizeMode = this.ar.sizeMode;
    }
    this.o.saveSettings();
    $('#hud-size').textContent = this.ar.sizeLabel;
  }

  moveCharacters() {
    if (this.ar) {
      this.ar.replace();
      $('#transport').hidden = false;
    } else if (this.preview) {
      this.preview.frame();
    }
  }

  onArrange(kind) {
    // after moving everyone in AR, re-anchor at the new spot
    if (this.ar && kind === 'group-end') this.ar.requestAnchor();
    // a character resized by pinching / scrolling keeps that size
    const sel = this.world?.cast.selected;
    if (sel && (kind === 'pinch-end' || kind === 'wheel')) this.saveSize(sel);
    if (this.panel === 'cast') this.refreshPanel();
  }

  // ---------------------------------------------------------------- song control

  startSong() {
    const b = this.battle;
    if (!b) return;
    this.started = true;
    this.ended = false;
    $('#endcard').hidden = true;
    $('#transport').hidden = false;
    b.audio.play(b.startTime, { countdown: true, crochet: b.crochet });
    this.world.clock = () => b.audio.position;
    this.updatePlayIcon();
  }

  togglePlay() {
    const a = this.audio;
    if (!a) return;
    if (!this.started) { this.startSong(); return; }
    if (this.ended) { this.restart(); return; }
    if (a.playing) this.pause(); else { a.play(); this.updatePlayIcon(); }
  }

  pause() {
    this.audio?.pause();
    this.updatePlayIcon();
  }

  restart() {
    if (!this.battle) return;
    if (this.ar && this.ar.state !== 'placed') return;
    this.startSong();
  }

  seekTo(ms) {
    if (!this.battle) return;
    this.ended = false;
    $('#endcard').hidden = true;
    if (!this.started) { this.started = true; this.world.clock = () => this.battle.audio.position; }
    this.audio.seek(Math.max(0, ms));
    this.updatePlayIcon();
  }

  updatePlayIcon() {
    const playing = !!this.audio?.playing;
    setIcon($('#hud-play'), playing ? 'pause' : 'play');
    $('#hud-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  onEnded() {
    this.ended = true;
    // the video ends a moment after the song
    if (this.recorder?.recording) setTimeout(() => this.stopRecording(), 1200);
    this.updatePlayIcon();
    const card = clear($('#endcard'));
    card.hidden = false;
    card.append(
      h('h2', null, 'Song cleared!'),
      h('p', null, `${this.song.name} · ${this.song.mod.name}`),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => this.restart() }, 'Play again'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => this.exit() }, 'Songs')),
    );
  }

  // ---------------------------------------------------------------- recording

  /** The record button: start, or stop and offer the video. */
  toggleRecord() {
    if (this.recorder?.recording) { this.stopRecording(); return; }
    if (!this.active || !this.battle || this.recorder?.state === 'stopping') return;
    if (this.ar?.kind === 'ar') {
      toast('Full AR can\'t be recorded here: the browser keeps the camera picture private. Use your phone\'s screen recording, or Camera mode.', 'err', 7000);
      return;
    }
    const sup = recordingSupport();
    if (!sup.ok) { toast(sup.reason, 'err'); return; }
    if (!this.recorder || this.recorder.world !== this.world) this.recorder = new Recorder(this.world);
    try {
      this.recorder.start({
        video: this.ar?.kind === 'camera' ? this.ar.video : null,
        audio: { ctx: this.audio.ctx, node: this.audio.master },
      });
    } catch (err) {
      console.error(err);
      toast(`The recording couldn't start: ${err.message || err}`, 'err');
      return;
    }
    this.recSong = this.song;
    this.updateRecButton();
    toast('Recording. Tap the red button to stop.', '', 2500);
  }

  async stopRecording() {
    const rec = this.recorder;
    if (!rec?.recording) return;
    const song = this.recSong;
    const done = rec.stop();
    this.updateRecButton();
    let result = null;
    try { result = await done; } catch (err) { console.error(err); }
    this.updateRecButton();
    if (!result) { toast('Nothing was recorded.', 'err'); return; }
    this.showRecording(result, song);
  }

  updateRecButton() {
    const b = $('#hud-rec');
    const r = this.recorder;
    const on = !!r?.recording;
    b.classList.toggle('recording', on);
    b.disabled = r?.state === 'stopping' || (!on && !this.battle);
    const label = on ? 'Stop recording' : 'Record';
    b.setAttribute('aria-label', label);
    b.title = label;
    clearInterval(this.recTimer);
    if (!on) return;
    const tick = () => {
      const sec = r.elapsed;
      $('.rec-time', b).textContent = formatTime(sec * 1000);
      if (sec >= MAX_SECONDS) this.stopRecording();
    };
    tick();
    this.recTimer = setInterval(tick, 250);
  }

  /** The finished video: watch it, save it (to Photos, through the share sheet) or download it. */
  showRecording({ blob, type, seconds }, song) {
    if (this.active && this.audio?.playing) this.pause();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const base = (song?.name || 'battle').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'battle';
    const name = `fnf-ar-${base}-${stamp}.${videoExtension(type)}`;
    const file = new File([blob], name, { type });
    const url = URL.createObjectURL(blob);
    let canShare = false;
    try { canShare = !!navigator.canShare?.({ files: [file] }); } catch (_) { /* no file sharing */ }
    const { ios } = browserKind();
    const video = h('video', { class: 'rec-preview', src: url, controls: true, playsinline: true });
    video.playsInline = true;
    const tip = canShare && ios ? ' Tap Save or share, then Save Video to put it in Photos.' : '';
    const download = () => {
      const a = h('a', { href: url, download: name, style: { display: 'none' } });
      document.body.append(a);
      a.click();
      a.remove();
      return true; // keep the dialog open
    };
    const box = modal('Your video', [
      video,
      h('p', { class: 'note' }, `${formatTime(seconds * 1000)} · ${formatBytes(blob.size)}${tip ? `.${tip}` : ''}`),
    ], [
      ...(canShare ? [{
        label: 'Save or share',
        // the share sheet must be opened inside this tap
        onClick: () => { navigator.share({ files: [file], title: song?.name || 'FNF AR' }).catch(() => {}); return true; },
      }] : []),
      { label: 'Download', cls: canShare ? 'small alt' : 'small', onClick: download },
      { label: 'Done', cls: 'small ghost', onClick: () => { video.pause(); setTimeout(() => URL.revokeObjectURL(url), 1000); } },
    ]);
    box.el.classList.add('rec-modal');
    this.recModal = box;
  }

  // ---------------------------------------------------------------- per frame HUD

  showTime(ms) {
    const b = this.battle;
    if (!b) return;
    const cur = Math.max(0, ms);
    const label = formatTime(cur);
    if (label !== this.lastShown) {
      this.lastShown = label;
      $('#t-cur').textContent = label;
      $('#t-end').textContent = formatTime(b.end);
    }
  }

  tick(t) {
    const b = this.battle;
    if (!b || !this.started) return;
    if (!this.seeking) {
      this.showTime(t);
      const f = Math.max(0, Math.min(1, t / b.end));
      const seek = $('#hud-seek');
      const v = Math.round(f * 1000);
      if (+seek.value !== v) { seek.value = String(v); seek.style.setProperty('--p', `${f * 100}%`); }
    }
    // 3, 2, 1, GO!
    let k = null;
    if (t < 0 && this.audio.playing) {
      const beat = Math.floor(t / b.crochet); // -4..-1
      if (beat >= -4 && beat <= -1) k = beat + 4;
    }
    if (k !== this.lastCountdown) {
      this.lastCountdown = k;
      const box = clear($('#countdown'));
      if (k !== null) {
        box.style.setProperty('--beat', `${b.crochet / 1000}s`);
        const imgs = [null, b.countdown.ready, b.countdown.set, b.countdown.go];
        const text = ['3', 'Ready?', 'Set', 'Go!'];
        box.append(imgs[k] ? h('img', { class: 'cd', src: imgs[k], alt: text[k] }) : h('div', { class: 'cd' }, text[k]));
      }
    }
    if (this.panel === 'light' && performance.now() - (this.panelRefresh || 0) > 600) this.refreshPanel();
  }

  // ---------------------------------------------------------------- panels

  togglePanel(name) {
    if (this.panel === name) { this.closePanel(); return; }
    this.panel = name;
    $('#hud-cast').classList.toggle('on', name === 'cast');
    $('#hud-light').classList.toggle('on', name === 'light');
    this.refreshPanel();
  }

  closePanel() {
    this.panel = null;
    $('#panel').hidden = true;
    $('#hud-cast').classList.remove('on');
    $('#hud-light').classList.remove('on');
  }

  refreshPanel() {
    const box = $('#panel');
    if (!this.panel || !this.world) { box.hidden = true; return; }
    this.panelRefresh = performance.now();
    if (this.panel === 'light' && box.contains(document.activeElement) && document.activeElement.type === 'range') return;
    clear(box);
    box.hidden = false;
    if (this.panel === 'cast') this.renderCastPanel(box);
    else this.renderLightPanel(box);
  }

  /** Remember a slot's current size for the character it shows. */
  saveSize(slot) {
    const cast = this.world.cast;
    const e = slot.active || cast.entryAt(slot, 0);
    if (!e || !this.battle) return;
    e.size = this.o.sizes.set(sizeKey(this.o.library, this.battle.song.mod, e.name), slot.user.scale);
  }

  renderCastPanel(box) {
    const cast = this.world.cast;
    box.append(h('h3', null, 'Characters'));
    box.append(h('p', { class: 'note' }, this.ar
      ? 'Drag a character to move it. Pinch to resize, twist with two fingers to turn. Drag the floor to move everyone.'
      : 'Drag a character to move it; select one and pinch or scroll to resize. Drag elsewhere to look around.'));
    for (const s of cast.slots) {
      const entry = s.active || s.entries.values().next().value;
      if (!entry) continue;
      const icon = h('div', { class: 'hicon' });
      fillIcon(icon, this.o.library, entry.actor.assets.mod || this.song.mod, entry.actor.assets.def.healthIcon || entry.actor.assets.def.name);
      const vis = h('input', { type: 'checkbox', 'aria-label': `Show ${entry.actor.assets.def.name}`, checked: s.hidden ? undefined : true, onchange: (e) => { s.hidden = !e.target.checked; cast.updateCatcher(); } });
      const size = sizeControl({
        value: s.user.scale, name: entry.actor.assets.def.name,
        onInput: (v) => { cast.setSlotSize(s, v); this.saveSize(s); },
      });
      const row = h('div', { class: `castrow${cast.selected === s ? ' sel' : ''}`, onclick: (e) => {
        if (e.target.closest('input, button, .sizectl')) return;
        cast.selected = cast.selected === s ? null : s;
        this.refreshPanel();
      } },
      icon,
      h('div', null, h('div', { class: 'nm' }, entry.actor.assets.def.name), h('div', { class: 'sd' }, s.label || SIDE_LABEL[s.side] || s.side)),
      h('label', { class: 'toggle', title: 'Show' }, vis, h('i')),
      size);
      box.append(row);
    }
    box.append(h('div', { class: 'row', style: { display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' } },
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => { cast.resetUser(); this.refreshPanel(); } }, 'Reset positions'),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => { for (const s of cast.slots) { cast.setSlotSize(s, 1); this.saveSize(s); } this.refreshPanel(); } }, 'Normal sizes'),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => { cast.setYaw(0); if (!this.ar) cast.setScale(1); this.refreshPanel(); } }, 'Reset turn')));
    if (this.battle?.warnings.length) {
      box.append(h('h4', null, 'Loading notes'), h('ul', { class: 'warnlist' }, this.battle.warnings.map((w) => h('li', null, w))));
    }
    const b = this.battle;
    if (b) {
      box.append(h('h4', null, 'Song'), h('div', { class: 'kv' },
        h('b', null, 'Engine'), h('span', null, ENGINE_LABEL[this.song.engine] || this.song.engine),
        h('b', null, 'BPM'), h('span', null, String(Math.round(b.chart.bpm * 100) / 100)),
        h('b', null, 'Music'), h('span', null, [b.audioFiles.inst, ...b.audioFiles.vocals].map((p) => p.split('/').pop()).join(', '))));
    }
  }

  renderLightPanel(box) {
    const L = this.world.lighting;
    const info = L.info();
    const src = { xr: 'Measured by the camera (ARCore)', room: this.ar ? 'Default (waiting for the camera estimate)' : 'Studio light', camera: 'Estimated from the camera picture', manual: 'Manual' }[info.source] || info.source;
    const occ = this.world.occlusion;
    const cam = this.ar?.kind === 'camera' ? this.ar : null;
    const occText = !this.ar || cam ? 'Only in full AR' : !this.ar.features.depth ? 'Not supported on this device' : !occ.enabled ? 'Off' : occ.calibrated ? 'On' : 'Calibrating…';
    box.append(h('h3', null, 'Light & sync'),
      h('div', { class: 'kv' },
        h('b', null, 'Light'), h('span', null, src),
        h('b', null, 'Color'), h('span', null, h('span', { class: 'swatch', style: { background: kelvinCss(info.kelvin) } }), `${info.kelvin} K`),
        h('b', null, 'Direction'), h('span', null, `${info.azimuth}° around, ${info.elevation}° up`),
        h('b', null, 'Reflections'), h('span', null, info.reflections ? 'Real environment' : 'Off'),
        h('b', null, 'Occlusion'), h('span', null, occText)));

    const slider = (label, min, max, step, value, fmt, oninput) => {
      const val = h('span', { class: 'val' }, fmt(value));
      return h('div', { class: 'prow' }, h('span', null, label),
        h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), 'aria-label': label,
          oninput: (e) => { val.textContent = fmt(+e.target.value); oninput(+e.target.value); } }), val);
    };
    const toggle = (label, checked, onchange) => h('div', { class: 'prow' }, h('span', null, label),
      h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: checked ? true : undefined, 'aria-label': label, onchange: (e) => onchange(e.target.checked) }), h('i')));

    if (cam) {
      const st = this.o.settings;
      const motion = { tracking: cam.motion.source === 'sensor' ? 'Gyroscope' : 'Motion sensor', starting: 'Starting…', denied: 'Not allowed', unavailable: 'No sensor (view is fixed)', off: 'Off' }[cam.motion.state] || cam.motion.state;
      const f = cam.follower;
      const walking = !cam.track ? 'Off'
        : !cam.motion.tracking ? 'Needs the motion sensor'
          : { ok: `Followed (${f.inliers} floor points)`, weak: 'Lost: point at the floor', starting: 'Starting…', off: 'Off' }[cam.walking] || cam.walking;
      add(box, h('h4', null, 'Camera'),
        h('div', { class: 'kv' }, h('b', null, 'Turning'), h('span', null, motion), h('b', null, 'Walking'), h('span', null, walking)),
        toggle('Follow my steps', cam.track, (v) => { cam.setTracking(v); st.cameraTrack = v; this.o.saveSettings(); this.refreshPanel(); }),
        h('div', { class: 'prow stack' }, h('span', null, 'Where you hold the phone'), h('div', { class: 'modes small', role: 'group', 'aria-label': 'Where you hold the phone' },
          ...PRESET_ORDER.map((p) => h('button', { type: 'button', 'aria-pressed': String(cam.preset === p && !cam.customHeight), onclick: () => {
            cam.setPreset(p); st.cameraPreset = p; delete st.cameraHeight; this.o.saveSettings();
            $('#hud-size').textContent = cam.sizeLabel; this.refreshPanel();
          } }, CAMERA_PRESETS[p].label)))),
        slider('Phone height', 0.1, 2.2, 0.05, cam.height, (v) => `${v.toFixed(2)} m`, (v) => { cam.setHeight(v); st.cameraHeight = cam.customHeight; this.o.saveSettings(); }),
        slider('Camera angle', 40, 100, 1, cam.fov, (v) => `${Math.round(v)}°`, (v) => { cam.setFov(v); st.cameraFov = v === DEFAULT_FOV ? undefined : v; this.o.saveSettings(); }),
        slider('Camera delay', 0, 200, 5, Math.round(cam.renderDelay), (v) => `${v} ms`, (v) => { cam.delay = v; st.cameraDelay = v; this.o.saveSettings(); }),
        h('p', { class: 'note' }, 'Phone height is how high you hold the phone above the floor or table the characters stand on: it sets their size and distance. If they slide when you turn the phone slowly, adjust the camera angle; if they wobble when you turn it quickly, the camera delay.'));
    }

    add(box, h('h4', null, 'Look'),
      toggle('Shadows', this.world.cast.showShadows, (v) => { this.world.cast.showShadows = v; }),
      this.ar && this.ar.features.depth ? toggle('Hide behind real objects', occ.enabled, (v) => { occ.enabled = v; if (!v) occ.active = false; }) : null,
      slider('Brightness', 0.4, 2, 0.05, L.userExposure, (v) => `${Math.round(v * 100)}%`, (v) => { L.userExposure = v; }),
      toggle('Set light by hand', L.manual.enabled, (v) => { L.manual.enabled = v; if (!v) { if (!L.xr) L.setRoomDefault(); } this.refreshPanel(); }));
    if (L.manual.enabled) {
      const m = L.manual;
      box.append(
        slider('Direction', 0, 360, 1, m.azimuth, (v) => `${v}°`, (v) => { m.azimuth = v; }),
        slider('Height', 10, 90, 1, m.elevation, (v) => `${v}°`, (v) => { m.elevation = v; }),
        slider('Strength', 0.2, 2, 0.05, m.intensity, (v) => `${Math.round(v * 100)}%`, (v) => { m.intensity = v; }),
        slider('Warmth', 2000, 9000, 100, m.kelvin, (v) => `${v} K`, (v) => { m.kelvin = v; }));
    }
    const a = this.audio;
    box.append(h('h4', null, 'Sound'),
      slider('Volume', 0, 1, 0.01, this.o.settings.volume ?? 1, (v) => `${Math.round(v * 100)}%`, (v) => { this.o.settings.volume = v; a?.setVolume(v); this.o.saveSettings(); }),
      slider('Sync offset', -300, 300, 5, this.o.settings.offset || 0, (v) => `${v > 0 ? '+' : ''}${v} ms`, (v) => { this.o.settings.offset = v; if (a) a.userOffset = v; this.o.saveSettings(); }),
      h('p', { class: 'note' }, 'If the characters move before the beat you hear (e.g. with Bluetooth headphones), raise the sync offset.'));
  }

  // ---------------------------------------------------------------- exit

  async exit(fromSessionEnd = false, keepWorld = false) {
    if (!this.active) return;
    if (this.recorder?.recording) this.stopRecording(); // the video is offered on the song list
    this.active = false;
    clearTimeout(this.trackTimer);
    this.motionModal?.close();
    this.motionModal = null;
    this.abort?.abort();
    this.closePanel();
    this.gestures?.dispose();
    this.gestures = null;
    this.preview?.stop();
    this.preview = null;
    const ar = this.ar;
    this.ar = null;
    // camera mode has no session that ends by itself: always close the camera
    if (ar && (!fromSessionEnd || ar.kind === 'camera')) await ar.end();
    ar?.reticle.removeFromParent();
    const w = this.world;
    if (w) {
      w.clock = null;
      w.onTick = null;
      w.onFrame = null;
      w.clearBattle();
      w.cast.selected = null;
      w.cast.setScale(1);
      w.cast.setYaw(0);
      if (!keepWorld) w.stop();
    }
    if (this.battle) { this.battle.dispose(); this.battle = null; }
    $('#countdown').textContent = '';
    $('#hud-hint').hidden = true;
    $('#hud-loading').hidden = true;
    $('#endcard').hidden = true;
    this.arFailed = false;
    this.ui.hidden = true;
    document.body.classList.remove('in-view', 'in-ar', 'in-camera');
    if (!keepWorld) this.o.onExit();
  }
}

/** What to say when camera mode can't open the camera. */
function cameraError(err) {
  const name = err && err.name;
  const { ios, inApp } = browserKind();
  const refused = name === 'NotAllowedError' || name === 'SecurityError';
  let message = refused
    ? ios
      ? 'Camera access was not allowed. Tap Try again, then Allow. If Safari doesn\'t ask: reload the page, or go to Settings › Apps › Safari › Camera and choose Ask or Allow.'
      : 'Camera access was not allowed. Allow the camera for this page (tap the icon next to the address, or in your browser\'s site settings) and tap Try again.'
    : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'No camera was found on this device.'
      : name === 'NotReadableError' || name === 'AbortError' ? 'The camera is busy: another app or tab may be using it. Close it and tap Try again.'
        : (err && err.message) || String(err);
  if (inApp && refused) message += ` ${OPEN_IN_BROWSER}`;
  return { title: 'The camera could not start', message, detail: 'You can watch the battle in the 3D view instead.', retry: true };
}

function kelvinCss(k) {
  // rough blackbody tint for the swatch
  const t = Math.max(1000, Math.min(12000, k)) / 100;
  const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * Math.pow(t - 60, -0.0755);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  const c = (x) => Math.round(Math.max(0, Math.min(255, x)));
  return `rgb(${c(r)},${c(g)},${c(b)})`;
}
