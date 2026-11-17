#!/usr/bin/env python3
"""Shows the project's scenes, durations and warnings (the same math Remotion does).

⚠️ KEEP IN SYNC with src/timeline.ts — same rule, same numbers.
   If you change one, change the other (tests/timeline_parity.py compares both).

Usage:
  python tools/timeline.py            # table
  python tools/timeline.py --json     # JSON (used by the panel)
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import mmss, normalize, project_root, read_project, round_half, setup_console  # noqa: E402

PAD_BEFORE = 0.4
PAD_AFTER = 0.6
CHARS_PER_SECOND = 15
MAX_PREVIEW_SPEED = 8
MAX_ZOOM = 1.35
MISSING_IMAGE_THRESHOLD = 0.1


def fmt(n: float) -> str:
    v = round(n * 10) / 10  # display only
    return f"{v:.1f}".rstrip("0").rstrip(".")


def badge_text(v: float) -> str:
    if v >= 10 or abs(v - round(v)) < 0.05:
        return f"{round_half(v)}×"
    return f"{fmt(v)}×"


def find_word(words: list[dict], target: str) -> int:
    pieces = [p for p in normalize(target).split(" ") if p]
    if not pieces:
        return -1
    norm = [normalize(p.get("t", "")) for p in words]
    for i in range(len(norm)):
        ok = True
        for j, pc in enumerate(pieces):
            if i + j >= len(norm):
                ok = False
                break
            n = norm[i + j]
            # the last piece may be a prefix ("batter" finds "battery")
            if (not n.startswith(pc)) if j == len(pieces) - 1 else (n != pc):
                ok = False
                break
        if ok:
            return i
    return -1


def estimate_words(text: str, duration: float) -> list[dict]:
    ps = text.split()
    weights = [len(p) + 1 for p in ps]
    total = sum(weights) or 1
    acc = 0
    out = []
    for t, w in zip(ps, weights):
        s = acc / total * duration
        acc += w
        out.append({"t": t, "s": s, "e": acc / total * duration - 0.05})
    return out


def _has_full_visual(scene: dict) -> bool:
    for o in scene.get("overlays") or []:
        t = o.get("type")
        if t == "scene3d" and (o.get("screen") or "full") == "full":
            return True
        if t == "image" and (o.get("position") or "full") == "full":
            return True
        if t == "title" and o.get("style") != "chapter":
            return True
    return False


def compute_timeline(project: dict) -> dict:
    fps = project["format"]["fps"]
    narr_cfg = project.get("narration") or {}
    pb_proj = narr_cfg.get("padBefore", PAD_BEFORE)
    pa_proj = narr_cfg.get("padAfter", PAD_AFTER)
    default_audio = project.get("originalAudio", 0)
    scenes_out: list[dict] = []
    speech: list[list[int]] = []
    general_warnings: list[str] = []
    ids: set[str] = set()
    cursor = 0

    for index, scene in enumerate(project.get("scenes", [])):
        warnings: list[str] = []
        if scene.get("id") in ids:
            warnings.append(f'duplicate id "{scene.get("id")}"')
        ids.add(scene.get("id"))
        mode = scene.get("mode") or "speedup"
        shots = scene.get("shots") or []

        natural = []
        for t in shots:
            spd = t.get("speed") or 1
            spd = spd if spd > 0 else 1
            base = t["end"] - t["start"]
            natural.append(base / spd if base > 0 else 0.0)
        for i, t in enumerate(shots):
            if not (t["end"] > t["start"]):
                warnings.append(f"shot {i + 1}: end ({t['end']}) is not greater than start ({t['start']})")
            z = max((t.get("zoom") or {}).get("from", 1), (t.get("zoom") or {}).get("to", 1))
            if z > MAX_ZOOM + 1e-9:
                warnings.append(f"shot {i + 1}: zoom {fmt(z)} above {fmt(MAX_ZOOM)} (image loses sharpness)")
            if t.get("replaceBackground") and not t.get("cutout"):
                warnings.append(f'shot {i + 1}: replaceBackground needs "cutout" (run cut_out_person.py)')
        total_natural = sum(natural)

        narr = None
        duration = total_natural
        factor = 1.0
        narration = scene.get("narration") or {}
        text = (narration.get("text") or "").strip()
        # per-scene pad (narration.padBefore/padAfter) overrides the project's
        pb = narration["padBefore"] if narration.get("padBefore") is not None else pb_proj
        pa = narration["padAfter"] if narration.get("padAfter") is not None else pa_proj
        if text:
            ok = bool(narration.get("file")) and (narration.get("duration") or 0) > 0
            audio_dur = narration["duration"] if ok else len(text) / CHARS_PER_SECOND
            if not ok:
                warnings.append(f"narration not generated (estimated duration {fmt(audio_dur)} s)")
            elif narration.get("generatedText") is not None and narration["generatedText"].strip() != text:
                warnings.append("the text changed after the narration was generated — run generate_narration.py (the audio is still the old one)")
            target = pb + audio_dur + pa
            if mode == "speedup":
                factor = total_natural / target if total_natural > target else 1.0
                duration = target
            elif mode == "cut":
                duration = target
            else:
                duration = max(total_natural, target)
            narr = {"from": round_half(pb * fps), "frames": max(1, round_half(audio_dur * fps)), "estimated": not ok}
        elif total_natural <= 0:
            overlay_end = 0.0
            for o in scene.get("overlays") or []:
                overlay_end = max(overlay_end, (o.get("at") or 0) + (o.get("duration") or 0))
            duration = overlay_end if overlay_end > 0 else 3
            if not _has_full_visual(scene):
                warnings.append("scene with no image and no narration")
        frames = max(1, round_half(duration * fps))

        calc: list[dict] = []
        t0 = 0.0
        for i, t in enumerate(shots):
            d = natural[i] / factor
            frm = round_half(t0 * fps)
            to = min(frames, round_half((t0 + d) * fps))
            t0 += d
            if natural[i] <= 0 or frm >= frames or to <= frm:
                continue
            spd = t.get("speed") or 1
            spd = spd if spd > 0 else 1
            rate = spd * factor
            if rate > MAX_PREVIEW_SPEED + 1e-9:
                warnings.append(f"shot {i + 1}: speed {badge_text(rate)} too high for the preview — use speed_up.py")
            badge = t.get("displaySpeed")
            if badge is None:
                badge = rate if rate >= 1.5 else None
            calc.append({
                "index": i, "from": frm, "frames": to - frm, "rate": rate,
                "initialCut": round_half(t["start"] * fps), "badge": badge,
                "volume": t["volume"] if t.get("volume") is not None else (0 if rate > 1.2 else default_audio),
                "frozen": False, "frozenFrame": 0, "clip": t.get("clip"),
                "start": t["start"], "end": t["end"],
            })
        if mode == "cut" and total_natural > duration + MISSING_IMAGE_THRESHOLD:
            warnings.append(f"cut mode: {fmt(total_natural - duration)} s of footage left out")

        last = calc[-1] if calc else None
        image_end = last["from"] + last["frames"] if last else 0
        if image_end < frames:
            missing = (frames - image_end) / fps
            if last:
                frozen = dict(last)
                frozen.update({"from": image_end, "frames": frames - image_end, "frozen": True,
                               "frozenFrame": last["frames"] - 1, "badge": None, "volume": 0})
                calc.append(frozen)
                if missing > MISSING_IMAGE_THRESHOLD:
                    warnings.append(f"missing footage: {fmt(missing)} s with the last frame frozen")
            elif shots or (not _has_full_visual(scene) and text):
                warnings.append(f"missing footage: {fmt(missing)} s with no shot")

        words: list[dict] = []
        if text and narr and not narr["estimated"] and narration.get("words"):
            words = [{"t": p["t"], "s": p["s"] + pb, "e": p["e"] + pb} for p in narration["words"]]
        elif text and narr:
            words = [{"t": p["t"], "s": p["s"] + pb, "e": p["e"] + pb} for p in estimate_words(text, narr["frames"] / fps)]
        elif scene.get("captions"):
            words = scene["captions"]

        def resolve(at, on_word, label):
            if on_word:
                k = find_word(words, on_word)
                if k >= 0:
                    return words[k]["s"]
                warnings.append(f'{label}: word "{on_word}" not found in the speech')
            return at if at is not None else 0

        overlays = []
        for k, ov in enumerate(scene.get("overlays") or []):
            lbl = f"overlay {k + 1} ({ov.get('type')})"
            start = resolve(ov.get("at"), ov.get("onWord"), lbl)
            frm = min(frames - 1, max(0, round_half(start * fps)))
            dur = round_half(ov["duration"] * fps) if ov.get("duration") is not None else frames - frm
            q = max(1, min(frames - frm, dur))
            oc = {"index": k, "type": ov.get("type"), "from": frm, "frames": q}
            if ov.get("type") == "list":
                items = []
                for j, it in enumerate(ov.get("items") or []):
                    if it.get("at") is not None or it.get("onWord"):
                        t_it = resolve(it.get("at"), it.get("onWord"), f"{lbl} item {j + 1}")
                    else:
                        t_it = start + 0.6 * (j + 1)
                    items.append({"text": it.get("text"), "frame": max(0, round_half(t_it * fps) - frm)})
                oc["items"] = items
            if ov.get("type") == "impactWord":
                base = next((tc for tc in calc if not tc["frozen"] and tc["from"] <= frm < tc["from"] + tc["frames"]), None)
                shot = shots[base["index"]] if base else None
                if not (shot and shot.get("cutout")):
                    warnings.append(f'{lbl}: the shot underneath has no "cutout" — the word will be in front of the person')
            overlays.append(oc)

        if narr:
            speech.append([cursor + narr["from"], cursor + narr["from"] + narr["frames"]])
        elif scene.get("captions"):
            a = b = -1
            for p in scene["captions"]:
                ps = cursor + round_half(p["s"] * fps)
                pe = cursor + round_half(p["e"] * fps)
                if a < 0:
                    a, b = ps, pe
                elif ps - b < round_half(0.6 * fps):
                    b = max(b, pe)
                else:
                    speech.append([a, b])
                    a, b = ps, pe
            if a >= 0:
                speech.append([a, min(b, cursor + frames)])

        scenes_out.append({
            "id": scene.get("id"), "name": scene.get("name"), "index": index, "start": cursor,
            "frames": frames, "factor": factor, "mode": mode, "narration": narr, "shots": calc,
            "overlays": overlays, "words": words, "warnings": warnings,
            "text": text,
        })
        cursor += frames

    if not project.get("scenes"):
        general_warnings.append("project has no scenes")
    return {"fps": fps, "width": project["format"]["width"], "height": project["format"]["height"],
            "total": max(1, cursor), "scenes": scenes_out, "speech": speech, "warnings": general_warnings}


def check_files(root: Path, project: dict, timeline: dict) -> None:
    """Extra warnings that can only be seen on disk (Remotion does not know whether the file exists)."""
    pub = root / "public"
    for sc, scene in zip(timeline["scenes"], project.get("scenes", [])):
        seen = set()
        for t in scene.get("shots") or []:
            for key in ("clip", "cutout"):
                rel = t.get(key)
                if rel and rel not in seen and not (pub / rel).is_file():
                    sc["warnings"].append(f"file does not exist: public/{rel}")
                seen.add(rel)
        file = (scene.get("narration") or {}).get("file")
        if file and not (pub / file).is_file():
            sc["warnings"].append(f"narration does not exist: public/{file}")
        for o in scene.get("overlays") or []:
            if o.get("type") == "image" and o.get("file") and not (pub / o["file"]).is_file():
                sc["warnings"].append(f"image does not exist: public/{o['file']}")
            if o.get("type") in ("skeleton", "trail", "objectInHand"):
                for t in scene.get("shots") or []:
                    name = Path(t.get("clip", "")).stem
                    if t.get("clip") and not (pub / "tracking" / f"{name}.json").is_file():
                        sc["warnings"].append(f"{o['type']}: missing tracking for {t['clip']} (run track_body.py)")
                if o.get("type") == "objectInHand" and o.get("model") and not (pub / "models3d" / o["model"]).is_file():
                    sc["warnings"].append(f"objectInHand: model does not exist: public/models3d/{o['model']}")
            if o.get("sound") and not (pub / "sfx" / f"{o['sound']}.wav").is_file():
                sc["warnings"].append(f"sound effect does not exist: public/sfx/{o['sound']}.wav")
    music = (project.get("music") or {}).get("file")
    if music and not (pub / music).is_file():
        timeline["warnings"].append(f"music track does not exist: public/{music}")


def main() -> None:
    setup_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--json", action="store_true", help="print JSON")
    ap.add_argument("--project", help="project folder (default: current)")
    args = ap.parse_args()
    root = project_root(Path(args.project) if args.project else None)
    project = read_project(root)
    timeline = compute_timeline(project)
    check_files(root, project, timeline)
    if args.json:
        print(json.dumps(timeline, ensure_ascii=False))
        return
    fps = timeline["fps"]
    print(f"{project.get('title', '')} — {timeline['width']}×{timeline['height']} @ {fps} fps")
    print(f"{'#':>3}  {'start':>8}  {'length':>7}  {'speed':>6}  scene")
    total_warnings = 0
    for sc in timeline["scenes"]:
        spd = f"{badge_text(sc['factor'])}" if sc["factor"] >= 1.05 else ""
        print(f"{sc['index'] + 1:>3}  {mmss(sc['start'] / fps):>8}  {sc['frames'] / fps:>6.1f}s  {spd:>6}  {sc['name']} [{sc['id']}]")
        for a in sc["warnings"]:
            print(f"       ⚠ {a}")
            total_warnings += 1
    for a in timeline["warnings"]:
        print(f"  ⚠ {a}")
        total_warnings += 1
    print(f"Total: {mmss(timeline['total'] / fps)} ({timeline['total']} frames) — {total_warnings} warning(s)")


if __name__ == "__main__":
    main()
