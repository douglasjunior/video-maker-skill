/**
 * video-maker panel: Remotion Studio + chat with Claude Code + scenes + clips, in the browser.
 *
 * Usage (inside the project folder):
 *   npx tsx panel/server.ts                 # opens the browser on its own
 *   npx tsx panel/server.ts --port 3210 --no-browser --no-studio
 *
 * Security:
 *   • listens only on 127.0.0.1; every API call requires a random token generated on each run;
 *   • checks the Host and Origin headers (against other sites and DNS rebinding); limits the body size;
 *   • serves thumbnails only through a regex + validated path; strict CSP; the HTML builds everything with textContent.
 *   ⚠ Remotion Studio (port 3000) listens on ALL network interfaces and has no option to change that.
 *     On a public network (coffee shop, coworking), do not allow Node through the Windows / macOS firewall.
 */
import {spawn, spawnSync, type ChildProcess, type SpawnOptions} from 'node:child_process';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

import {WINDOWS, findExecutable, isInside, readJson, setupConsole} from '../tools/common';
import {checkFiles, computeTimeline} from '../tools/timeline';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

const BODY_LIMIT = 64 * 1024;
const MAX_HISTORY = 30;
const RE_THUMBNAIL = /^analysis\/thumbnails\/[A-Za-z0-9._-]{1,100}\/m_\d{3}\.jpg$/;
const RE_ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** How the panel's Claude runs the project tools (also sent in the prompt). */
const TOOL_COMMAND = 'npx tsx tools/<name>.ts';
// Only the project tools (npx tsx tools/…), ffmpeg/ffprobe and the type check. No other npx/node/npm command.
export const ALLOWED_TOOLS = [
  'Read', 'Edit', 'Write', 'Glob', 'Grep',
  'Bash(npx tsx tools/*)', 'Bash(node tools/check_environment.mjs:*)', 'Bash(ffmpeg:*)', 'Bash(ffprobe:*)', 'Bash(npx tsc:*)',
];
// Installing things on the machine requires the user's "yes": the panel's Claude cannot run installers.
export const DISALLOWED_TOOLS = [
  'Bash(npm install:*)', 'Bash(npm i:*)', 'Bash(npm ci:*)', 'Bash(npm add:*)', 'Bash(npm update:*)',
  'Bash(npx --yes:*)', 'Bash(npx -y:*)', 'Bash(npx --package:*)', 'Bash(npx -p:*)',
  'Bash(npx remotion browser:*)', 'Bash(npx tsx -e:*)', 'Bash(npx tsx --eval:*)',
];
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

type PanelEvent = {n: number; type: string; text: string; time: string; [k: string]: unknown};
type RenderState = {active: boolean; done: number; total: number; phase: string; file: string | null; error: string | null};

const hhmmss = (d = new Date()) => [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join(':');
const round = (x: number, nd: number) => Math.round(x * 10 ** nd) / 10 ** nd;

class State {
  token = randomBytes(32).toString('base64url');
  events: PanelEvent[] = [];
  session: string | null = null;
  /** true between the request being accepted and Claude finishing (the process may not exist yet) */
  claudeBusy = false;
  claudeProc: ChildProcess | null = null;
  studioProc: ChildProcess | null = null;
  studioPort: number | null = null;
  studioReady = false;
  render: RenderState = {active: false, done: 0, total: 0, phase: '', file: null, error: null};
  renderProc: ChildProcess | null = null;
  stopped = false;
  constructor(public port: number) {}

  event(type: string, text: string, extra: Record<string, unknown> = {}): void {
    this.events.push({n: this.events.length, type, text, time: hhmmss(), ...extra});
  }
}

let S: State; // created in main()

// ------------------------------------------------------------------ processes

const alive = (p: ChildProcess | null): p is ChildProcess => !!p && p.exitCode === null && p.signalCode === null;

function killTree(p: ChildProcess | null): void {
  if (!alive(p) || !p.pid) return;
  try {
    if (WINDOWS) spawnSync('taskkill', ['/T', '/F', '/PID', String(p.pid)], {stdio: 'ignore'});
    else process.kill(-p.pid, 'SIGTERM');
  } catch {
    try { p.kill(); } catch { /* ignore */ }
  }
}

/**
 * spawn in its own process group. On Windows, .cmd/.bat (npx.cmd, claude.cmd) can only run through cmd.exe:
 * the arguments are ours (no user text — that goes through stdin) and are quoted.
 */
function spawnGroup(exe: string, args: string[], opts: SpawnOptions): ChildProcess {
  if (WINDOWS && /\.(cmd|bat)$/i.test(exe)) {
    const q = (s: string) => `"${s.replace(/"/g, '')}"`;
    return spawn([q(exe), ...args.map(q)].join(' '), {...opts, shell: true, windowsHide: true});
  }
  return spawn(exe, args, {...opts, detached: !WINDOWS, windowsHide: true});
}

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({host: '127.0.0.1', port});
    s.setTimeout(1000);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('timeout', () => { s.destroy(); resolve(false); });
    s.once('error', () => resolve(false));
  });
}

