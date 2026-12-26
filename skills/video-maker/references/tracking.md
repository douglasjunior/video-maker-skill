# Body tracking: skeleton, light trail and 3D critter in hand

Three effects that follow the person's body, with no sensor or green screen:

| Overlay | What it does |
|---|---|
| `skeleton` | draws the skeleton (33 body points + 21 per hand) stuck to the body, neon, line or dots style |
| `trail` | light trail following the fingertip (or wrist, nose) |
| `objectInHand` | a 3D critter/object standing on the palm, with a shadow, a sparkle entrance and its own animation |

## 1. Track the clip (once per clip)

```
node --import tsx tools/track_body.ts clips/IMG_0042.mp4                 # whole clip
node --import tsx tools/track_body.ts clips/IMG_0042.mp4 --start 5 --end 20
```
Creates `public/tracking/IMG_0042.json` (normalized points per frame). Uses MediaPipe Tasks (Apache 2.0,
PoseLandmarker + HandLandmarker) on CPU (WebAssembly) inside a headless Chrome: ~10–30 frames/s at 1080p. It decides
which side each hand is on by its distance to the body's wrist, interpolates short gaps and smooths with a One Euro filter.

Nothing to install besides the project's `npm ci` (`playwright-core` + `@mediapipe/tasks-vision`) and a
Chromium-based browser: `--browser PATH`, the `VIDEO_MAKER_BROWSER` variable, the render browser
(`node --import tsx tools/render.ts --prepare-browser --download`) or the system Chrome/Edge/Chromium, in that order.
On the first run the models are missing (~40 MB, Google Storage): the tool stops with exit code 3 asking for
authorization; after the user's "yes", run it again with `--download` (with no browser found, `--download` also
fetches the render browser, ~100 MB). Network that blocks Google Storage: tracking isn't available — use the effects that
don't need it.
Default `--model heavy` (the most accurate); `--model full` is ~2× faster.

Check the output: "body in X% of frames, left hand Y%". A hand below ~70% in a segment = the effect disappears and
comes back. Record with: whole body/hands in frame, good light, no other people in the background, no heavy motion blur.

## 2. Use it in project.json

The tracking applies to the shots of the scene whose clip was tracked — the drawing follows even with a slow zoom,
a vertical clip with blurred background or speed-up (the math uses the same transform as the shot). Image shots interrupt tracking, including trails and hand effects.

```json
{"type": "skeleton", "style": "neon", "dim": 0.35, "at": 0}
{"type": "skeleton", "style": "line", "body": false, "hands": true, "thickness": 4}
{"type": "trail", "point": "right-index", "color": "#3CF0FF", "length": 20, "thickness": 18}
{"type": "objectInHand", "hand": "left", "scale": 1.6, "sound": "pop"}
{"type": "objectInHand", "model": "Fox.glb", "animation": "Survey", "hand": "right", "scale": 1.5, "turn": 50}
```

### skeleton
| Field | Default | |
|---|---|---|
| `style` | `"neon"` | `neon` (glow), `line` (clean), `dots` (joints only) |
| `color`, `handColor` | cyan / accent color | |
| `body`, `hands`, `head` | true | turn parts on/off |
| `thickness` | 6 | in px at 1080p |
| `dim` | 0.25 | darkens the video behind (0 = none) |

### trail
| Field | Default | |
|---|---|---|
| `point` | `right-index` | `left-index`, `right-thumb`, `left-thumb`, `right-wrist`, `left-wrist`, `nose` |
| `length` | 14 | tail frames |
| `thickness`, `color`, `sparks` | 14, accent, true | |

"Right/left" = the person's (not the screen's).

### objectInHand
| Field | Default | |
|---|---|---|
| `model` | — | `.glb` in `public/models3d/`. No model: the procedural 3D **Critter** (no file, no license) |
| `animation` | 1st | name or index of the .glb animation (e.g. Fox: `Survey`, `Walk`, `Run`) |
| `hand` | `auto` | `left`, `right` or `auto` (whichever is visible, preferring the right) |
| `scale` | 1 | size relative to the hand (1 ≈ wrist to fingertip) |
| `offset` | [0, 0] | fine adjustment in "hands" (positive y = up) |
| `turn` | 0 | angle (degrees) around the vertical axis — turn the critter toward the camera |
| `spin` | 0 | turns per minute spinning in place |
| `shadow` | true | contact shadow on the palm |
| `critter` | — | Critter props: `{"color": "#FFC21A", "bellyColor": "#FFE7A3", "antennaColor": "#3CF0FF", "hops": 0.9, "wave": true}` |

Works best with the **palm facing up** and the hand still or moving slowly; the object follows the hand's position,
size and tilt. When the hand disappears, the object fades out over 6 frames and reappears when the hand comes back.
There's no occlusion by the fingers (the critter is always in front of the hand).

## Animated 3D models (.glb)

- They must be "standing" on the Y axis (glTF default). Scale is adjusted automatically from the height.
- Sources: Khronos glTF Sample Assets (Fox: CC0 + rig CC-BY 4.0, credit "tomkranis"), three.js examples
  (Parrot, Flamingo, Stork, Horse — animated), Quaternius (CC0 animals), Poly Pizza, Sketchfab (filter CC).
- Record source and license in `public/models3d/LICENSES.md`.

## Honest limits

- It's 2D tracking from a regular camera: the critter doesn't "know" the exact depth or the scene lighting. In a
  close-up, with a steady hand and good light, it's convincing; in a wide shot or with a fast hand, it looks pasted on.
- People in the background can confuse the detector (it follows the most visible person).
- Tracking on CPU: ~1–2 min per minute of 1080p video.
