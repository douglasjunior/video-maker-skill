/** Checks an exported video before it is delivered (see HELP below). */
import {execFile} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {type OverlayCalc, type Timeline, computeTimeline} from '../src/timeline';
import type {Project} from '../src/types';
import {cli, editName, fail, ffprobe, fraction, isMain, mmss, projectRoot, readFrames, readProject, requireFfmpeg, run, safeName, setupConsole} from './common';
import {makesSound, measureLoudness} from './mix';
import {type PageImage, escapeHtml, photographPages} from './page_image';

const HELP = `usage: check_video.ts [-h] [--edit FILE] [--video FILE] [--no-sheets] [--browser BROWSER]

Checks the exported file. Problems (✗) must be fixed; points to look at (•) may be intentional.

  picture   size, frame rate and number of frames against the edit; black, frozen or missing picture
  sound     same length as the picture, loudness, true peak, silence, clipping, bursts of noise
  sheets    output/check/<name>-NN.jpg: frames of every scene next to what is being said and shown.
            Look at all of them: the picture, the text on screen and the narration must say the same thing.

  node --import tsx tools/check_video.ts                       # last export of the edit
  node --import tsx tools/check_video.ts --edit shorts/battery.json
  node --import tsx tools/check_video.ts --video any-file.mp4  # a video made elsewhere: technical checks and sheets
`;

const SECONDS_PER_FRAME = 2.5; // one frame of the sheets every…
const SHORTEST_SHOT = 0.3; // s
const SILENT = -60; // LUFS
const SHEET_FRAMES = 20;

type Finding = {serious: boolean; text: string};
type Moment = {time: number; caption: string; detail: string};

const at = (seconds: number) => `${mmss(seconds)}`;

/** Runs one of ffmpeg's detectors and returns its messages. */
function detect(file: string, option: '-vf' | '-af', filter: string): string {
  const {ffmpeg} = requireFfmpeg();
  return run([ffmpeg, '-hide_banner', '-nostats', '-nostdin', '-i', file, option === '-vf' ? '-an' : '-vn', option, filter, '-f', 'null', '-']).stderr;
}

const numbers = (log: string, name: string): number[] => [...log.matchAll(new RegExp(`${name}:\\s*(-?[\\d.]+)`, 'g'))].map((m) => parseFloat(m[1]));

function checkFormat(file: string, project: Project | null, timeline: Timeline | null): {findings: Finding[]; duration: number; portrait: boolean} {
  const findings: Finding[] = [];
  const {streams = [], format} = ffprobe(file);
  const video = streams.find((s: any) => s.codec_type === 'video');
  const audio = streams.find((s: any) => s.codec_type === 'audio');
  if (!video) fail(`${file} has no picture`);
  const duration = parseFloat(video.duration ?? format.duration);
  if (project && timeline) {
    const {width, height, fps} = project.format;
    if (video.width !== width || video.height !== height) findings.push({serious: true, text: `${video.width}×${video.height} instead of ${width}×${height} (a draft is not the final export)`});
    if (Math.abs(fraction(video.avg_frame_rate) - fps) > 0.01) findings.push({serious: true, text: `${fraction(video.avg_frame_rate).toFixed(2)} fps instead of ${fps}`});
    if (Number(video.nb_frames) !== timeline.total) findings.push({serious: true, text: `${video.nb_frames} frames instead of ${timeline.total}: export again after the last change`});
  }
  if (!audio) findings.push({serious: true, text: 'no sound track'});
  else if (Math.abs(parseFloat(audio.duration ?? format.duration) - duration) > 0.1) {
    findings.push({serious: true, text: `the sound lasts ${parseFloat(audio.duration).toFixed(2)} s and the picture ${duration.toFixed(2)} s: they drift apart`});
  }
  return {findings, duration, portrait: video.height > video.width};
}

function checkPicture(file: string): Finding[] {
  const log = detect(file, '-vf', 'scale=480:-2,blackdetect=d=0.3:pix_th=0.05,freezedetect=n=0.0005:d=3');
  const black = [...log.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)];
  const starts = numbers(log, 'freeze_start');
  const durations = numbers(log, 'freeze_duration');
  return [
    ...black.map(([, a, b]) => ({serious: false, text: `black picture from ${at(+a)} to ${at(+b)}`})),
    ...starts.map((s, i) => ({serious: false, text: `nothing moves from ${at(s)}${durations[i] ? ` for ${durations[i].toFixed(1)} s` : ' to the end'}`})),
  ];
}