async function freePort(first: number): Promise<number> {
  for (let p = first; p < first + 50; p++) if (!(await portInUse(p))) return p;
  throw new Error('no free port');
}

/** npx path, or an Error (common.npxExe() would exit the whole panel). */
function npxPath(): string {
  const exe = findExecutable(WINDOWS ? 'npx.cmd' : 'npx') || findExecutable('npx');
  if (!exe) throw new Error('npx not found. Install Node.js 20+.');
  return exe;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startStudio(): Promise<void> {
  const port = await freePort(3000);
  S.studioPort = port;
  const log = fs.openSync(path.join(ROOT, 'output', 'studio.log'), 'w');
  const proc = spawnGroup(npxPath(), ['remotion', 'studio', '--port', String(port), '--no-open'],
    {cwd: ROOT, stdio: ['ignore', log, log]});
  S.studioProc = proc;
  proc.on('error', () => { /* reported by the wait loop below */ });
  void (async () => {
    for (let i = 0; i < 240; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/`, {signal: AbortSignal.timeout(2000)});
        await r.body?.cancel();
        S.studioReady = true;
        return;
      } catch {
        if (!alive(S.studioProc)) {
          S.event('error', 'Remotion Studio closed. See output/studio.log');
          return;
        }
        await sleep(500);
      }
    }
  })();
}

function shutdown(): void {
  killTree(S?.claudeProc ?? null);
  killTree(S?.renderProc ?? null);
  killTree(S?.studioProc ?? null);
}

// ------------------------------------------------------------------ history (Undo)

const historyDir = () => path.join(ROOT, '.history');

function snapshots(): string[] {
  const folder = historyDir();
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return [];
  return fs.readdirSync(folder, {withFileTypes: true}).filter((d) => d.isDirectory()).map((d) => path.join(folder, d.name)).sort();
}

function snapshot(label: string): void {
  const folder = historyDir();
  fs.mkdirSync(folder, {recursive: true});
  const d = new Date();
  const p2 = (x: number) => String(x).padStart(2, '0');
  const name = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`
    + `-${randomBytes(2).toString('hex')}`;
  const dest = path.join(folder, name);
  fs.mkdirSync(dest);
  fs.copyFileSync(path.join(ROOT, 'project.json'), path.join(dest, 'project.json'));
  fs.cpSync(path.join(ROOT, 'src'), path.join(dest, 'src'), {recursive: true, preserveTimestamps: true});
  fs.writeFileSync(path.join(dest, 'request.txt'), label.slice(0, 2000), 'utf-8');
  const snaps = snapshots();
  for (const old of snaps.slice(0, Math.max(0, snaps.length - MAX_HISTORY))) fs.rmSync(old, {recursive: true, force: true});
}

function listFiles(base: string): Set<string> {
  const out = new Set<string>();
  if (!fs.existsSync(base)) return out;
  for (const e of fs.readdirSync(base, {recursive: true, withFileTypes: true})) {
    if (e.isFile()) out.add(path.relative(base, path.join(e.parentPath, e.name)));
  }
  return out;
}

function undo(): string {
  const snaps = snapshots();
  if (!snaps.length) throw new ValueError('nothing to undo');
  const last = snaps[snaps.length - 1];
  const tmp = path.join(ROOT, 'project.json.undo');
  fs.copyFileSync(path.join(last, 'project.json'), tmp);
  fs.renameSync(tmp, path.join(ROOT, 'project.json'));
  // src/: swap file by file (Studio stays up)
  const src = path.join(ROOT, 'src');
  const current = listFiles(src);
  const previous = listFiles(path.join(last, 'src'));
  for (const rel of previous) {
    const from = path.join(last, 'src', rel);
    const target = path.join(src, rel);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    if (!fs.existsSync(target) || !fs.readFileSync(target).equals(fs.readFileSync(from))) fs.copyFileSync(from, target);
  }
  for (const rel of current) if (!previous.has(rel)) fs.unlinkSync(path.join(src, rel));
  const reqFile = path.join(last, 'request.txt');
  const request = fs.existsSync(reqFile) ? fs.readFileSync(reqFile, 'utf-8') : '';
  fs.rmSync(last, {recursive: true, force: true});
  return request;
}

/** Errors that become HTTP 400 (Python's ValueError). */
class ValueError extends Error {}

// ------------------------------------------------------------------ headless Claude

function describeStep(name: string, input: Record<string, unknown>): string {
  const fname = path.basename(String(input.file_path || input.path || '').replace(/\\/g, '/'));
  if (name === 'Edit' || name === 'MultiEdit') return `Editing ${fname}`;
  if (name === 'Write') return `Writing ${fname}`;
  if (name === 'Read') return `Reading ${fname}`;
  if (name === 'Glob' || name === 'Grep') return 'Searching the files';
  if (name === 'Bash') {
    const cmd = String(input.command ?? '');
    const m = cmd.match(/tools[/\\]([a-z_]+\.(?:ts|mjs|py))/);
    if (m) return `Running ${m[1]}`;
    if (cmd.includes('tsc')) return 'Checking the code (tsc)';
    const first = cmd.trim().split(/\s+/)[0];
    return first ? `Running ${first}` : 'Running command';
  }
  if (name === 'TodoWrite') return 'Planning';
  return name;
}

export function buildPrompt(text: string, moment: string | null): string {
  const lines = [
    "[Request from the video-maker panel. Follow this project's CLAUDE.md. Reply in the user's language.]",
    `Project tools run with \`${TOOL_COMMAND}\` (e.g. \`npx tsx tools/timeline.ts\`).`,
  ];
  if (moment) {
    try {
      const tl = computeTimeline(readJson(path.join(ROOT, 'project.json')));
      const p = moment.split(':');
      const sec = p.length === 2 ? Number(p[0]) * 60 + Number(p[1]) : Number(p[0]);
      const q = Math.trunc(sec * tl.fps);
      const sc = tl.scenes.find((c) => c.start <= q && q < c.start + c.frames);
      if (sc) {
        lines.push(`Moment of the video the user is watching: ${moment} — scene ${sc.index + 1} `
          + `"${sc.scene.name}" (id ${sc.scene.id}), ${(sec - sc.start / tl.fps).toFixed(1)}s after its start.`);
      } else {
        lines.push(`Moment of the video the user is watching: ${moment}.`);
      }
    } catch {
      lines.push(`Moment of the video the user is watching: ${moment}.`);
    }
  }
  lines.push('', 'Request:', text.trim());
  return lines.join('\n');
}

/** Command line used for a request (the request itself goes through stdin). */
export function claudeArgs(session: string | null): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
    '--allowedTools', ALLOWED_TOOLS.join(','), '--disallowedTools', DISALLOWED_TOOLS.join(',')];
  if (session && RE_UUID.test(session)) args.push('--resume', session);
  return args;
}

async function runClaude(text: string, moment: string | null): Promise<void> {
  try {
    await runClaudeInner(text, moment);
  } catch (e) {
    S.event('error', `request failed: ${(e as Error).name}: ${(e as Error).message}`);
  } finally {
    S.claudeProc = null;
    S.claudeBusy = false;
  }
}

async function runClaudeInner(text: string, moment: string | null): Promise<void> {
  const exe = findExecutable('claude');
  if (!exe) {
    S.event('error', 'Claude Code not found in PATH. Install it: npm install -g @anthropic-ai/claude-code');
    return;
  }
  try {
    snapshot(text);
  } catch (e) {
    S.event('error', `could not save the history for Undo: ${(e as Error).message}`);
    return;
  }
  const args = claudeArgs(S.session);
  if (process.env.VIDEO_MAKER_PANEL_DEBUG) console.log('claude command:', JSON.stringify([exe, ...args]));
  S.event('step', 'Thinking…');
  const t0 = Date.now();
  // The request goes through STDIN, never as an argument: on Windows claude.cmd goes through cmd.exe and
  // characters like & | > ^ " would turn into commands.
  const p = spawnGroup(exe, args, {cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe']});
  const started = await new Promise<Error | null>((resolve) => {
    p.once('spawn', () => resolve(null));
    p.once('error', (e) => resolve(e));
  });
  if (started) {
    S.event('error', `could not start Claude Code: ${started.message}`);
    return;
  }
  S.claudeProc = p;
  let stderr = '';
  p.stderr!.setEncoding('utf-8');
  p.stderr!.on('data', (d: string) => { stderr = (stderr + d).slice(-20000); });
  p.stdin!.on('error', () => { /* closed early */ });
  p.stdin!.end(buildPrompt(text, moment), 'utf-8');
  const exited = new Promise<number | null>((resolve) => p.once('close', (code) => resolve(code)));
  let gotResult = false;
  for await (const raw of createInterface({input: p.stdout!, crlfDelay: Infinity})) {
    const line = raw.trim();
    if (!line.startsWith('{')) continue;
    let ev: any;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!ev || typeof ev !== 'object') continue;
    const kind = ev.type;
    if (kind === 'system' && ev.subtype === 'init') {
      const sid = String(ev.session_id || '');
      if (RE_UUID.test(sid)) S.session = sid;
    } else if (kind === 'assistant') {
      for (const item of ev.message?.content || []) {
        if (item?.type === 'tool_use') S.event('step', describeStep(String(item.name), item.input || {}));
        else if (item?.type === 'text' && String(item.text || '').trim()) S.event('partial', String(item.text).trim().slice(0, 4000));
      }
    } else if (kind === 'result') {
      gotResult = true;
      if (ev.is_error) {
        S.event('error', String(ev.result || ev.subtype || 'Claude Code error').slice(0, 4000));
      } else {
        S.event('reply', String(ev.result || '').trim().slice(0, 8000),
          {cost: ev.total_cost_usd ?? null, seconds: Math.round((Date.now() - t0) / 1000)});
      }
    }
  }
  const code = await exited;
  if (!gotResult) {
    if (S.stopped) S.event('system', 'Request interrupted. Use Undo if something was left half-done.');
    else S.event('error', `Claude Code finished without a reply (exit code ${code}). ${stderr.slice(-1500).trim()}`);
  }
}

// ------------------------------------------------------------------ render

async function runRender(fast: boolean): Promise<void> {
  const args = ['tsx', path.join(ROOT, 'tools', 'render.ts')];
  if (fast) args.push('--fast');
  Object.assign(S.render, {active: true, done: 0, total: 0, phase: 'Preparing…', file: null, error: null});
  let p: ChildProcess;
  try {
    p = spawnGroup(npxPath(), args, {cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']});
  } catch (e) {
    Object.assign(S.render, {active: false, error: (e as Error).message});
    return;
  }
  const spawnErr = await new Promise<Error | null>((resolve) => {
    p.once('spawn', () => resolve(null));
    p.once('error', (e) => resolve(e));
  });
  if (spawnErr) {
    Object.assign(S.render, {active: false, error: spawnErr.message});
    return;
  }
  S.renderProc = p;
  let tail: string[] = [];
  let errors: string[] = [];
  const exited = new Promise<number | null>((resolve) => p.once('close', (code) => resolve(code)));
  const onLine = (raw: string) => {
    const line = raw.replace(RE_ANSI, '').trim();
    if (!line) return;
    tail = [...tail, line].slice(-15);
    if (/\b(Error|ERROR|error:)/.test(line) && !line.includes('│')) errors = [...errors, line].slice(-4);
    let m = line.match(/Rendered (\d+)\/(\d+)/);
    if (m) Object.assign(S.render, {done: Number(m[1]), total: Number(m[2]), phase: 'Rendering'});
    else if (/Encod|Stitch/i.test(line)) S.render.phase = 'Encoding';
    else if (/Bundl/i.test(line)) S.render.phase = 'Preparing';
    // tools/render.ts prints "DONE: <path> (…)" when it finishes
    m = line.match(/^DONE: (.+?) \(/);
    if (m) S.render.file = path.basename(m[1].replace(/\\/g, '/'));
  };
  // stdout + stderr merged (Python used stderr=STDOUT); Remotion uses \r for progress
  for (const stream of [p.stdout!, p.stderr!]) {
    stream.setEncoding('utf-8');
    let buf = '';
    stream.on('data', (d: string) => {
      buf += d;
      const parts = buf.split(/\r\n|\n|\r/);
      buf = parts.pop() ?? '';
      parts.forEach(onLine);
    });
    stream.on('end', () => { if (buf) onLine(buf); buf = ''; });
  }
  const code = await exited;
  S.renderProc = null;
  if (code === 3) {
    const text = tail.filter((l) => !l.startsWith('>')).join('\n');
    Object.assign(S.render, {active: false, error: 'authorization required'});
    S.event('error', `${text}\nIf you agree, ask in the chat: "you can download the Remotion browser" and export again.`);
    return;
  }
  if (code !== 0) {
    const summary = (errors.length ? errors : tail.slice(-6)).join('\n');
    Object.assign(S.render, {active: false, error: summary});
    S.event('error', `Export failed:\n${summary}`);
  } else {
    Object.assign(S.render, {active: false, phase: 'Done'});
    S.event('reply', `Video exported: output/${S.render.file}`);
  }
}

// ------------------------------------------------------------------ data for the panel

function scenesData() {
  const proj = readJson(path.join(ROOT, 'project.json'));
  const tl = computeTimeline(proj);
  checkFiles(ROOT, proj, tl);
  const fps = tl.fps;
  const scenes = tl.scenes.map((sc) => {
    const live = sc.shots.filter((t) => !t.frozen);
    const badge = Math.max(0, ...live.map((t) => t.badge || 0));
    return {
      n: sc.index + 1, id: sc.scene.id, name: sc.scene.name, start: round(sc.start / fps, 2),
      duration: round(sc.frames / fps, 2), narration: (sc.scene.narration?.text || '').trim().slice(0, 140),
      badge: badge ? round(badge, 1) : null, warnings: sc.warnings, shots: live.length,
    };
  });
  return {title: proj.title ?? '', total: round(tl.total / fps, 2), scenes, warnings: tl.warnings};
}

function clipsData() {
  const idx = readJson<any>(path.join(ROOT, 'analysis', 'clips.json'), {clips: []});
  const an = new Map<string, any>();
  for (const a of readJson<any>(path.join(ROOT, 'analysis', 'analysis.json'), {clips: []}).clips || []) an.set(a.clip, a);
  const clips = (idx.clips || []).map((c: any) => {
    const a = an.get(c.file) || {};
    const thumbs: unknown[] = a.thumbnails || [];
    const step = Math.max(1, Math.floor(thumbs.length / 12));
    return {
      file: c.file, name: path.parse(String(c.file)).name, duration: c.duration ?? null, vertical: c.vertical ?? null,
      hdr: c.hdr ?? null, thumbnails: thumbs.filter((_, i) => i % step === 0).slice(0, 12),
    };
  });
  return {clips};
}

// ------------------------------------------------------------------ HTTP

function securityHeaders(): Record<string, string> {
  const studio = S.studioPort ? `http://127.0.0.1:${S.studioPort} http://localhost:${S.studioPort}` : "'none'";
  return {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; "
      + `object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src ${studio}`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
  };
}

function send(res: http.ServerResponse, status: number, type: string, body: Buffer): void {
  res.writeHead(status, {'Content-Type': type, 'Content-Length': String(body.length), ...securityHeaders()});
  res.end(body);
}

const sendJson = (res: http.ServerResponse, data: unknown, status = 200) =>
  send(res, status, 'application/json; charset=utf-8', Buffer.from(JSON.stringify(data), 'utf-8'));
const sendError = (res: http.ServerResponse, status: number, msg: string) => sendJson(res, {error: msg}, status);

function hostOk(req: http.IncomingMessage): boolean {
  const host = String(req.headers.host || '').trim().toLowerCase();
  const valid = new Set([`127.0.0.1:${S.port}`, `localhost:${S.port}`]);
  if (!valid.has(host)) return false;
  const origin = req.headers.origin;
  if (origin !== undefined && ![...valid].some((h) => `http://${h}` === String(origin).toLowerCase())) return false;
  return true;
}

function tokenOk(req: http.IncomingMessage): boolean {
  const got = Buffer.from(String(req.headers['x-video-maker-token'] || ''), 'utf-8');
  const want = Buffer.from(S.token, 'utf-8');
  return got.length === want.length && timingSafeEqual(got, want);
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const header = req.headers['content-length'];
    const n = header === undefined ? 0 : /^\d+$/.test(header) ? Number(header) : -1;
    if (n < 0 || n > BODY_LIMIT) return reject(new ValueError('body too large'));
    if (String(req.headers['content-type'] || '').split(';')[0].trim() !== 'application/json') {
      return reject(new ValueError('use application/json'));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > n) { req.destroy(); reject(new ValueError('body too large')); return; }
      chunks.push(c);
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const txt = n ? new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)) : '{}';
        const data = JSON.parse(txt || '{}');
        if (!data || typeof data !== 'object' || Array.isArray(data)) return reject(new ValueError('invalid JSON'));
        resolve(data);
      } catch (e) {
        reject(new ValueError((e as Error).message));
      }
    });
  });
}

