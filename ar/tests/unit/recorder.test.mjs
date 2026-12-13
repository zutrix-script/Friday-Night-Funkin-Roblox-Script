// Recording: which video type is picked, the file name's extension, and the
// recording size.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickVideoType, videoExtension, recordSize } from '../../js/ui/recorder.js';

test('the video type: MP4 where it can be recorded (iPhone Safari), WebM otherwise', () => {
  const safari = (t) => t.startsWith('video/mp4');
  assert.match(pickVideoType(safari), /^video\/mp4/);
  const webmOnly = (t) => t.startsWith('video/webm');
  assert.equal(pickVideoType(webmOnly), 'video/webm;codecs=vp9,opus');
  assert.equal(pickVideoType(() => false), '', 'nothing listed: the browser chooses');
  assert.equal(pickVideoType(() => { throw new Error('no'); }), '');
  assert.equal(videoExtension('video/mp4;codecs=avc1'), 'mp4');
  assert.equal(videoExtension('video/webm'), 'webm');
  assert.equal(videoExtension(''), 'webm');
});

test('the recording keeps the screen\'s shape, in even sizes, at most 1920 pixels long', () => {
  assert.deepEqual(recordSize(786, 1704), [786, 1704]);   // an iPhone screen at 2x
  assert.deepEqual(recordSize(785, 1703), [786, 1704]);   // even
  const [w, h] = recordSize(1179, 2556);                  // at 3x: scaled down
  assert.equal(h, 1920);
  assert.ok(w % 2 === 0 && Math.abs(w / h - 1179 / 2556) < 0.003, `${w}x${h}`);
  assert.deepEqual(recordSize(2560, 1440), [1920, 1080]); // landscape
});
