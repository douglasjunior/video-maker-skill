/**
 * Tracks the body (33 points) and the hands (21 points each) frame by frame → public/tracking/<clip>.json.
 * Port of track_body.py. Run: node --import tsx tools/track_body.ts --help
 */
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {
  MODELS_DIR, PendingDownload, askAuthorization, download, fail, ffprobe, fraction, parseTime, projectRoot,
  readFrames, requireFfmpeg, requireInside, setupConsole, writeAtomic,
} from './common';
import {Vision, findBrowser} from './vision';

const HELP = `Tracks the body (33 points) and the hands (21 points each) frame by frame → public/tracking/<clip>.json.

Used by the "skeleton", "trail" and "objectInHand" overlays (3D critter in the palm of the hand).

Engine: MediaPipe Tasks (Google, Apache 2.0) — PoseLandmarker + HandLandmarker running on CPU (WebAssembly)
inside a headless Chrome (the render's headless Chromium or the system Chrome/Edge/Chromium).
Short gaps are interpolated and a One Euro filter removes the jitter without lagging fast motion.
(The Python-only "legacy" engine, mp.solutions.holistic, no longer exists.)

Requires: npm ci (playwright-core, @mediapipe/tasks-vision) and a Chrome/Edge/Chromium.

Downloads: the first time, the models (~40 MB) are only downloaded with --download, after the user authorizes it.
Without authorization the tool stops with exit code 3 and says what is missing.

Usage:
  node --import tsx tools/track_body.ts clips/IMG_0042.mp4
  node --import tsx tools/track_body.ts clips/IMG_0042.mp4 --start 10 --end 25 --model heavy
Time: ~10–30 frames/s on a modern CPU for 1080p (pose + hands).

Options:
  clip                  e.g. clips/IMG_0042.mp4
  --start T             default 0
  --end T
  --engine {auto,tasks} default auto (both = MediaPipe Tasks; "legacy" is accepted and falls back to tasks)
  --model {lite,full,heavy}
                        pose: heavy (default) is the most accurate; full is ~2× faster
  --download            authorizes downloading the missing models (only after the user agrees)
  --width N             width used for detection (the points are normalized), default 960
  --browser PATH        Chrome/Edge/Chromium to run MediaPipe (default: VIDEO_MAKER_BROWSER, the render's, system)
  -h, --help            show this help`;

const POSE_URL = (m: string) =>
  `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${m}/float16/latest/pose_landmarker_${m}.task`;
const HAND_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task';

const BATCH = 8; // frames per round trip to the browser

type Pt = number[];
type Pts = Pt[] | null;

const round = (x: number, d: number) => {
  const k = 10 ** d;
  return Math.round(x * k) / k;
};

// ------------------------------------------------------------------ smoothing (One Euro filter)

/** One Euro filter (Casiez et al., 2012): smooths when still, follows when fast. */
class OneEuro {
  x: number | null = null;
  dx = 0;
  constructor(private fps: number, private minCutoff = 1.2, private beta = 0.02, private dCutoff = 1.0) {}

  private static alpha(cutoff: number, fps: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau * fps);
  }

  next(v: number): number {
    if (this.x === null) {
      this.x = v;
      return v;
    }
    const dx = (v - this.x) * this.fps;
    const aD = OneEuro.alpha(this.dCutoff, this.fps);
    this.dx = aD * dx + (1 - aD) * this.dx;
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx) * 100;
    const a = OneEuro.alpha(cutoff, this.fps);
    this.x = a * v + (1 - a) * this.x;
    return this.x;
  }

  reset(): void {
    this.x = null;
    this.dx = 0;
  }
}

/** One filter per coordinate; resets when the point disappears for more than `tolerance` frames. */
class Smoother {
  f: [OneEuro, OneEuro][];
  last: Pts = null;
  missing = 0;
  constructor(n: number, fps: number, private tolerance = 4) {
    this.f = Array.from({length: n}, () => [new OneEuro(fps), new OneEuro(fps)] as [OneEuro, OneEuro]);
  }

  next(points: Pts): Pts {
    if (points === null) {
      this.missing += 1;
      if (this.missing > this.tolerance) {
        for (const [fx, fy] of this.f) {
          fx.reset();
          fy.reset();
        }
        this.last = null;
        return null;
      }
      return this.last; // holds a few frames instead of flickering
    }
    this.missing = 0;
    const out: Pt[] = [];
    const n = Math.min(this.f.length, points.length);
    for (let i = 0; i < n; i++) {
      const [fx, fy] = this.f[i];
      const p = points[i];
      out.push([round(fx.next(p[0]), 4), round(fy.next(p[1]), 4), round(p[2], 2)]);
    }
    this.last = out;
    return out;
  }
}