function serveStatic(res: http.ServerResponse, name: string): void {
  const file = path.join(HERE, 'static', name);
  if (!isInside(file, path.join(HERE, 'static')) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return sendError(res, 404, 'not found');
  }
  send(res, 200, CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream', fs.readFileSync(file));
}

function handleGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
  const route = url.pathname;
  if (route === '/' || route === '/index.html') return serveStatic(res, 'index.html');
  if (route.startsWith('/static/')) {
    const name = route.slice('/static/'.length);
    if (!/^[a-z0-9_-]+\.(js|css|svg|ico)$/.test(name)) return sendError(res, 404, 'not found');
    return serveStatic(res, name);
  }
  if (!route.startsWith('/api/')) return sendError(res, 404, 'not found');
  if (!tokenOk(req)) return sendError(res, 403, 'invalid token');
  const q = url.searchParams;
  try {
    if (route === '/api/state') {
      return sendJson(res, {
        studio: S.studioPort ? `http://localhost:${S.studioPort}` : null,
        studioReady: S.studioReady, busy: S.claudeBusy, session: !!S.session,
        undo: snapshots().length, render: S.render, tools: TOOL_COMMAND,
      });
    }
    if (route === '/api/events') {
      const raw = (q.get('since') ?? '0').trim() || '0';
      if (!/^[+-]?\d+$/.test(raw)) throw new Error(`invalid literal for since: '${raw}'`);
      const since = Number(raw);
      return sendJson(res, {events: since < 0 ? S.events.slice(since) : S.events.slice(since), busy: S.claudeBusy});
    }
    if (route === '/api/scenes') return sendJson(res, scenesData());
    if (route === '/api/clips') return sendJson(res, clipsData());
    if (route === '/api/thumbnail') {
      const fname = q.get('file') ?? '';
      if (!RE_THUMBNAIL.test(fname)) return sendError(res, 400, 'invalid thumbnail');
      const file = path.join(ROOT, fname);
      if (!isInside(file, path.join(ROOT, 'analysis', 'thumbnails')) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return sendError(res, 404, 'not found');
      }
      return send(res, 200, 'image/jpeg', fs.readFileSync(file));
    }
  } catch (e) {
    return sendError(res, 500, `${(e as Error).name}: ${(e as Error).message}`);
  }
  return sendError(res, 404, 'unknown route');
}

