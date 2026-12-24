# Animations that explain

Overlay `animation`: drawings in React that follow the narration. Use one when the footage can't show it: a comparison, a sequence,
a cause, a number. If a real picture shows it, use the picture. For objects in space, `scene3d` (scenes3d.md).

```json
{"type": "animation", "name": "BarCompare", "screen": "full",
 "cues": {"bar1": "before", "bar2": "after"},
 "props": {"title": "Export time", "unit": "s", "bars": [{"label": "Before", "value": 59}, {"label": "After", "value": 45, "highlight": true}]}}
```

`cues` tie moments of the drawing to words of the narration (or to seconds). Change the text, regenerate the voice, and the
animation follows. `screen: "window"` puts it over the footage.

| Ready | Props | Cues |
|---|---|---|
| `BarCompare` | `title`, `prefix` (`"$"`), `unit`, `bars: [{label, value, highlight}]` | `bar1`, `bar2`… |
| `Flow` | `title`, `steps: [{label, detail}]` | `step1`, `step2`… |

## Making a new one

1. **Say the idea in one sentence**: "the request goes to the server twice, and only the second gets an answer". If you can't, the
   animation won't either.
2. **Look at how the thing really is** (screenshot, photo, documentation) before drawing it. A diagram that is almost right is
   worse than none. Logos: only the official file, unmodified, and only if its use is allowed.
3. **Show 2 or 3 stills** of different ideas to the user before animating. Changing a still takes a minute; an animation, an hour.
4. Write the component in `src/animations/`, register it in `registry.tsx`, and use it. It receives `width`, `height`, `frames`, `cues`.
5. Check the moment of each cue: `node --import tsx tools/render.ts --still 0:12 0:14.5` (images in `output/stills/`). Then `npx tsc --noEmit`.

```tsx
export const Doors = ({width, height, cues, labels}: AnimationProps & {labels: string[]}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {k, accent} = useVisual();                       // k: scale for this format; accent: the project's color
  const open = spring({frame: frame - cue(cues, 'open', fps), fps, config: {damping: 200}, durationInFrames: 20});
  …
};
```

## What makes it readable

- **One idea on screen at a time**, entering when it is said. What was already said dims; it doesn't leave.
- Few words (labels, not sentences: the voice says the sentence), large enough for a phone: nothing under ~28 px at 1080p.
- Same thing, same color and same place during the whole video.
- Movement has a meaning: comes from where it was, goes to where it will be. 0.3–0.6 s, no bouncing in serious subjects.
- Hold the finished drawing for at least 1 s after the sentence ends.
- True proportions. Bars start at zero, and the scale doesn't change halfway.
- In vertical, stack instead of shrinking.
- Use the project's fonts and colors (`src/theme.ts`). A video has one look; the title, the animation and the thumbnail share it.

Every value depends only on the frame (`useCurrentFrame`, `spring` from `src/spring.ts`, `interpolate`): the same frame must be
identical in the preview and in the export.
