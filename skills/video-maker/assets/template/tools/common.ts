/**
 * Functions shared by the video-maker tools.
 *
 * Node built-ins only. External commands always use an argument list (never a shell).
 * Works the same on Windows, macOS and Linux. Run tools with `node --import tsx tools/<name>.ts`.
 *
 * Note: the project package.json has no "type": "module", so tsx runs these files as CommonJS:
 * no top-level await (wrap the CLI in an async main()).
 */
import {spawn, spawnSync} from 'node:child_process';
import type {ChildProcess, SpawnOptions} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {BROWSER_DOWNLOAD_MB, BROWSER_DOWNLOAD_SOURCE, configuredBrowser, headlessShell} from './browser.mjs';
import type {Project, Scene} from '../src/types';

export const WINDOWS = process.platform === 'win32';
export const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.3gp', '.webm', '.mts', '.m2ts']);
export const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg', '.opus']);
export const DEFAULT_LANGUAGE = 'en';
export const MODELS_DIR: string = process.env.VIDEO_MAKER_MODELS || path.join(os.homedir(), '.cache', 'video-maker', 'models');

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

// ------------------------------------------------------------------ console

/** True when the module with this `import.meta.url` is the script being run (Python's `if __name__ == "__main__"`). */
export function isMain(importMetaUrl: string): boolean {
  if (!process.argv[1]) return false;
  const strip = (p: string) => p.replace(/\.[cm]?[jt]s$/, '');
  try {
    return strip(fs.realpathSync(path.resolve(process.argv[1]))) === strip(fs.realpathSync(fileURLToPath(importMetaUrl)));
  } catch {
    return strip(path.resolve(process.argv[1])) === strip(fileURLToPath(importMetaUrl));
  }
}

/** UTF-8 console output. Node writes UTF-8 already; kept for parity (and to ignore EPIPE when piped into `head`). */
export function setupConsole(): void {
  for (const s of [process.stdout, process.stderr]) {
    s.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'EPIPE') process.exit(0);
    });
  }
}

export function fail(msg: string, code = 1): never {
  process.stderr.write(`ERROR: ${msg}\n`);
  process.exit(code);
}

/** Rounds like Math.floor(x + 0.5) in src/timeline.ts. */
export function roundHalf(x: number): number {
  return Math.floor(x + 0.5);
}

// ------------------------------------------------------------------ download authorization

/** A model/package needs to be downloaded and the user has not authorized it yet (--download). */
export class PendingDownload extends Error {
  what: string;
  size: string;
  source: string;
  destination: string;
  constructor(what: string, size: string, source: string, destination: string) {
    super(`${what} (${size}) is not on this machine`);
    this.name = 'PendingDownload';
    this.what = what;
    this.size = size;
    this.source = source;
    this.destination = destination;
  }
}

/** Nothing is downloaded without the user's authorization: explains what is missing and exits with code 3. */
export function askAuthorization(pending: PendingDownload[], extra = ''): never {
  const lines = ['AUTHORIZATION REQUIRED — nothing was downloaded.'];
  for (const p of pending) lines.push(`  • ${p.what}: ${p.size}, from ${p.source}\n    goes to ${p.destination}`);
  if (extra) lines.push(`  ${extra}`);
  lines.push('  Ask the user. If they authorize it, run the SAME command again with --download.');
  process.stderr.write(lines.join('\n') + '\n');
  process.exit(3);
}

// ------------------------------------------------------------------ project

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

/** Finds the project folder (the one with project.json), walking up from the cwd or from this tool. */
export function projectRoot(start?: string): string {
  for (const base of [path.resolve(start || process.cwd()), THIS_DIR]) {
    let p = base;
    for (;;) {
      if (isFile(path.join(p, 'project.json')) && isDir(path.join(p, 'src'))) return p;
      const parent = path.dirname(p);
      if (parent === p) break;
      p = parent;
    }
  }
  fail('could not find project.json. Run the tool from inside the project folder.');
}

/** Reads a JSON file. Missing file → `fallback` if given, else throws. Invalid JSON throws SyntaxError. */
export function readJson<T = any>(file: string, fallback?: T): T {
  let txt: string;
  try {
    txt = fs.readFileSync(file, 'utf-8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' && fallback !== undefined) return fallback;
    throw e;
  }
  if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1);
  return JSON.parse(txt) as T;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Writes to a temp file in the same folder and swaps it in with rename (never leaves a half-written file).
 * On Windows the file may be briefly held open by the Studio (watcher): retries.
 */
