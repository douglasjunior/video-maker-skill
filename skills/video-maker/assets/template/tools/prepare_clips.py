#!/usr/bin/env python3
"""Converts the videos in raw/ into edit-ready clips in public/clips/.

- H.264 + yuv420p, CONSTANT frame rate (the project fps), 1 keyframe per second
  (-g fps: the Studio timeline responds instantly when scrubbing) and +faststart.
- Phone HDR (HLG/PQ) becomes SDR with tone mapping (zscale). If that fails, converts without it.
- Honors the phone rotation, keeps the original audio and scales to the project resolution
  (never upscales: vertical clips keep enough resolution to "fill" and zoom).
- Only converts what is new/changed. Writes analysis/clips.json (sorted by recording date).

Usage:
  python tools/prepare_clips.py
  python tools/prepare_clips.py --preset faster --crf 20
  python tools/prepare_clips.py --force IMG_0001.MOV
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (VIDEO_EXTENSIONS, fail, ffprobe, fraction, mmss, project_root,  # noqa: E402
                    read_json, read_project, require_ffmpeg, safe_name, save_json, setup_console)

HDR_TRANSFER = {"arib-std-b67": "HLG", "smpte2084": "PQ"}


def clip_info(path: Path) -> dict:
    info = ffprobe(path)
    v = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), None)
    a = next((s for s in info.get("streams", []) if s.get("codec_type") == "audio"), None)
    if not v:
        raise RuntimeError("no video track")
    rot = 0
    for sd in v.get("side_data_list") or []:
        if "rotation" in sd:
            try:
                rot = int(round(float(sd["rotation"])))
            except (TypeError, ValueError):
                pass
    if not rot and (v.get("tags") or {}).get("rotate"):
        rot = -int((v.get("tags") or {})["rotate"])  # old tag: opposite direction to displaymatrix
    rot = rot % 360
    w, h = int(v.get("width") or 0), int(v.get("height") or 0)
    if rot in (90, 270):
        w, h = h, w
    r_fps = fraction(v.get("r_frame_rate"))
    avg_fps = fraction(v.get("avg_frame_rate"))
    vfr = bool(r_fps and avg_fps and abs(r_fps - avg_fps) / max(r_fps, 1) > 0.01)
    tags = {**(info.get("format", {}).get("tags") or {}), **(v.get("tags") or {})}
    date = (tags.get("com.apple.quicktime.creationdate") or tags.get("creation_time") or "")
    transfer = v.get("color_transfer") or ""
    duration = float(info.get("format", {}).get("duration") or v.get("duration") or 0)
    return {
        "duration": round(duration, 3),
        "original_fps": round(avg_fps or r_fps, 3),
        "vfr": vfr,
        "codec": v.get("codec_name"),
        "profile": v.get("profile"),
        "bits": v.get("bits_per_raw_sample") or ("10" if "10" in (v.get("pix_fmt") or "") else "8"),
        "hdr": HDR_TRANSFER.get(transfer),
        "transfer": transfer,
        "primaries": v.get("color_primaries") or "",
        "matrix": v.get("color_space") or "",
        "original_width": w,
        "original_height": h,
        "rotation": rot,
        "vertical": h > w,
        "recorded_at": date,
        "has_audio": a is not None,
    }


def output_size(w: int, h: int, W: int, H: int) -> tuple[int, int]:
    """Scales to COVER the project frame without ever upscaling the original."""
    k = min(1.0, max(W / w, H / h))
    even = lambda x: max(2, int(round(x / 2)) * 2)  # noqa: E731
    return even(w * k), even(h * k)


def filters(info: dict, w: int, h: int, fps: int, tonemap: bool) -> str:
    f = []
    if info["hdr"] and tonemap:
        tin = info["transfer"]
        f.append(
            f"zscale=tin={tin}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,"
            "zscale=p=bt709,tonemap=tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv"
        )
    f.append(f"fps={fps}")
    f.append(f"scale={w}:{h}:flags=lanczos")
    f.append("format=yuv420p")
    return ",".join(f)


def convert(ff: str, source: Path, destination: Path, info: dict, fmt: dict, preset: str, crf: int, tonemap: bool) -> None:
    W, H, fps = fmt["width"], fmt["height"], int(fmt["fps"])
    w, h = output_size(info["original_width"], info["original_height"], W, H)
    tmp = destination.with_name(destination.stem + ".partial.mp4")
    args = [ff, "-hide_banner", "-y", "-nostdin", "-i", str(source), "-map", "0:v:0", "-map", "0:a:0?",
            "-vf", filters(info, w, h, fps, tonemap),
            "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-profile:v", "high",
            "-g", str(fps), "-keyint_min", str(fps), "-sc_threshold", "0",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
            "-movflags", "+faststart", "-map_metadata", "-1",
            "-progress", "pipe:1", "-nostats", str(tmp)]
    total = max(0.1, info["duration"])
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    last = 0.0
    assert proc.stdout is not None
    for line in proc.stdout:
        if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
            try:
                t = int(line.split("=", 1)[1]) / 1e6
            except ValueError:
                continue
            if time.time() - last > 2:
                print(f"    {min(100, t / total * 100):5.1f}%", flush=True)
                last = time.time()
    err = proc.stderr.read() if proc.stderr else ""
    if proc.wait() != 0:
        if tmp.exists():
            tmp.unlink()
        raise RuntimeError(err[-1200:])
    os.replace(tmp, destination)


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--preset", default="veryfast", help="x264 preset (ultrafast…slow). Default veryfast: fast and good for editing")
    ap.add_argument("--crf", type=int, default=19, help="quality (lower = better). Default 19")
    ap.add_argument("--force", nargs="*", default=None, help="reconvert these files (or all of them, with no names)")
    ap.add_argument("--no-tonemap", action="store_true", help="do not tone map HDR")
    args = ap.parse_args()

    ff, _ = require_ffmpeg()
    root = project_root()
    project = read_project(root)
    fmt = project["format"]
    raw = root / "raw"
    out_dir = root / "public" / "clips"
    out_dir.mkdir(parents=True, exist_ok=True)
    (root / "analysis").mkdir(exist_ok=True)
    index_file = root / "analysis" / "clips.json"
    previous = {c["original"]: c for c in read_json(index_file, {"clips": []}).get("clips", [])}

    files = sorted(p for p in raw.rglob("*") if p.is_file() and p.suffix.lower() in VIDEO_EXTENSIONS)
    if not files:
        fail(f"no videos in {raw}. Copy the clips from the phone there.")

    used: set[str] = set()
    result = []
    t_start = time.time()
    for source in files:
        rel = source.relative_to(raw).as_posix()
        base = safe_name(Path(rel).with_suffix("").as_posix().replace("/", "_"))
        name = base
        n = 2
        while name in used:
            name = f"{base}_{n}"
            n += 1
        used.add(name)
        destination = out_dir / f"{name}.mp4"
        st = source.stat()
        signature = {"size": st.st_size, "mtime": int(st.st_mtime)}
        prev = previous.get(rel)
        force = args.force is not None and (not args.force or source.name in args.force or rel in args.force)
        if prev and prev.get("signature") == signature and destination.is_file() and not force:
            result.append(prev)
            print(f"= {rel} (already converted)")
            continue
        try:
            info = clip_info(source)
        except Exception as e:  # noqa: BLE001
            print(f"! {rel}: could not read it ({e}). Skipping.")
            continue
        desc = [f"{info['duration']:.1f}s", info["codec"] or "?", f"{info['original_fps']:g}fps" + (" VFR" if info["vfr"] else "")]
        if info["hdr"]:
            desc.append(f"HDR {info['hdr']}")
        if info["vertical"]:
            desc.append("vertical")
        if info["rotation"]:
            desc.append(f"rot {info['rotation']}°")
        print(f"> {rel}: {', '.join(desc)}", flush=True)
        tonemap_ok = None
        try:
            convert(ff, source, destination, info, fmt, args.preset, args.crf, tonemap=not args.no_tonemap)
            tonemap_ok = bool(info["hdr"]) and not args.no_tonemap
        except RuntimeError as e:
            if info["hdr"] and not args.no_tonemap:
                print(f"  tone mapping failed ({str(e).strip().splitlines()[-1] if str(e).strip() else 'error'}); converting without it…")
                convert(ff, source, destination, info, fmt, args.preset, args.crf, tonemap=False)
                tonemap_ok = False
            else:
                print(f"! {rel}: failed: {e}")
                continue
        out_info = ffprobe(destination)
        vs = next(s for s in out_info["streams"] if s["codec_type"] == "video")
        entry = {
            "file": f"clips/{destination.name}",
            "original": rel,
            "signature": signature,
            **info,
            "duration": round(float(out_info["format"]["duration"]), 3),
            "width": vs["width"],
            "height": vs["height"],
            "tonemap": tonemap_ok,
        }
        result.append(entry)

    result.sort(key=lambda c: (c.get("recorded_at") or "9999", c["original"]))
    total = sum(c["duration"] for c in result)
    save_json(index_file, {"fps": fmt["fps"], "total_seconds": round(total, 1), "clips": result})
    print(f"\n{len(result)} clip(s), {mmss(total)} of footage — analysis/clips.json  ({time.time() - t_start:.0f}s)")
    warnings = [c for c in result if c.get("hdr") and c.get("tonemap") is False]
    for c in warnings:
        print(f"⚠ {c['original']}: HDR converted without tone mapping (colors may look washed out). Check that ffmpeg has the zscale filter.")
    print(json.dumps({"clips": len(result), "seconds": round(total, 1)}))


if __name__ == "__main__":
    main()
