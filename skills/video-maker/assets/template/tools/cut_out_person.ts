/**
 * Cuts the person out of the background WITHOUT a green screen → video with transparency.
 * Port of cut_out_person.py. Run: node --import tsx tools/cut_out_person.ts --help
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {parseArgs} from 'node:util';
import {
  MODELS_DIR, PendingDownload, WINDOWS, askAuthorization, download, fail, ffprobe, findExecutable, fraction, importOptional,
  parseTime, projectRoot, readEnv, readFrames, requireFfmpeg, requireInside, run, safeName, setupConsole,
} from './common';
import {Vision, findBrowser} from './vision';

const HELP = `Cuts the person out of the background WITHOUT a green screen → video with transparency.

Engines, from best to simplest (--engine auto uses the first one available):
  1. VideoMaMa (Adobe/KAIST, 2026): mask-guided video diffusion; best hair, fingers and edges.
     Needs an NVIDIA GPU and a manual install (docs/alternatives.md). License: code CC BY-NC 4.0 →
     NON-commercial use ONLY. Monetized video: --engine rvm.
  2. RobustVideoMatting (RVM, MobileNetV3, ONNX, 15 MB): made for videos of people, recurrent (stable
     edge), runs on CPU/GPU on Windows/macOS/Linux via onnxruntime-node. GPL-3.0 (doesn't affect the generated video).
  3. MediaPipe selfie: ~10× faster, rough edge (hair, hands). Runs in a headless Chrome.

Output: public/cutouts/<clip>_alpha.webm (VP9 with alpha, default) or .mov (ProRes 4444, --prores).
The file starts at the clip's time 0 (before --start it is transparent), so the cutout stays
aligned with the original clip and can be used directly in the shot: "cutout": "cutouts/X_alpha.webm".

Expected RVM time (processed at 1280 px, per minute of 30 fps video):
  measured: 2-core CPU ≈ 3.5 frames/s → ~9 min per minute of video
  estimated: 8-core CPU ≈ 3–5 min | Apple Silicon (CoreML) ≈ 1–2 min | NVIDIA GPU (CUDA) ≈ 0.5–1 min
That's why the cutout is OPTIONAL: use it only on segments with an impact word or a background swap.

The first time, the RVM model (15 MB) and the onnxruntime-node npm package are only downloaded with
--download, after the user authorizes it.

Usage:
  node --import tsx tools/cut_out_person.ts clips/IMG_0042.mp4 --start 10 --end 25
  node --import tsx tools/cut_out_person.ts clips/IMG_0042.mp4 --width 1920 --prores

Options:
  clip
  --start T             default 0
  --end T
  --width N             longest side during processing (default 1920 = maximum quality; 1280 is ~2× faster)
  --download            authorizes downloading the model (15 MB) and onnxruntime-node the first time — only after the user agrees
  --engine {auto,videomama,rvm,mediapipe}
                        auto = the best available: videomama (NVIDIA GPU, non-commercial use) → rvm → mediapipe
  --videomama-dir DIR   folder of the VideoMaMa clone (with checkpoints/)
  --videomama-python PY python of the VideoMaMa environment (conda/venv)
  --window N            VideoMaMa: frames per window (fewer = less video memory), default 16
  --prores              ProRes 4444 .mov instead of WebM VP9 (much larger file, decodes faster)
  --threshold X         alpha below this becomes 0 (removes haze in the background), default 0.03
  --browser PATH        Chrome/Edge/Chromium for the MediaPipe engine (default: VIDEO_MAKER_BROWSER, the render's, system)
  -h, --help            show this help`;

const MODEL_URL = 'https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx';
const MODEL_SHA256 = '88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828';
const SELFIE_URL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
const ORT_PKG = 'onnxruntime-node';
const ORT_VERSION = '1.31.1';
const ORT_SIZE = '~310 MB (npm, native binaries)';

/** Each engine returns the alpha (0..1) of one RGBA frame (w*h*4 bytes). */
interface Engine {
  name: string;
  alpha(rgba: Buffer): Promise<Float32Array>;
  close(): Promise<void>;
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Model path, or a PendingDownload when missing and not authorized. Checks the sha256 like the Python version. */
async function getModel(allowed: boolean): Promise<string> {
  const f = path.join(MODELS_DIR, 'rvm_mobilenetv3_fp32.onnx');
  if (!isFile(f)) {
    if (!allowed) {
      throw new PendingDownload('RobustVideoMatting model (rvm_mobilenetv3_fp32.onnx, GPL-3.0)', '15 MB',
        'github.com/PeterL1n/RobustVideoMatting (releases)', MODELS_DIR);
    }
    fs.mkdirSync(MODELS_DIR, {recursive: true});
    console.log('downloading RVM model (15 MB, first time only)…');
    await download(MODEL_URL, f, 'rvm_mobilenetv3_fp32.onnx');
  }
  const h = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  if (h !== MODEL_SHA256) {
    fs.unlinkSync(f);
    fail("the downloaded model doesn't match (sha256). Run again; if it persists, download it manually from " + MODEL_URL);
  }
  return f;
}

/**
 * Imports a package that was just installed in this same process: Node caches the (then missing) package.json
 * of node_modules/<pkg>, so a normal resolve keeps failing until the next run. Resolves "main" by hand.
 */
async function importInstalled(pkg: string, original: unknown): Promise<any> {
  const dir = path.join(projectRoot(), 'node_modules', pkg);
  let main: string;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
    main = path.join(dir, meta.main || 'index.js');
  } catch {
    throw original;
  }
  const mod: any = await import(WINDOWS ? 'file:///' + main.replace(/\\/g, '/') : main);
  return mod && mod.default && Object.keys(mod).length <= 2 ? mod.default : mod;
}

