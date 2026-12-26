/**
 * Exports the video (see HELP below). The picture is rendered muted, scene by scene, and each scene is cached;
 * the sound comes from tools/mix.ts and is joined at the end, without encoding the picture again.
 * The panel reads the "Rendered x/y" lines and the final `DONE: <path> (` line.
 */
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {compositionId, computeTimeline, roundHalf, sceneCompositionId} from '../src/timeline';
import type {SceneCalc, Timeline} from '../src/timeline';
import type {Project} from '../src/types';
import {
  askAuthorization,
  cli,
  editName,
  fail,
  ffprobe,
  freeFile,
  freemotionCommand,
  headlessShell,
  headlessShellPending,
  installHeadlessShell,
  isMain,
  mmss,
  numArg,
  parseTime,
  projectRoot,
  pyJsonDumps,
  readProject,
  requireFfmpeg,
  run,
  safeName,
  setupConsole,
  spawnProcess,
  takeMulti,
} from './common';
import {repeatedShort} from './timeline';
import {type MixOptions, mixAudio} from './mix';

const GL_CHOICES = ['angle', 'swangle', 'egl', 'swiftshader', 'vulkan'];
const HELP = `usage: render.ts [-h] [--edit FILE] [--fast] [--segment START END] [--composition ID] [--output OUTPUT]
                 [--still TIME [TIME ...] [--mark X,Y]]
                 [--no-cache] [--no-gpu] [--gl {${GL_CHOICES.join(',')}}] [--browser BROWSER] [--concurrency N]
                 [--prepare-browser] [--download]

Use --still to check the edit. Without --still, this makes a video export on request. Exports reuse cached scenes;
changing the sound keeps the cached picture, and changing src/ renders it again.

  node --import tsx tools/render.ts                      # final video, output/<title>.mp4
  node --import tsx tools/render.ts --fast               # draft: half resolution, CRF 28
  node --import tsx tools/render.ts --segment 1:20 1:45  # only a stretch (s or mm:ss)
  node --import tsx tools/render.ts --still 0:12 0:14.5  # images of these moments, output/stills/ (about a second per image)
  node --import tsx tools/render.ts --still 0:12 --mark 0.62,0.4     # with a cross on that point of the picture (0 to 1)
  node --import tsx tools/render.ts --edit shorts/battery.json       # a native short
  node --import tsx tools/render.ts --composition Short-result       # an excerpt from project.json → "shorts"
  node --import tsx tools/render.ts --prepare-browser --download     # first time, with authorization (~100 MB)

options:
  --output OUTPUT       default output/<title>[-draft].mp4
  --no-cache            renders every scene again
  --no-gpu              encodes the final video on the processor (CRF 18): slower, for a slightly smaller file. It is
                        also what happens when the graphics card can't encode, and in drafts
  --gl RENDERER         OpenGL backend; "swangle" when 3D comes out black or there is no GPU
  --browser BROWSER     path of a Chrome/Chromium (or the VIDEO_MAKER_BROWSER variable)
  --concurrency N       browser tabs in parallel (default: up to 4; more is often slower)
  --prepare-browser     only installs the render browser (use with --download)
  --download            authorizes downloading the render browser (~100 MB)
`;

const CACHE_DAYS = 14;
/** What does not change the picture, at each level. Everything else is part of the cache key. */
const NOT_PICTURE = {
  project: ['scenes', 'shorts', 'title', 'narration', 'music', 'originalAudio', 'originalAudioUnderSpeech', 'loudness'],
  place: ['start', 'index', 'warnings', 'narration'],
  scene: ['name', 'chapter', 'notes', 'narration', 'shots', 'overlays'], // shots and overlays: as calculated, below
  shot: ['volume', 'volumeUnderSpeech', 'note'],
  overlay: ['sound', 'soundVolume', 'volume', 'note'],
};

type Quality = {draft: boolean; gpu?: string; gl?: string; browser: string; concurrency: number};

// ------------------------------------------------------------------ cache

