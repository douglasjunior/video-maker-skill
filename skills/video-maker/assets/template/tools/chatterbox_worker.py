#!/usr/bin/env python3
"""Optional Chatterbox TTS worker (Resemble AI, MIT), spawned by tools/generate_narration.ts.

Needs Python 3.9+ with `pip install chatterbox-tts` (PyTorch). Not meant to be run by hand.

Protocol: one JSON job per line on stdin, one JSON answer per line on stdout (logs go to stderr).
  job:    {"sentences": [...], "out": "file.wav", "reference": "ref.wav" | null,
           "exaggeration": 0.5, "cfg": 0.5, "language": "en"}
  answer: {"ok": true} | {"ok": false, "error": "...", "kind": "import" | "pending" | "error"}
The model is loaded once and reused for every job. Without --download, HF_HUB_OFFLINE=1 is set by the
caller: nothing is downloaded, only what is already in the HuggingFace cache is used.
"""
from __future__ import annotations

import json
import sys

_MODEL = None


def answer(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def load(download: bool):
    global _MODEL
    if _MODEL is not None:
        return _MODEL
    import torch  # type: ignore
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS  # type: ignore

    dev = "cuda" if torch.cuda.is_available() else ("mps" if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available() else "cpu")
    print(f"  loading Chatterbox Multilingual ({dev})…", file=sys.stderr, flush=True)
    try:
        _MODEL = ChatterboxMultilingualTTS.from_pretrained(device=dev)
    except Exception as e:  # noqa: BLE001
        if not download and ("offline" in str(e).lower() or "cache" in str(e).lower() or "find" in str(e).lower()):
            raise LookupError("models not downloaded") from None
        raise
    return _MODEL


def generate(job: dict, download: bool) -> None:
    import torch  # type: ignore
    import torchaudio  # type: ignore

    m = load(download)
    exaggeration = float(job.get("exaggeration", 0.5))
    if job.get("reference"):
        # prepares the reference voice once (generate() would redo it for every sentence)
        m.prepare_conditionals(str(job["reference"]), exaggeration=exaggeration)
    chunks = []
    pause = torch.zeros(1, int(m.sr * 0.28))
    for s in job["sentences"]:
        wav = m.generate(s, language_id=job.get("language", "en"), exaggeration=exaggeration, cfg_weight=float(job.get("cfg", 0.5)))
        chunks.append(wav.cpu())
        chunks.append(pause)
    torchaudio.save(str(job["out"]), torch.cat(chunks[:-1], dim=1), m.sr)


def main() -> None:
    download = "--download" in sys.argv[1:]
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            generate(json.loads(line), download)
            answer({"ok": True})
        except ImportError as e:
            answer({"ok": False, "kind": "import", "error": str(e)})
        except LookupError as e:
            answer({"ok": False, "kind": "pending", "error": str(e)})
        except Exception as e:  # noqa: BLE001
            answer({"ok": False, "kind": "error", "error": (str(e).splitlines() or [type(e).__name__])[0][:500]})


if __name__ == "__main__":
    main()
