// Characters that the original game (0.2.x) and Kade Engine define in code
// instead of a data file. Animation prefixes and offsets match the original
// Character.hx, so the base sprite sheets line up correctly.

const A = (name, prefix, offset = [0, 0], extra = {}) => ({ name, prefix, indices: null, fps: 24, loop: false, offset, atlas: null, flipX: false, flipY: false, ...extra });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

const BUILTIN = {
  bf: {
    images: ['characters/BOYFRIEND', 'BOYFRIEND'], flipX: true, healthIcon: 'bf', healthColor: '#31b0d1',
    animations: [
      A('idle', 'BF idle dance', [-5, 0]),
      A('singUP', 'BF NOTE UP0', [-29, 27]), A('singLEFT', 'BF NOTE LEFT0', [12, -6]),
      A('singRIGHT', 'BF NOTE RIGHT0', [-38, -7]), A('singDOWN', 'BF NOTE DOWN0', [-10, -50]),
      A('singUPmiss', 'BF NOTE UP MISS', [-29, 27]), A('singLEFTmiss', 'BF NOTE LEFT MISS', [12, 24]),
      A('singRIGHTmiss', 'BF NOTE RIGHT MISS', [-30, 21]), A('singDOWNmiss', 'BF NOTE DOWN MISS', [-11, -19]),
      A('hey', 'BF HEY', [7, 4]), A('scared', 'BF idle shaking', [-4, 0], { loop: true }),
    ],
  },
  gf: {
    images: ['characters/GF_assets', 'GF_assets'], flipX: false, healthIcon: 'gf', healthColor: '#a5004d',
    animations: [
      A('cheer', 'GF Cheer'),
      A('singLEFT', 'GF left note', [0, -19]), A('singRIGHT', 'GF Right Note', [0, -20]),
      A('singUP', 'GF Up Note', [0, 4]), A('singDOWN', 'GF Down Note', [0, -20]),
      A('sad', 'gf sad', [-2, -2], { indices: range(0, 12) }),
      A('danceLeft', 'GF Dancing Beat', [0, -9], { indices: [30, ...range(0, 14)] }),
      A('danceRight', 'GF Dancing Beat', [0, -9], { indices: range(15, 29) }),
      A('hairBlow', 'GF Dancing Beat Hair blowing', [45, -8], { indices: [0, 1, 2, 3] }),
      A('hairFall', 'GF Dancing Beat Hair Landing', [0, -9], { indices: range(0, 11) }),
      A('scared', 'GF FEAR', [-2, -17], { loop: true }),
    ],
  },
  dad: {
    images: ['characters/DADDY_DEAREST', 'DADDY_DEAREST'], flipX: false, healthIcon: 'dad', healthColor: '#af66ce',
    animations: [
      A('idle', 'Dad idle dance'),
      A('singUP', 'Dad Sing Note UP', [-6, 50]), A('singRIGHT', 'Dad Sing Note RIGHT', [0, 27]),
      A('singLEFT', 'Dad Sing Note LEFT', [-10, 10]), A('singDOWN', 'Dad Sing Note DOWN', [0, -30]),
    ],
  },
  spooky: {
    images: ['characters/spooky_kids_assets', 'spooky_kids_assets'], flipX: false, healthIcon: 'spooky', healthColor: '#d57e00',
    animations: [
      A('singUP', 'spooky UP NOTE', [-20, 26]), A('singDOWN', 'spooky DOWN note', [-50, -130]),
      A('singLEFT', 'note sing left', [130, -10]), A('singRIGHT', 'spooky sing right', [-130, -14]),
      A('danceLeft', 'spooky dance idle', [0, 0], { indices: [0, 2, 6] }),
      A('danceRight', 'spooky dance idle', [0, 0], { indices: [8, 10, 12, 14] }),
    ],
  },
  pico: {
    images: ['characters/Pico_FNF_assetss', 'Pico_FNF_assetss'], flipX: true, healthIcon: 'pico', healthColor: '#b7d855',
    animations: [
      A('idle', 'Pico Idle Dance'),
      A('singUP', 'pico Up note0', [-29, 27]), A('singDOWN', 'Pico Down Note0', [200, -70]),
      A('singLEFT', 'Pico Note Right0', [65, 9]), A('singRIGHT', 'Pico NOTE LEFT0', [-68, -7]),
    ],
  },
  mom: {
    images: ['characters/Mom_Assets', 'Mom_Assets'], flipX: false, healthIcon: 'mom', healthColor: '#d8558e',
    animations: [
      A('idle', 'Mom Idle'),
      A('singUP', 'Mom Up Pose', [14, 71]), A('singDOWN', 'MOM DOWN POSE', [20, -160]),
      A('singLEFT', 'Mom Left Pose', [250, -23]), A('singRIGHT', 'Mom Pose Left', [10, -60]),
    ],
  },
};
BUILTIN['bf-christmas'] = { ...BUILTIN.bf, images: ['characters/bfChristmas', 'christmas/bfChristmas'] };
BUILTIN['gf-christmas'] = { ...BUILTIN.gf, images: ['characters/gfChristmas', 'christmas/gfChristmas'] };

export const BUILTIN_NAMES = Object.keys(BUILTIN);

/** @param {import('./model.js').ModInfo} mod */
export function builtinCharacter(mod, name) {
  const b = BUILTIN[String(name).toLowerCase()];
  if (!b) return null;
  const image = b.images.map((p) => `images/${p}`).find((p) => mod.resolver.fileExt(p, ['png']));
  if (!image) return null;
  return {
    name,
    engine: 'builtin',
    sourcePath: '(built-in definition)',
    imagePaths: [image],
    renderType: 'auto',
    scale: 1,
    flipX: b.flipX,
    isPlayerData: null,
    antialiasing: true,
    singDuration: 4,
    danceEvery: null,
    offsetsScaled: false,
    position: [0, 0],
    healthIcon: b.healthIcon,
    healthColor: b.healthColor,
    vocalsFile: '',
    animations: b.animations.map((a) => ({ ...a, offset: [...a.offset], indices: a.indices ? [...a.indices] : null })),
  };
}

/**
 * Last resort: a sprite sheet with the character's name but no data file.
 * Animations are guessed from frame names and aligned automatically.
 */
export function autoCharacter(mod, name) {
  const cands = [`images/characters/${name}`, `images/${name}`, `images/characters/${name.toUpperCase()}`];
  const image = cands.find((p) => mod.resolver.fileExt(p, ['png']) && (mod.resolver.fileExt(p, ['xml', 'txt', 'json'])));
  if (!image) return null;
  return {
    name,
    engine: 'auto',
    sourcePath: `${image}.png (no character file, animations guessed)`,
    imagePaths: [image],
    renderType: 'auto',
    scale: 1,
    flipX: false,
    isPlayerData: null,
    antialiasing: true,
    singDuration: 4,
    danceEvery: null,
    offsetsScaled: false,
    position: [0, 0],
    healthIcon: name,
    healthColor: null,
    vocalsFile: '',
    animations: [],
    autoMap: true,
  };
}
