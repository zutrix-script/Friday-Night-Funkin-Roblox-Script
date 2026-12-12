// FNF AR - app entry. Opens on the song selection screen; nothing starts
// (no camera, no music) until you pick a song and press PLAY.

import { $, h } from './util/dom.js';
import { ModLibrary, ENGINE_LABEL } from './mods/library.js';
import {
  canPickDirectory, canUploadDirectory, vfsFromDirectoryHandle, vfsFromFileList, vfsFromZip,
  rememberHandle, recallHandle, forgetHandle, ensureReadPermission, pickDirectory,
} from './vfs/sources.js';
import { HomeScreen } from './ui/home.js';
import { Show } from './ui/show.js';
import { Preview } from './audio/preview.js';
import { checkARSupport } from './xr/ar.js';
import { checkCameraSupport } from './xr/camera.js';
import { toast, modal, forgetIcons } from './ui/common.js';
import { setIcon } from './ui/icons.js';
import { World } from './render/world.js';
import { formatBytes } from './util/dom.js';
import { CharacterSizes } from './game/sizes.js';

// ---------------------------------------------------------------- settings

const SETTINGS_KEY = 'fnf-ar-settings';
const settings = (() => {
  try { return { volume: 1, offset: 0, sizeMode: 'auto', ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch (_) { return { volume: 1, offset: 0, sizeMode: 'auto' }; }
})();
const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) { /* private mode */ } };

// ---------------------------------------------------------------- state

const library = new ModLibrary();
const preview = new Preview();
preview.volume = 0.8 * (settings.volume ?? 1);
const ar = { checked: false, ok: false, reason: '' };
const camera = checkCameraSupport();
let world = null;
let previewSong = null;

function getWorld() {
  if (!world) world = new World($('#gl'));
  return world;
}

// one remembered size per character (song panel, sheet viewer, in-game panel)
const sizes = new CharacterSizes();

const home = new HomeScreen(library, {
  onPlay: (song, opts) => play(song, opts),
  onPreview: (song) => listen(song),
  stopPreview: () => { preview.stop(); previewSong = null; },
  isPreviewing: (song) => previewSong === song && preview.playingKey === song.id,
  arStatus: () => ar,
  cameraStatus: () => camera,
  viewMode: () => settings.viewMode || null,
  setViewMode: (m) => { settings.viewMode = m; saveSettings(); },
  sizes,
});

const show = new Show(getWorld, {
  library,
  settings,
  saveSettings,
  sizes,
  onExit: () => home.show(),
});

// ---------------------------------------------------------------- AR support

checkARSupport().then((r) => {
  Object.assign(ar, r, { checked: true });
  const pill = $('#ar-status');
  const cam = camera.ok && camera.phone;
  pill.textContent = r.ok ? 'AR ready' : cam ? 'Camera mode' : camera.ok ? 'No AR · camera or 3D' : 'No AR here · 3D view';
  pill.className = `pill ${r.ok || cam ? 'ok' : 'no'}`;
  pill.title = r.ok ? 'This device can place the characters in your room.'
    : `${r.reason}${camera.ok ? ' Camera mode shows the characters over your camera and turns with your phone.' : ` ${camera.reason}`}`;
  home.renderDetails();
});

// ---------------------------------------------------------------- opening folders

function setScanStatus(text) {
  const el = $('#scan-status');
  el.hidden = !text;
  el.textContent = text || '';
}

async function addVfs(promiseOrVfs) {
  let vfs;
  try {
    vfs = await promiseOrVfs;
  } catch (err) {
    setScanStatus('');
    if (err && err.name === 'AbortError') return;
    modal('Could not open that', h('p', null, err.message || String(err)));
    return;
  }
  setScanStatus(`Looking for songs in ${vfs.label}…`);
  try {
    const r = await library.addSource(vfs);
    setScanStatus('');
    const sheetText = r.sheets ? `${r.sheets} sprite sheet${r.sheets === 1 ? '' : 's'}${r.characterSheets ? ` (${r.characterSheets} character${r.characterSheets === 1 ? '' : 's'})` : ''}` : '';
    if (!r.songs && r.sheets) {
      // a character pack (no songs): show what's in it
      toast(`No songs in "${vfs.label}", but found ${sheetText}. Put them in any song from the Sprite sheets tab.`);
      home.tab = 'sheets';
    } else if (!r.songs) {
      const notes = library.issues.filter((i) => i.path === vfs.label || !i.path).slice(-6);
      modal(`No songs found in "${vfs.label}"`, h('div', null,
        h('p', null, `${vfs.files.size} files were checked, but no songs with charts and music were found.`),
        h('ul', { class: 'connect-notes' },
          h('li', null, 'Pick the folder that contains "assets" (and "mods"), or a single mod folder (it has "data" or "songs" inside).'),
          h('li', null, 'Songs need a chart (data/<song>/<song>.json or V-Slice/Codename charts) and an Inst audio file.'),
          ...notes.map((n) => h('li', null, `${n.message}${n.detail ? `: ${n.detail}` : ''}`)))));
    } else {
      toast(`Found ${r.songs} song${r.songs === 1 ? '' : 's'} in ${r.playableMods} mod${r.playableMods === 1 ? '' : 's'}${sheetText ? `, and ${sheetText}` : ''}.`);
    }
    home.render();
  } catch (err) {
    setScanStatus('');
    console.error(err);
    modal('Could not read the mods', h('p', null, err.message || String(err)));
  }
}

