#!/usr/bin/env python3
"""Cuts the person out of the background WITHOUT a green screen → video with transparency.

Engines, from best to simplest (--engine auto uses the first one available):
  1. VideoMaMa (Adobe/KAIST, 2026): mask-guided video diffusion; best hair, fingers and edges.
     Needs an NVIDIA GPU and a manual install (docs/alternatives.md). License: code CC BY-NC 4.0 →
     NON-commercial use ONLY. Monetized video: --engine rvm.
  2. RobustVideoMatting (RVM, MobileNetV3, ONNX, 15 MB): made for videos of people, recurrent (stable
     edge), runs on CPU/GPU on Windows/macOS/Linux via onnxruntime. GPL-3.0 (doesn't affect the generated video).
  3. MediaPipe selfie: ~10× faster, rough edge (hair, hands).

Output: public/cutouts/<clip>_alpha.webm (VP9 with alpha, default) or .mov (ProRes 4444, --prores).
The file starts at the clip's time 0 (before --start it is transparent), so the cutout stays
aligned with the original clip and can be used directly in the shot: "cutout": "cutouts/X_alpha.webm".

Expected RVM time (processed at 1280 px, per minute of 30 fps video):
  measured: 2-core CPU ≈ 3.5 frames/s → ~9 min per minute of video
  estimated: 8-core CPU ≈ 3–5 min | Apple Silicon (CoreML) ≈ 1–2 min | NVIDIA GPU (CUDA) ≈ 0.5–1 min
That's why the cutout is OPTIONAL: use it only on segments with an impact word or a background swap.

The first time, the RVM model (15 MB) is only downloaded with --download, after the user authorizes it.

Requires (RVM): pip install onnxruntime numpy  (Windows with GPU: onnxruntime-directml; NVIDIA: onnxruntime-gpu)

Usage:
  python tools/cut_out_person.py clips/IMG_0042.mp4 --start 10 --end 25
  python tools/cut_out_person.py clips/IMG_0042.mp4 --width 1920 --prores
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (PendingDownload, ask_authorization, fail, ffprobe, fraction, parse_time, project_root,  # noqa: E402
                    read_env, require_ffmpeg, require_inside, run, safe_name, setup_console)

MODEL_URL = "https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx"
MODEL_SHA256 = "88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828"
MODELS_DIR = Path(os.environ.get("VIDEO_MAKER_MODELS") or (Path.home() / ".cache" / "video-maker" / "models"))


def get_model(allowed: bool) -> Path:
    f = MODELS_DIR / "rvm_mobilenetv3_fp32.onnx"
    if not f.is_file():
        if not allowed:
            ask_authorization([PendingDownload("RobustVideoMatting model (rvm_mobilenetv3_fp32.onnx, GPL-3.0)", "15 MB",
                                               "github.com/PeterL1n/RobustVideoMatting (releases)", str(MODELS_DIR))])
        MODELS_DIR.mkdir(parents=True, exist_ok=True)
        print("downloading RVM model (15 MB, first time only)…", flush=True)
        tmp = f.with_suffix(".partial")
        urllib.request.urlretrieve(MODEL_URL, tmp)
        os.replace(tmp, f)
    h = hashlib.sha256(f.read_bytes()).hexdigest()
    if h != MODEL_SHA256:
        f.unlink()
        fail("the downloaded model doesn't match (sha256). Run again; if it persists, download it manually from " + MODEL_URL)
    return f


def session(model: Path):
    import onnxruntime as ort  # type: ignore

    available = ort.get_available_providers()
    order = ["CUDAExecutionProvider", "DmlExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider"]
    prov = [p for p in order if p in available] or ["CPUExecutionProvider"]
    op = ort.SessionOptions()
    op.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    try:
        s = ort.InferenceSession(str(model), sess_options=op, providers=prov)
    except Exception:  # noqa: BLE001 — GPU provider failing: falls back to CPU
        prov = ["CPUExecutionProvider"]
        s = ort.InferenceSession(str(model), sess_options=op, providers=prov)
    return s, s.get_providers()[0]


SELFIE_URL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite"


class RVMCutout:
    """Recommended: RobustVideoMatting (recurrent, stable edge)."""

    def __init__(self, download: bool, ratio: float) -> None:
        import numpy as np  # type: ignore
        self.np = np
        self.s, self.provider = session(get_model(download))
        self.rec = [np.zeros((1, 1, 1, 1), dtype=np.float32)] * 4
        self.dr = np.array([ratio], dtype=np.float32)
        self.name = f"RVM ({self.provider})"

    def alpha(self, img):
        src = (img.astype(self.np.float32) / 255.0).transpose(2, 0, 1)[None]
        _, pha, *self.rec = self.s.run(None, {"src": src, "r1i": self.rec[0], "r2i": self.rec[1], "r3i": self.rec[2],
                                              "r4i": self.rec[3], "downsample_ratio": self.dr})
        return pha[0, 0]

    def close(self) -> None:
        pass


class MediaPipeCutout:
    """Alternative: MediaPipe selfie segmentation. Much faster and no onnxruntime, but the edge
    (hair, fingers) is rougher. The mask is smoothed over time so it doesn't flicker."""

    def __init__(self, download: bool) -> None:
        import numpy as np  # type: ignore
        import mediapipe as mp  # type: ignore
        self.np, self.mp = np, mp
        self.previous = None
        self.legacy = None
        self.seg = None
        f = MODELS_DIR / "selfie_segmenter.tflite"
        if f.is_file() or download:
            if not f.is_file():
                MODELS_DIR.mkdir(parents=True, exist_ok=True)
                urllib.request.urlretrieve(SELFIE_URL, f)
            from mediapipe.tasks.python import BaseOptions, vision  # type: ignore
            self.seg = vision.ImageSegmenter.create_from_options(vision.ImageSegmenterOptions(
                base_options=BaseOptions(model_asset_path=str(f)), running_mode=vision.RunningMode.IMAGE,
                output_confidence_masks=True, output_category_mask=False))
            self.name = "MediaPipe selfie (Tasks)"
        elif hasattr(mp, "solutions"):
            self.legacy = mp.solutions.selfie_segmentation.SelfieSegmentation(model_selection=0)
            self.name = "MediaPipe selfie (legacy)"
        else:
            ask_authorization([PendingDownload("MediaPipe selfie_segmenter model (Apache 2.0)", "0.3 MB",
                                               "storage.googleapis.com (Google)", str(MODELS_DIR))])

    def alpha(self, img):
        np = self.np
        if self.seg is not None:
            r = self.seg.segment(self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=np.ascontiguousarray(img)))
            m = r.confidence_masks[-1].numpy_view().astype(np.float32)
        else:
            m = self.legacy.process(img).segmentation_mask.astype(np.float32)
        m = np.clip((m - 0.25) / 0.5, 0.0, 1.0)  # edge contrast
        if self.previous is not None:
            m = 0.6 * m + 0.4 * self.previous  # temporal smoothing
        self.previous = m
        return m

    def close(self) -> None:
        if self.seg is not None:
            self.seg.close()
        if self.legacy is not None:
            self.legacy.close()


