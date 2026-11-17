#!/usr/bin/env python3
"""video-maker panel: Remotion Studio + chat with Claude Code + scenes + clips, in the browser.

Usage (inside the project folder):
  python panel/server.py                 # opens the browser on its own
  python panel/server.py --port 3210 --no-browser --no-studio

Security:
  • listens only on 127.0.0.1; every API call requires a random token generated on each run;
  • checks the Host and Origin headers (against other sites and DNS rebinding); limits the body size;
  • serves thumbnails only through a regex + validated path; strict CSP; the HTML builds everything with textContent.
  ⚠ Remotion Studio (port 3000) listens on ALL network interfaces and has no option to change that.
    On a public network (coffee shop, coworking), do not allow Node through the Windows / macOS firewall.
"""
from __future__ import annotations

import argparse
import atexit
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))
from common import (WINDOWS, is_inside, npx_exe, python_command, read_json, setup_console)  # noqa: E402
from timeline import check_files, compute_timeline  # noqa: E402

BODY_LIMIT = 64 * 1024
MAX_HISTORY = 30
RE_THUMBNAIL = re.compile(r"^analysis/thumbnails/[A-Za-z0-9._-]{1,100}/m_\d{3}\.jpg$")
RE_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
RE_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
ALLOWED_TOOLS = [
    "Read", "Edit", "Write", "Glob", "Grep",
    "Bash(python:*)", "Bash(py:*)", "Bash(python3:*)", "Bash(ffmpeg:*)", "Bash(ffprobe:*)", "Bash(npx tsc:*)",
]
# Installing things on the machine requires the user's "yes": the panel's Claude cannot run installers.
DISALLOWED_TOOLS = [
    "Bash(python -m pip:*)", "Bash(python3 -m pip:*)", "Bash(py -m pip:*)", "Bash(python -m venv:*)",
    "Bash(python3 -m venv:*)", "Bash(py -m venv:*)", "Bash(python -m ensurepip:*)", "Bash(py -m ensurepip:*)",
]
CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
                 ".svg": "image/svg+xml", ".ico": "image/x-icon"}


class State:
    def __init__(self, port: int) -> None:
        self.port = port
        self.token = secrets.token_urlsafe(32)
        self.lock = threading.Lock()
        self.events: list[dict] = []
        self.session: str | None = None
        self.claude_proc: subprocess.Popen | None = None
        self.studio_proc: subprocess.Popen | None = None
        self.studio_port: int | None = None
        self.studio_ready = False
        self.render = {"active": False, "done": 0, "total": 0, "phase": "", "file": None, "error": None}
        self.render_proc: subprocess.Popen | None = None
        self.python = python_command()
        self.stopped = False

    def event(self, type_: str, text: str, **extra) -> None:
        with self.lock:
            self.events.append({"n": len(self.events), "type": type_, "text": text, "time": time.strftime("%H:%M:%S"), **extra})


S: State = None  # type: ignore[assignment]  # created in main()


# ------------------------------------------------------------------ processes

def kill_tree(p: subprocess.Popen | None) -> None:
    if not p or p.poll() is not None:
        return
    try:
        if WINDOWS:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
        else:
            os.killpg(os.getpgid(p.pid), signal.SIGTERM)
    except Exception:  # noqa: BLE001
        try:
            p.kill()
        except Exception:  # noqa: BLE001
            pass


def group_kwargs() -> dict:
    return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if WINDOWS else {"start_new_session": True}  # type: ignore[attr-defined]


def free_port(first: int) -> int:
    for p in range(first, first + 50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", p)) != 0:
                return p
    raise RuntimeError("no free port")


def start_studio() -> None:
    port = free_port(3000)
    S.studio_port = port
    log = open(ROOT / "output" / "studio.log", "w", encoding="utf-8", errors="replace")  # noqa: SIM115
    S.studio_proc = subprocess.Popen([npx_exe(), "remotion", "studio", "--port", str(port), "--no-open"], cwd=str(ROOT),
                                     stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, **group_kwargs())

    def wait():
        for _ in range(240):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2).read(64)
                S.studio_ready = True
                return
            except Exception:  # noqa: BLE001
                if S.studio_proc and S.studio_proc.poll() is not None:
                    S.event("error", "Remotion Studio closed. See output/studio.log")
                    return
                time.sleep(0.5)
    threading.Thread(target=wait, daemon=True).start()


def shutdown() -> None:
    kill_tree(S.claude_proc)
    kill_tree(S.render_proc)
    kill_tree(S.studio_proc)