export function writeAtomic(file: string, content: string | Buffer): void {
  const dir = path.dirname(path.resolve(file));
  fs.mkdirSync(dir, {recursive: true});
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`);
  try {
    const fd = fs.openSync(tmp, 'w', 0o644);
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if ((code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') || attempt === 9) throw e;
        sleepSync(150 * (attempt + 1));
      }
    }
  } finally {
    if (fs.existsSync(tmp)) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }
}

/** JSON with 2-space indent and a final newline (same layout as Python json.dumps(indent=2)). */
export function saveJson(file: string, data: unknown): void {
  writeAtomic(file, JSON.stringify(data, null, 2) + '\n');
}

// ------------------------------------------------------------------ edits

/**
 * One project can hold several edits: project.json (the main video) and shorts/<name>.json (vertical videos with a
 * script of their own). Every tool accepts `--edit shorts/<name>.json`; it is taken out of argv here, before each
 * tool parses its own options.
 */
const EDIT = takeOption('--edit') ?? 'project.json';

function takeOption(flag: string): string | undefined {
  const argv = process.argv;
  const i = argv.findIndex((a, k) => k > 1 && (a === flag || a.startsWith(`${flag}=`)));
  if (i < 0) return undefined;
  if (argv[i] !== flag) return argv.splice(i, 1)[0].slice(flag.length + 1);
  const value = argv[i + 1];
  if (value === undefined) fail(`argument ${flag}: expected a file`, 2);
  argv.splice(i, 2);
  return value;
}

export function editFile(root: string): string {
  if (path.resolve(EDIT) === path.join(root, 'project.json') || EDIT === 'project.json') return path.join(root, 'project.json');
  const file = [path.resolve(EDIT), path.join(root, EDIT)].find(isFile);
  if (!file || path.dirname(file) !== path.join(root, 'shorts') || !file.endsWith('.json')) fail(`--edit: '${EDIT}' is not a file in shorts/. To create one: node --import tsx tools/generate_shorts.ts --id NAME --native`);
  return file;
}

/** Creates an empty shorts/<name>.json, vertical, with the style, voice and music of the project. */
export function createShort(root: string, name: string): string {
  const file = path.join(root, 'shorts', `${name}.json`);
  const {scenes: _scenes, shorts: _shorts, format, ...shared} = readJson<Project>(path.join(root, 'project.json'));
  const [short, long] = [Math.min(format.width, format.height), Math.max(format.width, format.height)];
  saveJson(file, {...shared, format: {width: short, height: long, fps: format.fps}, scenes: []});
  console.log(`created ${path.relative(process.cwd(), file)}: vertical, without scenes yet`);
  return file;
}

/** For the tools that write scenes: `--edit shorts/<new name>.json` creates the short. */
export function createMissingEdit(root: string): void {
  const file = path.resolve(root, EDIT);
  if (path.dirname(file) === path.join(root, 'shorts') && /^[\w-]+\.json$/.test(path.basename(file)) && !fs.existsSync(file)) createShort(root, path.basename(file, '.json'));
}

/** '' for the main video, 'battery' for shorts/battery.json. Used in file names and in composition ids. */
export function editName(root: string): string {
  const file = editFile(root);
  return path.basename(file) === 'project.json' ? '' : path.basename(file, '.json');
}

export function readProject(root: string): Project {
  const file = editFile(root);
  try {
    return readJson<Project>(file);
  } catch (e) {
    if (e instanceof SyntaxError) fail(`invalid ${path.basename(file)}: ${e.message}`);
    throw e;
  }
}

export function saveProject(root: string, project: Project): void {
  saveJson(editFile(root), project);
}

export function findScene(project: Project, sceneId: string): Scene {
  for (const c of project.scenes || []) if (c.id === sceneId) return c;
  fail(`scene "${sceneId}" does not exist in project.json`);
}

/** Narration language of the project (narration.language, ISO 639-1), default "en". Never fails. */
export function projectLanguage(root?: string): string {
  try {
    let base = root;
    if (base === undefined) {
      for (const b of [process.cwd(), THIS_DIR]) {
        let p = path.resolve(b);
        for (;;) {
          if (isFile(path.join(p, 'project.json')) && isDir(path.join(p, 'src'))) {
            base = p;
            break;
          }
          const parent = path.dirname(p);
          if (parent === p) break;
          p = parent;
        }
        if (base) break;
      }
    }
    if (!base) return DEFAULT_LANGUAGE;
    // a short that is about to be created speaks the language of the project
    const project = readJson<any>(isFile(path.resolve(base, EDIT)) ? editFile(base) : path.join(base, 'project.json'), {});
    const lang = project?.narration?.language;
    if (typeof lang === 'string' && lang.trim()) return lang.trim().toLowerCase();
  } catch {
    /* default */
  }
  return DEFAULT_LANGUAGE;
}

// ------------------------------------------------------------------ .env

/** Reads KEY=VALUE from .env (no dependencies). Environment variables take precedence. */
export function readEnv(root: string): Record<string, string> {
  const values: Record<string, string> = {};
  const file = path.join(root, '.env');
  if (isFile(file)) {
    let txt = fs.readFileSync(file, 'utf-8');
    if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1);
    for (let line of txt.split(/\r\n|\n|\r/)) {
      line = line.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const i = line.indexOf('=');
      let k = line.slice(0, i).trim();
      if (k.startsWith('export ')) k = k.slice(7);
      k = k.trim();
      let v = line.slice(i + 1).trim();
      if (v.length >= 2 && v[0] === v[v.length - 1] && (v[0] === "'" || v[0] === '"')) v = v.slice(1, -1);
      values[k] = v;
    }
  }
  for (const k of new Set([...Object.keys(values), 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE'])) {
    if (process.env[k]) values[k] = process.env[k] as string;
  }
  return values;
}

/** Service name of the ElevenLabs key in the system keychain. */
export const KEYCHAIN_SERVICE = 'elevenlabs-api';

/** Reads the key saved by the commands in docs/narration.md, in the vault each system already has. */
const KEY_READERS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['security', 'find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'],
  linux: ['secret-tool', 'lookup', 'service', KEYCHAIN_SERVICE],
  win32: ['powershell', '-NoProfile', '-Command', `$f = "$env:LOCALAPPDATA/video-maker/${KEYCHAIN_SERVICE}.xml"; if (Test-Path $f) { (Import-Clixml $f).GetNetworkCredential().Password }`],
};

/** ElevenLabs key: environment or .env, else the system vault. Never printed. */
export function elevenLabsKey(env: Record<string, string>): string {
  if (env.ELEVENLABS_API_KEY) return env.ELEVENLABS_API_KEY;
  const command = KEY_READERS[process.platform];
  return command ? run(command, {check: false}).stdout.trim() : '';
}

// ------------------------------------------------------------------ names and paths

/** 'Cópia de IMG 0001 (2).MOV' -> 'Copia_de_IMG_0001_2.MOV' (no accents, spaces or symbols). */
export function safeName(name: string, maxLen = 80): string {
  let base = name.normalize('NFKD').replace(/[^\x00-\x7f]/g, '');
  base = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '');
  base = base.replace(/_+/g, '_');
  // a name in another alphabet leaves nothing: tell them apart
  return (base || `file-${hashOf(name).slice(0, 8)}`).slice(0, maxLen);
}

/** First free name of the series name, name-2, name-3… whatever the extension: a new file never replaces another. */
export function freeFile(folder: string, name: string, extension: string): string {
  fs.mkdirSync(folder, {recursive: true});
  const taken = new Set(fs.readdirSync(folder).map((f) => path.parse(f).name.toLowerCase()));
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? name : `${name}-${i}`;
    if (!taken.has(candidate.toLowerCase())) return path.join(folder, candidate + extension);
  }
}

/** Where the narration of the current edit (and language) is kept. */
export function narrationFolder(root: string, language?: string | null): string {
  return path.join(root, 'public', 'narration', editName(root), language ? `lang-${language}` : '');
}

function realResolve(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    // Not existing: resolve the deepest existing parent (like Python's Path.resolve(strict=False)).
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(realResolve(parent), path.basename(abs));
  }
}

/** True if `p` (resolved, following links) is inside `base`. */
export function isInside(p: string, base: string): boolean {
  try {
    const c = realResolve(p);
    const b = realResolve(base);
    const cmp = WINDOWS ? (s: string) => s.toLowerCase() : (s: string) => s;
    const rel = path.relative(cmp(b), cmp(c));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

export function requireInside(p: string, base: string, label = 'file'): string {
  if (!isInside(p, base)) fail(`${label} outside the allowed folder: ${p}`);
  return realResolve(p);
}

/** Turns 'clips/x.mp4' (as it appears in project.json) into the real path under public/. */
export function publicPath(root: string, relative: string): string {
  return requireInside(path.join(root, 'public', relative), path.join(root, 'public'), 'media file');
}

export function relativeToPublic(root: string, p: string): string {
  const rel = path.relative(realResolve(path.join(root, 'public')), realResolve(p));
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${p} is not inside ${path.join(root, 'public')}`);
  return rel.split(path.sep).join('/');
}

