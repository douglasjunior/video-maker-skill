#!/usr/bin/env python3
"""VideoMaMa worker — runs INSIDE VideoMaMa's Python environment (torch + diffusers + CUDA).

Called by tools/cut_out_person.ts (engine "videomama"); don't use it directly. Reads frames and masks (PNG) from two
folders, processes them in windows of N frames with overlap (linear blend at the seams) and writes the alpha
(grayscale PNG) to another folder, with the same name as the frame.

VideoMaMa: github.com/cvlab-kaist/VideoMaMa — code CC BY-NC 4.0 (NON-commercial use),
weights under the Stability AI Community License.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True, help="folder of the VideoMaMa clone (with checkpoints/)")
    ap.add_argument("--frames", required=True)
    ap.add_argument("--masks", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--width", type=int, default=1024)
    ap.add_argument("--height", type=int, default=576)
    ap.add_argument("--window", type=int, default=16)
    ap.add_argument("--overlap", type=int, default=4, help="frames shared by consecutive windows (blended)")
    ap.add_argument("--base", default=None, help="SVD img2vid-xt (default: <repo>/checkpoints/stable-video-diffusion-img2vid-xt)")
    ap.add_argument("--unet", default=None, help="VideoMaMa checkpoint (default: <repo>/checkpoints/VideoMaMa)")
    a = ap.parse_args()

    repo = Path(a.repo).resolve()
    sys.path.insert(0, str(repo))
    import numpy as np  # type: ignore
    import torch  # type: ignore
    from PIL import Image  # type: ignore
    from pipeline_svd_mask import VideoInferencePipeline  # type: ignore

    base = a.base or str(repo / "checkpoints" / "stable-video-diffusion-img2vid-xt")
    unet = a.unet or str(repo / "checkpoints" / "VideoMaMa")
    if not torch.cuda.is_available():
        print("WARNING: no CUDA GPU — VideoMaMa on CPU is VERY slow (minutes per window).", flush=True)
    pipe = VideoInferencePipeline(base_model_path=base, unet_checkpoint_path=unet,
                                  device="cuda" if torch.cuda.is_available() else "cpu",
                                  weight_dtype=torch.float16 if torch.cuda.is_available() else torch.float32)

    names = sorted(p.name for p in Path(a.frames).glob("*.png"))
    n = len(names)
    if n == 0:
        print("ERROR: no frames", file=sys.stderr)
        return 1
    W, H = a.width, a.height
    step = max(1, a.window - a.overlap)
    total = [None] * n
    weight = [0.0] * n
    t0 = time.time()
    start = 0
    while start < n:
        end = min(n, start + a.window)
        idx = list(range(start, end))
        while len(idx) < a.window:  # pads the last window by repeating the last frame
            idx.append(end - 1)
        cond = [Image.open(Path(a.frames) / names[i]).convert("RGB").resize((W, H), Image.Resampling.BILINEAR) for i in idx]
        mask = [Image.open(Path(a.masks) / names[i]).convert("L").resize((W, H), Image.Resampling.BILINEAR)
                .point(lambda p: 255 if p > 127 else 0, mode="L") for i in idx]
        alphas = pipe.run(cond_frames=cond, mask_frames=mask, seed=42, mask_cond_mode="vae")
        k = len(range(start, end))
        for j in range(k):
            i = start + j
            arr = np.asarray(alphas[j].convert("L"), dtype=np.float32) / 255.0
            # ramp at the window edges so the seams don't jump
            w = 1.0
            if a.overlap > 0:
                if start > 0 and j < a.overlap:
                    w = (j + 1) / (a.overlap + 1)
                if end < n and j >= k - a.overlap:
                    w = min(w, (k - j) / (a.overlap + 1))
            total[i] = arr * w if total[i] is None else total[i] + arr * w
            weight[i] += w
        print(json.dumps({"done": end, "total": n, "seconds": round(time.time() - t0, 1)}), flush=True)
        if end >= n:
            break
        start += step
    output = Path(a.output)
    output.mkdir(parents=True, exist_ok=True)
    for i, name in enumerate(names):
        alpha = total[i] / max(weight[i], 1e-6)
        Image.fromarray((np.clip(alpha, 0, 1) * 255 + 0.5).astype("uint8"), mode="L").save(output / name)
    return 0


if __name__ == "__main__":
    os.environ.setdefault("HF_HUB_OFFLINE", "1")  # the weights are already on disk; no hidden downloads
    sys.exit(main())
