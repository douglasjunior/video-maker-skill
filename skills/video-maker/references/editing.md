# Editing guide

Index: [Structure](#structure) · [Choosing the footage](#choosing-the-footage) · [Cuts](#cuts) · [Pace and speed](#pace-and-speed) ·
[Framing and zoom](#framing-and-zoom) · [Overlays](#overlays-in-moderation) · [First cut checklist](#first-cut-checklist)

Whoever watches wants to **see that it is true**, **understand it** and, often, **do it too**. Every cut serves one of the three;
the rest goes. Sound: `sound.md`.

## Structure

A starting point, not a mold. What can't change: the opening delivers what the title promised.

| Type | Order that works |
|---|---|
| **Build, repair, recipe** | the result working → the problem → materials → how it works (before building) → steps → test at normal speed → what you would improve |
| **Software, tutorial** | the final result on screen → who it is for → the steps, one goal per scene → a real test → the most common mistake |
| **Comparison, test** | the question and one surprising result → how it was measured → each case with picture, number and verdict → summary table → for whom |
| **Story, travel, event** | the strongest moment, unfinished → how it got there → obstacles in rising order → the end of the first moment |
| **Talk, opinion, interview** | the best sentence → who speaks, on screen, without stopping → themes in chapters → what to do with it |
| **Family, party, montage** | arrival → details and faces → the peak → a quiet picture. Music leads; the real sound stays in the best moments |

Each scene has one job. Mark `chapter` where the subject changes (YouTube asks for 3 or more, of 10 s or more, the first at 0:00).

## Choosing the footage

- Read `analysis/summary.md` and **look at the sheets** before deciding. "Still" segments are candidates to cut, or to speed up when
  the work is slow but visible. "Active" ones are usually the content. In speech, the opposite can be true.
- Prefer the shot where what matters is in focus, centered, uncovered and well lit. Sound counts as much as picture.
- Repetitions: the first in full, the others fast or out. Mistakes: out, unless they teach something.
- Clips come in recording order. The opening usually comes from the end.
- `analyze_clips.ts --detail CLIP START END --step 0.5` finds the exact frame of an action. Write in the shot's `note` why it was chosen.
- Write down which clip proves each sentence. A sentence without a picture asks for an animation, another recording, or leaves.

## Cuts

- **Speech is cut in silence**: in the pause *before* the next phrase, never at its first sound. Between two close phrases, check
  that the pause used is the right one and not a breath in the middle.
- Cut on movement: leave when the action ends, enter when the next one has begun.
- Two similar framings in a row look like a mistake: change the size (zoom ≥ 1.15), put another picture between them, or accept a visible cut.
- The picture may arrive before the sound, or the opposite: `onWord` with `offset: -0.3` in scenes with `mode: "cut"`.
- `fade` for a change of time or subject. Everywhere else, a straight cut.

## Pace and speed

- A new picture every **3–8 s** (detail ~3, wide up to 8). Longer only when something is happening in it.
- Speed: **1.5–3×** continuous task; **4–8×** repetitive; **above 8×**, `speed_up.ts` (the preview can't follow).
- **1× where trust is at stake**: measurement, risk, decision, the final test, the result of a comparison. No cuts there either.
- A scene in `speedup` mode lasts as long as the speech. If it goes above ~4× in something not repetitive, split it or choose less footage.
- Loading, installing, waiting: cut, or speed up and say how long it took.
- Rule of thumb: 30 min of footage → 8–15 min of video. The right length is the one without a scene you would skip.

## Framing and zoom

- Vertical clip in 16:9: `"fit": "contain"` (blurred background). If the subject fills the center, `fill`.
- Put photos and illustrations in `public/images/` and add them as shots with `image` and `duration`. Skip `prepare_clips.ts` for stills.
- Pan across a cropped shot with `zoom.focus` and `zoom.focusTo`, using coordinates as seen on screen.
- Slow zoom in static shots of 4 s or more: `from 1 → to 1.1–1.25`, `focus` on what matters. **Maximum 1.35** for 1080p sources; a 4K source
  takes up to 2 in a 1080p video.
- Screen recordings: text must be readable on a phone. Zoom into the region in use; a whole desktop is only for showing where you are.
- Match color and exposure between cameras in the preparation, not scene by scene.

## Overlays in moderation

- **One** new piece of information on screen at a time: title, or list, or highlight.
- It enters when it is said (`onWord`) and leaves when it stops being useful. Nothing over faces or over what is being shown.
- Titles at the start of a chapter, 2–3 s. Highlight when the voice mentions something not obvious in the picture.
- Text on screen adds (a name, a number, a unit) and doesn't repeat the sentence: captions already do that.
- Drawings for what the camera can't show: `animations.md`, `scenes3d.md`.

## First cut checklist

1. The first 15 s show what the title promises.
2. Each picture proves its sentence. Doubts are in the scene's `notes` and in your message.
3. No shot above 8×; moments of trust at 1×.
4. The length is what was asked (`timeline.ts`), and no warning is unexplained.
5. Check the important frames (`quality.md`). In 3 to 5 lines, give the length, structure, what you took out and what you need. Ask
   the user to watch in the Studio and approve the structure before you refine it.
