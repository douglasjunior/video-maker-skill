# Shorts, Reels and TikTok (9:16)

Two ways. **Excerpt**: a stretch of the long video that already works alone. **Native short**: its own script, voice and drawing, with
material from the project. The native one is better almost always: the long video's sentences count on a context the viewer doesn't have.

## What makes one work

Nearly half of the viewers swipe away in the first seconds. The first sentence decides.

1. **Hook** (0–3 s): the subject **and** the surprising part, in the first sentence and on screen. "The same app runs twice as fast with one
   setting", not "In this test I noticed something". Never "as I said", greetings or a logo.
2. **What it teaches**: one curious or useful thing, complete. Someone who never sees the long video must still leave with something.
3. **Where it comes from**, in one sentence, if there is a project behind it.
4. **Proof**: the real picture, the real number.
5. **Call**, short: the full video is in the related link. Nothing after it.

25–50 s; from a shorter video, whatever holds one complete idea (10 s is fine), never stretched. One subject; a second one is another short. Check the hook alone: does someone who doesn't know the project understand it?

## Native short

`shorts/<name>.json` is a full edit (same format as `project.json`, `1080×1920`), sharing the clips, voice and theme of the project. The first
command creates it, empty; write its scenes. For someone talking to the camera, `cut_speech.ts CLIP --between START END --edit shorts/<name>.json`
creates it with the scenes and captions. All tools take `--edit`:

```
node --import tsx tools/generate_shorts.ts --id battery --native
node --import tsx tools/generate_narration.ts --edit shorts/battery.json
node --import tsx tools/render.ts --edit shorts/battery.json --still 0:02 0:08
```

- Compose for vertical: horizontal footage with `fit: "contain"` leaves room above for the title and below for the captions; or use `fill` with `zoom.focus` to place the crop. Use `zoom.focusTo` to pan across a wide photo or clip.
  Animations stack by themselves.
- **Safe area**: nothing important in the top 10%, in the bottom ~20% and in the right ~12%: the platform's buttons and text are there.
- Captions are mandatory (many watch without sound), large, centered, always in the same place.
- **Check one pilot and have the user approve it in the Studio before making the batch.** Apply their feedback to the others.

## Excerpt of the long video

```
node --import tsx tools/generate_shorts.ts --id result --scenes test closing --hook "It *lasted 4 hours*"
node --import tsx tools/generate_shorts.ts --id tip --start 2:10 --end 2:55 --hook "Don't wire it *like this*"
node --import tsx tools/render.ts --composition Short-result --still 0:02 0:08
```

Use times within the short for stills. Check the crop and hook (`quality.md`), then point the user to `Short-result` in the panel’s Studio.

- The 16:9 picture grows to 1920 px of height and pans following the action: body tracking (if `track_body.ts` already ran), face (MediaPipe, 0.2 MB model, with
  `--download`), motion between frames, or `--center`. Image shots use the last sampled center (initially the middle). The path is smoothed.
- The name can't be the one of a file of `shorts/`: both would be the same composition and the same export.
- The captions become big, 1–3 words at a time. The hook shows for ~3 s.
- It is saved in `project.json → shorts`. Wrong crop: edit the `reframe` points (`{t, x}`) or use `--center 0.4`.

## Limits and publication

| | Length | Notes |
|---|---|---|
| YouTube Shorts | up to 3 min | over 1 min with a copyright claim is blocked; links in the description aren't clickable, use **related video** (the target must be public or unlisted) |
| Instagram Reels | up to 3 min | scheduled up to ~29 days ahead; choose 9:16 when posting; one link in the bio |
| TikTok | up to 10 min | scheduled up to ~30 days ahead; the bio link has requirements (followers or business account); hashtags only link when picked from the list |

- For another platform, change **only the last sentence** ("link in the bio"), in a copy of the file: the other sentences are reused, without new credits.
  No other platform's watermark.
- One or two per day, for several days, instead of all at once. Publish the long video first.
- Each one with its own title: the subject, not "part 3".
- YouTube Shorts accept a second audio language too (`localization.md`). Uploading: `publishing.md`.
