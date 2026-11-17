#!/usr/bin/env python3
"""Talking-head video: cuts pauses and mistakes, picks the good take when you repeat a sentence.

What it does, for each clip:
  1. Transcribes with the timing of each word (uses analysis/transcripts/<clip>.json if it already exists).
  2. Finds repeated sentences (text similarity between nearby sentences and restarts within a sentence)
     and keeps the LAST one (default) or the BEST one (--shot best: Whisper confidence, no hesitation).
  3. Removes hesitation sounds ("uh", "um", "er"); with --fillers also removes loose filler words
     ("like", "basically"…; per language, see FILLERS).
  4. Removes pauses longer than --limit seconds, leaving --pad (≈0.15 s) on each side.
     The edges are adjusted with ffmpeg's silencedetect (more precise than Whisper).
  5. Writes the shots to project.json (~30 s scenes, "free" mode), with the captions already on the new timing.
  6. Report of what was removed in analysis/cuts_<clip>.json.

The language (hesitation and filler lists, transcription) comes from --language, default
project.json narration.language or "en".

Usage:
  python tools/cut_speech.py clips/IMG_0042.mp4
  python tools/cut_speech.py clips/A.mp4 clips/B.mp4 --limit 0.5 --shot best --fillers --replace
  python tools/cut_speech.py clips/A.mp4 --dry-run        # only shows what it would do
"""
from __future__ import annotations

import argparse
import difflib
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (fail, media_duration, mmss, normalize, project_language, project_root, read_json,  # noqa: E402
                    read_project, require_ffmpeg, require_inside, run, safe_name, save_json, save_project, setup_console)

# Hesitation sounds, always removed. Compared after normalize() (lowercase, no accents).
HESITATIONS = {
    "en": {"uh", "uhh", "um", "umm", "uhm", "er", "erm", "ah", "ahh", "hm", "hmm", "mm", "mmm", "eh"},
    "pt": {"ahn", "ah", "an", "hum", "hm", "hmm", "uh", "uhm", "eh", "ehh", "ee", "ehm", "aa", "aaa", "ãh", "ã"},
}
# Words that count as hesitation only when they trail off ("é..." in Portuguese).
TRAILING_HESITATIONS = {
    "en": set(),
    "pt": {"e", "ee"},
}
# Filler words (--fillers): only when loose (pause on both sides) or trailing off with an ellipsis.
FILLERS = {
    "en": {"like", "basically", "literally", "actually"},
    "pt": {"tipo", "ne", "sabe"},
}


def for_language(table: dict[str, set[str]], language: str) -> set[str]:
    return table.get((language or "").lower(), table["en"])


def sentences_of(words: list[dict]) -> list[list[int]]:
    """Groups word indices into sentences (final punctuation or pause > 0.7 s)."""
    sentences: list[list[int]] = []
    current: list[int] = []
    for k, w in enumerate(words):
        current.append(k)
        nxt = words[k + 1] if k + 1 < len(words) else None
        if re.search(r"[.!?…]$", w["t"]) or (nxt and nxt["s"] - w["e"] > 0.7):
            sentences.append(current)
            current = []
    if current:
        sentences.append(current)
    return sentences


def tokens(words: list[dict], idx: list[int]) -> list[str]:
    return [t for t in (normalize(words[k]["t"]) for k in idx) if t]


def similar(a: list[str], b: list[str], threshold: float) -> bool:
    if not a or not b:
        return False
    if difflib.SequenceMatcher(a=a, b=b, autojunk=False).ratio() >= threshold:
        return True
    # restart: a is the beginning of b ("so I grabbed the" → "so I grabbed the battery and…")
    n = 0
    while n < min(len(a), len(b)) and a[n] == b[n]:
        n += 1
    return n >= 3 and n / len(a) >= 0.6