// ------------------------------------------------------------------ executables

/** Like shutil.which: searches PATH (honoring PATHEXT on Windows: npx.cmd). */
export function findExecutable(name: string): string | null {
  const exts = WINDOWS ? ['', ...(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  const tryFile = (f: string): string | null => {
    for (const e of exts) {
      const cand = f + e;
      if (WINDOWS && e === '' && !path.extname(cand)) continue;
      try {
        const st = fs.statSync(cand);
        if (!st.isFile()) continue;
        if (!WINDOWS) fs.accessSync(cand, fs.constants.X_OK);
        return cand;
      } catch {
        /* next */
      }
    }
    return null;
  };
  if (name.includes('/') || (WINDOWS && name.includes('\\'))) return tryFile(name);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const found = tryFile(path.join(dir.replace(/^"|"$/g, ''), name));
    if (found) return found;
  }
  return null;
}

/** The right Python command on this system (only for the optional Python workers). null if there is none. */
export function pythonCommand(): string[] | null {
  const names = WINDOWS ? ['py', 'python', 'python3'] : ['python3', 'python'];
  for (const name of names) {
    const exe = findExecutable(name);
    if (!exe || (WINDOWS && exe.includes('WindowsApps'))) continue;
    if (WINDOWS) {
      const r = spawnSync(exe, ['-c', 'import sys;print(sys.version_info[:2]>=(3,9))'], {encoding: 'utf-8', timeout: 15000});
      if (r.status !== 0 || !String(r.stdout).includes('True')) continue;
    }
    return [name];
  }
  return null;
}

function shellWrap(args: string[]): {cmd: string; rest: string[]; shell: boolean} {
  const [cmd, ...rest] = args;
  // .cmd/.bat on Windows (npx.cmd) must go through the shell (Node >= 18.20 refuses them otherwise).
  if (WINDOWS && /\.(cmd|bat)$/i.test(cmd)) {
    return {cmd: `"${cmd}"`, rest: rest.map((a) => `"${a.replace(/"/g, '""')}"`), shell: true};
  }
  return {cmd, rest, shell: false};
}

/** spawn() with an argument list that also works for .cmd/.bat on Windows (npx.cmd). */
export function spawnProcess(args: string[], opts: SpawnOptions = {}): ChildProcess {
  const w = shellWrap(args);
  return spawn(w.cmd, w.rest, {windowsHide: true, ...opts, shell: w.shell});
}

/** Runs a command (argument list, no shell) and captures UTF-8 output. check=true (default) throws on failure. */
export function run(
  args: string[],
  opts: {check?: boolean; cwd?: string; input?: string | Buffer; env?: NodeJS.ProcessEnv} = {},
): {code: number; stdout: string; stderr: string} {
  const cmd = args[0];
  const w = shellWrap(args);
  const r = spawnSync(w.cmd, w.rest, {
    cwd: opts.cwd,
    input: opts.input,
    env: opts.env,
    encoding: 'utf-8',
    maxBuffer: 1024 * 1024 * 1024,
    windowsHide: true,
    shell: w.shell,
  });
  if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT') {
    if (opts.check === false) return {code: 127, stdout: '', stderr: String(r.error.message)};
    throw new Error(`command not found: ${cmd}`);
  }
  const out = {code: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || ''};
  if (opts.check !== false && out.code !== 0) {
    throw new Error(`command failed (${out.code}): ${path.basename(cmd)} ...\n${out.stderr.slice(-1500)}`);
  }
  return out;
}

