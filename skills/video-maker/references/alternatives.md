# Recommended and alternatives, per feature

For each feature: the **recommended** option (best result) and the **alternatives**, in order, for when the
recommended one doesn't work in the user's environment (no GPU, network blocking a site, no budget, declined a download,
install failed, no browser for MediaPipe).

How to decide:
1. Run `node tools/check_environment.mjs` — the **Features** section shows what's available right now and
   marks the best possible option with "← use".
2. Recommended available → use it, without asking.
3. Recommended unavailable → tell the user why in 1–2 lines, and offer: (a) enabling the recommended one
   (what to install/download, size) or (b) the available alternative, with what's lost. **It's their choice.**
   Install or download only after a "yes" (exit code 3 → `--download`).
4. Save the choice where it lives (e.g. `project.json → narration.engine`) so you don't ask again.

## Narration

The narration language is `narration.language` in project.json (default `"en"`); all engines below use it.

| | Option | When | Enable | What's lost |
|---|---|---|---|---|
| ★ | **ElevenLabs** | whenever there's a key and a plan (commercial: Starter+) | key in `.env`, `narration.engine = "elevenlabs"` | — (costs credits) |
| 2 | **Chatterbox** Multilingual | no budget; wants to clone their own voice; has a GPU (or patience) | optional Python extra: Python 3.9+ and `pip install chatterbox-tts` (the user installs) + models ~3 GB (`--download`), `engine = "chatterbox"` | naturalness sometimes uneven; slow on CPU |
| 3 | **Piper** | weak PC, no GPU, no HuggingFace, needs something fast and free | `--download` installs `sherpa-onnx-node` + `phonemizer` (npm, in the project) and the voice ~60 MB (GitHub), `engine = "piper"` | more robotic voice; word timing estimated (±0.15 s) |
| 4 | **Own voice** | wants their real voice | records and runs `transcribe.ts --scene ID --audio FILE` | recording time |
| 5 | no narration | video with only music/text | `engine = "none"`, use titles/banners | — |

## Transcription (own voice, talking-head video, Chatterbox timings)

| | Option | When | Enable |
|---|---|---|---|
| ★ | Whisper **large-v3-turbo** via transformers.js | default | `--download` installs `@huggingface/transformers` (npm, ~450 MB with onnxruntime-node, in the project) + model 1.1 GB from HuggingFace (real word timestamps) |
| 2 | Whisper **small** via transformers.js | weak CPU / in a hurry | `--model small` (250 MB) |
| 3 | **sherpa-onnx** (Whisper turbo from GitHub) | network blocks HuggingFace | `--engine sherpa --download` (installs `sherpa-onnx-node` ~40 MB; model 565 MB; word timing ±0.2 s) |

`--engine auto` (default) uses transformers.js and falls back to sherpa if it fails.

## Person cutout (word behind the person, background swap)

| | Option | When | Enable | What's lost |
|---|---|---|---|---|
| ★ | **VideoMaMa** (2026) | NVIDIA GPU (≥12 GB) and a **non-monetized** video | manual install (below) + `VIDEO_MAKER_VIDEOMAMA*` in `.env` | — (best hair, fingers and edges) |
| 2 | **RobustVideoMatting** | no NVIDIA GPU, or monetized video | `--download` installs `onnxruntime-node` (npm, ~310 MB, in the project; uses DirectML on Windows, CoreML on macOS, CUDA on Linux, else CPU) + the 15 MB model; `--engine rvm` | slightly worse hair edges; slow on CPU (~7–9 min per min of video) |
| 3 | **MediaPipe selfie** | no onnxruntime-node, in a hurry, medium shot | `--engine mediapipe` (headless Chrome + 0.3 MB model, `--download`) | rough edges (halo, clipped fingers); ~1 min per min |
| 4 | no cutout | — | use `impactWord` without a cutout (stays in front) or `infoText` | the "behind the person" effect |

`--engine auto` (default) uses the first available in that order. VideoMaMa takes a guide mask from RVM (or
MediaPipe) and refines it with video diffusion — that's why it also needs one of the two.

