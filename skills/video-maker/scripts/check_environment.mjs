#!/usr/bin/env node
// Checks whether this machine has everything needed to edit with video-maker and says how to install what is missing.
// Node built-ins only (runs before any npm install).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELP = `Checks whether this machine has everything needed to edit with video-maker and says how to install what is missing.

Required: Node.js 20.19+ or 22.12+ (npm/npx), ffmpeg 6+ and ffprobe.
Recommended: a Chrome/Chromium browser (MediaPipe tracking, render).
Optional npm packages, installed on demand by the tools (with authorization): @huggingface/transformers
(transcription), sherpa-onnx-node + phonemizer (Piper voice, fallback transcription), onnxruntime-node (person cutout). Optional Python 3.9+: only for the Chatterbox / VideoMaMa extras.

Usage: node check_environment.mjs            (exits with code 1 if something required is missing)

options:
  -h, --help  show this help message and exit`;

const WINDOWS = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const HERE = path.dirname(fileURLToPath(import.meta.url));

function which(name) {
  const exts = WINDOWS ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch { /* not here */ }
    }
  }
  return null;
}

function run(args) {
  const exe = which(args[0]);
  if (!exe) return null;
  const cmdShim = WINDOWS && /\.(cmd|bat)$/i.test(exe);
  try {
    const r = spawnSync(cmdShim ? `"${exe}"` : exe, args.slice(1),
      { encoding: 'utf8', timeout: 30000, shell: cmdShim, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    if (r.error) return null;
    return (r.stdout || '') + (r.stderr || '');
  } catch {
    return null;
  }
}

function linuxPackageManager() {
  for (const g of ['apt', 'dnf', 'pacman', 'zypper']) if (which(g)) return g;
  return 'apt';
}

function installHint(item) {
  const table = {
    node: { win: 'winget install OpenJS.NodeJS.LTS', mac: 'brew install node',
      apt: 'the LTS from https://nodejs.org/en/download (the one of apt is usually too old)', dnf: 'sudo dnf install nodejs',
      pacman: 'sudo pacman -S nodejs npm', zypper: 'sudo zypper install nodejs' },
    ffmpeg: { win: 'winget install Gyan.FFmpeg', mac: 'brew install ffmpeg',
      apt: 'sudo apt install ffmpeg', dnf: 'sudo dnf install ffmpeg  (enable RPM Fusion)',
      pacman: 'sudo pacman -S ffmpeg', zypper: 'sudo zypper install ffmpeg-7' },
    python: { win: 'winget install Python.Python.3.12', mac: 'brew install python@3.12',
      apt: 'sudo apt install python3 python3-pip', dnf: 'sudo dnf install python3 python3-pip',
      pacman: 'sudo pacman -S python python-pip', zypper: 'sudo zypper install python3' },
    browser: { win: 'winget install Google.Chrome   (or, in the project: node --import tsx tools/render.ts --prepare-browser)',
      mac: 'brew install --cask google-chrome   (or, in the project: node --import tsx tools/render.ts --prepare-browser)',
      apt: 'sudo apt install chromium   (or, in the project: node --import tsx tools/render.ts --prepare-browser)',
      dnf: 'sudo dnf install chromium   (or, in the project: node --import tsx tools/render.ts --prepare-browser)',
      pacman: 'sudo pacman -S chromium   (or, in the project: node --import tsx tools/render.ts --prepare-browser)',
      zypper: 'sudo zypper install chromium   (or, in the project: node --import tsx tools/render.ts --prepare-browser)' },
  };
  const key = WINDOWS ? 'win' : (MAC ? 'mac' : linuxPackageManager());
  return table[item][key];
}

function version(txt, pattern = /(\d+)\.(\d+)/) {
  if (!txt) return null;
  const m = txt.match(pattern);
  return m ? m.slice(1).map(Number) : null;
}

let gpuCache;
function gpu() {
  if (gpuCache !== undefined) return gpuCache;
  gpuCache = 'not detected (3D renders may need --gl=swangle)';
  if (which('nvidia-smi')) {
    const out = run(['nvidia-smi', '--query-gpu=name', '--format=csv,noheader']);
    if (out && out.trim()) gpuCache = 'NVIDIA ' + out.trim().split(/\r?\n/)[0];
  } else if (MAC && os.arch() === 'arm64') {
    gpuCache = 'Apple Silicon (Metal/CoreML)';
  }
  return gpuCache;
}

// .env values of the current folder (the project, when run from it)
function readDotEnv() {
  const cfg = {};
  const env = path.join(process.cwd(), '.env');
  try {
    for (const line of fs.readFileSync(env, 'utf8').split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i < 0) continue;
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
      if (k && v) cfg[k] = v;
    }
  } catch { /* no .env */ }
  return cfg;
}

function envVar(name, dotenv) {
  return process.env[name] || dotenv[name] || '';
}

/** Is VideoMaMa configured? (VIDEO_MAKER_VIDEOMAMA and VIDEO_MAKER_VIDEOMAMA_PYTHON in the environment or in the current folder's .env) */
function videomamaOk(dotenv) {
  const d = envVar('VIDEO_MAKER_VIDEOMAMA', dotenv);
  const py = envVar('VIDEO_MAKER_VIDEOMAMA_PYTHON', dotenv);
  if (!d || !py) return false;
  return fs.existsSync(path.join(d, 'pipeline_svd_mask.py'))
    && fs.existsSync(path.join(d, 'checkpoints', 'VideoMaMa'))
    && (fs.existsSync(py) || !!which(py));
}

/** Project folders whose node_modules may hold the optional packages: the current folder and, when this script
 * lives in <project>/tools, that project. */
function projectDirs() {
  const dirs = [process.cwd()];
  const parent = path.dirname(HERE);
  if (path.basename(HERE) === 'tools' && fs.existsSync(path.join(parent, 'project.json'))) dirs.push(parent);
  return [...new Set(dirs.map((d) => path.resolve(d)))];
}

function npmPackage(pkg) {
  for (const d of projectDirs()) {
    const file = path.join(d, 'node_modules', ...pkg.split('/'), 'package.json');
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')).version || 'installed';
    } catch { /* not here */ }
  }
  return null;
}

function findFile(dir, names, depth) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) if (e.isFile() && names.includes(e.name)) return path.join(dir, e.name);
  if (depth <= 0) return null;
  for (const e of entries) {
    if (e.isDirectory()) {
      const f = findFile(path.join(dir, e.name), names, depth - 1);
      if (f) return f;
    }
  }
  return null;
}

/** Browser for MediaPipe (tools/vision.ts) and the render: same search order as the tools. */
function browser() {
  const env = process.env.VIDEO_MAKER_BROWSER;
  if (env && fs.existsSync(env)) return { path: env, source: 'VIDEO_MAKER_BROWSER' };
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || (MAC ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
    : WINDOWS ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright')
      : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ms-playwright'));
  const shell = findFile(cache, ['chrome-headless-shell', 'chrome-headless-shell.exe', 'headless_shell', 'headless_shell.exe'], 3);
  if (shell) return { path: shell, source: 'render browser' };
  const candidates = [];
  if (WINDOWS) {
    for (const base of [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
      if (!base) continue;
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(base, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else if (MAC) {
    for (const app of ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser']) {
      candidates.push(`/Applications/${app}.app/Contents/MacOS/${app}`,
        path.join(os.homedir(), `Applications/${app}.app/Contents/MacOS/${app}`));
    }
  }
  for (const c of candidates) if (fs.existsSync(c)) return { path: c, source: 'system' };
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'chrome']) {
    const p = which(name);
    if (p) return { path: p, source: 'system' };
  }
  return null;
}

/** Python for the optional extras: same preference as tools/common.ts pythonCommand(). */
function python() {
  const cmds = WINDOWS ? [['py', '-3'], ['python']] : [['python3'], ['python']];
  for (const cmd of cmds) {
    const exe = which(cmd[0]);
    if (!exe) continue;
    if (WINDOWS && exe.includes('WindowsApps')) continue; // Microsoft Store shortcut
    const out = run([...cmd, '-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])']);
    const v = version(out, /(\d+)\.(\d+)\.(\d+)/);
    if (v) return { cmd, version: v };
  }
  return null;
}

function pythonHas(py, mod) {
  if (!py) return false;
  const out = run([...py.cmd, '-c', `import importlib.util,sys; print("yes" if importlib.util.find_spec("${mod}") else "no")`]);
  return !!out && out.trim().endsWith('yes');
}

/** What tools/record_screen.ts can use here. */
function screenFeatures(ffmpegVersion) {
  const obs = ['OBS Studio with --obs', !!which('obs') || fs.existsSync(WINDOWS ? path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'obs-studio') : '/Applications/OBS.app'), 'https://obsproject.com'];
  if (MAC) {
    return [['screen or window, with sound (macOS 15+)', parseInt(os.release(), 10) >= 24 && !!run(['xcode-select', '-p']), 'xcode-select --install; then allow Screen Recording in System Settings'], obs];
  }
  if (WINDOWS) {
    const newEnough = !!ffmpegVersion && (ffmpegVersion[0] > 8 || (ffmpegVersion[0] === 8 && ffmpegVersion[1] >= 1));
    return [['screen or window, without sound (ffmpeg 8.1+)', newEnough, installHint('ffmpeg')], [obs[0] + ', with the sound of the computer', obs[1], 'winget install OBSProject.OBSStudio']];
  }
  if (process.env.XDG_SESSION_TYPE === 'wayland') {
    return [['screen or window, with sound (gpu-screen-recorder)', !!which('gpu-screen-recorder'), 'https://git.dec05eba.com/gpu-screen-recorder'],
      ['screen, with sound (wf-recorder, wlroots only)', !!which('wf-recorder'), 'package wf-recorder'], obs];
  }
  return [['screen or window, with sound (ffmpeg, X11)', !!ffmpegVersion, installHint('ffmpeg')], obs];
}

function main() {
  if (process.argv.slice(2).some((x) => x === '-h' || x === '--help')) {
    console.log(HELP);
    return 0;
  }
  const missingRequired = [];
  const lines = [];
  const item = (ok, name, det, hint = '', required = true) => {
    const sym = ok ? '✔' : (required ? '✖' : '–');
    lines.push(` ${sym} ${name.padEnd(22)} ${det}`);
    if (!ok && hint) lines.push(`     → ${hint}`);
    if (!ok && required) missingRequired.push(name);
  };

  lines.push(`System: ${os.type()} ${os.release()} (${os.arch()}) — GPU: ${gpu()}`);

  const node = process.version;
  const vn = version(node, /v(\d+)\.(\d+)/);
  // the versions Vite and Free Motion support
  const supported = vn && ((vn[0] === 20 && vn[1] >= 19) || (vn[0] === 22 && vn[1] >= 12) || vn[0] > 22);
  item(!!supported, 'Node.js 20.19+ or 22.12+', node, installHint('node'));
  const npx = which(WINDOWS ? 'npx.cmd' : 'npx') || which('npx');
  item(!!npx, 'npx', npx ? 'ok' : 'not found', 'comes with Node.js');

  const ff = run(['ffmpeg', '-hide_banner', '-version']);
  const vf = version(ff, /ffmpeg version n?(\d+)\.(\d+)/);
  item(!!ff, 'ffmpeg', ff ? ff.split(/\r?\n/)[0].slice(0, 60) : 'not found', installHint('ffmpeg'));
  const fp = run(['ffprobe', '-version']);
  item(!!fp, 'ffprobe', fp ? 'ok' : 'not found', 'comes with ffmpeg');
  let encoders = '';
  if (ff) {
    encoders = run(['ffmpeg', '-hide_banner', '-encoders']) || '';
    item(encoders.includes('libx264'), 'ffmpeg: libx264', encoders.includes('libx264') ? 'ok' : 'missing', installHint('ffmpeg'));
    item(encoders.includes('libvpx-vp9'), 'ffmpeg: libvpx-vp9',
      encoders.includes('libvpx-vp9') ? 'ok (cutout with transparency)' : 'missing — use --prores for the cutout', '', false);
    if (vf && vf[0] < 5) lines.push('     → old ffmpeg; version 6 or newer recommended');
  }

  const br = browser();
  item(!!br, 'Browser (Chromium)', br ? `${br.source}: ${br.path}` : 'not found — MediaPipe tracking/Shorts face, render',
    installHint('browser'), false);

  const transformers = npmPackage('@huggingface/transformers');
  const sherpa = npmPackage('sherpa-onnx-node');
  const phonemizer = npmPackage('phonemizer');
  const ort = npmPackage('onnxruntime-node');
  lines.push('Optional (npm, installed on demand by the tools after authorization — only in the project folder):');
  item(!!transformers, '@huggingface/transformers', transformers ? `ok (${transformers})` : 'not installed — transcription (Whisper with word timestamps)',
    'the tool asks for authorization and installs it (re-run it with --download)', false);
  item(!!sherpa, 'sherpa-onnx-node', sherpa ? `ok (${sherpa})` : 'not installed — Piper voice, fallback transcription',
    'the tool asks for authorization and installs it (re-run it with --download)', false);
  item(!!phonemizer, 'phonemizer', phonemizer ? `ok (${phonemizer})` : 'not installed — Piper voice (espeak-ng phonemes)',
    'the tool asks for authorization and installs it (re-run it with --download)', false);
  item(!!ort, 'onnxruntime-node', ort ? `ok (${ort})` : 'not installed — person cutout (RVM)',
    'the tool asks for authorization and installs it (re-run it with --download)', false);

  const py = python();
  lines.push('Optional (Python — only for the Chatterbox / VideoMaMa extras):');
  item(!!py, 'Python 3.9+', py ? py.version.join('.') : 'not found — not needed for anything else', installHint('python'), false);
  if (WINDOWS && !py) {
    const store = which('python');
    if (store && store.includes('WindowsApps')) {
      lines.push("     → 'python' points to the Microsoft Store shortcut. Install the real Python (winget) — the 'py' launcher will be used.");
    }
  }
  const chatterbox = pythonHas(py, 'chatterbox');
  if (py) {
    const pip = WINDOWS ? 'py -m pip' : 'python3 -m pip';
    item(chatterbox, 'chatterbox-tts', chatterbox ? 'ok' : 'not installed — local synthetic voice (free)',
      `${pip} install chatterbox-tts`, false);
  }

  // ---------------------------------------------------- recommended vs. alternatives, per feature
  const dotenv = readDotEnv();
  const g = gpu();
  const hasGpu = !g.startsWith('not');
  const pipHint = (pkg) => (py ? `${WINDOWS ? 'py -m pip' : 'python3 -m pip'} install ${pkg}` : `install Python 3.9+ (${installHint('python')}), then pip install ${pkg}`);
  const onDemand = (pkg) => `installed by the tool on first use (asks authorization; ${pkg})`;
  const features = [
    ['Narration', [
      ['ElevenLabs (cloud, the most natural)', true, "needs a key in the project's .env; commercial use from the Starter plan up"],
      ['Chatterbox (local, free, clones voices)', chatterbox, pipHint('chatterbox-tts') + ' — ~3 GB of models; best with a GPU'],
      ['Piper (local, light, more robotic voice)', 'asks', onDemand('sherpa-onnx-node + phonemizer + voice model')],
      ['Own voice (you record it)', true, 'needs transcription (below)']]],
    ['Transcription', [
      ['Whisper via transformers.js (word timestamps)', 'asks', onDemand('@huggingface/transformers + Whisper model')],
      ['Whisper via sherpa-onnx-node (fallback)', 'asks', onDemand('sherpa-onnx-node + Whisper model')],
      ['no model, when the words are known (transcribe.ts --text)', true, '']]],
    ['Person cutout', [
      ['VideoMaMa (NVIDIA GPU, NON-commercial use)', videomamaOk(dotenv),
        'manual install ≈10 GB, docs/alternatives.md → Cutout' + (g.toLowerCase().startsWith('nvidia') ? '' : ' — needs an NVIDIA GPU')],
      ['RobustVideoMatting (monetized video / no NVIDIA GPU)', 'asks', onDemand('onnxruntime-node + RVM model')],
      ['MediaPipe selfie (10× faster, rough edges)', !!br, installHint('browser')]]],
    ['Body tracking', [
      ['MediaPipe Tasks, heavy model (in the browser)', !!br, installHint('browser')]]],
    ['3D render', [
      ['ANGLE with GPU (fast)', hasGpu, 'needs a graphics card; without one the render uses the CPU (--gl swangle)'],
      ['SwANGLE on CPU (always works, 2–3× slower)', true, '']]],
    ['Screen recording', screenFeatures(vf)],
    ['Shorts (reframe)', [
      ['follow the body tracking', !!br, 'run track_body on the clip'],
      ['follow the face (MediaPipe, in the browser)', !!br, installHint('browser')],
      ['follow the motion (no dependencies)', true, '']]],
    ['Publishing on YouTube', [
      ['upload by the tool (youtubeuploader)', !!which('youtubeuploader') && fs.existsSync(path.join(os.homedir(), '.config', 'video-maker', 'youtube', 'client_secrets.json')),
        'one-time setup, docs/publishing.md'],
      ['the user uploads in YouTube Studio, with the texts from publish/', true, '']]],
  ];
  lines.push('');
  lines.push('Features — recommended first; ✔ = available now, ↓ = downloads on the first use, after the user agrees (docs/alternatives.md):');
  for (const [name, options] of features) {
    lines.push(`  ${name}:`);
    const firstOk = options.findIndex(([, ok]) => ok);
    options.forEach(([desc, ok, hint], i) => {
      const mark = ok === 'asks' ? '↓' : ok ? '✔' : '–';
      const tag = i === 0 ? ' (recommended)' : '';
      const use = i === firstOk ? '  ← use' : '';
      lines.push(`    ${mark} ${desc}${tag}${use}`);
      if (!ok && hint && i === 0) lines.push(`        to enable: ${hint}`);
    });
  }
  console.log(lines.join('\n'));
  console.log();
  if (missingRequired.length) {
    console.log('MISSING (required): ' + missingRequired.join(', '));
    console.log(JSON.stringify({ ok: false, missing: missingRequired }));
    return 1;
  }
  console.log('All set to edit.');
  console.log(JSON.stringify({ ok: true, missing: [] }));
  return 0;
}

process.exitCode = main();