/** Execution providers in order of preference for this platform (the GPU one falls back to CPU). */
function providers(): string[] {
  if (WINDOWS) return ['dml', 'cpu'];
  if (process.platform === 'darwin') return ['coreml', 'cpu'];
  return ['cuda', 'cpu'];
}

/** Recommended: RobustVideoMatting (recurrent, stable edge). */
class RVMCutout implements Engine {
  name = 'RVM';
  private s: any;
  private ort: any;
  private rec: any[] = [];
  private dr: any;
  private src: Float32Array;

  constructor(private w: number, private h: number) {
    this.src = new Float32Array(3 * w * h);
  }

  /** Collects what is missing (model, npm package) so a single authorization covers both. */
  static async create(download: boolean, ratio: number, w: number, h: number): Promise<RVMCutout> {
    const pending: PendingDownload[] = [];
    let model = '';
    let ort: any = null;
    try {
      model = await getModel(download);
    } catch (e) {
      if (!(e instanceof PendingDownload)) throw e;
      pending.push(e);
    }
    try {
      ort = await importOptional(ORT_PKG, ORT_VERSION, ORT_SIZE, 'RobustVideoMatting cutout', download);
    } catch (e) {
      if (e instanceof PendingDownload) pending.push(e);
      else if (download) ort = await importInstalled(ORT_PKG, e);
      else throw e;
    }
    if (pending.length) askAuthorization(pending);
    const r = new RVMCutout(w, h);
    r.ort = ort.InferenceSession ? ort : ort.default;
    const opts = (ep: string[]) => ({executionProviders: ep, graphOptimizationLevel: 'all', logSeverityLevel: 3});
    let prov = providers();
    try {
      r.s = await r.ort.InferenceSession.create(model, opts(prov));
    } catch {
      // GPU provider failing: falls back to CPU
      prov = ['cpu'];
      r.s = await r.ort.InferenceSession.create(model, opts(prov));
    }
    const zero = () => new r.ort.Tensor('float32', new Float32Array(1), [1, 1, 1, 1]);
    r.rec = [zero(), zero(), zero(), zero()];
    r.dr = new r.ort.Tensor('float32', new Float32Array([ratio]), [1]);
    r.name = `RVM (${prov[0]})`;
    return r;
  }

  async alpha(rgba: Buffer): Promise<Float32Array> {
    const {w, h, src} = this;
    const n = w * h;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      src[i] = rgba[j] / 255;
      src[n + i] = rgba[j + 1] / 255;
      src[2 * n + i] = rgba[j + 2] / 255;
    }
    const out = await this.s.run({
      src: new this.ort.Tensor('float32', src, [1, 3, h, w]),
      r1i: this.rec[0], r2i: this.rec[1], r3i: this.rec[2], r4i: this.rec[3], downsample_ratio: this.dr,
    });
    this.rec = [out.r1o, out.r2o, out.r3o, out.r4o];
    return out.pha.data as Float32Array;
  }

  async close(): Promise<void> {
    try {
      await this.s?.release?.();
    } catch {
      /* ignore */
    }
  }
}

