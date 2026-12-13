// Which browser the page is in (for advice that fits it), and the order of
// the permission prompts in camera mode.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserKind } from '../../js/util/browser.js';
import { OrientationTracker } from '../../js/xr/motion.js';

const UA = {
  safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeIOS: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone17,3; iOS 18_1; en_US)',
  tiktok: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_37.5.0 BytedanceWebview/d8a21c6',
  iosWebView: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  iPad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidWebView: 'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
};

test('iPhone browsers, and apps\' built-in browsers (which often block the camera)', () => {
  assert.deepEqual(browserKind(UA.safari, 5), { ios: true, inApp: false });
  assert.deepEqual(browserKind(UA.chromeIOS, 5), { ios: true, inApp: false });
  assert.deepEqual(browserKind(UA.instagram, 5), { ios: true, inApp: true });
  assert.deepEqual(browserKind(UA.tiktok, 5), { ios: true, inApp: true });
  assert.deepEqual(browserKind(UA.iosWebView, 5), { ios: true, inApp: true });
  assert.deepEqual(browserKind(UA.iPad, 5), { ios: true, inApp: false }, 'an iPad says it is a Mac, but has a touch screen');
  assert.deepEqual(browserKind(UA.iPad, 0), { ios: false, inApp: false }, 'a Mac');
  assert.deepEqual(browserKind(UA.android, 5), { ios: false, inApp: false });
  assert.deepEqual(browserKind(UA.androidWebView, 5), { ios: false, inApp: true });
});

test('the camera is asked for once the motion prompt is answered (Safari shows one prompt at a time)', async () => {
  const t = new OrientationTracker();
  // no motion prompt: right away
  let at = performance.now();
  await t.answered(5000);
  assert.ok(performance.now() - at < 30);
  // the prompt is answered after 120 ms
  t.asked = true;
  t.permission = new Promise((r) => setTimeout(() => r('granted'), 120));
  at = performance.now();
  await t.answered(5000);
  const waited = performance.now() - at;
  assert.ok(waited >= 100 && waited < 1000, `waited ${waited}`);
  // refused without asking (rejected): goes on too
  t.permission = Promise.reject(new Error('NotAllowedError'));
  await t.answered(5000);
  // never answered: gives up after the timeout
  t.permission = new Promise(() => {});
  at = performance.now();
  await t.answered(80);
  assert.ok(performance.now() - at >= 70);
});
