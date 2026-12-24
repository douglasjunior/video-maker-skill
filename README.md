<p align="center">
  <img src=".github/assets/banner.svg" alt="Video Maker: phone, camera or screen footage goes into a timeline with scenes, narration, captions, overlays and music, and comes out as a 16:9 YouTube video and 9:16 Shorts." width="100%">
</p>

<p align="center">
  An <a href="https://agentskills.io">agent skill</a> (Claude Code, Codex, OpenCode and others) that turns your coding agent into your video editor and producer. Give it finished phone footage to trim, or just an idea: it records the screen, writes the script, narrates, animates, mixes, checks its own work, cuts the Shorts and prepares the upload. You decide taste, facts and what goes public.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/douglasjunior/video-maker-skill?style=flat-square&color=F97316" alt="MIT License"></a>
  <a href="https://agentskills.io"><img src="https://img.shields.io/badge/agent-skill-D97757?style=flat-square" alt="Agent skill"></a>
  <a href="https://github.com/douglasjunior/freemotion"><img src="https://img.shields.io/badge/built_with-Free_Motion-0B84F3?style=flat-square" alt="Built with Free Motion"></a>
  <a href="https://github.com/douglasjunior/video-maker-skill/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/douglasjunior/video-maker-skill/ci.yml?branch=main&style=flat-square&label=Windows%20%7C%20macOS%20%7C%20Linux" alt="CI on Windows, macOS and Linux"></a>
  <img src="https://img.shields.io/badge/TypeScript-tools-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript tools">
  <img src="https://img.shields.io/badge/node-%3E%3D20.19-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 20.19">
  <img src="https://img.shields.io/badge/ffmpeg-required-007808?style=flat-square&logo=ffmpeg&logoColor=white" alt="ffmpeg required">
  <a href="https://github.com/douglasjunior/video-maker-skill/pulls"><img src="https://img.shields.io/badge/PRs-welcome-22C55E?style=flat-square" alt="PRs welcome"></a>
</p>

<p align="center">
  <a href="#-why-video-maker">Why</a> ·
  <a href="#-install"><b>Install</b></a> ·
  <a href="#-features">Features</a> ·
  <a href="#-requirements">Requirements</a> ·
  <a href="#-your-first-video">First video</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-narration">Narration</a> ·
  <a href="#-contributing">Contributing</a>
</p>

---

## 💡 Why Video Maker?

Making a video is mostly not the fun part: watching an hour of footage to find four minutes, writing something that doesn't sound written, redoing the narration because a number was wrong, finding out after the upload that a caption covered the result. This skill is that work, in the order that avoids doing it twice, learned from real videos.

- 🎬 **Any starting point.** A phone clip that needs a trim, a talk full of pauses, silent footage waiting for a voiceover, or nothing at all: it can operate the computer and record the screen itself.
- ✍️ **Facts before words, words before pictures.** Every claim in the script is checked against the footage, the voice is approved on a sample, and shots and animations are anchored to the spoken words, so they move along when the text changes.
- 🔎 **It checks its own export.** Black or frozen pictures, silence, clipping, loudness and length by machine; then it looks at every frame sheet next to what is being said at that moment.
- 📦 **It doesn't stop at the file.** Shorts with their own script, title and thumbnail seen at real size, captions, chapters, translations, dubs and the YouTube upload.
- 📝 **One file is the whole edit.** `project.json` (scenes → shots → narration → overlays). Changes are fast, diffable and undoable, and only the scenes that changed are rendered again.
- 🔒 **Nothing happens behind your back.** No download, credit or publication without a yes. The footage is never modified.
- 🌍 **Any language, three systems.** Windows, macOS and Linux, tested on the three at every change.

## 🚀 Install