/** Alternative: MediaPipe selfie segmentation (in a headless Chrome). Much faster and no onnxruntime, but the edge
 * (hair, fingers) is rougher. The mask is smoothed over time so it doesn't flicker. */
class MediaPipeCutout implements Engine {
  name = 'MediaPipe selfie (Tasks)';
  private previous: Float32Array | null = null;
  private vision!: Vision;

  constructor(private w: number, private h: number) {}

  static async create(download: boolean, w: number, h: number, browser?: string): Promise<MediaPipeCutout> {
    const f = path.join(MODELS_DIR, 'selfie_segmenter.tflite');
    const pending: PendingDownload[] = [];
    if (!isFile(f) && !download) {
      pending.push(new PendingDownload('MediaPipe selfie_segmenter model (Apache 2.0)', '0.3 MB', 'storage.googleapis.com (Google)', MODELS_DIR));
    }
    try {
      findBrowser(browser, false);
    } catch (e) {
      if (!(e instanceof PendingDownload)) throw e;
      if (!download) pending.push(e);
    }
    if (pending.length) askAuthorization(pending);
    if (!isFile(f)) {
      fs.mkdirSync(MODELS_DIR, {recursive: true});
      await download_(SELFIE_URL, f);
    }
    const m = new MediaPipeCutout(w, h);
    m.vision = await Vision.open({
      tasks: {segmenter: {model: f, options: {outputConfidenceMasks: true, outputCategoryMask: false}}},
      mode: 'IMAGE', browser, allowBrowserDownload: download,
    });
    if (!m.vision.loaded.includes('segmenter')) {
      await m.vision.close();
      throw new Error(m.vision.errors.segmenter || 'selfie segmenter did not load');
    }
    return m;
  }

  async alpha(rgba: Buffer): Promise<Float32Array> {
    const [r] = await this.vision.detect([{data: rgba, width: this.w, height: this.h, timestamp: 0}]);
    const n = this.w * this.h;
    const m = new Float32Array(n);
    const src = r.mask;
    if (src) {
      for (let i = 0; i < n; i++) {
        const v = (src[i] / 255 - 0.25) / 0.5; // edge contrast
        m[i] = v < 0 ? 0 : v > 1 ? 1 : v;
      }
    }
    if (this.previous) {
      const p = this.previous;
      for (let i = 0; i < n; i++) m[i] = 0.6 * m[i] + 0.4 * p[i]; // temporal smoothing
    }
    this.previous = m;
    return m;
  }

  async close(): Promise<void> {
    await this.vision?.close();
  }
}

const download_ = (url: string, dest: string) => download(url, dest, path.basename(dest));

const VIDEOMAMA_WARNING =
  '⚠ VideoMaMa: code CC BY-NC 4.0 = NON-commercial use. For monetized video use --engine rvm. (github.com/cvlab-kaist/VideoMaMa)';

/** Where VideoMaMa is: --videomama-dir/--videomama-python, environment variables or the project's .env. */
function videomamaConfig(dir: string | undefined, python: string | undefined, root: string): [string, string] | null {
  const env = readEnv(root);
  const folder = dir || env.VIDEO_MAKER_VIDEOMAMA || process.env.VIDEO_MAKER_VIDEOMAMA;
  const py = python || env.VIDEO_MAKER_VIDEOMAMA_PYTHON || process.env.VIDEO_MAKER_VIDEOMAMA_PYTHON;
  if (!folder || !py) return null;
  const d = path.resolve(folder.replace(/^~(?=$|[\\/])/, os.homedir()));
  const ok = isFile(path.join(d, 'pipeline_svd_mask.py')) && isDir(path.join(d, 'checkpoints', 'VideoMaMa')) &&
    isDir(path.join(d, 'checkpoints', 'stable-video-diffusion-img2vid-xt'));
  return ok && (isFile(py) || findExecutable(py)) ? [d, py] : null;
}

