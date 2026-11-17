#!/usr/bin/env python3
"""Checks whether this machine has everything needed to edit with video-maker and says how to install what is missing.

Required: Node.js 18+ (npm/npx), ffmpeg + ffprobe (preferably with the zscale filter), Python 3.9+.
Recommended: Claude Code (for the panel), faster-whisper (transcription), onnxruntime+numpy (cutout),
             opencv-python (Shorts following the face), chatterbox-tts (local voice).

Usage: python check_environment.py            (exits with code 1 if something required is missing)
"""
from __future__ import annotations

import importlib.util
import json
import os
import platform
import re
import shutil
import subprocess
import sys

WINDOWS = os.name == "nt"
MAC = sys.platform == "darwin"


def setup_console() -> None:
    for f in (sys.stdout, sys.stderr):
        try:
            f.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:
            pass


def run(args: list[str]) -> str | None:
    exe = shutil.which(args[0])
    if not exe:
        return None
    try:
        r = subprocess.run([exe, *args[1:]], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
        return (r.stdout or "") + (r.stderr or "")
    except (OSError, subprocess.TimeoutExpired):
        return None


def linux_package_manager() -> str:
    for g in ("apt", "dnf", "pacman", "zypper"):
        if shutil.which(g):
            return g
    return "apt"


def install_hint(item: str) -> str:
    linux = linux_package_manager()
    table = {
        "node": {"win": "winget install OpenJS.NodeJS.LTS", "mac": "brew install node",
                 "apt": "sudo apt install nodejs npm  (or https://nodejs.org for the LTS version)", "dnf": "sudo dnf install nodejs",
                 "pacman": "sudo pacman -S nodejs npm", "zypper": "sudo zypper install nodejs"},
        "ffmpeg": {"win": "winget install Gyan.FFmpeg   (full build, already has zscale)", "mac": "brew install ffmpeg",
                   "apt": "sudo apt install ffmpeg", "dnf": "sudo dnf install ffmpeg  (enable RPM Fusion)",
                   "pacman": "sudo pacman -S ffmpeg", "zypper": "sudo zypper install ffmpeg-7"},
        "python": {"win": "winget install Python.Python.3.12", "mac": "brew install python@3.12",
                   "apt": "sudo apt install python3 python3-pip", "dnf": "sudo dnf install python3 python3-pip",
                   "pacman": "sudo pacman -S python python-pip", "zypper": "sudo zypper install python3"},
        "claude": {k: "npm install -g @anthropic-ai/claude-code   (or the installer at claude.com/claude-code)" for k in ("win", "mac", "apt", "dnf", "pacman", "zypper")},
    }
    key = "win" if WINDOWS else ("mac" if MAC else linux)
    return table[item][key]


def pip(package: str) -> str:
    py = "py -m pip" if WINDOWS else "python3 -m pip"
    return f"{py} install {package}"


def version(txt: str | None, pattern: str = r"(\d+)\.(\d+)") -> tuple[int, ...] | None:
    if not txt:
        return None
    m = re.search(pattern, txt)
    return tuple(int(x) for x in m.groups()) if m else None


def gpu() -> str:
    if shutil.which("nvidia-smi"):
        out = run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"])
        if out and out.strip():
            return "NVIDIA " + out.strip().splitlines()[0]
    if MAC and platform.machine() == "arm64":
        return "Apple Silicon (Metal/CoreML)"
    return "not detected (3D renders may need --gl=swangle)"


def videomama_ok() -> bool:
    """Is VideoMaMa configured? (VIDEO_MAKER_VIDEOMAMA and VIDEO_MAKER_VIDEOMAMA_PYTHON in the environment or in the current folder's .env)"""
    cfg = {k: os.environ.get(k, "") for k in ("VIDEO_MAKER_VIDEOMAMA", "VIDEO_MAKER_VIDEOMAMA_PYTHON")}
    env = os.path.join(os.getcwd(), ".env")
    if os.path.isfile(env):
        try:
            for line in open(env, encoding="utf-8"):
                k, _, v = line.strip().partition("=")
                if k in cfg and v.strip() and not cfg[k]:
                    cfg[k] = v.strip().strip('"').strip("'")
        except OSError:
            pass
    d, py = cfg["VIDEO_MAKER_VIDEOMAMA"], cfg["VIDEO_MAKER_VIDEOMAMA_PYTHON"]
    return bool(d and py) and os.path.isfile(os.path.join(d, "pipeline_svd_mask.py")) \
        and os.path.isdir(os.path.join(d, "checkpoints", "VideoMaMa")) and bool(os.path.isfile(py) or shutil.which(py))


def main() -> int:
    setup_console()
    missing_required = []
    lines = []

    def item(ok: bool, name: str, det: str, hint: str = "", required: bool = True) -> None:
        sym = "✔" if ok else ("✖" if required else "–")
        lines.append(f" {sym} {name:<22} {det}")
        if not ok and hint:
            lines.append(f"     → {hint}")
        if not ok and required:
            missing_required.append(name)

    os_name = f"{platform.system()} {platform.release()} ({platform.machine()})"
    lines.append(f"System: {os_name} — GPU: {gpu()}")

    node = run(["node", "--version"])
    vn = version(node, r"v(\d+)\.(\d+)")
    item(bool(vn and vn[0] >= 18), "Node.js 18+", node.strip() if node else "not found", install_hint("node"))
    npx = shutil.which("npx.cmd" if WINDOWS else "npx") or shutil.which("npx")
    item(bool(npx), "npx", "ok" if npx else "not found", "comes with Node.js")

    ff = run(["ffmpeg", "-hide_banner", "-version"])
    vf = version(ff, r"ffmpeg version n?(\d+)\.(\d+)")
    item(bool(ff), "ffmpeg", (ff or "").splitlines()[0][:60] if ff else "not found", install_hint("ffmpeg"))
    fp = run(["ffprobe", "-version"])
    item(bool(fp), "ffprobe", "ok" if fp else "not found", "comes with ffmpeg")
    if ff:
        filters = run(["ffmpeg", "-hide_banner", "-filters"]) or ""
        has_z = bool(re.search(r"\bzscale\b", filters))
        item(has_z, "ffmpeg: zscale filter", "ok (HDR tone mapping)" if has_z else "missing — phone HDR videos will look washed out",
             install_hint("ffmpeg"), required=False)
        enc = run(["ffmpeg", "-hide_banner", "-encoders"]) or ""
        item("libx264" in enc, "ffmpeg: libx264", "ok" if "libx264" in enc else "missing", install_hint("ffmpeg"))
        item("libvpx-vp9" in enc, "ffmpeg: libvpx-vp9", "ok (cutout with transparency)" if "libvpx-vp9" in enc else "missing — use --prores for the cutout", required=False)
        if vf and vf[0] < 5:
            lines.append("     → old ffmpeg; version 6 or newer recommended")

    vp = sys.version_info
    item(vp >= (3, 9), "Python 3.9+", platform.python_version(), install_hint("python"))
    if WINDOWS:
        store = shutil.which("python")
        if store and "WindowsApps" in store and not shutil.which("py"):
            lines.append("     → 'python' points to the Microsoft Store shortcut. Install the real Python (winget) — the 'py' launcher will be used.")

    cl = run(["claude", "--version"])
    item(bool(cl), "Claude Code", cl.strip().splitlines()[0] if cl else "not found (the panel needs it)", install_hint("claude"), required=False)

    optional = [
        ("faster_whisper", "faster-whisper", "transcription (talking-head video, own voice)", "faster-whisper"),
        ("sherpa_onnx", "sherpa-onnx", "alternative transcription (network blocks HuggingFace)", "sherpa-onnx"),
        ("onnxruntime", "onnxruntime", "person cutout (RVM)", "onnxruntime numpy" if not WINDOWS else "onnxruntime-directml numpy"),
        ("numpy", "numpy", "person cutout", "numpy"),
        ("cv2", "opencv-python", "Shorts following the face; body tracking", "opencv-python-headless"),
        ("mediapipe", "mediapipe", "skeleton, light trail and 3D critter in hand", "mediapipe"),
        ("chatterbox", "chatterbox-tts", "local synthetic voice (free)", "chatterbox-tts"),
    ]
    lines.append("Optional (Python):")
    for mod, name, use, pkg in optional:
        ok = importlib.util.find_spec(mod) is not None
        item(ok, name, "ok" if ok else f"not installed — {use}", pip(pkg), required=False)

    # ---------------------------------------------------- recommended vs. alternatives, per feature
    has = lambda m: importlib.util.find_spec(m) is not None  # noqa: E731
    try:
        import mediapipe as _mp  # type: ignore  # noqa: F401
        mp_legacy = hasattr(_mp, "solutions")
    except Exception:  # noqa: BLE001
        mp_legacy = False
    g = gpu()
    has_gpu = not g.startswith("not")
    filters_ok = bool(ff) and bool(re.search(r"\bzscale\b", run(["ffmpeg", "-hide_banner", "-filters"]) or ""))
    features = [
        ("Narration", [("ElevenLabs (cloud, the most natural)", True, "needs a key in the project's .env; commercial use from the Starter plan up"),
                       ("Chatterbox (local, free, clones voices)", has("chatterbox"), pip("chatterbox-tts") + " — ~3 GB of models; best with a GPU"),
                       ("Piper (local, light, more robotic voice)", has("piper"), pip("piper-tts")),
                       ("Own voice (you record it)", has("faster_whisper") or has("sherpa_onnx"), "needs transcription (below)")]),
        ("Transcription", [("faster-whisper large-v3-turbo", has("faster_whisper"), pip("faster-whisper") + " — 1.6 GB model"),
                           ("faster-whisper small (weak CPU)", has("faster_whisper"), pip("faster-whisper")),
                           ("sherpa-onnx (network blocks HuggingFace)", has("sherpa_onnx"), pip("sherpa-onnx"))]),
        ("Person cutout", [("VideoMaMa (NVIDIA GPU, NON-commercial use)", videomama_ok(),
                            "manual install ≈10 GB, docs/alternatives.md → Cutout" + ("" if g.lower().startswith("nvidia") else " — needs an NVIDIA GPU")),
                           ("RobustVideoMatting (monetized video / no NVIDIA GPU)", has("onnxruntime") and has("numpy"), pip("onnxruntime numpy")),
                           ("MediaPipe selfie (10× faster, rough edges)", has("mediapipe") and has("numpy"), pip("mediapipe numpy"))]),
        ("Body tracking", [("MediaPipe Tasks, heavy model", has("mediapipe") and has("cv2"), pip("mediapipe opencv-python-headless numpy")),
                           ("legacy MediaPipe 0.10.14 (Python ≤ 3.12, no download)", mp_legacy and has("cv2"),
                            "on Python 3.12: " + pip("mediapipe==0.10.14 opencv-python-headless"))]),
        ("3D render", [("ANGLE with GPU (fast)", has_gpu, "needs a graphics card; without one the render uses the CPU (--gl swangle)"),
                       ("SwANGLE on CPU (always works, 2–3× slower)", True, "")]),
        ("Phone HDR", [("tone mapping with zscale", filters_ok, install_hint("ffmpeg")),
                       ("record in SDR on the phone (iPhone: Settings › Camera › Record Video › HDR off)", True, "")]),
        ("Shorts (reframe)", [("follow the body tracking", has("mediapipe") and has("cv2"), "run track_body.py on the clip"),
                              ("follow the face (OpenCV)", has("cv2"), pip("opencv-python-headless")),
                              ("follow the motion (no dependencies)", True, "")]),
    ]
    lines.append("")
    lines.append("Features — recommended first; ✔ = available now (details: docs/alternatives.md):")
    for name, options in features:
        lines.append(f"  {name}:")
        first_ok = next((i for i, (_, ok, _) in enumerate(options) if ok), None)
        for i, (desc, ok, hint) in enumerate(options):
            mark = "✔" if ok else "–"
            tag = " (recommended)" if i == 0 else ""
            use = "  ← use" if i == first_ok else ""
            lines.append(f"    {mark} {desc}{tag}{use}")
            if not ok and hint and i == 0:
                lines.append(f"        to enable: {hint}")
    print("\n".join(lines))
    print()
    if missing_required:
        print("MISSING (required): " + ", ".join(missing_required))
        print(json.dumps({"ok": False, "missing": missing_required}, ensure_ascii=False))
        return 1
    print("All set to edit.")
    print(json.dumps({"ok": True, "missing": []}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
