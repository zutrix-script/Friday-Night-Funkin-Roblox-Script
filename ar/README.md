# FNF AR

Friday Night Funkin' characters from your own mods, in your room. Open your
FNF or mod folder, pick a song, place the characters on your floor through
the camera, and watch them battle to the song's music, using the mod's own
sprites, animations and charts.

It is a web app (WebXR, three.js) and needs no install or build step. On
Android phones with ARCore, Chrome runs it in full AR. Every other phone
(iPhone included) gets **camera mode**: the same battle over your live
camera, and you can walk around the characters.

## Using it

1. Open the app on your phone (see *Hosting* below): Chrome on an ARCore
   Android phone for full AR, any phone browser for camera mode.
2. **Open your FNF folder** (the one with `assets` and `mods`), a single mod
   folder, or a `.zip` of either. On Android, folder picking isn't always
   possible: zip the folder with a file manager and open the zip.
3. **Songs** lists every song found, grouped by mod. Pick one to see its
   characters, difficulty and BPM. You can listen to it, change who plays
   each role, and set each character's **size**.
4. **Sprite sheets** lists every sprite sheet and Adobe Animate texture atlas
   in the opened mods, including character packs that have no songs. Tap one
   to play its animations and set its size. Then use *As opponent / As
   player / As girlfriend* to put it in a song. A sheet or atlas without a
   character file still works: its idle and sing animations are matched by
   their frame names or frame labels.
5. Choose how to watch (**Full AR**, **Camera** or **3D view**; the best one
   your phone supports is picked for you) and press **PLAY**. Allow the
   camera, point the phone at the floor, and tap **Place characters here**.
   The song starts after the countdown.

In AR you can:

* drag a character to move it, pinch to resize, and twist to turn it;
* drag the floor to move everyone;
* use **Move characters** to place them somewhere else;
* pause, seek and restart;
* **record** a video with the red button (see *Recording* below);
* hide characters or change their size in the Characters panel;
* adjust light, shadows, occlusion, volume and audio sync in the Light panel.

### Camera mode (phones without full AR)

iPhone and iPad browsers have no WebXR AR. Neither do Android phones without
ARCore or browsers other than Chrome. On these, **Camera** mode shows the
live rear camera with the characters standing on the floor in front of you.
The view turns with your phone (gyroscope), and the characters stay where you
put them as you walk around them, like a world filter in a camera app. The
home screen says why full AR isn't available on your phone.

* **Walking** is followed by watching the floor in the camera picture: the
  app tracks small spots of texture on the floor from frame to frame and
  works out how far the phone moved (the gyroscope gives the turning). It
  works best on a floor with some pattern (wood, tiles, a rug, carpet) in
  good light, moving smoothly with some floor in view. A plain white floor,
  darkness or a fast swing can lose it. The view then only turns until the
  floor is found again, and a hint says to point at the floor. Like any tracking from one camera it drifts a little over long
  walks: tap **Move characters** to put them back.
* The Light panel shows whether walking is being followed. **Follow my
  steps** turns it off (the view then only turns), and **Camera delay**
  sets how far the camera picture is behind the gyroscope (measured by
  default) if the characters wobble when you turn quickly.

