#!/usr/bin/env python3
"""Creates a 9:16 Short/Reels from a segment of the long video.

- Reframes the 16:9 to 9:16 following the person/action, in this order of preference:
  1) body tracking (public/tracking/, if track_body.py has already run on the clip) — the best;
  2) face via OpenCV (if installed); 3) center of motion between frames (no dependencies);
  4) fixed --center. The "camera" path is smoothed (no jerks).
- Big word-by-word captions and a hook in the first ~3 s (Short.tsx component).
- Saves to project.json → "shorts" and creates the "Short-<id>" composition in Remotion.

Usage:
  python tools/generate_shorts.py --id battery --start 1:10 --end 2:05 --hook "This UPS *lasts 4 hours*"
  python tools/generate_shorts.py --id test --scenes test closing --hook "Did it work?"
Then: python tools/render.py --composition Short-battery
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (fail, ffprobe, mmss, parse_time, project_root, read_project, require_ffmpeg,  # noqa: E402
                    run, safe_name, save_project, setup_console)
from timeline import compute_timeline  # noqa: E402

STEP = 0.5           # s between samples
MAX_VEL = 0.22       # max center displacement per second (fraction of the width)
SAMPLE_W = 192       # width of the analyzed image


def source_at(timeline: dict, project: dict, t: float) -> tuple[dict, float, dict] | None:
    """Absolute video time → (shot, time in the clip, computed shot)."""
    fps = timeline["fps"]
    q = int(t * fps)
    for sc, scene in zip(timeline["scenes"], project["scenes"]):
        if sc["start"] <= q < sc["start"] + sc["frames"]:
            loc = q - sc["start"]
            for tc in sc["shots"]:
                if tc["from"] <= loc < tc["from"] + tc["frames"]:
                    shot = scene["shots"][tc["index"]]
                    rel = tc["frozenFrame"] if tc["frozen"] else loc - tc["from"]
                    return shot, tc["initialCut"] / fps + rel * tc["rate"] / fps, tc
            return None
    return None


def gray_frame(ff: str, file: Path, t: float, w: int, h: int) -> bytes | None:
    r = run([ff, "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{max(0, t):.3f}", "-i", str(file), "-frames:v", "1",
             "-vf", f"scale={w}:{h},format=gray", "-f", "rawvideo", "-"], check=False, capture_output=True, text=False,
            encoding=None, errors=None)
    return r.stdout if r.returncode == 0 and len(r.stdout) == w * h else None


def motion_center(a: bytes, b: bytes, w: int, h: int) -> float | None:
    total = weight = 0.0
    for y in range(0, h, 2):
        base = y * w
        for x in range(0, w, 2):
            d = abs(a[base + x] - b[base + x])
            if d > 18:
                total += x * d
                weight += d
    if weight < 400:
        return None
    return total / weight / w


_TRACKINGS: dict = {}


def tracking_center(root: Path, clip: str, t_clip: float) -> float | None:
    """Best option: body tracking (track_body.py), if it exists for the clip — center between nose and shoulders."""
    import json
    file = root / "public" / "tracking" / f"{Path(clip).stem}.json"
    if clip not in _TRACKINGS:
        try:
            _TRACKINGS[clip] = json.loads(file.read_text(encoding="utf-8")) if file.is_file() else None
        except (OSError, ValueError):
            _TRACKINGS[clip] = None
    r = _TRACKINGS[clip]
    if not r:
        return None
    i = int(round((t_clip - r["start"]) * r["fps"]))
    if not (0 <= i < r["frames"]) or not r["pose"][i]:
        return None
    pts = [r["pose"][i][k] for k in (0, 11, 12) if r["pose"][i][k][2] >= 0.5]
    return sum(p[0] for p in pts) / len(pts) if pts else None


def face_detector():
    try:
        import cv2  # type: ignore
        import numpy as np  # type: ignore
        file = Path(getattr(getattr(cv2, "data", None), "haarcascades", "") or "") / "haarcascade_frontalface_default.xml"
        if not file.is_file():
            return None
        c = cv2.CascadeClassifier(str(file))
        if c.empty():
            return None

        def find(buf: bytes, w: int, h: int) -> float | None:
            img = np.frombuffer(buf, dtype=np.uint8).reshape(h, w)
            faces = c.detectMultiScale(img, scaleFactor=1.1, minNeighbors=5, minSize=(max(12, w // 20), max(12, w // 20)))
            if len(faces) == 0:
                return None
            x, y, fw, fh = max(faces, key=lambda f: f[2] * f[3])
            return (x + fw / 2) / w
        return find
    except Exception:  # noqa: BLE001
        return None


def to_output(x: float, shot: dict, info: dict, W: int, H: int) -> float:
    """Normalized x in the clip → normalized x in the long video's frame (fit + zoom)."""
    w, h = info["w"], info["h"]
    s = min(W / w, H / h) if shot.get("fit") == "contain" else max(W / w, H / h)
    px = (W - w * s) / 2 + x * w * s
    xo = px / W
    z = shot.get("zoom") or {}
    zm = ((z.get("from", 1) or 1) + (z.get("to", z.get("from", 1)) or 1)) / 2
    fx = (z.get("focus") or [0.5, 0.5])[0]
    return fx + (xo - fx) * zm


