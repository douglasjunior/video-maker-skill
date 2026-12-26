/**
 * Creates a 9:16 Short/Reels from a segment of the long video. Port of generate_shorts.py.
 * Run: node --import tsx tools/generate_shorts.ts --help
 */
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {
  MODELS_DIR, PendingDownload, createShort, download, fail, ffprobe, mmss, parseTime, projectRoot, readProject, requireFfmpeg,
  safeName, saveProject, setupConsole,
} from './common';
import {computeTimeline, type Timeline, type ShotCalc} from '../src/timeline';
import {framingAtFrame} from '../src/framing';
import type {TrackingData} from '../src/tracking';
import type {Project, Short} from '../src/types';
import {Vision, findBrowser} from './vision';

const HELP = `Creates a 9:16 Short/Reels from a segment of the long video.

- Reframes the 16:9 to 9:16 following the person/action, in this order of preference:
  1) body tracking (public/tracking/, if track_body.ts has already run on the clip) — the best;
  2) face via MediaPipe FaceDetector (needs a Chrome and its 0.2 MB model, downloaded with --download);
  3) center of motion between frames (no dependencies); 4) fixed --center. The "camera" path is smoothed (no jerks).
- Big word-by-word captions and a hook in the first ~3 s (Short.tsx component).
- Saves to project.json → "shorts" and creates the "Short-<id>" composition.

Usage:
  node --import tsx tools/generate_shorts.ts --id result --start 1:10 --end 2:05 --hook "This UPS *lasts 4 hours*"
  node --import tsx tools/generate_shorts.ts --id test --scenes test closing --hook "Did it work?"
Check frames with render.ts --composition Short-result --still TIME [...], then preview Short-result in the panel’s Studio.

Options:
  --id ID               short name of the short (becomes Short-<id>) (required)
  --start T
  --end T
  --scenes ID [ID ...]  alternative to --start/--end: ids of consecutive scenes
  --hook TEXT           hook text; *asterisks* highlight words
  --max S               max duration (s). Shorts: up to 180; Reels: up to 90 (recommended ≤ 60). Default 60
  --center X            no analysis: use this fixed center (0..1)
  --native              creates an empty shorts/<id>.json instead: a vertical edit of its own (only --id is needed)
  --download            authorizes downloading the face detector model (~0.2 MB) — only after the user agrees
  --browser PATH        Chrome/Edge/Chromium for the face detector (default: VIDEO_MAKER_BROWSER, the render's, system)
  -h, --help            show this help`;

const STEP = 0.5; // s between samples
const MAX_VEL = 0.22; // max center displacement per second (fraction of the width)
const SAMPLE_W = 192; // width of the analyzed image
const FACE_URL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite';
const FACE_MODEL = 'blaze_face_short_range.tflite';

type Center = [number, number];

/** Absolute video time → the clip and its local frame. */
function sourceAt(timeline: Timeline, t: number) {
  const fps = timeline.fps;
  const q = Math.trunc(t * fps);
  for (const sc of timeline.scenes) {
    if (sc.start <= q && q < sc.start + sc.frames) {
      const loc = q - sc.start;
      for (const tc of sc.shots) {
        if (tc.from <= loc && loc < tc.from + tc.frames) {
          const {clip} = tc.shot;
          if (!clip) return null;
          const frame = tc.frozen ? tc.frozenFrame : loc - tc.from;
          return {clip, sc: tc, frame, time: (tc.initialCut + frame * tc.rate) / fps};
        }
      }
      return null;
    }
  }
  return null;
}

function frameAt(ff: string, file: string, t: number, w: number, h: number, fmt: 'gray' | 'rgba'): Buffer | null {
  const r = spawnBinary([ff, '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', Math.max(0, t).toFixed(3), '-i', file,
    '-frames:v', '1', '-vf', `scale=${w}:${h},format=${fmt}`, '-f', 'rawvideo', '-']);
  const size = w * h * (fmt === 'gray' ? 1 : 4);
  return r && r.length === size ? r : null;
}

