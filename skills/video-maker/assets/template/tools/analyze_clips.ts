/**
 * Lets the agent "watch" the clips: thumbnails, contact sheets, motion curve (see HELP below).
 */
import {spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  cli,
  fail,
  mediaDuration,
  mmss,
  numArg,
  parseTime,
  projectRoot,
  pyFixed,
  pyRound,
  readJson,
  requireFfmpeg,
  run,
  saveJson,
  setupConsole,
  takeMulti,
  writeAtomic,
} from './common';

const HELP = `usage: analyze_clips.ts [-h] [--clips [CLIPS ...]] [--thumbnails THUMBNAILS] [--detail CLIP START END] [--step STEP]

Lets the agent "watch" the clips: thumbnails, contact sheets, motion curve.

Writes to analysis/:
  thumbnails/<clip>/m_001.jpg …    ~40 per clip (with the time written on the image)
  sheets/<clip>_01.jpg …           4×3 contact sheets (12 thumbnails each) — read these with the Read tool
  analysis.json                    time↔thumbnail map, motion per second, cuts, still/active segments
  summary.md                       readable summary of everything

Usage:
  node --import tsx tools/analyze_clips.ts                      # every clip in analysis/clips.json
  node --import tsx tools/analyze_clips.ts --clips IMG_0001     # only some
  node --import tsx tools/analyze_clips.ts --detail IMG_0001 62 70 --step 0.5
      (frames from 62 s to 70 s every 0.5 s, to find the exact point for a cut)

options:
  -h, --help            show this help message and exit
  --clips [CLIPS ...]   names (without extension) to analyze only some
  --thumbnails THUMBNAILS
  --detail CLIP START END
  --step STEP           interval in seconds in --detail mode
`;

const THUMBNAILS = 40;
const COLUMNS = 4;
const ROWS = 3;
const STILL_THRESHOLD = 0.8; // mean brightness difference (0–255) between frames: below this = almost nothing changes
const CUT_THRESHOLD = 0.35; // big jump between frames = cut/abrupt scene change
const MIN_SEGMENT = 3.0; // s

const pad3 = (i: number) => String(i).padStart(3, '0');
const pad2 = (i: number) => String(i).padStart(2, '0');

function drawtextLabel(t: number): string {
  const txt = mmss(t).replace(/:/g, '\\:');
  return `drawtext=text='${txt}':x=8:y=h-th-8:fontsize=22:fontcolor=white:` + 'box=1:boxcolor=black@0.6:boxborderw=5';
}

/** Async ffmpeg run (so 4 thumbnails can be extracted at the same time). Resolves with the exit code. */
function runAsync(cmd: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, {stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true});
    p.stderr.resume();
    p.on('error', () => resolve(127));
    p.on('close', (c) => resolve(c ?? 1));
  });
}

async function extractFrame(ff: string, clip: string, t: number, destination: string, width = 320, withText = true): Promise<boolean> {
  let vf = `scale=${width}:-2`;
  if (withText) vf += ',' + drawtextLabel(t);
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-nostdin', '-ss', pyFixed(t, 3), '-i', clip, '-frames:v', '1', '-vf', vf, '-q:v', '4', destination];
  const code = await runAsync(ff, args);
  if (code !== 0 && withText) return extractFrame(ff, clip, t, destination, width, false);
  return code === 0 && fs.existsSync(destination);
}

/** Runs `jobs` with at most `n` at a time (ThreadPoolExecutor(max_workers=n)). */
async function pool<T>(items: T[], n: number, job: (item: T, i: number) => Promise<unknown>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await job(items[i], i);
    }
  };
  await Promise.all(Array.from({length: Math.min(n, items.length)}, worker));
}

function buildSheets(ff: string, thumbDir: string, prefix: string, n: number): string[] {
  const sheets: string[] = [];
  const perSheet = COLUMNS * ROWS;
  for (let f = 0; f < Math.ceil(n / perSheet); f++) {
    const destination = path.join(path.dirname(prefix), `${path.basename(prefix)}_${pad2(f + 1)}.jpg`);
    run([
      ff, '-hide_banner', '-loglevel', 'error', '-y', '-nostdin', '-start_number', String(f * perSheet + 1),
      '-i', path.join(thumbDir, 'm_%03d.jpg'), '-frames:v', '1',
      '-vf', `tile=${COLUMNS}x${ROWS}:padding=4:margin=4:color=0x1D2024`, '-q:v', '3', destination,
    ]);
    sheets.push(destination);
  }
  return sheets;
}

/**
 * 2 fps at low resolution, in a single pass:
 * - motion = mean brightness difference between neighboring frames (tblend difference + signalstats YAVG, 0–255);
 * - cuts = ffmpeg scene score (good for abrupt changes, bad for measuring continuous motion).
 */