export function requireFfmpeg(): {ffmpeg: string; ffprobe: string} {
  const ff = findExecutable('ffmpeg');
  const fp = findExecutable('ffprobe');
  if (!ff || !fp) fail('ffmpeg/ffprobe not found in PATH. Run check_environment.mjs to see how to install them.');
  return {ffmpeg: ff, ffprobe: fp};
}

export function ffprobe(file: string): any {
  const {ffprobe: fp} = requireFfmpeg();
  const r = run([fp, '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  return JSON.parse(r.stdout || '{}');
}

export function mediaDuration(file: string): number {
  const info = ffprobe(file);
  const d = parseFloat(info?.format?.duration);
  if (Number.isFinite(d)) return d;
  for (const s of info?.streams || []) {
    if (s.duration && Number.isFinite(parseFloat(s.duration))) return parseFloat(s.duration);
  }
  return 0;
}

export function fraction(txt?: string | null): number {
  if (!txt || txt === '0/0' || txt === 'N/A') return 0;
  const num = (s: string) => (/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(s) ? parseFloat(s) : NaN);
  if (txt.includes('/')) {
    const i = txt.indexOf('/');
    const a = num(txt.slice(0, i));
    const b = num(txt.slice(i + 1));
    if (Number.isNaN(a) || Number.isNaN(b)) return 0;
    return b ? a / b : 0;
  }
  const v = num(txt);
  return Number.isNaN(v) ? 0 : v;
}

// ------------------------------------------------------------------ render browser

export {headlessShell};

export function renderBrowser(explicit?: string): string | null {
  if (explicit) {
    if (!isFile(explicit)) fail(`browser not found: ${explicit}`);
    return path.resolve(explicit);
  }
  return configuredBrowser() || headlessShell();
}

export const headlessShellPending = () =>
  new PendingDownload('Chromium headless shell (renders the video, runs the image models)', `~${BROWSER_DOWNLOAD_MB} MB`, BROWSER_DOWNLOAD_SOURCE, "Playwright's browser cache");

/**
 * How to run the project's Free Motion: straight with Node. Going through npx.cmd on Windows would put the whole
 * command in cmd.exe, which cuts it at 8191 characters (a long video renders dozens of scenes in one command).
 */
export function freemotionCommand(root: string): string[] {
  const folder = path.join(root, 'node_modules', 'freemotion');
  const manifest = readJson<{bin: Record<string, string>} | null>(path.join(folder, 'package.json'), null);
  if (!manifest) throw new Error('the project dependencies are not installed: run `npm ci` in the project folder (≈200 MB, with the user\'s authorization)');
  return [process.execPath, path.join(folder, manifest.bin.freemotion)];
}

export const BROWSER_DOWNLOAD_FAILED = 'Browser download failed.';

/** Installs the render browser. Call only after the user authorized the download. */
export function installHeadlessShell(root: string): string {
  // Reinstall even if the marker survived the loss of the executable.
  const cli = path.join(root, 'node_modules', 'playwright-core', 'cli.js');
  const r = run([process.execPath, cli, 'install', '--force', 'chromium-headless-shell'], {cwd: root, check: false});
  const exe = headlessShell();
  if (r.code === 0 && exe) return exe;

  const errors = `${r.stderr}\n${r.stdout}`.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split(/\r?\n/).flatMap((line) => {
      const match = line.trim().match(/^(?:\w*)Error:\s*(.+)$/);
      return match ? [match[1]] : [];
    });
  const cause = errors.find((line) => /\b(?:ENOSPC|EDQUOT|EACCES|EPERM)\b/.test(line))
    ?? errors.find((line) => !/^(?:Failed to download\b|Download failure, code=)/i.test(line))
    ?? errors[0]
    ?? (r.code ? `The installer exited with code ${r.code}` : 'The installer did not leave a complete browser');
  const network = /\b(?:ECONN\w*|ENET\w*|EHOST\w*|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE)\b|timed?\s*out|timeout|certificate|socket|proxy|server returned/i.test(cause);
  const hint = network ? ' Check your internet connection, firewall, or proxy.' : '';
  throw new Error(`${BROWSER_DOWNLOAD_FAILED} ${cause.replace(/[.:;,]+$/, '')}.${hint}`);
}

// ------------------------------------------------------------------ text

export {normalize} from '../src/timeline';

function pyNumber(n: number): string {
  if (!Number.isFinite(n)) return Number.isNaN(n) ? 'NaN' : n > 0 ? 'Infinity' : '-Infinity';
  if (Number.isInteger(n) && Math.abs(n) < 1e16) return String(n);
  let s = String(n); // JS: 1e-7, 1e+21 ; Python: 1e-07, 1e+21
  const m = /^(-?[\d.]+)e([+-])(\d+)$/.exec(s);
  if (m) s = `${m[1]}e${m[2]}${m[3].padStart(2, '0')}`;
  else if (Math.abs(n) >= 1e16) {
    // Python repr switches to exponent at 1e16
    const [mant, exp] = n.toExponential().split('e');
    const e = exp.replace('+', '');
    s = `${mant}e${e.startsWith('-') ? '-' : '+'}${e.replace('-', '').padStart(2, '0')}`;
  }
  return s;
}

/** json.dumps(x, ensure_ascii=False, sort_keys=True) (default separators ', ' and ': '). */
function pyDumps(v: unknown, sortKeys = true): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return pyNumber(v);
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'string') return JSON.stringify(v); // same escapes as Python for BMP text
  if (Array.isArray(v)) return '[' + v.map((x) => pyDumps(x, sortKeys)).join(', ') + ']';
  if (typeof v === 'object') {
    const keys = Object.keys(v as object).filter((k) => (v as any)[k] !== undefined);
    if (sortKeys) keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return '{' + keys.map((k) => JSON.stringify(k) + ': ' + pyDumps((v as any)[k], sortKeys)).join(', ') + '}';
  }
  return JSON.stringify(String(v));
}