function spawnBinary(args: string[]): Buffer | null {
  // run() returns text; frames need the raw bytes
  const r = spawnSync(args[0], args.slice(1), {maxBuffer: 1 << 28, windowsHide: true});
  return r.status === 0 ? (r.stdout as Buffer) : null;
}

function motionCenter(a: Buffer, b: Buffer, w: number, h: number): Center | null {
  let totalX = 0;
  let totalY = 0;
  let weight = 0;
  for (let y = 0; y < h; y += 2) {
    const base = y * w;
    for (let x = 0; x < w; x += 2) {
      const d = Math.abs(a[base + x] - b[base + x]);
      if (d > 18) {
        totalX += x * d;
        totalY += y * d;
        weight += d;
      }
    }
  }
  if (weight < 400) return null;
  return [totalX / weight / w, totalY / weight / h];
}

const TRACKINGS = new Map<string, TrackingData | null>();

/** Best option: body tracking (track_body.ts), if it exists for the clip — center between nose and shoulders. */
function trackingCenter(root: string, clip: string, tClip: number): Center | null {
  const file = path.join(root, 'public', 'tracking', `${path.parse(clip).name}.json`);
  if (!TRACKINGS.has(clip)) {
    try {
      TRACKINGS.set(clip, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : null);
    } catch {
      TRACKINGS.set(clip, null);
    }
  }
  const r = TRACKINGS.get(clip);
  if (!r) return null;
  const i = Math.round((tClip - r.start) * r.fps);
  const pose = r.pose[i];
  if (!(i >= 0 && i < r.frames) || !pose) return null;
  const pts = [0, 11, 12].map((k) => pose[k]).filter((p) => p?.[2] >= 0.5);
  if (!pts.length) return null;
  return [
    pts.reduce((s, p) => s + p[0], 0) / pts.length,
    pts.reduce((s, p) => s + p[1], 0) / pts.length,
  ];
}

type FaceFinder = (buf: Buffer, w: number, h: number) => Promise<Center | null>;

/** MediaPipe FaceDetector in the browser (started on first use). null = not available. */
async function faceDetector(allowDownload: boolean, browser?: string): Promise<{find: FaceFinder; close: () => Promise<void>} | null> {
  const model = path.join(MODELS_DIR, FACE_MODEL);
  if (!fs.existsSync(model)) {
    if (!allowDownload) {
      console.log('  (with --download the MediaPipe face detector joins in: 0.2 MB from storage.googleapis.com — only after the user agrees)');
      return null;
    }
    try {
      fs.mkdirSync(MODELS_DIR, {recursive: true});
      console.log(`downloading ${FACE_MODEL} (first time only)…`);
      await download(FACE_URL, model, FACE_MODEL);
    } catch (e) {
      console.log(`  (face detector unavailable: ${String((e as Error).message).split('\n')[0]})`);
      return null;
    }
  }
  try {
    findBrowser(browser, false);
  } catch (e) {
    const why = e instanceof PendingDownload ? 'no Chrome/Edge/Chromium found (--browser PATH)' : String((e as Error).message);
    console.log(`  (face detector unavailable: ${why})`);
    return null;
  }
  let vision: Vision | null = null;
  let broken = false;
  const find: FaceFinder = async (buf, w, h) => {
    if (broken) return null;
    if (!vision) {
      try {
        vision = await Vision.open({tasks: {face: {model, options: {minDetectionConfidence: 0.5}}}, mode: 'IMAGE', browser});
        if (!vision.loaded.includes('face')) throw new Error(vision.errors.face || 'face model did not load');
      } catch (e) {
        broken = true;
        console.log(`  (face detector unavailable: ${String((e as Error).message).split('\n')[0]} — using motion)`);
        if (vision) await vision.close();
        vision = null;
        return null;
      }
    }
    // BlazeFace (short range) sees a 128×128 square: a wide frame is letterboxed and small faces vanish, so a
    // landscape frame is scanned as 3 overlapping squares (left, center, right)
    const tiles = w > h * 1.2 ? [0, Math.trunc((w - h) / 2), w - h] : [0];
    const side = tiles.length > 1 ? h : w;
    const res = await vision.detect(tiles.map((x0) => ({data: tiles.length > 1 ? cropRgba(buf, w, x0, side, h) : buf, width: side, height: h, timestamp: 0})));
    const minSize = Math.max(12, Math.trunc(w / 20));
    const faces = res.flatMap((r, k) => (r.faces || []).map((f) => ({...f, x: f.x + tiles[k]})))
      .filter((f) => f.w >= minSize && f.h >= minSize);
    if (!faces.length) return null;
    const best = faces.reduce((m, f) => (f.w * f.h > m.w * m.h ? f : m));
    return [(best.x + best.w / 2) / w, (best.y + best.h / 2) / h];
  };
  return {find, close: async () => { if (vision) await vision.close(); }};
}

