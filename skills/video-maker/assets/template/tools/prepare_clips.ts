/**
 * Converts the videos in raw/ into edit-ready clips in public/clips/ (see HELP below).
 */
import {spawn} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import {
  VIDEO_EXTENSIONS,
  cli,
  fail,
  ffprobe,
  fraction,
  mmss,
  numArg,
  projectRoot,
  pyFixed,
  pyG,
  pyJsonDumps,
  pyRound,
  readJson,
  readProject,
  requireFfmpeg,
  safeName,
  saveJson,
  setupConsole,
  takeMulti,
} from './common';

const HELP = `usage: prepare_clips.ts [-h] [--preset PRESET] [--crf CRF] [--force [FORCE ...]] [--no-tonemap]

Converts the videos in raw/ into edit-ready clips in public/clips/.

- H.264 + yuv420p, CONSTANT frame rate (the project fps), 1 keyframe per second
  (-g fps: the Studio timeline responds instantly when scrubbing) and +faststart.
- Phone HDR (HLG/PQ) becomes SDR with tone mapping (zscale). If that fails, converts without it.
- Honors the phone rotation, keeps the original audio and scales to the project resolution
  (never upscales: vertical clips keep enough resolution to "fill" and zoom).
- Only converts what is new/changed. Writes analysis/clips.json (sorted by recording date).

Usage:
  npx tsx tools/prepare_clips.ts
  npx tsx tools/prepare_clips.ts --preset faster --crf 20
  npx tsx tools/prepare_clips.ts --force IMG_0001.MOV

options:
  -h, --help           show this help message and exit
  --preset PRESET      x264 preset (ultrafast…slow). Default veryfast: fast and good for editing
  --crf CRF            quality (lower = better). Default 19
  --force [FORCE ...]  reconvert these files (or all of them, with no names)
  --no-tonemap         do not tone map HDR
`;

const HDR_TRANSFER: Record<string, string> = {'arib-std-b67': 'HLG', smpte2084: 'PQ'};

type Info = {
  duration: number;
  original_fps: number;
  vfr: boolean;
  codec: string | null;
  profile: string | null;
  bits: string;
  hdr: string | null;
  transfer: string;
  primaries: string;
  matrix: string;
  original_width: number;
  original_height: number;
  rotation: number;
  vertical: boolean;
  recorded_at: string;
  has_audio: boolean;
};

