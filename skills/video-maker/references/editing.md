# Editing guide for maker videos

Index: [Structure](#structure) · [Choosing the footage](#choosing-the-footage) · [Pacing and speed](#pacing-and-speed) ·
[Framing and zoom](#framing-and-zoom) · [Overlays](#overlays-in-moderation) · [Sound](#sound) · [First cut checklist](#first-cut-checklist)

The maker video viewer wants three things: **see that it works**, **understand how it works** and
**be able to reproduce it**. Every cut decision serves one of them; the rest goes.

## Structure

| Block | Typical length (10 min video) | What to show |
|---|---|---|
| 1. Hook | 5–15 s | the result working (the power went out and the router stays on). On-screen hook with the key phrase |
| 2. Context | 20–40 s | the problem that motivated the project, in 2–3 sentences. Opening title at the end |
| 3. Materials | 20–40 s | the parts on the bench, checklist entering in time with the speech |
| 4. How it works | 30–60 s | **before** the build: diagram or 3D scene (energy flow, exploded view). Whoever understands the why follows the build |
| 5. Step-by-step build | 60–70% of the video | one scene per step, chapter title ("STEP 2"), each step = prepare → do → result |
| 6. Test | 30–90 s | at normal speed, end to end, with no cuts that raise doubts. Measurements on screen |
| 7. Wrap-up | 10–20 s | final result, what you'd improve, short call to action (subscribe/description) |

## Choosing the footage

- Read `analysis/summary.md` and the contact sheets **before** deciding. "Still" segments are candidates to
  cut (nobody moving) or to speed up (slow, visible work, e.g. continuous soldering). "Active" segments are
  the content.
- Clips come in recording order (file date). The video's order usually follows, but the hook and the
  "how it works" come from later parts.
- Prefer the shot where: the hand doesn't cover the part, it's in focus, the part is centered, the light is good.
- Repetitions (5 identical screws): show the first one in full, speed up or cut the others.
- Mistakes and rework: cut, unless they teach something ("if you reverse it, it burns — so check") — then it becomes content.
- Use `analyze_clips.ts --detail CLIP START END --step 0.5` to find the exact start/end frame of an action.

## Pacing and speed

- Change shots every **3–8 s** (close-up ~3 s, wide shot up to 8 s). More than 10 s still on the
  same shot only if something important happens in it.
- Speed: **1.5–3×** continuous task (screwing, stripping wire); **4–8×** repetitive; **above 8×**
  timelapse with `speed_up.ts` (the browser preview can't handle more than ~8×).
- **Keep 1×** at decision or risk moments: polarity, first power-on, measurement, cutting with a
  dangerous tool, the final test. Speeding up there gives an impression of carelessness.
- A scene with narration in `speedup` mode lasts as long as the speech: if the shots add up to much more than the speech, the
  badge will show 5×, 6×… If the scene speed goes above ~4× in a segment that isn't repetitive, split the scene
  or write more narration.
- Rule of thumb for length: **30 min of footage → 8–15 min of video**.

## Framing and zoom

- Vertical clip in a 16:9 video: `"fit": "contain"` (blurred background) — or zoom into a detail with
  `fill` if the subject fills the center.
- Slow zoom (Ken Burns) on static shots of 4 s or more: `from 1 → to 1.1–1.25`, with `focus` on the part.
- **Maximum zoom 1.35** — beyond that phone video loses sharpness (the project warns).
- To "show a detail" use zoom + highlight together.

## Overlays in moderation

- At most **one** new piece of information on screen at a time (title OR list OR highlight).
- Chapter titles: one per step, 2–3 s.
- Highlight (circle): when the narration mentions a part that isn't obvious in the image. Use `onWord`.
- Checklist: for materials, tools, safety steps.
- 3D: for what the camera doesn't show (current flow, inside the box, assembly order).
- The speed badge appears by itself — no need for a "sped up" text.

## Sound

- Video clips without speech: `originalAudio` 0 (muted) or 0.1–0.2 at moments with useful sound (breaker click,
  multimeter beep) — set `volume` on that shot only.
- Music: discreet instrumental, 0.2–0.25 without speech, ducks by itself (0.06) under narration.
- Effects: whoosh on title/3D entry, pop on list items, ding on highlights, riser before a reveal.
  One effect every 5–10 s at most; a maker video isn't a TV bumper.
- Royalty-free music: YouTube Audio Library (Studio → Audio Library), Pixabay Music,
  Free Music Archive (check each track's license). Put it in `public/music/`.

## First cut checklist

1. Structure with the 7 blocks (or a reason why not).
2. No shot with speed > 8× (use speed_up.ts) and risk moments at 1×.
3. Total length within what was asked (`timeline.ts`).
4. All warnings resolved or explained.
5. Project facts you don't know → the scene's `notes` + a question to the user.
6. Tell the user in 3–5 lines: length, structure, what you cut/sped up and what you need from them.