function motionCurve(ff: string, clip: string, duration: number): [number[], number[]] {
  const r = run(
    [
      ff, '-hide_banner', '-nostdin', '-i', clip, '-an',
      '-vf', "fps=2,scale=160:-2,select='gte(scene,0)',format=gray,tblend=all_mode=difference,signalstats," + 'metadata=print:file=-',
      '-f', 'null', '-',
    ],
    {check: false},
  );
  const samples: [number, number, number][] = [];
  let tNow: number | null = null;
  let scene = 0;
  for (const line of (r.stdout || '').split(/\r?\n/)) {
    let m = /pts_time:([0-9.]+)/.exec(line);
    if (m) {
      tNow = parseFloat(m[1]);
      scene = 0;
      continue;
    }
    m = /lavfi\.scene_score=([0-9.]+)/.exec(line);
    if (m) {
      scene = parseFloat(m[1]);
      continue;
    }
    m = /lavfi\.signalstats\.YAVG=([0-9.]+)/.exec(line);
    if (m && tNow !== null) samples.push([tNow, parseFloat(m[1]), scene]);
  }
  const n = Math.max(1, Math.ceil(duration));
  const perSec: number[][] = Array.from({length: n}, () => []);
  const cuts: number[] = [];
  for (const [t, y, sc] of samples) {
    perSec[Math.min(n - 1, Math.trunc(t))].push(y);
    if (sc > CUT_THRESHOLD && t > 0.5) cuts.push(pyRound(t, 1));
  }
  const motion: number[] = [];
  for (let vals of perSec) {
    if (vals.length) {
      vals = [...vals].sort((a, b) => a - b);
      motion.push(pyRound(vals.length > 2 ? vals[Math.floor(vals.length / 2)] : Math.min(...vals), 2));
    } else motion.push(motion.length ? motion[motion.length - 1] : 0);
  }
  return [motion, cuts];
}

function segments(motion: number[], duration: number, threshold: number): [number[][], number[][]] {
  // 3 s moving median: ignores isolated spikes (noise, autofocus) without chopping things up
  const smooth: number[] = [];
  for (let i = 0; i < motion.length; i++) {
    const window = motion.slice(Math.max(0, i - 1), i + 2).sort((a, b) => a - b);
    smooth.push(window[Math.floor(window.length / 2)]);
  }
  const still: number[][] = [];
  const active: number[][] = [];
  let start = 0;
  let state = smooth.length ? smooth[0] < threshold : true;
  for (let i = 1; i <= smooth.length; i++) {
    const nw = i < smooth.length ? smooth[i] < threshold : !state;
    if (nw !== state) {
      const a = start;
      const b = Math.min(i, duration);
      if (b - a >= MIN_SEGMENT) (state ? still : active).push([pyRound(a, 1), pyRound(b, 1)]);
      start = i;
      state = nw;
    }
  }
  return [still, active];
}

async function analyze(ff: string, root: string, clipRel: string, duration: number, nThumbs: number): Promise<any> {
  const clip = path.join(root, 'public', clipRel);
  const name = path.parse(clipRel).name;
  const folder = path.join(root, 'analysis', 'thumbnails', name);
  fs.rmSync(folder, {recursive: true, force: true});
  fs.mkdirSync(folder, {recursive: true});
  const n = Math.max(1, Math.min(nThumbs, Math.trunc(duration / 0.5)));
  const step = duration / n;
  const times = Array.from({length: n}, (_, i) => pyRound(Math.min(duration - 0.05, (i + 0.5) * step), 2));
  await pool(times, 4, (t, i) => extractFrame(ff, clip, t, path.join(folder, `m_${pad3(i + 1)}.jpg`)));
  fs.mkdirSync(path.join(root, 'analysis', 'sheets'), {recursive: true});
  const sheets = buildSheets(ff, folder, path.join(root, 'analysis', 'sheets', name), n);
  const [motion, cuts] = motionCurve(ff, clip, duration);
  const [still, active] = segments(motion, duration, STILL_THRESHOLD);
  const perSheet = COLUMNS * ROWS;
  return {
    clip: clipRel,
    duration,
    thumbnails: times.map((t, i) => ({file: `analysis/thumbnails/${name}/m_${pad3(i + 1)}.jpg`, t})),
    sheets: sheets.map((f, fi) => ({
      file: path.relative(root, f).split(path.sep).join('/'),
      cells: Array.from({length: Math.min(perSheet, n - fi * perSheet)}, (_, k) => ({
        row: Math.floor(k / COLUMNS) + 1,
        column: (k % COLUMNS) + 1,
        t: times[fi * perSheet + k],
      })),
    })),
    motion,
    cuts,
    still,
    active,
  };
}

