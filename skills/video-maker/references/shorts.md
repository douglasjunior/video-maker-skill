# Shorts / Reels (9:16) from the long video

## Picking the segment

Good candidates (30–60 s): the result working + the explanation of one "why"; a "mistake I almost made";
a before/after; a standalone tip that makes sense without the rest. The short must stand on its own: start in
the middle of the action, never with "as I said before".

Current limits: YouTube Shorts up to 3 min (recommended ≤ 60 s); Instagram Reels up to 3 min when posting, but
reach favors ≤ 60–90 s; TikTok up to 10 min. Use `--max`.

## Generate

```
npx tsx tools/generate_shorts.ts --id battery --scenes test closing --hook "This UPS *lasts 4 hours*"
npx tsx tools/generate_shorts.ts --id tip --start 2:10 --end 2:55 --hook "Don't wire the converter *like this*"
npx tsx tools/render.ts --composition Short-battery
```

What happens:
- The 16:9 frame is scaled up to a height of 1920 and "panned" sideways following the action: body tracking
  (if `track_body.ts` already ran on the clip), else the face (MediaPipe BlazeFace in the headless Chrome; its
  0.2 MB model is only downloaded with `--download`), else the center of motion between frames, else `--center`. The path is smoothed
  (at most ~22% of the width per second) so it doesn't jerk.
- The long video's captions go away and **big** captions come in, 1–3 words at a time, with the current word in
  a yellow box.
- The hook shows during the first ~3 s.
- It's saved in `project.json → shorts` and becomes the `Short-<id>` composition in the Studio (you can adjust
  `reframe` by hand: a list of `{t, x}`, x from 0 to 1 = center of the crop).

## Common adjustments

- Wrong crop in a segment: edit the `reframe` points (t in s from the start of the short) or run with
  `--center 0.4` for a fixed center.
- Segment with a vertical clip (`contain`): the short takes the center — usually already fine.
- Whole project vertical (create_project.mjs `--vertical`): no need for `generate_shorts`, every
  component adapts to 9:16.
- For a short with its own narration, different from the long video, create a separate vertical project.
