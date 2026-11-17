<p align="center">
  <img src=".github/assets/banner.svg" alt="Video Maker: raw phone clips go into a Remotion timeline with scenes, narration, captions, overlays and music, and come out as a 16:9 YouTube video and 9:16 Shorts." width="100%">
</p>

<p align="center">
  A <a href="https://docs.claude.com/en/docs/claude-code/skills">Claude Code skill</a> that becomes your video editor. You record; it assembles the first cut, writes the script, generates the narration and adds captions, highlights, 3D, music and Shorts. You review and ask for changes from a panel in your browser.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/douglasjunior/video-maker-skill?style=flat-square&color=F97316" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Claude_Code-skill-D97757?style=flat-square&logo=anthropic&logoColor=white" alt="Claude Code skill">
  <img src="https://img.shields.io/badge/built_with-Remotion-0B84F3?style=flat-square" alt="Built with Remotion">
  <img src="https://img.shields.io/badge/TypeScript-tools-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript tools">
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 20">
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

Editing a build video takes longer than building the thing. You come back from the workbench with 30 to 90 minutes of phone footage, mostly silent, often vertical, HDR and with a variable frame rate, and turning that into a watchable video eats a weekend. **Video Maker aims for less than an hour per video, almost all of it reviewing.**

- 🎬 **It watches the footage for you.** Clips are converted, sampled into contact sheets and motion curves, so Claude knows where the action is before it cuts anything.
- ✍️ **Script and narration included.** It writes the script from what it saw (and asks instead of inventing facts), then narrates it with ElevenLabs, Chatterbox (free, local), Piper or your own voice.
- 📝 **One file is the whole edit.** Everything lives in `project.json` (scenes → shots → narration → overlays). Remotion reads it and the Studio reloads on every change, so tweaks are fast and diffable.
- 💬 **Ask for changes in plain words.** "Make scene 3 shorter and highlight the battery." The browser panel puts the Remotion Studio next to a chat, a scene list and a clip browser.
- 🔒 **Nothing happens behind your back.** No dependency, browser or AI model is downloaded without asking first, and your raw footage is never modified.
- 🌍 **Any language.** Narration and transcription follow `narration.language` in `project.json` (default `en`), and Claude answers in the language you write in.

## 🚀 Install