**License — warn the user before using VideoMaMa:** code is CC BY-NC 4.0 (**non-commercial use**) and the weights
are under the Stability AI Community License. Monetized channel, sponsored content or client video → use `--engine rvm` (GPL-3.0:
the generated video isn't affected). If in doubt, ask the user whether the video is commercial.

### Installing VideoMaMa (only with authorization; ≈10 GB; the user does or approves each step)

Requirements: NVIDIA GPU with CUDA (≥12 GB of video memory; with less, `--window 8`), conda or Python 3.9–3.11,
git, a HuggingFace account with the `stabilityai/stable-video-diffusion-img2vid-xt` license accepted on the site.

```
git clone https://github.com/cvlab-kaist/VideoMaMa
cd VideoMaMa
conda create -n videomama python=3.9 -y && conda activate videomama
pip install torch==2.4.0 torchvision --index-url https://download.pytorch.org/whl/cu124
pip install -e . transformers==4.57.0
hf auth login
git lfs install
git clone https://huggingface.co/stabilityai/stable-video-diffusion-img2vid-xt checkpoints/stable-video-diffusion-img2vid-xt
git clone https://huggingface.co/SammyLim/VideoMaMa checkpoints/VideoMaMa
```

Then, in the project's `.env` (the user's paths):

```
VIDEO_MAKER_VIDEOMAMA=C:\AI\VideoMaMa
VIDEO_MAKER_VIDEOMAMA_PYTHON=C:\Users\you\miniconda3\envs\videomama\python.exe
```

(or `--videomama-dir` and `--videomama-python` on the command line). Check with `node tools/check_environment.mjs`.
Without an NVIDIA GPU (Mac, regular laptop) it's not worth it: stick with RVM.

## Body tracking (skeleton, trail, critter in hand, Shorts)

| | Option | When | Enable |
|---|---|---|---|
| ★ | MediaPipe Tasks, **heavy** | default | runs in a headless Chrome (Remotion's, or `--browser`/`VIDEO_MAKER_BROWSER`, or the system Chrome/Edge/Chromium) + models ~40 MB (`--download`) |
| 2 | MediaPipe Tasks, **full/lite** | weak CPU | `--model full` (2× faster) or `lite` |

## 3D object in hand

| | Option | When |
|---|---|---|
| ★ | animated `.glb` (Fox, Parrot, Quaternius…) | wants a specific, realistic creature |
| 2 | procedural **Critter** | no file, no third-party license, always works |

## Render

| Feature | ★ Recommended | Alternatives |
|---|---|---|
| WebGL (3D) | `angle` (GPU) | `--gl swangle` (CPU, always works, 2–3× slower) |
| Render browser | Remotion's Chrome Headless Shell (`--prepare-browser --download`, ~100 MB) | `--browser` pointing to an installed Chrome/Chromium |
| Memory | frame cache = 1/6 of RAM | `--cache-mb 512` on a PC with little RAM; `--fast` for a draft |

## Phone clips

| Feature | ★ Recommended | Alternatives |
|---|---|---|
| HDR (HLG/PQ) | tone mapping with `zscale` (full ffmpeg) | record in SDR on the phone; convert without tone mapping (washed-out color — last resort) |
| Conversion | x264 `veryfast` CRF 19 | `--preset faster` (faster) or `--preset slow` (smaller files) |

## Shorts / Reels (9:16 reframing)

★ body tracking (if `track_body.ts` has already run) → face (MediaPipe BlazeFace, in the headless Chrome, 0.2 MB model) → motion between frames (no
dependencies) → fixed `--center`. `generate_shorts.ts` picks the best available on its own and says which it used.

## Fonts

★ local Barlow (`public/fonts`, OFL — works offline) → any Google Font via `@remotion/google-fonts`
(downloads at render time) → your own font in `public/fonts` with `@remotion/fonts`.

## Panel / Claude

★ panel (`npx tsx panel/server.ts`) with Claude Code → no panel: Claude Code in the terminal + `npx remotion studio`
in the browser (same result, without the built-in chat).

## Music and sound effects

★ the user's own music (YouTube Audio Library, Pixabay Music) → no music. Sound effects: ★ synthesized CC0
library (`generate_sfx.ts`) → recorded CC0 sounds (freesound.org, CC0 filter) in `public/sfx/`.