def smooth(xs: list[float]) -> list[float]:
    if not xs:
        return xs
    med = []
    for i in range(len(xs)):
        win = sorted(xs[max(0, i - 2): i + 3])
        med.append(win[len(win) // 2])
    out = [med[0]]
    lim = MAX_VEL * STEP
    for x in med[1:]:
        target = out[-1] * 0.6 + x * 0.4
        out.append(out[-1] + max(-lim, min(lim, target - out[-1])))
    return [round(min(0.95, max(0.05, x)), 3) for x in out]


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--id", required=True, help="short name of the short (becomes Short-<id>)")
    ap.add_argument("--start")
    ap.add_argument("--end")
    ap.add_argument("--scenes", nargs="+", help="alternative to --start/--end: ids of consecutive scenes")
    ap.add_argument("--hook", help='hook text; *asterisks* highlight words')
    ap.add_argument("--max", type=float, default=60, help="max duration (s). Shorts: up to 180; Reels: up to 90 (recommended ≤ 60)")
    ap.add_argument("--center", type=float, help="no analysis: use this fixed center (0..1)")
    a = ap.parse_args()

    ff, _ = require_ffmpeg()
    root = project_root()
    project = read_project(root)
    timeline = compute_timeline(project)
    fps = timeline["fps"]
    if a.scenes:
        scs = [sc for sc in timeline["scenes"] if sc["id"] in a.scenes]
        if len(scs) != len(a.scenes):
            fail("some scene in --scenes does not exist")
        start = min(sc["start"] for sc in scs) / fps
        end = max(sc["start"] + sc["frames"] for sc in scs) / fps
    elif a.start is not None and a.end is not None:
        start, end = parse_time(a.start), parse_time(a.end)
    else:
        fail("pass --start and --end, or --scenes")
    end = min(end, timeline["total"] / fps)
    if end - start > a.max:
        print(f"⚠ {end - start:.0f}s segment exceeds {a.max:.0f}s — cutting at the limit")
        end = start + a.max
    if end - start < 3:
        fail("segment too short")

    W, H = timeline["width"], timeline["height"]
    points = []
    if a.center is not None:
        points = [{"t": 0, "x": a.center}]
    else:
        face = face_detector()
        print(f"Analyzing {mmss(start)}–{mmss(end)} ({'face + motion' if face else 'motion'})…", flush=True)
        infos: dict[str, dict] = {}
        xs, ts = [], []
        last = 0.5
        used_tracking = False
        t = start
        while t < end:
            found = source_at(timeline, project, t)
            x = None
            if found:
                shot, ts_clip, _ = found
                file = root / "public" / shot["clip"]
                if file.is_file():
                    if shot["clip"] not in infos:
                        v = next(s for s in ffprobe(file)["streams"] if s["codec_type"] == "video")
                        infos[shot["clip"]] = {"w": int(v["width"]), "h": int(v["height"])}
                    inf = infos[shot["clip"]]
                    xr = tracking_center(root, shot["clip"], ts_clip)
                    if xr is not None:
                        x = to_output(xr, shot, inf, W, H)
                        used_tracking = True
                    aw = SAMPLE_W
                    ah = max(2, int(round(aw * inf["h"] / inf["w"] / 2)) * 2)
                    q1 = gray_frame(ff, file, ts_clip, aw * 2, ah * 2) if (face and x is None) else None
                    xc = face(q1, aw * 2, ah * 2) if (face and q1) else None
                    if xc is None and x is None:
                        qa = gray_frame(ff, file, ts_clip, aw, ah)
                        qb = gray_frame(ff, file, ts_clip + 0.25, aw, ah)
                        xc = motion_center(qa, qb, aw, ah) if qa and qb else None
                    if xc is not None and x is None:
                        x = to_output(xc, shot, inf, W, H)
            if x is None:
                x = last
            last = x
            xs.append(x)
            ts.append(round(t - start, 2))
            t += STEP
        points = [{"t": tt, "x": xx} for tt, xx in zip(ts, smooth(xs))]
        if used_tracking:
            print("  (followed the body tracking — the most accurate option)")

    sid = safe_name(a.id).lower().replace("_", "-")
    short = {"id": sid, "start": round(start, 3), "end": round(end, 3), "reframe": points}
    if a.hook:
        short["hook"] = a.hook
    project = read_project(root)  # re-read before saving
    shorts = [s for s in project.get("shorts", []) if s.get("id") != sid]
    shorts.append(short)
    project["shorts"] = shorts
    save_project(root, project)
    print(f"Short '{sid}': {mmss(start)}–{mmss(end)} ({end - start:.1f}s), {len(points)} reframe points")
    print(f"Render: python tools/render.py --composition Short-{sid}")


if __name__ == "__main__":
    main()
