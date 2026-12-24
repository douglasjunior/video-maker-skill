# Narration: choosing, preparing and approving the voice

The choice is the user's. Recommended: **ElevenLabs** (paid, the most natural); free: Chatterbox → Piper; or their own recording
(`alternatives.md`). Save it in `project.json → narration.engine`; a scene can have its own.
Index: [Compare](#compare) · [ElevenLabs](#elevenlabs) · [Cloning](#the-users-own-voice-cloned) · [Approving](#approving-the-voice) · [When it sounds wrong](#when-it-sounds-wrong) · [Chatterbox](#chatterbox-multilingual--setup) · [Piper](#piper--lightweight-alternative) · [Own voice](#own-voice)

`narration.language` (ISO 639-1, default `"en"`) is the language of the narration and of recorded speech: it drives the voices, the
transcription and the filler-word lists.

## Compare

| | ElevenLabs | Chatterbox Multilingual | Own voice |
|---|---|---|---|
| Naturalness | the best | very good; sometimes an odd accent or emphasis | it's you |
| Cost | credits per character | free (runs on the computer) | free |
| Speed | seconds per scene | NVIDIA GPU: ~real time; Apple Silicon: 1–2× the duration; CPU: 3–6× | the time to record |
| Internet | yes | only the 1st time (~3 GB of models) | no |
| Cloning | yes (paid plans) | yes, 10–20 s of reference | — |
| Word timing | exact, from the API | local Whisper, aligned to the script | local Whisper, aligned to the script |
| License | the free plan has **no commercial use**; Starter and up do | MIT; inaudible watermark in the audio | yours |

A monetized channel is commercial use.

## ElevenLabs

**Plans** (check elevenlabs.io/pricing, they change): Free 10k credits/month; Starter US$ 6, 30k; Creator US$ 22, 121k; Pro US$ 99, 600k.
A 10-minute video has ~9k characters, and count on **two to three times** that with samples, second takes and corrections.

| Model | Credits per character | Use |
|---|---|---|
| `eleven_v4` (default) | 1 | the most natural; 90+ languages |
| `eleven_v3` | 1 | expressive, up to 5k characters per request |
| `eleven_multilingual_v2` | 1 | stable, older; accepts neighboring text as context |
| `eleven_v4_turbo`, `eleven_flash_v2_5` | 0.5 | drafts, long and cheap texts |

### The key

The user creates it at elevenlabs.io → Settings → API Keys with **only the "Text to Speech" permission** and a credit limit, and
saves it in the system vault **in their own terminal**. It never goes through the chat. Each command asks for the key without showing it:

macOS:
```bash
security add-generic-password -a "$USER" -s elevenlabs-api -w
```
Linux (package `libsecret-tools`):
```bash
secret-tool store --label="ElevenLabs API" service elevenlabs-api
```
Windows, in PowerShell (a window opens; the key goes in the password field; the file is encrypted for this Windows user):
```powershell
mkdir -Force "$env:LOCALAPPDATA\video-maker" | Out-Null; Get-Credential -UserName elevenlabs -Message "Paste the API key as the password" | Export-Clixml "$env:LOCALAPPDATA\video-maker\elevenlabs-api.xml"
```

Also accepted: `ELEVENLABS_API_KEY` in the environment or in the project's `.env` (never read or show that file).
Use the API through `generate_narration.ts`, not a connector or the site: it gives the timing of each word, reuses what
didn't change and records the real cost.

### Generating

`narration.voice` is the **voice_id** (elevenlabs.io → Voices). Then `--estimate`, one sample, and the rest.
`narration.settings` is sent as it is. With v4: `stability`, `similarity_boost` and, for professional clones, `clone_strength`
(0 to 1; higher = closer to the recordings). Older models also take `style` and `speed`.
Errors: 401 invalid key or permission (stops); 429 waits and tries again; 400/422 shows the reason; 404 the voice doesn't exist.

### The user's own voice, cloned

Only a voice they own or have written permission to use. They do the recording, the verification and the consent.

| | Instant | Professional |
|---|---|---|
| Material | 1–2 min of clean speech | 30 min at least; 1–3 h is better |
| Plan | Starter | Creator |
| Ready | right away | 3–6 h of training, after a voice verification |
| Result | recognizable; good to start and for a pilot | clearly closer, less metallic |

What makes the clone good: a single microphone and room, no music, no other people, constant volume (−23 to −18 LUFS), and speech **like
the one wanted**: narrating, not reading stiffly and not in a call. Old videos of the user work if the voice is alone: cut out music,
effects and other voices first (`transcribe.ts` helps to find the parts). One extracted hour is worth more than three doubtful ones.
Details: elevenlabs.io/docs/eleven-creative/voices/voice-cloning.

## Approving the voice

1. Take **one real scene**, with a hard name and a number in it.
2. Generate 2 or 3 settings (for example stability 0.5, 0.75 and 0.9): change `settings` in that scene and run the tool again. Each run is a
   new take, and none is lost. Send the audio with short names: A, B, C. The user chooses by ear; parameters say nothing to them.
3. `--pick N` brings the winner back with its settings. Write them in `narration.settings` and in `LOG.md`. Don't change it in the middle of the video.
4. Generate the rest; `--takes 2` for the opening and for emotional lines, then `--pick`.
   A long video takes minutes: run it in the background. If it stops halfway, run it again; what was generated is kept.
5. **Listen before assembling.** Send all the audio in one go and ask for times of what bothers. Only wrong scenes are generated again.

## When it sounds wrong

| What they hear | What to do |
|---|---|
| metallic, "underwater" | block too long: split the scene (≤ 350 characters). Still there: another take, then other settings |
| robotic, flat | the text is too written. Rewrite in their words, vary the length of the sentences. Then lower `stability` |
| wrong name or acronym | `narration.pronunciation: {"SQLite": "S Q Lite"}`: only what the voice reads changes. Test 3 spellings in one go |
| wrong stress | write the syllable the way it sounds, or replace the word |
| changes between scenes | same settings in all; generate the odd one again. Loudness is leveled by the mix |
| first word cut | the cut is at the start of the phrase; it must be in the pause before (`padBefore`) |
| rushed | punctuation, `padAfter`, a shorter sentence. Don't stretch the audio |

Fix by the **sentence**, never by gluing pieces of different takes in the middle of one: the seam is audible.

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
2. `node --import tsx tools/transcribe.ts --scene <id> --audio "<file>"` — normalizes the volume (-16 LUFS) and finds when each word
   of the scene's text is said. Without a model, from the pauses, which is enough when the script was read as written. With Whisper (`--download`,
   ≈1.1 GB + the `@huggingface/transformers` package, only with authorization) it is exact, also when they improvised.
   If the scene has no text, it comes from Whisper, or from `--text`.
3. The scene gets `engine: "own"` and `generate_narration.ts` leaves it alone.

## Switching engines later

Change `narration.engine` (project or scene) and run `generate_narration.ts`: the hash changes and only the affected scenes are
regenerated. `--engine/--voice/--reference` on the command line also work and are saved in the scenes.