VIDEOMAMA_WARNING = ("⚠ VideoMaMa: code CC BY-NC 4.0 = NON-commercial use. For monetized video use --engine rvm. "
                     "(github.com/cvlab-kaist/VideoMaMa)")


def videomama_config(a, root: Path) -> tuple[Path, str] | None:
    """Where VideoMaMa is: --videomama-dir/--videomama-python, environment variables or the project's .env."""
    env = read_env(root)
    folder = a.videomama_dir or env.get("VIDEO_MAKER_VIDEOMAMA") or os.environ.get("VIDEO_MAKER_VIDEOMAMA")
    py = a.videomama_python or env.get("VIDEO_MAKER_VIDEOMAMA_PYTHON") or os.environ.get("VIDEO_MAKER_VIDEOMAMA_PYTHON")
    if not folder or not py:
        return None
    d = Path(folder).expanduser()
    ok = (d / "pipeline_svd_mask.py").is_file() and (d / "checkpoints" / "VideoMaMa").is_dir() \
        and (d / "checkpoints" / "stable-video-diffusion-img2vid-xt").is_dir()
    return (d, py) if ok and (Path(py).is_file() or shutil.which(py)) else None


class VideoMaMaCutout:
    """Recommended for maximum quality (non-commercial use): VideoMaMa (Adobe/KAIST, 2026), one-step mask-guided
    video diffusion. Needs an NVIDIA GPU and its own Python environment (docs/alternatives.md).
    The guide mask comes from RVM (or MediaPipe); VideoMaMa refines hair, fingers and edges."""

    def __init__(self, cfg: tuple[Path, str], guide, ff: str) -> None:
        self.repo, self.py = cfg
        self.guide = guide
        self.ff = ff
        self.name = f"VideoMaMa (guide: {guide.name})"
        self.tmp: Path | None = None
        self.reader = None
        self.size = 0

    def prepare(self, source: Path, start: float, end: float, w: int, h: int, window: int) -> None:
        import tempfile
        import numpy as np  # type: ignore
        print(VIDEOMAMA_WARNING, flush=True)
        self.tmp = Path(tempfile.mkdtemp(prefix="videomama_"))
        q, m, s = self.tmp / "frames", self.tmp / "masks", self.tmp / "alpha"
        for d in (q, m, s):
            d.mkdir()
        trim = ["-ss", f"{start:.3f}", "-t", f"{end - start:.3f}", "-i", str(source), "-an"]
        run([self.ff, "-hide_banner", "-loglevel", "error", "-nostdin", *trim, "-vf", f"scale={w}:{h}:flags=bicubic",
             "-start_number", "0", str(q / "%06d.png")])
        # guide mask frame by frame with the fallback engine (RVM or MediaPipe)
        reader = subprocess.Popen([self.ff, "-hide_banner", "-loglevel", "error", "-nostdin", *trim,
                                   "-vf", f"scale={w}:{h}:flags=bicubic,format=rgb24", "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
        writer = subprocess.Popen([self.ff, "-hide_banner", "-loglevel", "error", "-y", "-nostdin", "-f", "rawvideo", "-pix_fmt", "gray",
                                   "-s", f"{w}x{h}", "-i", "-", "-start_number", "0", str(m / "%06d.png")], stdin=subprocess.PIPE)
        assert reader.stdout and writer.stdin
        size = w * h * 3
        while True:
            buf = reader.stdout.read(size)
            if len(buf) < size:
                break
            img = np.frombuffer(buf, dtype=np.uint8).reshape(h, w, 3)
            writer.stdin.write(((self.guide.alpha(img) > 0.5) * 255).astype(np.uint8).tobytes())
        writer.stdin.close()
        reader.wait()
        writer.wait()
        self.guide.close()
        # VideoMaMa works at 1024×576 (or 576×1024 for vertical video)
        vw, vh = (1024, 576) if w >= h else (576, 1024)
        worker = Path(__file__).resolve().parent / "videomama_worker.py"
        print(f"  running VideoMaMa ({vw}×{vh}, windows of {window} frames)…", flush=True)
        p = subprocess.Popen([self.py, str(worker), "--repo", str(self.repo), "--frames", str(q), "--masks", str(m),
                              "--output", str(s), "--width", str(vw), "--height", str(vh), "--window", str(window)],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        assert p.stdout
        tail = []
        for line in p.stdout:
            line = line.rstrip()
            tail = (tail + [line])[-12:]
            if line.startswith("{"):
                try:
                    d = json.loads(line)
                    print(f"  VideoMaMa: {d['done']}/{d['total']} frames ({d['seconds']}s)", flush=True)
                except ValueError:
                    pass
            elif line.startswith(("WARNING", "ERROR")):
                print("  " + line, flush=True)
        if p.wait() != 0:
            fail("VideoMaMa failed:\n  " + "\n  ".join(tail) +
                 "\n  No GPU or out of memory? Use --engine rvm (alternative) or --window 8.")
        # reads the alpha back, already at the output size
        self.size = w * h
        self.reader = subprocess.Popen([self.ff, "-hide_banner", "-loglevel", "error", "-nostdin", "-start_number", "0",
                                        "-i", str(s / "%06d.png"), "-vf", f"scale={w}:{h}:flags=bicubic,format=gray",
                                        "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
        self.np = np
        self.hw = (h, w)

    def alpha(self, img):
        buf = self.reader.stdout.read(self.size)  # type: ignore[union-attr]
        if len(buf) < self.size:
            return self.np.zeros(self.hw, dtype=self.np.float32)
        return self.np.frombuffer(buf, dtype=self.np.uint8).reshape(self.hw).astype(self.np.float32) / 255.0

    def close(self) -> None:
        if self.reader:
            self.reader.stdout.close()  # type: ignore[union-attr]
            self.reader.wait()
        if self.tmp:
            shutil.rmtree(self.tmp, ignore_errors=True)


def create_engine(which: str, download: bool, ratio: float, vmm_cfg=None, ff: str = ""):
    errors = []
    if which in ("auto", "videomama"):
        if vmm_cfg:
            guide = create_engine("guide", download, ratio)  # guide mask: RVM or MediaPipe
            return VideoMaMaCutout(vmm_cfg, guide, ff)
        if which == "videomama":
            fail("VideoMaMa not configured: pass --videomama-dir and --videomama-python (or VIDEO_MAKER_VIDEOMAMA and "
                 "VIDEO_MAKER_VIDEOMAMA_PYTHON in .env). Install: docs/alternatives.md → Cutout. Alternative: --engine rvm.", 2)
        print("  (VideoMaMa, the recommended one for non-commercial use, is not configured — using the next option)", flush=True)
    for name in (["rvm", "mediapipe"] if which in ("auto", "videomama", "guide") else [which]):
        try:
            return RVMCutout(download, ratio) if name == "rvm" else MediaPipeCutout(download)
        except ImportError as e:
            errors.append(f"{name}: missing package ({e.name or e})")
    fail("no cutout engine available:\n  " + "\n  ".join(errors) +
         "\n  Recommended: pip install onnxruntime numpy (RVM). Alternative: pip install mediapipe numpy."
         "\n  Install only with the user's authorization (docs/alternatives.md → Cutout).", 2)


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("clip")
    ap.add_argument("--start", default="0")
    ap.add_argument("--end", default=None)
    ap.add_argument("--width", type=int, default=1920, help="longest side during processing (default 1920 = maximum quality; 1280 is ~2× faster)")
    ap.add_argument("--download", action="store_true", help="authorizes downloading the model (15 MB) the first time — only after the user agrees")
    ap.add_argument("--engine", choices=["auto", "videomama", "rvm", "mediapipe"], default="auto",
                    help="auto = the best available: videomama (NVIDIA GPU, non-commercial use) → rvm → mediapipe")
    ap.add_argument("--videomama-dir", help="folder of the VideoMaMa clone (with checkpoints/)")
    ap.add_argument("--videomama-python", help="python of the VideoMaMa environment (conda/venv)")
    ap.add_argument("--window", type=int, default=16, help="VideoMaMa: frames per window (fewer = less video memory)")
    ap.add_argument("--prores", action="store_true", help="ProRes 4444 .mov instead of WebM VP9 (much larger file, decodes faster)")
    ap.add_argument("--threshold", type=float, default=0.03, help="alpha below this becomes 0 (removes haze in the background)")
    a = ap.parse_args()

    try:
        import numpy as np  # type: ignore
    except ImportError:
        fail("numpy is required (pip install numpy) — install only with the user's authorization", 2)
    ff, _ = require_ffmpeg()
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
    width = min(a.width, W) if W >= H else min(a.width, H)
    k = width / max(W, H)
    w, h = max(2, int(round(W * k / 2)) * 2), max(2, int(round(H * k / 2)) * 2)
    ratio = min(1.0, 480 / max(w, h))

    engine = create_engine(a.engine, a.download, ratio, videomama_config(a, root), ff)
    print(f"{rel}: {start:.1f}–{end:.1f}s, {w}×{h}, {fps:g} fps, engine {engine.name}", flush=True)

    folder = root / "public" / "cutouts"
    folder.mkdir(parents=True, exist_ok=True)
    ext = ".mov" if a.prores else ".webm"
    destination = folder / f"{safe_name(source.stem)}_alpha{ext}"
    tmp = destination.with_name(destination.stem + ".partial" + ext)
    if a.prores:
        codec = ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", "-vendor", "apl0", "-qscale:v", "11"]
    else:
        codec = ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "32", "-deadline", "realtime",
                 "-cpu-used", "8", "-row-mt", "1", "-auto-alt-ref", "0", "-g", str(int(round(fps)))]
    reader = subprocess.Popen([ff, "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", f"{start:.3f}", "-t", f"{end - start:.3f}",
                               "-i", str(source), "-an", "-vf", f"scale={w}:{h}:flags=bicubic,format=rgb24", "-f", "rawvideo", "-"],
                              stdout=subprocess.PIPE)
    writer = subprocess.Popen([ff, "-hide_banner", "-loglevel", "error", "-y", "-nostdin", "-f", "rawvideo", "-pix_fmt", "rgba",
                               "-s", f"{w}x{h}", "-r", f"{fps:.6f}", "-i", "-", *codec, "-an", str(tmp)], stdin=subprocess.PIPE)
    assert reader.stdout and writer.stdin
    empty = bytes(w * h * 4)
    for _ in range(int(round(start * fps))):  # before the segment: transparent (keeps the alignment with the clip)
        writer.stdin.write(empty)

    t0 = time.time()
    if isinstance(engine, VideoMaMaCutout):
        engine.prepare(source, start, end, w, h, a.window)
    size = w * h * 3
    n = 0
    total = int((end - start) * fps)
    last = 0.0
    while True:
        buf = reader.stdout.read(size)
        if len(buf) < size:
            break
        img = np.frombuffer(buf, dtype=np.uint8).reshape(h, w, 3)
        alpha = engine.alpha(img)
        alpha = np.where(alpha < a.threshold, 0.0, alpha)
        rgba = np.empty((h, w, 4), dtype=np.uint8)
        rgba[..., :3] = img
        rgba[..., 3] = (alpha * 255.0 + 0.5).astype(np.uint8)
        writer.stdin.write(rgba.tobytes())
        n += 1
        if time.time() - last > 3:
            speed = n / max(0.001, time.time() - t0)
            print(f"  {n}/{total} frames ({speed:.1f} f/s, ~{(total - n) / max(speed, 0.01):.0f}s left)", flush=True)
            last = time.time()
    writer.stdin.close()
    reader.wait()
    engine.close()
    if writer.wait() != 0 or n == 0:
        if tmp.exists():
            tmp.unlink()
        fail("failed to generate the cutout video")
    os.replace(tmp, destination)
    spent = time.time() - t0
    per_min = spent / max(0.001, (n / fps)) * 60 / 60
    print(f"ok: {n} frames in {spent:.0f}s ({n / max(spent, 0.001):.1f} f/s ≈ {per_min:.1f} min per minute of video)")
    print(f'In the shot: "cutout": "cutouts/{destination.name}"')


if __name__ == "__main__":
    main()