async function handlePost(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  if (!tokenOk(req)) return sendError(res, 403, 'invalid token');
  const route = url.pathname;
  let data: Record<string, unknown>;
  try {
    data = await readBody(req);
  } catch (e) {
    const msg = (e as Error).message;
    return sendError(res, msg.includes('too large') ? 413 : 400, msg);
  }
  try {
    if (route === '/api/request') {
      const text = String(data.text ?? '').trim();
      let moment: string | null = String(data.moment ?? '').trim() || null;
      if (moment && !/^\d{1,3}(:\d{1,2}(\.\d+)?)?$/.test(moment)) moment = null;
      if (!text) return sendError(res, 400, 'empty request');
      if (text.length > 8000) return sendError(res, 413, 'request too long');
      if (S.claudeBusy) return sendError(res, 409, 'a request is already in progress — wait or click Stop');
      S.claudeBusy = true; // reserve before the async work starts
      S.stopped = false;
      S.event('user', text, {moment});
      void runClaude(text, moment);
      return sendJson(res, {ok: true});
    }
    if (route === '/api/stop') {
      if (alive(S.claudeProc)) {
        S.stopped = true;
        killTree(S.claudeProc);
      }
      return sendJson(res, {ok: true});
    }
    if (route === '/api/new-conversation') {
      if (S.claudeBusy) return sendError(res, 409, 'wait for the current request to finish');
      S.session = null;
      S.event('system', 'New conversation: Claude does not remember the previous requests.');
      return sendJson(res, {ok: true});
    }
    if (route === '/api/undo') {
      if (S.claudeBusy) return sendError(res, 409, 'wait for the current request to finish (or click Stop)');
      const request = undo();
      S.event('system', `Undone: "${request.slice(0, 120)}"`);
      return sendJson(res, {ok: true, request});
    }
    if (route === '/api/export') {
      if (S.render.active) return sendError(res, 409, 'an export is already in progress');
      const fast = data.type !== 'final';
      S.render.active = true;
      void runRender(fast).catch((e) => {
        Object.assign(S.render, {active: false, error: String((e as Error).message)});
        S.event('error', `Export failed:\n${(e as Error).message}`);
      });
      return sendJson(res, {ok: true});
    }
    if (route === '/api/cancel-export') {
      killTree(S.renderProc);
      return sendJson(res, {ok: true});
    }
    if (route === '/api/open-output') {
      const folder = path.join(ROOT, 'output');
      const [cmd, ...args] = WINDOWS ? ['explorer.exe', folder] : [process.platform === 'darwin' ? 'open' : 'xdg-open', folder];
      const p = spawn(cmd, args, {stdio: 'ignore', detached: true});
      p.on('error', () => { /* ignore */ });
      p.unref();
      return sendJson(res, {ok: true});
    }
  } catch (e) {
    if (e instanceof ValueError) return sendError(res, 400, e.message);
    return sendError(res, 500, `${(e as Error).name}: ${(e as Error).message}`);
  }
  return sendError(res, 404, 'unknown route');
}

