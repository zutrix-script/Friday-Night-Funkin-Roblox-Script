// Generates a normal map for a 2D sprite sheet on the GPU, so flat FNF art
// can be lit by real-world light from any direction. The sprite's alpha is
// blurred (per frame, never across neighbouring frames) into a soft height
// field, like an inflated cut-out, and its slope becomes the normal.
// Normals are encoded in atlas space: x along +u (right), y along +v (down).

import * as THREE from 'three';

const VERT = /* glsl */`
in vec3 position;
in vec4 aRect;      // u0 v0 u1 v1 (atlas uv)
in float aRadius;   // blur radius in source texels
out vec2 vUv;
flat out vec4 vRect;
flat out float vRadius;
void main() {
  vUv = position.xy;
  vRect = aRect;
  vRadius = aRadius;
  gl_Position = vec4(position.xy * 2.0 - 1.0, 0.0, 1.0);
}`;

const BLUR = /* glsl */`
precision highp float;
uniform sampler2D src;
uniform vec2 texel;      // 1/size of src
uniform vec2 dir;        // (1,0) or (0,1)
uniform float useAlpha;  // sample .a (first pass) or .r
in vec2 vUv;
flat in vec4 vRect;
flat in float vRadius;
out vec4 outColor;
float tap(vec2 uv) {
  uv = clamp(uv, vRect.xy + texel * 0.5, vRect.zw - texel * 0.5);
  vec4 c = texture(src, uv);
  return mix(c.r, c.a, useAlpha);
}
void main() {
  float sigma = max(vRadius * 0.5, 0.5);
  float sum = 0.0, wsum = 0.0;
  for (int i = -12; i <= 12; i++) {
    float x = float(i) / 12.0 * vRadius;
    float w = exp(-0.5 * x * x / (sigma * sigma));
    sum += tap(vUv + dir * texel * x) * w;
    wsum += w;
  }
  float v = sum / wsum;
  outColor = vec4(v, v, v, 1.0);
}`;

const NORMAL = /* glsl */`
precision highp float;
uniform sampler2D height;
uniform sampler2D alpha;
uniform vec2 texel;
uniform float strength;
in vec2 vUv;
flat in vec4 vRect;
flat in float vRadius;
out vec4 outColor;
float h(vec2 uv) {
  uv = clamp(uv, vRect.xy + texel * 0.5, vRect.zw - texel * 0.5);
  float b = texture(height, uv).r;
  // rounded profile: rises quickly near the edge, flat in the middle
  return sqrt(clamp(b, 0.0, 1.0));
}
void main() {
  vec2 d = texel * 1.5;
  float hx = h(vUv + vec2(d.x, 0.0)) - h(vUv - vec2(d.x, 0.0));
  float hy = h(vUv + vec2(0.0, d.y)) - h(vUv - vec2(0.0, d.y));
  // gradient per texel, scaled so the rim tilts ~60-70 degrees
  vec3 n = normalize(vec3(-hx * strength, -hy * strength, 1.0));
  outColor = vec4(n * 0.5 + 0.5, 1.0);
}`;

/**
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.Texture} atlasTex           sprite sheet (flipY=false)
 * @param {import('../assets/atlas.js').AtlasFrame[]} frames  frames of this texture
 * @param {{width:number,height:number,k:number}} img
 * @returns {THREE.Texture}
 */
export function generateNormalMap(renderer, atlasTex, frames, img, scale = 0.5) {
  const W = Math.max(4, Math.round(img.width * scale));
  const H = Math.max(4, Math.round(img.height * scale));
  // unique rects
  const seen = new Set();
  const rects = [];
  for (const f of frames) {
    const key = `${f.x},${f.y},${f.w},${f.h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const u0 = (f.x * img.k) / img.width;
    const v0 = (f.y * img.k) / img.height;
    const u1 = ((f.x + f.w) * img.k) / img.width;
    const v1 = ((f.y + f.h) * img.k) / img.height;
    // blur radius relative to the frame size, in output texels
    const radius = Math.min(28, Math.max(3, Math.min(f.cw, f.ch) * img.k * scale * 0.04));
    rects.push([u0, v0, u1, v1, radius]);
  }
  const n = rects.length;
  const pos = new Float32Array(n * 6 * 3);
  const rect = new Float32Array(n * 6 * 4);
  const rad = new Float32Array(n * 6);
  rects.forEach(([u0, v0, u1, v1, r], i) => {
    const quad = [[u0, v0], [u1, v0], [u0, v1], [u0, v1], [u1, v0], [u1, v1]];
    quad.forEach(([x, y], j) => {
      const k = i * 6 + j;
      pos.set([x, y, 0], k * 3);
      rect.set([u0, v0, u1, v1], k * 4);
      rad[k] = r;
    });
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aRect', new THREE.BufferAttribute(rect, 4));
  geo.setAttribute('aRadius', new THREE.BufferAttribute(rad, 1));

  const rtOpts = { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, generateMipmaps: false };
  const a = new THREE.WebGLRenderTarget(W, H, rtOpts);
  const b = new THREE.WebGLRenderTarget(W, H, rtOpts);
  const out = new THREE.WebGLRenderTarget(W, H, { ...rtOpts, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true });

  const blur = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: BLUR,
    uniforms: { src: { value: atlasTex }, texel: { value: new THREE.Vector2(1 / W, 1 / H) }, dir: { value: new THREE.Vector2(1, 0) }, useAlpha: { value: 1 } },
    depthTest: false, depthWrite: false,
  });
  const normal = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: NORMAL,
    uniforms: { height: { value: null }, alpha: { value: atlasTex }, texel: { value: new THREE.Vector2(1 / W, 1 / H) }, strength: { value: 9.0 } },
    depthTest: false, depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, blur);
  mesh.frustumCulled = false;
  const cam = new THREE.Camera();
  const prevTarget = renderer.getRenderTarget();
  const prevXR = renderer.xr.enabled;
  renderer.xr.enabled = false;
  const clearColor = renderer.getClearColor(new THREE.Color());
  const clearAlpha = renderer.getClearAlpha();
  renderer.setClearColor(0x000000, 0);

  // pass 1: horizontal blur of alpha (source sampled at its own resolution)
  blur.uniforms.texel.value.set(1 / img.width, 1 / img.height);
  blur.uniforms.dir.value.set(1 / scale, 0);
  renderer.setRenderTarget(a); renderer.clear(); renderer.render(mesh, cam);
  // pass 2: vertical blur
  blur.uniforms.src.value = a.texture;
  blur.uniforms.texel.value.set(1 / W, 1 / H);
  blur.uniforms.dir.value.set(0, 1);
  blur.uniforms.useAlpha.value = 0;
  renderer.setRenderTarget(b); renderer.clear(); renderer.render(mesh, cam);
  // pass 3: slope -> normal
  normal.uniforms.height.value = b.texture;
  mesh.material = normal;
  renderer.setRenderTarget(out); renderer.clear(); renderer.render(mesh, cam);

  renderer.setRenderTarget(prevTarget);
  renderer.xr.enabled = prevXR;
  renderer.setClearColor(clearColor, clearAlpha);
  a.dispose(); b.dispose(); geo.dispose(); blur.dispose(); normal.dispose();

  const tex = out.texture;
  tex.colorSpace = THREE.NoColorSpace;
  tex.userData.renderTarget = out;
  return tex;
}