/**
 * Same hex as Python hash_of() for the same values. Caveat: JS cannot tell 1.0 from 1, so a float with an
 * integer value hashes like the integer (Python wrote "1.0"). Hashes that included such values change once.
 */
export function hashOf(...parts: unknown[]): string {
  const h = createHash('sha256');
  for (const p of parts) {
    h.update(Buffer.from(pyDumps(p), 'utf-8'));
    h.update(Buffer.from([0]));
  }
  return h.digest('hex').slice(0, 16);
}

function roundDigits(x: number, nd: number): {neg: boolean; digits: bigint} {
  // Exact decimal expansion of the double (toFixed is exact up to 100 digits), then round half to even.
  const neg = x < 0 || Object.is(x, -0);
  const str = Math.abs(x).toFixed(Math.min(100, nd + 80));
  const [ip, fp = ''] = str.split('.');
  let digits = BigInt(ip + fp.slice(0, nd));
  const rest = fp.slice(nd);
  if (rest[0] > '5' || (rest[0] === '5' && /[1-9]/.test(rest.slice(1)))) digits += 1n;
  else if (rest[0] === '5' && digits % 2n === 1n) digits += 1n;
  return {neg, digits};
}

/** Python round(x, ndigits): correctly rounded, exact ties to even (round(2.675, 2) = 2.67, round(0.5) = 0). */
export function pyRound(x: number, ndigits = 0): number {
  if (!Number.isFinite(x)) return x;
  const {neg, digits} = roundDigits(x, ndigits);
  const v = Number(digits) / 10 ** ndigits;
  return neg ? -v : v;
}

