"""Functions shared by the video-maker tools.

Standard library only. External commands always use an argument list (never shell=True).
Works the same on Windows, macOS and Linux.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
from pathlib import Path
from typing import Any, Iterable, NoReturn, Sequence  # noqa: F401

WINDOWS = os.name == "nt"
VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".3gp", ".webm", ".mts", ".m2ts"}
AUDIO_EXTENSIONS = {".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus"}
DEFAULT_LANGUAGE = "en"


# ------------------------------------------------------------------ console

def setup_console() -> None:
    """UTF-8 console output (Windows cmd/PowerShell uses cp1252/cp850 by default)."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:
            pass


def fail(msg: str, code: int = 1) -> NoReturn:
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(code)


def round_half(x: float) -> int:
    """Rounds like Math.floor(x + 0.5) in timeline.ts (Python's round() is banker's rounding)."""
    return int(math.floor(x + 0.5))


# ------------------------------------------------------------------ download authorization

class PendingDownload(Exception):
    """A model needs to be downloaded and the user has not authorized it yet (--download)."""

    def __init__(self, what: str, size: str, source: str, destination: str) -> None:
        super().__init__(f"{what} ({size}) is not on this machine")
        self.what, self.size, self.source, self.destination = what, size, source, destination


def ask_authorization(pending: list[PendingDownload], extra: str = "") -> "NoReturn":  # type: ignore[name-defined]
    """Nothing is downloaded without the user's authorization: explains what is missing and exits with code 3."""
    print("AUTHORIZATION REQUIRED — nothing was downloaded.", file=sys.stderr)
    for p in pending:
        print(f"  • {p.what}: {p.size}, from {p.source}\n    goes to {p.destination}", file=sys.stderr)
    if extra:
        print(f"  {extra}", file=sys.stderr)
    print("  Ask the user. If they authorize it, run the SAME command again with --download.", file=sys.stderr)
    sys.exit(3)


# ------------------------------------------------------------------ project

def project_root(start: Path | None = None) -> Path:
    """Finds the project folder (the one with project.json), walking up from the cwd or from this tool."""
    candidates = [Path(start or Path.cwd()).resolve(), Path(__file__).resolve().parent]
    for base in candidates:
        for p in [base, *base.parents]:
            if (p / "project.json").is_file() and (p / "src").is_dir():
                return p
    fail("could not find project.json. Run the tool from inside the project folder.")


def read_json(path: Path, default: Any = None) -> Any:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        if default is not None:
            return default
        raise