async function openPicked() {
  let handle;
  try {
    handle = await pickDirectory();
  } catch (err) {
    if (err && err.name === 'AbortError') return; // cancelled
    toast(err.message || String(err), 'err');
    return;
  }
  rememberHandle(handle);
  setScanStatus(`Reading ${handle.name}…`);
  await addVfs(vfsFromDirectoryHandle(handle, (n) => setScanStatus(`Reading ${handle.name}… ${n} files`)));
  refreshReopen();
}

async function refreshReopen() {
  const btn = $('#btn-reopen');
  const hnd = canPickDirectory() ? await recallHandle() : null;
  btn.hidden = !hnd || library.sources.some((s) => s.kind === 'folder' && s.label === hnd.name);
  if (hnd) {
    btn.textContent = `Reopen "${hnd.name}"`;
    btn.onclick = async () => {
      try {
        if (!(await ensureReadPermission(hnd))) { toast('Permission to read the folder was not given.', 'err'); return; }
      } catch (err) {
        toast(`The folder can't be opened again: ${err.message}. Choose it again.`, 'err');
        forgetHandle();
        btn.hidden = true;
        return;
      }
      setScanStatus(`Reading ${hnd.name}…`);
      await addVfs(vfsFromDirectoryHandle(hnd, (n) => setScanStatus(`Reading ${hnd.name}… ${n} files`)));
      refreshReopen();
    };
  }
}

function setupConnect() {
  const isAndroid = /Android/i.test(navigator.userAgent);
  $('#note-android').hidden = !isAndroid;
  const pick = $('#btn-pick');
  if (canPickDirectory()) {
    pick.addEventListener('click', openPicked);
  } else {
    pick.hidden = true;
    $('#lbl-upload').hidden = !canUploadDirectory();
  }
  $('#inp-folder').addEventListener('change', async (e) => {
    const files = e.target.files;
    if (!files || !files.length) return;
    setScanStatus(`Reading ${files.length} files…`);
    await addVfs(vfsFromFileList(files));
    e.target.value = '';
  });
  $('#inp-zip').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    for (const f of files) {
      setScanStatus(`Opening ${f.name} (${formatBytes(f.size)})…`);
      await addVfs(vfsFromZip(f));
    }
    e.target.value = '';
  });
  $('#btn-add').addEventListener('click', () => {
    const body = h('div', { class: 'connect-actions' },
      canPickDirectory()
        ? h('button', { class: 'btn', type: 'button', onclick: () => { m.close(); openPicked(); } }, 'Choose a folder')
        : (canUploadDirectory() ? h('button', { class: 'btn', type: 'button', onclick: () => { m.close(); $('#inp-folder').click(); } }, 'Choose a folder') : null),
      h('button', { class: 'btn alt', type: 'button', onclick: () => { m.close(); $('#inp-zip').click(); } }, 'Open a .zip'));
    const m = modal('Add mods', [h('p', { class: 'note' }, 'Add another FNF folder, a mod folder or a .zip. Songs from all of them are listed together.'), body], [{ label: 'Cancel', cls: 'small ghost' }]);
  });
  refreshReopen();
}

// ---------------------------------------------------------------- dialogs

