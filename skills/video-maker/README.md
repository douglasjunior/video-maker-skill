# Video Maker — README

A Claude Code skill that becomes your video editor: you record, it assembles the cut, writes the script,
generates the narration and applies captions, highlights, 3D, music and Shorts. You review in a browser panel.

## 1. Install (once)

**Programs** (Claude checks everything with `check_environment.mjs` and shows the missing command):

| | Windows 10/11 | macOS | Linux (Ubuntu/Debian) |
|---|---|---|---|
| Node.js 20+ | `winget install OpenJS.NodeJS.LTS` | `brew install node` | `sudo apt install nodejs npm` (or the LTS from nodejs.org) |
| ffmpeg (with zscale) | `winget install Gyan.FFmpeg` | `brew install ffmpeg` | `sudo apt install ffmpeg` |
| Claude Code | `npm install -g @anthropic-ai/claude-code` | same | same |

That's all — no Python needed. The tools run with Node (`npx tsx tools/<name>.ts`), and the heavier optional parts
are installed **inside the project folder, on demand, only after you say yes**: `@huggingface/transformers`
(transcription with a local Whisper: own voice and talking-head video), `sherpa-onnx-node` + `phonemizer` (Piper
voice) and `onnxruntime-node` (person cutout).
Body tracking, the selfie cutout and Shorts that follow the face use MediaPipe in a headless Chrome (Remotion's,
or the Chrome/Edge/Chromium you already have).

Optional Python 3.9+ only for two extras: **Chatterbox** (free local voice: `pip install chatterbox-tts`, on
Windows `py -m pip install chatterbox-tts` — see docs/narration.md) and **VideoMaMa**, the highest-quality person
cutout (NVIDIA GPU, ≈10 GB, **non-commercial use only**) — installation in docs/alternatives.md; without it, the
cutout uses RobustVideoMatting.

**The skill** — pick one:
- **With the skills CLI** (recommended): `npx skills add douglasjunior/video-maker-skill -g -a claude-code`
- **Manual**: copy the `skills/video-maker/` folder of the repository into
  - Windows: `%USERPROFILE%\.claude\skills\video-maker\`
  - macOS/Linux: `~/.claude/skills/video-maker/`
  (the folder must contain `SKILL.md` directly inside it). Restart Claude Code.

Check: open Claude Code and ask "check if my environment is ready to edit video".

## 2. First video, step by step

1. Open the terminal in any folder and run `claude`.
2. Say: **"I want to edit a new video of my UPS build. The clips are in D:\Phone\UPS"**.
3. Claude asks for your authorization to install the project dependencies (≈300 MB, only in its folder) and
   Remotion's render browser (≈100 MB). **It never installs or downloads anything without asking** — the same goes
   for the AI models and optional packages (Whisper ≈1.1 GB + a ≈450 MB package, Chatterbox 3 GB, MediaPipe 40 MB,
   cutout 15 MB + onnxruntime-node), requested only when the feature is used for the first time.
   Then it creates the project (e.g. `D:\Videos\Homemade UPS`), copies the clips to `raw/`, converts them
   (may take a few minutes: ~1–2 min per 10 min of footage) and "watches" everything through contact sheets.
4. It asks up to 3 questions: what the video is about, desired length and **which narration** — ElevenLabs, Chatterbox
   (local, free), your own voice or talking-head video.
5. It builds the first cut and the script. Read the script and correct anything wrong (values, parts).
6. Narration generated → it opens the **panel** in the browser:
   - on the left the Remotion Studio (play, timeline with one track per scene);
   - on the right **Requests** (write what you want to change; the "At moment" field says where you are in the video;
     Ctrl+Enter sends), **Scenes** (click to reference the scene) and **Clips** (click the thumbnail to reference the segment);
   - **Undo** goes back to before the last request; **Export draft** (fast, half resolution) and
     **Export video** (final, in `output/`).
7. Ask for tweaks ("make scene 3 shorter and highlight the battery") until it's good. Export.

Open the panel again later: in the project folder, `npx tsx panel/server.ts` (same command on Windows, macOS and Linux).

## 3. Set up ElevenLabs

1. Create an account at elevenlabs.io. **Monetized channel = commercial use = Starter plan or above**
   (Free doesn't allow commercial use and requires crediting "elevenlabs.io" in the title).
2. Settings → API Keys → create a key with Text to Speech permission.
3. In the project folder, copy `.env.example` to `.env` and paste: `ELEVENLABS_API_KEY=your_key`.
   The `.env` never goes to the chat or to git.
4. Choose the voice (Voices / Voice Library, filter by the video's language) and give the **voice_id** to Claude
   ("use voice <id>") — it saves it in the project.
5. Before generating, it shows how many credits it will spend (`generate_narration.ts --estimate`).

Narration language: set `narration.language` in `project.json` (ISO 639-1 code, default `"en"`; e.g. `"pt"` for
Brazilian Portuguese) — or just tell Claude which language the video is in.

Prefer free? Say "use Chatterbox" (runs on your PC; the 1st time downloads ~3 GB; fast with an NVIDIA GPU,
on CPU it takes a few minutes per minute of speech). You can mix: each scene can have its own engine.

## 4. The 3D render came out black (or gave a WebGL error)

Happens on machines without a dedicated graphics card or with an old driver. Use the software renderer:
```
npx tsx tools/render.ts --gl swangle
```
It's 2–3× slower, but always works. If the error is "couldn't download Chrome" (corporate network),
point to the installed Chrome: `--browser "C:\Program Files\Google\Chrome\Application\chrome.exe"`
(or the `VIDEO_MAKER_BROWSER` variable).

## 5. Good to know

- The originals in `raw/` are never modified.
- **Remotion license**: free for individuals and companies of up to 3 people; above that you need the
  Company License (remotion.pro).
- **Panel security**: it only accepts connections from your own computer and uses a per-session key.
  The Remotion Studio (port 3000), however, accepts connections from the local network and has no option to change that:
  on a public network (café, coworking), **don't** click "Allow" when Windows/macOS asks about Node in the firewall.
- Music: use royalty-free tracks (YouTube Studio Audio Library, Pixabay Music). The included sound effects
  are synthesized and CC0.