def write_atomic(path: Path, content: str) -> None:
    """Writes to a temp file in the same folder and swaps it in with os.replace (never leaves a half-written file).

    On Windows the file may be briefly held open by the Studio (watcher): retries.
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        try:
            os.chmod(tmp, 0o644)  # mkstemp creates with 600
        except OSError:
            pass
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        for attempt in range(10):
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                if attempt == 9:
                    raise
                time.sleep(0.15 * (attempt + 1))
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def save_json(path: Path, data: Any) -> None:
    write_atomic(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def read_project(root: Path) -> dict:
    try:
        return read_json(root / "project.json")
    except json.JSONDecodeError as e:
        fail(f"invalid project.json (line {e.lineno}, column {e.colno}): {e.msg}")


def save_project(root: Path, project: dict) -> None:
    save_json(root / "project.json", project)


def find_scene(project: dict, scene_id: str) -> dict:
    for c in project.get("scenes", []):
        if c.get("id") == scene_id:
            return c
    fail(f'scene "{scene_id}" does not exist in project.json')


def project_language(root: Path | None = None) -> str:
    """Narration language of the project (project.json → narration.language, ISO 639-1), default "en".

    Never fails: a missing or invalid project.json just returns the default.
    """
    try:
        base = root if root is not None else project_root()
        project = read_json(Path(base) / "project.json", {})
        lang = ((project or {}).get("narration") or {}).get("language")
        if isinstance(lang, str) and lang.strip():
            return lang.strip().lower()
    except (OSError, ValueError, SystemExit, AttributeError):
        pass
    return DEFAULT_LANGUAGE


# ------------------------------------------------------------------ .env

def read_env(root: Path) -> dict[str, str]:
    """Reads KEY=VALUE from .env (no dependencies). Environment variables take precedence."""
    values: dict[str, str] = {}
    file = root / ".env"
    if file.is_file():
        for line in file.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip().removeprefix("export ").strip()
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
                v = v[1:-1]
            values[k] = v
    for k in set(values) | {"ELEVENLABS_API_KEY", "ELEVENLABS_VOICE"}:
        if os.environ.get(k):
            values[k] = os.environ[k]
    return values


# ------------------------------------------------------------------ names and paths

def safe_name(name: str, max_len: int = 80) -> str:
    """'Cópia de IMG 0001 (2).MOV' -> 'Copia_de_IMG_0001_2' (no accents, spaces or symbols)."""
    base = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii")
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._-")
    base = re.sub(r"_+", "_", base)
    return (base or "file")[:max_len]


def is_inside(path: Path | str, base: Path | str) -> bool:
    """True if `path` (resolved, following links) is inside `base`."""
    try:
        c = Path(path).resolve()
        b = Path(base).resolve()
        return os.path.commonpath([str(c), str(b)]) == str(b)
    except (ValueError, OSError):
        return False


def require_inside(path: Path | str, base: Path | str, label: str = "file") -> Path:
    if not is_inside(path, base):
        fail(f"{label} outside the allowed folder: {path}")
    return Path(path).resolve()


def public_path(root: Path, relative: str) -> Path:
    """Turns 'clips/x.mp4' (as it appears in project.json) into the real path under public/."""
    return require_inside(root / "public" / relative, root / "public", "media file")


def relative_to_public(root: Path, path: Path) -> str:
    return Path(path).resolve().relative_to((root / "public").resolve()).as_posix()


# ------------------------------------------------------------------ executables

def find_executable(name: str) -> str | None:
    """shutil.which honoring PATHEXT (npx.cmd, claude.cmd on Windows)."""
    return shutil.which(name)


def npx_exe() -> str:
    exe = find_executable("npx.cmd" if WINDOWS else "npx") or find_executable("npx")
    if not exe:
        fail("npx not found. Install Node.js 18+ (run check_environment.py).")
    return exe


def python_command() -> list[str]:
    """The right Python command on this system (ignores the fake Microsoft Store shortcut)."""
    if WINDOWS:
        for name in ("py", "python", "python3"):
            exe = shutil.which(name)
            if not exe or "WindowsApps" in exe:
                continue
            try:
                r = subprocess.run([exe, "-c", "import sys;print(sys.version_info[:2]>=(3,9))"], capture_output=True, text=True, timeout=15)
                if r.returncode == 0 and "True" in r.stdout:
                    return [name]
            except (OSError, subprocess.TimeoutExpired):
                continue
        return [sys.executable]
    for name in ("python3", "python"):
        if shutil.which(name):
            return [name]
    return [sys.executable]


def run(args: Sequence[str], check: bool = True, **kw: Any) -> subprocess.CompletedProcess:
    """subprocess.run with an argument list, UTF-8 text output and a readable error message."""
    kw.setdefault("capture_output", True)
    kw.setdefault("text", True)
    kw.setdefault("encoding", "utf-8")
    kw.setdefault("errors", "replace")
    r = subprocess.run(list(args), **kw)
    if check and r.returncode != 0:
        tail = (r.stderr or "")[-1500:]
        raise RuntimeError(f"command failed ({r.returncode}): {Path(args[0]).name} ...\n{tail}")
    return r


def require_ffmpeg() -> tuple[str, str]:
    ff = find_executable("ffmpeg")
    fp = find_executable("ffprobe")
    if not ff or not fp:
        fail("ffmpeg/ffprobe not found in PATH. Run check_environment.py to see how to install them.")
    return ff, fp


def ffprobe(path: Path) -> dict:
    _, fp = require_ffmpeg()
    r = run([fp, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)])
    return json.loads(r.stdout or "{}")


def media_duration(path: Path) -> float:
    info = ffprobe(path)
    try:
        return float(info["format"]["duration"])
    except (KeyError, ValueError):
        for s in info.get("streams", []):
            if s.get("duration"):
                return float(s["duration"])
    return 0.0


def fraction(txt: str | None) -> float:
    if not txt or txt in ("0/0", "N/A"):
        return 0.0
    if "/" in txt:
        a, b = txt.split("/", 1)
        try:
            return float(a) / float(b) if float(b) else 0.0
        except ValueError:
            return 0.0
    try:
        return float(txt)
    except ValueError:
        return 0.0


# ------------------------------------------------------------------ text

def normalize(s: str) -> str:
    """Same as normalize() in timeline.ts."""
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-z0-9]+", " ", s.lower())
    return s.strip()


def hash_of(*parts: Any) -> str:
    h = hashlib.sha256()
    for p in parts:
        h.update(json.dumps(p, ensure_ascii=False, sort_keys=True).encode("utf-8"))
        h.update(b"\x00")
    return h.hexdigest()[:16]


def mmss(seconds: float) -> str:
    seconds = max(0.0, seconds)
    m, s = divmod(seconds, 60)
    if m >= 60:
        h, m = divmod(m, 60)
        return f"{int(h)}:{int(m):02d}:{s:04.1f}"
    return f"{int(m):02d}:{s:04.1f}"


def parse_time(txt: str) -> float:
    """Accepts '75', '75.5', '1:15', '01:15.5', '1:02:03'."""
    txt = txt.strip().replace(",", ".")
    parts = txt.split(":")
    try:
        total = 0.0
        for p in parts:
            total = total * 60 + float(p)
        return total
    except ValueError:
        fail(f"invalid time: {txt!r} (use seconds or mm:ss)")


def batches(seq: Iterable[Any], n: int):
    batch = []
    for x in seq:
        batch.append(x)
        if len(batch) == n:
            yield batch
            batch = []
    if batch:
        yield batch
