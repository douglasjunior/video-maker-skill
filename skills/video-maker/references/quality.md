# Checking the video

## Check the edit every time

Run `node --import tsx tools/timeline.ts` first. Fix errors and resolve or explain every warning.
Use `timeline.ts --json` for timed words and overlays when choosing frames.

```
node --import tsx tools/render.ts --still 0:02 0:08 0:08.2
```

Budget about a second per image, whatever the length of the video. Open the PNGs in `output/stills/`.

- Take a frame of every changed scene and of each new title, highlight or animation when it is complete.
- Take frames on both sides of each affected cut. For a pan, zoom or animation, take several closely spaced frames in sequence.
- Show exactly what the voice says: that thing, that version, that result.
- Match on-screen text to the speech: names, numbers, units and order. Watch for labels copied from another scene.
- Check spelling in the video's language.
- Keep everything in frame, clear of captions and inside the safe area. In vertical, allow for the platform's buttons.
- Look for empty desktops, loading screens, notifications, cursors left in the middle and private data.
- Check about 1 s around each cut. Use `analyze_clips.ts --detail` for a prepared clip.
- Cut narration in the pause before the phrase. A cut at the first sound loses the beginning of the first word.

Use `node --import tsx tools/mix.ts` to make just the audio in seconds. Check the reported loudness and true peak
(`sound.md`). You can't hear whether a name is pronounced correctly. Let the user listen in the Studio or send the
audio alone for a sound question.

Fix problems and repeat the checks on the affected moments. Tell the user it is ready to watch in the panel's Studio.
Have the user watch it whole on the device where it will be watched. Ask for times ("at 2:14").
If it's wrong, fix it. If it's taste, make one version. If there's doubt, show two options.
After fixing, check the timeline for the whole edit again, inspect the affected moments and ask the user to review the updated preview.
The Studio and stills show the same picture as the export.

## Check a requested export

Run `node --import tsx tools/check_video.ts` on the export. Use the same `--edit shorts/x.json` for a native short.
Use `--video FILE` for an excerpt, a custom output path or a file made elsewhere.

Resolve every `✗` and explain any intentional `•`.

| Finding | Usual cause |
|---|---|
| wrong number of frames | exported before the last change |
| black picture | shot past the end of the clip, missing file, 3D without a GPU (`--gl swangle`) |
| nothing moves | clip shorter than the narration: add a shot or an animation. A static image shot can be intentional |
| silence | take not generated, or a pause left by a cut |
| clipped samples, burst | a clip recorded too loud, or silence that was normalized |
| sound and picture with different lengths | a file with variable frame rate that skipped `prepare_clips.ts` |

Look at every sheet in `output/check/`, even when the tool says OK. When the sheets include the project's
speech and on-screen text, compare both with the picture. To inspect a seam in the file, use `ffmpeg -ss T -i video.mp4 -vf fps=10 …`.

If you fix the edit, check it again, remake the requested export and check that file before handing it over.
A new final export keeps the previous one with its date in the name. Tell the user which file is current and which can be deleted.

Run one render at a time, away from recording or measuring. A busy or hot machine takes 3 to 4 times longer.
Run renders that take more than a minute or two in the background with a log.
Watch disk space. Raw footage, cache and exports add up. `output/.cache` cleans itself. Old exports need manual cleanup.
