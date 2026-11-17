#!/usr/bin/env python3
"""Tracks the body (33 points) and the hands (21 points each) frame by frame → public/tracking/<clip>.json.

Used by the "skeleton", "trail" and "objectInHand" overlays (3D critter in the palm of the hand).

Engine: MediaPipe (Google, Apache 2.0), runs on CPU. Uses whatever is available and combines both:
  tasks   PoseLandmarker + HandLandmarker. Downloads the models (~30 MB) from storage.googleapis.com the first time.
  legacy  mp.solutions.holistic (mediapipe ≤ 0.10.14, Python ≤ 3.12) — models ship with the package,
          useful when the network blocks Google Storage.
The hands from one complete the other's; short gaps are interpolated and a One Euro filter removes
the jitter without lagging fast motion.

Requires: pip install mediapipe opencv-python-headless numpy

Downloads: the first time, the models (~40 MB) are only downloaded with --download, after the user authorizes it.
Without authorization the tool stops with exit code 3 and says what is missing.

Usage:
  python tools/track_body.py clips/IMG_0042.mp4
  python tools/track_body.py clips/IMG_0042.mp4 --start 10 --end 25 --model heavy
Time: ~20–40 frames/s on a modern CPU for 1080p (pose + hands).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (PendingDownload, ask_authorization, fail, ffprobe, fraction, parse_time,  # noqa: E402
                    project_root, require_inside, setup_console, write_atomic)

MODELS_DIR = Path(os.environ.get("VIDEO_MAKER_MODELS") or (Path.home() / ".cache" / "video-maker" / "models"))
POSE_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_{m}/float16/latest/pose_landmarker_{m}.task"
HAND_URL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task"


# ------------------------------------------------------------------ smoothing (One Euro filter)

class OneEuro:
    """One Euro filter (Casiez et al., 2012): smooths when still, follows when fast."""

    def __init__(self, fps: float, min_cutoff: float = 1.2, beta: float = 0.02, d_cutoff: float = 1.0) -> None:
        self.fps, self.min_cutoff, self.beta, self.d_cutoff = fps, min_cutoff, beta, d_cutoff
        self.x = None
        self.dx = 0.0

    @staticmethod
    def _alpha(cutoff: float, fps: float) -> float:
        tau = 1.0 / (2 * math.pi * cutoff)
        return 1.0 / (1.0 + tau * fps)

    def __call__(self, v: float) -> float:
        if self.x is None:
            self.x = v
            return v
        dx = (v - self.x) * self.fps
        a_d = self._alpha(self.d_cutoff, self.fps)
        self.dx = a_d * dx + (1 - a_d) * self.dx
        cutoff = self.min_cutoff + self.beta * abs(self.dx) * 100
        a = self._alpha(cutoff, self.fps)
        self.x = a * v + (1 - a) * self.x
        return self.x

    def reset(self) -> None:
        self.x = None
        self.dx = 0.0


class Smoother:
    """One filter per coordinate; resets when the point disappears for more than `tolerance` frames."""

    def __init__(self, n: int, fps: float, tolerance: int = 4) -> None:
        self.f = [[OneEuro(fps), OneEuro(fps)] for _ in range(n)]
        self.last: list | None = None
        self.missing = 0
        self.tolerance = tolerance

    def __call__(self, points: list | None) -> list | None:
        if points is None:
            self.missing += 1
            if self.missing > self.tolerance:
                for fx, fy in self.f:
                    fx.reset()
                    fy.reset()
                self.last = None
                return None
            return self.last  # holds a few frames instead of flickering
        self.missing = 0
        out = []
        for (fx, fy), p in zip(self.f, points):
            out.append([round(fx(p[0]), 4), round(fy(p[1]), 4), round(p[2], 2)])
        self.last = out
        return out


# ------------------------------------------------------------------ engines

SIZES = {"pose_landmarker_lite.task": "~6 MB", "pose_landmarker_full.task": "~9 MB", "pose_landmarker_heavy.task": "~30 MB",
         "hand_landmarker.task": "~8 MB"}


def download(url: str, name: str, allowed: bool) -> Path:
    destination = MODELS_DIR / name
    if not destination.is_file():
        if not allowed:
            raise PendingDownload(f"MediaPipe model {name}", SIZES.get(name, "~10 MB"), "storage.googleapis.com (Google)", str(MODELS_DIR))
        MODELS_DIR.mkdir(parents=True, exist_ok=True)
        print(f"downloading {name} (first time only)…", flush=True)
        tmp = destination.with_suffix(".partial")
        urllib.request.urlretrieve(url, tmp)
        os.replace(tmp, destination)
    return destination


class TasksEngine:
    """PoseLandmarker and/or HandLandmarker (Tasks API). Each part is optional: whatever fails to load stays None."""

    name = "mediapipe-tasks"

    def __init__(self, fps: float, model: str, download_ok: bool) -> None:
        import mediapipe as mp  # type: ignore
        from mediapipe.tasks.python import BaseOptions, vision  # type: ignore

        self.mp = mp
        self.fps = fps
        self.pose = self.hands = None
        self.errors: list[str] = []
        self.pending: list[PendingDownload] = []
        try:
            pose = download(POSE_URL.format(m=model), f"pose_landmarker_{model}.task", download_ok)
            self.pose = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
                base_options=BaseOptions(model_asset_path=str(pose)), running_mode=vision.RunningMode.VIDEO,
                min_pose_detection_confidence=0.5, min_tracking_confidence=0.5))
        except PendingDownload as e:
            self.pending.append(e)
        except Exception as e:  # noqa: BLE001
            self.errors.append(f"pose: {str(e).splitlines()[0][:160]}")
        try:
            hand = download(HAND_URL, "hand_landmarker.task", download_ok)
            self.hands = vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
                base_options=BaseOptions(model_asset_path=str(hand)), running_mode=vision.RunningMode.VIDEO, num_hands=2,
                min_hand_detection_confidence=0.3, min_hand_presence_confidence=0.3, min_tracking_confidence=0.3))
        except PendingDownload as e:
            self.pending.append(e)
        except Exception as e:  # noqa: BLE001
            self.errors.append(f"hands: {str(e).splitlines()[0][:160]}")

    def close(self) -> None:
        for d in (self.pose, self.hands):
            if d is not None:
                d.close()

    def process(self, rgb, index: int) -> tuple[list | None, dict]:
        img = self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=rgb)
        ts = int(index * 1000 / self.fps)
        pose = None
        hands: dict = {}
        if self.pose is not None:
            rp = self.pose.detect_for_video(img, ts)
            pose = [[l.x, l.y, l.visibility] for l in rp.pose_landmarks[0]] if rp.pose_landmarks else None
        if self.hands is not None:
            rm = self.hands.detect_for_video(img, ts)
            for pts, side in zip(rm.hand_landmarks, rm.handedness):
                # the model reports handedness as in a mirrored (selfie) image: we flip it to the real hand
                name = "left" if side[0].category_name == "Right" else "right"
                if name not in hands:
                    hands[name] = [[l.x, l.y, l.z] for l in pts]
        return pose, hands


class LegacyEngine:
    """mp.solutions.holistic (mediapipe ≤ 0.10.14): pose + hands, models already inside the package."""

    name = "mediapipe-holistic"

    def __init__(self, fps: float, model: str) -> None:
        import mediapipe as mp  # type: ignore

        if not hasattr(mp, "solutions"):
            raise ImportError("mediapipe without mp.solutions (new version)")
        cx = {"lite": 0, "full": 1, "heavy": 2}[model]
        self.h = mp.solutions.holistic.Holistic(static_image_mode=False, model_complexity=cx, smooth_landmarks=True,
                                                refine_face_landmarks=False)

    def close(self) -> None:
        self.h.close()

    def process(self, rgb, index: int) -> tuple[list | None, dict]:
        r = self.h.process(rgb)
        pose = [[l.x, l.y, l.visibility] for l in r.pose_landmarks.landmark] if r.pose_landmarks else None
        hands: dict = {}
        # in holistic, "left_hand" is already the person's left hand
        if r.left_hand_landmarks:
            hands["left"] = [[l.x, l.y, l.z] for l in r.left_hand_landmarks.landmark]
        if r.right_hand_landmarks:
            hands["right"] = [[l.x, l.y, l.z] for l in r.right_hand_landmarks.landmark]
        return pose, hands


class MixedEngine:
    """Combines whatever is available: Tasks (preferred) and Holistic (fallback). The hands from one complete the
    other's — the Tasks palm detector finds hands that Holistic misses, and vice versa."""

    def __init__(self, which: str, fps: float, model: str, download_ok: bool) -> None:
        self.parts: list = []
        self.errors: list[str] = []
        pending: list[PendingDownload] = []
        if which in ("auto", "tasks"):
            try:
                t = TasksEngine(fps, model, download_ok)
                self.errors += [f"tasks {e}" for e in t.errors]
                pending += t.pending
                if t.pose is not None or t.hands is not None:
                    self.parts.append(t)
            except ImportError as e:
                self.errors.append(f"tasks: {e}")
        if which in ("auto", "legacy"):
            try:
                # Holistic's heavy model doesn't ship with the package (it would be downloaded without asking): use full
                self.parts.append(LegacyEngine(fps, model if model != "heavy" else "full"))
            except Exception as e:  # noqa: BLE001
                self.errors.append(f"legacy: {str(e).splitlines()[0][:160]}")
        has_pose = any(isinstance(p, LegacyEngine) or p.pose is not None for p in self.parts)
        if pending and (not has_pose or which == "tasks"):
            for part in self.parts:
                part.close()
            ask_authorization(pending, "These are the official MediaPipe models (Apache 2.0), downloaded only once.")
        if pending:
            print("  (with --download the MediaPipe Tasks hand/pose detector also joins in — more accurate)", flush=True)
        if not has_pose:
            for part in self.parts:
                part.close()
            fail("could not start body tracking:\n  " + "\n  ".join(self.errors) +
                 "\n  Install (with the user's authorization): pip install mediapipe opencv-python-headless numpy"
                 "\n  Alternatives: docs/alternatives.md (Body tracking)", 2)
        self.name = "+".join(p.name for p in self.parts)

    def close(self) -> None:
        for p in self.parts:
            p.close()

    def process(self, rgb, index: int) -> tuple[list | None, dict]:
        pose = None
        candidates: list[tuple[str, list]] = []
        for p in self.parts:
            po, hs = p.process(rgb, index)
            pose = pose or po
            candidates += list(hs.items())
        hands: dict = {}
        if pose:
            # picks the side by the distance to the body's wrist (15 = left, 16 = right) — more reliable than the
            # handedness label, which flips when the hand rotates
            wrists = {"left": pose[15], "right": pose[16]}
            pairs = []
            for k, (_, pts) in enumerate(candidates):
                for side, pw in wrists.items():
                    pairs.append((math.hypot(pts[0][0] - pw[0], pts[0][1] - pw[1]), k, side))
            used: set[int] = set()
            for dist, k, side in sorted(pairs):
                if side in hands or k in used or dist > 0.15:
                    continue
                hands[side] = candidates[k][1]
                used.add(k)
        else:
            for side, pts in candidates:
                hands.setdefault(side, pts)
        return pose, hands


