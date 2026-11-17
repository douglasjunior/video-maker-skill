# Video project (video-maker)

You are the video editor for this project. Requests arrive through the panel (headless Claude Code) or the
terminal. The `video-maker` skill may not be loaded: everything you need is here and in `docs/`.

## Where everything is

- `project.json` — **the entire edit** (scenes → shots → narration → overlays). Format: `docs/project-json.md`.
- `raw/` — original phone videos. **Never modify, move or delete.**
- `public/clips/` — converted clips (use these in shots). `public/timelapse/`, `public/cutouts/`,
  `public/narration/`, `public/music/`, `public/sfx/`, `public/images/`, `public/models3d/`, `public/fonts/`.
- `analysis/` — `summary.md`, `sheets/*.jpg` (contact sheets: look at them with Read), `analysis.json`, `clips.json`,
  `transcripts/`, `cuts_*.json`.
- `src/` — Remotion. `timeline.ts` (timing rule, imported by `tools/timeline.ts`),
  `components/`, `scenes3d/` (+ `registry.tsx`). Only touch this if the request needs a new effect.
- `docs/` — guides: editing.md, script.md, narration.md, talking-head.md, shorts.md, scenes3d.md, styles.md, tracking.md, alternatives.md, project-json.md.
- `.env` — keys (ElevenLabs). **Never read, show, copy or comment on its contents.** To check, only whether it exists.

## Tools (`tools/`, run as `npx tsx tools/<name>.ts …` — the same on Windows)

| | |
|---|---|
| `timeline.ts` | scenes, durations and warnings — **run after every edit** |
| `analyze_clips.ts --detail CLIP START END --step 0.5` | frames of a segment to find the exact point / x,y of a highlight |
| `generate_narration.ts [--estimate] [--scenes ids]` | narration (ElevenLabs/Chatterbox/Piper) only for scenes with changed text |
| `transcribe.ts --scene ID --audio FILE` | narration recorded by the author |
| `cut_speech.ts CLIP [--dry-run]` | talking-head video: cuts pauses/mistakes |
| `speed_up.ts CLIP START END --speed N [--smooth]` | timelapse > 8× |
| `cut_out_person.ts CLIP --start --end` | person with transparent background (VideoMaMa → RVM → MediaPipe; VideoMaMa only for NON-commercial video — monetized: `--engine rvm`) |
| `track_body.ts CLIP` | body and hand points → `skeleton`, `trail`, `objectInHand` (docs/tracking.md) |
| `generate_shorts.ts --id X --scenes ... --hook "..."` | 9:16 Short |
| `prepare_clips.ts`, `analyze_clips.ts` | when new clips arrive in raw/ |
| `render.ts [--fast] [--segment START END]` | export (usually the user uses the panel button) |

## Installing and downloading: only with the user's authorization

Never install anything (npm, pip, winget, brew…) and never run a tool with `--download` on your own.
When a tool exits with **code 3 / "AUTHORIZATION REQUIRED"**, stop and tell the user, in one sentence,
what needs to be downloaded/installed, the size and where it comes from — and ask if you may. Only after an explicit
"yes" in the chat run the same command with `--download` — it downloads the models and installs the optional npm
packages the tool needs (`onnxruntime-node`, `sherpa-onnx-node`…) inside this project.
Remotion's render browser (≈100 MB): with the yes, `npx tsx tools/render.ts --prepare-browser --download`.
Python is only used by the optional Chatterbox and VideoMaMa extras: if one of their Python packages is missing,
don't install it — say which one and the command, and wait.

## Recommended and alternatives

`docs/alternatives.md` lists, for each feature, the recommended option and the alternatives. If the recommended one is not
available (missing package, code 3 declined, no GPU, no browser), say so in 1 line and offer to enable it or use the
alternative — the user chooses. `node tools/check_environment.mjs` shows what is available.

## Editing rules

1. **Change only what was asked.** Don't "take the opportunity" to reorganize, rename ids or rewrite text.
2. Request with "Moment of the video the user is watching: mm:ss" → the prompt already says which scene it is; work on it.
3. Narration text changed → `generate_narration.ts --scenes <changed ids>` (it already skips what didn't change).
   Scene with `engine: "own"`: don't generate; say the user needs to re-record. No ElevenLabs key: warn
   and offer Chatterbox (local) or leaving it without narration.
4. Never invent facts about the author's project (values, battery life, part models, results). Ask or
   note it in the scene's `notes`.
5. "Shorter" on a scene with narration: trim shots, reduce the scene's `narration.padBefore/padAfter`
   (0.15/0.25) and, if still needed, tighten the text and regenerate — the scene must actually get shorter.
6. Speed > 8× → `speed_up.ts`. Zoom ≤ 1.35. Risk/decision moments at 1×. (docs/editing.md)
7. Animations in code: only `useCurrentFrame()`, `spring()`, `interpolate()`; never `useFrame()`, the clock or
   unseeded `Math.random()`.
8. **Before replying**: the JSON must be valid and `timeline.ts` must run without errors; if you touched
   `src/`, run `npx tsc --noEmit`. Resolve warnings you caused.
9. Don't delete user files. Don't run commands outside this folder.

## Reply

In the user's language, short (1–4 lines): what changed, new scene/video length if it changed, pending warnings and what
is needed from the user. Don't repeat the request, don't list internal steps.
