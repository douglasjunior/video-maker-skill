#!/usr/bin/env python3
"""Transcribes speech with the timing of each word (faster-whisper + VAD).

Usage:
  # (a) narration you recorded separately, attached to a project scene:
  python tools/transcribe.py --scene assembly --audio "C:/Users/me/Recordings/assembly.m4a"
  # (b) talking-head video (me on camera) — writes analysis/transcripts/<clip>.json for cut_speech.py:
  python tools/transcribe.py --clip clips/IMG_0042.mp4
  # any file:
  python tools/transcribe.py file.wav --output output.json

Engines:
  faster-whisper (default)  pip install faster-whisper   — model from HuggingFace (downloaded only with --download)
  sherpa                    pip install sherpa-onnx      — alternative when the network blocks HuggingFace
                                                          (models downloaded from GitHub)
Both use multilingual Whisper models, so any language Whisper supports works (--language, default:
project.json narration.language or "en").
Default model: large-v3-turbo (best cost/benefit; on a weak CPU, --model small is ~4× faster).
The first time, the model is only downloaded with --download, after the user authorizes it (without it: exit code 3 and what is missing).
"""
from __future__ import annotations

import argparse
import array
import difflib
import json
import os
import sys
import tarfile
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (DEFAULT_LANGUAGE, PendingDownload, ask_authorization, fail, find_scene, hash_of,  # noqa: E402
                    media_duration, normalize, project_language, project_root, read_project, require_ffmpeg,
                    require_inside, run, safe_name, save_json, save_project, setup_console)

MODELS_DIR = Path(os.environ.get("VIDEO_MAKER_MODELS") or (Path.home() / ".cache" / "video-maker" / "models"))
SHERPA_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
# Prompt that nudges Whisper to keep hesitations (verbatim mode, used for talking-head videos).
VERBATIM_PROMPTS = {
    "en": "Verbatim transcription, keeping hesitations and repetitions: uh, um, er..., hmm, so, like.",
    "pt": "Transcrição literal, mantendo hesitações e repetições: ahn, é..., hum, então, tipo.",
}


def verbatim_prompt(language: str) -> str:
    return VERBATIM_PROMPTS.get((language or "").lower(), VERBATIM_PROMPTS["en"])


# ------------------------------------------------------------------ audio

def read_pcm16k(path: Path) -> "array.array":
    ff, _ = require_ffmpeg()
    r = run([ff, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path), "-vn", "-ac", "1", "-ar", "16000",
             "-f", "s16le", "-"], capture_output=True, text=False, encoding=None, errors=None)
    a = array.array("h")
    a.frombytes(r.stdout)
    if sys.byteorder != "little":
        a.byteswap()
    return a


# ------------------------------------------------------------------ engines

WHISPER_SIZE = {"tiny": "75 MB", "base": "145 MB", "small": "480 MB", "medium": "1.5 GB", "large-v3": "3 GB",
                "large-v3-turbo": "1.6 GB", "turbo": "1.6 GB"}


def _faster_whisper(path: Path, language: str, model: str | None, verbatim: bool, download: bool) -> dict:
    from faster_whisper import WhisperModel  # type: ignore

    device, compute = "cpu", "int8"
    try:
        import ctranslate2  # type: ignore
        if ctranslate2.get_cuda_device_count() > 0:
            device, compute = "cuda", "float16"
    except Exception:  # noqa: BLE001
        pass
    name = model or "large-v3-turbo"  # best cost/benefit today; on a weak CPU use --model small
    print(f"  faster-whisper {name} ({device})…", file=sys.stderr, flush=True)
    try:
        # local_files_only: never downloads without authorization
        m = WhisperModel(name, device=device, compute_type=compute, local_files_only=not download)
    except Exception as e:  # noqa: BLE001
        if not download and ("local" in str(e).lower() or "cache" in str(e).lower() or "find" in str(e).lower() or "snapshot" in str(e).lower()):
            raise PendingDownload(f"Whisper model {name} (faster-whisper, MIT)", WHISPER_SIZE.get(name, "~1 GB"),
                                  "huggingface.co (Systran)", "HuggingFace cache (~/.cache/huggingface)") from None
        raise
    segs, info = m.transcribe(
        str(path), language=language, word_timestamps=True, vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 300}, beam_size=5,
        condition_on_previous_text=False, initial_prompt=verbatim_prompt(language) if verbatim else None,
    )
    out = []
    for s in segs:
        words = [{"t": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3), "p": round(w.probability, 3)}
                 for w in (s.words or []) if w.word.strip()]
        out.append({"s": round(s.start, 3), "e": round(s.end, 3), "text": s.text.strip(), "words": words})
    return {"engine": "faster-whisper", "model": name, "language": info.language, "segments": out}