# ------------------------------------------------------------------ history (Undo)

def snapshot(label: str) -> None:
    folder = ROOT / ".history"
    folder.mkdir(exist_ok=True)
    name = time.strftime("%Y%m%d-%H%M%S") + f"-{secrets.token_hex(2)}"
    dest = folder / name
    dest.mkdir()
    shutil.copy2(ROOT / "project.json", dest / "project.json")
    shutil.copytree(ROOT / "src", dest / "src")
    (dest / "request.txt").write_text(label[:2000], encoding="utf-8")
    snaps = sorted(p for p in folder.iterdir() if p.is_dir())
    for old in snaps[:-MAX_HISTORY]:
        shutil.rmtree(old, ignore_errors=True)


def undo() -> str:
    folder = ROOT / ".history"
    snaps = sorted(p for p in folder.iterdir() if p.is_dir()) if folder.is_dir() else []
    if not snaps:
        raise ValueError("nothing to undo")
    last = snaps[-1]
    tmp = ROOT / "project.json.undo"
    shutil.copy2(last / "project.json", tmp)
    os.replace(tmp, ROOT / "project.json")
    # src/: swap file by file (Studio stays up)
    current = {p.relative_to(ROOT / "src") for p in (ROOT / "src").rglob("*") if p.is_file()}
    previous = {p.relative_to(last / "src") for p in (last / "src").rglob("*") if p.is_file()}
    for rel in previous:
        target = ROOT / "src" / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists() or target.read_bytes() != (last / "src" / rel).read_bytes():
            shutil.copy2(last / "src" / rel, target)
    for rel in current - previous:
        (ROOT / "src" / rel).unlink()
    request = (last / "request.txt").read_text(encoding="utf-8") if (last / "request.txt").exists() else ""
    shutil.rmtree(last, ignore_errors=True)
    return request


# ------------------------------------------------------------------ headless Claude

def describe_step(name: str, tool_input: dict) -> str:
    fname = Path(str(tool_input.get("file_path") or tool_input.get("path") or "")).name
    if name in ("Edit", "MultiEdit"):
        return f"Editing {fname}"
    if name == "Write":
        return f"Writing {fname}"
    if name == "Read":
        return f"Reading {fname}"
    if name in ("Glob", "Grep"):
        return "Searching the files"
    if name == "Bash":
        cmd = str(tool_input.get("command", ""))
        m = re.search(r"tools[/\\]([a-z_]+\.py)", cmd)
        if m:
            return f"Running {m.group(1)}"
        if "tsc" in cmd:
            return "Checking the code (tsc)"
        return "Running " + cmd.split()[0] if cmd.split() else "Running command"
    if name == "TodoWrite":
        return "Planning"
    return name


def build_prompt(text: str, moment: str | None) -> str:
    py = " ".join(S.python)
    lines = [
        "[Request from the video-maker panel. Follow this project's CLAUDE.md. Reply in the user's language.]",
        f"Python command on this machine: `{py}` (e.g. `{py} tools/timeline.py`).",
    ]
    if moment:
        try:
            proj = read_json(ROOT / "project.json")
            tl = compute_timeline(proj)
            p = moment.split(":")
            sec = float(p[0]) * 60 + float(p[1]) if len(p) == 2 else float(p[0])
            q = int(sec * tl["fps"])
            scene = next((c for c in tl["scenes"] if c["start"] <= q < c["start"] + c["frames"]), None)
            if scene:
                lines.append(f"Moment of the video the user is watching: {moment} — scene {scene['index'] + 1} "
                             f"\"{scene['name']}\" (id {scene['id']}), {sec - scene['start'] / tl['fps']:.1f}s after its start.")
            else:
                lines.append(f"Moment of the video the user is watching: {moment}.")
        except Exception:  # noqa: BLE001
            lines.append(f"Moment of the video the user is watching: {moment}.")
    lines += ["", "Request:", text.strip()]
    return "\n".join(lines)


def run_claude(text: str, moment: str | None) -> None:
    try:
        _run_claude(text, moment)
    except Exception as e:  # noqa: BLE001
        S.event("error", f"request failed: {type(e).__name__}: {e}")
    finally:
        S.claude_proc = None