function clipInfo(file: string): Info {
  const info = ffprobe(file);
  const streams: any[] = info.streams || [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  if (!v) throw new Error('no video track');
  let rot = 0;
  for (const sd of v.side_data_list || []) {
    if ('rotation' in sd) {
      const r = Number(sd.rotation);
      if (Number.isFinite(r)) rot = pyRound(r);
    }
  }
  if (!rot && v.tags?.rotate) rot = -parseInt(v.tags.rotate, 10); // old tag: opposite direction to displaymatrix
  rot = ((rot % 360) + 360) % 360;
  let w = parseInt(v.width || 0, 10) || 0;
  let h = parseInt(v.height || 0, 10) || 0;
  if (rot === 90 || rot === 270) [w, h] = [h, w];
  const rFps = fraction(v.r_frame_rate);
  const avgFps = fraction(v.avg_frame_rate);
  const vfr = Boolean(rFps && avgFps && Math.abs(rFps - avgFps) / Math.max(rFps, 1) > 0.01);
  const tags = {...(info.format?.tags || {}), ...(v.tags || {})};
  const date = tags['com.apple.quicktime.creationdate'] || tags.creation_time || '';
  const transfer = v.color_transfer || '';
  const duration = parseFloat(info.format?.duration || v.duration || 0) || 0;
  return {
    duration: pyRound(duration, 3),
    original_fps: pyRound(avgFps || rFps, 3),
    vfr,
    codec: v.codec_name ?? null,
    profile: v.profile ?? null,
    bits: v.bits_per_raw_sample || ((v.pix_fmt || '').includes('10') ? '10' : '8'),
    hdr: HDR_TRANSFER[transfer] ?? null,
    transfer,
    primaries: v.color_primaries || '',
    matrix: v.color_space || '',
    original_width: w,
    original_height: h,
    rotation: rot,
    vertical: h > w,
    recorded_at: date,
    has_audio: a !== undefined,
  };
}

/** Scales to COVER the project frame without ever upscaling the original. */
function outputSize(w: number, h: number, W: number, H: number): [number, number] {
  const k = Math.min(1, Math.max(W / w, H / h));
  const even = (x: number) => Math.max(2, pyRound(x / 2) * 2);
  return [even(w * k), even(h * k)];
}

function filters(info: Info, w: number, h: number, fps: number, tonemap: boolean): string {
  const f: string[] = [];
  if (info.hdr && tonemap) {
    const tin = info.transfer;
    f.push(
      `zscale=tin=${tin}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,` +
        'zscale=p=bt709,tonemap=tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv',
    );
  }
  f.push(`fps=${fps}`);
  f.push(`scale=${w}:${h}:flags=lanczos`);
  f.push('format=yuv420p');
  return f.join(',');
}

async function convert(ff: string, source: string, destination: string, info: Info, fmt: any, preset: string, crf: number, tonemap: boolean): Promise<void> {
  const W = fmt.width;
  const H = fmt.height;
  const fps = Math.trunc(fmt.fps);
  const [w, h] = outputSize(info.original_width, info.original_height, W, H);
  const tmp = path.join(path.dirname(destination), path.parse(destination).name + '.partial.mp4');
  const args = [
    '-hide_banner', '-y', '-nostdin', '-i', source, '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', filters(info, w, h, fps, tonemap),
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-profile:v', 'high',
    '-g', String(fps), '-keyint_min', String(fps), '-sc_threshold', '0',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-map_metadata', '-1',
    '-progress', 'pipe:1', '-nostats', tmp,
  ];
  const total = Math.max(0.1, info.duration);
  const proc = spawn(ff, args, {stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
  let err = '';
  proc.stderr.on('data', (d: Buffer) => {
    err = (err + d.toString('utf-8')).slice(-8000);
  });
  const exited = new Promise<number>((resolve) => {
    proc.on('error', () => resolve(127));
    proc.on('close', (c) => resolve(c ?? 1));
  });
  let last = 0;
  for await (const line of readline.createInterface({input: proc.stdout})) {
    if (line.startsWith('out_time_us=') || line.startsWith('out_time_ms=')) {
      const val = line.split('=', 2)[1];
      if (!/^-?\d+$/.test(val)) continue;
      const t = parseInt(val, 10) / 1e6;
      if (Date.now() / 1000 - last > 2) {
        console.log(`    ${pyFixed(Math.min(100, (t / total) * 100), 1).padStart(5)}%`);
        last = Date.now() / 1000;
      }
    }
  }
  if ((await exited) !== 0) {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    throw new ConvertError(err.slice(-1200));
  }
  fs.renameSync(tmp, destination);
}

class ConvertError extends Error {}

function walk(dir: string): string[] {
  const out: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else {
      try {
        if (fs.statSync(p).isFile()) out.push(p);
      } catch {
        /* broken link */
      }
    }
  }
  return out;
}

/** Same order as sorted() on Python Path objects (compares path parts). */
function comparePaths(a: string, b: string): number {
  const pa = a.split(path.sep);
  const pb = b.split(path.sep);
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return pa.length - pb.length;
}

async function main(): Promise<void> {
  setupConsole();
  const {values: force, rest} = takeMulti(process.argv.slice(2), '--force');
  const {values} = cli(HELP, {preset: {type: 'string'}, crf: {type: 'string'}, 'no-tonemap': {type: 'boolean'}}, rest);
  const preset = values.preset ?? 'veryfast';
  const crf = numArg(values.crf, 19, '--crf', true);
  const noTonemap = Boolean(values['no-tonemap']);

  const {ffmpeg: ff} = requireFfmpeg();
  const root = projectRoot();
  const project: any = readProject(root);
  const fmt = project.format;
  const raw = path.join(root, 'raw');
  const outDir = path.join(root, 'public', 'clips');
  fs.mkdirSync(outDir, {recursive: true});
  fs.mkdirSync(path.join(root, 'analysis'), {recursive: true});
  const indexFile = path.join(root, 'analysis', 'clips.json');
  const previous = new Map<string, any>();
  for (const c of readJson<any>(indexFile, {clips: []}).clips || []) previous.set(c.original, c);

  const files = walk(raw)
    .filter((p) => VIDEO_EXTENSIONS.has(path.extname(p).toLowerCase()))
    .sort(comparePaths);
  if (!files.length) fail(`no videos in ${raw}. Copy the clips from the phone there.`);

  const used = new Set<string>();
  const result: any[] = [];
  const tStart = Date.now();
  for (const source of files) {
    const rel = path.relative(raw, source).split(path.sep).join('/');
    const noExt = rel.slice(0, rel.length - path.posix.extname(rel).length);
    const base = safeName(noExt.replace(/\//g, '_'));
    let name = base;
    let n = 2;
    while (used.has(name)) name = `${base}_${n++}`;
    used.add(name);
    const destination = path.join(outDir, `${name}.mp4`);
    const st = fs.statSync(source);
    const signature = {size: st.size, mtime: Math.floor(st.mtimeMs / 1000)};
    const prev = previous.get(rel);
    const doForce = force !== null && (!force.length || force.includes(path.basename(source)) || force.includes(rel));
    if (
      prev &&
      prev.signature &&
      prev.signature.size === signature.size &&
      prev.signature.mtime === signature.mtime &&
      Object.keys(prev.signature).length === 2 &&
      fs.existsSync(destination) &&
      !doForce
    ) {
      result.push(prev);
      console.log(`= ${rel} (already converted)`);
      continue;
    }
    let info: Info;
    try {
      info = clipInfo(source);
    } catch (e) {
      console.log(`! ${rel}: could not read it (${(e as Error).message}). Skipping.`);
      continue;
    }
    const desc = [`${pyFixed(info.duration, 1)}s`, info.codec || '?', `${pyG(info.original_fps)}fps` + (info.vfr ? ' VFR' : '')];
    if (info.hdr) desc.push(`HDR ${info.hdr}`);
    if (info.vertical) desc.push('vertical');
    if (info.rotation) desc.push(`rot ${info.rotation}°`);
    console.log(`> ${rel}: ${desc.join(', ')}`);
    let tonemapOk: boolean | null = null;
    try {
      await convert(ff, source, destination, info, fmt, preset, crf, !noTonemap);
      tonemapOk = Boolean(info.hdr) && !noTonemap;
    } catch (e) {
      if (!(e instanceof ConvertError)) throw e;
      if (info.hdr && !noTonemap) {
        const msg = e.message.trim();
        console.log(`  tone mapping failed (${msg ? msg.split(/\r?\n/).pop() : 'error'}); converting without it…`);
        await convert(ff, source, destination, info, fmt, preset, crf, false);
        tonemapOk = false;
      } else {
        console.log(`! ${rel}: failed: ${e.message}`);
        continue;
      }
    }
    const outInfo = ffprobe(destination);
    const vs = outInfo.streams.find((s: any) => s.codec_type === 'video');
    result.push({
      file: `clips/${path.basename(destination)}`,
      original: rel,
      signature,
      ...info,
      duration: pyRound(parseFloat(outInfo.format.duration), 3),
      width: vs.width,
      height: vs.height,
      tonemap: tonemapOk,
    });
  }

  const key = (c: any): [string, string] => [c.recorded_at || '9999', c.original];
  result.sort((a, b) => {
    const [a1, a2] = key(a);
    const [b1, b2] = key(b);
    return a1 < b1 ? -1 : a1 > b1 ? 1 : a2 < b2 ? -1 : a2 > b2 ? 1 : 0;
  });
  const total = result.reduce((s, c) => s + c.duration, 0);
  saveJson(indexFile, {fps: fmt.fps, total_seconds: pyRound(total, 1), clips: result});
  console.log(`\n${result.length} clip(s), ${mmss(total)} of footage — analysis/clips.json  (${pyFixed((Date.now() - tStart) / 1000, 0)}s)`);
  for (const c of result.filter((c) => c.hdr && c.tonemap === false)) {
    console.log(`⚠ ${c.original}: HDR converted without tone mapping (colors may look washed out). Check that ffmpeg has the zscale filter.`);
  }
  console.log(pyJsonDumps({clips: result.length, seconds: pyRound(total, 1)}));
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