// ------------------------------------------------------------------ models

const SIZES: Record<string, string> = {
  'pose_landmarker_lite.task': '~6 MB', 'pose_landmarker_full.task': '~9 MB', 'pose_landmarker_heavy.task': '~30 MB',
  'hand_landmarker.task': '~8 MB',
};

async function getModel(url: string, name: string, allowed: boolean): Promise<string> {
  const destination = path.join(MODELS_DIR, name);
  if (!fs.existsSync(destination)) {
    if (!allowed) {
      throw new PendingDownload(`MediaPipe model ${name}`, SIZES[name] || '~10 MB', 'storage.googleapis.com (Google)', MODELS_DIR);
    }
    fs.mkdirSync(MODELS_DIR, {recursive: true});
    console.log(`downloading ${name} (first time only)…`);
    await download(url, destination, name);
  }
  return destination;
}

// ------------------------------------------------------------------ engine

/** PoseLandmarker + HandLandmarker (MediaPipe Tasks in the browser). Each part is optional. */
class TasksEngine {
  name = 'mediapipe-tasks';
  vision: Vision | null = null;
  hasPose = false;
  hasHands = false;
  errors: string[] = [];
  pending: PendingDownload[] = [];

  async init(model: string, downloadOk: boolean, browser: string | undefined): Promise<void> {
    const tasks: Record<string, {model: string; options: Record<string, unknown>}> = {};
    try {
      const pose = await getModel(POSE_URL(model), `pose_landmarker_${model}.task`, downloadOk);
      tasks.pose = {model: pose, options: {minPoseDetectionConfidence: 0.5, minTrackingConfidence: 0.5, numPoses: 1}};
    } catch (e) {
      if (e instanceof PendingDownload) this.pending.push(e);
      else this.errors.push(`pose: ${firstLine(e)}`);
    }
    try {
      const hand = await getModel(HAND_URL, 'hand_landmarker.task', downloadOk);
      tasks.hands = {
        model: hand,
        options: {numHands: 2, minHandDetectionConfidence: 0.3, minHandPresenceConfidence: 0.3, minTrackingConfidence: 0.3},
      };
    } catch (e) {
      if (e instanceof PendingDownload) this.pending.push(e);
      else this.errors.push(`hands: ${firstLine(e)}`);
    }
    if (!Object.keys(tasks).length) return;
    try {
      findBrowser(browser, false);
    } catch (e) {
      if (e instanceof PendingDownload) {
        if (!downloadOk) {
          this.pending.push(e);
          return;
        }
      } else {
        this.errors.push(`browser: ${firstLine(e)}`);
        return;
      }
    }
    try {
      this.vision = await Vision.open({tasks, mode: 'VIDEO', browser, allowBrowserDownload: downloadOk});
    } catch (e) {
      if (e instanceof PendingDownload) this.pending.push(e);
      else this.errors.push(`browser: ${firstLine(e)}`);
      return;
    }
    for (const [k, msg] of Object.entries(this.vision.errors)) this.errors.push(`${k === 'hands' ? 'hands' : k}: ${msg}`);
    this.hasPose = this.vision.loaded.includes('pose');
    this.hasHands = this.vision.loaded.includes('hands');
  }

  async close(): Promise<void> {
    if (this.vision) await this.vision.close();
  }

  async process(frames: {data: Buffer; width: number; height: number; index: number}[], fps: number) {
    const res = await this.vision!.detect(frames.map((f) => ({data: f.data, width: f.width, height: f.height, timestamp: Math.floor((f.index * 1000) / fps)})));
    return res.map((r) => {
      const pose: Pts = r.pose ?? null;
      const hands: Record<string, Pt[]> = {};
      for (const h of r.hands || []) {
        // the model reports handedness as in a mirrored (selfie) image: we flip it to the real hand
        const name = h.side === 'Right' ? 'left' : 'right';
        if (!(name in hands)) hands[name] = h.points;
      }
      return {pose, hands};
    });
  }
}

function firstLine(e: unknown): string {
  return String((e as Error)?.message ?? e).split('\n')[0].slice(0, 160);
}

