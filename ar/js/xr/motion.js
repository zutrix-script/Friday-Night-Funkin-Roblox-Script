// Which way the phone is pointing, for camera mode (phones without WebXR AR).
//
// Uses the gyroscope-based RelativeOrientationSensor where the browser has it
// (Chrome on Android: 60 Hz, no compass jitter) and the "deviceorientation"
// event everywhere else (Safari on iPhone, Firefox, Samsung Internet).
// Both give the phone's rotation only (3 degrees of freedom): turning is
// tracked, walking is not.
//
// Quaternions here are plain [x, y, z, w] arrays in the three.js world frame
// (y up, the camera looks down -z), so this file needs no 3D library.

const HALF_SQRT = Math.SQRT1_2;

/** a * b (apply b first, then a). */
export function qmul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function qnormalize(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Spherical interpolation from a to b. */
export function qslerp(a, b, t) {
  let [bx, by, bz, bw] = b;
  let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let ka = 1 - t;
  let kb = t;
  if (cos < 0.9995) {
    const ang = Math.acos(cos);
    const s = Math.sin(ang);
    ka = Math.sin((1 - t) * ang) / s;
    kb = Math.sin(t * ang) / s;
  }
  return qnormalize([a[0] * ka + bx * kb, a[1] * ka + by * kb, a[2] * ka + bz * kb, a[3] * ka + bw * kb]);
}

/** Rotate vector v by unit quaternion q. */
export function qrotate(q, v) {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

/** Quaternion from Euler angles applied in Y, X, Z order (three.js 'YXZ'). */
export function quatFromEulerYXZ(x, y, z) {
  const c1 = Math.cos(x / 2); const s1 = Math.sin(x / 2);
  const c2 = Math.cos(y / 2); const s2 = Math.sin(y / 2);
  const c3 = Math.cos(z / 2); const s3 = Math.sin(z / 2);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3,
  ];
}

const DEG = Math.PI / 180;

/**
 * Camera rotation from a "deviceorientation" reading.
 * @param {number} alpha  degrees around the vertical axis
 * @param {number} beta   degrees front/back tilt
 * @param {number} gamma  degrees left/right tilt
 * @param {number} screenAngle  degrees the screen is turned (screen.orientation.angle)
 */
export function orientationToQuaternion(alpha, beta, gamma, screenAngle = 0) {
  // device frame -> world (z up) as intrinsic Z-X'-Y'' rotations, rewritten for a y-up world
  let q = quatFromEulerYXZ(beta * DEG, alpha * DEG, -gamma * DEG);
  // the camera looks out of the back of the phone, not out of its top edge
  q = qmul(q, [-HALF_SQRT, 0, 0, HALF_SQRT]);
  // the picture turns with the screen (landscape)
  const a = -screenAngle * DEG;
  q = qmul(q, [0, 0, Math.sin(a / 2), Math.cos(a / 2)]);
  return qnormalize(q);
}

/**
 * Camera rotation from an OrientationSensor quaternion read with
 * referenceFrame 'screen' (screen x right, y up, z toward you; world z up).
 */
export function sensorToQuaternion(q) {
  // world z-up -> three.js y-up: rotate -90 degrees around x
  return qnormalize(qmul([-HALF_SQRT, 0, 0, HALF_SQRT], [q[0], q[1], q[2], q[3]]));
}

/** Pitch (degrees, + = looking up) of the camera's view direction. */
export function viewPitch(q) {
  const f = qrotate(q, [0, 0, -1]);
  return Math.asin(Math.max(-1, Math.min(1, f[1]))) / DEG;
}

/** Yaw (radians) of the camera's view direction around the vertical axis. */
export function viewYaw(q) {
  const f = qrotate(q, [0, 0, -1]);
  return Math.atan2(-f[0], -f[2]);
}

function screenAngle() {
  const o = screen.orientation;
  if (o && typeof o.angle === 'number') return o.angle;
  return typeof window.orientation === 'number' ? window.orientation : 0;
}

/**
 * Follows the phone's orientation. Call start() inside the tap that opens
 * camera mode (Safari asks for motion access then).
 */
export class OrientationTracker extends EventTarget {
  constructor() {
    super();
    this.quaternion = [0, 0, 0, 1];
    this.source = 'none';   // 'sensor' | 'events' | 'none'
    this.state = 'off';     // off | starting | tracking | unavailable | denied
    this.lastReading = 0;
    this.readings = 0;
    this.sensor = null;
    this.onEvent = this.onEvent.bind(this);
    this.listening = false;
    this.timer = 0;
    this.history = []; // recent readings {t, q}, to look up the rotation at a camera frame's time
    this.runId = 0;
    this.permission = Promise.resolve('granted');
    this.asked = false;   // a motion permission prompt was requested
    this.blocked = false; // the browser refused to ask (not in a tap, or another prompt was open)
  }

  get tracking() { return this.state === 'tracking'; }

  /** Start; returns a promise for the final state ('tracking' | 'unavailable' | 'denied'). */
  start() {
    this.stop();
    this.state = 'starting';
    // Safari (and newer Chrome) gate the motion events behind a prompt that
    // must be requested synchronously in the tap
    let permission = null;
    const DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      try { permission = DOE.requestPermission(); } catch (err) { permission = Promise.reject(err); }
      permission.catch(() => {}); // answered when the events are needed
    }
    this.permission = permission || Promise.resolve('granted');
    this.asked = !!permission;
    this.blocked = false;
    this.ready = new Promise((resolve) => { this.resolveReady = resolve; });
    // the gyroscope sensor first (smoother, faster); the events otherwise
    if (!this.startSensor()) this.useEvents();
    return this.ready;
  }

  useEvents() {
    const run = this.runId;
    this.permission.then((r) => {
      if (run !== this.runId || this.state === 'off') return;
      if (r === 'granted') this.listenEvents();
      else this.finish('denied');
    }, () => {
      // rejected rather than answered: the prompt couldn't be shown
      if (run === this.runId && this.state === 'starting') { this.blocked = true; this.finish('denied'); }
    });
  }

  /**
   * Resolves once the motion prompt (if there is one) is answered, or after
   * ms. Safari shows one permission prompt at a time, so the camera is asked
   * for after this.
   */
  answered(ms = 15000) {
    if (!this.asked) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.permission.then(() => {}, () => {}).then(() => { clearTimeout(timer); resolve(); });
    });
  }

  startSensor() {
    const S = window.RelativeOrientationSensor;
    if (typeof S !== 'function') return false;
    let sensor;
    try {
      sensor = new S({ frequency: 60, referenceFrame: 'screen' });
    } catch (_) {
      return false;
    }
    this.sensor = sensor;
    this.source = 'sensor';
    const fail = () => {
      if (this.sensor !== sensor) return;
      try { sensor.stop(); } catch (_) { /* ignore */ }
      this.sensor = null;
      if (this.state === 'starting' || (this.state === 'tracking' && this.source === 'sensor')) this.useEvents();
    };
    sensor.addEventListener('reading', () => {
      if (this.sensor !== sensor || !sensor.quaternion) return;
      this.record(sensorToQuaternion(sensor.quaternion), sensor.timestamp);
      this.gotReading();
    });
    sensor.addEventListener('error', fail);
    try { sensor.start(); } catch (_) { fail(); return true; }
    // some phones accept the sensor but never deliver a reading
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (this.sensor === sensor && !this.readings) fail(); }, 1000);
    return true;
  }

  listenEvents() {
    if (this.listening) return;
    this.listening = true;
    this.source = 'events';
    window.addEventListener('deviceorientation', this.onEvent);
    clearTimeout(this.timer);
    // desktops (and phones with motion access turned off) never send a reading
    this.timer = setTimeout(() => { if (this.state === 'starting') this.finish('unavailable'); }, 1500);
  }

  onEvent(e) {
    if (e.alpha == null && e.beta == null && e.gamma == null) return; // no sensor behind the event
    this.record(orientationToQuaternion(e.alpha || 0, e.beta || 0, e.gamma || 0, screenAngle()), e.timeStamp);
    this.gotReading();
  }

  record(q, stamp) {
    const now = performance.now();
    // reading times are on the page clock in current browsers; otherwise use "now"
    const t = typeof stamp === 'number' && Math.abs(stamp - now) < 500 ? stamp : now;
    this.quaternion = q;
    const h = this.history;
    if (h.length && t <= h[h.length - 1].t) h[h.length - 1] = { t: h[h.length - 1].t, q };
    else h.push({ t, q });
    while (h.length > 2 && h[0].t < t - 1000) h.shift();
  }

  /** The rotation at time t (ms, page clock), from the recent readings. */
  rotationAt(t) {
    const h = this.history;
    if (!h.length) return this.quaternion;
    if (t >= h[h.length - 1].t) return h[h.length - 1].q;
    if (t <= h[0].t) return h[0].q;
    let i = h.length - 1;
    while (i > 0 && h[i - 1].t > t) i--;
    const a = h[i - 1];
    const b = h[i];
    return qslerp(a.q, b.q, (t - a.t) / Math.max(1e-6, b.t - a.t));
  }

  gotReading() {
    this.lastReading = performance.now();
    this.readings++;
    if (this.state === 'starting' || this.state === 'unavailable') this.finish('tracking');
  }

  finish(state) {
    if (state !== 'tracking' && this.state === 'tracking') return;
    const was = this.state;
    this.state = state;
    if (state !== 'tracking' && !this.listening) this.source = 'none';
    if (this.resolveReady) { this.resolveReady(state); this.resolveReady = null; }
    if (was !== state) this.dispatchEvent(new CustomEvent('state', { detail: state }));
  }

  stop() {
    this.runId++;
    clearTimeout(this.timer);
    if (this.sensor) { try { this.sensor.stop(); } catch (_) { /* ignore */ } }
    this.sensor = null;
    if (this.listening) window.removeEventListener('deviceorientation', this.onEvent);
    this.listening = false;
    if (this.resolveReady) { this.resolveReady('off'); this.resolveReady = null; }
    this.state = 'off';
    this.source = 'none';
    this.readings = 0;
    this.history = [];
  }
}
