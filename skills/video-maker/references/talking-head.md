# Someone speaking to the camera

The user on camera, an interview, a class, a call. The speech is already the script: the work is cutting, captions and support pictures.

Flow: prepare → transcribe → cut pauses/mistakes → captions → hook → (optional) impact word and
cutout → Reels.

The speech language comes from `project.json → narration.language` (ISO 639-1, default `"en"`); every tool
below uses it unless you pass `--language`.

## 1. Transcription

`node --import tsx tools/transcribe.ts --clip clips/IMG_0042.mp4` → `analysis/transcripts/IMG_0042.json`
(local Whisper via transformers.js with real per-word timestamps, verbatim mode to keep hesitations). `cut_speech.ts`
transcribes on its own if there's no transcript yet.

- Default model `large-v3-turbo` (1.1 GB, the best cost/benefit); weak CPU: `--model small`.
  The first time, the model and the `@huggingface/transformers` npm package (~450 MB) are only downloaded with
  `--download`, after the user authorizes it (without it: exit code 3).
- Network blocks HuggingFace? With authorization: `--engine sherpa --download` (installs `sherpa-onnx-node`; Whisper
  turbo from GitHub; word timing approximated by the VAD, ±0.2 s — good enough for captions and cuts).

- **No download, or the words are already known** (they read a script, or can type what they say): `--text said.txt`, word for word, mistakes
  included. The names come out right, and without a model the timing comes from the pauses: good for cutting; if the
  karaoke captions look early or late, use `captions: "sentence"`.

## 2. Cut pauses and mistakes

```
node --import tsx tools/cut_speech.ts clips/IMG_0042.mp4 --dry-run         # shows what will be cut
node --import tsx tools/cut_speech.ts clips/IMG_0042.mp4 --replace         # writes to project.json
```
- Pauses longer than `--limit` (0.5 s) are cut, leaving `--pad` (0.15 s) on both sides; the edges are
  refined with silencedetect. Faster "YouTube" pace: `--limit 0.35 --pad 0.1`.
- Repeated sentences (you made a mistake and said it again): text similarity between nearby sentences and
  restarts within a sentence. Keeps the **last** take (`--shot last`, default) or the **best** (`--shot best`:
  Whisper confidence, no hesitation, complete sentence).
- It missed a sentence, or removed one that matters: `--remove "let me start again"`, `--keep "unplug it"` (both can be repeated). Don't edit the transcript by hand.
- Hesitation sounds ("uh", "um", "er" in English; "ahn", "hum", "éé" in Portuguese) are always removed; `--fillers`
  also removes standalone filler words. The filler lists are per language (`en`, `pt`; other languages fall
  back to `en`) — e.g. "like", "basically", "literally" in English; "tipo", "né", "sabe" in Portuguese.
- Noisy room: `--noise -28`.
- **Review the captions**: transcription gets technical names and numbers wrong ("you pee ess" → "UPS",
  "12.7V" → "12 V 7 Ah"). Fix the text (`t`) of the words in `scene.captions` without touching the timings.
- Creates ~30 s scenes (`--max-scene`, `free` mode) with `captions` already on the new timing and the report `analysis/cuts_<clip>.json`.
  Show the user the removed sentences (the script prints them) — they can check them in 30 s.

## 3. Word-by-word captions

Already done (`scene.captions`). Style in `project.style.captions`: `"word"` (lights up when spoken),
`"sentence"` or `"none"`. Size: `style.captionSize`.

## 4. On-screen hook

In the first scene: `{"type":"hook","text":"This UPS *lasts 4 hours*","at":0,"duration":2.8,"sound":"whoosh"}`.
Use the strongest line of the speech (usually the result), up to ~8 words, one or two in `*highlight*`.
In 16:9, a hook and an opening `title` are drawn in the center, over the face, and darken the picture: put them over a `clip`, or use `title` with
`style: "chapter"`, in the corner.

## 5. Impact word behind the person + background swap

1. Cut out the person in the segment: `node --import tsx tools/cut_out_person.ts clips/IMG_0042.mp4 --start 10 --end 25`
   (uses the best engine available: VideoMaMa → RVM → MediaPipe; first time with RVM: 15 MB model + the `onnxruntime-node`
   npm package, only with authorization → `--download`. VideoMaMa is NON-commercial use only: monetized video → `--engine rvm`)
   (only the segment you need — it's slow on CPU, see timings in `--help`).
2. On the shot: `"cutout": "cutouts/IMG_0042_alpha.webm"`.
3. Overlay: `{"type":"impactWord","text":"12 VOLTS","onWord":"twelve","duration":2}` — the word
   sits between the background and the person.
4. Swap the background: on the shot, `"replaceBackground": "#1D2024"` or `"images/workbench.jpg"`.

Engine order (details and installation: `docs/alternatives.md`): **VideoMaMa** (2026, mask-guided video
diffusion — best hair and fingers; NVIDIA GPU; non-commercial license) → **RVM** (made for videos of people,
stable edges, runs on CPU/GPU on every OS; its GPL license doesn't affect the video) → **MediaPipe** (fast, blurry
edges). BiRefNet has great edges on photos, but it's heavy and flickers on video.
RVM timings below; VideoMaMa on an RTX 4090 ≈ 1–2 min per 10 s of video (plus the RVM guide mask).
Measured: ~3.5 frames/s on a 2-core CPU at 1280 px (≈ 9 min per minute of video); 8-core CPU
≈ 3–5 min/min; NVIDIA GPU or Apple Silicon ≈ 0.5–2 min/min.

## 6. Checklist (motion) timed to the speech

`{"type":"list","title":"You'll need","items":[{"text":"12 V battery","onWord":"battery"},…],"sound":"pop"}`
— each item comes in when its word is spoken (works with the `captions` of the recorded speech).

## 7. Support pictures

Nobody watches a face for 10 minutes without a change. Where the speech mentions something that can be shown, cover it, and the speech goes on
underneath: `{"type":"clip","clip":"clips/IMG_0007.mp4","start":3,"end":7,"onWord":"switch"}`, a screenshot (`image`) or an `animation`. Look at the sheet of the
clip before choosing `start`; 2 to 5 s each; not over the sentence where their face matters. Alternate the framing between sentences (zoom 1 → 1.15) to hide the cuts.

## 8. Reels / Shorts

See `shorts.md`. Two ways: `generate_shorts.ts --scenes … --hook "…"` follows the person (body tracking or face, via MediaPipe) and adds big captions,
but titles and clips made for 16:9 are cropped with the picture. When there are any, cut the same speech again for a native short:
`cut_speech.ts clips/IMG_0042.mp4 --between 1:10 1:45 --edit shorts/tip.json --replace`, and add overlays made for vertical.