/** Picks each hand's side by the distance to the body's wrist (15 = left, 16 = right) — more reliable than the
 * handedness label, which flips when the hand rotates. */
function assignHands(pose: Pts, found: Record<string, Pt[]>): Record<string, Pt[]> {
  const candidates = Object.entries(found);
  const hands: Record<string, Pt[]> = {};
  if (pose) {
    const wrists: [string, Pt][] = [['left', pose[15]], ['right', pose[16]]];
    const pairs: [number, number, string][] = [];
    candidates.forEach(([, pts], k) => {
      for (const [side, pw] of wrists) pairs.push([Math.hypot(pts[0][0] - pw[0], pts[0][1] - pw[1]), k, side]);
    });
    // same order as Python's sorted() on tuples (distance, index, side)
    pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
    const used = new Set<number>();
    for (const [dist, k, side] of pairs) {
      if (side in hands || used.has(k) || dist > 0.15) continue;
      hands[side] = candidates[k][1];
      used.add(k);
    }
  } else {
    for (const [side, pts] of candidates) if (!(side in hands)) hands[side] = pts;
  }
  return hands;
}

/** Linearly interpolates short gaps (up to `maximum` frames) between two detections. */
function fillGaps(series: Pts[], maximum: number): Pts[] {
  const n = series.length;
  let i = 0;
  while (i < n) {
    if (series[i] !== null) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < n && series[j] === null) j += 1;
    if (i > 0 && j < n && j - i <= maximum) {
      const a = series[i - 1]!;
      const b = series[j]!;
      for (let k = i; k < j; k++) {
        const t = (k - i + 1) / (j - i + 1);
        series[k] = a.map((pa, q) => {
          const pb = b[q];
          return [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, Math.min(pa[2], pb[2])];
        });
      }
    }
    i = j;
  }
  return series;
}

// ------------------------------------------------------------------ main