function summaryMd(projectClips: any[], analyses: Map<string, any>): string {
  const total = projectClips.reduce((s, c) => s + c.duration, 0);
  const out = [
    '# Raw footage summary',
    '',
    `${projectClips.length} clips, ${mmss(total)} in total. Order: recording date.`,
    '',
    'Key: **still** = almost nothing changes (candidate to cut or speed up); **active** = hand/part in motion.',
    'Contact sheets: 4 columns × 3 rows, read left to right; the time is written on each thumbnail.',
    '',
  ];
  for (const c of projectClips) {
    const a = analyses.get(c.file);
    if (!a) continue;
    const extras: string[] = [];
    if (c.vertical) extras.push('vertical');
    if (c.hdr) extras.push(`HDR ${c.hdr}`);
    if (c.recorded_at) extras.push(String(c.recorded_at).slice(0, 19).replace('T', ' '));
    out.push(`## ${c.file} — ${mmss(c.duration)}` + (extras.length ? ` (${extras.join(', ')})` : ''));
    out.push(`original: \`${c.original}\``);
    const motion: number[] = a.motion;
    const mean = motion.length ? motion.reduce((s, x) => s + x, 0) / motion.length : 0;
    out.push(`mean motion: ${pyFixed(mean, 1)} (peak ${pyFixed(motion.length ? Math.max(...motion) : 0, 1)}; still < ${STILL_THRESHOLD})`);
    if (a.active.length) out.push('active: ' + a.active.map(([x, y]: number[]) => `${mmss(x)}–${mmss(y)}`).join(', '));
    if (a.still.length) out.push('still: ' + a.still.map(([x, y]: number[]) => `${mmss(x)}–${mmss(y)}`).join(', '));
    if (a.cuts.length) out.push('abrupt changes: ' + a.cuts.slice(0, 20).map((t: number) => mmss(t)).join(', '));
    out.push('sheets: ' + a.sheets.map((f: any) => `\`${f.file}\``).join(', '));
    out.push('');
  }
  return out.join('\n');
}

async function detail(ff: string, root: string, clipName: string, start: number, end: number, step: number): Promise<void> {
  const clipsDir = path.join(root, 'public', 'clips');
  let names: string[] = [];
  try {
    names = fs.readdirSync(clipsDir).filter((f) => f.endsWith('.mp4'));
  } catch {
    /* none */
  }
  const found = names.find((f) => path.parse(f).name === clipName || f === clipName);
  if (!found) fail(`clip ${clipName} not found in public/clips/`);
  const clip = path.join(clipsDir, found);
  const dur = mediaDuration(clip);
  end = Math.min(end, dur);
  if (end <= start) fail('END must be greater than START');
  const n = Math.trunc((end - start) / step) + 1;
  if (n > 120) fail(`${n} frames is too many; increase --step or shorten the segment`);
  const stem = path.parse(found).name;
  const folder = path.join(root, 'analysis', 'detail', `${stem}_${pyFixed(start, 1)}-${pyFixed(end, 1)}`);
  fs.rmSync(folder, {recursive: true, force: true});
  fs.mkdirSync(folder, {recursive: true});
  const times = Array.from({length: n}, (_, i) => pyRound(start + i * step, 3));
  await pool(times, 4, (t, i) => extractFrame(ff, clip, t, path.join(folder, `m_${pad3(i + 1)}.jpg`), 480));
  const sheets = buildSheets(ff, folder, path.join(folder, 'sheet'), n);
  const rel = (p: string) => path.relative(root, p).split(path.sep).join('/');
  console.log(
    JSON.stringify(
      {
        clip: `clips/${found}`,
        frames: times.map((t, i) => ({t, file: rel(path.join(folder, `m_${pad3(i + 1)}.jpg`))})),
        sheets: sheets.map(rel),
      },
      null,
      1,
    ),
  );
}

async function main(): Promise<void> {
  setupConsole();
  const a1 = takeMulti(process.argv.slice(2), '--clips');
  const a2 = takeMulti(a1.rest, '--detail', 3);
  const {values} = cli(HELP, {thumbnails: {type: 'string'}, step: {type: 'string'}}, a2.rest);
  const thumbnails = numArg(values.thumbnails, THUMBNAILS, '--thumbnails', true);
  const stepArg = numArg(values.step, 1.0, '--step');
  const {ffmpeg: ff} = requireFfmpeg();
  const root = projectRoot();

  if (a2.values) {
    const [c, a, b] = a2.values;
    await detail(ff, root, path.parse(c).name, parseTime(a), parseTime(b), Math.max(1 / 60, stepArg));
    return;
  }

  const index = readJson<any>(path.join(root, 'analysis', 'clips.json'), {clips: []});
  let clips: any[] = index.clips || [];
  if (!clips.length) fail('analysis/clips.json is empty. Run first: node --import tsx tools/prepare_clips.ts');
  if (a1.values && a1.values.length) clips = clips.filter((c) => a1.values!.includes(path.parse(c.file).name));
  const analysisFile = path.join(root, 'analysis', 'analysis.json');
  const analyses = new Map<string, any>();
  for (const a of readJson<any>(analysisFile, {clips: []}).clips || []) analyses.set(a.clip, a);
  for (const c of clips) {
    console.log(`> ${c.file} (${mmss(c.duration)})`);
    const a = await analyze(ff, root, c.file, c.duration, thumbnails);
    analyses.set(c.file, a);
    console.log(`  ${a.thumbnails.length} thumbnails, ${a.sheets.length} sheet(s), ${a.still.length} still segment(s), ${a.active.length} active`);
  }
  const order: string[] = index.clips.map((c: any) => c.file);
  saveJson(analysisFile, {clips: order.filter((k) => analyses.has(k)).map((k) => analyses.get(k))});
  writeAtomic(path.join(root, 'analysis', 'summary.md'), summaryMd(index.clips, analyses));
  console.log('Done: analysis/summary.md and analysis/sheets/');
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
