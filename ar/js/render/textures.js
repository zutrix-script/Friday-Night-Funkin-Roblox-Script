// GPU textures for a character's sprite sheets (+ generated normal maps).

import * as THREE from 'three';
import { generateNormalMap } from './normalmap.js';

/**
 * @param {THREE.WebGLRenderer} renderer
 * @param {import('../assets/character.js').CharacterAssets} assets
 * @param {{normalMaps?: boolean, normalScale?: number}} [opts]
 * @returns {{map: THREE.Texture, normal: THREE.Texture|null}[]}
 */
export function createCharacterTextures(renderer, assets, opts = {}) {
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const smooth = assets.def.antialiasing !== false;
  return assets.images.map((img, t) => {
    // ImageBitmaps are already premultiplied and top-down: WebGL ignores
    // flipY/premultiply for them, so leave three's flags off.
    const map = new THREE.Texture(img.bitmap);
    map.flipY = false;
    map.premultiplyAlpha = false;
    map.colorSpace = THREE.SRGBColorSpace;
    map.magFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.anisotropy = aniso;
    map.needsUpdate = true;
    map.name = img.path;
    let normal = null;
    if (opts.normalMaps !== false) {
      try {
        renderer.initTexture(map);
        normal = generateNormalMap(renderer, map, assets.frames.filter((f) => f.tex === t), img, opts.normalScale || 0.5);
      } catch (err) {
        console.warn('normal map failed', err);
        normal = null;
      }
    }
    return { map, normal };
  });
}

export function disposeCharacterTextures(list) {
  for (const t of list || []) {
    t.map.dispose();
    if (t.normal) {
      t.normal.dispose();
      t.normal.userData.renderTarget?.dispose();
    }
  }
}
