#!/usr/bin/env python3
"""Checks that src/timeline.ts and tools/timeline.py produce the SAME numbers.

Usage (in the project folder): python tests/timeline_parity.py [project.json ...]
With no arguments it uses the current project.json + synthetic cases (speedup/cut/free modes, missing footage,
onWord, list, high speed, narration not generated, talking-head video with captions).
"""
from __future__ import annotations

import copy
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from timeline import compute_timeline  # noqa: E402


def cases() -> list[dict]:
    base = {"version": 1, "title": "t", "format": {"width": 1920, "height": 1080, "fps": 30}, "scenes": []}
    words = [{"t": w, "s": 0.3 * k, "e": 0.3 * k + 0.25} for k, w in enumerate("I plugged the battery into the charger now.".split())]
    scenes = [
        {"id": "a", "name": "speedup", "shots": [{"clip": "c.mp4", "start": 0, "end": 20}, {"clip": "c.mp4", "start": 30, "end": 37.3, "speed": 2}],
         "narration": {"text": "x" * 40, "file": "n.mp3", "duration": 2.37, "words": words},
         "overlays": [{"type": "highlight", "x": 0.5, "y": 0.5, "onWord": "battery", "duration": 1.1},
                      {"type": "list", "items": [{"text": "a", "onWord": "charg"}, {"text": "b"}, {"text": "c", "at": 1.7}]},
                      {"type": "title", "text": "t", "onWord": "nonexistent"}]},
        {"id": "b", "name": "cut", "mode": "cut", "shots": [{"clip": "c.mp4", "start": 1.11, "end": 9.97}], "narration": {"text": "y" * 50, "file": "n.mp3", "duration": 3.333}},
        {"id": "b2", "name": "per-scene pad", "shots": [{"clip": "c.mp4", "start": 0, "end": 9}], "narration": {"text": "I plugged the battery.", "file": "n.mp3", "duration": 2.0, "words": words[:4], "padBefore": 0.15, "padAfter": 0.25, "generatedText": "I plugged the old battery."},
         "overlays": [{"type": "highlight", "x": 0.4, "y": 0.4, "onWord": "battery"}]},
        {"id": "c", "name": "short free", "mode": "free", "shots": [{"clip": "c.mp4", "start": 0, "end": 1.5, "zoom": {"from": 1, "to": 1.5}}], "narration": {"text": "z" * 61}},
        {"id": "d", "name": "no narration", "shots": [{"clip": "c.mp4", "start": 2, "end": 40, "speed": 9.5}, {"clip": "c.mp4", "start": 5, "end": 5}]},
        {"id": "e", "name": "empty", "shots": [], "overlays": [{"type": "scene3d", "scene": "X", "at": 0, "duration": 4.2}]},
        {"id": "f", "name": "talking", "mode": "free", "shots": [{"clip": "f.mp4", "start": 0.85, "end": 4.2, "volume": 1}, {"clip": "f.mp4", "start": 6.1, "end": 9}],
         "captions": [{"t": "one", "s": 0.1, "e": 0.4}, {"t": "two", "s": 0.5, "e": 0.9}, {"t": "three", "s": 2.0, "e": 2.3}, {"t": "four", "s": 4.1, "e": 4.6}],
         "overlays": [{"type": "impactWord", "text": "X", "onWord": "three", "duration": 1}]},
        {"id": "a", "name": "duplicate id", "shots": [{"clip": "c.mp4", "start": 0, "end": 3.333, "displaySpeed": 20}]},
    ]
    p1 = copy.deepcopy(base)
    p1["scenes"] = scenes
    p2 = copy.deepcopy(p1)
    p2["format"]["fps"] = 24
    p2["narration"] = {"padBefore": 0.25, "padAfter": 1.0}
    p3 = copy.deepcopy(p1)
    p3["format"]["fps"] = 60
    return [p1, p2, p3]


def summary(l: dict) -> dict:
    return {
        "total": l["total"],
        "speech": [list(x) for x in l["speech"]],
        "scenes": [{
            "start": c["start"], "frames": c["frames"], "factor": round(c["factor"], 6),
            "narr": None if not c["narration"] else [c["narration"]["from"], c["narration"]["frames"], c["narration"]["estimated"]],
            "shots": [[t["index"], t["from"], t["frames"], round(t["rate"], 6), t["initialCut"], None if t["badge"] is None else round(t["badge"], 6), t["volume"], t["frozen"], t["frozenFrame"]] for t in c["shots"]],
            "overlays": [[o["index"], o["from"], o["frames"], [i["frame"] for i in o.get("items") or []]] for o in c["overlays"]],
            "words": [[p["t"], round(p["s"], 6), round(p["e"], 6)] for p in c["words"]],
            "warnings": c["warnings"],
        } for c in l["scenes"]],
    }


def main() -> int:
    projects = [json.loads(Path(a).read_text(encoding="utf-8")) for a in sys.argv[1:]] or [json.loads((ROOT / "project.json").read_text(encoding="utf-8")), *cases()]
    with tempfile.TemporaryDirectory() as d:
        js = Path(d) / "timeline.cjs"
        esbuild = ROOT / "node_modules" / ".bin" / ("esbuild.cmd" if sys.platform == "win32" else "esbuild")
        subprocess.run([str(esbuild), str(ROOT / "src" / "timeline.ts"), "--bundle", "--platform=node", "--format=cjs", f"--outfile={js}", "--log-level=error"], check=True)
        input_file = Path(d) / "input.json"
        input_file.write_text(json.dumps(projects, ensure_ascii=False), encoding="utf-8")
        code = ("const m=require(process.argv[1]);const ps=JSON.parse(require('fs').readFileSync(process.argv[2],'utf8'));"
                "process.stdout.write(JSON.stringify(ps.map(p=>{const l=m.computeTimeline(p);"
                "return {total:l.total,speech:l.speech,scenes:l.scenes.map(c=>({start:c.start,frames:c.frames,factor:c.factor,narration:c.narration,"
                "shots:c.shots.map(t=>({...t,shot:undefined})),overlays:c.overlays.map(o=>({index:o.index,from:o.from,frames:o.frames,items:o.items})),words:c.words,warnings:c.warnings}))}})))")
        r = subprocess.run(["node", "-e", code, str(js), str(input_file)], capture_output=True, text=True, encoding="utf-8", check=True)
        ts = json.loads(r.stdout)
    failures = 0
    for k, (p, t) in enumerate(zip(projects, ts)):
        a, b = summary(compute_timeline(p)), summary(t)
        if a != b:
            failures += 1
            print(f"✖ case {k}: DIFFERENT")
            for ca, cb in zip(a["scenes"], b["scenes"]):
                for key in ca:
                    if ca[key] != cb[key]:
                        print(f"   {key}: py={ca[key]}\n   {' ' * len(key)}  ts={cb[key]}")
            if a["speech"] != b["speech"]:
                print(f"   speech py={a['speech']} ts={b['speech']}")
        else:
            print(f"✔ case {k}: {len(a['scenes'])} scenes, {a['total']} frames, {sum(len(c['warnings']) for c in a['scenes'])} warnings — identical")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