def _run_claude(text: str, moment: str | None) -> None:
    exe = shutil.which("claude")
    if not exe:
        S.event("error", "Claude Code not found in PATH. Install it: npm install -g @anthropic-ai/claude-code")
        return
    try:
        snapshot(text)
    except Exception as e:  # noqa: BLE001
        S.event("error", f"could not save the history for Undo: {e}")
        return
    args = [exe, "-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits",
            "--allowedTools", ",".join(ALLOWED_TOOLS), "--disallowedTools", ",".join(DISALLOWED_TOOLS)]
    if S.session and RE_UUID.match(S.session):
        args += ["--resume", S.session]
    S.event("step", "Thinking…")
    t0 = time.time()
    try:
        # The request goes through STDIN, never as an argument: on Windows claude.cmd goes through cmd.exe and
        # characters like & | > ^ " would turn into commands.
        p = subprocess.Popen(args, cwd=str(ROOT), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             text=True, encoding="utf-8", errors="replace", bufsize=1, **group_kwargs())
    except OSError as e:
        S.event("error", f"could not start Claude Code: {e}")
        return
    S.claude_proc = p
    assert p.stdin and p.stdout
    try:
        p.stdin.write(build_prompt(text, moment))
        p.stdin.close()
    except OSError:
        pass
    got_result = False
    for line in p.stdout:
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        kind = ev.get("type")
        if kind == "system" and ev.get("subtype") == "init":
            sid = str(ev.get("session_id") or "")
            if RE_UUID.match(sid):
                S.session = sid
        elif kind == "assistant":
            for item in (ev.get("message") or {}).get("content") or []:
                if item.get("type") == "tool_use":
                    S.event("step", describe_step(str(item.get("name")), item.get("input") or {}))
                elif item.get("type") == "text" and item.get("text", "").strip():
                    S.event("partial", item["text"].strip()[:4000])
        elif kind == "result":
            got_result = True
            cost = ev.get("total_cost_usd")
            if ev.get("is_error"):
                S.event("error", str(ev.get("result") or ev.get("subtype") or "Claude Code error")[:4000])
            else:
                S.event("reply", str(ev.get("result") or "").strip()[:8000],
                        cost=cost, seconds=round(time.time() - t0))
    p.wait()
    if not got_result:
        if S.stopped:
            S.event("system", "Request interrupted. Use Undo if something was left half-done.")
        else:
            err = (p.stderr.read() if p.stderr else "")[-1500:]
            S.event("error", f"Claude Code finished without a reply (exit code {p.returncode}). {err.strip()}")


# ------------------------------------------------------------------ render

def run_render(fast: bool) -> None:
    args = [*S.python, str(ROOT / "tools" / "render.py")]
    if fast:
        args.append("--fast")
    S.render.update({"active": True, "done": 0, "total": 0, "phase": "Preparing…", "file": None, "error": None})
    try:
        p = subprocess.Popen(args, cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                             encoding="utf-8", errors="replace", bufsize=1, **group_kwargs())
    except OSError as e:
        S.render.update({"active": False, "error": str(e)})
        return
    S.render_proc = p
    tail: list[str] = []
    assert p.stdout
    errors: list[str] = []
    for line in p.stdout:
        line = RE_ANSI.sub("", line).strip()
        if not line:
            continue
        tail = (tail + [line])[-15:]
        if re.search(r"\b(Error|ERROR|error:)", line) and "│" not in line:
            errors = (errors + [line])[-4:]
        m = re.search(r"Rendered (\d+)/(\d+)", line)
        if m:
            S.render.update({"done": int(m.group(1)), "total": int(m.group(2)), "phase": "Rendering"})
        elif re.search(r"Encod|Stitch", line, re.I):
            S.render["phase"] = "Encoding"
        elif re.search(r"Bundl", line, re.I):
            S.render["phase"] = "Preparing"
        # tools/render.py prints "DONE: <path> (…)" when it finishes
        m = re.match(r"DONE: (.+?) \(", line)
        if m:
            S.render["file"] = Path(m.group(1)).name
    code = p.wait()
    S.render_proc = None
    if code == 3:
        text = "\n".join(l for l in tail if not l.startswith(">"))
        S.render.update({"active": False, "error": "authorization required"})
        S.event("error", text + "\nIf you agree, ask in the chat: \"you can download the Remotion browser\" and export again.")
        return
    if code != 0:
        summary = "\n".join(errors or tail[-6:])
        S.render.update({"active": False, "error": summary})
        S.event("error", "Export failed:\n" + summary)
    else:
        S.render.update({"active": False, "phase": "Done"})
        S.event("reply", f"Video exported: output/{S.render['file']}")


# ------------------------------------------------------------------ data for the panel

