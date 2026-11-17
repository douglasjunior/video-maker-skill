#!/usr/bin/env python3
"""Exports the video with Remotion.

  python tools/render.py                      # final video, output/<title>.mp4 (CRF 18)
  python tools/render.py --fast               # draft: half resolution, CRF 28
  python tools/render.py --segment 1:20 1:45  # only a segment (s or mm:ss)
  python tools/render.py --composition Short-battery-hook
  python tools/render.py --gl swangle         # machine without a GPU / 3D scene coming out black
  python tools/render.py --prepare-browser --download   # 1st time, with authorization (~100 MB)

Remotion's output ("Rendered x/y" lines etc.) is passed through so the panel can show progress.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (fail, media_duration, npx_exe, parse_time, project_root, read_project,  # noqa: E402
                    round_half, safe_name, setup_console)
from timeline import compute_timeline  # noqa: E402


def remotion_browser_installed(root: Path) -> bool:
    folder = root / "node_modules" / ".remotion"
    names = {"chrome-headless-shell", "chrome-headless-shell.exe", "headless_shell", "headless_shell.exe"}
    return folder.is_dir() and any(p.is_file() and p.name in names for p in folder.rglob("*"))


def total_memory() -> int:
    try:
        if os.name == "nt":
            import ctypes

            class M(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong),
                            ("ullAvailPhys", ctypes.c_ulonglong), ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                            ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong), ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]
            m = M()
            m.dwLength = ctypes.sizeof(M)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))  # type: ignore[attr-defined]
            return int(m.ullTotalPhys)
        return int(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES"))
    except Exception:  # noqa: BLE001
        return 8 * 1024 ** 3


def video_cache(mb: int | None) -> int:
    if mb:
        return mb * 1024 * 1024
    return max(512 * 1024 ** 2, min(4 * 1024 ** 3, total_memory() // 6))


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fast", action="store_true", help="draft: --scale 0.5 and CRF 28")
    ap.add_argument("--segment", nargs=2, metavar=("START", "END"))
    ap.add_argument("--composition", default="Video")
    ap.add_argument("--output", help="output file (default output/<title>[-draft].mp4)")
    ap.add_argument("--gl", choices=["angle", "swangle", "egl", "swiftshader", "vulkan", "angle-egl"], help="OpenGL renderer")
    ap.add_argument("--browser", help="path to a local Chrome/Chromium (or the VIDEO_MAKER_BROWSER variable)")
    ap.add_argument("--prepare-browser", action="store_true", help="only installs the render browser (use with --download)")
    ap.add_argument("--download", action="store_true", help="authorizes Remotion to download Chrome Headless Shell (~100 MB) the 1st time")
    ap.add_argument("--cache-mb", type=int, help="Remotion video frame cache in MB (default: 1/6 of RAM)")
    ap.add_argument("--concurrency", help="frames in parallel (e.g. 4 or 50%%)")
    a = ap.parse_args()

    root = project_root()
    if a.prepare_browser:
        if remotion_browser_installed(root):
            print("Remotion's render browser is already installed.")
            return
        if not a.download:
            from common import PendingDownload, ask_authorization
            ask_authorization([PendingDownload("Remotion's Chrome Headless Shell (used only for rendering)", "~100 MB",
                                               "remotion.media / Google storage", str(root / "node_modules" / ".remotion"))])
        r = subprocess.run([npx_exe(), "remotion", "browser", "ensure"], cwd=str(root))
        sys.exit(r.returncode)
    project = read_project(root)
    fps = project["format"]["fps"]
    if a.composition == "Video":
        total = compute_timeline(project)["total"]
    else:
        sid = a.composition.removeprefix("Short-")
        s = next((x for x in project.get("shorts", []) if x["id"].replace(" ", "-") == sid or x["id"] == sid), None)
        total = round_half((s["end"] - s["start"]) * fps) if s else 10 ** 9
    name = safe_name(project.get("title") or "video").lower()
    if a.composition != "Video":
        name += "-" + safe_name(a.composition).lower()
    if a.fast:
        name += "-draft"
    args = [npx_exe(), "remotion", "render", a.composition]
    if a.segment:
        q0 = max(0, round_half(parse_time(a.segment[0]) * fps))
        q1 = min(total - 1, round_half(parse_time(a.segment[1]) * fps) - 1)
        if q1 <= q0:
            fail("invalid segment")
        args.append(f"--frames={q0}-{q1}")
        name += f"-segment-{q0}-{q1}"
    output = Path(a.output) if a.output else root / "output" / f"{name}.mp4"
    output.parent.mkdir(parents=True, exist_ok=True)
    args.append(str(output))
    args += ["--codec=h264", "--audio-codec=aac", "--audio-bitrate=192k", "--pixel-format=yuv420p"]
    if a.fast:
        args += ["--scale=0.5", "--crf=28", "--jpeg-quality=70"]
    else:
        args += ["--crf=18"]
    if a.gl:
        args.append(f"--gl={a.gl}")
    if a.concurrency:
        args.append(f"--concurrency={a.concurrency}")
    # Remotion's compositor caches video frames (default: half the RAM). With the Studio open at the
    # same time this can run out of memory (process killed with SIGKILL). We cap it at 1/6 of RAM, between 512 MB and 4 GB.
    args.append(f"--offthreadvideo-cache-size-in-bytes={video_cache(a.cache_mb)}")
    # network that blocks the Chrome Headless Shell download (remotion.media): point to a local Chrome/Chromium
    browser = a.browser or os.environ.get("VIDEO_MAKER_BROWSER")
    if browser:
        args.append(f"--browser-executable={browser}")
    elif not remotion_browser_installed(root) and not a.download:
        from common import PendingDownload, ask_authorization
        ask_authorization([PendingDownload("Remotion's Chrome Headless Shell (used only for rendering)", "~100 MB",
                                           "remotion.media / Google storage", str(root / "node_modules" / ".remotion"))],
                          "Alternative without a download: --browser PATH_TO_INSTALLED_CHROME.")
    print("> " + " ".join(Path(x).name if i == 0 else x for i, x in enumerate(args)), flush=True)
    t0 = time.time()
    env = dict(os.environ, FORCE_COLOR="0")
    proc = subprocess.Popen(args, cwd=str(root), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
                            text=True, encoding="utf-8", errors="replace", bufsize=1)
    assert proc.stdout
    for line in proc.stdout:
        print(line.rstrip("\n").replace("\r", "\n"), flush=True)
    if proc.wait() != 0:
        fail("the render failed. If it is a 3D/WebGL scene, try: --gl swangle (see docs/README)")
    d = media_duration(output)
    print(f"DONE: {output} ({d:.1f}s of video, {output.stat().st_size / 1e6:.1f} MB, in {time.time() - t0:.0f}s)")


if __name__ == "__main__":
    main()