/** Fingerprint of the drawing code, fonts and library: any change renders everything again. */
function codeFingerprint(root: string): string {
  const hash = createHash('sha1');
  let sources = '';
  for (const folder of ['src', 'public/fonts']) {
    for (const file of (fs.readdirSync(path.join(root, folder), {recursive: true}) as string[]).sort()) {
      const full = path.join(root, folder, file);
      if (!fs.statSync(full).isFile()) continue;
      const content = fs.readFileSync(full);
      hash.update(file).update(content);
      if (/\.tsx?$/.test(file)) sources += content.toString('utf-8').replace(/'/g, '"'); // staticFile('images/logo.png')
    }
  }
  hash.update(fs.readFileSync(path.join(root, 'package.json')));
  const code = hash.digest('hex');
  return [code, ...mediaFingerprint(root, sources)].join('\n');
}

/** Files of public/ mentioned anywhere in the text, with size and date. A clip also brings its tracking file; models go by the name alone. */
function mediaFingerprint(root: string, data: string): string[] {
  const found = new Set<string>();
  for (const [, text] of data.matchAll(/"((?:[^"\\\n]|\\.){1,200}\.\w{1,5})"/g)) {
    for (const candidate of [text, `models3d/${text}`, `tracking/${path.parse(text).name}.json`]) {
      if (/^\.\.?\//.test(candidate)) continue; // an import of the code
      const stat = fs.statSync(path.join(root, 'public', candidate), {throwIfNoEntry: false});
      if (stat?.isFile()) found.add(`${candidate}|${stat.size}|${stat.mtimeMs}`);
    }
  }
  return [...found].sort();
}

const without = (value: object, skip: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !skip.includes(key)));

export function pictureKey(root: string, code: string, project: Project, quality: Quality, scn: SceneCalc): string {
  const drawn = {
    ...without(scn, NOT_PICTURE.place),
    scene: without(scn.scene, NOT_PICTURE.scene),
    shots: scn.shots.map((s) => ({...without(s, NOT_PICTURE.shot), shot: without(s.shot, NOT_PICTURE.shot)})),
    overlays: scn.overlays.map((o) => ({...o, overlay: without(o.overlay, NOT_PICTURE.overlay), shot: null})), // shot: made from the overlay
  };
  const data = pyJsonDumps(JSON.parse(JSON.stringify({settings: without(project, NOT_PICTURE.project), drawn})), true);
  return createHash('sha1')
    .update([code, quality.draft, quality.gpu ?? '', quality.gl ?? '', data, ...mediaFingerprint(root, data)].join('\n'))
    .digest('hex')
    .slice(0, 20);
}

function cleanCache(folder: string): void {
  const day = 24 * 3600 * 1000;
  for (const file of fs.readdirSync(folder)) {
    const full = path.join(folder, file);
    const days = /^(work|sound)-/.test(file) ? 1 : CACHE_DAYS; // left behind by an interrupted render
    if (Date.now() - fs.statSync(full).mtimeMs > days * day) fs.rmSync(full, {recursive: true, force: true});
  }
}

// ------------------------------------------------------------------ picture

/** The encoders that Free Motion uses with `--hardware-acceleration`, with its settings. */
const NVENC = ['h264_nvenc', '-rc', 'vbr', '-cq', '19', '-b:v', '0'];
const GPU_ENCODERS: Partial<Record<NodeJS.Platform, string[]>> = {darwin: ['h264_videotoolbox', '-q:v', '70'], win32: NVENC, linux: NVENC};

/**
 * The encoder of the graphics card, if this card, driver and ffmpeg can encode a video of this size with it.
 * It is decided once for the whole export: the scenes are joined without encoding again, so all of them, cached
 * ones too, must come from the same encoder.
 */
function gpuEncoder({width, height}: Project['format']): string | undefined {
  const encoder = GPU_ENCODERS[process.platform];
  if (!encoder) return undefined;
  const test = ['-f', 'lavfi', '-i', `color=black:s=${width}x${height}`, '-frames:v', '1', '-pix_fmt', 'yuv420p', '-c:v', ...encoder, '-f', 'null', '-'];
  return run([requireFfmpeg().ffmpeg, '-v', 'error', ...test], {check: false}).code === 0 ? encoder[0] : undefined;
}

const renderError = (log: string): string => `the render failed:\n${log.trim().slice(-3000)}${/webgl|\bgl\b|gpu|three/i.test(log) ? '\nIf it is a 3D scene, try --gl swangle.' : ''}`;