def scenes_data() -> dict:
    proj = read_json(ROOT / "project.json")
    tl = compute_timeline(proj)
    check_files(ROOT, proj, tl)
    fps = tl["fps"]
    scenes = []
    for sc in tl["scenes"]:
        badge = max((t["badge"] or 0 for t in sc["shots"] if not t["frozen"]), default=0)
        scenes.append({"n": sc["index"] + 1, "id": sc["id"], "name": sc["name"], "start": round(sc["start"] / fps, 2),
                       "duration": round(sc["frames"] / fps, 2), "narration": sc["text"][:140], "badge": round(badge, 1) if badge else None,
                       "warnings": sc["warnings"], "shots": len([t for t in sc["shots"] if not t["frozen"]])})
    return {"title": proj.get("title", ""), "total": round(tl["total"] / fps, 2), "scenes": scenes, "warnings": tl["warnings"]}


def clips_data() -> dict:
    idx = read_json(ROOT / "analysis" / "clips.json", {"clips": []})
    an = {a["clip"]: a for a in read_json(ROOT / "analysis" / "analysis.json", {"clips": []}).get("clips", [])}
    out = []
    for c in idx.get("clips", []):
        a = an.get(c["file"]) or {}
        thumbs = a.get("thumbnails") or []
        step = max(1, len(thumbs) // 12)
        out.append({"file": c["file"], "name": Path(c["file"]).stem, "duration": c.get("duration"), "vertical": c.get("vertical"),
                    "hdr": c.get("hdr"), "thumbnails": thumbs[::step][:12]})
    return {"clips": out}


# ------------------------------------------------------------------ HTTP

CSP_BASE = ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; "
            "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src {studio}")