def _download_sherpa(name: str, download: bool) -> Path:
    destination = MODELS_DIR / name
    if destination.is_dir() and any(destination.glob("*tokens.txt")):
        return destination
    if not download:
        raise PendingDownload(f"model {name} (sherpa-onnx, Apache 2.0)", "200 MB–600 MB", "github.com/k2-fsa/sherpa-onnx (releases)", str(MODELS_DIR))
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    archive = MODELS_DIR / f"{name}.tar.bz2"
    print(f"  downloading {name} (first time only)…", file=sys.stderr, flush=True)
    urllib.request.urlretrieve(SHERPA_URL + f"{name}.tar.bz2", archive)
    with tarfile.open(archive, "r:bz2") as t:
        base = MODELS_DIR.resolve()
        for m in t.getmembers():  # safe extraction: nothing outside the folder
            if not str((base / m.name).resolve()).startswith(str(base)) or m.issym() or m.islnk():
                raise RuntimeError(f"suspicious file in the archive: {m.name}")
        t.extractall(MODELS_DIR)
    archive.unlink()
    return destination


def _sherpa(path: Path, language: str, model: str | None, download: bool) -> dict:
    import sherpa_onnx  # type: ignore

    # sherpa-onnx-whisper-<size> are the multilingual Whisper models: the language code is passed through.
    size = model or "turbo"
    folder = _download_sherpa(f"sherpa-onnx-whisper-{size}", download)
    enc = next(folder.glob("*encoder.int8.onnx"), None) or next(folder.glob("*encoder.onnx"))
    dec = next(folder.glob("*decoder.int8.onnx"), None) or next(folder.glob("*decoder.onnx"))
    tok = next(folder.glob("*tokens.txt"))
    vad_file = MODELS_DIR / "silero_vad.onnx"
    if not vad_file.is_file():
        if not download:
            raise PendingDownload("model silero_vad.onnx (MIT)", "2 MB", "github.com/k2-fsa/sherpa-onnx (releases)", str(MODELS_DIR))
        urllib.request.urlretrieve(SHERPA_URL + "silero_vad.onnx", vad_file)
    print(f"  sherpa-onnx whisper-{size} (cpu)…", file=sys.stderr, flush=True)
    rec = sherpa_onnx.OfflineRecognizer.from_whisper(
        encoder=str(enc), decoder=str(dec), tokens=str(tok), language=language, task="transcribe",
        num_threads=max(1, (os.cpu_count() or 2)), enable_token_timestamps=True)
    pcm = read_pcm16k(path)
    samples = [x / 32768.0 for x in pcm]
    cfg = sherpa_onnx.VadModelConfig()
    cfg.silero_vad.model = str(vad_file)
    cfg.silero_vad.min_silence_duration = 0.3
    cfg.silero_vad.min_speech_duration = 0.2
    cfg.silero_vad.max_speech_duration = 20
    cfg.sample_rate = 16000
    vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=600)
    window = cfg.silero_vad.window_size
    chunks = []
    for i in range(0, len(samples), window):
        vad.accept_waveform(samples[i:i + window])
        while not vad.empty():
            chunks.append((vad.front.start, list(vad.front.samples)))
            vad.pop()
    vad.flush()
    while not vad.empty():
        chunks.append((vad.front.start, list(vad.front.samples)))
        vad.pop()
    segs = []
    for start_sample, sam in chunks:
        t0 = start_sample / 16000
        dur = len(sam) / 16000
        st = rec.create_stream()
        st.accept_waveform(16000, sam)
        rec.decode_stream(st)
        r = st.result
        words = _tokens_to_words(list(r.tokens), list(r.timestamps or []), dur)
        for w in words:
            w["s"] = round(w["s"] + t0, 3)
            w["e"] = round(w["e"] + t0, 3)
        if words:
            segs.append({"s": words[0]["s"], "e": words[-1]["e"], "text": r.text.strip(), "words": words})
    return {"engine": "sherpa-onnx", "model": f"whisper-{size}", "language": language, "segments": segs}


