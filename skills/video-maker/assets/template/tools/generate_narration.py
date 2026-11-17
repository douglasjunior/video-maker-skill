#!/usr/bin/env python3
"""Generates the scenes' narration (text in project.json → audio + timing of each word).

Engines (project.json → "narration": {"engine": ...}):
  elevenlabs  most natural synthetic voice. Key in .env (ELEVENLABS_API_KEY). with-timestamps endpoint,
              with previous_text/next_text so the intonation carries over between scenes.
  chatterbox  local and free (Resemble AI, MIT). pip install chatterbox-tts. Sentence by sentence,
              optional reference voice (cloning) and word timings via faster-whisper.
  piper       lightweight alternative: local, free, fast even on a weak CPU, more "robotic" voice.
              pip install piper-tts. Default voice by language: en_US-lessac-medium (en),
              pt_BR-faber-medium (pt) (~60 MB).
  own         you record it: use transcribe.py --scene ID --audio file

Language: project.json "narration.language" (ISO 639-1, default "en"). Passed to Chatterbox (language_id)
and to the transcription that times the words; picks Piper's default voice. ElevenLabs multilingual
models handle any language — pick a voice that speaks it.

Choosing the engine: the project's "narration.engine" applies to all scenes; a scene can have its own
("narration": {"text": "...", "engine": "chatterbox"}). --engine/--voice/--reference on the command line
apply to this run and are saved on the generated scenes.

Only regenerates scenes whose text/voice changed (hash). Re-reads project.json before saving.

Usage:
  python tools/generate_narration.py --estimate            # characters, minutes and credits
  python tools/generate_narration.py                       # generates what changed
  python tools/generate_narration.py --scenes assembly test --force
  python tools/generate_narration.py --engine chatterbox --reference narration/my_voice.wav
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (PendingDownload, ask_authorization, fail, hash_of, media_duration, project_language,  # noqa: E402
                    project_root, public_path, read_env, read_project, require_ffmpeg, safe_name, save_project,
                    setup_console)

API = "https://api.elevenlabs.io/v1"
DEFAULT_MODEL = "eleven_multilingual_v2"
CREDITS_PER_CHARACTER = {"eleven_multilingual_v2": 1.0, "eleven_v3": 1.0, "eleven_flash_v2_5": 0.5, "eleven_turbo_v2_5": 0.5}


class APIError(Exception):
    pass


# ------------------------------------------------------------------ ElevenLabs

def words_from_alignment(al: dict) -> list[dict]:
    """Per-character alignment → per-word timings (start of the 1st character, end of the last)."""
    chars = al.get("characters") or []
    starts = al.get("character_start_times_seconds") or []
    ends = al.get("character_end_times_seconds") or []
    words: list[dict] = []
    current = None
    for c, a, b in zip(chars, starts, ends):
        if c.isspace():
            if current:
                words.append(current)
                current = None
            continue
        if current is None:
            current = {"t": c, "s": float(a), "e": float(b)}
        else:
            current["t"] += c
            current["e"] = float(b)
    if current:
        words.append(current)
    return [{"t": w["t"], "s": round(w["s"], 3), "e": round(w["e"], 3)} for w in words]


def elevenlabs(key: str, voice: str, model: str, text: str, previous: str | None, following: str | None, settings: dict | None) -> tuple[bytes, list[dict]]:
    body = {"text": text, "model_id": model}
    if previous:
        body["previous_text"] = previous[-500:]
    if following:
        body["next_text"] = following[:500]
    if settings:
        body["voice_settings"] = settings
    url = f"{API}/text-to-speech/{urllib.request.quote(voice, safe='')}/with-timestamps?output_format=mp3_44100_128"
    data = json.dumps(body).encode("utf-8")
    for attempt in range(5):
        req = urllib.request.Request(url, data=data, method="POST",
                                     headers={"xi-api-key": key, "Content-Type": "application/json", "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                resp = json.loads(r.read().decode("utf-8"))
            audio = base64.b64decode(resp["audio_base64"])
            return audio, words_from_alignment(resp.get("alignment") or resp.get("normalized_alignment") or {})
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                err_body = json.loads(e.read().decode("utf-8", "replace"))
                d = err_body.get("detail", err_body)
                detail = d.get("message") if isinstance(d, dict) else str(d)
            except Exception:  # noqa: BLE001
                pass
            if e.code == 401:
                raise APIError("401 — ElevenLabs key is invalid or lacks text-to-speech permission. Check ELEVENLABS_API_KEY in .env.") from None
            if e.code == 429:
                wait = float(e.headers.get("Retry-After") or (2 ** attempt * 3))
                print(f"  429 — usage/concurrency limit ({detail or 'too many requests'}). Waiting {wait:.0f}s…", flush=True)
                time.sleep(min(wait, 60))
                continue
            if e.code in (400, 422):
                raise APIError(f"{e.code} — request rejected: {detail or 'check the voice id and the model'}") from None
            if e.code == 404:
                raise APIError(f"404 — voice '{voice}' not found. Copy the voice_id from elevenlabs.io (Voices).") from None
            if e.code >= 500 and attempt < 4:
                time.sleep(2 ** attempt)
                continue
            raise APIError(f"{e.code} — {detail or e.reason}") from None
        except urllib.error.URLError as e:
            if attempt < 4:
                time.sleep(2 ** attempt)
                continue
            raise APIError(f"no connection to ElevenLabs: {e.reason}") from None
    raise APIError("429 — persistent usage limit. Try again later or check your credits.")


# ------------------------------------------------------------------ Chatterbox

_CB_MODEL = None


def sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[.!?…])\s+", text.strip())
    out = []
    for p in parts:
        if len(p) > 280:  # sentence too long: split at commas
            out.extend(x.strip() for x in re.split(r"(?<=[,;:])\s+", p) if x.strip())
        elif p:
            out.append(p)
    return out


def chatterbox(text: str, destination: Path, reference: Path | None, exaggeration: float, cfg: float, language: str, download: bool) -> None:
    global _CB_MODEL
    if not download:
        os.environ["HF_HUB_OFFLINE"] = "1"  # without authorization, never downloads: uses only what is already cached
    import torch  # type: ignore
    import torchaudio  # type: ignore
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS  # type: ignore

    if _CB_MODEL is None:
        dev = "cuda" if torch.cuda.is_available() else ("mps" if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available() else "cpu")
        print(f"  loading Chatterbox Multilingual ({dev})…", flush=True)
        try:
            _CB_MODEL = ChatterboxMultilingualTTS.from_pretrained(device=dev)
        except Exception as e:  # noqa: BLE001
            if not download and ("offline" in str(e).lower() or "cache" in str(e).lower() or "find" in str(e).lower()):
                raise PendingDownload("Chatterbox Multilingual models (Resemble AI, MIT)", "~3 GB", "huggingface.co (ResembleAI/chatterbox)",
                                      "HuggingFace cache (~/.cache/huggingface)") from None
            raise
    m = _CB_MODEL
    if reference:
        # prepares the reference voice once (generate() would redo it for every sentence)
        m.prepare_conditionals(str(reference), exaggeration=exaggeration)
    chunks = []
    pause = torch.zeros(1, int(m.sr * 0.28))
    for s in sentences(text):
        wav = m.generate(s, language_id=language, exaggeration=exaggeration, cfg_weight=cfg)
        chunks.append(wav.cpu())
        chunks.append(pause)
    torchaudio.save(str(destination), torch.cat(chunks[:-1], dim=1), m.sr)


# ------------------------------------------------------------------ Piper (lightweight alternative, CPU)

MODELS_DIR = Path(os.environ.get("VIDEO_MAKER_MODELS") or (Path.home() / ".cache" / "video-maker" / "models"))
# Voice names look like <locale>-<speaker>-<quality>, e.g. en_US-lessac-medium; the family is the locale's first part.
PIPER_URL_HF = "https://huggingface.co/rhasspy/piper-voices/resolve/main/{family}/{locale}/{speaker}/{quality}/{locale}-{speaker}-{quality}.onnx"
PIPER_URL_GH = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-{locale}-{speaker}-{quality}.tar.bz2"
PIPER_VOICE_RE = re.compile(r"^[a-z]{2,3}_[A-Z]{2}-[A-Za-z0-9_]+-(x_low|low|medium|high)$")
# Default Piper voice per language; other languages fall back to English (set "narration.voice" to a
# Piper voice of that language, see huggingface.co/rhasspy/piper-voices).
PIPER_DEFAULT_VOICES = {"en": "en_US-lessac-medium", "pt": "pt_BR-faber-medium"}


def piper_default_voice(language: str) -> str:
    return PIPER_DEFAULT_VOICES.get((language or "").lower(), PIPER_DEFAULT_VOICES["en"])


def piper_voice(name: str, download: bool) -> Path:
    """name like en_US-lessac-medium. Downloads (only with --download) from HuggingFace; if blocked, from the GitHub mirror."""
    folder = MODELS_DIR / "piper"
    onnx = folder / f"{name}.onnx"
    if onnx.is_file() and onnx.with_suffix(".onnx.json").is_file():
        return onnx
    if not download:
        raise PendingDownload(f"Piper voice {name} (see the license in the MODEL_CARD)", "~60 MB",
                              "huggingface.co/rhasspy/piper-voices (or the GitHub mirror)", str(folder))
    import tarfile
    import urllib.request
    folder.mkdir(parents=True, exist_ok=True)
    locale, speaker, quality = name.split("-", 2)
    fields = {"family": locale.split("_")[0], "locale": locale, "speaker": speaker, "quality": quality}
    try:
        for ext in (".onnx", ".onnx.json"):
            tmp = folder / f"{name}{ext}.partial"
            urllib.request.urlretrieve(PIPER_URL_HF.format(**fields) + (".json" if ext == ".onnx.json" else ""), tmp)
            os.replace(tmp, folder / f"{name}{ext}")
    except Exception:  # noqa: BLE001 — HuggingFace blocked: sherpa-onnx mirror on GitHub
        archive = folder / f"{name}.tar.bz2"
        urllib.request.urlretrieve(PIPER_URL_GH.format(**fields), archive)
        with tarfile.open(archive, "r:bz2") as t:
            for m in t.getmembers():
                if m.isfile() and m.name.endswith((f"{name}.onnx", f"{name}.onnx.json", "MODEL_CARD")):
                    m.name = Path(m.name).name if not m.name.endswith("MODEL_CARD") else f"{name}.MODEL_CARD"
                    t.extract(m, folder)
        archive.unlink()
    return onnx


def piper(text: str, destination: Path, voice: str, speed: float, download: bool) -> list[dict]:
    """Generates sentence by sentence (0.3 s pause) and returns word timings estimated per sentence (±0.15 s)."""
    import subprocess
    import wave
    model = piper_voice(voice, download)
    import importlib.util
    if importlib.util.find_spec("piper") is None:
        raise ImportError("piper-tts not installed")
    chunks: list[Path] = []
    words: list[dict] = []
    t = 0.0
    rate = 22050
    pause = 0.3
    tmpdir = destination.parent / f".{destination.stem}.piper"
    tmpdir.mkdir(exist_ok=True)
    try:
        for i, s in enumerate(sentences(text)):
            w = tmpdir / f"{i:03d}.wav"
            r = subprocess.run([sys.executable, "-m", "piper", "-m", str(model), "-f", str(w), "--length-scale", f"{1 / max(0.5, speed):.3f}"],
                               input=s, text=True, encoding="utf-8", capture_output=True)
            if r.returncode != 0:
                raise RuntimeError(r.stderr[-400:])
            with wave.open(str(w)) as wf:
                rate = wf.getframerate()
                dur = wf.getnframes() / rate
            ws = s.split()
            weights = [len(x) + 1 for x in ws]
            tot = sum(weights) or 1
            speech_start, speech_end = t + 0.06, t + dur - 0.08
            acc = speech_start
            for x, wt in zip(ws, weights):
                d = (speech_end - speech_start) * wt / tot
                words.append({"t": x, "s": round(acc, 3), "e": round(acc + d - 0.02, 3)})
                acc += d
            chunks.append(w)
            t += dur + pause
        # joins with silence between sentences
        with wave.open(str(destination), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(rate)
            silence = b"\x00\x00" * int(rate * pause)
            for k, w in enumerate(chunks):
                with wave.open(str(w)) as wf:
                    out.writeframes(wf.readframes(wf.getnframes()))
                if k < len(chunks) - 1:
                    out.writeframes(silence)
    finally:
        for w in tmpdir.glob("*.wav"):
            w.unlink()
        tmpdir.rmdir()
    return words


# ------------------------------------------------------------------ main

def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scenes", nargs="*", help="scene ids (default: all with text)")
    ap.add_argument("--force", action="store_true", help="regenerates even without changes")
    ap.add_argument("--estimate", action="store_true", help="only computes characters/minutes/credits")
    ap.add_argument("--engine", choices=["elevenlabs", "chatterbox", "piper"], help="overrides project.narration.engine")
    ap.add_argument("--voice", help="ElevenLabs voice id (overrides project/.env)")
    ap.add_argument("--model", help=f"ElevenLabs model (default {DEFAULT_MODEL})")
    ap.add_argument("--reference", help="Chatterbox: reference audio in public/ (10–20 s of the voice to imitate)")
    ap.add_argument("--exaggeration", type=float, default=None, help="Chatterbox: expressiveness 0.25–1 (default 0.5)")
    ap.add_argument("--download", action="store_true", help="Chatterbox: authorizes downloading the models (~3 GB) the first time — only after the user agrees")
    ap.add_argument("--cfg", type=float, default=None, help="Chatterbox: pace/adherence 0.2–0.8 (default 0.5)")
    ap.add_argument("--language", default=None, help='ISO 639-1 code (default: project.json narration.language or "en")')
    a = ap.parse_args()

    root = project_root()
    env = read_env(root)
    project = read_project(root)
    glob = project.get("narration") or {}
    language = a.language or project_language(root)

    def config_for(c: dict) -> dict:
        """Engine/voice of the scene: --engine/--voice on the command line > scene narration > project narration."""
        n = c.get("narration") or {}
        engine = a.engine or n.get("engine") or glob.get("engine") or "elevenlabs"
        cfg = {"engine": engine}
        if engine in ("none", "own"):
            return cfg
        if engine == "elevenlabs":
            cfg["voice"] = a.voice or n.get("voice") or glob.get("voice") or env.get("ELEVENLABS_VOICE") or ""
            cfg["model"] = a.model or n.get("model") or glob.get("model") or DEFAULT_MODEL
            cfg["settings"] = n.get("settings") or glob.get("settings")
        elif engine == "piper":
            v = a.voice or n.get("voice") or glob.get("voice") or ""
            # the voice may be an ElevenLabs id from the project: only accept Piper-style names
            cfg["voice"] = v if PIPER_VOICE_RE.match(v) else piper_default_voice(language)
            cfg["speed"] = float(n.get("speed", glob.get("speed", 1.0)))
        else:
            cfg["reference"] = a.reference or n.get("reference") or glob.get("reference")
            cfg["exaggeration"] = a.exaggeration if a.exaggeration is not None else n.get("exaggeration", glob.get("exaggeration", 0.5))
            cfg["cfg"] = a.cfg if a.cfg is not None else n.get("cfg", glob.get("cfg", 0.5))
            cfg["language"] = language
        return cfg

    scenes = project.get("scenes", [])
    texts = [((c.get("narration") or {}).get("text") or "").strip() for c in scenes]
    pending = []
    skipped: list[str] = []
    for i, c in enumerate(scenes):
        if not texts[i] or (a.scenes and c["id"] not in a.scenes):
            continue
        cfg = config_for(c)
        if cfg["engine"] in ("none", "own"):
            skipped.append(c["id"])
            continue
        h = hash_of(texts[i], cfg)
        narr = c.get("narration") or {}
        f = narr.get("file")
        exists = bool(f) and (root / "public" / f).is_file()
        if a.force or narr.get("hash") != h or not exists:
            pending.append((i, h, cfg))

    total_chars = sum(len(texts[i]) for i, _, _ in pending)
    minutes = total_chars / 15 / 60
    if skipped:
        print(f"Own voice (not generated here — use transcribe.py --scene ID --audio FILE): {', '.join(skipped)}")
    if a.estimate or not pending:
        everything = sum(len(t) for t in texts)
        print(f"Scenes to generate: {len(pending)} of {sum(1 for t in texts if t)} with text")
        print(f"Characters: {total_chars} (whole project: {everything}) ≈ {minutes:.1f} min of speech")
        el = [(texts[i], cfg) for i, _, cfg in pending if cfg["engine"] == "elevenlabs"]
        if el:
            cred = sum(len(t) * CREDITS_PER_CHARACTER.get(cfg["model"], 1.0) for t, cfg in el)
            print(f"ElevenLabs: ≈ {cred:.0f} credits (Free plan: 10k/month, no commercial use; Starter: 30k/month)")
        pp = [texts[i] for i, _, cfg in pending if cfg["engine"] == "piper"]
        if pp:
            print(f"Piper (local, free, fast on CPU): {sum(len(t) for t in pp)} characters")
        cb = [texts[i] for i, _, cfg in pending if cfg["engine"] == "chatterbox"]
        if cb:
            print(f"Chatterbox (local, free): {sum(len(t) for t in cb)} characters — on CPU it takes ~3–6× the speech duration")
        if not pending and not a.estimate:
            print("Nothing changed — no narration to generate.")
        return

    key = env.get("ELEVENLABS_API_KEY", "")
    if any(cfg["engine"] == "elevenlabs" for _, _, cfg in pending):
        if not key:
            fail("ELEVENLABS_API_KEY not configured. Copy .env.example to .env and paste your key "
                 "(elevenlabs.io → Settings → API Keys). Or use --engine chatterbox (local, free).", 2)
        if any(cfg["engine"] == "elevenlabs" and not cfg["voice"] for _, _, cfg in pending):
            fail('missing voice id: set "narration.voice" in project.json or ELEVENLABS_VOICE in .env', 2)

    folder = root / "public" / "narration"
    folder.mkdir(parents=True, exist_ok=True)
    generated: dict[str, dict] = {}
    failures = 0
    for i, h, cfg in pending:
        c = scenes[i]
        text = texts[i]
        print(f"> {c['id']}: {len(text)} characters", flush=True)
        base = safe_name(c["id"])
        try:
            if cfg["engine"] == "elevenlabs":
                previous = next((texts[j] for j in range(i - 1, -1, -1) if texts[j]), None)
                following = next((texts[j] for j in range(i + 1, len(texts)) if texts[j]), None)
                audio, words = elevenlabs(key, cfg["voice"], cfg["model"], text, previous, following, cfg.get("settings"))
                destination = folder / f"{base}.mp3"
                tmp = destination.with_suffix(".partial.mp3")
                tmp.write_bytes(audio)
                os.replace(tmp, destination)
            elif cfg["engine"] == "piper":
                destination = folder / f"{base}.wav"
                tmp = destination.with_name(destination.stem + ".partial.wav")
                words = piper(text, tmp, cfg["voice"], cfg["speed"], a.download)
                os.replace(tmp, destination)
            else:
                destination = folder / f"{base}.wav"
                tmp = destination.with_name(destination.stem + ".partial.wav")
                ref = public_path(root, cfg["reference"]) if cfg.get("reference") else None
                chatterbox(text, tmp, ref, float(cfg["exaggeration"]), float(cfg["cfg"]), cfg["language"], a.download)
                os.replace(tmp, destination)
                from transcribe import align_text, transcribe
                words = align_text(transcribe(destination, language, download=a.download)["words"], text)
        except PendingDownload as e:
            ask_authorization([e])
        except APIError as e:
            print(f"  ERROR: {e}")
            failures += 1
            if "401" in str(e):
                break
            continue
        except ImportError as e:
            which = "Piper" if cfg["engine"] == "piper" else "Chatterbox"
            fail(f"{which} not installed ({e}). Alternatives in docs/alternatives.md (Narration): ElevenLabs, Chatterbox, "
                 "Piper or your own voice — install only with the user's authorization.", 2)
        dur = media_duration(destination)
        # removes old files with another extension
        for old in folder.glob(f"{base}.*"):
            if old != destination and old.suffix in (".mp3", ".wav", ".m4a"):
                old.unlink()
        generated[c["id"]] = {"file": f"narration/{destination.name}", "duration": round(dur, 3), "words": words, "hash": h, "generatedText": text, "_text": text}
        # what came from the command line is saved on the scene (otherwise the next run would go back to the project default)
        for cli_key, value in (("engine", a.engine), ("voice", a.voice), ("model", a.model), ("reference", a.reference),
                               ("exaggeration", a.exaggeration), ("cfg", a.cfg)):
            if value is not None:
                generated[c["id"]][cli_key] = value
        print(f"  ok: {dur:.1f}s, {len(words)} words", flush=True)

    if generated:
        project = read_project(root)  # re-read: it may have been edited while generating
        for c in project.get("scenes", []):
            g = generated.get(c.get("id"))
            if not g:
                continue
            narr = c.setdefault("narration", {})
            if (narr.get("text") or "").strip() != g["_text"]:
                print(f"  ⚠ {c['id']}: the text changed during generation — run again for this scene")
                continue
            narr.update({k: v for k, v in g.items() if not k.startswith("_")})
        save_project(root, project)
    print(f"Generated: {len(generated)}  Failures: {failures}")
    if failures:
        sys.exit(1)


if __name__ == "__main__":
    require_ffmpeg()
    main()
