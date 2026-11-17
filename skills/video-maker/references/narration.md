# Narration: ElevenLabs × Chatterbox × own voice

The choice is the user's. Recommended: **ElevenLabs**; alternatives: Chatterbox → Piper → own voice
(see also `alternatives.md`). Ask once at the start of the video (and save it in `project.json → narration.engine`).
You can mix: the project engine applies to all scenes and a scene can have its own (`narration.engine` inside the scene).

## Language

`project.json → narration.language` (ISO 639-1 code, default `"en"`) is the language of the narration and of
recorded speech. Set it at project start to the video's language (e.g. `"pt"` for Brazilian Portuguese, `"es"`).
It is the default for `--language` in `generate_narration.ts`, `transcribe.ts` and `cut_speech.ts`
(the flag overrides it for one run). It drives Chatterbox's `language_id`, the Piper default voice,
Whisper's transcription language and the filler-word lists. ElevenLabs multilingual models speak any
supported language from the text itself — just pick a voice that suits the language.

| | ElevenLabs | Chatterbox Multilingual | Own voice |
|---|---|---|---|
| Naturalness | the best; continuous intonation across scenes | very good; sometimes an odd accent/emphasis — listen before exporting | it's you |
| Cost | credits per character (see below) | free (runs on your PC) | free |
| Speed | seconds per scene | NVIDIA GPU: ~real time; Apple Silicon: 1–2× the duration; CPU: 3–6× | the time to record |
| Internet | yes | only the 1st time (downloads ~3 GB of models from HuggingFace) | no |
| Voice cloning | Voice Library / clone (paid plans) | yes, with 10–20 s of reference (`narration.reference`) | — |
| Word timing (captions) | exact (per-character alignment from the API) | via transcription (local Whisper) aligned to the script | via transcription aligned to the script |
| License | Free: **no commercial use** and requires crediting "elevenlabs.io" in the title; Starter and up: commercial use | MIT (commercial ok). All audio carries an inaudible watermark (Perth) | yours |

Monetized YouTube channel = commercial use → ElevenLabs only from the Starter plan up.
Approximate prices (check elevenlabs.io/pricing): Free 10k credits/month; Starter ~US$ 5/month, 30k;
Creator ~US$ 22/month, 100k. Model `eleven_multilingual_v2`: 1 credit per character; `eleven_flash_v2_5`:
0.5 (faster and cheaper, a bit less expressive). A 10 min video has ~9k characters of narration.

## ElevenLabs — setup

1. Create the key at elevenlabs.io → Settings → API Keys ("Text to Speech" permission).
2. In the project folder: copy `.env.example` to `.env` and paste `ELEVENLABS_API_KEY=...`. The `.env` is in
   `.gitignore`. **Never show, copy or read aloud the contents of .env.**
3. Choose the voice: at elevenlabs.io → Voices (or Voice Library, filtered by the video's language) copy the
   **voice_id** and save it in `project.json → narration.voice` (or `ELEVENLABS_VOICE` in .env).
4. `npx tsx tools/generate_narration.ts --estimate` → `npx tsx tools/generate_narration.ts`.

Technical details: endpoint `POST /v1/text-to-speech/{voice}/with-timestamps` (MP3 44.1 kHz/128k),
`previous_text`/`next_text` with the text of neighboring scenes (intonation continues across scenes), per-character
alignment converted to per-word timing. Errors: 401 invalid key (stops everything), 429 rate limit (waits and retries,
up to 5×), 400/422 invalid request (shows the reason), 404 voice doesn't exist.
Fine-tuning in `narration.settings` (= `voice_settings`): `{"stability": 0.45, "similarity_boost": 0.8, "style": 0.15, "speed": 1.0}`.

## Chatterbox Multilingual — setup

Open model from Resemble AI (MIT), `language_id` = `narration.language`. Generated sentence by sentence with 0.28 s pauses.
Chatterbox is PyTorch, so it is the one narration engine that needs Python: an **optional extra** (Python 3.9+ and
`pip install chatterbox-tts`). `generate_narration.ts` runs it through `tools/chatterbox_worker.py`, with the first
of `py`/`python`/`python3` (Windows) or `python3`/`python` (macOS/Linux) — or the Python in the `VIDEO_MAKER_CHATTERBOX_PYTHON`
environment variable. The user installs the package (don't run `pip` yourself); downloading the models (~3 GB)
is **only with the user's authorization**: the 1st generation stops with code 3 saying what is missing; after the
"yes", run `generate_narration.ts ... --download`. The word timings come from the local Whisper transcription
(`transcribe.ts`, in Node, downloaded with the same `--download`).

```
# preferably in a separate environment (torch is big):
py -3.11 -m venv %USERPROFILE%\chatterbox-venv          (Windows)   |  python3.11 -m venv ~/chatterbox-venv
%USERPROFILE%\chatterbox-venv\Scripts\activate                       |  source ~/chatterbox-venv/bin/activate
pip install chatterbox-tts
# NVIDIA GPU on Windows/Linux: install torch with CUDA first (pytorch.org → Get Started)
```
Then point the tools to that environment's Python: `VIDEO_MAKER_CHATTERBOX_PYTHON=%USERPROFILE%\chatterbox-venv\Scripts\python.exe`
(Windows) or `~/chatterbox-venv/bin/python` (macOS/Linux), set in the shell before running the tools or the panel. Reference voice (optional, to sound like you or
another voice): record 10–20 clean seconds, save to `public/narration/reference.wav` and use
`"narration": {"engine": "chatterbox", "reference": "narration/reference.wav"}`.
Tuning: `exaggeration` 0.25–1 (expressiveness; 0.5 default), `cfg` 0.2–0.8 (lower = slower, steadier
speech). Network that blocks HuggingFace: Chatterbox can't download — use ElevenLabs or own voice.

## Piper — lightweight alternative

Local, free and fast even on a weak CPU (Rhasspy/OHF voices run with the `sherpa-onnx-node` + `phonemizer` npm
packages, which the tool installs in the project only with `--download` — no Python). The voice is more "robotic" than
ElevenLabs/Chatterbox — use it when the others aren't possible (no GPU, no budget, network blocking HuggingFace).
`"narration": {"engine": "piper", "voice": "en_US-lessac-medium"}` (e.g. `pt_BR-faber-medium` for Portuguese; without
`voice`, a default voice for `narration.language` is used). The voice (~60 MB) is only downloaded with `--download` (from
sherpa-onnx's GitHub mirror of the Piper voices, so a network that blocks HuggingFace is fine). Word timing
estimated per sentence (±0.15 s). License: check
the voice's MODEL_CARD before commercial use.

## Own voice

1. Record each scene (or the whole script in separate files per scene) in a quiet place, phone at
   ~20 cm, airplane mode. Read the scene's text (`timeline.ts` shows the order).
2. `npx tsx tools/transcribe.ts --scene <id> --audio "<file>"` (1st time: Whisper model ≈1.1 GB + the
   `@huggingface/transformers` package, only with authorization → `--download`) — normalizes the volume (-16 LUFS),
   transcribes with word timing (in `narration.language`, or `--language`) and aligns to the script text (captions use the script's spelling).
   If the scene had no text, the text comes from the transcription.
3. The scene gets `engine: "own"` and `generate_narration.ts` leaves it alone.

## Switching engines later

Change `narration.engine` (project or scene) and run `generate_narration.ts`: the hash changes and only the affected scenes are
regenerated. `--engine/--voice/--reference` on the command line also work and are saved in the scenes.
