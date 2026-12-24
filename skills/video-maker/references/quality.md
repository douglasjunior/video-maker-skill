# The check before delivering

A video is delivered when **the exported file** was checked, not the project. Two passes, always both.

## 1. The machine's pass

```
node --import tsx tools/render.ts && node --import tsx tools/check_video.ts            # and for each short: --edit shorts/x.json
node --import tsx tools/check_video.ts --video any.mp4                       # a file made elsewhere
```
`✗` must be fixed. `•` may be intentional: look at each one and be able to say why it is there.

| Finding | Usual cause |
|---|---|
| wrong number of frames | exported before the last change |
| black picture | shot past the end of the clip, missing file, 3D without a GPU (`--gl swangle`) |
| nothing moves | footage shorter than the narration: add a shot, slow zoom, or an animation. On a still diagram, fine |
| silence | take not generated, or a pause left by a cut |
| clipped samples, burst | a clip recorded too loud, or silence that was normalized |
| sound and picture with different lengths | a file with variable frame rate that skipped `prepare_clips.ts` |

## 2. The eyes' pass

Open **every** sheet in `output/check/`. Each frame comes with what is being said and what is written at that moment. For each one:

1. **The picture shows what the voice says.** Not something related: that thing, that version, that result.
2. **The text on screen agrees with the voice**: names, numbers, units, order. Watch labels copied from another scene.
3. Nothing is cut, covered by captions or outside the safe area. In vertical, look for the platform's buttons.
4. No empty desktop, loading screen, notification, cursor lost in the middle, private data.
5. Spelling, in the language of the video.

Then the seams, where the errors live: 1 s around each cut (`analyze_clips.ts --detail` works on any prepared clip; for the export,
`ffmpeg -ss T -i video.mp4 -vf fps=10 …`). A narration cut must fall in the pause **before** the phrase; cut at its first sound and
the first word loses its beginning.

## 3. The user's pass

They watch once, whole, on the device where it will be watched. Ask for times ("at 2:14…"). Classify what comes back: wrong (fix),
taste (do it, one version), doubt (show two options). After fixing, check **the whole video again**, not only the scene.

For the exact moment of a cut, a cue or a text: `render.ts --still 0:12 0:14.5`.

Say what you checked and what you didn't. "Exported and checked; I did not hear the pronunciation of the names" is a good delivery.

## Working on a long project

- One render at a time, and never while recording or measuring. A busy or hot machine takes 3 to 4 times longer.
- Render commands that take more than a minute or two go to the background, with the log in a file.
- Watch the disk: raw footage, cache and exports add up. `output/.cache` cleans itself; old exports don't.
- A new final export keeps the previous one, with its date in the name. Tell the user which file is the current one, and which can be deleted.