/** Python f"{x:.Nf}" (same rounding as Python). */
export function pyFixed(x: number, nd: number): string {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'nan' : x > 0 ? 'inf' : '-inf';
  const {neg, digits} = roundDigits(x, nd);
  let txt = digits.toString().padStart(nd + 1, '0');
  if (nd > 0) txt = txt.slice(0, -nd) + '.' + txt.slice(-nd);
  return (neg ? '-' : '') + txt;
}

/** Python f"{x:g}" (6 significant digits, no trailing zeros). */
export function pyG(x: number): string {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'nan' : x > 0 ? 'inf' : '-inf';
  if (x === 0) return Object.is(x, -0) ? '-0' : '0';
  const exp = Math.floor(Math.log10(Math.abs(x)));
  if (exp < -4 || exp >= 6) {
    const [m, e] = x.toExponential(5).split('e');
    const mm = m.includes('.') ? m.replace(/0+$/, '').replace(/\.$/, '') : m;
    const n = parseInt(e, 10);
    return `${mm}e${n < 0 ? '-' : '+'}${String(Math.abs(n)).padStart(2, '0')}`;
  }
  const t = pyFixed(x, Math.max(0, 5 - exp));
  return t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t;
}

/** Python json.dumps(value) / json.dumps(value, sort_keys=True) text (separators ', ' and ': ', ensure_ascii=False). */
export function pyJsonDumps(value: unknown, sortKeys = false): string {
  return pyDumps(value, sortKeys);
}

