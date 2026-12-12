// Shared UI pieces: toasts, modal dialogs, health icons.

import { $, h, clear } from '../util/dom.js';
import { formatSize, sizeToSlider, sliderToSize, SLIDER_MIN, SLIDER_MAX } from '../game/sizes.js';

export function toast(msg, kind = '', ms = 3500) {
  const t = h('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), ms);
}

/**
 * Show a modal dialog.
 * @param {string} title
 * @param {Node|Node[]} body
 * @param {{label:string, cls?:string, onClick?:()=>any}[]} buttons
 * @returns {{close:()=>void, el:HTMLElement}}
 */
export function modal(title, body, buttons = [{ label: 'Close' }]) {
  const root = $('#modal-root');
  let back;
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('h2', null, title),
    body,
    h('div', { class: 'row' }, buttons.map((b) => h('button', {
      class: `btn ${b.cls || 'small'}`,
      type: 'button',
      onclick: async () => { const keep = b.onClick ? await b.onClick() : false; if (keep !== true) close(); },
    }, b.label))));
  back = h('div', { class: 'modal-back', onclick: (e) => { if (e.target === back) close(); } }, box);
  root.append(back);
  document.addEventListener('keydown', onKey);
  const first = box.querySelector('button, input, select');
  if (first) first.focus();
  return { close, el: box };
}

// ---------------------------------------------------------------- health icons

const iconUrls = new Map(); // `${vfsLabel}|${path}` -> Promise<{url, pixel}>

/**
 * Fill a .hicon element with a mod's health icon (left frame).
 * @param {HTMLElement} el
 * @param {import('../mods/library.js').ModLibrary} library
 * @param {object} mod
 * @param {string|null} icon  health icon id
 * @param {string} [color]
 */
export function fillIcon(el, library, mod, icon, color) {
  if (color) el.style.setProperty('--c', color);
  const path = icon ? library.findIcon(mod, icon) : null;
  if (!path) { el.classList.add('none'); return; }
  const key = `${mod.vfs.label}|${mod.vfs.kind}|${path}`;
  let p = iconUrls.get(key);
  if (!p) {
    p = mod.vfs.blob(path).then((b) => ({ url: URL.createObjectURL(b) }));
    iconUrls.set(key, p);
    p.catch(() => iconUrls.delete(key));
  }
  p.then(({ url }) => {
    el.classList.remove('none');
    el.style.backgroundImage = `url("${url}")`;
    if (/pixel/i.test(icon)) el.classList.add('pixel');
  }, () => el.classList.add('none'));
}

export function forgetIcons() {
  for (const p of iconUrls.values()) p.then(({ url }) => URL.revokeObjectURL(url), () => {});
  iconUrls.clear();
}

/** Lazily call fn(el) when el scrolls into view. */
const lazyMap = new WeakMap();
const io = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const fn = lazyMap.get(e.target);
    io.unobserve(e.target);
    if (fn) fn(e.target);
  }
}, { rootMargin: '200px' }) : null;

export function whenVisible(el, fn) {
  if (!io) { fn(el); return; }
  lazyMap.set(el, fn);
  io.observe(el);
}

export function rgbColor(c) {
  if (!c) return null;
  if (Array.isArray(c)) return `rgb(${c.slice(0, 3).map((x) => Math.max(0, Math.min(255, +x || 0))).join(',')})`;
  const s = String(c).trim();
  if (/^#?[0-9a-f]{6}$/i.test(s)) return s.startsWith('#') ? s : `#${s}`;
  if (/^0x[0-9a-f]{6,8}$/i.test(s)) return `#${s.slice(-6)}`;
  return s;
}

export { clear };

/**
 * A character size slider (log scale, snaps to 1×) with its value and a
 * reset button. `el.setValue(v)` updates it without calling onInput.
 * @param {{value:number, name:string, onInput:(v:number)=>void, label?:string}} o
 */
export function sizeControl(o) {
  let value = o.value;
  const out = h('output', { class: 'sz-val' }, formatSize(value));
  const range = h('input', {
    type: 'range', min: String(SLIDER_MIN), max: String(SLIDER_MAX), step: '0.01', value: String(sizeToSlider(value)),
    'aria-label': `Size of ${o.name}`, 'aria-valuetext': formatSize(value),
  });
  const reset = h('button', { class: 'sz-reset', type: 'button', title: 'Back to the normal size', 'aria-label': `Normal size for ${o.name}` }, '1×');
  const show = (v, moveRange) => {
    value = v;
    out.textContent = formatSize(v);
    range.setAttribute('aria-valuetext', formatSize(v));
    const normal = Math.abs(v - 1) < 0.005;
    reset.classList.toggle('off', normal); // keeps its space so sliders line up
    reset.disabled = normal;
    if (moveRange) range.value = String(sizeToSlider(v));
  };
  range.addEventListener('input', () => {
    let v = sliderToSize(range.value);
    if (Math.abs(v - 1) < 0.04) v = 1; // easy to get back to exactly 1×
    show(v, false);
    o.onInput(v);
  });
  range.addEventListener('click', (e) => e.stopPropagation());
  reset.addEventListener('click', (e) => { e.stopPropagation(); show(1, true); o.onInput(1); });
  const el = h('div', { class: 'sizectl' }, h('span', { class: 'sz-lbl' }, o.label || 'Size'), range, out, reset);
  show(value, true);
  el.setValue = (v) => show(v, true);
  el.input = range;
  return el;
}
