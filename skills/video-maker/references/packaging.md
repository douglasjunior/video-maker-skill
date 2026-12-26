# Title, thumbnail and description

The best edit isn't watched if nobody clicks, and a click that is disappointed hurts more than no click. Rule: **the title and the thumbnail promise
something the first 15 seconds deliver.** Work on the two together, before the final cut: if no promise is good, the video needs another angle.

## Title

- What the viewer gains or discovers, with the words they would use to search. The subject in the first ~50 characters (phones cut the rest; the limit is 100).
- Concrete beats clever: the thing, the number, the condition.
- True to the letter. A number in the title must be on screen in the video, in the same condition.
- Questions have no advantage by themselves; use one only when it is the viewer's own.
- Write 10, discard the ones that would fit any other video, show 3 with one line of reasoning each.

## Thumbnail

```
node --import tsx tools/render.ts --still 1:23         # picture for the thumbnail in output/stills/
cp thumbnails/example.html thumbnails/a.html  # edit; repeat for b and c
node --import tsx tools/thumbnail.ts                    # PNG in 3840×2160 + preview.png in the sizes people see
```

- For a frame from a prepared clip, use `thumbnail.ts --frame 0:12 --video public/clips/X.mp4`.
- **Look at `preview.png`**: at ~120 px of width, does it still say something? That is where most are seen.
- One idea, one focal point, strong contrast with the light and dark interface. Up to ~4 words, which **don't repeat the title**. If the user asks for specific words, theirs is option A; show yours as B.
- Real pictures of the video. Faces help when the emotion is the subject; they aren't an obligation.
- Nothing important in the bottom right corner (the length covers it).
- Never show what isn't in the video: it is against YouTube's policy, and people leave. Other brands' logos: only if needed to identify, unmodified.
- Shorts: the cover is a frame, chosen on the phone when publishing. A 2160×3840 image is accepted where the platform offers it.
- File: up to 50 MB in Studio on a computer, 2 MB by the API or the phone (over that, the tool also makes a .jpg).

## Testing (YouTube)

Studio on a computer compares up to 3 titles and/or thumbnails and chooses by watch time, in up to 2 weeks. Long videos only.

- Test **different ideas**, not two shades of a color. Small channels often end without a winner: that is a result too.
- During the test, don't touch the title or the thumbnail: any change stops it. Translate the title **before** starting.
- Write in `LOG.md` the date, the versions and what will be decided with the result.

## Description

1. First two lines: what the video shows, with the main words. It is what appears before "more".
2. The links the video mentions. They are clickable in long videos and in comments, not in Shorts.
3. Chapters: `export_captions.ts` writes them. At least 3, the first at 00:00, each with 10 s or more.
4. How it was tested (versions, machine), when it matters, and credits that a license requires.
5. Affiliate link, sponsor or product received: say it clearly there, and mark the platform's option.

Ask before adding any notice about how the video was made; it is the owner's channel. What a platform requires is in `publishing.md`.
Tags matter little: names, and common misspellings.

A comment pinned by the owner with a real question starts the conversation. Propose the text; they approve it.
