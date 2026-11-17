#!/usr/bin/env python3
"""Timelapse of a segment (for speeds above 8×, which stall the browser preview).

Writes public/timelapse/<clip>_<start>-<end>_<V>x.mp4 already sped up (no audio) and prints the shot
ready to paste into project.json, with "displaySpeed" so the badge shows the real value.

--smooth blends neighboring frames (tmix) before skipping: adds a motion blur that makes the
timelapse "smoother" (good for working hands; bad for text/fine detail).

Usage:
  python tools/speed_up.py clips/IMG_0007.mp4 120 480 --speed 20
  python tools/speed_up.py clips/IMG_0007.mp4 2:00 8:00 --duration 15 --smooth
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (fail, media_duration, parse_time, project_root, read_project, require_ffmpeg,  # noqa: E402
                    require_inside, run, safe_name, setup_console)


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("clip", help="e.g. clips/IMG_0007.mp4")
    ap.add_argument("start")
    ap.add_argument("end")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--speed", type=float, help="factor (e.g. 20)")
    g.add_argument("--duration", type=float, help="desired final duration in seconds (computes the factor)")
    ap.add_argument("--smooth", action="store_true", help="motion blur (tmix)")
    ap.add_argument("--crf", type=int, default=19)
    a = ap.parse_args()

    ff, _ = require_ffmpeg()
    root = project_root()
    fps = int(read_project(root)["format"]["fps"])
    rel = a.clip.replace("\\", "/").removeprefix("public/")
    source = require_inside(root / "public" / rel, root / "public", "clip")
    if not source.is_file():
        fail(f"clip does not exist: public/{rel}")
    start, end = parse_time(a.start), parse_time(a.end)
    end = min(end, media_duration(source))
    if end - start < 1:
        fail("segment too short (minimum 1 s)")
    v = a.speed if a.speed else (end - start) / a.duration
    if v <= 1:
        fail("speed must be greater than 1")
    filters = []
    if a.smooth:
        k = max(2, min(12, int(round(v / 2))))
        filters.append(f"tmix=frames={k}")
    filters += [f"setpts=(PTS-STARTPTS)/{v:.6f}", f"fps={fps}", "format=yuv420p"]
    folder = root / "public" / "timelapse"
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{safe_name(source.stem)}_{start:.0f}-{end:.0f}_{v:.0f}x{'_smooth' if a.smooth else ''}.mp4"
    destination = folder / name
    tmp = destination.with_name(destination.stem + ".partial.mp4")
    run([ff, "-hide_banner", "-loglevel", "error", "-y", "-nostdin", "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i", str(source),
         "-an", "-vf", ",".join(filters), "-c:v", "libx264", "-preset", "veryfast", "-crf", str(a.crf),
         "-g", str(fps), "-keyint_min", str(fps), "-sc_threshold", "0", "-movflags", "+faststart", str(tmp)])
    os.replace(tmp, destination)
    dur = round(media_duration(destination), 3)
    shot = {"clip": f"timelapse/{name}", "start": 0, "end": dur, "speed": 1, "displaySpeed": round(v, 1),
            "note": f"timelapse of {rel} {start:.1f}–{end:.1f}s"}
    print(f"{end - start:.1f}s → {dur:.1f}s ({v:.1f}×)")
    print(json.dumps(shot, ensure_ascii=False))


if __name__ == "__main__":
    main()
