#!/usr/bin/env python3
"""Generates synthetic clips that mimic phone videos, to test the installation.

  IMG_0001.MOV  HEVC 60 fps with VARIABLE frame rate, 20 s: 8 s still (workbench) + 12 s with motion
  IMG_0002.MOV  HEVC vertical: recorded sideways with a 90° rotation metadata tag
  IMG_0003.MOV  HEVC 10-bit HDR HLG (BT.2020), 8 s
  IMG_0004.MP4  "talking-head video" (optional): image + speech with pauses and a repeated sentence.
                Needs --person-video (any video with people) and piper-tts with an English voice
                (--piper-voice path/en_US-*.onnx). Without them, it is skipped.

Usage: python generate_test_clips.py DESTINATION_FOLDER [--person-video X] [--piper-voice Y.onnx]
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

LINES = [
    ("Hey everyone! Today I'm going to show you the UPS I built for the routers here at home.", 1.6),
    ("The battery I used is twelve volts and seven.", 1.3),
    ("The battery I used is twelve volts and seven amp hours.", 2.2),
    ("Um...", 0.9),
    ("It lasts about four hours without power, with both routers on.", 1.8),
    ("At the end of the video I show the full test.", 0.8),
]


def ff(*args: str) -> None:
    exe = shutil.which("ffmpeg")
    if not exe:
        sys.exit("ffmpeg not found")
    r = subprocess.run([exe, "-hide_banner", "-loglevel", "error", "-y", "-nostdin", *args], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr[-1500:])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("destination")
    ap.add_argument("--person-video")
    ap.add_argument("--piper-voice")
    a = ap.parse_args()
    d = Path(a.destination).resolve()
    d.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp())

    # 1) still (workbench with sensor noise) + motion; 60 fps → VFR (drops frames irregularly)
    ff("-f", "lavfi", "-i", "color=c=0x6b5b45:s=1920x1080:r=60:d=8,"
       "drawbox=x=520:y=380:w=520:h=300:color=0x202020:t=fill,drawbox=x=1150:y=430:w=260:h=180:color=0x1f6f43:t=fill,"
       "drawbox=x=300:y=700:w=1300:h=40:color=0xc8743a:t=fill,noise=alls=6:allf=t",
       "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=60:d=12",
       "-f", "lavfi", "-i", "anoisesrc=color=brown:amplitude=0.04:d=20:sample_rate=48000",
       "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v];[v]select='not(eq(mod(n\\,7)\\,3))*not(eq(mod(n\\,11)\\,5))'[vv]",
       "-map", "[vv]", "-map", "2:a", "-fps_mode", "vfr", "-c:v", "libx265", "-preset", "ultrafast", "-crf", "26", "-tag:v", "hvc1",
       "-c:a", "aac", "-metadata", "creation_time=2026-11-10T10:00:00Z", str(d / "IMG_0001.MOV"))
    print("ok IMG_0001.MOV (HEVC 60 fps VFR)")

    # 2) vertical: sideways image + rotation in the metadata (the way the iPhone records)
    ff("-f", "lavfi", "-i", "testsrc=s=1920x1080:r=30:d=12",
       "-f", "lavfi", "-i", "sine=f=220:d=12:sample_rate=48000",
       "-vf", "drawtext=text='UP':x=w-tw-60:y=(h-th)/2:fontsize=120:fontcolor=white:box=1:boxcolor=black,format=yuv420p",
       "-c:v", "libx265", "-preset", "ultrafast", "-crf", "26", "-tag:v", "hvc1", "-c:a", "aac", "-shortest",
       "-metadata", "creation_time=2026-11-10T10:05:00Z", str(tmp / "sideways.mov"))
    ff("-display_rotation:v:0", "90", "-i", str(tmp / "sideways.mov"), "-c", "copy", "-tag:v", "hvc1",
       "-metadata", "creation_time=2026-11-10T10:05:00Z", str(d / "IMG_0002.MOV"))
    print("ok IMG_0002.MOV (vertical via rotation metadata)")

    # 3) HDR HLG 10-bit
    try:
        ff("-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30:d=8",
           "-vf", "zscale=tin=bt709:t=arib-std-b67:pin=bt709:p=bt2020:min=bt709:m=bt2020nc:r=tv,format=yuv420p10le",
           "-c:v", "libx265", "-preset", "ultrafast", "-crf", "24", "-tag:v", "hvc1",
           "-x265-params", "colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc",
           "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc",
           "-metadata", "creation_time=2026-11-10T10:10:00Z", str(d / "IMG_0003.MOV"))
        print("ok IMG_0003.MOV (HDR HLG)")
    except RuntimeError as e:
        print(f"– HDR skipped (ffmpeg without zscale?): {str(e).splitlines()[-1] if str(e) else ''}")

    # 4) talking-head video
    if a.person_video and a.piper_voice:
        parts = []
        for i, (sentence, pause) in enumerate(LINES):
            w = tmp / f"f{i}.wav"
            r = subprocess.run([sys.executable, "-m", "piper", "-m", a.piper_voice, "-f", str(w)], input=sentence, text=True, capture_output=True)
            if r.returncode != 0:
                print("– piper failed; talking-head video skipped:", r.stderr[-300:])
                return
            s = tmp / f"s{i}.wav"
            ff("-f", "lavfi", "-i", f"anoisesrc=color=pink:amplitude=0.002:d={pause}:sample_rate=22050", "-ac", "1", str(s))
            parts += [w, s]
        concat_list = tmp / "list.txt"
        concat_list.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
        ff("-f", "concat", "-safe", "0", "-i", str(concat_list), "-ar", "48000", "-ac", "1", str(tmp / "speech.wav"))
        ff("-stream_loop", "-1", "-i", a.person_video, "-i", str(tmp / "speech.wav"), "-map", "0:v", "-map", "1:a", "-shortest",
           "-vf", "scale=1280:960:flags=bicubic,fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
           "-c:a", "aac", "-metadata", "creation_time=2026-11-10T10:15:00Z", str(d / "IMG_0004.MP4"))
        print("ok IMG_0004.MP4 (talking head, with pauses and a repeated sentence)")
    shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