function showMods() {
  const body = h('div', null);
  const render = () => {
    body.replaceChildren();
    for (const src of library.sources) {
      body.append(h('div', { class: 'srcrow' },
        h('span', null, `${src.kind === 'zip' ? 'Zip' : 'Folder'}: ${src.label} (${src.files.size} files)`),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => { library.removeSource(src); forgetIcons(); render(); home.render(); } }, 'Remove')));
      const mods = library.mods.filter((m) => m.vfs === src);
      body.append(h('ul', { class: 'modlist' }, mods.map((m) => h('li', null,
        h('div', { class: 'mn' }, m.name),
        h('div', { class: 'ms' }, `${ENGINE_LABEL[m.engine] || m.engine} · ${m.songCount} song${m.songCount === 1 ? '' : 's'} · ${m.sheetCount || 0} sprite sheet${m.sheetCount === 1 ? '' : 's'}${m.isBase ? ' · base game' : ''}`),
        m.description ? h('div', { class: 'note' }, m.description) : null,
        m.issues && m.issues.length ? h('ul', { class: 'issues' }, m.issues.slice(0, 8).map((i) => h('li', null, `${i.message}${i.detail ? `: ${i.detail}` : ''}`))) : null))));
    }
    if (!library.sources.length) body.append(h('p', { class: 'note' }, 'No folders open.'));
  };
  render();
  modal('Mods', body, [
    { label: 'Show all songs', cls: 'small ghost', onClick: () => { home.filterMod = 'all'; home.render(); } },
    { label: 'Close' },
  ]);
}

function showSettings() {
  const val = (v) => `${v > 0 ? '+' : ''}${v} ms`;
  const offVal = h('span', { class: 'val' }, val(settings.offset || 0));
  const volVal = h('span', { class: 'val' }, `${Math.round((settings.volume ?? 1) * 100)}%`);
  const body = h('div', null,
    h('div', { class: 'prow' }, h('span', null, 'Music volume'),
      h('input', { type: 'range', min: '0', max: '1', step: '0.01', value: String(settings.volume ?? 1), 'aria-label': 'Music volume',
        oninput: (e) => { settings.volume = +e.target.value; volVal.textContent = `${Math.round(settings.volume * 100)}%`; preview.volume = 0.8 * settings.volume; saveSettings(); } }), volVal),
    h('div', { class: 'prow' }, h('span', null, 'Audio sync offset'),
      h('input', { type: 'range', min: '-300', max: '300', step: '5', value: String(settings.offset || 0), 'aria-label': 'Audio sync offset',
        oninput: (e) => { settings.offset = +e.target.value; offVal.textContent = val(settings.offset); saveSettings(); } }), offVal),
    h('p', { class: 'note' }, 'Raise the offset if characters move before you hear the beat (Bluetooth headphones add delay).'),
    h('h4', { class: 'd-label', style: { marginTop: '16px' } }, 'Your files'),
    h('p', { class: 'note' }, 'Mod folders are opened read-only and stay on this device. This app never uploads, changes or deletes them.'),
    canPickDirectory() ? h('button', { class: 'btn small ghost', type: 'button', onclick: async () => { await forgetHandle(); refreshReopen(); toast('The saved folder was forgotten.'); } }, 'Forget saved folder') : null,
    h('h4', { class: 'd-label', style: { marginTop: '16px' } }, 'About'),
    h('p', { class: 'note' }, 'A fan-made viewer for Friday Night Funkin\' mods. Friday Night Funkin\' is by ninjamuffin99, PhantomArcade, evilsk8r and kawaisprite; mods belong to their creators. Characters, art and music come only from the files you open. Built with three.js (MIT); fonts Luckiest Guy (Apache 2.0) and VT323 (OFL).'));
  modal('Settings', body);
}

// ---------------------------------------------------------------- song preview / play

async function listen(song) {
  const files = library.findAudio(song, null, null);
  if (!files.inst) throw new Error(`No music file found for "${song.name}".`);
  const blob = await song.mod.vfs.blob(files.inst);
  previewSong = song;
  await preview.play(song.id, blob, 0.25);
}

function play(song, opts) {
  try {
    show.begin(song, opts);
  } catch (err) {
    console.error(err);
    document.body.classList.remove('in-view', 'in-ar', 'in-camera');
    $('#home').hidden = false;
    $('#view-ui').hidden = true;
    show.active = false;
    modal('Can\'t start', h('p', null, err.message || String(err)));
  }
}

// ---------------------------------------------------------------- keys

document.addEventListener('keydown', (e) => {
  if (!show.active) return;
  if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
  if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); show.togglePlay(); }
  else if (e.key === 'Escape') show.exit();
  else if (e.key.toLowerCase() === 'r') show.restart();
});

// ---------------------------------------------------------------- start

setIcon($('#btn-settings'), 'gear');
$('#btn-settings').addEventListener('click', showSettings);
$('#btn-mods').addEventListener('click', showMods);
setupConnect();
home.show();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* offline support is optional */ });
}

// for debugging and automated tests
window.fnfAR = { library, home, show, get world() { return world; }, settings, sizes };