With the [`skills`](https://www.npmjs.com/package/skills) CLI:

```bash
npx skills add douglasjunior/video-maker-skill
```

It asks which agents and scope to install to. To skip the prompts and install it globally for Claude Code:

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

Copy the [`skills/video-maker/`](skills/video-maker) folder into your skills directory, so that `SKILL.md` sits directly inside it:

- macOS/Linux: `~/.claude/skills/video-maker/`
- Windows: `%USERPROFILE%\.claude\skills\video-maker\`

```bash
git clone https://github.com/douglasjunior/video-maker-skill.git
cp -R video-maker-skill/skills/video-maker ~/.claude/skills/
```

</details>

Restart Claude Code and ask: **"check if my environment is ready to edit video"**.

## ✨ Features

| | |
|---|---|
| **Footage** | HEVC, HDR → SDR tone mapping, rotation metadata, vertical clips, variable frame rate, timelapses above 8× with motion blur |
| **Editing** | First cut, scenes that fit the narration (speed up, cut or free), zoom and pan, transitions, word-by-word or sentence captions |
| **Overlays** | Opening and chapter titles, hook, info text, checklists, highlights with labels, images, impact words, sound effects |
| **Voice** | ElevenLabs, Chatterbox, Piper or your own recording, regenerating only what changed; music with automatic ducking |
| **Talking-head videos** | Transcription, removal of pauses, hesitations, filler words and repeated takes |
| **3D & tracking** | Explanatory 3D scenes (exploded view, assembly, energy flow, your own GLB), body and hand tracking for skeletons, light trails and a 3D critter in your hand |
| **Cutout** | Person cutout without a green screen (RobustVideoMatting, or VideoMaMa on an NVIDIA GPU) and background replacement |
| **Shorts** | 9:16 Shorts/Reels/TikTok from any segment, reframed to follow the action |
| **Panel** | Remotion Studio + chat + scenes + clips in the browser, undo, draft and final export |

## 📋 Requirements

| | macOS | Windows 10/11 | Linux (Ubuntu/Debian) |
|---|---|---|---|
| Node.js 20+ | `brew install node` | `winget install OpenJS.NodeJS.LTS` | `sudo apt install nodejs npm` |
| ffmpeg (with zscale) | `brew install ffmpeg` | `winget install Gyan.FFmpeg` | `sudo apt install ffmpeg` |
| Claude Code | `npm install -g @anthropic-ai/claude-code` | same | same |

No Python needed. Everything else is installed **inside the project folder**. The heavier optional
parts are npm packages that the tools install **on demand, only after you authorize it** (the tool stops and asks;
re-running it with `--download` installs):

| npm package (on demand) | Enables |
|---|---|
| `@huggingface/transformers` | transcription with a local Whisper (your own voice, talking-head videos, Chatterbox timings) |
| `sherpa-onnx-node` + `phonemizer` | Piper, the lightweight free local narration (`sherpa-onnx-node` is also the transcription fallback when HuggingFace is blocked) |
| `onnxruntime-node` | person cutout with RobustVideoMatting (GPU via DirectML / CoreML / CUDA when available) |

Body tracking (skeleton, light trail, 3D critter in the hand), the selfie cutout and Shorts that follow the face use
MediaPipe running in a headless Chrome: Remotion's Chrome Headless Shell or a Chrome/Edge/Chromium you already
have (`--browser PATH` or `VIDEO_MAKER_BROWSER`).

Two extras still need Python 3.9+, and only if you want them:

| Optional Python extra | Enables |
|---|---|
| `chatterbox-tts` | Chatterbox, free local narration with voice cloning (`VIDEO_MAKER_CHATTERBOX_PYTHON` picks the Python) |
| VideoMaMa (manual install, NVIDIA GPU) | the best person cutout, non-commercial use only (`VIDEO_MAKER_VIDEOMAMA`, `VIDEO_MAKER_VIDEOMAMA_PYTHON`) |

The skill ships `check_environment.mjs`, which checks all of this and prints the exact install command for your OS.

## 🎥 Your first video

1. Open a terminal anywhere and run `claude`.
2. Say: **"I want to edit a new video of my UPS build. The clips are in ~/Phone/UPS"**.
3. Claude asks before installing the project dependencies (≈300 MB, inside the project folder) and Remotion's render browser (≈100 MB). Then it creates the project, copies the clips to `raw/`, converts them and "watches" everything.
4. It asks up to three questions: what the video is about, the target length and which narration to use.
5. It builds the first cut and the script. Read the script and fix anything wrong.
6. With the narration generated, it opens the **panel** in your browser: the Remotion Studio on the left, and **Requests**, **Scenes** and **Clips** on the right.
7. Ask for tweaks until you like it, then click **Export video**. The file lands in `output/`.

To open the panel again later, run `npx tsx panel/server.ts` from the project folder (same command on Windows).

## 🧩 How it works

```
skills/video-maker/
├── SKILL.md                 # instructions Claude follows
├── README.md                # setup guide
├── references/              # guides loaded on demand (editing, narration, styles, 3D, Shorts…)
├── scripts/                 # create_project.mjs, check_environment.mjs, generate_test_clips.mjs (plain Node)
└── assets/template/         # the project copied for every new video
    ├── project.json         # the whole edit
    ├── src/                 # Remotion compositions, components and 3D scenes
    ├── tools/               # TypeScript tools (npx tsx): prepare, analyze, timeline, narrate, transcribe, render…
    └── panel/               # browser panel (Studio + chat)
```

Every video is a separate Remotion project. Claude edits `project.json` and runs the TypeScript tools (`npx tsx tools/<name>.ts`); `tools/timeline.ts` imports the timing math straight from `src/timeline.ts`, so the durations and warnings Claude sees match exactly what Remotion renders. React/TypeScript is only touched when a request needs a brand new effect.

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
| **ElevenLabs** | paid (Starter plan or above for monetized channels) | most natural; set `ELEVENLABS_API_KEY` in the project's `.env`; `--estimate` shows the credits before generating |
| **Chatterbox** | free, local | optional Python extra (`pip install chatterbox-tts`); ~3 GB download the first time; fast on an NVIDIA GPU |
| **Piper** | free, local | lightweight fallback; runs in Node (`sherpa-onnx-node`, installed on first use) |
| **Your own voice** | free | record it and Claude transcribes and syncs the captions |

Set the language in `project.json`:

```json
"narration": {"engine": "elevenlabs", "voice": "<voice_id>", "language": "en"}
```

Each scene can override the engine and voice. Details in [`references/narration.md`](skills/video-maker/references/narration.md).

## ⚠️ Good to know

> [!IMPORTANT]
> **Remotion license:** Remotion is free for individuals and companies of up to 3 people. Larger companies need a [Company License](https://www.remotion.pro).

- The originals in `raw/` are never modified.
- The panel only accepts connections from your own computer and uses a per-session key. The Remotion Studio (port 3000) listens on the local network, so don't allow Node through the firewall on public Wi-Fi.
- VideoMaMa (best-quality cutout) is for **non-commercial use only**; without it the cutout uses RobustVideoMatting.
- Included sound effects are synthesized and CC0. Use royalty-free music (YouTube Audio Library, Pixabay Music).
- If 3D renders come out black on a machine without a GPU, render with `--gl swangle`.

## 🤝 Contributing

Issues and pull requests are welcome. The timing math lives only in `src/timeline.ts` (`tools/timeline.ts` imports it). Before opening a PR, type-check the template (Remotion code, tools and panel):

```bash
cd skills/video-maker/assets/template
npm ci && npx tsc --noEmit
```

To try the tools without your own footage, `node skills/video-maker/scripts/generate_test_clips.mjs <folder>` creates synthetic phone clips (HEVC, VFR, rotated, HDR).

## 📄 License

[MIT](LICENSE) © Douglas Nassif Roma Junior

Third-party assets keep their own licenses: Barlow fonts ([OFL](skills/video-maker/assets/template/public/fonts/OFL.txt)), sound effects ([CC0](skills/video-maker/assets/template/public/sfx/LICENSE.md)), and Remotion under its [own license](https://www.remotion.dev/license).