/** Writes raw frames into an ffmpeg process (stdin), respecting backpressure. */
class FrameWriter {
  p: ChildProcessWithoutNullStreams;
  private exited: Promise<number>;
  private stderr = '';
  constructor(ff: string, args: string[]) {
    this.p = spawn(ff, args, {stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true}) as ChildProcessWithoutNullStreams;
    this.p.stdout.resume();
    this.p.stderr.on('data', (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-3000);
      process.stderr.write(d);
    });
    this.p.stdin.on('error', () => undefined);
    this.exited = new Promise((resolve) => this.p.on('close', (c) => resolve(c ?? 1)));
  }

  async write(buf: Buffer | Uint8Array): Promise<void> {
    if (!this.p.stdin.write(buf)) {
      await new Promise<void>((resolve) => {
        const done = () => {
          this.p.stdin.off('drain', done);
          this.p.off('close', done);
          resolve();
        };
        this.p.stdin.on('drain', done);
        this.p.on('close', done);
      });
    }
  }

  async close(): Promise<number> {
    this.p.stdin.end();
    return this.exited;
  }
}

/** Recommended for maximum quality (non-commercial use): VideoMaMa (Adobe/KAIST, 2026), one-step mask-guided
 * video diffusion. Needs an NVIDIA GPU and its own Python environment (docs/alternatives.md).
 * The guide mask comes from RVM (or MediaPipe); VideoMaMa refines hair, fingers and edges. */
class VideoMaMaCutout implements Engine {
  name: string;
  private tmp: string | null = null;
  private reader: AsyncGenerator<Buffer> | null = null;
  private size = 0;

  constructor(private repo: string, private py: string, private guide: Engine, private ff: string, private root: string) {
    this.name = `VideoMaMa (guide: ${guide.name})`;
  }

  async prepare(source: string, start: number, end: number, w: number, h: number, window: number): Promise<void> {
    console.log(VIDEOMAMA_WARNING);
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'videomama_'));
    const q = path.join(this.tmp, 'frames');
    const m = path.join(this.tmp, 'masks');
    const s = path.join(this.tmp, 'alpha');
    for (const d of [q, m, s]) fs.mkdirSync(d);
    const trim = ['-ss', start.toFixed(3), '-t', (end - start).toFixed(3), '-i', source, '-an'];
    run([this.ff, '-hide_banner', '-loglevel', 'error', '-nostdin', ...trim, '-vf', `scale=${w}:${h}:flags=bicubic`,
      '-start_number', '0', path.join(q, '%06d.png')]);
    // guide mask frame by frame with the fallback engine (RVM or MediaPipe)
    const writer = new FrameWriter(this.ff, ['-hide_banner', '-loglevel', 'error', '-y', '-nostdin', '-f', 'rawvideo',
      '-pix_fmt', 'gray', '-s', `${w}x${h}`, '-i', '-', '-start_number', '0', path.join(m, '%06d.png')]);
    const mask = new Uint8Array(w * h);
    for await (const buf of readFrames(['-hide_banner', '-loglevel', 'error', '-nostdin', ...trim,
      '-vf', `scale=${w}:${h}:flags=bicubic,format=rgba`, '-f', 'rawvideo', '-'], w * h * 4)) {
      const al = await this.guide.alpha(buf);
      for (let i = 0; i < mask.length; i++) mask[i] = al[i] > 0.5 ? 255 : 0;
      await writer.write(Buffer.from(mask));
    }
    await writer.close();
    await this.guide.close();
    // VideoMaMa works at 1024×576 (or 576×1024 for vertical video)
    const [vw, vh] = w >= h ? [1024, 576] : [576, 1024];
    const worker = path.join(this.root, 'tools', 'videomama_worker.py');
    console.log(`  running VideoMaMa (${vw}×${vh}, windows of ${window} frames)…`);
    const code = await new Promise<number>((resolve) => {
      const p = spawn(this.py, [worker, '--repo', this.repo, '--frames', q, '--masks', m, '--output', s,
        '--width', String(vw), '--height', String(vh), '--window', String(window)],
      {stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: {...process.env, PYTHONIOENCODING: 'utf-8'}});
      let tail: string[] = [];
      let rest = '';
      const onData = (d: Buffer) => {
        rest += d.toString('utf-8');
        const lines = rest.split(/\r?\n/);
        rest = lines.pop() || '';
        for (const raw of lines) {
          const line = raw.trimEnd();
          tail = [...tail, line].slice(-12);
          if (line.startsWith('{')) {
            try {
              const j = JSON.parse(line);
              console.log(`  VideoMaMa: ${j.done}/${j.total} frames (${j.seconds}s)`);
            } catch {
              /* ignore */
            }
          } else if (line.startsWith('WARNING') || line.startsWith('ERROR')) {
            console.log('  ' + line);
          }
        }
      };
      p.stdout.on('data', onData);
      p.stderr.on('data', onData);
      p.on('error', (e) => {
        tail.push(String(e.message));
        resolve(1);
      });
      p.on('close', (c) => {
        if (c !== 0) {
          this.cleanup();
          fail('VideoMaMa failed:\n  ' + tail.join('\n  ') + '\n  No GPU or out of memory? Use --engine rvm (alternative) or --window 8.');
        }
        resolve(0);
      });
    });
    if (code !== 0) fail('VideoMaMa failed to start. Use --engine rvm (alternative).');
    // reads the alpha back, already at the output size
    this.size = w * h;
    this.reader = readFrames(['-hide_banner', '-loglevel', 'error', '-nostdin', '-start_number', '0', '-i', path.join(s, '%06d.png'),
      '-vf', `scale=${w}:${h}:flags=bicubic,format=gray`, '-f', 'rawvideo', '-'], this.size);
  }

  async alpha(): Promise<Float32Array> {
    const out = new Float32Array(this.size);
    const r = this.reader ? await this.reader.next() : {done: true as const, value: undefined};
    if (r.done || !r.value) return out;
    const buf = r.value;
    for (let i = 0; i < this.size; i++) out[i] = buf[i] / 255;
    return out;
  }

  private cleanup(): void {
    if (this.tmp) fs.rmSync(this.tmp, {recursive: true, force: true});
    this.tmp = null;
  }

  async close(): Promise<void> {
    if (this.reader) await this.reader.return(undefined).catch(() => undefined);
    this.cleanup();
  }
}

