/**
 * Exports the video with Remotion (see HELP below).
 * Remotion's output ("Rendered x/y" lines etc.) is passed through so the panel can show progress;
 * the panel also parses the final `DONE: <path> (` line.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {computeTimeline} from '../src/timeline';
import {
  PendingDownload,
  askAuthorization,
  cli,
  fail,
  isMain,
  mediaDuration,
  npxExe,
  numArg,
  parseTime,
  projectRoot,
  pyFixed,
  readProject,
  roundHalf,
  safeName,
  setupConsole,
  spawnProcess,
  takeMulti,
} from './common';

const GL_CHOICES = ['angle', 'swangle', 'egl', 'swiftshader', 'vulkan', 'angle-egl'];
const USAGE =
  'usage: render.ts [-h] [--fast] [--segment START END] [--composition COMPOSITION] [--output OUTPUT]\n' +
  '                 [--gl {angle,swangle,egl,swiftshader,vulkan,angle-egl}] [--browser BROWSER] [--prepare-browser]\n' +
  '                 [--download] [--cache-mb CACHE_MB] [--concurrency CONCURRENCY]';
const HELP = `${USAGE}

Exports the video with Remotion.

  npx tsx tools/render.ts                      # final video, output/<title>.mp4 (CRF 18)
  npx tsx tools/render.ts --fast               # draft: half resolution, CRF 28
  npx tsx tools/render.ts --segment 1:20 1:45  # only a segment (s or mm:ss)
  npx tsx tools/render.ts --composition Short-battery-hook
  npx tsx tools/render.ts --gl swangle         # machine without a GPU / 3D scene coming out black
  npx tsx tools/render.ts --prepare-browser --download   # 1st time, with authorization (~100 MB)

Remotion's output ("Rendered x/y" lines etc.) is passed through so the panel can show progress.

options:
  -h, --help            show this help message and exit
  --fast                draft: --scale 0.5 and CRF 28
  --segment START END
  --composition COMPOSITION
  --output OUTPUT       output file (default output/<title>[-draft].mp4)
  --gl {angle,swangle,egl,swiftshader,vulkan,angle-egl}
                        OpenGL renderer
  --browser BROWSER     path to a local Chrome/Chromium (or the VIDEO_MAKER_BROWSER variable)
  --prepare-browser     only installs the render browser (use with --download)
  --download            authorizes Remotion to download Chrome Headless Shell (~100 MB) the 1st time
  --cache-mb CACHE_MB   Remotion video frame cache in MB (default: 1/6 of RAM)
  --concurrency CONCURRENCY
                        frames in parallel (e.g. 4 or 50%)
`;

const BROWSER_NAMES = new Set(['chrome-headless-shell', 'chrome-headless-shell.exe', 'headless_shell', 'headless_shell.exe']);

export function remotionBrowserInstalled(root: string): boolean {
  const folder = path.join(root, 'node_modules', '.remotion');
  const walk = (dir: string): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, {withFileTypes: true});
    } catch {
      return false;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (walk(p)) return true;
      } else if (BROWSER_NAMES.has(e.name)) {
        try {
          if (fs.statSync(p).isFile()) return true;
        } catch {
          /* broken link */
        }
      }
    }
    return false;
  };
  return walk(folder);
}

function videoCache(mb?: number): number {
  if (mb) return mb * 1024 * 1024;
  let total = 8 * 1024 ** 3;
  try {
    total = os.totalmem() || total;
  } catch {
    /* default */
  }
  return Math.max(512 * 1024 ** 2, Math.min(4 * 1024 ** 3, Math.floor(total / 6)));
}

function usageError(msg: string): never {
  process.stderr.write(`${USAGE}\nrender.ts: error: ${msg}\n`);
  process.exit(2);
}

const browserPending = (root: string) =>
  new PendingDownload(
    "Remotion's Chrome Headless Shell (used only for rendering)",
    '~100 MB',
    'remotion.media / Google storage',
    path.join(root, 'node_modules', '.remotion'),
  );