/** Decodes the final sound once and looks at it in windows of 100 ms. */
async function checkWaveform(file: string): Promise<Finding[]> {
  const rate = 24000;
  const windowSize = rate / 10;
  const bad: Record<string, number[]> = {'clipped samples': [], 'offset (a low thump or a muted clip gone wrong)': [], 'burst of noise at full volume': []};
  let index = 0;
  for await (const chunk of readFrames(['-v', 'error', '-nostdin', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', 'pipe:1'], windowSize * 2)) {
    let sum = 0;
    let square = 0;
    let flat = 0;
    for (let i = 0; i < windowSize; i++) {
      const v = chunk.readInt16LE(i * 2) / 32768;
      sum += v;
      square += v * v;
      if (Math.abs(v) > 0.999) flat++;
    }
    const time = index++ / 10;
    if (flat > 3) bad['clipped samples'].push(time);
    if (Math.abs(sum / windowSize) > 0.03) bad['offset (a low thump or a muted clip gone wrong)'].push(time);
    if (Math.sqrt(square / windowSize) > 0.5) bad['burst of noise at full volume'].push(time);
  }
  return Object.entries(bad).flatMap(([what, times]) => (times.length ? [{serious: true, text: `${what} at ${times.slice(0, 5).map(at).join(', ')}${times.length > 5 ? ` and ${times.length - 5} more` : ''}`}] : []));
}

function checkSound(root: string, file: string, project: Project | null): Finding[] {
  const findings: Finding[] = [];
  const {integrated, truePeak} = measureLoudness(file);
  const target = project?.loudness?.target ?? -14;
  if (!(integrated > SILENT)) {
    const onPurpose = project && !makesSound(root, project, computeTimeline(project));
    return [onPurpose ? {serious: false, text: 'the video has no sound, and nothing in the project makes any'} : {serious: true, text: 'the sound track is silent'}];
  }
  if (Math.abs(integrated - target) > 1.5) findings.push({serious: !!project, text: `loudness ${integrated} LUFS (target ${target})`});
  if (truePeak > -1) findings.push({serious: !!project, text: `true peak ${truePeak} dBTP: it may distort after the platform compresses it (keep it under -1)`});
  const log = detect(file, '-af', 'silencedetect=noise=-50dB:d=2');
  const lengths = numbers(log, 'silence_duration');
  numbers(log, 'silence_start').forEach((s, i) => findings.push({serious: false, text: `silence at ${at(Math.max(0, s))}${lengths[i] ? ` for ${lengths[i].toFixed(1)} s` : ' to the end'}`}));
  return findings;
}

/** Text drawn by an overlay, wherever it is in its fields. */
function textsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value.replace(/\*/g, '')];
  if (Array.isArray(value)) return value.flatMap(textsOf);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, v]) => (['text', 'title', 'subtitle', 'label', 'detail', 'caption', 'items', 'steps', 'bars', 'props', 'kicker'].includes(key) ? textsOf(v) : []));
  }
  return [];
}

/** Moments to photograph: evenly inside each scene, plus one for each shot and overlay that would fall between two of them. */
function momentsOf(timeline: Timeline | null, duration: number): Moment[] {
  if (!timeline) {
    const count = Math.max(2, Math.ceil(duration / SECONDS_PER_FRAME));
    return Array.from({length: count}, (_, i) => ({time: ((i + 0.5) * duration) / count, caption: '', detail: ''}));
  }
  return timeline.scenes.flatMap((sc) => {
    const seconds = sc.frames / timeline.fps;
    const count = Math.max(2, Math.ceil(seconds / SECONDS_PER_FRAME));
    const times = Array.from({length: count}, (_, i) => ((i + 0.5) * seconds) / count);
    const visible = (o: OverlayCalc, time: number) => o.from / timeline.fps <= time && (o.from + o.frames) / timeline.fps > time;
    for (const o of sc.overlays) {
      if (o.overlay.type !== 'effect' && !times.some((time) => visible(o, time))) times.push((o.from + o.frames / 2) / timeline.fps);
    }
    for (const s of sc.shots) {
      const [from, to] = [s.from / timeline.fps, (s.from + s.frames) / timeline.fps];
      if (to - from >= SHORTEST_SHOT && !times.some((time) => time >= from && time < to)) times.push((from + to) / 2);
    }
    times.sort((a, b) => a - b);
    return times.map((time, i) => {
      const from = i ? (times[i - 1] + time) / 2 : 0;
      const to = i + 1 < times.length ? (time + times[i + 1]) / 2 : seconds;
      const shown = sc.overlays.filter((o) => visible(o, time)).flatMap((o) => (o.overlay.type === 'clip' ? [path.basename(o.overlay.clip)] : textsOf(o.overlay)));
      return {
        time: sc.start / timeline.fps + time,
        caption: sc.words.filter((w) => w.s < to && w.e > from).map((w) => w.t).join(' '),
        detail: [sc.scene.id, ...shown].join(' · '),
      };
    });
  });
}

