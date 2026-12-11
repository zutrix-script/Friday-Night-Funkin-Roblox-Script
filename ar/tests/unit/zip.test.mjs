import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ZipArchive } from '../../js/vfs/zip.js';
import { vfsFromZip } from '../../js/vfs/sources.js';
import { fixtureDir } from '../helpers.mjs';

test('zip reader: stored and deflated entries match the files', async () => {
  const dir = fixtureDir();
  const buf = fs.readFileSync(path.join(dir, 'FNF.zip'));
  const zip = await ZipArchive.open(new Blob([buf]));
  const xml = zip.entries.find((e) => e.name.endsWith('/images/characters/rapper.xml'));
  const ogg = zip.entries.find((e) => e.name.endsWith('rap-test/Inst.ogg'));
  assert.ok(xml && ogg);
  const xmlText = await (await zip.getBlob(xml)).text();
  assert.equal(xmlText, fs.readFileSync(path.join(dir, 'FNF/mods/Test Mod/images/characters/rapper.xml'), 'utf8'));
  const oggBytes = new Uint8Array(await (await zip.getBlob(ogg)).arrayBuffer());
  assert.deepEqual(oggBytes, new Uint8Array(fs.readFileSync(path.join(dir, 'FNF/mods/Test Mod/songs/rap-test/Inst.ogg'))));
});

test('zip VFS keeps only relevant files and folder structure', async () => {
  const dir = fixtureDir();
  const file = new File([fs.readFileSync(path.join(dir, 'FNF.zip'))], 'FNF.zip');
  const vfs = await vfsFromZip(file);
  assert.equal(vfs.label, 'FNF');
  assert.ok(vfs.exists('FNF/mods/Test Mod/characters/rapper.json'));
  assert.ok(vfs.isDir('fnf/MODS/test mod'));
  assert.deepEqual(vfs.listDirs('FNF/mods').map((d) => d.name), ['Char Pack', 'Codename Mod', 'Test Mod', 'VSlice Mod']);
});
