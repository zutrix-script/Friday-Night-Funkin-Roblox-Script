#!/usr/bin/env python3
"""Builds a synthetic Friday Night Funkin' install for tests.

    python3 make_fixture.py OUT_DIR

Creates OUT_DIR/FNF with:
  assets/        base game (legacy layout): BOYFRIEND, GF_assets, DADDY_DEAREST
                 sprite sheets (original animation names), countdown sounds,
                 health icons and one legacy song ("Tutorial Test", GF opponent)
  mods/Test Mod  Psych Engine mod: week, chart with sustains/alt/Hey!/events,
                 custom character "rapper", Inst + Voices
  mods/VSlice Mod  V-Slice mod: metadata + chart, character JSON, split vocals
  mods/Codename Mod  Codename mod: strumLines chart, XML character
  mods/Char Pack  no songs, only sprite sheets: a Sparrow sheet, a packer
                 (.txt) sheet and an Adobe Animate atlas folder (frame labels,
                 optimized keys)
Test Mod also has a sheet with no character file ("sheetguy"), a
non-character sheet (images/noteSplashes) and a Psych character drawn from an
Animate atlas by symbol name ("atlasdude"). VSlice Mod has an Animate atlas
character with full key names ("vatlas").
and OUT_DIR/FNF.zip with the same content.

Needs Pillow and ffmpeg. The art is simple coloured figures, drawn per pose so
animations are visible; all files are generated here (nothing copied).
"""
import json, math, os, random, shutil, struct, subprocess, sys, wave, zipfile
from PIL import Image, ImageDraw

OUT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else 'fixture-out')
ROOT = os.path.join(OUT, 'FNF')
BPM = 120
CROCHET = 60000 / BPM
STEP = CROCHET / 4
SONG_BEATS = 24
SR = 22050

def p(*parts):
    path = os.path.join(ROOT, *parts)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    return path

def write_json(obj, *parts):
    with open(p(*parts), 'w') as f:
        json.dump(obj, f, indent=1)

# ------------------------------------------------------------------ art

def draw_figure(pose, k, body, accent, face_right=True, scale=1.0, gf=False):
    """One frame of a simple character. pose: idle|left|down|up|right|hey|danceL|danceR."""
    W, H = int(260 * scale), int(400 * scale)
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    s = scale
    bob = math.sin(k / 3 * math.pi) * 6 * s if pose in ('idle', 'danceL', 'danceR') else 0
    crouch = 18 * s if pose == 'down' else 0
    lean = {'left': -16, 'right': 16, 'danceL': -8, 'danceR': 8}.get(pose, 0) * s
    cx = W / 2 + lean
    feet = H - 14 * s
    # legs and shoes
    hip = 260 * s + crouch + bob
    for dx in (-26, 26):
        d.rounded_rectangle([cx + dx * s - 14 * s - lean / 2, hip, cx + dx * s + 14 * s - lean / 2, feet - 12 * s], 8 * s, fill=(40, 40, 70, 255), outline=(0, 0, 0, 255), width=int(4 * s))
        d.rounded_rectangle([cx + dx * s - 24 * s - lean / 2, feet - 24 * s, cx + dx * s + 22 * s - lean / 2, feet], 10 * s, fill=(240, 240, 240, 255), outline=(0, 0, 0, 255), width=int(4 * s))
    # body
    top = 150 * s + crouch + bob
    d.rounded_rectangle([cx - 52 * s, top, cx + 52 * s, hip + 10 * s], 26 * s, fill=body, outline=(0, 0, 0, 255), width=int(5 * s))
    # arms
    sh_y = top + 26 * s
    arms = {
        'idle': [(-1, (-70, 90)), (1, (70, 90))],
        'danceL': [(-1, (-90, 40)), (1, (60, 100))],
        'danceR': [(-1, (-60, 100)), (1, (90, 40))],
        'left': [(-1, (-150, 0)), (1, (60, 95))],
        'right': [(-1, (-60, 95)), (1, (150, 0))],
        'up': [(-1, (-40, -140)), (1, (60, 95))],
        'down': [(-1, (-90, 110)), (1, (90, 110))],
        'hey': [(-1, (-110, -110)), (1, (110, -110))],
    }[pose]
    for side, (ax, ay) in arms:
        x0, y0 = cx + side * 46 * s, sh_y
        x1, y1 = x0 + ax * s * (1 if side < 0 else 1) * (1 if True else 1) - (side * 46 * s if False else 0), y0 + ay * s
        x1 = cx + ax * s
        d.line([(x0, y0), (x1, y1)], fill=(0, 0, 0, 255), width=int(26 * s))
        d.line([(x0, y0), (x1, y1)], fill=body, width=int(18 * s))
        d.ellipse([x1 - 15 * s, y1 - 15 * s, x1 + 15 * s, y1 + 15 * s], fill=(255, 220, 180, 255), outline=(0, 0, 0, 255), width=int(4 * s))
    # microphone in the first hand
    side, (ax, ay) = arms[0]
    mx, my = cx + ax * s, sh_y + ay * s
    d.rounded_rectangle([mx - 6 * s, my - 30 * s, mx + 6 * s, my], 4 * s, fill=(30, 30, 30, 255))
    d.ellipse([mx - 11 * s, my - 44 * s, mx + 11 * s, my - 22 * s], fill=(120, 120, 120, 255), outline=(0, 0, 0, 255), width=int(3 * s))
    # head
    hy = 90 * s + crouch + bob
    d.ellipse([cx - 58 * s, hy - 62 * s, cx + 58 * s, hy + 56 * s], fill=(255, 220, 180, 255), outline=(0, 0, 0, 255), width=int(5 * s))
    # hair / cap
    if gf:
        d.pieslice([cx - 66 * s, hy - 74 * s, cx + 66 * s, hy + 40 * s], 180, 360, fill=accent, outline=(0, 0, 0, 255), width=int(5 * s))
    else:
        d.chord([cx - 60 * s, hy - 70 * s, cx + 60 * s, hy + 10 * s], 180, 360, fill=accent, outline=(0, 0, 0, 255), width=int(5 * s))
        bx = cx + (40 if face_right else -100) * s
        d.rounded_rectangle([bx, hy - 34 * s, bx + 60 * s, hy - 20 * s], 6 * s, fill=accent, outline=(0, 0, 0, 255), width=int(4 * s))
    # eyes looking to the facing side
    f = 1 if face_right else -1
    for ex in (-6, 26):
        x = cx + f * ex * s
        d.ellipse([x - 9 * s, hy - 14 * s, x + 9 * s, hy + 10 * s], fill=(255, 255, 255, 255), outline=(0, 0, 0, 255), width=int(3 * s))
        d.ellipse([x + f * 2 * s - 4 * s, hy - 6 * s, x + f * 2 * s + 4 * s, hy + 4 * s], fill=(0, 0, 0, 255))
    mo = 14 if pose in ('left', 'right', 'up', 'down', 'hey') else 5
    d.ellipse([cx + f * 14 * s - 12 * s, hy + 20 * s, cx + f * 14 * s + 12 * s, hy + 20 * s + mo * s], fill=(120, 20, 40, 255), outline=(0, 0, 0, 255), width=int(3 * s))
    return im