async function createEngine(which: string, download: boolean, ratio: number, w: number, h: number, browser: string | undefined,
  vmmCfg: [string, string] | null = null, ff = '', root = ''): Promise<Engine> {
  const errors: string[] = [];
  if (which === 'auto' || which === 'videomama') {
    if (vmmCfg) {
      const guide = await createEngine('guide', download, ratio, w, h, browser); // guide mask: RVM or MediaPipe
      return new VideoMaMaCutout(vmmCfg[0], vmmCfg[1], guide, ff, root);
    }
    if (which === 'videomama') {
      fail('VideoMaMa not configured: pass --videomama-dir and --videomama-python (or VIDEO_MAKER_VIDEOMAMA and ' +
        'VIDEO_MAKER_VIDEOMAMA_PYTHON in .env). Install: docs/alternatives.md → Cutout. Alternative: --engine rvm.', 2);
    }
    console.log('  (VideoMaMa, the recommended one for non-commercial use, is not configured — using the next option)');
  }
  const names = ['auto', 'videomama', 'guide'].includes(which) ? ['rvm', 'mediapipe'] : [which];
  for (const name of names) {
    try {
      return name === 'rvm' ? await RVMCutout.create(download, ratio, w, h) : await MediaPipeCutout.create(download, w, h, browser);
    } catch (e) {
      const why = String((e as Error)?.message ?? e).split('\n')[0].slice(0, 200);
      errors.push(`${name}: ${why}`);
      if (name !== names[names.length - 1]) console.log(`  (${name} unavailable: ${why} — trying the next option)`);
    }
  }
  fail('no cutout engine available:\n  ' + errors.join('\n  ') +
    `\n  Recommended: RVM (run again with --download to install ${ORT_PKG}@${ORT_VERSION} and the model).` +
    ' Alternative: MediaPipe (npm ci + a Chrome/Edge/Chromium, --browser PATH).' +
    '\n  Install only with the user\'s authorization (docs/alternatives.md → Cutout).', 2);
}