/** 75.3 → '01:15.3' ; 3725 → '1:02:05.0'. */
export function mmss(seconds: number): string {
  seconds = Math.max(0, seconds);
  let m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  let ss = pyFixed(s, 1);
  ss = ss.padStart(4, '0');
  if (m >= 60) {
    const h = Math.floor(m / 60);
    m = m - h * 60;
    return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  }
  return `${String(m).padStart(2, '0')}:${ss}`;
}

/** Accepts '75', '75.5', '1:15', '01:15.5', '1:02:03'. */
export function parseTime(txt: string): number {
  const t = txt.trim().replace(/,/g, '.');
  let total = 0;
  for (const p of t.split(':')) {
    if (!/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(p)) fail(`invalid time: '${t}' (use seconds or mm:ss)`);
    total = total * 60 + parseFloat(p);
  }
  return total;
}

export function batches<T>(items: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

// ------------------------------------------------------------------ downloads

/** Downloads `url` to `dest` (atomic: temp file + rename), printing progress to stderr. */
export async function download(url: string, dest: string, label?: string): Promise<void> {
  const name = label || path.basename(dest);
  fs.mkdirSync(path.dirname(path.resolve(dest)), {recursive: true});
  const tmp = `${dest}.part`;
  const res = await fetch(url, {redirect: 'follow'});
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status} ${res.statusText}): ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(tmp);
  let got = 0;
  let lastPct = -1;
  let lastMb = -1;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
      if (total) {
        const pct = Math.floor((got / total) * 100);
        if (pct >= lastPct + 10 || pct === 100) {
          lastPct = pct;
          process.stderr.write(`  downloading ${name}: ${pct}% of ${(total / 1e6).toFixed(1)} MB\n`);
        }
      } else {
        const mb = Math.floor(got / 10e6);
        if (mb > lastMb) {
          lastMb = mb;
          process.stderr.write(`  downloading ${name}: ${(got / 1e6).toFixed(1)} MB\n`);
        }
      }
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    fs.renameSync(tmp, dest);
  } catch (e) {
    out.destroy();
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw e;
  }
}

/**
 * Imports an optional npm package. If it is missing: without authorization throws PendingDownload; with
 * authorization runs `npm install pkg@version --save-optional --save-exact --no-audit --no-fund` in the project and imports it.
 */
export async function importOptional<T = any>(pkg: string, version: string, size: string, feature: string, allowInstall: boolean): Promise<T> {
  const root = projectRoot();
  const load = async (): Promise<T> => {
    // Resolve from the project folder (not from this file), so a freshly installed package is found.
    const {createRequire} = await import('node:module');
    const req = createRequire(path.join(root, 'package.json'));
    let resolved: string;
    try {
      resolved = req.resolve(pkg);
    } catch (e) {
      // Node caches failed package.json lookups inside this process (seen with "exports"-only packages
      // such as phonemizer): if the package folder exists now, resolve it in a fresh node process.
      if (!fs.existsSync(path.join(root, 'node_modules', pkg, 'package.json'))) throw e;
      const r = spawnSync(process.execPath, ['-e', `process.stdout.write(require.resolve(${JSON.stringify(pkg)}))`], {cwd: root, encoding: 'utf-8', windowsHide: true});
      if (r.status !== 0 || !r.stdout) throw e;
      resolved = r.stdout;
    }
    const mod: any = await import(pkgUrl(resolved));
    return (mod && mod.default && Object.keys(mod).length <= 2 ? mod.default : mod) as T;
  };
  try {
    return await load();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'MODULE_NOT_FOUND' && code !== 'ERR_MODULE_NOT_FOUND') throw e;
  }
  if (!allowInstall) {
    throw new PendingDownload(`npm package ${pkg}@${version} (${feature})`, size, 'npmjs.com', path.join(root, 'node_modules') + path.sep);
  }
  process.stderr.write(`Installing ${pkg}@${version} (${feature})…\n`);
  const npm = findExecutable(WINDOWS ? 'npm.cmd' : 'npm') || findExecutable('npm');
  if (!npm) fail('npm not found. Install Node.js 20+.');
  const r = run([npm, 'install', `${pkg}@${version}`, '--save-optional', '--save-exact', '--no-audit', '--no-fund'], {cwd: root, check: false});
  if (r.code !== 0) fail(`npm install ${pkg}@${version} failed:\n${(r.stderr || r.stdout).slice(-1500)}`);
  return await load();
}