async function main(): Promise<void> {
  setupConsole();
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        start: {type: 'string', default: '0'},
        end: {type: 'string'},
        engine: {type: 'string', default: 'auto'},
        model: {type: 'string', default: 'heavy'},
        download: {type: 'boolean', default: false},
        width: {type: 'string', default: '960'},
        browser: {type: 'string'},
        help: {type: 'boolean', short: 'h', default: false},
      },
    });
  } catch (e) {
    fail(`${(e as Error).message}\n\n${HELP}`, 2);
  }
  const a = parsed.values;
  if (a.help) {
    console.log(HELP);
    return;
  }
  if (parsed.positionals.length !== 1) fail('pass exactly one clip, e.g. clips/IMG_0042.mp4 (see --help)', 2);
  if (!['auto', 'tasks', 'legacy'].includes(a.engine!)) fail(`--engine must be auto or tasks (got ${a.engine})`, 2);
  if (a.engine === 'legacy') {
    console.log('  (the "legacy" engine — mp.solutions.holistic — existed only in the Python version: using MediaPipe Tasks)');
  }
  if (!['lite', 'full', 'heavy'].includes(a.model!)) fail(`--model must be lite, full or heavy (got ${a.model})`, 2);
  const widthArg = parseInt(a.width!, 10);
  if (!Number.isFinite(widthArg) || widthArg <= 0) fail('--width must be a positive integer', 2);

  requireFfmpeg();
  const root = projectRoot();
  const rel = parsed.positionals[0].replace(/\\/g, '/').replace(/^public\//, '');
  const pub = path.join(root, 'public');
  const source = requireInside(path.join(pub, rel), pub, 'clip');
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) fail(`clip does not exist: public/${rel}`);
  const info = ffprobe(source);
  const v = info.streams.find((s: any) => s.codec_type === 'video');
  if (!v) fail(`no video stream in public/${rel}`);
  const W = parseInt(v.width, 10);
  const H = parseInt(v.height, 10);
  const fps = fraction(v.avg_frame_rate) || fraction(v.r_frame_rate) || 30;
  const dur = parseFloat(info.format.duration);
  const start = Math.max(0, parseTime(a.start!));
  const end = a.end ? Math.min(dur, parseTime(a.end)) : dur;
  if (end <= start) fail('end must be greater than start');

  const engine = new TasksEngine();
  await engine.init(a.model!, a.download!, a.browser);
  if (engine.pending.length && (!engine.hasPose || a.engine !== 'auto')) {
    await engine.close();
    askAuthorization(engine.pending, 'These are the official MediaPipe models (Apache 2.0), downloaded only once.');
  }
  if (engine.pending.length) {
    console.log('  (with --download the MediaPipe hand/pose detector also joins in — more accurate)');
  }
  if (!engine.hasPose) {
    await engine.close();
    fail(
      'could not start body tracking:\n  ' + (engine.errors.join('\n  ') || 'pose model did not load') +
        '\n  Check: npm ci (playwright-core, @mediapipe/tasks-vision) and a Chrome/Edge/Chromium (--browser PATH)' +
        '\n  Alternatives: docs/alternatives.md (Body tracking)',
      2,
    );
  }

  console.log(`${rel}: ${start.toFixed(1)}–${end.toFixed(1)}s, ${W}×${H} @ ${+fps.toFixed(3)} fps, engine ${engine.name}`);
  const f0 = Math.round(start * fps);
  const total = Math.round((end - start) * fps);
  const scale = Math.max(W, H) > widthArg ? Math.min(1, widthArg / Math.max(W, H)) : 1;
  const w = scale < 1 ? Math.max(2, Math.trunc(W * scale)) : W;
  const h = scale < 1 ? Math.max(2, Math.trunc(H * scale)) : H;
  const rawPose: Pts[] = [];
  const rawHands: Record<'left' | 'right', Pts[]> = {left: [], right: []};
  const t0 = Date.now();
  let last = 0;
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', start.toFixed(3), '-i', source, '-an', '-sn',
    '-frames:v', String(total), '-vf', `scale=${w}:${h}:flags=area,format=rgba`, '-f', 'rawvideo', 'pipe:1',
  ];
  let batch: {data: Buffer; width: number; height: number; index: number}[] = [];
  let i = 0;
  const flush = async () => {
    if (!batch.length) return;
    const out = await engine.process(batch, fps);
    for (const r of out) {
      const hs = assignHands(r.pose, r.hands);
      rawPose.push(r.pose);
      rawHands.left.push(hs.left ?? null);
      rawHands.right.push(hs.right ?? null);
    }
    batch = [];
    if (Date.now() - last > 3000) {
      const speed = rawPose.length / Math.max(0.001, (Date.now() - t0) / 1000);
      console.log(`  ${rawPose.length}/${total} frames (${speed.toFixed(1)} f/s)`);
      last = Date.now();
    }
  };
  try {
    for await (const frame of readFrames(args, w * h * 4)) {
      if (i >= total) break;
      batch.push({data: frame, width: w, height: h, index: f0 + i});
      i += 1;
      if (batch.length >= BATCH) await flush();
    }
    await flush();
  } catch (e) {
    await engine.close();
    fail(`could not read/track the clip: ${firstLine(e)}`);
  }
  await engine.close();
  // short gaps (the hand disappears for ~1/3 of a second) are interpolated; then One Euro smooths everything
  const gap = Math.max(2, Math.round(fps * 0.35));
  const sPose = new Smoother(33, fps);
  const poses = fillGaps(rawPose, gap).map((p) => sPose.next(p));
  const hands: Record<string, Pts[]> = {};
  for (const side of ['left', 'right'] as const) {
    const sHand = new Smoother(21, fps);
    hands[side] = fillGaps(rawHands[side], gap).map((p) => sHand.next(p));
  }
  const n = poses.length;
  if (n === 0) fail('could not read frames from the clip');
  const folder = path.join(root, 'public', 'tracking');
  fs.mkdirSync(folder, {recursive: true});
  const name = `${path.parse(source).name}.json`;
  const destination = path.join(folder, name);
  // compact JSON: ~3 MB per minute of video
  writeAtomic(destination, JSON.stringify({
    version: 1, engine: engine.name, clip: rel, width: W, height: H, fps,
    start: round(f0 / fps, 4), frames: n, pose: poses, hands,
  }));
  const cov = (lst: Pts[]) => (100 * lst.filter((x) => x).length) / Math.max(1, lst.length);
  const spent = (Date.now() - t0) / 1000;
  console.log(`ok: ${n} frames in ${spent.toFixed(0)}s (${(n / Math.max(spent, 0.001)).toFixed(1)} f/s) → public/tracking/${name}`);
  console.log(`   body in ${cov(poses).toFixed(0)}% of frames, left hand ${cov(hands.left).toFixed(0)}%, right ${cov(hands.right).toFixed(0)}%`);
}

main().catch((e) => fail(String((e as Error)?.stack || e)));