class Handler(BaseHTTPRequestHandler):
    server_version = "VideoMakerPanel"
    sys_version = ""

    def log_message(self, fmt: str, *args) -> None:  # silent
        pass

    # ---- responses
    def _security_headers(self) -> None:
        studio = f"http://127.0.0.1:{S.studio_port} http://localhost:{S.studio_port}" if S.studio_port else "'none'"
        self.send_header("Content-Security-Policy", CSP_BASE.format(studio=studio))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cache-Control", "no-store")

    def _json(self, data, status: int = 200) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._security_headers()
        self.end_headers()
        self.wfile.write(body)

    def _error(self, status: int, msg: str) -> None:
        self._json({"error": msg}, status)

    # ---- validation
    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        valid = {f"127.0.0.1:{S.port}", f"localhost:{S.port}"}
        if host not in valid:
            return False
        origin = self.headers.get("Origin")
        if origin is not None and origin.lower() not in {f"http://{h}" for h in valid}:
            return False
        return True

    def _token_ok(self) -> bool:
        return secrets.compare_digest(self.headers.get("X-Video-Maker-Token") or "", S.token)

    def _body(self) -> dict:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = -1
        if n < 0 or n > BODY_LIMIT:
            raise ValueError("body too large")
        if (self.headers.get("Content-Type") or "").split(";")[0].strip() != "application/json":
            raise ValueError("use application/json")
        raw = self.rfile.read(n) if n else b"{}"
        data = json.loads(raw.decode("utf-8") or "{}")
        if not isinstance(data, dict):
            raise ValueError("invalid JSON")
        return data

    # ---- GET
    def do_GET(self) -> None:  # noqa: N802
        if not self._host_ok():
            return self._error(403, "host/origin not allowed")
        url = urllib.parse.urlsplit(self.path)
        route = url.path
        if route in ("/", "/index.html"):
            return self._static("index.html")
        if route.startswith("/static/"):
            name = route[len("/static/"):]
            if not re.fullmatch(r"[a-z0-9_-]+\.(js|css|svg|ico)", name):
                return self._error(404, "not found")
            return self._static(name)
        if not route.startswith("/api/"):
            return self._error(404, "not found")
        if not self._token_ok():
            return self._error(403, "invalid token")
        q = urllib.parse.parse_qs(url.query)
        try:
            if route == "/api/state":
                snaps = len([p for p in (ROOT / ".history").iterdir() if p.is_dir()]) if (ROOT / ".history").is_dir() else 0
                return self._json({
                    "studio": f"http://localhost:{S.studio_port}" if S.studio_port else None,
                    "studioReady": S.studio_ready, "busy": S.claude_proc is not None, "session": bool(S.session),
                    "undo": snaps, "render": S.render, "python": " ".join(S.python),
                })
            if route == "/api/events":
                since = int((q.get("since") or ["0"])[0])
                with S.lock:
                    return self._json({"events": S.events[since:], "busy": S.claude_proc is not None})
            if route == "/api/scenes":
                return self._json(scenes_data())
            if route == "/api/clips":
                return self._json(clips_data())
            if route == "/api/thumbnail":
                fname = (q.get("file") or [""])[0]
                if not RE_THUMBNAIL.fullmatch(fname):
                    return self._error(400, "invalid thumbnail")
                path = ROOT / fname
                if not is_inside(path, ROOT / "analysis" / "thumbnails") or not path.is_file():
                    return self._error(404, "not found")
                data = path.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(data)))
                self._security_headers()
                self.end_headers()
                self.wfile.write(data)
                return
        except Exception as e:  # noqa: BLE001
            return self._error(500, f"{type(e).__name__}: {e}")
        return self._error(404, "unknown route")

    def _static(self, name: str) -> None:
        path = HERE / "static" / name
        if not is_inside(path, HERE / "static") or not path.is_file():
            return self._error(404, "not found")
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", CONTENT_TYPES.get(path.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self._security_headers()
        self.end_headers()
        self.wfile.write(data)

    # ---- POST
    def do_POST(self) -> None:  # noqa: N802
        if not self._host_ok():
            return self._error(403, "host/origin not allowed")
        if not self._token_ok():
            return self._error(403, "invalid token")
        route = urllib.parse.urlsplit(self.path).path
        try:
            data = self._body()
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as e:
            return self._error(413 if "too large" in str(e) else 400, str(e))
        try:
            if route == "/api/request":
                text = str(data.get("text") or "").strip()
                moment = str(data.get("moment") or "").strip() or None
                if moment and not re.fullmatch(r"\d{1,3}(:\d{1,2}(\.\d+)?)?", moment):
                    moment = None
                if not text:
                    return self._error(400, "empty request")
                if len(text) > 8000:
                    return self._error(413, "request too long")
                if S.claude_proc is not None:
                    return self._error(409, "a request is already in progress — wait or click Stop")
                S.claude_proc = True  # type: ignore[assignment]  # reserve before the thread starts
                S.stopped = False
                S.event("user", text, moment=moment)
                threading.Thread(target=run_claude, args=(text, moment), daemon=True).start()
                return self._json({"ok": True})
            if route == "/api/stop":
                if isinstance(S.claude_proc, subprocess.Popen):
                    S.stopped = True
                    kill_tree(S.claude_proc)
                return self._json({"ok": True})
            if route == "/api/new-conversation":
                if S.claude_proc is not None:
                    return self._error(409, "wait for the current request to finish")
                S.session = None
                S.event("system", "New conversation: Claude does not remember the previous requests.")
                return self._json({"ok": True})
            if route == "/api/undo":
                if S.claude_proc is not None:
                    return self._error(409, "wait for the current request to finish (or click Stop)")
                request = undo()
                S.event("system", f"Undone: \"{request[:120]}\"")
                return self._json({"ok": True, "request": request})
            if route == "/api/export":
                if S.render["active"]:
                    return self._error(409, "an export is already in progress")
                fast = data.get("type") != "final"
                S.render["active"] = True
                threading.Thread(target=run_render, args=(fast,), daemon=True).start()
                return self._json({"ok": True})
            if route == "/api/cancel-export":
                kill_tree(S.render_proc)
                return self._json({"ok": True})
            if route == "/api/open-output":
                folder = ROOT / "output"
                if WINDOWS:
                    os.startfile(str(folder))  # type: ignore[attr-defined]
                else:
                    subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(folder)],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return self._json({"ok": True})
        except ValueError as e:
            return self._error(400, str(e))
        except Exception as e:  # noqa: BLE001
            return self._error(500, f"{type(e).__name__}: {e}")
        return self._error(404, "unknown route")


def main() -> None:
    global S
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=3210)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--no-studio", action="store_true")
    ap.add_argument("--token", help=argparse.SUPPRESS)  # for automated tests only
    a = ap.parse_args()
    port = free_port(a.port)
    S = State(port)
    if a.token:
        S.token = a.token
    (ROOT / "output").mkdir(exist_ok=True)
    if not a.no_studio:
        start_studio()
    atexit.register(shutdown)
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    srv.daemon_threads = True
    url = f"http://127.0.0.1:{port}/#t={S.token}"
    print(f"Panel: {url}")
    print("(close with Ctrl+C — Remotion Studio closes with it)")
    if S.studio_port:
        print(f"⚠ Remotion Studio (port {S.studio_port}) accepts connections from other machines on the network. "
              "On a public network, do not allow Node through the firewall.")
    if not a.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        shutdown()


if __name__ == "__main__":
    main()
