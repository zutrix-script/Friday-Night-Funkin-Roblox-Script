// Ways to open a Friday Night Funkin' folder, all read-only:
//  1. File System Access API directory picker (desktop Chrome/Edge, newer
//     Android Chrome). The handle is remembered so the folder can be reopened.
//  2. <input webkitdirectory> folder upload (most browsers).
//  3. A .zip of the folder (works everywhere, handy on phones).

import { VFS, RELEVANT_EXT, SKIP_DIRS } from './vfs.js';
import { ZipArchive } from './zip.js';
import { extname, normPath } from '../util/paths.js';

export const canPickDirectory = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

export const canUploadDirectory = () => {
  if (typeof document === 'undefined') return false;
  const i = document.createElement('input');
  return 'webkitdirectory' in i;
};

const relevant = (name) => RELEVANT_EXT.has(extname(name));

/**
 * Walk a FileSystemDirectoryHandle.
 * @param {FileSystemDirectoryHandle} handle
 * @param {(n:number)=>void} [onProgress]
 */
export async function vfsFromDirectoryHandle(handle, onProgress) {
  const vfs = new VFS(handle.name, 'folder');
  vfs.handle = handle;
  let count = 0;
  const queue = [['', handle]];
  while (queue.length) {
    const [prefix, dir] = queue.shift();
    // eslint-disable-next-line no-await-in-loop
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') {
        if (!SKIP_DIRS.has(name.toLowerCase())) queue.push([prefix ? `${prefix}/${name}` : name, h]);
      } else if (relevant(name)) {
        const path = prefix ? `${prefix}/${name}` : name;
        // size is unknown until getFile(); keep the handle and read lazily
        vfs.add(path, 0, () => h.getFile());
        if (++count % 500 === 0 && onProgress) onProgress(count);
      }
    }
  }
  if (onProgress) onProgress(count);
  return vfs;
}

/**
 * From an <input type=file webkitdirectory> FileList.
 * @param {FileList|File[]} files
 */
export function vfsFromFileList(files) {
  const list = Array.from(files);
  let label = 'Selected folder';
  // webkitRelativePath = "PickedFolder/sub/file.png"; strip the first segment
  const first = list.find((f) => f.webkitRelativePath);
  if (first) label = first.webkitRelativePath.split('/')[0] || label;
  const vfs = new VFS(label, 'files');
  for (const f of list) {
    const rel = normPath(f.webkitRelativePath || f.name);
    const parts = rel.split('/');
    if (parts.some((p) => SKIP_DIRS.has(p.toLowerCase()))) continue;
    const path = f.webkitRelativePath ? parts.slice(1).join('/') : rel;
    if (!path || !relevant(path)) continue;
    vfs.add(path, f.size, async () => f);
  }
  return vfs;
}

/** @param {File} file */
export async function vfsFromZip(file) {
  const zip = await ZipArchive.open(file);
  const vfs = new VFS(file.name.replace(/\.zip$/i, ''), 'zip');
  for (const e of zip.entries) {
    if (e.isDir) continue;
    const parts = normPath(e.name).split('/');
    if (parts.some((p) => SKIP_DIRS.has(p.toLowerCase()))) continue;
    if (!relevant(e.name)) continue;
    vfs.add(e.name, e.size, () => zip.getBlob(e));
  }
  return vfs;
}

// ---------------------------------------------------------------- remembered folder

const DB_NAME = 'fnf-ar';
const STORE = 'handles';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb(mode, fn) {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function rememberHandle(handle) {
  try { await idb('readwrite', (s) => s.put(handle, 'last')); } catch (_) { /* storage may be unavailable */ }
}

export async function forgetHandle() {
  try { await idb('readwrite', (s) => s.delete('last')); } catch (_) { /* ignore */ }
}

/** @returns {Promise<FileSystemDirectoryHandle|null>} */
export async function recallHandle() {
  try {
    const h = await idb('readonly', (s) => s.get('last'));
    return h && h.kind === 'directory' ? h : null;
  } catch (_) {
    return null;
  }
}

/** Ask for read permission again (needs a user gesture). */
export async function ensureReadPermission(handle) {
  if (!handle.queryPermission) return true;
  const opts = { mode: 'read' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}

export async function pickDirectory() {
  // mode "read": the app never asks to write to your mod folder
  return window.showDirectoryPicker({ id: 'fnf-folder', mode: 'read' });
}
