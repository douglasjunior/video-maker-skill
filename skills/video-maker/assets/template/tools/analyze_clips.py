#!/usr/bin/env python3
"""Lets Claude "watch" the clips: thumbnails, contact sheets, motion curve.

Writes to analysis/:
  thumbnails/<clip>/m_001.jpg …    ~40 per clip (with the time written on the image)
  sheets/<clip>_01.jpg …           4×3 contact sheets (12 thumbnails each) — read these with the Read tool
  analysis.json                    time↔thumbnail map, motion per second, cuts, still/active segments
  summary.md                       readable summary of everything

Usage:
  python tools/analyze_clips.py                      # every clip in analysis/clips.json
  python tools/analyze_clips.py --clips IMG_0001     # only some
  python tools/analyze_clips.py --detail IMG_0001 62 70 --step 0.5
      (frames from 62 s to 70 s every 0.5 s, to find the exact point for a cut)
"""
from __future__ import annotations

import argparse
import json
import math
import re
import shutil
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (fail, media_duration, mmss, parse_time, project_root, read_json,  # noqa: E402
                    require_ffmpeg, run, save_json, setup_console, write_atomic)

THUMBNAILS = 40
COLUMNS, ROWS = 4, 3
STILL_THRESHOLD = 0.8   # mean brightness difference (0–255) between frames: below this = almost nothing changes
CUT_THRESHOLD = 0.35    # big jump between frames = cut/abrupt scene change
MIN_SEGMENT = 3.0       # s


def _drawtext_label(t: float) -> str:
    txt = mmss(t).replace(":", r"\:")
    return (f"drawtext=text='{txt}':x=8:y=h-th-8:fontsize=22:fontcolor=white:"
            "box=1:boxcolor=black@0.6:boxborderw=5")


def extract_frame(ff: str, clip: Path, t: float, destination: Path, width: int = 320, with_text: bool = True) -> bool:
    vf = f"scale={width}:-2"
    if with_text:
        vf += "," + _drawtext_label(t)
    args = [ff, "-hide_banner", "-loglevel", "error", "-y", "-nostdin", "-ss", f"{t:.3f}", "-i", str(clip),
            "-frames:v", "1", "-vf", vf, "-q:v", "4", str(destination)]
    r = run(args, check=False)
    if r.returncode != 0 and with_text:
        return extract_frame(ff, clip, t, destination, width, with_text=False)
    return r.returncode == 0 and destination.exists()


def build_sheets(ff: str, thumb_dir: Path, prefix: Path, n: int) -> list[str]:
    sheets = []
    per_sheet = COLUMNS * ROWS
    for f in range(math.ceil(n / per_sheet)):
        destination = prefix.with_name(f"{prefix.name}_{f + 1:02d}.jpg")
        args = [ff, "-hide_banner", "-loglevel", "error", "-y", "-nostdin", "-start_number", str(f * per_sheet + 1),
                "-i", str(thumb_dir / "m_%03d.jpg"), "-frames:v", "1",
                "-vf", f"tile={COLUMNS}x{ROWS}:padding=4:margin=4:color=0x1D2024", "-q:v", "3", str(destination)]
        run(args)
        sheets.append(destination)
    return [str(p) for p in sheets]