* The floor isn't detected. It is assumed to be the phone's height below
  the phone. **Size** in the placing bar switches between *Floor ·
  standing* (1.4 m), *Floor · sitting* (1.0 m) and *On a table* (0.4 m,
  tabletop-size characters). The Light panel has a **Phone height** slider
  for anything in between. If the characters look too near or too far, set
  the height. If they slide when you turn the phone, set the **Camera
  angle** (the camera's field of view, 64° by default).
* A portrait picture is narrow. Hold the phone sideways to see the whole
  line-up.
* The light is estimated from the camera picture. As you look around, the
  app learns where the room is bright, then lights and shadows the
  characters to match.
* On iPhone, allow **Motion & Orientation Access** when asked. Without it,
  the camera still works but the view doesn't turn and walking isn't
  followed. The page must be opened over `https://`.

#### If it says access isn't allowed (iPhone)

Camera mode needs two permissions: **Motion & Orientation** (so the view
turns and follows your steps) and the **camera**. After PLAY, Safari asks
for motion first, then for the camera: tap **Allow** both times.

* **Motion access is off**: tap **Try again** in the app, then Allow. If
  Safari doesn't ask any more, close the tab, open the page again and press
  PLAY. If it still doesn't ask, go to Settings › Apps › Safari › Advanced ›
  Website Data, delete the site, and open the page again.
* **The camera could not start**: tap **Try again**, then Allow. If Safari
  doesn't ask, reload the page, or set Settings › Apps › Safari › Camera to
  *Ask* or *Allow*.
* Open the page in **Safari** (or Chrome), over `https://`. Links opened
  inside apps such as TikTok, Instagram or Discord open in the app's own
  browser, which often isn't allowed to use the camera. The app warns about
  this; use the app's menu › *Open in browser*.

The **3D view** shows only the characters over a plain backdrop, with no
camera. You can orbit around them.

### Recording

The red **record** button at the top records a video of the battle: the
camera picture with the characters on it (or the 3D view), with the song,
without the buttons. Tap it again to stop; it also stops by itself when the
song ends. You then get the video to watch and:

* **Save or share** (iPhone and Android): opens the share sheet. On iPhone,
  choose *Save Video* to put it in Photos, or share it straight to an app.
* **Download**: saves the file (MP4 on iPhone, MP4 or WebM elsewhere).

Full AR (WebXR) can't be recorded by a web page: the browser keeps the
camera picture private there. Use your phone's own screen recording
instead.

### Character sizes

Each character has one size (0.2× to 4×), remembered in your browser. The
song panel, the sprite sheet viewer and the in-game Characters panel all
change the same value, and so does pinching or scrolling a selected
character. A character keeps its size in every song, and each character in a
"Change Character" event keeps its own. The sheet viewer shows how tall that
is in AR at life size. *Reset positions* keeps sizes; *Normal sizes* sets
everyone back to 1×.

### Your files are only read

Mod files are read on your device and never uploaded, changed or deleted.
The app keeps nothing from them except a handle to a folder you chose, if
your browser supports reopening folders. You can forget it in Settings.

## What it understands

| | |
|---|---|
| Engines | Psych Engine (0.4–1.0), V-Slice (base game 0.3+), Codename Engine, classic / Kade |
| Charts | Psych / legacy JSON, V-Slice `-metadata` + `-chart`, Codename `strumLines` |
| Characters | `characters/*.json` (Psych), `data/characters/*.json` (V-Slice), `data/characters/*.xml` (Codename), base game characters |
| Sprite sheets | Sparrow `.xml`, Packer `.txt`, TexturePacker `.json` |
| Texture atlases | Adobe Animate (`Animation.json` + `spritemap*.json/.png`), both the optimized and the full-key format: symbols, frame labels, layers, loop / play once / single frame, tint, brightness, alpha and advanced color effects, rotated pieces, several spritemaps |
| Audio | `Inst` + `Voices` (single or per character), `.ogg` / `.mp3` / `.wav` |
| Events | character changes, Play Animation, Hey!, alt animations and alt idles, GF sections |

Animate atlas animations are found the way the engines look them up: by
frame label (V-Slice, Codename), else by symbol name (Psych's
`addBySymbol`); frame indices count from the label or symbol start. Each
frame is composited from its pieces once, while the song loads, into
ordinary textures. On phones, very large atlases are drawn a little smaller
to fit memory (the Characters panel notes it). Mask layers, filters (blur,
glow) and blend modes are not applied.

Lua and HScript scripts are not run. Stages are left out on purpose: only the
characters appear, standing on your real floor.

## How it looks real

* **Placement.** WebXR hit testing finds the floor. Anchors keep the
  characters fixed in the room. In camera mode, the gyroscope turns the 3D
  camera and its field of view is matched to the camera picture, so the
  characters stay on the floor as you look around. The phone's position
  comes from floor tracking: corners found on the floor are followed with
  pyramidal Lucas-Kanade optical flow in a worker, and the camera position
  is solved from them with the gyroscope's rotation (RANSAC, then a least
  squares refinement). The scale comes from the phone's height above the
  floor.
* **Light.** ARCore light estimation measures the room's light: its
  direction, intensity and color (spherical harmonics). It also lights the
  characters and supplies a reflection map where the phone supports it.
  Exposure adapts to the room. In camera mode, small samples of the camera
  picture are mapped onto the directions around you. Their average gives
  the ambient light, and the brightest patch (a window or a lamp) gives the
  main light's direction, color and strength.
* **Shading.** Each sprite gets a normal map generated from its outline, so
  it is shaded like a rounded figure rather than a flat card.
* **Shadows.** Every character casts a soft shadow, plus a contact shadow at
  its feet, on an invisible floor that only catches shadows.
* **Occlusion.** On phones with depth sensing, real objects in front of a
  character hide it.

## Hosting

The app is static files, but the camera and WebXR need HTTPS (or
`localhost`):

* **GitHub Pages**: if Pages is on for this repository, the app is at
  `https://<owner>.github.io/<repository>/ar/` once this folder is on the
  published branch.
* **On your computer, tested on a phone**:
  `python3 -m http.server 8000` in this folder, connect the phone by USB, run
  `adb reverse tcp:8000 tcp:8000`, and open `http://localhost:8000` in
  Chrome on the phone.

## Tests

```sh
python3 tests/fixtures/make_fixture.py /tmp/fnf-fixture   # needs Pillow + ffmpeg
export FNF_FIXTURE=/tmp/fnf-fixture

node --test tests/unit/*.test.mjs           # mod formats, zip reader, charts, performers, sprite sheets, camera math, floor tracking, recording
node tests/e2e/preview.e2e.mjs [shots/]     # Chromium + Playwright: songs, sheets, 3D view battle
node tests/e2e/camera.e2e.mjs [shots/]      # camera mode on an emulated phone: fake camera (a room, and a walk through it), virtual gyroscope, permissions, recording

# AR, with an emulated device (Meta's IWER + its synthetic environment):
npm install --no-save iwer @iwer/sem
node tests/e2e/ar.e2e.mjs [shots/]          # floor detection, placement, anchors, battle, exit
```

The fixture generator draws its own simple characters and sounds, so the
tests use no game assets.