/** Renders compositions, muted, to `<folder>/<id>.mp4`. One build and one browser for all of them. */
async function renderPictures(root: string, ids: string[], folder: string, quality: Quality, total: number, frames?: [number, number]): Promise<void> {
  const args = [...freemotionCommand(root), 'render', ...ids, '--out-dir', folder, '--muted', '--progress', 'json', '--no-download'];
  args.push('--ffmpeg', requireFfmpeg().ffmpeg, '--browser-executable', quality.browser, '--concurrency', String(quality.concurrency), '--image-format', 'jpeg');
  args.push(...(quality.draft ? ['--scale', '0.5', '--jpeg-quality', '70'] : ['--jpeg-quality', '92']));
  args.push(...(quality.gpu ? ['--hardware-acceleration', 'required'] : ['--crf', quality.draft ? '28' : '18']));
  if (quality.gl) args.push('--gl', quality.gl);
  if (frames) args.push('--frames', `${frames[0]}-${frames[1]}`);
  const proc = spawnProcess(args, {cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, FORCE_COLOR: '0'}});
  let finished = 0;
  let log = '';
  let pending = '';
  let lowMemory = false; // said for each scene, and once is enough
  proc.stdout!.on('data', (d: Buffer) => {
    pending += d.toString('utf-8');
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        log += `${line}\n`;
        continue;
      }
      if (event.phase === 'bundle' && event.status === 'start') console.log('Bundling…');
      if (event.phase === 'render') console.log(`Rendered ${finished + event.done}/${total}`);
      if (event.phase === 'done') finished += event.frames;
      if (event.phase === 'error') log += `${event.message}\n`;
    }
  });
  proc.stderr!.on('data', (d: Buffer) => {
    const text = d.toString('utf-8');
    if (!lowMemory && /low on memory/i.test(text)) {
      lowMemory = true;
      console.log('⚠ the machine is low on memory: the export goes on, slower. Closing other programs helps');
    }
    log += text;
  });
  const code = await new Promise<number>((resolve) => {
    proc.on('error', () => resolve(1));
    proc.on('close', (c) => resolve(c ?? 1));
  });
  if (code !== 0) fail(renderError(log));
}

const countFrames = (file: string): number => Number(ffprobe(file).streams?.find((s: any) => s.codec_type === 'video')?.nb_frames ?? 0);

