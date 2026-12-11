# FNF AR

Friday Night Funkin' characters from your own mods, in your room. Open your
FNF or mod folder, pick a song, place the characters on your floor through
the camera, and watch them battle to the song's music, using the mod's own
sprites, animations and charts.

It is a web app (WebXR, three.js). It runs in Chrome on Android phones with
ARCore and needs no install or build step.

## Using it

1. Open the app on an ARCore phone in Chrome (see *Hosting* below).
2. **Open your FNF folder** (the one with `assets` and `mods`), a single mod
   folder, or a `.zip` of either. On Android, folder picking isn't always
   possible: zip the folder with a file manager and open the zip.
3. **Songs** lists every song found, grouped by mod. Pick one to see its
   characters, difficulty and BPM. You can listen to it, or change who plays
   each role.
4. **Sprite sheets** lists every sprite sheet in the opened mods, including
   character packs that have no songs. Tap one to play its animations. Then
   use *As opponent / As player / As girlfriend* to put it in a song. A sheet
   without a character file still works: its idle and sing animations are
   matched by their frame names.
5. Press **PLAY**. Allow the camera, point the phone at the floor, and tap
   **Place characters here**. The song starts after the countdown.

In AR you can:

* drag a character to move it, pinch to resize, and twist to turn it;
* drag the floor to move everyone;
* use **Move characters** to place them somewhere else;
* pause, seek and restart;
* hide characters or change their size in the Characters panel;
* adjust light, shadows, occlusion, volume and audio sync in the Light panel.

On devices without AR (for example iPhone and iPad, whose browsers have no
WebXR AR), the same battle plays in a **3D view** you can orbit.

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
| Audio | `Inst` + `Voices` (single or per character), `.ogg` / `.mp3` / `.wav` |
| Events | character changes, Play Animation, Hey!, alt animations and alt idles, GF sections |

Not supported yet: Adobe Animate texture atlases (they are listed, but
marked as unsupported). Lua and HScript scripts are not run. Stages are left
out on purpose: only the characters appear, standing on your real floor.

## How it looks real

* **Placement.** WebXR hit testing finds the floor. Anchors keep the
  characters fixed in the room.
* **Light.** ARCore light estimation measures the room's light: its
  direction, intensity and color (spherical harmonics). It also lights the
  characters and supplies a reflection map where the phone supports it.
  Exposure adapts to the room.
* **Shading.** Each sprite gets a normal map generated from its outline, so
  it is shaded like a rounded figure rather than a flat card.
* **Shadows.** Every character casts a soft shadow, plus a contact shadow at
  its feet, on an invisible floor that only catches shadows.
* **Occlusion.** On phones with depth sensing, real objects in front of a
  character hide it.

## Hosting

The app is static files, but WebXR needs HTTPS (or `localhost`):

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

node --test tests/unit/*.test.mjs           # mod formats, zip reader, charts, performers, sprite sheets
node tests/e2e/preview.e2e.mjs [shots/]     # Chromium + Playwright: songs, sheets, 3D view battle

# AR, with an emulated device (Meta's IWER + its synthetic environment):
npm install --no-save iwer @iwer/sem
node tests/e2e/ar.e2e.mjs [shots/]          # floor detection, placement, anchors, battle, exit
```

The fixture generator draws its own simple characters and sounds, so the
tests use no game assets.