async function makeSheets(file: string, name: string, folder: string, moments: Moment[], portrait: boolean, browser?: string): Promise<string[]> {
  const {ffmpeg} = requireFfmpeg();
  const frames = path.join(folder, `.${name}`);
  fs.mkdirSync(frames, {recursive: true});
  const exec = promisify(execFile);
  const queue = moments.map((m, i) => ({m, image: path.join(frames, `${i}.jpg`)}));
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      await exec(ffmpeg, ['-v', 'error', '-y', '-nostdin', '-ss', job.m.time.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${portrait ? 240 : 400}:-2`, '-q:v', '4', job.image]);
    }
  };
  await Promise.all(Array.from({length: 4}, worker));

  const sheets: PageImage[] = [];
  for (let first = 0; first < moments.length; first += SHEET_FRAMES) {
    const cells = moments.slice(first, first + SHEET_FRAMES).map((m, k) => {
      const image = path.join(frames, `${first + k}.jpg`);
      return `<figure>${fs.existsSync(image) ? `<img src="${pathToFileURL(image).href}">` : ''}<b>${at(m.time)} ${escapeHtml(m.detail)}</b><p>${escapeHtml(m.caption)}</p></figure>`;
    });
    const page = path.join(frames, `sheet-${sheets.length + 1}.html`);
    fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>
body{margin:12px;background:#fff;font:15px/1.3 system-ui,sans-serif;display:grid;grid-template-columns:repeat(${portrait ? 6 : 4},1fr);gap:14px}
figure{margin:0}img{width:100%;display:block;background:#ccc}b{display:block;margin-top:4px;font-size:13px}p{margin:2px 0 0}</style>${cells.join('')}`);
    sheets.push({page, output: path.join(folder, `${name}-${String(sheets.length + 1).padStart(2, '0')}.jpg`), width: 1560});
  }
  await photographPages(sheets, browser);
  fs.rmSync(frames, {recursive: true, force: true});
  return sheets.map((s) => s.output);
}

async function main(): Promise<void> {
  setupConsole();
  const {values: a} = cli(HELP, {video: {type: 'string'}, 'no-sheets': {type: 'boolean'}, browser: {type: 'string'}});
  const root = projectRoot();
  const project = a.video ? null : readProject(root);
  const timeline = project && computeTimeline(project);
  const exported = [safeName(project?.title || 'video').toLowerCase(), editName(root)].filter(Boolean).join('-');
  const file = path.resolve(a.video ?? path.join(root, 'output', `${exported}.mp4`));
  if (!fs.existsSync(file)) fail(`${path.relative(process.cwd(), file)} does not exist. Export it first: node --import tsx tools/render.ts`);

  const {findings, duration, portrait} = checkFormat(file, project, timeline);
  findings.push(...checkPicture(file), ...checkSound(root, file, project), ...(await checkWaveform(file)));
  for (const sc of timeline?.scenes ?? []) for (const w of sc.warnings) findings.push({serious: false, text: `${sc.scene.id}: ${w}`});

  console.log(`${path.relative(process.cwd(), file)} — ${mmss(duration)}`);
  for (const f of findings.sort((x, y) => Number(y.serious) - Number(x.serious))) console.log(`${f.serious ? '✗' : '•'} ${f.text}`);
  if (!a['no-sheets']) {
    const folder = path.join(root, 'output', 'check');
    const name = path.parse(file).name;
    for (const old of fs.existsSync(folder) ? fs.readdirSync(folder) : []) if (old.startsWith(`${name}-`)) fs.rmSync(path.join(folder, old));
    const sheets = await makeSheets(file, name, folder, momentsOf(timeline, duration), portrait, a.browser);
    console.log('Look at every sheet, comparing the picture with the text next to it:');
    for (const sheet of sheets) console.log(`  ${path.relative(process.cwd(), sheet)}`);
  }
  const serious = findings.filter((f) => f.serious).length;
  console.log(serious ? `FAILED: ${serious} problem(s) to fix` : 'OK: no technical problem found. The sheets still need eyes.');
  if (serious) process.exit(1);
}

if (isMain(import.meta.url)) main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