/** Columns [x0, x0+cw) of an RGBA frame w×h. */
function cropRgba(buf: Buffer, w: number, x0: number, cw: number, h: number): Buffer {
  const out = Buffer.alloc(cw * h * 4);
  for (let y = 0; y < h; y++) buf.copy(out, y * cw * 4, (y * w + x0) * 4, (y * w + x0 + cw) * 4);
  return out;
}

/** Normalized clip point → normalized x in the long video's frame. */
function toOutput([x, y]: Center, sc: ShotCalc, frame: number, info: {w: number; h: number}, W: number, H: number): number {
  return framingAtFrame(sc, frame).point(x, y, info.w, info.h, W, H)[0] / W;
}

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

function smooth(xs: number[]): number[] {
  if (!xs.length) return xs;
  const med: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const win = xs.slice(Math.max(0, i - 2), i + 3).sort((p, q) => p - q);
    med.push(win[Math.trunc(win.length / 2)]);
  }
  const out = [med[0]];
  const lim = MAX_VEL * STEP;
  for (const x of med.slice(1)) {
    const prev = out[out.length - 1];
    const target = prev * 0.6 + x * 0.4;
    out.push(prev + Math.max(-lim, Math.min(lim, target - prev)));
  }
  return out.map((x) => round(Math.min(0.95, Math.max(0.05, x)), 3));
}