function pkgUrl(p: string): string {
  return WINDOWS ? 'file:///' + p.replace(/\\/g, '/') : p;
}

// ------------------------------------------------------------------ ffmpeg frame pipes

/**
 * Spawns ffmpeg with `args` (must write raw frames to `pipe:1`, e.g. `-f rawvideo -pix_fmt gray pipe:1`)
 * and yields one Buffer per frame of exactly `frameBytes` bytes. Throws if ffmpeg fails.
 */
export async function* readFrames(ffmpegArgs: string[], frameBytes: number): AsyncGenerator<Buffer> {
  const {ffmpeg} = requireFfmpeg();
  const child = spawn(ffmpeg, ffmpegArgs, {stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => {
    stderr = (stderr + d.toString('utf-8')).slice(-4000);
  });
  const exited = new Promise<number>((resolve) => child.on('close', (c) => resolve(c ?? 1)));
  let pending: Buffer[] = [];
  let pendingLen = 0;
  try {
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      pending.push(chunk);
      pendingLen += chunk.length;
      if (pendingLen < frameBytes) continue;
      let buf = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingLen);
      let off = 0;
      while (buf.length - off >= frameBytes) {
        yield Buffer.from(buf.subarray(off, off + frameBytes));
        off += frameBytes;
      }
      buf = buf.subarray(off);
      pending = buf.length ? [buf] : [];
      pendingLen = buf.length;
    }
  } finally {
    if (child.exitCode === null) child.kill();
  }
  const code = await exited;
  if (code !== 0 && code !== null) throw new Error(`command failed (${code}): ffmpeg ...\n${stderr.slice(-1500)}`);
}

// ------------------------------------------------------------------ CLI helpers

/**
 * argparse `nargs` for node:util parseArgs (which has no nargs): removes `flag` and its values from `argv`.
 * n undefined = nargs="*" (values until the next arg starting with "--"); n = number = exactly n values
 * (negative numbers allowed as values). Returns values=null when the flag is absent. Last occurrence wins.
 */
export function takeMulti(argv: string[], flag: string, n?: number): {values: string[] | null; rest: string[]} {
  const rest: string[] = [];
  let values: string[] | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (a === flag || a.startsWith(flag + '=')) {
      values = a.startsWith(flag + '=') ? [a.slice(flag.length + 1)] : [];
      if (n === undefined) {
        while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) values.push(argv[++i]);
      } else {
        while (values.length < n) {
          if (i + 1 >= argv.length) fail(`argument ${flag}: expected ${n} argument${n === 1 ? '' : 's'}`, 2);
          values.push(argv[++i]);
        }
      }
      continue;
    }
    rest.push(a);
  }
  return {values, rest};
}

/** parseArgs with argparse-like errors (exit code 2 + usage line) and `-h/--help` printing `help`. */
export function cli<O extends Record<string, {type: 'string' | 'boolean'; short?: string; multiple?: boolean; default?: any}>>(
  help: string,
  options: O,
  argv: string[] = process.argv.slice(2),
  allowPositionals = false,
): {values: {[K in keyof O]?: O[K]['type'] extends 'boolean' ? boolean : O[K]['multiple'] extends true ? string[] : string}; positionals: string[]} {
  const usage = help.split('\n\n')[0];
  try {
    const r = parseArgs({args: argv, options: {...options, help: {type: 'boolean', short: 'h'}} as any, allowPositionals, strict: true});
    if ((r.values as any).help) {
      process.stdout.write(help.endsWith('\n') ? help : help + '\n');
      process.exit(0);
    }
    return {values: r.values as any, positionals: r.positionals};
  } catch (e) {
    const prog = /usage:\s*(\S+)/.exec(usage)?.[1] ?? 'tool';
    process.stderr.write(`${usage}\n${prog}: error: ${(e as Error).message}\n`);
    process.exit(2);
  }
}

/** Number argument like argparse type=float/int: exits with code 2 on invalid input. */
export function numArg(value: string | undefined, fallback: number, name: string, integer = false): number {
  if (value === undefined) return fallback;
  const ok = integer ? /^\s*[-+]?\d+\s*$/.test(value) : /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(value);
  if (!ok) fail(`argument ${name}: invalid ${integer ? 'int' : 'float'} value: '${value}'`, 2);
  return integer ? parseInt(value, 10) : parseFloat(value);
}