async function main(): Promise<void> {
  setupConsole();
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        start: {type: 'string', default: '0'},
        end: {type: 'string'},
        width: {type: 'string', default: '1920'},
        download: {type: 'boolean', default: false},
        engine: {type: 'string', default: 'auto'},
        'videomama-dir': {type: 'string'},
        'videomama-python': {type: 'string'},
        window: {type: 'string', default: '16'},
        prores: {type: 'boolean', default: false},
        threshold: {type: 'string', default: '0.03'},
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
  if (!['auto', 'videomama', 'rvm', 'mediapipe'].includes(a.engine!)) fail(`--engine must be auto, videomama, rvm or mediapipe (got ${a.engine})`, 2);
  const widthArg = parseInt(a.width!, 10);
  const windowArg = parseInt(a.window!, 10);
  const threshold = parseFloat(a.threshold!);
  if (!(widthArg > 0) || !(windowArg > 0) || !Number.isFinite(threshold)) fail('--width/--window must be positive integers and --threshold a number', 2);

  const {ffmpeg: ff} = requireFfmpeg();
  const root = projectRoot();
  const rel = parsed.positionals[0].replace(/\\/g, '/').replace(/^public\//, '');
  const pub = path.join(root, 'public');
  const source = requireInside(path.join(pub, rel), pub, 'clip');
  if (!isFile(source)) fail(`clip does not exist: public/${rel}`);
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
  const width = W >= H ? Math.min(widthArg, W) : Math.min(widthArg, H);
  const k = width / Math.max(W, H);
  const w = Math.max(2, Math.round((W * k) / 2) * 2);
  const h = Math.max(2, Math.round((H * k) / 2) * 2);
  const ratio = Math.min(1, 480 / Math.max(w, h));

  const engine = await createEngine(a.engine!, a.download!, ratio, w, h, a.browser,
    videomamaConfig(a['videomama-dir'], a['videomama-python'], root), ff, root);
  console.log(`${rel}: ${start.toFixed(1)}–${end.toFixed(1)}s, ${w}×${h}, ${+fps.toFixed(3)} fps, engine ${engine.name}`);

  const folder = path.join(root, 'public', 'cutouts');
  fs.mkdirSync(folder, {recursive: true});
  const ext = a.prores ? '.mov' : '.webm';
  const base = `${safeName(path.parse(source).name)}_alpha`;
  const destination = path.join(folder, base + ext);
  const tmp = path.join(folder, `${base}.partial${ext}`);
  const codec = a.prores
    ? ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0', '-qscale:v', '11']
    : ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '32', '-deadline', 'realtime',
      '-cpu-used', '8', '-row-mt', '1', '-auto-alt-ref', '0', '-g', String(Math.round(fps))];
  const writer = new FrameWriter(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'rgba',
    '-s', `${w}x${h}`, '-r', fps.toFixed(6), '-i', '-', ...codec, '-an', tmp]);
  const empty = Buffer.alloc(w * h * 4);
  const before = Math.round(start * fps);
  for (let i = 0; i < before; i++) await writer.write(empty); // before the segment: transparent (keeps the alignment with the clip)

  const t0 = Date.now();
  if (engine instanceof VideoMaMaCutout) await engine.prepare(source, start, end, w, h, windowArg);
  let n = 0;
  const total = Math.trunc((end - start) * fps);
  let last = 0;
  let failure = '';
  try {
    for await (const img of readFrames(['-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', start.toFixed(3), '-t', (end - start).toFixed(3),
      '-i', source, '-an', '-vf', `scale=${w}:${h}:flags=bicubic,format=rgba`, '-f', 'rawvideo', '-'], w * h * 4)) {
      const alpha = await engine.alpha(img);
      // img is already RGBA: only the alpha channel is replaced
      for (let i = 0, j = 3; i < w * h; i++, j += 4) {
        const al = alpha[i] < threshold ? 0 : alpha[i];
        img[j] = Math.max(0, Math.min(255, Math.trunc(al * 255 + 0.5)));
      }
      await writer.write(img);
      n += 1;
      if (Date.now() - last > 3000) {
        const speed = n / Math.max(0.001, (Date.now() - t0) / 1000);
        console.log(`  ${n}/${total} frames (${speed.toFixed(1)} f/s, ~${((total - n) / Math.max(speed, 0.01)).toFixed(0)}s left)`);
        last = Date.now();
      }
    }
  } catch (e) {
    failure = String((e as Error)?.message ?? e).split('\n')[0];
  }
  const code = await writer.close();
  await engine.close();
  if (code !== 0 || n === 0 || failure) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    fail('failed to generate the cutout video' + (failure ? `: ${failure}` : ''));
  }
  fs.renameSync(tmp, destination);
  const spent = (Date.now() - t0) / 1000;
  const perMin = (spent / Math.max(0.001, n / fps)) * 60 / 60;
  console.log(`ok: ${n} frames in ${spent.toFixed(0)}s (${(n / Math.max(spent, 0.001)).toFixed(1)} f/s ≈ ${perMin.toFixed(1)} min per minute of video)`);
  console.log(`In the shot: "cutout": "cutouts/${path.basename(destination)}"`);
}

main().catch((e) => fail(String((e as Error)?.stack || e)));