function openBrowser(url: string): void {
  const [cmd, ...args] = WINDOWS ? ['rundll32', 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  const p = spawn(cmd, args, {stdio: 'ignore', detached: true});
  p.on('error', () => console.log(`Open in the browser: ${url}`));
  p.unref();
}

const HELP = `usage: npx tsx panel/server.ts [-h] [--port PORT] [--no-browser] [--no-studio]

video-maker panel: Remotion Studio + chat with Claude Code + scenes + clips, in the browser.

Usage (inside the project folder):
  npx tsx panel/server.ts                 # opens the browser on its own
  npx tsx panel/server.ts --port 3210 --no-browser --no-studio

Security:
  • listens only on 127.0.0.1; every API call requires a random token generated on each run;
  • checks the Host and Origin headers (against other sites and DNS rebinding); limits the body size;
  • serves thumbnails only through a regex + validated path; strict CSP; the HTML builds everything with textContent.
  ⚠ Remotion Studio (port 3000) listens on ALL network interfaces and has no option to change that.
    On a public network (coffee shop, coworking), do not allow Node through the Windows / macOS firewall.

options:
  -h, --help     show this help message and exit
  --port PORT    (default: 3210)
  --no-browser
  --no-studio
`;

async function main(): Promise<void> {
  setupConsole();
  let values;
  try {
    ({values} = parseArgs({
      options: {
        help: {type: 'boolean', short: 'h'},
        port: {type: 'string', default: '3210'},
        'no-browser': {type: 'boolean', default: false},
        'no-studio': {type: 'boolean', default: false},
        token: {type: 'string'}, // for automated tests only
      },
      strict: true, allowPositionals: false,
    }));
  } catch (e) {
    process.stderr.write(`${HELP.split('\n')[0]}\nserver.ts: error: ${(e as Error).message}\n`);
    process.exit(2);
  }
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const wanted = Number(values.port);
  if (!Number.isInteger(wanted) || wanted < 1 || wanted > 65535) {
    process.stderr.write(`${HELP.split('\n')[0]}\nserver.ts: error: argument --port: invalid int value: '${values.port}'\n`);
    process.exit(2);
  }
  const port = await freePort(wanted);
  S = new State(port);
  if (values.token) S.token = values.token;
  fs.mkdirSync(path.join(ROOT, 'output'), {recursive: true});
  if (!values['no-studio']) await startStudio();
  process.on('exit', shutdown);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => process.exit(0));

  const srv = http.createServer((req, res) => {
    res.setHeader('Server', 'VideoMakerPanel');
    if (!hostOk(req)) return sendError(res, 403, 'host/origin not allowed');
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return sendError(res, 400, 'bad request');
    }
    if (req.method === 'GET') return handleGet(req, res, url);
    if (req.method === 'POST') {
      handlePost(req, res, url).catch((e) => {
        if (!res.headersSent) sendError(res, 500, `${(e as Error).name}: ${(e as Error).message}`);
      });
      return;
    }
    sendError(res, 501, 'unsupported method');
  });
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => resolve());
  });
  const url = `http://127.0.0.1:${port}/#t=${S.token}`;
  console.log(`Panel: ${url}`);
  console.log('(close with Ctrl+C — Remotion Studio closes with it)');
  if (S.studioPort) {
    console.log(`⚠ Remotion Studio (port ${S.studioPort}) accepts connections from other machines on the network. `
      + 'On a public network, do not allow Node through the firewall.');
  }
  if (!values['no-browser']) setTimeout(() => openBrowser(url), 1000);
}

// Run only as a program (tests can import buildPrompt / claudeArgs / ALLOWED_TOOLS).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`error: ${(e as Error).message}`);
    shutdown();
    process.exit(1);
  });
}
