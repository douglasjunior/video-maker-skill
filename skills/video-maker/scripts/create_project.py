#!/usr/bin/env python3
"""Creates a new video project from the video-maker skill template.

Copies the template project (Remotion + tools + panel) and the guides (docs/).
Dependencies (npm ci: ~300 MB inside the project folder, nothing global) are only installed with --install,
after the user authorizes it.

Usage:
  python create_project.py "C:/Users/me/Videos/DIY UPS" --title "DIY UPS for routers"
  python create_project.py ~/videos/ups --vertical --install   # 1080×1920 project, installing right away
  python create_project.py ~/videos/ups --fps 60 --language pt
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
TEMPLATE = SKILL / "assets" / "template"
IGNORE = shutil.ignore_patterns("node_modules", "output", ".history", "__pycache__", "*.pyc", ".env", "*.partial*")


def main() -> int:
    for f in (sys.stdout, sys.stderr):
        try:
            f.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:
            pass
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("destination", help="folder for the new project (may contain spaces and accents)")
    ap.add_argument("--title", default="New video")
    ap.add_argument("--fps", type=int, default=30, choices=[24, 25, 30, 50, 60])
    ap.add_argument("--vertical", action="store_true", help="1080×1920 instead of 1920×1080")
    ap.add_argument("--4k", dest="k4", action="store_true", help="3840×2160 (much slower render)")
    ap.add_argument("--language", help='narration/caption language, ISO 639-1 code (e.g. "en", "pt", "es"). '
                                       'Saved in project.json → narration.language (default "en")')
    ap.add_argument("--install", action="store_true",
                    help="runs npm ci (≈300 MB in the project's node_modules/) — only after the user authorizes it")
    a = ap.parse_args()

    destination = Path(a.destination).expanduser().resolve()
    if destination.exists() and any(destination.iterdir()):
        if (destination / "project.json").exists():
            print(f"ERROR: a project already exists in {destination}. Choose another folder.", file=sys.stderr)
        else:
            print(f"ERROR: the folder {destination} is not empty.", file=sys.stderr)
        return 1
    if not TEMPLATE.is_dir():
        print(f"ERROR: template not found at {TEMPLATE}", file=sys.stderr)
        return 1

    shutil.copytree(TEMPLATE, destination, ignore=IGNORE, dirs_exist_ok=True)
    (destination / "docs").mkdir(exist_ok=True)
    for md in (SKILL / "references").glob("*.md"):
        shutil.copy2(md, destination / "docs" / md.name)
    shutil.copy2(HERE / "check_environment.py", destination / "tools" / "check_environment.py")
    for folder in ("raw", "analysis", "output", "public/clips", "public/narration", "public/music", "public/images",
                   "public/models3d", "public/cutouts", "public/timelapse"):
        (destination / folder).mkdir(parents=True, exist_ok=True)

    file = destination / "project.json"
    project = json.loads(file.read_text(encoding="utf-8"))
    project["title"] = a.title
    width, height = (3840, 2160) if a.k4 else (1920, 1080)
    if a.vertical:
        width, height = 1080, 1920
    project["format"] = {"width": width, "height": height, "fps": a.fps}
    if a.language:
        narration = project.get("narration")
        if not isinstance(narration, dict):
            narration = project["narration"] = {}
        narration["language"] = a.language.strip().lower()
    file.write_text(json.dumps(project, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Project created at {destination}")

    if not a.install:
        print("\nDependencies NOT installed (authorization missing). With the user's OK, run in the project folder:")
        print("  npm ci            (≈300 MB in node_modules/, only in this folder)")
    else:
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm") or shutil.which("npm")
        if not npm:
            print("WARNING: npm not found — install Node.js and run `npm ci` in the project folder.")
        else:
            print("Installing dependencies (npm ci)… this may take 1–3 minutes.", flush=True)
            r = subprocess.run([npm, "ci", "--no-fund", "--no-audit"], cwd=str(destination))
            if r.returncode != 0:
                print("ERROR: npm ci failed. Run it again in the project folder and read the message.", file=sys.stderr)
                return 1
    print("\nNext steps:")
    if not a.install:
        print("  0. Install the project dependencies (npm ci), with the user's authorization")
    print(f"  1. Copy the videos from the phone to: {destination / 'raw'}")
    print("  2. python tools/prepare_clips.py && python tools/analyze_clips.py")
    print("  3. python panel/server.py   (opens the panel in the browser)")
    print(json.dumps({"project": str(destination)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