def _tokens_to_words(tokens: list[str], times: list[float], dur: float) -> list[dict]:
    """BPE tokens (leading space = new word) → words with start/end.

    If the model returns no per-token times, splits the speech chunk (already cut by the VAD)
    proportionally to each word's length — ~0.2 s accuracy, good enough for captions.
    """
    has_time = len(times) == len(tokens) and len(tokens) > 0
    words: list[dict] = []
    for n, tk in enumerate(tokens):
        if not tk or tk.startswith("<|"):
            continue
        t = float(times[n]) if has_time else 0.0
        if tk.startswith(" ") or not words:
            words.append({"t": tk.strip(), "s": t, "e": t})
        else:
            words[-1]["t"] += tk
    words = [w for w in words if w["t"]]
    if not words:
        return []
    if not has_time:
        weights = [len(w["t"]) + 2 for w in words]
        tot = sum(weights)
        acc = 0.0
        for w, wt in zip(words, weights):
            w["s"] = acc
            acc += dur * wt / tot
            w["e"] = acc - 0.02
    else:
        for k, w in enumerate(words):
            nxt = words[k + 1]["s"] if k + 1 < len(words) else dur
            w["e"] = max(w["s"] + 0.08, min(nxt - 0.02, w["s"] + 0.12 + 0.07 * len(w["t"])))
    for w in words:
        w["p"] = 0.9 if has_time else 0.7
    return words


def transcribe(path: Path, language: str = DEFAULT_LANGUAGE, model: str | None = None, engine: str = "auto",
               verbatim: bool = False, download: bool = False) -> dict:
    errors = []
    pending: list[PendingDownload] = []
    engines = [engine] if engine != "auto" else ["faster-whisper", "sherpa"]
    for m in engines:
        try:
            r = (_faster_whisper(path, language, model, verbatim, download) if m == "faster-whisper"
                 else _sherpa(path, language, model if model in (None, "tiny", "base", "small", "medium", "turbo") else None, download))
            r["file"] = path.name
            r["duration"] = round(media_duration(path), 3)
            r["words"] = [w for s in r["segments"] for w in s["words"]]
            return r
        except PendingDownload as e:
            pending.append(e)
            errors.append(f"{m}: the model needs to be downloaded")
            if engine == "auto" and m == "faster-whisper":
                break  # don't fall back to the other engine just because authorization is missing: ask first
        except ImportError:
            errors.append(f"{m}: not installed (pip install {'faster-whisper' if m == 'faster-whisper' else 'sherpa-onnx'})")
        except Exception as e:  # noqa: BLE001
            errors.append(f"{m}: {str(e).splitlines()[0][:300] if str(e) else type(e).__name__}")
            print(f"  {errors[-1]}" + (" — trying the next engine" if m != engines[-1] else ""), file=sys.stderr, flush=True)
    if pending:
        ask_authorization(pending)
    fail("could not transcribe.\n  " + "\n  ".join(errors) + "\n  Alternatives: docs/alternatives.md (Transcription) — install only with the user's authorization.")


# ------------------------------------------------------------------ alignment with the script

def align_text(asr: list[dict], text: str) -> list[dict]:
    """Gives each word of the SCRIPT the timing of the matching recognized word.

    Captions use the script's spelling (recognition can get names/numbers wrong); words with no
    match get a time interpolated from their neighbors, proportional to their length.
    """
    target = text.split()
    if not target:
        return []
    if not asr:
        return []
    na = [normalize(w["t"]) for w in asr]
    nt = [normalize(w) for w in target]
    times: list[tuple[float, float] | None] = [None] * len(target)
    sm = difflib.SequenceMatcher(a=nt, b=na, autojunk=False)
    for block in sm.get_matching_blocks():
        for k in range(block.size):
            w = asr[block.b + k]
            times[block.a + k] = (w["s"], w["e"])
    # unmatched runs: split the interval between the previous and the next neighbor
    i = 0
    n = len(target)
    while i < n:
        if times[i] is not None:
            i += 1
            continue
        j = i
        while j < n and times[j] is None:
            j += 1
        start = times[i - 1][1] if i > 0 else (asr[0]["s"])
        end = times[j][0] if j < n else asr[-1]["e"]
        if end <= start:
            end = start + 0.15 * (j - i)
        weights = [max(1, len(target[k])) for k in range(i, j)]
        tot = sum(weights)
        acc = start
        for k, wt in zip(range(i, j), weights):
            d = (end - start) * wt / tot
            times[k] = (acc, acc + d)
            acc += d
        i = j
    return [{"t": w, "s": round(t[0], 3), "e": round(t[1], 3)} for w, t in zip(target, times)]  # type: ignore[index]