async function main(): Promise<void> {
  setupConsole();
  const seg = takeMulti(process.argv.slice(2), '--segment', 2);
  const {values: a} = cli(
    HELP,
    {
      fast: {type: 'boolean'},
      composition: {type: 'string'},
      output: {type: 'string'},
      gl: {type: 'string'},
      browser: {type: 'string'},
      'prepare-browser': {type: 'boolean'},
      download: {type: 'boolean'},
      'cache-mb': {type: 'string'},
      concurrency: {type: 'string'},
    },
    seg.rest,
  );
  if (a.gl !== undefined && !GL_CHOICES.includes(a.gl)) {
    usageError(`argument --gl: invalid choice: '${a.gl}' (choose from ${GL_CHOICES.map((c) => `'${c}'`).join(', ')})`);
  }
  const composition = a.composition ?? 'Video';
  const cacheMb = a['cache-mb'] !== undefined ? numArg(a['cache-mb'], 0, '--cache-mb', true) : undefined;

  const root = projectRoot();
  if (a['prepare-browser']) {
    if (remotionBrowserInstalled(root)) {
      console.log("Remotion's render browser is already installed.");
      return;
    }
    if (!a.download) askAuthorization([browserPending(root)]);
    const p = spawnProcess([npxExe(), 'remotion', 'browser', 'ensure'], {cwd: root, stdio: 'inherit'});
    const code = await new Promise<number>((resolve) => {
      p.on('error', () => resolve(1));
      p.on('close', (c) => resolve(c ?? 1));
    });
    process.exit(code);
  }
  const project: any = readProject(root);
  const fps: number = project.format.fps;
  let total: number;
  if (composition === 'Video') {
    total = computeTimeline(project).total;
  } else {
    const sid = composition.startsWith('Short-') ? composition.slice('Short-'.length) : composition;
    const s = (project.shorts || []).find((x: any) => x.id.replace(/ /g, '-') === sid || x.id === sid);
    total = s ? roundHalf((s.end - s.start) * fps) : 10 ** 9;
  }
  let name = safeName(project.title || 'video').toLowerCase();
  if (composition !== 'Video') name += '-' + safeName(composition).toLowerCase();
  if (a.fast) name += '-draft';
  const args = [npxExe(), 'remotion', 'render', composition];
  if (seg.values) {
    const q0 = Math.max(0, roundHalf(parseTime(seg.values[0]) * fps));
    const q1 = Math.min(total - 1, roundHalf(parseTime(seg.values[1]) * fps) - 1);
    if (q1 <= q0) fail('invalid segment');
    args.push(`--frames=${q0}-${q1}`);
    name += `-segment-${q0}-${q1}`;
  }
  const output = a.output ? a.output : path.join(root, 'output', `${name}.mp4`);
  fs.mkdirSync(path.dirname(path.resolve(output)), {recursive: true});
  args.push(output);
  args.push('--codec=h264', '--audio-codec=aac', '--audio-bitrate=192k', '--pixel-format=yuv420p');
  if (a.fast) args.push('--scale=0.5', '--crf=28', '--jpeg-quality=70');
  else args.push('--crf=18');
  if (a.gl) args.push(`--gl=${a.gl}`);
  if (a.concurrency) args.push(`--concurrency=${a.concurrency}`);
  // Remotion's compositor caches video frames (default: half the RAM). With the Studio open at the
  // same time this can run out of memory (process killed with SIGKILL). We cap it at 1/6 of RAM, between 512 MB and 4 GB.
  args.push(`--offthreadvideo-cache-size-in-bytes=${videoCache(cacheMb)}`);
  // network that blocks the Chrome Headless Shell download (remotion.media): point to a local Chrome/Chromium
  const browser = a.browser || process.env.VIDEO_MAKER_BROWSER;
  if (browser) args.push(`--browser-executable=${browser}`);
  else if (!remotionBrowserInstalled(root) && !a.download) {
    askAuthorization([browserPending(root)], 'Alternative without a download: --browser PATH_TO_INSTALLED_CHROME.');
  }
  console.log('> ' + args.map((x, i) => (i === 0 ? path.basename(x) : x)).join(' '));
  const t0 = Date.now();
  // Relative --output: Remotion runs in the project folder; the Python tool resolved it against the cwd.
  const outputAbs = path.resolve(output);
  if (a.output && !path.isAbsolute(output)) args[args.indexOf(output)] = outputAbs;
  const proc = spawnProcess(args, {cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, FORCE_COLOR: '0'}});
  let pending = '';
  const onData = (d: Buffer) => {
    pending += d.toString('utf-8');
    const parts = pending.split(/\r\n|\r|\n/);
    pending = parts.pop() ?? '';
    for (const line of parts) process.stdout.write(line + '\n');
  };
  proc.stdout!.on('data', onData);
  proc.stderr!.on('data', onData);
  const code = await new Promise<number>((resolve) => {
    proc.on('error', () => resolve(1));
    proc.on('close', (c) => resolve(c ?? 1));
  });
  if (pending) process.stdout.write(pending + '\n');
  if (code !== 0) fail('the render failed. If it is a 3D/WebGL scene, try: --gl swangle (see docs/README)');
  const d = mediaDuration(outputAbs);
  const size = fs.statSync(outputAbs).size;
  console.log(`DONE: ${output} (${pyFixed(d, 1)}s of video, ${pyFixed(size / 1e6, 1)} MB, in ${pyFixed((Date.now() - t0) / 1000, 0)}s)`);
}

if (isMain(import.meta.url)) main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