def build_sheet(path_noext, frames):
    """frames: list of (name, Image). Trims each frame, packs rows, writes PNG + Sparrow XML."""
    packed = []
    x = y = row_h = 0
    max_w = 1400
    for name, im in frames:
        bbox = im.getbbox() or (0, 0, 1, 1)
        crop = im.crop(bbox)
        w, h = crop.size
        if x + w > max_w:
            x, y, row_h = 0, y + row_h + 2, 0
        packed.append((name, crop, x, y, bbox, im.size))
        x += w + 2
        row_h = max(row_h, h)
    W = max_w
    H = y + row_h + 2
    sheet = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    lines = ['<?xml version="1.0" encoding="utf-8"?>', f'<TextureAtlas imagePath="{os.path.basename(path_noext)}.png">']
    for name, crop, px, py, bbox, (fw, fh) in packed:
        sheet.paste(crop, (px, py))
        lines.append(f'\t<SubTexture name="{name}" x="{px}" y="{py}" width="{crop.size[0]}" height="{crop.size[1]}" frameX="{-bbox[0]}" frameY="{-bbox[1]}" frameWidth="{fw}" frameHeight="{fh}"/>')
    lines.append('</TextureAtlas>')
    sheet.save(path_noext + '.png', optimize=True)
    with open(path_noext + '.xml', 'w') as f:
        f.write('\n'.join(lines) + '\n')

def build_packer(path_noext, frames):
    """Spritesheet packer format: PNG + "name = x y w h" lines (no trimming)."""
    x = 0
    W = sum(im.size[0] + 2 for _, im in frames)
    H = max(im.size[1] for _, im in frames)
    sheet = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    lines = []
    for name, im in frames:
        sheet.paste(im, (x, 0))
        lines.append(f'{name} = {x} 0 {im.size[0]} {im.size[1]}')
        x += im.size[0] + 2
    sheet.save(path_noext + '.png', optimize=True)
    with open(path_noext + '.txt', 'w') as f:
        f.write('\n'.join(lines) + '\n')

def anim_frames(prefix, pose, n, **kw):
    return [(f'{prefix}{i:04d}', draw_figure(pose, i, **kw)) for i in range(n)]