async function main(): Promise<void> {
  setupConsole();
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true, // values of --scenes (nargs="+")
      options: {
        id: {type: 'string'},
        start: {type: 'string'},
        end: {type: 'string'},
        scenes: {type: 'string', multiple: true},
        hook: {type: 'string'},
        max: {type: 'string', default: '60'},
        center: {type: 'string'},
        native: {type: 'boolean', default: false},
        download: {type: 'boolean', default: false},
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
  if (!a.id) fail('--id is required (see --help)', 2);
  // --scenes a b c: parseArgs keeps the first value in --scenes and the rest as positionals
  const sceneIds = a.scenes ? [...a.scenes, ...parsed.positionals] : null;
  if (!sceneIds && parsed.positionals.length) fail(`unexpected argument: ${parsed.positionals[0]}`, 2);
  const maxDur = parseFloat(a.max!);
  if (!Number.isFinite(maxDur)) fail('--max must be a number', 2);
  const center = a.center !== undefined ? parseFloat(a.center) : null;
  if (center !== null && !Number.isFinite(center)) fail('--center must be a number (0..1)', 2);

  const {ffmpeg: ff} = requireFfmpeg();
  const root = projectRoot();
  const sid = safeName(a.id).toLowerCase().replace(/_/g, '-');
  if (fs.existsSync(path.join(root, 'shorts', `${sid}.json`))) fail(`shorts/${sid}.json already has this name: choose another --id`);
  if (a.native) {
    createShort(root, sid);
    console.log(`Write its scenes and use --edit shorts/${sid}.json in every tool`);
    return;
  }
  let project: Project = readProject(root);
  const timeline = computeTimeline(project);
  const fps = timeline.fps;
  let start: number;
  let end: number;
  if (sceneIds) {
    const scs = timeline.scenes.filter((sc) => sceneIds.includes(sc.scene.id));
    if (scs.length !== sceneIds.length) fail('some scene in --scenes does not exist');
    start = Math.min(...scs.map((sc) => sc.start)) / fps;
    end = Math.max(...scs.map((sc) => sc.start + sc.frames)) / fps;
  } else if (a.start !== undefined && a.end !== undefined) {
    start = parseTime(a.start);
    end = parseTime(a.end);
  } else {
    fail('pass --start and --end, or --scenes');
  }
  end = Math.min(end, timeline.total / fps);
  if (end - start > maxDur) {
    console.log(`⚠ ${(end - start).toFixed(0)}s segment exceeds ${maxDur.toFixed(0)}s — cutting at the limit`);
    end = start + maxDur;
  }
  if (end - start < 3) fail('segment too short');

  const W = timeline.width;
  const H = timeline.height;
  let points: {t: number; x: number}[] = [];
  if (center !== null) {
    points = [{t: 0, x: center}];
  } else {
    const face = await faceDetector(a.download!, a.browser);
    console.log(`Analyzing ${mmss(start)}–${mmss(end)} (${face ? 'face + motion' : 'motion'})…`);
    const infos = new Map<string, {w: number; h: number}>();
    const xs: number[] = [];
    const ts: number[] = [];
    let last = 0.5;
    let usedTracking = false;
    let usedFace = false;
    try {
      for (let k = 0; ; k++) {
        const t = start + k * STEP;
        if (t >= end) break;
        const found = sourceAt(timeline, t);
        let x: number | null = null;
        if (found) {
          const {clip, sc, frame, time: tsClip} = found;
          const file = path.join(root, 'public', clip);
          if (fs.existsSync(file)) {
            if (!infos.has(clip)) {
              const v = ffprobe(file).streams.find((s: any) => s.codec_type === 'video');
              infos.set(clip, {w: parseInt(v.width, 10), h: parseInt(v.height, 10)});
            }
            const inf = infos.get(clip)!;
            const xr = trackingCenter(root, clip, tsClip);
            if (xr !== null) {
              x = toOutput(xr, sc, frame, inf, W, H);
              usedTracking = true;
            }
            const aw = SAMPLE_W;
            const ah = Math.max(2, Math.round((aw * inf.h) / inf.w / 2) * 2);
            const q1 = face && x === null ? frameAt(ff, file, tsClip, aw * 2, ah * 2, 'rgba') : null;
            let xc = face && q1 ? await face.find(q1, aw * 2, ah * 2) : null;
            if (xc !== null) usedFace = true;
            if (xc === null && x === null) {
              const qa = frameAt(ff, file, tsClip, aw, ah, 'gray');
              const qb = frameAt(ff, file, tsClip + 0.25, aw, ah, 'gray');
              xc = qa && qb ? motionCenter(qa, qb, aw, ah) : null;
            }
            if (xc !== null && x === null) x = toOutput(xc, sc, frame, inf, W, H);
          }
        }
        if (x === null) x = last;
        last = x;
        xs.push(x);
        ts.push(round(t - start, 2));
      }
    } finally {
      if (face) await face.close();
    }
    const sm = smooth(xs);
    points = ts.map((tt, i) => ({t: tt, x: sm[i]}));
    if (usedTracking) console.log('  (followed the body tracking — the most accurate option)');
    else if (usedFace) console.log('  (followed the face — MediaPipe FaceDetector)');
  }

  const short: Short = {
    id: sid, start: round(start, 3), end: round(end, 3), reframe: points,
  };
  if (a.hook) short.hook = a.hook;
  project = readProject(root); // re-read before saving
  const shorts = (project.shorts || []).filter((s) => s.id !== sid);
  shorts.push(short);
  project.shorts = shorts;
  saveProject(root, project);
  console.log(`Short '${sid}': ${mmss(start)}–${mmss(end)} (${(end - start).toFixed(1)}s), ${points.length} reframe points`);
  console.log(`Preview: select Short-${sid} in the Studio (panel: node --import tsx panel/server.ts).`);
}

main().catch((e) => fail(String((e as Error)?.stack || e)));