def take_score(words: list[dict], idx: list[int], longest: int, hesitations: set[str]) -> float:
    ps = [words[k].get("p", 0.9) for k in idx]
    conf = sum(ps) / len(ps) if ps else 0
    hes = sum(1 for k in idx if normalize(words[k]["t"]) in hesitations or words[k]["t"].endswith("..."))
    complete = bool(re.search(r"[.!?]$", words[idx[-1]]["t"])) and len(idx) >= 0.7 * longest
    return conf - 0.15 * hes + (0.3 if complete else 0)


def internal_restarts(words: list[dict], idx: list[int]) -> set[int]:
    """Within a sentence: 'I connected the I connected the wire' → removes the 1st attempt."""
    remove: set[int] = set()
    tk = [normalize(words[k]["t"]) for k in idx]
    n = 3
    i = 0
    while i < len(tk):
        found = False
        for j in range(i + n, min(len(tk) - n + 1, i + 13)):
            if tk[i:i + n] == tk[j:j + n]:
                remove.update(idx[i:j])
                i = j
                found = True
                break
        if not found:
            i += 1
    return remove


def silences(clip: Path, noise_db: float = -32, minimum: float = 0.2) -> list[tuple[float, float]]:
    ff, _ = require_ffmpeg()
    r = run([ff, "-hide_banner", "-nostdin", "-i", str(clip), "-vn", "-af", f"silencedetect=noise={noise_db}dB:d={minimum}", "-f", "null", "-"],
            check=False)
    out, start = [], None
    for line in (r.stderr or "").splitlines():
        m = re.search(r"silence_start: (-?[0-9.]+)", line)
        if m:
            start = max(0.0, float(m.group(1)))
        m = re.search(r"silence_end: ([0-9.]+)", line)
        if m and start is not None:
            out.append((start, float(m.group(1))))
            start = None
    return out


def adjust_end_edge(t: float, sil: list[tuple[float, float]]) -> float:
    for a, b in sil:
        if t - 0.25 <= a <= t + 0.4:
            return a
    return t


def adjust_start_edge(t: float, sil: list[tuple[float, float]]) -> float:
    for a, b in sil:
        if t - 0.4 <= b <= t + 0.25:
            return b
    return t


