// Runs the floor tracker (tracker.js) off the main thread, so following
// your steps never slows the animation down.

import { FloorTracker } from './tracker.js';

let tracker = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    tracker = new FloorTracker(m.intr, m.position);
  } else if (m.type === 'intrinsics') {
    if (tracker) { tracker.intr = m.intr; tracker.reset(m.position); }
  } else if (m.type === 'reset') {
    if (tracker) tracker.reset(m.position);
  } else if (m.type === 'rescale') {
    if (tracker) tracker.rescale(m.k);
  } else if (m.type === 'frame') {
    let r = null;
    try {
      if (tracker) r = tracker.track(new Uint8Array(m.gray), m.q, m.time);
    } catch (err) {
      r = { error: String(err && err.message || err) };
    }
    self.postMessage({ type: 'pose', gen: m.gen, time: m.time, q0: m.q, gray: m.gray, ...r }, [m.gray]);
  }
};