# ------------------------------------------------------------------ CLI

def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", nargs="?", help="audio or video to transcribe")
    ap.add_argument("--output", help="output .json file")
    ap.add_argument("--clip", help="project clip (e.g. clips/IMG_0042.mp4) → analysis/transcripts/")
    ap.add_argument("--scene", help="id of the scene that receives the recorded narration (use with --audio)")
    ap.add_argument("--audio", help="narration file you recorded yourself")
    ap.add_argument("--language", default=None, help='ISO 639-1 code (default: project.json narration.language or "en")')
    ap.add_argument("--model", help="tiny, base, small, medium, large-v3, large-v3-turbo (sherpa: base, small, turbo…)")
    ap.add_argument("--engine", default="auto", choices=["auto", "faster-whisper", "sherpa"])
    ap.add_argument("--verbatim", action="store_true", help="keeps hesitations (used for talking-head videos)")
    ap.add_argument("--download", action="store_true", help="authorizes downloading the model the first time — only after the user agrees")
    args = ap.parse_args()
    language = args.language or project_language()

    if args.scene:
        if not args.audio:
            fail("--scene needs --audio with your narration file")
        root = project_root()
        source = Path(args.audio).expanduser().resolve()
        if not source.is_file():
            fail(f"audio not found: {source}")
        destination = root / "public" / "narration" / f"{safe_name(args.scene)}.wav"
        destination.parent.mkdir(parents=True, exist_ok=True)
        ff, _ = require_ffmpeg()
        # normalizes loudness (EBU R128) and converts to 48 kHz mono WAV
        run([ff, "-hide_banner", "-loglevel", "error", "-y", "-nostdin", "-i", str(source), "-vn",
             "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "1", str(destination)])
        r = transcribe(destination, language, args.model, args.engine, download=args.download)
        project = read_project(root)  # re-read now: the project may have changed during the transcription
        scene = find_scene(project, args.scene)
        narr = scene.setdefault("narration", {})
        text = (narr.get("text") or "").strip()
        words = align_text(r["words"], text) if text else [{"t": w["t"], "s": w["s"], "e": w["e"]} for w in r["words"]]
        if not text:
            narr["text"] = " ".join(w["t"] for w in r["words"])
        narr["generatedText"] = narr["text"].strip()
        narr.update({"engine": "own", "file": f"narration/{destination.name}", "duration": r["duration"], "words": words,
                     "hash": "own:" + hash_of(destination.stat().st_size, int(destination.stat().st_mtime))})
        save_project(root, project)
        print(f"Narration for scene {args.scene}: {r['duration']:.1f}s, {len(words)} words → public/narration/{destination.name}")
        return

    if args.clip:
        root = project_root()
        clip = require_inside(root / "public" / args.clip, root / "public", "clip")
        r = transcribe(clip, language, args.model, args.engine, verbatim=True, download=args.download)
        output = root / "analysis" / "transcripts" / f"{clip.stem}.json"
        save_json(output, r)
        print(f"{len(r['words'])} words, {len(r['segments'])} segments → {output.relative_to(root).as_posix()}")
        for s in r["segments"][:200]:
            print(f"  [{s['s']:7.2f}–{s['e']:7.2f}] {s['text']}")
        return

    if not args.file:
        ap.print_help()
        return
    path = Path(args.file).resolve()
    r = transcribe(path, language, args.model, args.engine, args.verbatim, download=args.download)
    if args.output:
        save_json(Path(args.output), r)
        print(f"{len(r['words'])} words → {args.output}")
    else:
        print(json.dumps(r, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