def process(root: Path, clip_rel: str, a: argparse.Namespace) -> tuple[list[dict], dict]:
    clip = require_inside(root / "public" / clip_rel, root / "public", "clip")
    if not clip.is_file():
        fail(f"clip does not exist: public/{clip_rel}")
    hesitations = for_language(HESITATIONS, a.language)
    trailing = for_language(TRAILING_HESITATIONS, a.language)
    fillers = for_language(FILLERS, a.language)
    tr_file = root / "analysis" / "transcripts" / f"{clip.stem}.json"
    tr = read_json(tr_file, {})
    if not tr.get("words"):
        from transcribe import transcribe
        print(f"  transcribing {clip_rel}…", flush=True)
        tr = transcribe(clip, a.language, a.model, a.engine, verbatim=True, download=a.download)
        save_json(tr_file, tr)
    words = [dict(w) for w in tr["words"]]
    dur = media_duration(clip)
    removed: dict[int, str] = {}

    # 1) repeated takes between nearby sentences
    sentences = sentences_of(words)
    group = list(range(len(sentences)))

    def group_root(x: int) -> int:
        while group[x] != x:
            group[x] = group[group[x]]
            x = group[x]
        return x

    tks = [tokens(words, s) for s in sentences]
    for i in range(len(sentences)):
        for j in range(i + 1, min(len(sentences), i + 5)):
            if words[sentences[j][0]]["s"] - words[sentences[i][-1]]["e"] > 25:
                break
            if similar(tks[i], tks[j], a.similarity):
                group[group_root(i)] = group_root(j)
    groups: dict[int, list[int]] = {}
    for i in range(len(sentences)):
        groups.setdefault(group_root(i), []).append(i)
    repeated = []
    for members in groups.values():
        if len(members) < 2:
            continue
        members.sort()
        if a.shot == "best":
            longest = max(len(sentences[m]) for m in members)
            scores = [(take_score(words, sentences[m], longest, hesitations), m) for m in members]
            keep = max(scores, key=lambda x: (round(x[0], 3), x[1]))[1]
        else:
            keep = members[-1]
        for m in members:
            if m != keep:
                for k in sentences[m]:
                    removed[k] = f"repeated take (kept the one at {mmss(words[sentences[keep][0]]['s'])})"
        repeated.append({
            "kept": {"t": mmss(words[sentences[keep][0]]["s"]), "text": " ".join(words[k]["t"] for k in sentences[keep])},
            "removed": [{"t": mmss(words[sentences[m][0]]["s"]), "text": " ".join(words[k]["t"] for k in sentences[m])} for m in members if m != keep],
        })

    # 2) restarts within the same sentence
    for s in sentences:
        alive = [k for k in s if k not in removed]
        for k in internal_restarts(words, alive):
            removed[k] = "restart within the sentence"

    # 3) hesitations and filler words
    for k, w in enumerate(words):
        if k in removed:
            continue
        n = normalize(w["t"])
        prev = words[k - 1] if k > 0 else None
        nxt = words[k + 1] if k + 1 < len(words) else None
        loose = (not prev or w["s"] - prev["e"] > 0.25) and (not nxt or nxt["s"] - w["e"] > 0.25)
        if n in hesitations or (n in trailing and w["t"].endswith(("...", "…"))):
            removed[k] = "hesitation"
        elif a.fillers and n in fillers and (loose or w["t"].endswith(("...", "…"))):
            removed[k] = "filler word"

    # 4) continuous runs of kept words, cutting long pauses
    sil = silences(clip, a.noise)
    kept = [k for k in range(len(words)) if k not in removed]
    if not kept:
        fail(f"{clip_rel}: nothing left after the cuts — check the transcript")
    blocks: list[list[int]] = [[kept[0]]]
    for k_prev, k in zip(kept, kept[1:]):
        pause = words[k]["s"] - words[k_prev]["e"]
        if k != k_prev + 1 or pause > a.limit:
            blocks.append([k])
        else:
            blocks[-1].append(k)
    segs = []
    for b in blocks:
        start = adjust_start_edge(words[b[0]]["s"], sil) - a.pad
        end = adjust_end_edge(words[b[-1]]["e"], sil) + a.pad
        segs.append([max(0.0, start), min(dur, end), b])
    for s1, s2 in zip(segs, segs[1:]):  # no overlap between segments
        if s1[1] > s2[0]:
            mid = (words[s1[2][-1]]["e"] + words[s2[2][0]]["s"]) / 2
            s1[1] = max(s1[0] + 0.05, min(s1[1], mid))
            s2[0] = max(s1[1], s2[0])
    # merge continuous segments (the cut between them would remove nothing)
    merged: list[list] = []
    for s in segs:
        if merged and s[0] - merged[-1][1] < 0.04:
            merged[-1][1] = s[1]
            merged[-1][2] = merged[-1][2] + s[2]
        else:
            merged.append(s)

    # 5) scenes of ~max_scene seconds, breaking at the end of a sentence
    scenes: list[dict] = []
    prefix = a.prefix or safe_name(clip.stem).lower()
    current = None
    for s in merged:
        start, end, idx = s
        if current is None or (current["_dur"] >= a.max_scene and current["_sentence_end"]):
            current = {"id": f"{prefix}-{len(scenes) + 1}", "name": "", "mode": "free", "shots": [], "captions": [], "_dur": 0.0, "_sentence_end": False}
            scenes.append(current)
        o = current["_dur"]
        current["shots"].append({"clip": clip_rel, "start": round(start, 3), "end": round(end, 3), "volume": 1})
        for k in idx:
            w = words[k]
            current["captions"].append({"t": w["t"], "s": round(o + w["s"] - start, 3), "e": round(o + min(w["e"], end) - start, 3)})
        current["_dur"] += end - start
        current["_sentence_end"] = bool(re.search(r"[.!?…]$", words[idx[-1]]["t"]))
    for c in scenes:
        first = " ".join(w["t"] for w in c["captions"][:6]).rstrip(",.;:")
        c["name"] = f"Speech: {first}…"
        c.pop("_dur")
        c.pop("_sentence_end")

    new_total = sum(s[1] - s[0] for s in merged)
    report = {
        "clip": clip_rel,
        "original_duration": round(dur, 2),
        "final_duration": round(new_total, 2),
        "savings": round(dur - new_total, 2),
        "segments": len(merged),
        "repeated_takes": repeated,
        "removed_words": [{"t": mmss(words[k]["s"]), "word": words[k]["t"], "reason": m} for k, m in sorted(removed.items())],
        "parameters": {"limit": a.limit, "pad": a.pad, "shot": a.shot, "fillers": a.fillers, "language": a.language},
    }
    return scenes, report


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("clips", nargs="+", help="project clips, e.g. clips/IMG_0042.mp4")
    ap.add_argument("--limit", type=float, default=0.5, help="pauses longer than this (s) are cut. Default 0.5")
    ap.add_argument("--pad", type=float, default=0.15, help="breathing room left before/after speech (s)")
    ap.add_argument("--shot", choices=["last", "best"], default="last", help="which take to keep when a sentence is repeated")
    ap.add_argument("--similarity", type=float, default=0.6, help="0..1: how similar two sentences must be to count as a repetition")
    ap.add_argument("--fillers", action="store_true", help="also removes loose filler words (en: 'like', 'basically'…; pt: 'tipo', 'né'…)")
    ap.add_argument("--noise", type=float, default=-32, help="level (dB) below which it is silence. Noisy room: -28")
    ap.add_argument("--max-scene", type=float, default=30, help="target duration of each generated scene (s)")
    ap.add_argument("--prefix", help="prefix for the scene ids (default: clip name)")
    ap.add_argument("--replace", action="store_true", help="deletes the project's current scenes before inserting")
    ap.add_argument("--dry-run", action="store_true", help="only shows the report, does not touch project.json")
    ap.add_argument("--language", default=None, help='ISO 639-1 code (default: project.json narration.language or "en")')
    ap.add_argument("--model")
    ap.add_argument("--engine", default="auto")
    ap.add_argument("--download", action="store_true", help="authorizes downloading the transcription model the first time — only after the user agrees")
    a = ap.parse_args()

    root = project_root()
    a.language = a.language or project_language(root)
    all_scenes: list[dict] = []
    for c in a.clips:
        rel = c.replace("\\", "/").removeprefix("public/")
        if "/" not in rel:
            rel = f"clips/{rel}"
        print(f"> {rel}", flush=True)
        scenes, rep = process(root, rel, a)
        save_json(root / "analysis" / f"cuts_{Path(rel).stem}.json", rep)
        print(f"  {mmss(rep['original_duration'])} → {mmss(rep['final_duration'])} (−{rep['savings']:.1f}s), {rep['segments']} segments, "
              f"{len(rep['repeated_takes'])} repeated sentence(s), {len(rep['removed_words'])} word(s) removed")
        for r in rep["repeated_takes"]:
            for x in r["removed"]:
                print(f"    − [{x['t']}] {x['text']}")
            print(f"    ✓ [{r['kept']['t']}] {r['kept']['text']}")
        all_scenes.extend(scenes)
    if a.dry_run:
        print("(dry run: project.json was not changed)")
        return
    project = read_project(root)  # re-read now: it may have changed while processing
    ids = {c["id"] for c in project.get("scenes", [])} if not a.replace else set()
    for c in all_scenes:
        base, n = c["id"], 2
        while c["id"] in ids:
            c["id"] = f"{base}-{n}"
            n += 1
        ids.add(c["id"])
    project["scenes"] = (all_scenes if a.replace else project.get("scenes", []) + all_scenes)
    save_project(root, project)
    print(f"{len(all_scenes)} scene(s) written to project.json. Run: python tools/timeline.py")


if __name__ == "__main__":
    main()
