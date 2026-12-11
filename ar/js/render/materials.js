// Materials that make flat sprites sit in a real room:
//  - sprite: physically based shading (real light probe + key light +
//    environment reflections) with an alpha-derived normal map, ground
//    contact occlusion near the feet, camera-like grain, real-world
//    occlusion from the depth sensor, and clean premultiplied edges.
//  - shadow catcher: invisible floor that only shows shadows.
//  - contact shadow: soft dark ellipse right under the feet.

import * as THREE from 'three';

/** Uniforms shared by every sprite (updated once per frame). */
export const spriteGlobals = {
  uTime: { value: 0 },
  uGrain: { value: 0.0 },
  uOccTex: { value: null },
  uOccOn: { value: 0 },
  uViewSize: { value: new THREE.Vector2(1, 1) },
  uOccBias: { value: 0.1 },
  uDesat: { value: 0 },
};

/**
 * @param {THREE.Texture} map         sprite sheet (premultiplied, sRGB)
 * @param {THREE.Texture} normalMap   generated normal map
 * @param {{ height: number }} opts   character height in meters (for contact AO)
 */
export function createSpriteMaterial(map, normalMap, opts = {}) {
  const m = new THREE.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new THREE.Vector2(1, 1),
    roughness: 0.72,
    metalness: 0,
    envMapIntensity: 0.35,
    transparent: true,
    premultipliedAlpha: true,
    alphaTest: 0.004,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const local = {
    uFootAO: { value: 0.55 },
    uHeight: { value: opts.height || 1.5 },
  };
  m.userData.local = local;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, spriteGlobals, local);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vFootY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFootY = position.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vFootY;
uniform float uTime, uGrain, uOccOn, uOccBias, uFootAO, uHeight, uDesat;
uniform sampler2D uOccTex;
uniform vec2 uViewSize;
float fnfHash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }`)
      // environment map: keep only its reflections; diffuse comes from the light probe
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\niblIrradiance *= 0.0;')
      // occlusion from the floor: darker right at the feet, fading by ~25% of the height
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
{
  float h = max(uHeight, 0.2);
  float k = smoothstep(0.0, 0.22 * h, max(vFootY, 0.0));
  float ao = mix(uFootAO, 1.0, k);
  reflectedLight.indirectDiffuse *= ao;
  reflectedLight.directDiffuse *= mix(1.0, ao, 0.4);
  reflectedLight.indirectSpecular *= ao;
}`)
      // already premultiplied by the texture: don't do it twice
      .replace('#include <premultiplied_alpha_fragment>', '')
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>
{
  // camera-like sensor noise so the sprite isn't cleaner than the video
  float n = fnfHash(gl_FragCoord.xy + fract(uTime) * 1000.0) - 0.5;
  gl_FragColor.rgb += n * uGrain * gl_FragColor.a;
  // desaturation (used while the stage is being placed)
  float l = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(l), uDesat);
  if (uOccOn > 0.5) {
    vec2 nv = vec2(gl_FragCoord.x / uViewSize.x, 1.0 - gl_FragCoord.y / uViewSize.y);
    float real = texture2D(uOccTex, nv).r;
    float mine = -vViewPosition.z;
    // hidden only when a real surface is clearly in front (keeps feet on the floor visible)
    float vis = real <= 0.0 ? 1.0 : smoothstep(mine - uOccBias - 0.08, mine - uOccBias, real);
    gl_FragColor *= vis;
  }
}`);
  };
  m.customProgramCacheKey = () => 'fnf-sprite-v1';
  return m;
}

/** Material for the invisible light-facing card that casts the shadow. */
export function createCasterMaterial(map) {
  const m = new THREE.MeshBasicMaterial({ map, alphaTest: 0.5, colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
  return m;
}

/** Invisible floor that receives shadows, fading out at its edge. */
export function createShadowCatcherMaterial() {
  const m = new THREE.ShadowMaterial({ opacity: 0.45, transparent: true, depthWrite: false });
  m.userData.radius = { value: 1.0 };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uRadius = m.userData.radius;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLocal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocal = position.xy;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLocal;\nuniform float uRadius;')
      .replace('#include <tonemapping_fragment>', 'gl_FragColor.a *= 1.0 - smoothstep(uRadius * 0.55, uRadius, length(vLocal));\n#include <tonemapping_fragment>');
  };
  m.customProgramCacheKey = () => 'fnf-catcher-v1';
  return m;
}

/** Soft contact shadow / ambient occlusion blob under the feet. */
export function createContactShadowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uStrength: { value: 0.6 } },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      varying vec2 vUv;
      uniform float uStrength;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        // dense core right under the feet + wide soft falloff
        float core = 1.0 - smoothstep(0.0, 0.55, r);
        float soft = 1.0 - smoothstep(0.2, 1.0, r);
        float a = uStrength * (0.55 * core * core + 0.45 * soft * soft);
        gl_FragColor = vec4(0.0, 0.0, 0.0, a);
      }`,
  });
}
