import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJSONLenient } from '../../js/util/json.js';
import { parseXML, findAll, attr } from '../../js/util/xml.js';
import { formatSongPath, normPath, joinPath, extname, prettifyId, stripLibrary } from '../../js/util/paths.js';

test('lenient JSON: comments, trailing commas, BOM, junk after the value', () => {
  const j = parseJSONLenient('﻿{ // hi\n "a": [1, 2,], /* x */ "b": {"c": true,},\n}\n\0\0garbage', 't.json');
  assert.deepEqual(j, { a: [1, 2], b: { c: true } });
  assert.throws(() => parseJSONLenient('{"a": ', 'bad.json'));
});

test('XML: Sparrow atlas with entities and odd casing', () => {
  const x = parseXML('<?xml version="1.0"?><TextureAtlas imagePath="a.png"><SubTexture name="BF &amp; GF0000" x="1" Y="2"/><subtexture name="b" x="3" y="4"></subtexture></TextureAtlas>');
  const subs = findAll(x, 'SubTexture');
  assert.equal(subs.length, 2);
  assert.equal(attr(subs[0], 'name'), 'BF & GF0000');
  assert.equal(attr(subs[0], 'y'), '2');
});

test('paths: Psych song folder names', () => {
  assert.equal(formatSongPath('Rap Test'), 'rap-test');
  assert.equal(formatSongPath('Dad Battle'), 'dad-battle');
  assert.equal(normPath('a\\b//c/./d/'), 'a/b/c/d');
  assert.equal(joinPath('a', '', 'b/', 'c'), 'a/b/c');
  assert.equal(extname('X/Y.PNG'), 'png');
  assert.equal(prettifyId('rap-test'), 'Rap Test');
  assert.equal(stripLibrary('shared:images/x'), 'images/x');
});