def icon(path, color):
    im = Image.new('RGBA', (300, 150), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for i, c in enumerate([color, tuple(int(v * 0.6) for v in color[:3]) + (255,)]):
        ox = i * 150
        d.ellipse([ox + 20, 20, ox + 130, 130], fill=c, outline=(0, 0, 0, 255), width=8)
        d.ellipse([ox + 50, 55, ox + 68, 75], fill=(0, 0, 0, 255))
        d.ellipse([ox + 85, 55, ox + 103, 75], fill=(0, 0, 0, 255))
    im.save(path)

# ------------------------------------------------------------------ Adobe Animate texture atlases

def m3d(a=1, b=0, c=0, d=1, tx=0, ty=0):
    """Animate's Matrix3D as the 16-number list of the optimized format."""
    return [round(a, 5), round(b, 5), 0, 0, round(c, 5), round(d, 5), 0, 0, 0, 0, 1, 0, round(tx, 3), round(ty, 3), 0, 1]

def rot(theta, px, py, sx, sy):
    """Rotate a piece by theta (clockwise, y down) about its local point (px, py), placed at (sx, sy)."""
    co, si = math.cos(theta), math.sin(theta)
    return m3d(co, si, -si, co, sx - (co * px - si * py), sy - (si * px + co * py))

def atlas_pieces(body, accent):
    """Body parts of an Animate-style character, each its own sprite."""
    out = {}
    def piece(name, w, h):
        im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        out[name] = im
        return ImageDraw.Draw(im)
    d = piece('torso', 104, 140)
    d.rounded_rectangle([2, 2, 101, 137], 26, fill=body, outline=(0, 0, 0, 255), width=5)
    d = piece('head', 124, 124)
    d.ellipse([4, 8, 119, 121], fill=(255, 220, 180, 255), outline=(0, 0, 0, 255), width=5)
    d.chord([6, 2, 117, 74], 180, 360, fill=accent, outline=(0, 0, 0, 255), width=5)
    for ex in (62, 90):
        d.ellipse([ex - 9, 50, ex + 9, 74], fill=(255, 255, 255, 255), outline=(0, 0, 0, 255), width=3)
        d.ellipse([ex - 2, 58, ex + 6, 68], fill=(0, 0, 0, 255))
    d = piece('arm', 32, 112)
    d.line([(16, 8), (16, 90)], fill=(0, 0, 0, 255), width=24)
    d.line([(16, 8), (16, 90)], fill=body, width=16)
    d.ellipse([2, 82, 30, 110], fill=(255, 220, 180, 255), outline=(0, 0, 0, 255), width=4)
    d = piece('leg', 30, 96)
    d.rounded_rectangle([1, 1, 28, 94], 8, fill=(40, 40, 70, 255), outline=(0, 0, 0, 255), width=4)
    d = piece('shoe', 48, 26)
    d.rounded_rectangle([1, 1, 46, 24], 10, fill=(240, 240, 240, 255), outline=(0, 0, 0, 255), width=4)
    d = piece('mouth', 26, 18)
    d.ellipse([1, 1, 24, 16], fill=(120, 20, 40, 255), outline=(0, 0, 0, 255), width=3)
    return out

def write_spritemap(folder, pieces, rotate=('arm',)):
    """spritemap1.png + .json with numbered sprites like Animate writes; `rotate` pieces are stored turned 90° clockwise."""
    x, H, sprites, names, placed = 0, 0, [], {}, []
    for i, (key, im) in enumerate(pieces.items()):
        st = im.transpose(Image.Transpose.ROTATE_270) if key in rotate else im
        placed.append((st, x))
        names[key] = str(i)
        sprites.append({'SPRITE': {'name': str(i), 'x': x, 'y': 0, 'w': st.size[0], 'h': st.size[1], 'rotated': key in rotate}})
        x += st.size[0] + 2
        H = max(H, st.size[1])
    sheet = Image.new('RGBA', (x, H), (0, 0, 0, 0))
    for st, sx in placed:
        sheet.paste(st, (sx, 0))
    sheet.save(os.path.join(folder, 'spritemap1.png'), optimize=True)
    with open(os.path.join(folder, 'spritemap1.json'), 'w', encoding='utf-8-sig') as f:  # Animate writes a BOM
        json.dump({'ATLAS': {'SPRITES': sprites}, 'meta': {'app': 'Adobe Animate', 'version': '23.0', 'image': 'spritemap1.png', 'format': 'RGBA8888', 'size': {'w': x, 'h': H}, 'resolution': '1'}}, f)
    return names

def asi(sprite, m):
    return {'ASI': {'N': sprite, 'M3D': m}}

def si(sym, m, ff=0, lp='LP', c=None):
    d = {'SN': sym, 'IN': '', 'ST': 'G', 'FF': ff, 'LP': lp, 'TRP': {'x': 0, 'y': 0}, 'M3D': m}
    if c:
        d['C'] = c
    return {'SI': d}

def kf(i, du, els, label=None):
    d = {'I': i, 'DU': du, 'E': els}
    if label:
        d['N'] = label
    return d

ATLAS_SEGMENTS = [  # label, pose, frames, frames per keyframe
    ('idle', 'idle', 6, 1), ('singLEFT', 'left', 4, 2), ('singDOWN', 'down', 4, 2), ('singUP', 'up', 4, 2),
    ('singRIGHT', 'right', 4, 2), ('singLEFTmiss', 'miss', 2, 1), ('hey', 'hey', 3, 3)]

def atlas_pose(N, pose, k):
    """Elements of the head, arms and body layers for one keyframe."""
    cx = 130
    bob = round(math.sin(k / 3 * math.pi) * 6) if pose == 'idle' else 16 if pose == 'down' else 0
    top = 140 + bob
    la, ra = {'idle': (0.3, -0.3), 'left': (1.5, -0.3), 'right': (0.3, -1.5), 'up': (2.8, -0.3),
              'down': (0.15, -0.15), 'hey': (2.5, -2.5), 'miss': (0.6, -0.6)}[pose]
    la += 0.05 * k
    head = [asi(N['head'], m3d(tx=cx - 62, ty=26 + bob))]
    if pose in ('left', 'right', 'up', 'down', 'hey'):
        head.append(asi(N['mouth'], m3d(tx=cx + 4, ty=26 + bob + 88)))
    if pose == 'hey':  # a see-through ghost head (alpha color effect)
        head.append(si('ghost', m3d(tx=cx - 40, ty=-6), c={'M': 'CA', 'AM': 0.4}))
    arm_fx = {'M': 'CBRT', 'BRT': -0.3} if pose == 'miss' else None
    arms = [si('arm', rot(la, 16, 6, cx - 46, top + 26), c=arm_fx), si('arm', rot(ra, 16, 6, cx + 46, top + 26), c=arm_fx)]
    body_fx = {'M': 'T', 'TC': '#6040c0', 'TM': 0.6} if pose == 'miss' else None
    if pose == 'idle':
        body = [si('body', m3d(tx=cx - 52, ty=top), ff=k, lp='LP')]  # legs step with the beat
    elif pose == 'hey':
        body = [si('body', m3d(tx=cx - 52, ty=top), ff=0, lp='PO', c=body_fx)]
    else:
        body = [si('body', m3d(tx=cx - 52, ty=top), ff=0, lp='SF', c=body_fx)]
    return head, arms, body

def atlas_symbols(N):
    """Shared symbols: an arm, two stepping legs, the body (torso + legs) and a ghost head."""
    legs0 = [asi(N['leg'], m3d(tx=10)), asi(N['leg'], m3d(tx=70)), asi(N['shoe'], m3d(tx=0, ty=86)), asi(N['shoe'], m3d(tx=62, ty=86))]
    legs1 = [asi(N['leg'], m3d(tx=10)), asi(N['leg'], m3d(tx=70)), asi(N['shoe'], m3d(tx=0, ty=80)), asi(N['shoe'], m3d(tx=62, ty=86))]
    return [
        {'SN': 'arm', 'TL': {'L': [{'LN': 'Layer_1', 'FR': [kf(0, 1, [asi(N['arm'], m3d())])]}]}},
        {'SN': 'legs', 'TL': {'L': [{'LN': 'Layer_1', 'FR': [kf(0, 1, legs0), kf(1, 1, legs1)]}]}},
        {'SN': 'body', 'TL': {'L': [
            {'LN': 'torso', 'FR': [kf(0, 2, [asi(N['torso'], m3d())])]},
            {'LN': 'legs', 'FR': [kf(0, 2, [si('legs', m3d(tx=-3, ty=110), ff=0, lp='LP')])]},
            {'LN': 'mask', 'LT': 'Clp', 'FR': [kf(0, 2, [asi(N['shoe'], m3d(a=8, d=8, tx=-200, ty=-200))])]},  # mask layers are not drawn
        ]}},
        {'SN': 'ghost', 'TL': {'L': [{'LN': 'Layer_1', 'FR': [kf(0, 1, [asi(N['head'], m3d(a=0.7, d=0.7))])]}]}},
    ]

def build_animate_labels(folder, name, body, accent):
    """V-Slice style: one main timeline with a frame label per animation."""
    os.makedirs(folder, exist_ok=True)
    N = write_spritemap(folder, atlas_pieces(body, accent))
    labels, head_l, arms_l, body_l = [], [], [], []
    i = 0
    for label, pose, n, hold in ATLAS_SEGMENTS:
        labels.append(kf(i, n, [], label))
        for j in range(0, n, hold):
            head, arms, bod = atlas_pose(N, pose, j)
            du = min(hold, n - j)
            head_l.append(kf(i + j, du, head))
            arms_l.append(kf(i + j, du, arms))
            body_l.append(kf(i + j, du, bod))
        i += n
    anim = {
        'AN': {'N': name, 'SN': name, 'TL': {'L': [
            {'LN': 'labels', 'FR': labels}, {'LN': 'head', 'FR': head_l}, {'LN': 'arms', 'FR': arms_l}, {'LN': 'body', 'FR': body_l}]}},
        'SD': {'S': atlas_symbols(N)},
        'MD': {'FRT': 24},
    }
    return anim

def build_animate_symbols(folder, name, body, accent, prefix):
    """Psych style: one symbol per animation (found by symbol name), no labels."""
    os.makedirs(folder, exist_ok=True)
    N = write_spritemap(folder, atlas_pieces(body, accent))
    syms = atlas_symbols(N)
    for label, pose, n, hold in ATLAS_SEGMENTS:
        if pose == 'miss':
            continue
        layers = {'head': [], 'arms': [], 'body': []}
        for j in range(0, n, hold):
            head, arms, bod = atlas_pose(N, pose, j)
            du = min(hold, n - j)
            layers['head'].append(kf(j, du, head))
            layers['arms'].append(kf(j, du, arms))
            layers['body'].append(kf(j, du, bod))
        syms.append({'SN': f'{prefix} {pose}', 'TL': {'L': [{'LN': k, 'FR': v} for k, v in layers.items()]}})
    main = {'L': [{'LN': 'Layer_1', 'FR': [kf(0, 6, [si(f'{prefix} idle', m3d(), ff=0, lp='LP')])]}]}
    return {'AN': {'N': name, 'SN': name, 'TL': main}, 'SD': {'S': syms}, 'MD': {'FRT': 24}}

FULL_KEYS = {'AN': 'ANIMATION', 'N': 'name', 'SN': 'SYMBOL_name', 'TL': 'TIMELINE', 'L': 'LAYERS', 'LN': 'Layer_name',
             'LT': 'Layer_type', 'FR': 'Frames', 'I': 'index', 'DU': 'duration', 'E': 'elements', 'SI': 'SYMBOL_Instance',
             'ASI': 'ATLAS_SPRITE_instance', 'IN': 'Instance_Name', 'ST': 'symbolType', 'FF': 'firstFrame', 'LP': 'loop',
             'TRP': 'transformationPoint', 'M3D': 'Matrix3D', 'C': 'color', 'SD': 'SYMBOL_DICTIONARY', 'S': 'Symbols',
             'MD': 'metadata', 'FRT': 'framerate'}

def to_full_keys(o, key=None):
    """Optimized Animation.json -> the flavour with full key names."""
    if isinstance(o, list):
        if key == 'M3D':
            return {f'm{r}{c}': v for (r, c), v in zip([(r, c) for r in range(4) for c in range(4)], o)}
        return [to_full_keys(v) for v in o]
    if isinstance(o, dict):
        if key == 'C':
            names = {'M': 'mode', 'TC': 'tintColor', 'TM': 'tintMultiplier', 'AM': 'alphaMultiplier', 'BRT': 'brightness'}
            modes = {'T': 'Tint', 'CA': 'Alpha', 'CBRT': 'Brightness', 'AD': 'Advanced'}
            return {names.get(k, k): modes.get(v, v) if k == 'M' else v for k, v in o.items()}
        out = {}
        for k, v in o.items():
            if k == 'ST':
                v = {'G': 'graphic', 'MC': 'movieclip', 'B': 'button'}.get(v, v)
            elif k == 'LP':
                v = {'LP': 'loop', 'PO': 'playonce', 'SF': 'singleframe'}.get(v, v)
            elif k == 'LT':
                v = {'Clp': 'Clipper'}.get(v, v)
            else:
                v = to_full_keys(v, k)
            out[FULL_KEYS.get(k, k)] = v
        return out
    return o

def write_animation(anim, folder):
    with open(os.path.join(folder, 'Animation.json'), 'w', encoding='utf-8-sig') as f:
        json.dump(anim, f)

# ------------------------------------------------------------------ audio

def write_wav(path, samples):
    with wave.open(path, 'w') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(b''.join(struct.pack('<h', max(-32767, min(32767, int(s * 32767)))) for s in samples))

def to_ogg(wav, ogg):
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', wav, '-c:a', 'libvorbis', '-q:a', '2', ogg], check=True)
    os.remove(wav)

def inst_samples(seconds):
    n = int(seconds * SR)
    out = [0.0] * n
    beat = CROCHET / 1000
    rnd = random.Random(1)
    for i in range(n):
        t = i / SR
        tb = t % beat
        kick = math.sin(2 * math.pi * (55 + 90 * math.exp(-tb * 30)) * tb) * math.exp(-tb * 9)
        th = (t + beat / 2) % beat
        hat = (rnd.random() * 2 - 1) * math.exp(-th * 60) * 0.25
        bass = 0.18 * math.sin(2 * math.pi * [55, 55, 65.4, 49][int(t / (beat * 4)) % 4] * t)
        out[i] = 0.55 * kick + hat + bass
    return out

def voice_samples(seconds, notes, base_hz):
    n = int(seconds * SR)
    out = [0.0] * n
    for t_ms, d, ln in notes:
        f = base_hz * [1, 1.122, 1.335, 1.498][d]
        start = int(t_ms / 1000 * SR)
        dur = int((max(ln, 140)) / 1000 * SR)
        for j in range(dur):
            i = start + j
            if i >= n: break
            env = min(1, j / 200) * (1 - j / dur) ** 0.5
            out[i] += 0.35 * env * (math.sin(2 * math.pi * f * j / SR) + 0.3 * math.sin(4 * math.pi * f * j / SR))
    return out

def write_song_audio(folder, seconds, vocal_tracks):
    """vocal_tracks: {filename: (notes, hz)}"""
    os.makedirs(folder, exist_ok=True)
    write_wav(os.path.join(folder, 'Inst.wav'), inst_samples(seconds))
    to_ogg(os.path.join(folder, 'Inst.wav'), os.path.join(folder, 'Inst.ogg'))
    for name, (notes, hz) in vocal_tracks.items():
        write_wav(os.path.join(folder, name + '.wav'), voice_samples(seconds, notes, hz))
        to_ogg(os.path.join(folder, name + '.wav'), os.path.join(folder, name + '.ogg'))

def click(path, hz, dur=0.18):
    n = int(dur * SR)
    write_wav(path + '.wav', [0.6 * math.sin(2 * math.pi * hz * i / SR) * math.exp(-i / SR * 14) for i in range(n)])
    to_ogg(path + '.wav', path + '.ogg')

# ------------------------------------------------------------------ the song

# (beat, direction, sustain in steps) for opponent then player, call and response
OPP = [(0, 0, 0), (1, 3, 0), (2, 1, 0), (3, 2, 4), (4, 0, 0), (5, 0, 0), (6, 3, 2), (7, 2, 0),
       (16, 1, 0), (17, 2, 0), (18, 0, 0), (19, 3, 6)]
PLY = [(8, 0, 0), (9, 3, 0), (10, 1, 0), (11, 2, 4), (12, 3, 0), (13, 3, 0), (14, 0, 2), (15, 1, 0),
       (20, 2, 0), (21, 1, 0), (22, 3, 0), (23, 0, 4)]
def ms(b): return b * CROCHET
def notes_ms(lst): return [(ms(b), d, s * STEP) for b, d, s in lst]

def psych_chart(player1, player2, gf, events=True, alt_beat=5, hey_beat=13):
    sections = []
    for sec in range(SONG_BEATS // 4):
        b0, b1 = sec * 4, sec * 4 + 4
        must = any(b0 <= b < b1 for b, _, _ in PLY) and not any(b0 <= b < b1 for b, _, _ in OPP)
        sn = []
        for b, d, s in OPP:
            if b0 <= b < b1:
                data = d + (4 if must else 0)
                n = [ms(b), data, s * STEP]
                if b == alt_beat: n.append('Alt Animation')
                sn.append(n)
        for b, d, s in PLY:
            if b0 <= b < b1:
                data = d + (0 if must else 4)
                n = [ms(b), data, s * STEP]
                if b == hey_beat: n.append('Hey!')
                sn.append(n)
        sections.append({'sectionNotes': sn, 'lengthInSteps': 16, 'mustHitSection': must, 'sectionBeats': 4, 'typeOfSection': 0, 'altAnim': False, 'gfSection': False, 'bpm': BPM, 'changeBPM': False})
    song = {'song': 'Rap Test', 'notes': sections, 'bpm': BPM, 'needsVoices': True, 'player1': player1, 'player2': player2, 'gfVersion': gf, 'speed': 2.2, 'stage': 'stage', 'validScore': True}
    if events:
        song['events'] = [[ms(18), [['Play Animation', 'hey', 'bf'], ['Hey!', 'gf', '0.6']]]]
    return {'song': song}

def main():
    if os.path.exists(OUT):
        shutil.rmtree(OUT)
    os.makedirs(ROOT)
    seconds = SONG_BEATS * CROCHET / 1000 + 1.5

    # ---- base game assets (legacy, original animation names)
    chars = os.path.join(ROOT, 'assets', 'shared', 'images', 'characters')
    os.makedirs(chars)
    bf = dict(body=(49, 176, 209, 255), accent=(220, 40, 60, 255), face_right=False, scale=0.85)
    build_sheet(os.path.join(chars, 'BOYFRIEND'),
        anim_frames('BF idle dance', 'idle', 6, **bf) + anim_frames('BF NOTE LEFT0', 'left', 3, **bf) +
        anim_frames('BF NOTE DOWN0', 'down', 3, **bf) + anim_frames('BF NOTE UP0', 'up', 3, **bf) +
        anim_frames('BF NOTE RIGHT0', 'right', 3, **bf) + anim_frames('BF HEY!!', 'hey', 3, **bf))
    gfk = dict(body=(165, 0, 77, 255), accent=(150, 30, 30, 255), face_right=True, scale=0.9, gf=True)
    gfr = [(f'GF Dancing Beat{i:04d}', draw_figure('danceL' if i < 15 else 'danceR', i % 6, **gfk)) for i in range(30)]
    build_sheet(os.path.join(chars, 'GF_assets'), gfr + anim_frames('GF Cheer', 'hey', 3, **gfk) +
        anim_frames('GF left note', 'left', 2, **gfk) + anim_frames('GF Right Note', 'right', 2, **gfk) +
        anim_frames('GF Up Note', 'up', 2, **gfk) + anim_frames('GF Down Note', 'down', 2, **gfk))
    dad = dict(body=(175, 102, 206, 255), accent=(30, 10, 40, 255), face_right=True, scale=1.25)
    build_sheet(os.path.join(chars, 'DADDY_DEAREST'),
        anim_frames('Dad idle dance', 'idle', 6, **dad) + anim_frames('Dad Sing Note LEFT', 'left', 3, **dad) +
        anim_frames('Dad Sing Note DOWN', 'down', 3, **dad) + anim_frames('Dad Sing Note UP', 'up', 3, **dad) +
        anim_frames('Dad Sing Note RIGHT', 'right', 3, **dad))
    icons = os.path.join(ROOT, 'assets', 'preload', 'images', 'icons')
    os.makedirs(icons)
    icon(os.path.join(icons, 'icon-bf.png'), (49, 176, 209, 255))
    icon(os.path.join(icons, 'icon-gf.png'), (165, 0, 77, 255))
    icon(os.path.join(icons, 'icon-dad.png'), (175, 102, 206, 255))
    sounds = os.path.join(ROOT, 'assets', 'shared', 'sounds')
    os.makedirs(sounds)
    for name, hz in [('intro3', 520), ('intro2', 620), ('intro1', 740), ('introGo', 990)]:
        click(os.path.join(sounds, name), hz)
    # a legacy base song where GF is the opponent (like Tutorial)
    tut = psych_chart('bf', 'gf', 'gf', events=False, alt_beat=-1, hey_beat=-1)
    tut['song']['song'] = 'Tutorial Test'
    for k in ('gfVersion', 'events'):
        tut['song'].pop(k, None)
    write_json(tut, 'assets', 'data', 'tutorial-test', 'tutorial-test.json')
    write_json(tut, 'assets', 'data', 'tutorial-test', 'tutorial-test-hard.json')
    write_song_audio(os.path.join(ROOT, 'assets', 'songs', 'tutorial-test'), seconds, {'Voices': (notes_ms(OPP + PLY), 330)})

    # ---- Psych mod
    mod = ['mods', 'Test Mod']
    write_json({'name': 'Test Mod', 'description': 'A generated Psych Engine mod for tests.', 'color': [255, 120, 0]}, *mod, 'pack.json')
    write_json({'songs': [['Rap Test', 'rapper', [255, 120, 0]]], 'weekName': 'Test Week', 'storyName': 'Test', 'weekCharacters': ['rapper', 'bf', 'gf'], 'difficulties': 'Easy, Normal, Hard'}, *mod, 'weeks', 'testweek.json')
    chart = psych_chart('bf', 'rapper', 'gf')
    for diff in ('', '-easy', '-hard'):
        write_json(chart, *mod, 'data', 'rap-test', f'rap-test{diff}.json')
    write_json({'song': {'notes': [], 'events': [[ms(20), [['Alt Idle Animation', 'dad', '']]]]}}, *mod, 'data', 'rap-test', 'events.json')
    write_song_audio(p(*mod, 'songs', 'rap-test', 'x'.strip('x')) if False else os.path.join(ROOT, *mod, 'songs', 'rap-test'), seconds,
                     {'Voices': (notes_ms(OPP + PLY), 300)})
    rp = dict(body=(255, 120, 0, 255), accent=(30, 30, 30, 255), face_right=True, scale=1.05)
    os.makedirs(os.path.join(ROOT, *mod, 'images', 'characters'))
    build_sheet(os.path.join(ROOT, *mod, 'images', 'characters', 'rapper'),
        anim_frames('rapper idle', 'idle', 8, **rp) + anim_frames('rapper left', 'left', 3, **rp) +
        anim_frames('rapper down', 'down', 3, **rp) + anim_frames('rapper up', 'up', 3, **rp) +
        anim_frames('rapper right', 'right', 3, **rp) + anim_frames('rapper alt left', 'hey', 3, **rp))
    write_json({
        'animations': [
            {'anim': 'idle', 'name': 'rapper idle', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, 0]},
            {'anim': 'singLEFT', 'name': 'rapper left', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [10, 0]},
            {'anim': 'singDOWN', 'name': 'rapper down', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, -18]},
            {'anim': 'singUP', 'name': 'rapper up', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, 12]},
            {'anim': 'singRIGHT', 'name': 'rapper right', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [-10, 0]},
            {'anim': 'singLEFT-alt', 'name': 'rapper alt left', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, 0]},
        ],
        'image': 'characters/rapper', 'scale': 1, 'sing_duration': 4, 'healthicon': 'rapper', 'position': [0, 0],
        'camera_position': [0, 0], 'flip_x': False, 'no_antialiasing': False, 'healthbar_colors': [255, 120, 0],
    }, *mod, 'characters', 'rapper.json')
    os.makedirs(os.path.join(ROOT, *mod, 'images', 'icons'))
    icon(os.path.join(ROOT, *mod, 'images', 'icons', 'icon-rapper.png'), (255, 120, 0, 255))

    # ---- V-Slice mod
    vm = ['mods', 'VSlice Mod']
    write_json({'title': 'VSlice Mod', 'description': 'Generated V-Slice mod', 'api_version': '0.6.0', 'mod_version': '1.0.0'}, *vm, '_polymod_meta.json')
    write_json({'version': '2.2.4', 'songName': 'Pixel Clash', 'artist': 'Test Kawai', 'timeFormat': 'ms', 'timeChanges': [{'t': 0, 'bpm': BPM, 'n': 4, 'd': 4}],
                'offsets': {'instrumental': 0, 'vocals': {}}, 'playData': {'difficulties': ['easy', 'normal', 'hard'], 'characters': {'player': 'bf', 'girlfriend': 'gf', 'opponent': 'vrapper'}, 'stage': 'mainStage', 'noteStyle': 'funkin'},
                'generatedBy': 'fixture'}, *vm, 'data', 'songs', 'pixel-clash', 'pixel-clash-metadata.json')
    vnotes = [{'t': ms(b), 'd': d + 4, 'l': s * STEP} for b, d, s in OPP] + [{'t': ms(b), 'd': d, 'l': s * STEP} for b, d, s in PLY]
    write_json({'version': '2.0.0', 'scrollSpeed': {'default': 2}, 'events': [{'t': ms(18), 'e': 'PlayAnimation', 'v': {'target': 'bf', 'anim': 'hey', 'force': True}}],
                'notes': {d: vnotes for d in ('easy', 'normal', 'hard')}, 'generatedBy': 'fixture'}, *vm, 'data', 'songs', 'pixel-clash', 'pixel-clash-chart.json')
    write_song_audio(os.path.join(ROOT, *vm, 'songs', 'pixel-clash'), seconds,
                     {'Voices-bf': (notes_ms(PLY), 340), 'Voices-vrapper': (notes_ms(OPP), 250)})
    vr = dict(body=(80, 200, 120, 255), accent=(250, 250, 60, 255), face_right=True, scale=1.0)
    os.makedirs(os.path.join(ROOT, *vm, 'images', 'characters'))
    build_sheet(os.path.join(ROOT, *vm, 'images', 'characters', 'vrapper'),
        anim_frames('vr idle', 'idle', 6, **vr) + anim_frames('vr left', 'left', 3, **vr) + anim_frames('vr down', 'down', 3, **vr) +
        anim_frames('vr up', 'up', 3, **vr) + anim_frames('vr right', 'right', 3, **vr))
    write_json({'version': '1.0.0', 'name': 'V Rapper', 'renderType': 'sparrow', 'assetPath': 'characters/vrapper', 'scale': 1.0, 'singTime': 8.0, 'flipX': False,
                'healthIcon': {'id': 'dad'}, 'animations': [
                    {'name': 'idle', 'prefix': 'vr idle', 'offsets': [0, 0]},
                    {'name': 'singLEFT', 'prefix': 'vr left', 'offsets': [8, 0]},
                    {'name': 'singDOWN', 'prefix': 'vr down', 'offsets': [0, -15]},
                    {'name': 'singUP', 'prefix': 'vr up', 'offsets': [0, 10]},
                    {'name': 'singRIGHT', 'prefix': 'vr right', 'offsets': [-8, 0]}]}, *vm, 'data', 'characters', 'vrapper.json')
    va = os.path.join(ROOT, *vm, 'images', 'characters', 'vatlas')
    write_animation(to_full_keys(build_animate_labels(va, 'vatlas', (60, 200, 120, 255), (20, 20, 20, 255))), va)
    write_json({'version': '1.0.0', 'name': 'V Atlas', 'renderType': 'animateatlas', 'assetPath': 'shared:characters/vatlas', 'scale': 1.0, 'singTime': 8.0, 'flipX': False,
                'offsets': [0, 0], 'healthIcon': {'id': 'vatlas'}, 'animations': [
                    {'name': 'idle', 'prefix': 'idle', 'frameRate': 24, 'looped': False, 'offsets': [0, 0]},
                    {'name': 'singLEFT', 'prefix': 'singLEFT', 'offsets': [0, 0]},
                    {'name': 'singDOWN', 'prefix': 'singDOWN', 'offsets': [0, 0]},
                    {'name': 'singUP', 'prefix': 'singUP', 'frameIndices': [0, 2], 'offsets': [0, 0]},
                    {'name': 'singRIGHT', 'prefix': 'singRIGHT', 'offsets': [0, 0]},
                    {'name': 'singLEFTmiss', 'prefix': 'singLEFTmiss', 'offsets': [0, 0]},
                    {'name': 'hey', 'prefix': 'hey', 'offsets': [0, 0]}]}, *vm, 'data', 'characters', 'vatlas.json')

    # ---- Codename mod
    cm = ['mods', 'Codename Mod']
    write_json({'name': 'Code Duel', 'displayName': 'Code Duel', 'bpm': BPM, 'difficulties': ['hard'], 'icon': 'dad', 'color': '#3355ff'}, *cm, 'songs', 'code-duel', 'meta.json')
    def sl(lst, typ, char, pos):
        return {'characters': [char], 'type': typ, 'position': pos, 'notes': [{'time': ms(b), 'id': d, 'sLen': s * STEP, 'type': 0} for b, d, s in lst]}
    write_json({'strumLines': [sl(OPP, 0, 'crapper', 'dad'), sl(PLY, 1, 'bf', 'boyfriend'), {'characters': ['gf'], 'type': 2, 'position': 'girlfriend', 'notes': [], 'visible': False}],
                'events': [{'time': ms(20), 'name': 'Play Animation', 'params': [1, 'hey', True]}], 'meta': {'name': 'code-duel'}, 'codenameChart': True, 'stage': 'stage', 'scrollSpeed': 2, 'noteTypes': []},
               *cm, 'songs', 'code-duel', 'charts', 'hard.json')
    write_song_audio(os.path.join(ROOT, *cm, 'songs', 'code-duel', 'song'), seconds, {'Voices': (notes_ms(OPP + PLY), 280)})
    cr = dict(body=(60, 90, 255, 255), accent=(255, 255, 255, 255), face_right=True, scale=1.1)
    os.makedirs(os.path.join(ROOT, *cm, 'images', 'characters'))
    build_sheet(os.path.join(ROOT, *cm, 'images', 'characters', 'crapper'),
        anim_frames('cr idle', 'idle', 6, **cr) + anim_frames('cr left', 'left', 3, **cr) + anim_frames('cr down', 'down', 3, **cr) +
        anim_frames('cr up', 'up', 3, **cr) + anim_frames('cr right', 'right', 3, **cr))
    xml = '''<!DOCTYPE codename-engine-character>
<character isPlayer="false" flipX="false" holdTime="4" icon="dad" color="#3355FF" sprite="crapper">
\t<anim name="idle" anim="cr idle" fps="24" loop="false" x="0" y="0"/>
\t<anim name="singLEFT" anim="cr left" fps="24" loop="false" x="6" y="0"/>
\t<anim name="singDOWN" anim="cr down" fps="24" loop="false" x="0" y="-14"/>
\t<anim name="singUP" anim="cr up" fps="24" loop="false" x="0" y="9"/>
\t<anim name="singRIGHT" anim="cr right" fps="24" loop="false" x="-6" y="0"/>
</character>
'''
    with open(p(*cm, 'data', 'characters', 'crapper.xml'), 'w') as f:
        f.write(xml)

    # Psych character drawn from an Adobe Animate atlas, animations by symbol name
    ad = os.path.join(ROOT, *mod, 'images', 'characters', 'atlasdude')
    write_animation(build_animate_symbols(ad, 'atlasdude', (230, 60, 160, 255), (250, 250, 250, 255), 'dude'), ad)
    write_json({'animations': [
        {'anim': 'idle', 'name': 'dude idle', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, 0]},
        {'anim': 'singLEFT', 'name': 'dude left', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, 0]},
        {'anim': 'singDOWN', 'name': 'dude down', 'fps': 24, 'loop': False, 'indices': [0, 1, 2, 3, 9], 'offsets': [0, 0]},
        {'anim': 'singUP', 'name': 'dude up', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, 0]},
        {'anim': 'singRIGHT', 'name': 'dude right', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, 0]},
        {'anim': 'hey', 'name': 'dude hey', 'fps': 24, 'loop': False, 'indices': [], 'offsets': [0, 0]}],
        'image': 'characters/atlasdude', 'scale': 1, 'sing_duration': 4, 'healthicon': 'atlasdude', 'position': [0, 0],
        'camera_position': [0, 0], 'flip_x': False, 'no_antialiasing': False, 'healthbar_colors': [230, 60, 160]},
        *mod, 'characters', 'atlasdude.json')

    # ---- sprite sheets without character files
    sg = dict(body=(150, 90, 230, 255), accent=(255, 255, 255, 255), face_right=False, scale=0.95)
    build_sheet(os.path.join(ROOT, *mod, 'images', 'characters', 'sheetguy'),
        anim_frames('SheetGuy idle dance', 'idle', 6, **sg) + anim_frames('SheetGuy NOTE LEFT', 'left', 3, **sg) +
        anim_frames('SheetGuy NOTE DOWN', 'down', 3, **sg) + anim_frames('SheetGuy NOTE UP', 'up', 3, **sg) +
        anim_frames('SheetGuy NOTE RIGHT', 'right', 3, **sg) + anim_frames('SheetGuy NOTE LEFT MISS', 'down', 2, **sg))
    splash = []
    for i in range(4):
        im = Image.new('RGBA', (90, 90), (0, 0, 0, 0))
        ImageDraw.Draw(im).ellipse([10 + i * 4, 10 + i * 4, 80 - i * 4, 80 - i * 4], fill=(40, 200, 255, 200 - i * 40))
        splash.append((f'note splash blue{i:04d}', im))
    build_sheet(os.path.join(ROOT, *mod, 'images', 'noteSplashes'), splash)

    pack = ('mods', 'Char Pack')
    os.makedirs(os.path.join(ROOT, *pack, 'images', 'characters'))
    pk = dict(body=(240, 70, 70, 255), accent=(255, 220, 0, 255), face_right=True, scale=0.9)
    build_sheet(os.path.join(ROOT, *pack, 'images', 'characters', 'packchar'),
        anim_frames('packchar idle', 'idle', 6, **pk) + anim_frames('packchar left', 'left', 2, **pk) +
        anim_frames('packchar down', 'down', 2, **pk) + anim_frames('packchar up', 'up', 2, **pk) +
        anim_frames('packchar right', 'right', 2, **pk))
    px = dict(body=(90, 220, 255, 255), accent=(0, 0, 0, 255), face_right=True, scale=0.35)
    build_packer(os.path.join(ROOT, *pack, 'images', 'characters', 'pixelpal'),
        anim_frames('idle', 'idle', 4, **px) + anim_frames('left', 'left', 2, **px) + anim_frames('right', 'right', 2, **px))
    # Adobe Animate atlas (optimized keys, frame labels), no character file
    ag = os.path.join(ROOT, *pack, 'images', 'characters', 'animguy')
    write_animation(build_animate_labels(ag, 'animguy', (255, 150, 40, 255), (40, 40, 200, 255)), ag)
    write_json({'title': 'Char Pack', 'description': 'Characters only', 'api_version': '0.8.0'}, *pack, 'pack.json')

    # ---- zip of everything
    zpath = os.path.join(OUT, 'FNF.zip')
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED) as z:
        for d, _, fs in os.walk(ROOT):
            for f in sorted(fs):
                full = os.path.join(d, f)
                rel = os.path.relpath(full, OUT)
                # store audio, deflate the rest (both paths of the zip reader)
                z.write(full, rel, compress_type=zipfile.ZIP_STORED if f.endswith('.ogg') else zipfile.ZIP_DEFLATED)
    print(ROOT)
    print(zpath)

if __name__ == '__main__':
    main()
