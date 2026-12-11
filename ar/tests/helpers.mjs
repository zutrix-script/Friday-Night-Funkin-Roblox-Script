// Test helpers: build the synthetic FNF fixture once and open it as a VFS.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { VFS } from '../js/vfs/vfs.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Directory with FNF/ and FNF.zip (generated on first use). */
export function fixtureDir() {
  const dir = process.env.FNF_FIXTURE || path.join(os.tmpdir(), 'fnf-ar-fixture');
  if (!fs.existsSync(path.join(dir, 'FNF.zip'))) {
    execFileSync('python3', ['-I', path.join(here, 'fixtures', 'make_fixture.py'), dir], { stdio: 'inherit' });
  }
  return dir;
}

/** Read a folder from disk into a VFS (like the folder picker does). */
export function vfsFromDisk(dir, label = path.basename(dir)) {
  const vfs = new VFS(label, 'folder');
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const a = path.join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(a, r);
      else vfs.add(r, fs.statSync(a).size, async () => new Blob([fs.readFileSync(a)]));
    }
  };
  walk(dir, '');
  return vfs;
}
