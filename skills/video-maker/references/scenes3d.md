# 3D scenes (Free Motion + React Three Fiber)

Index: [Rules](#rules) · [Ready-made scenes](#ready-made-scenes) · [New scene template](#new-scene-template) · [Recipes](#recipes) · [.glb models](#glb-models) · [Problems](#problems)

Use 3D for what the camera can't show: the path of the current, what's inside the box, the assembly
order, an exploded view. Scenes live in `src/scenes3d/`, registered by name in `registry.tsx`, and go into the video
with `{"type":"scene3d","scene":"Name","props":{...},"screen":"full"|"window"}`.

## Rules

- **All animation comes from the frame**: `useCurrentFrame()`, `spring({frame, fps})`, `interpolate()`.
  Forbidden: R3F's `useFrame()`, `Date.now()`, `performance.now()` for animation, `setTimeout`, `Math.random()`.
  Randomness: `random('seed-1')` from `freemotion` (always the same in preview and render).
- The `<ThreeCanvas>` (in `components/Scene3D.tsx`) already receives width/height and camera
  (`props.tilt` in degrees and `props.distance`). The scene only returns objects (meshes, extra lights).
- Use `<BaseScene>` (`scenes3d/util.tsx`): graphite background, lights and a workbench floor. `background` changes the color.
- `<Sequence>` inside the canvas needs `layout="none"`.
- Async loading (model, texture): `delayRender()` + after the object enters the scene, call
  `advance(performance.now())` from `useThree` and only then `continueRender()` (see `GLBModel.tsx`) — otherwise the
  rendered frame comes out without the object.
- Units: 1 unit ≈ 10 cm of workbench. Keep the assembly between −3 and 3 on x to fit the default camera.
- Run `npx tsc --noEmit` and check a frame: `node --import tsx tools/render.ts --still 0:12`.

## Ready-made scenes

| Name | Props | What for |
|---|---|---|
| `AssemblyExample` | `parts: [{shape: "box"\|"cylinder"\|"sphere", size: [x,y,z], position: [x,y,z], color, metal}]`, `interval` (frames between parts, 12), `drop` (4), `spin` (turns/min, 3), `tilt` | parts dropping into place in sequence, with a slow spin. Default: a simplified UPS |
| `EnergyFlow` | `blocks: [{name, position, size, color}]`, `wires: [{from, to, color, curve, on}]` (block indices; `on` = frame when the energy starts), `speed`, `particlesPerWire`, `spin` | particles traveling along the wires (outlet → charger → battery → router) |
| `ExplodedView` | `spread` (1.2), `start` (frame, 15) | layers separating (base, battery, board, lid) — template for exploded views |
| `GLBModel` | `file` (in public/models3d), `size` (3.2), `spin` (4), `rotation` [x,y,z] degrees, `entrance` | loads a .glb, centers it and adjusts the scale automatically |

## New scene template

```tsx
// src/scenes3d/ExplodedView.tsx
import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'freemotion';
import {spring} from '../spring';
import {BaseScene} from './util';

export type Props = {spread?: number; start?: number};

export const ExplodedView: React.FC<Props> = ({spread = 1.2, start = 15}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const open = spring({frame: frame - start, fps, config: {damping: 200}, durationInFrames: 30});
  const spin = interpolate(frame, [0, 10 * fps], [0, Math.PI / 2]);
  const layers = [
    {y: 0, color: '#3A3F45', h: 0.15}, // base
    {y: 0.6, color: '#2E2E2E', h: 1.0}, // battery
    {y: 1.3, color: '#1F6F43', h: 0.08}, // board
    {y: 1.5, color: '#F3F0E8', h: 0.3}, // lid
  ];
  return (
    <BaseScene>
      <group rotation={[0, spin, 0]}>
        {layers.map((l, i) => (
          <mesh key={i} position={[0, l.y + i * spread * open, 0]}>
            <boxGeometry args={[2, l.h, 1.4]} />
            <meshStandardMaterial color={l.color} roughness={0.6} />
          </mesh>
        ))}
      </group>
    </BaseScene>
  );
};
```
Register it: in `registry.tsx` import it and add `ExplodedView,` to the `SCENES_3D` object.

## Recipes

- **Sequential assembly**: `AssemblyExample` with the project's parts (approximate positions are enough).
  Sync with the speech: `onWord` on the overlay and `interval` to space out the parts.
- **Exploded view**: as in the template above — `spring` taking each layer from `y` to `y + i × spread`.
  To "close" it afterwards, use `interpolate(frame, [a, b], [1, 0])` multiplying the spread.
- **Layered build-up** (e.g. soldering traces): each part comes in with `scale` 0→1 via `spring(frame − i×8)`.
- **Orbiting camera**: rotate the `<group>` (simpler than moving the camera): `rotation={[0, (frame/fps/60)*turnsPerMin*2π, 0]}`.
  To change the camera height use `props.tilt`.
- **Labels**: instead of 3D text, use an `infoText`/`highlight` overlay on top of the 3D scene (more legible).
- **Current arrow**: `EnergyFlow` with a different `wires[].color` for positive/negative.

## .glb models

- Sources with a clear license: Poly Pizza (CC0/CC-BY), Sketchfab (filter "Downloadable" + CC license), Kenney (CC0),
  or export your own from Fusion 360/FreeCAD/Blender (glTF Binary).
- Save to `public/models3d/` and record source + license in `public/models3d/LICENSES.md`
  (CC-BY requires credit in the video description).
- Prefer models < 10 MB and < 200k triangles (CPU render gets slow).

## Problems

- **Black 3D render or WebGL error**: `node --import tsx tools/render.ts --gl swangle` (CPU, always works;
  ~2–3× slower). The default is `angle` (GPU).
- **Model doesn't show up**: check the file name; a red cube = loading error (see the Studio console).
- **Preview flickers differently from the render**: something is animating outside `useCurrentFrame()`.