/** Renders the scenes that are not in the cache and returns one file per scene, in order. */
async function renderScenes(root: string, edit: string, project: Project, timeline: Timeline, quality: Quality, cache: string, reuse: boolean): Promise<string[]> {
  const code = codeFingerprint(root);
  const files = timeline.scenes.map((scn) => path.join(cache, `${pictureKey(root, code, project, quality, scn)}.mp4`));
  const missing = new Map<string, SceneCalc>();
  timeline.scenes.forEach((scn, i) => {
    if (!reuse || !fs.existsSync(files[i])) missing.set(files[i], scn);
    else fs.utimesSync(files[i], new Date(), new Date()); // keeps what is still in use
  });
  console.log(`Scenes: ${missing.size} to render, ${timeline.scenes.length - missing.size} from the cache`);
  if (missing.size) {
    const work = fs.mkdtempSync(path.join(cache, 'work-'));
    const jobs = [...missing].map(([file, scn]) => ({file, scn, id: sceneCompositionId(edit, scn)}));
    try {
      await renderPictures(root, jobs.map((j) => j.id), work, quality, jobs.reduce((n, j) => n + j.scn.frames, 0));
      for (const {file, scn, id} of jobs) {
        const made = path.join(work, `${id}.mp4`);
        if (countFrames(made) !== scn.frames) fail(`scene "${scn.scene.id}" came out with ${countFrames(made)} frames instead of ${scn.frames}`);
        fs.renameSync(made, file);
      }
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  }
  return files;
}

/** An export may already be approved or published: it is kept, with its date in the name. Returns where the new one goes. */
function keepPrevious(output: string): string {
  const stat = fs.statSync(output, {throwIfNoEntry: false});
  if (!stat) return output;
  const {dir, name, ext} = path.parse(output);
  const date = new Date(stat.mtimeMs - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  const kept = freeFile(dir, `${name}-${date}`, ext);
  try {
    fs.renameSync(output, kept);
  } catch {
    console.log(`⚠ ${output} is open in another program: it stays there, and the new export gets another name`);
    return freeFile(dir, name, ext);
  }
  console.log(`The previous export was kept: ${kept}`);
  return output;
}

/** Joins the pictures and the sound; the picture is only copied. */
function join(pictures: string[], sound: string, output: string): void {
  const {ffmpeg} = requireFfmpeg();
  const list = `${sound}.txt`;
  fs.writeFileSync(list, pictures.map((f) => `file '${f.split(path.sep).join('/').replace(/'/g, "'\\''")}'\n`).join(''));
  const partial = output.replace(/(\.\w+)$/, '.partial$1');
  try {
    run([ffmpeg, '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', sound, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', partial]);
    fs.renameSync(partial, output);
  } finally {
    fs.rmSync(list, {force: true});
    fs.rmSync(partial, {force: true});
  }
}

// ------------------------------------------------------------------ main

function chooseBrowser(root: string, explicit: string | undefined, download: boolean): string {
  const given = explicit || process.env.VIDEO_MAKER_BROWSER;
  if (given) {
    if (!fs.existsSync(given)) fail(`browser not found: ${given}`);
    return path.resolve(given);
  }
  const installed = headlessShell();
  if (installed) return installed;
  if (!download) askAuthorization([headlessShellPending()], 'Alternative without a download: --browser PATH_TO_INSTALLED_CHROME.');
  console.log('downloading the render browser (first time only)…');
  return installHeadlessShell(root);
}

/** Open in the middle, to leave the point in sight. */
function drawCross(image: string, x: number, y: number): void {
  const arms = [[-60, -3, 42, 6], [18, -3, 42, 6], [-3, -60, 6, 42], [-3, 18, 6, 42]]
    .flatMap(([dx, dy, w, h]) => [[-3, 'black'], [0, 'magenta']].map(([border, color]) => {
      const b = Number(border);
      return `drawbox=x=iw*${x}+${dx + b}:y=ih*${y}+${dy + b}:w=${w - 2 * b}:h=${h - 2 * b}:color=${color}:t=fill`;
    }));
  const marked = image.replace(/\.png$/, '.tmp.png');
  run([requireFfmpeg().ffmpeg, '-v', 'error', '-y', '-i', image, '-vf', arms.join(','), '-frames:v', '1', '-update', '1', marked]);
  fs.renameSync(marked, image);
}

async function main(): Promise<void> {
  setupConsole();
  const still = takeMulti(process.argv.slice(2), '--still');
  const segment = takeMulti(still.rest, '--segment', 2);
  const {values: a} = cli(
    HELP,
    {
      fast: {type: 'boolean'},
      composition: {type: 'string'},
      output: {type: 'string'},
      'no-cache': {type: 'boolean'},
      'no-gpu': {type: 'boolean'},
      gl: {type: 'string'},
      browser: {type: 'string'},
      'prepare-browser': {type: 'boolean'},
      download: {type: 'boolean'},
      concurrency: {type: 'string'},
      mark: {type: 'string'},
    },
    segment.rest,
  );
  if (a.gl !== undefined && !GL_CHOICES.includes(a.gl)) fail(`--gl: choose from ${GL_CHOICES.join(', ')}`, 2);
  const root = projectRoot();
  const browser = chooseBrowser(root, a.browser, !!a.download);
  if (a['prepare-browser']) {
    console.log(`The render browser is ready: ${browser}`);
    return;
  }
  const started = Date.now();
  const project = readProject(root);
  const timeline = computeTimeline(project);
  const {fps} = timeline;
  const edit = editName(root);
  // more tabs than this compete with the video decoder and the encoder: 4 beat 8 on a 10-core laptop
  const concurrency = a.concurrency ? numArg(a.concurrency, 0, '--concurrency', true) : Math.max(1, Math.min(4, os.cpus().length - 2));

  const repeated = repeatedShort(root);
  if (repeated) fail(repeated);
  const wanted = a.composition && a.composition !== compositionId(edit) ? a.composition : null;
  const excerpt = wanted ? (project.shorts ?? []).find((s) => compositionId(s.id) === wanted || s.id === wanted) : undefined;
  if (wanted && !excerpt) {
    fail(`--composition: "${wanted}" is not in project.json → "shorts". For shorts/NAME.json use --edit shorts/NAME.json`);
  }

  if (still.values) {
    if (!still.values.length) fail('--still: say at least one time', 2);
    const mark = a.mark?.split(',').map(Number);
    if (mark && !(mark.length === 2 && mark.every((n) => n >= 0 && n <= 1))) fail('--mark: use X,Y, from 0 to 1 (0.5,0.5 is the center)', 2);
    const id = compositionId(excerpt?.id ?? edit);
    const total = excerpt ? Math.max(1, roundHalf((excerpt.end - excerpt.start) * fps)) : timeline.total;
    for (const value of still.values) {
      const frame = Math.min(total - 1, Math.max(0, roundHalf(parseTime(value) * fps)));
      const image = path.join(root, 'output', 'stills', `${id.toLowerCase()}-${value.replace(/[^\d.]+/g, '_')}${mark ? '-mark' : ''}.png`);
      fs.mkdirSync(path.dirname(image), {recursive: true});
      const args = [...freemotionCommand(root), 'render', id, '--frame', String(frame), '--output', image, '--no-download', '--browser-executable', browser];
      const r = run([...args, ...(a.gl ? ['--gl', a.gl] : [])], {cwd: root, check: false});
      if (r.code !== 0) fail(renderError(r.stderr || r.stdout));
      if (mark) drawCross(image, mark[0], mark[1]);
      console.log(path.relative(process.cwd(), image));
    }
    return;
  }

  // the stretch of the timeline to export, when it is not the whole edit
  let range: [number, number] | undefined;
  if (excerpt) range = [roundHalf(excerpt.start * fps), roundHalf(excerpt.end * fps)];
  if (segment.values) {
    if (excerpt) fail('--segment works on the whole edit, not on an excerpt');
    range = [Math.max(0, roundHalf(parseTime(segment.values[0]) * fps)), Math.min(timeline.total, roundHalf(parseTime(segment.values[1]) * fps))];
    if (range[1] <= range[0]) fail('invalid segment');
  }

  const parts = [safeName(project.title || 'video').toLowerCase(), excerpt?.id ?? edit, a.fast && 'draft', segment.values && range?.join('-')];
  let output = path.resolve(a.output ?? path.join(root, 'output', `${parts.filter(Boolean).join('-')}.mp4`));
  // a draft is small enough for the processor to keep up, and comes out several times smaller
  const quality: Quality = {draft: !!a.fast, gpu: a.fast || a['no-gpu'] ? undefined : gpuEncoder(project.format), gl: a.gl, browser, concurrency};
  console.log(`Encoding on the ${quality.gpu ? `graphics card (${quality.gpu})` : 'processor'}`);
  const cache = path.join(root, 'output', '.cache');
  fs.mkdirSync(cache, {recursive: true});
  fs.mkdirSync(path.dirname(output), {recursive: true});
  cleanCache(cache);

  const sound = path.join(cache, `sound-${process.pid}.flac`);
  const mixOptions: MixOptions = range ? {range} : {};
  try {
    const mix = mixAudio(root, project, timeline, sound, mixOptions);
    mix.catch(() => {}); // reported below, after the picture
    let pictures: string[];
    if (range) {
      const work = fs.mkdtempSync(path.join(cache, 'work-'));
      const id = compositionId(excerpt ? excerpt.id : edit);
      await renderPictures(root, [id], work, quality, range[1] - range[0], excerpt ? undefined : [range[0], range[1] - 1]);
      pictures = [path.join(work, `${id}.mp4`)];
    } else {
      pictures = await renderScenes(root, edit, project, timeline, quality, cache, !a['no-cache']);
    }
    const {loudness, seconds} = await mix;
    console.log(`Sound: ${loudness.integrated} LUFS, true peak ${loudness.truePeak} dBTP`);
    if (!a.fast && !segment.values) output = keepPrevious(output);
    join(pictures, sound, output);
    if (range) fs.rmSync(path.dirname(pictures[0]), {recursive: true, force: true});
    const size = fs.statSync(output).size / 1e6;
    console.log(`DONE: ${path.relative(process.cwd(), output)} (${mmss(seconds)} of video, ${size.toFixed(1)} MB, in ${Math.round((Date.now() - started) / 1000)}s)`);
  } finally {
    fs.rmSync(sound, {force: true});
  }
}

if (isMain(import.meta.url)) main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