def fill_gaps(series: list, maximum: int) -> list:
    """Linearly interpolates short gaps (up to `maximum` frames) between two detections."""
    n = len(series)
    i = 0
    while i < n:
        if series[i] is not None:
            i += 1
            continue
        j = i
        while j < n and series[j] is None:
            j += 1
        if 0 < i and j < n and (j - i) <= maximum:
            a, b = series[i - 1], series[j]
            for k in range(i, j):
                t = (k - i + 1) / (j - i + 1)
                series[k] = [[pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, min(pa[2], pb[2])] for pa, pb in zip(a, b)]
        i = j
    return series


# ------------------------------------------------------------------ main

def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("clip", help="e.g. clips/IMG_0042.mp4")
    ap.add_argument("--start", default="0")
    ap.add_argument("--end")
    ap.add_argument("--engine", choices=["auto", "tasks", "legacy"], default="auto")
    ap.add_argument("--model", choices=["lite", "full", "heavy"], default="heavy", help="pose: heavy (default) is the most accurate; full is ~2× faster")
    ap.add_argument("--download", action="store_true", help="authorizes downloading the missing models (only after the user agrees)")
    ap.add_argument("--width", type=int, default=960, help="width used for detection (the points are normalized)")
    a = ap.parse_args()

    try:
        import cv2  # type: ignore
    except ImportError:
        fail("OpenCV is required: pip install opencv-python-headless mediapipe numpy", 2)
    root = project_root()
    rel = a.clip.replace("\\", "/").removeprefix("public/")
    source = require_inside(root / "public" / rel, root / "public", "clip")
    if not source.is_file():
        fail(f"clip does not exist: public/{rel}")
    info = ffprobe(source)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    W, H = int(v["width"]), int(v["height"])
    fps = fraction(v.get("avg_frame_rate")) or fraction(v.get("r_frame_rate")) or 30
    dur = float(info["format"]["duration"])
    start = max(0.0, parse_time(a.start))
    end = min(dur, parse_time(a.end)) if a.end else dur
    if end <= start:
        fail("end must be greater than start")

    engine = MixedEngine(a.engine, fps, a.model, a.download)
    print(f"{rel}: {start:.1f}–{end:.1f}s, {W}×{H} @ {fps:g} fps, engine {engine.name}", flush=True)
    cap = cv2.VideoCapture(str(source))
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    f0 = int(round(start * fps))
    total = int(round((end - start) * fps))
    scale = min(1.0, a.width / max(W, H)) if max(W, H) > a.width else 1.0
    raw_pose: list = []
    raw_hands: dict = {"left": [], "right": []}
    t0 = time.time()
    last = 0.0
    for i in range(total):
        ok, frame = cap.read()
        if not ok:
            break
        if scale < 1:
            frame = cv2.resize(frame, (int(W * scale), int(H * scale)), interpolation=cv2.INTER_AREA)
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        pose, hs = engine.process(rgb, f0 + i)
        raw_pose.append(pose)
        for side in ("left", "right"):
            raw_hands[side].append(hs.get(side))
        if time.time() - last > 3:
            speed = (i + 1) / max(0.001, time.time() - t0)
            print(f"  {i + 1}/{total} frames ({speed:.1f} f/s)", flush=True)
            last = time.time()
    cap.release()
    engine.close()
    # short gaps (the hand disappears for ~1/3 of a second) are interpolated; then One Euro smooths everything
    gap = max(2, int(round(fps * 0.35)))
    s_pose = Smoother(33, fps)
    poses = [s_pose(p) for p in fill_gaps(raw_pose, gap)]
    hands = {}
    for side in ("left", "right"):
        s_hand = Smoother(21, fps)
        hands[side] = [s_hand(p) for p in fill_gaps(raw_hands[side], gap)]
    n = len(poses)
    if n == 0:
        fail("could not read frames from the clip")
    folder = root / "public" / "tracking"
    folder.mkdir(parents=True, exist_ok=True)
    destination = folder / f"{source.stem}.json"
    # compact JSON: ~3 MB per minute of video
    write_atomic(destination, json.dumps({"version": 1, "engine": engine.name, "clip": rel, "width": W, "height": H, "fps": fps,
                                          "start": round(f0 / fps, 4), "frames": n, "pose": poses, "hands": hands},
                                         ensure_ascii=False, separators=(",", ":")))
    cov = lambda lst: 100 * sum(1 for x in lst if x) / max(1, len(lst))  # noqa: E731
    spent = time.time() - t0
    print(f"ok: {n} frames in {spent:.0f}s ({n / max(spent, 0.001):.1f} f/s) → public/tracking/{destination.name}")
    print(f"   body in {cov(poses):.0f}% of frames, left hand {cov(hands['left']):.0f}%, right {cov(hands['right']):.0f}%")


if __name__ == "__main__":
    main()