With the [`skills`](https://www.npmjs.com/package/skills) CLI:

```bash
npx skills add douglasjunior/video-maker-skill
```

It asks which agents and scope to install to. To skip the prompts and install it globally for one of them, for example Claude Code:

```bash
npx skills add douglasjunior/video-maker-skill -g -a claude-code -y
```

Other useful commands:

```bash
npx skills add douglasjunior/video-maker-skill --list   # show the skills in this repository
npx skills update video-maker                           # update to the latest version
npx skills remove video-maker                           # uninstall
```

<details>
<summary><b>Manual install</b></summary>

Copy the [`skills/video-maker/`](skills/video-maker) folder into the skills directory of your agent, so that `SKILL.md` sits directly inside it. For Claude Code:

- macOS/Linux: `~/.claude/skills/video-maker/`
- Windows: `%USERPROFILE%\.claude\skills\video-maker\`

```bash
git clone https://github.com/douglasjunior/video-maker-skill.git
cp -R video-maker-skill/skills/video-maker ~/.claude/skills/
```

</details>

Restart the agent and ask: **"check if my environment is ready to edit video"**.

## ✨ Features

| | |
|---|---|
| **Footage** | HEVC, HDR → SDR, rotation, vertical clips, variable frame rate, timelapses above 8× with motion blur |
| **Screen recording** | screen or a single window, by itself, on the three systems; private apps left out, disk guard; OBS when the system's way isn't enough |
| **Editing** | first cut, scenes that fit the narration, cuts on the spoken word, zoom, transitions, word-by-word captions |
| **Talking to the camera** | transcription on your computer (or from the words you type, with no model at all); removal of pauses, hesitations, filler words and repeated takes; other clips over the speech |
| **Voice** | ElevenLabs (with your cloned voice, if you want), Chatterbox, Piper or your recording; takes to choose from, pronunciation dictionary, only what changed is generated |
| **Explaining** | bars, flows and your own animations in time with the speech; 3D scenes (exploded view, assembly, energy flow, your GLB) |
| **Effects** | highlights, checklists, impact word behind the person, cutout without a green screen, skeleton, light trail and 3D critter in the hand |
| **Sound** | leveled takes, ducking without pumping, −14 LUFS, stems |
| **Check** | technical gate and contact sheets of the exported file |
| **Shorts** | native 9:16 with its own script, or an excerpt that follows the action |
| **Packaging** | thumbnails from HTML with a preview in the sizes people see, chapters, description, A/B test advice |
| **Languages** | captions and dubs that fit the original scene lengths |
| **Publishing** | YouTube upload and scheduling with a check of the limits; guides for Instagram and TikTok |
| **Panel** | Studio, scenes and clips in the browser, undo, draft and final export, and a chat with the agent you are already using |

## 📋 Requirements

| | macOS | Windows 10/11 | Linux (Ubuntu/Debian) |
|---|---|---|---|
| Node.js 20.19+ or 22.12+ | `brew install node` | `winget install OpenJS.NodeJS.LTS` | the LTS from [nodejs.org](https://nodejs.org/en/download) |
| ffmpeg 6+ | `brew install ffmpeg` | `winget install Gyan.FFmpeg` | `sudo apt install ffmpeg` |
| A coding agent | one that runs commands and reads images: Claude Code, Codex, OpenCode… | same | same |

No Python needed. Everything else is installed **inside the project folder**. The heavier optional
parts are npm packages that the tools install **on demand, only after you authorize it** (the tool stops and asks;
re-running it with `--download` installs):

| npm package (on demand) | Enables |
|---|---|
| `@huggingface/transformers` | transcription with a local Whisper (your own voice, talking-head videos, Chatterbox timings); not needed when the words are known |
| `sherpa-onnx-node` + `phonemizer` | Piper, the lightweight free local narration (`sherpa-onnx-node` is also the transcription fallback when HuggingFace is blocked) |
| `onnxruntime-node` | person cutout with RobustVideoMatting (GPU via DirectML / CoreML / CUDA when available) |

Body tracking (skeleton, light trail, 3D critter in the hand), the selfie cutout and Shorts that follow the face use
MediaPipe running in a headless Chrome: the render browser or a Chrome/Edge/Chromium you already
have (`--browser PATH` or `VIDEO_MAKER_BROWSER`).

Two extras still need Python 3.9+, and only if you want them:

| Optional Python extra | Enables |
|---|---|
| `chatterbox-tts` | Chatterbox, free local narration with voice cloning (`VIDEO_MAKER_CHATTERBOX_PYTHON` picks the Python) |
| VideoMaMa (manual install, NVIDIA GPU) | the best person cutout, non-commercial use only (`VIDEO_MAKER_VIDEOMAMA`, `VIDEO_MAKER_VIDEOMAMA_PYTHON`) |

The skill ships `check_environment.mjs`, which checks all of this and prints the exact install command for your OS.

## 🎥 Your first video

1. Open your agent anywhere and say what you have: **"edit this video of the trip, the clips are in ~/Phone/Trip"**, **"make a video comparing these two editors, you record the screen"** or **"cut three Shorts out of this file"**.
2. It asks before installing the project dependencies (≈200 MB, inside the video's folder) and the render browser (≈100 MB), and asks up to three questions: subject, length and destination, voice.
3. It watches the footage (or records it), writes the script and shows it to you. Correct anything that isn't true.
4. You choose the voice from samples; then it narrates and assembles.
5. In the **panel**, in your browser, you watch the draft and ask for changes in plain words. The same agent answers there.
6. It exports, checks the file, and prepares Shorts, captions, thumbnail and upload. You watch it and say yes.

To go back to it later, open the agent in the video's folder and say **"connect to the video panel"**.

## 🧩 How it works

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

[Free Motion](https://github.com/douglasjunior/freemotion) draws the pictures, ffmpeg does the sound and the final file. The timing rule lives in one place, `src/timeline.ts`, so the durations and warnings the agent sees are what is drawn.

A minimal scene looks like this:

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

See [`references/project-json.md`](skills/video-maker/references/project-json.md) for the full schema.

## 🎙️ Narration

| Engine | Cost | Notes |
|---|---|---|
| **ElevenLabs** | paid (Starter plan or above for monetized channels) | most natural; the key stays in the system's vault; `--estimate` shows the credits before generating |
| **Chatterbox** | free, local | optional Python extra (`pip install chatterbox-tts`); ~3 GB download the first time; fast on an NVIDIA GPU |
| **Piper** | free, local | lightweight fallback; runs in Node (`sherpa-onnx-node`, installed on first use) |
| **Your own voice** | free | record it and the agent transcribes and syncs the captions |

Set the language in `project.json`:

```json
"narration": {"engine": "elevenlabs", "voice": "<voice_id>", "language": "en"}
```

Each scene can override the engine and voice. Details in [`references/narration.md`](skills/video-maker/references/narration.md).

## ⚠️ Good to know

- The originals in `raw/` are never modified.
- The panel and the Studio only accept connections from your own computer; the panel also uses a per-session key.
- VideoMaMa (best-quality cutout) is for **non-commercial use only**; without it the cutout uses RobustVideoMatting.
- Included sound effects are synthesized and CC0. Use royalty-free music (YouTube Audio Library, Pixabay Music).
- If 3D renders come out black on a machine without a GPU, render with `--gl swangle`.

## 🤝 Contributing

Issues and pull requests are welcome. Before opening a PR:

```bash
cd skills/video-maker/assets/template
npm ci && npx tsc --noEmit
node --import tsx --test ../../../../tests/unit/*.test.ts
cd ../../../.. && node tests/e2e.mjs          # makes a small video from nothing, with every step (RECORD=1 also records the screen)
```

The same runs on Windows, macOS and Linux in each PR. No test spends credits or uploads anything.

## 📄 License

[MIT](LICENSE) © Douglas Nassif Roma Junior

Third-party assets keep their own licenses: Barlow fonts ([OFL](skills/video-maker/assets/template/public/fonts/OFL.txt)), sound effects ([CC0](skills/video-maker/assets/template/public/sfx/LICENSE.md)), and [Free Motion](https://github.com/douglasjunior/freemotion) (MIT).