def motion_curve(ff: str, clip: Path, duration: float) -> tuple[list[float], list[float]]:
    """2 fps at low resolution, in a single pass:
    - motion = mean brightness difference between neighboring frames (tblend difference + signalstats YAVG, 0–255);
    - cuts = ffmpeg scene score (good for abrupt changes, bad for measuring continuous motion)."""
    args = [ff, "-hide_banner", "-nostdin", "-i", str(clip), "-an",
            "-vf", "fps=2,scale=160:-2,select='gte(scene,0)',format=gray,tblend=all_mode=difference,signalstats,"
                   "metadata=print:file=-", "-f", "null", "-"]
    r = run(args, check=False)
    samples: list[tuple[float, float, float]] = []
    t_now = None
    scene = 0.0
    for line in (r.stdout or "").splitlines():
        m = re.search(r"pts_time:([0-9.]+)", line)
        if m:
            t_now = float(m.group(1))
            scene = 0.0
            continue
        m = re.search(r"lavfi\.scene_score=([0-9.]+)", line)
        if m:
            scene = float(m.group(1))
            continue
        m = re.search(r"lavfi\.signalstats\.YAVG=([0-9.]+)", line)
        if m and t_now is not None:
            samples.append((t_now, float(m.group(1)), scene))
    n = max(1, int(math.ceil(duration)))
    per_sec: list[list[float]] = [[] for _ in range(n)]
    cuts = []
    for t, y, sc in samples:
        per_sec[min(n - 1, int(t))].append(y)
        if sc > CUT_THRESHOLD and t > 0.5:
            cuts.append(round(t, 1))
    motion = []
    for i, vals in enumerate(per_sec):
        if vals:
            vals = sorted(vals)
            motion.append(round(vals[len(vals) // 2] if len(vals) > 2 else min(vals), 2))
        else:
            motion.append(motion[-1] if motion else 0.0)
    return motion, cuts


def segments(motion: list[float], duration: float, threshold: float) -> tuple[list[list[float]], list[list[float]]]:
    # 3 s moving median: ignores isolated spikes (noise, autofocus) without chopping things up
    smooth = []
    for i in range(len(motion)):
        window = sorted(motion[max(0, i - 1): i + 2])
        smooth.append(window[len(window) // 2])
    still, active = [], []
    start = 0
    state = smooth[0] < threshold if smooth else True
    for i in range(1, len(smooth) + 1):
        new = smooth[i] < threshold if i < len(smooth) else (not state)
        if new != state:
            a, b = float(start), float(min(i, duration))
            if b - a >= MIN_SEGMENT:
                (still if state else active).append([round(a, 1), round(b, 1)])
            start = i
            state = new
    return still, active


def analyze(ff: str, root: Path, clip_rel: str, duration: float, n_thumbs: int) -> dict:
    clip = root / "public" / clip_rel
    name = Path(clip_rel).stem
    folder = root / "analysis" / "thumbnails" / name
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    n = max(1, min(n_thumbs, int(duration / 0.5)))
    step = duration / n
    times = [round(min(duration - 0.05, (i + 0.5) * step), 2) for i in range(n)]

    def job(i_t):
        i, t = i_t
        destination = folder / f"m_{i + 1:03d}.jpg"
        return extract_frame(ff, clip, t, destination)

    with ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(job, enumerate(times)))
    (root / "analysis" / "sheets").mkdir(parents=True, exist_ok=True)
    sheets = build_sheets(ff, folder, root / "analysis" / "sheets" / name, n)
    motion, cuts = motion_curve(ff, clip, duration)
    still, active = segments(motion, duration, STILL_THRESHOLD)
    per_sheet = COLUMNS * ROWS
    return {
        "clip": clip_rel,
        "duration": duration,
        "thumbnails": [{"file": f"analysis/thumbnails/{name}/m_{i + 1:03d}.jpg", "t": t} for i, t in enumerate(times)],
        "sheets": [
            {"file": Path(f).relative_to(root).as_posix(),
             "cells": [{"row": k // COLUMNS + 1, "column": k % COLUMNS + 1, "t": times[fi * per_sheet + k]}
                       for k in range(min(per_sheet, n - fi * per_sheet))]}
            for fi, f in enumerate(sheets)
        ],
        "motion": motion,
        "cuts": cuts,
        "still": still,
        "active": active,
    }


def summary_md(project_clips: list[dict], analyses: dict[str, dict]) -> str:
    total = sum(c["duration"] for c in project_clips)
    out = ["# Raw footage summary", "",
           f"{len(project_clips)} clips, {mmss(total)} in total. Order: recording date.", "",
           "Key: **still** = almost nothing changes (candidate to cut or speed up); **active** = hand/part in motion.",
           "Contact sheets: 4 columns × 3 rows, read left to right; the time is written on each thumbnail.", ""]
    for c in project_clips:
        a = analyses.get(c["file"])
        if not a:
            continue
        extras = []
        if c.get("vertical"):
            extras.append("vertical")
        if c.get("hdr"):
            extras.append(f"HDR {c['hdr']}")
        if c.get("recorded_at"):
            extras.append(c["recorded_at"][:19].replace("T", " "))
        out.append(f"## {c['file']} — {mmss(c['duration'])}" + (f" ({', '.join(extras)})" if extras else ""))
        out.append(f"original: `{c['original']}`")
        motion = a["motion"]
        mean = sum(motion) / len(motion) if motion else 0
        out.append(f"mean motion: {mean:.1f} (peak {max(motion) if motion else 0:.1f}; still < {STILL_THRESHOLD})")
        if a["active"]:
            out.append("active: " + ", ".join(f"{mmss(x)}–{mmss(y)}" for x, y in a["active"]))
        if a["still"]:
            out.append("still: " + ", ".join(f"{mmss(x)}–{mmss(y)}" for x, y in a["still"]))
        if a["cuts"]:
            out.append("abrupt changes: " + ", ".join(mmss(t) for t in a["cuts"][:20]))
        out.append("sheets: " + ", ".join(f"`{f['file']}`" for f in a["sheets"]))
        out.append("")
    return "\n".join(out)


def detail(ff: str, root: Path, clip_name: str, start: float, end: float, step: float) -> None:
    candidates = [p for p in (root / "public" / "clips").glob("*.mp4") if p.stem == clip_name or p.name == clip_name]
    if not candidates:
        fail(f"clip {clip_name} not found in public/clips/")
    clip = candidates[0]
    dur = media_duration(clip)
    end = min(end, dur)
    if end <= start:
        fail("END must be greater than START")
    n = int((end - start) / step) + 1
    if n > 120:
        fail(f"{n} frames is too many; increase --step or shorten the segment")
    folder = root / "analysis" / "detail" / f"{clip.stem}_{start:.1f}-{end:.1f}"
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    times = [round(start + i * step, 3) for i in range(n)]
    with ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(lambda it: extract_frame(ff, clip, it[1], folder / f"m_{it[0] + 1:03d}.jpg", 480), enumerate(times)))
    sheets = build_sheets(ff, folder, folder / "sheet", n)
    print(json.dumps({"clip": f"clips/{clip.name}", "frames": [{"t": t, "file": str((folder / f'm_{i + 1:03d}.jpg').relative_to(root).as_posix())} for i, t in enumerate(times)],
                      "sheets": [Path(f).relative_to(root).as_posix() for f in sheets]}, ensure_ascii=False, indent=1))


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--clips", nargs="*", help="names (without extension) to analyze only some")
    ap.add_argument("--thumbnails", type=int, default=THUMBNAILS)
    ap.add_argument("--detail", nargs=3, metavar=("CLIP", "START", "END"))
    ap.add_argument("--step", type=float, default=1.0, help="interval in seconds in --detail mode")
    args = ap.parse_args()
    ff, _ = require_ffmpeg()
    root = project_root()

    if args.detail:
        c, a, b = args.detail
        detail(ff, root, Path(c).stem, parse_time(a), parse_time(b), max(1 / 60, args.step))
        return

    index = read_json(root / "analysis" / "clips.json", {"clips": []})
    clips = index.get("clips", [])
    if not clips:
        fail("analysis/clips.json is empty. Run first: python tools/prepare_clips.py")
    if args.clips:
        clips = [c for c in clips if Path(c["file"]).stem in args.clips]
    analysis_file = root / "analysis" / "analysis.json"
    analyses = {a["clip"]: a for a in read_json(analysis_file, {"clips": []}).get("clips", [])}
    for c in clips:
        print(f"> {c['file']} ({mmss(c['duration'])})", flush=True)
        analyses[c["file"]] = analyze(ff, root, c["file"], c["duration"], args.thumbnails)
        a = analyses[c["file"]]
        print(f"  {len(a['thumbnails'])} thumbnails, {len(a['sheets'])} sheet(s), {len(a['still'])} still segment(s), {len(a['active'])} active")
    order = [c["file"] for c in index["clips"]]
    save_json(analysis_file, {"clips": [analyses[k] for k in order if k in analyses]})
    write_atomic(root / "analysis" / "summary.md", summary_md(index["clips"], analyses))
    print("Done: analysis/summary.md and analysis/sheets/")


if __name__ == "__main__":
    main()
