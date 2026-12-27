# How it works

Technical notes for whoever wants to look inside. To install and use the skill, start at the [README](../README.md).

## The idea

The skill is a set of instructions ([`SKILL.md`](../skills/video-maker/SKILL.md) and [`references/`](../skills/video-maker/references)) plus a project
template with the tools the agent runs. [Free Motion](https://github.com/douglasjunior/freemotion) (React) draws the pictures, ffmpeg does the sound and the
final file.

```
skills/video-maker/
├── SKILL.md                 # the path the agent follows, from brief to published
├── references/              # guides loaded on demand (script, narration, recording, quality, Shorts, publishing…)
├── scripts/                 # create_project.mjs, check_environment.mjs, generate_test_clips.mjs (plain Node)
└── assets/template/         # the project copied for every new video
    ├── project.json         # the whole edit
    ├── LOG.md               # decisions, checked facts, publications: the memory between sessions
    ├── src/                 # timing rule, components, animations and 3D scenes (Free Motion, React)
    ├── tools/               # TypeScript tools: record, prepare, analyze, narrate, mix, render, check, publish…
    └── panel/               # browser panel (Studio + chat with the agent, through tools/chat.ts)
```

## One file is the whole edit

`project.json` has scenes → shots → narration → overlays. Changes are fast and can be compared and undone. The Studio reloads the edit as it changes.

```json
{
  "id": "battery",
  "name": "Battery pack",
  "mode": "speedup",
  "shots": [{"clip": "clips/IMG_0001.mp4", "start": 12, "end": 95}],
  "narration": {"text": "First, the battery pack: four 18650 cells in series."},
  "overlays": [{"type": "highlight", "x": 0.42, "y": 0.55, "label": "18650", "onWord": "cells"}]
}
```

The timing rule lives in one place, `src/timeline.ts`, so the durations and warnings the agent sees are what is drawn. Full format:
[`references/project-json.md`](../skills/video-maker/references/project-json.md).

## What it can do

| | |
|---|---|
| **Footage** | HEVC, HDR → SDR, rotation, vertical clips, variable frame rate, timelapses above 8× with motion blur |
| **Screen recording** | screen or a single window, by itself, on the three systems; private apps left out on macOS, disk guard; OBS when the system's way isn't enough |
| **Editing** | first cut, scenes that fit the narration, cuts on the spoken word, zoom, transitions, word-by-word captions |
| **Talking to the camera** | transcription on your computer (or from the words you type, with no model at all); removal of pauses, hesitations, filler words and repeated takes; other clips over the speech |
| **Voice** | ElevenLabs (with your cloned voice, if you want), Chatterbox, Piper or your recording; takes to choose from, pronunciation dictionary, only what changed is generated |
| **Explaining** | bars, flows and your own animations in time with the speech; 3D scenes (exploded view, assembly, energy flow, your GLB) |
| **Effects** | highlights, checklists, impact word behind the person, cutout without a green screen, skeleton, light trail and 3D critter in the hand |
| **Sound** | leveled takes, music and clips lowered under the voice, −14 LUFS, stems |
| **Check** | timeline warnings and stills for every edit, technical checks and contact sheets for exports |
| **Shorts** | native 9:16 with its own script, or an excerpt that follows the action |
| **Packaging** | thumbnails from HTML with a preview in the sizes people see, chapters, description, A/B test advice |
| **Languages** | captions and dubs that fit the original scene lengths |
| **Publishing** | YouTube upload and scheduling with a check of the limits; guides for Instagram and TikTok |

## Preview and export

Free Motion draws the same picture for the live Studio preview, stills and video export. The agent checks the timeline
and opens stills of the changed moments before sending the user to the Studio to watch and approve the edit. The audio
mix can be checked separately with `mix.ts`.

The user asks for a file or clicks the export button for the open video (such as **Export main video**). Exports render only the scenes that changed. To check a requested file,
the agent runs `check_video.ts` and reviews its contact sheets.

## The panel

`node --import tsx panel/server.ts`, inside the project. It listens only on `127.0.0.1` and uses a key per session; so does the Studio. The panel runs no
agent: it writes the requests to `.panel/`, and the agent of your conversation reads and answers them with `tools/chat.ts`
([`references/panel.md`](../skills/video-maker/references/panel.md)).

The Studio is another site for the browser, in an iframe. The page follows and controls it with the messages of
[`freemotion/embed`](https://github.com/douglasjunior/freemotion#controlling-the-studio-from-the-page), which the Studio only accepts from the address of the panel. That is how a request knows
where the video was (`panel/static/moment.js`), which scene of which file that is (`panel/where.ts`) and what to play after an answer (`panel/changes.ts`).

## What gets installed, and when

Required on the computer: **Node.js 20.19+** (or 22.12+, needed to use OBS) and **ffmpeg 6+** (8.1+ to record a single window on Windows). No Python.

After the user agrees, `create_project.mjs --install` installs the project dependencies (≈200 MB in the project folder)
and Chromium headless shell (≈100 MB from cdn.playwright.dev in Playwright's shared cache). The environment check reports
the render and tracking browsers separately. If the render browser is missing, the user can authorize its download from
**Setup needed** in the panel.

The heavier optional parts are installed when a feature first needs them. The tool asks for authorization, then installs
when run again with `--download`:

| Package | Enables |
|---|---|
| `@huggingface/transformers` | transcription with a local Whisper (your own voice, talking-head videos, Chatterbox timings); not needed when the words are known |
| `sherpa-onnx-node` + `phonemizer` | Piper, the lightweight free local narration (`sherpa-onnx-node` is also the transcription fallback when HuggingFace is blocked) |
| `onnxruntime-node` | person cutout with RobustVideoMatting (GPU via DirectML / CoreML / CUDA when available) |
| `chatterbox-tts` (Python 3.9+) | Chatterbox, free local narration with voice cloning, ≈3 GB; `VIDEO_MAKER_CHATTERBOX_PYTHON` picks the Python |
| VideoMaMa (Python, manual install, NVIDIA GPU) | the best person cutout, **non-commercial use only**; `VIDEO_MAKER_VIDEOMAMA`, `VIDEO_MAKER_VIDEOMAMA_PYTHON` |

Body tracking, the selfie cutout and Shorts that follow the face use MediaPipe in a headless Chrome: the render browser, or a Chrome, Edge or Chromium you
already have (`--browser PATH` or `VIDEO_MAKER_BROWSER`). All sizes, sources and licenses:
[`references/alternatives.md`](../skills/video-maker/references/alternatives.md).

## Narration

| Engine | Cost | Notes |
|---|---|---|
| **ElevenLabs** | paid (Starter plan or above for monetized channels) | most natural; the key stays in the system's vault; `--estimate` shows the credits before generating |
| **Chatterbox** | free, local | fast on an NVIDIA GPU |
| **Piper** | free, local | light, more robotic; runs in Node |
| **Your own voice** | free | record it and the agent transcribes and syncs the captions |

Setting up ElevenLabs, step by step:

1. Account at elevenlabs.io. A monetized channel is commercial use: Starter plan or above. To clone your own voice with the best quality, Creator.
2. Settings → API Keys → new key with only the *Text to Speech* permission, and a credit limit.
3. Save it in your system's vault with the command in [`references/narration.md`](../skills/video-maker/references/narration.md). Never paste it in the chat.
4. Give the agent the **voice_id** (Voices → … → Copy voice ID). It shows the cost before generating.

Each scene can have its own engine and voice.

## When something goes wrong

- **3D came out black**: `node --import tsx tools/render.ts --still 0:12 --gl swangle` (slower, always works).
- **The render browser can't be downloaded**: `--browser` with the Chrome you have.
- More in the "Common problems" section of [`SKILL.md`](../skills/video-maker/SKILL.md).

## Licenses

The skill is [MIT](../LICENSE). Third-party assets keep their own: Barlow fonts ([OFL](../skills/video-maker/assets/template/public/fonts/OFL.txt)), sound
effects ([CC0](../skills/video-maker/assets/template/public/sfx/LICENSE.md)), Free Motion (MIT). Use music with a license for where you publish.
