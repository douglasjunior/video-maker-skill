/**
 * video-maker panel: Free Motion Studio + chat with the agent + scenes + clips, in the browser.
 *
 * The panel runs no agent: the one that is running the skill answers the chat, through tools/chat.ts (docs/panel.md).
 *
 * Usage (inside the project folder):
 *   node --import tsx panel/server.ts                 # opens the browser on its own
 *   node --import tsx panel/server.ts --port 3210 --no-browser --no-studio
 *
 * Security:
 *   • listens only on 127.0.0.1; every API call requires a random token generated on each run;
 *   • checks the Host and Origin headers (against other sites and DNS rebinding); limits the body size;
 *   • serves thumbnails only through a regex + validated path; strict CSP; the HTML builds everything with textContent.
 *   • the Free Motion Studio (port 3000) also listens on this computer only, and takes commands only from this page.
 */
import {spawn, spawnSync, type ChildProcess, type SpawnOptions} from 'node:child_process';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import {createRequire} from 'node:module';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

import {BROWSER_DOWNLOAD_MB, BROWSER_DOWNLOAD_SOURCE} from '../tools/browser.mjs';
import {BROWSER_DOWNLOAD_FAILED, WINDOWS, freemotionCommand, isInside, readJson, renderBrowser, setupConsole} from '../tools/common';
import {checkFiles, computeTimeline} from '../tools/timeline';
import {type Stretch, changes} from './changes';
import {type AgentLine, Chat, type UserLine, announcePanel, forgetPanel, openPanel} from './chat';
import {exportFileCommands} from './export-file';
import {snapshotBefore, snapshots, undo} from './history';
import {type Moment, describeMoment, exportOf, openOf, plainMoment} from './where';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const CHAT = new Chat(ROOT);
/** The page's side of the messages with the Studio. */
const EMBED = createRequire(path.join(ROOT, 'package.json')).resolve('freemotion/embed');

const DOWNLOADING_BROWSER = 'Downloading the browser';
const BODY_LIMIT = 64 * 1024;
const RE_THUMBNAIL = /^analysis\/thumbnails\/[A-Za-z0-9._-]{1,100}\/m_\d{3}\.jpg$/;
const RE_ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

type PanelEvent = {n: number; type: string; text: string; time: string; [k: string]: unknown};
type RenderState = {
  id: number; name: string; composition: string | null; fast: boolean; active: boolean; stopping: boolean;
  downloadingBrowser: boolean;
  done: number; total: number; phase: string; file: string | null; size: number | null; error: string | null;
};

const emptyRender = (id = 0): RenderState => ({
  id, name: '', composition: null, fast: false, active: false, stopping: false,
  downloadingBrowser: false, done: 0, total: 0, phase: '',
  file: null, size: null, error: null,
});

const hhmmss = (d = new Date()) => [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join(':');
const round = (x: number, nd: number) => Math.round(x * 10 ** nd) / 10 ** nd;

class State {
  token = randomBytes(32).toString('base64url');
  events: PanelEvent[] = [];
  studioProc: ChildProcess | null = null;
  /** its address, once it is ready */
  studio: string | null = null;
  render = emptyRender();
  renderProc: ChildProcess | null = null;
  constructor(public port: number) {}

  event(type: string, text: string, extra: Record<string, unknown> = {}, when = new Date()): void {
    this.events.push({n: this.events.length, type, text, time: hhmmss(when), ...extra});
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
 * spawn in its own process group. On Windows, .cmd/.bat (npx.cmd) can only run through cmd.exe:
 * the arguments are ours (no user text) and are quoted.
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
    const s = net.connect({host: 'localhost', port});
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function startStudio(): void {
  const [node, cli] = freemotionCommand(ROOT);
  const logFile = path.join(ROOT, 'output', 'studio.log');
  const log = fs.openSync(logFile, 'w');
  const page = [`http://127.0.0.1:${S.port}`, `http://localhost:${S.port}`].flatMap((origin) => ['--embed-origin', origin]);
  S.studioProc = spawnGroup(node, [cli, 'studio', '--port', '3000', '--no-open', ...page], {cwd: ROOT, stdio: ['ignore', log, log]});
  S.studioProc.on('error', () => { /* reported by the wait loop below */ });
  void (async () => {
    while (!S.studio) {
      await sleep(200);
      // it takes the next port when 3000 is in use, as by the panel of another video: only its own word is right
      S.studio = /Studio ready at (http:\/\/localhost:\d+)/.exec(fs.readFileSync(logFile, 'utf-8').replace(RE_ANSI, ''))?.[1] ?? null;
      if (!S.studio && !alive(S.studioProc)) {
        S.event('error', 'Free Motion Studio closed. See output/studio.log');
        return;
      }
    }
  })();
}

function shutdown(): void {
  forgetPanel(ROOT);
  killTree(S?.renderProc ?? null);
  killTree(S?.studioProc ?? null);
}

/** Errors that become HTTP 400. */
class ValueError extends Error {}

// ------------------------------------------------------------------ chat

const isShare = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1;

/** The moment that comes with a request, which the page takes from the Studio. */
function momentOf(data: unknown): Moment | null {
  if (data === undefined || data === null) return null;
  const {composition, from, to, x, y} = data as Record<string, unknown>;
  const ok = typeof from === 'number' && from >= 0 && from < 1e6
    && (to === undefined || (typeof to === 'number' && to > from && to < 1e6))
    && ((x === undefined && y === undefined) || (isShare(x) && isShare(y)))
    && (composition === undefined || (typeof composition === 'string' && /^[A-Za-z0-9-]{1,200}$/.test(composition)));
  if (!ok) throw new ValueError('invalid moment');
  return {composition, from, to, x, y} as Moment;
}

/** The project may be half-written by the agent: then the request goes with the time alone. */
function whereIs(moment: Moment) {
  try {
    return describeMoment(ROOT, moment);
  } catch {
    return plainMoment(moment);
  }
}

/** What to watch after an answer. */
function changesFor(answered: string): Stretch[] {
  try {
    const before = snapshotBefore(ROOT, Date.parse(answered));
    return before ? changes(before, ROOT) : [];
  } catch {
    return [];
  }
}

const EVENT_OF = {say: 'step', reply: 'reply'} as const;

function showUserLine(line: UserLine): void {
  if (line.kind === 'message') S.event('user', line.text, {moment: line.moment}, new Date(line.time));
}

function showAgentLine(line: AgentLine, isNew = false): void {
  if (line.kind === 'took') return;
  const extra = isNew && line.kind === 'reply' ? {changes: changesFor(line.time)} : {};
  S.event(EVENT_OF[line.kind], line.text, extra, new Date(line.time));
}

/** Shows the conversation so far, and then what the agent writes. */
function followChat(): void {
  const user = CHAT.userLines();
  let agent = CHAT.agentLines();
  const lines = [...user.map((line) => ({line, show: () => showUserLine(line)})), ...agent.map((line) => ({line, show: () => showAgentLine(line)}))];
  lines.sort((a, b) => a.line.time.localeCompare(b.line.time)).forEach(({show}) => show());
  setInterval(() => {
    const now = CHAT.agentLines();
    now.slice(agent.length).forEach((line) => showAgentLine(line, true));
    agent = now;
  }, 400).unref();
}

// ------------------------------------------------------------------ render

async function runRender(what: string[], fast: boolean, download: boolean): Promise<void> {
  const args = ['--import', 'tsx', path.join(ROOT, 'tools', 'render.ts'), ...what];
  if (fast) args.push('--fast');
  if (download) args.push('--download');
  const p = spawnGroup(process.execPath, args, {cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']});
  S.renderProc = p;
  let tail: string[] = [];
  let errors: string[] = [];
  let file = '';
  p.on('error', (e) => { errors.push(e.message); });
  const exited = new Promise<number | null>((resolve) => p.once('close', (code) => resolve(code)));
  const onLine = (raw: string) => {
    const line = raw.replace(RE_ANSI, '').trim();
    if (!line) return;
    tail = [...tail, line].slice(-15);
    if (/\b(Error|ERROR|error:)/.test(line) && !line.includes('│')) errors = [...errors, line].slice(-4);
    if (line.startsWith('downloading the render browser')) {
      Object.assign(S.render, {downloadingBrowser: true, phase: DOWNLOADING_BROWSER});
    } else if (line.startsWith('The render browser is ready:') && S.render.composition !== null) {
      Object.assign(S.render, {downloadingBrowser: false, phase: 'Preparing…'});
    }
    if (S.render.downloadingBrowser) return;
    let m = line.match(/Rendered (\d+)\/(\d+)/);
    if (m) Object.assign(S.render, {done: Number(m[1]), total: Number(m[2]), phase: 'Rendering'});
    else if (/Encod|Stitch/i.test(line)) S.render.phase = 'Encoding';
    else if (/Bundl/i.test(line)) S.render.phase = 'Preparing';
    m = line.match(/^DONE: (.+) \([^()]+ of video, [^()]+\)$/);
    if (m) file = path.resolve(ROOT, m[1]);
  };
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
  if (S.render.stopping || code === 3 || (code === 0 && S.render.composition === null)) {
    S.render = emptyRender(S.render.id);
    return;
  }
  if (code !== 0) {
    const downloadError = S.render.downloadingBrowser && errors.find((line) => line.startsWith(`ERROR: ${BROWSER_DOWNLOAD_FAILED}`));
    if (downloadError) throw new Error(downloadError.slice('ERROR: '.length));
    const details = !errors.length ? tail.slice(-6) : errors;
    throw new Error(details.join('\n') || 'The renderer closed unexpectedly.');
  }
  const stat = path.dirname(file) === path.join(ROOT, 'output') && fs.lstatSync(file, {throwIfNoEntry: false});
  if (!stat || !stat.isFile()) {
    throw new Error('The renderer did not produce an export file.');
  }
  Object.assign(S.render, {active: false, phase: 'Done', file: path.basename(file), size: stat.size});
  S.event('reply', `Video exported: output/${S.render.file}`, {exportResult: true});
}

async function openExport(file: string, reveal: boolean): Promise<void> {
  for (const {exe, args, success = [0]} of exportFileCommands(process.platform, file, reveal)) {
    const ok = await new Promise<boolean>((resolve) => {
      const p = spawn(exe, args, {stdio: 'ignore', detached: !WINDOWS, windowsHide: true, windowsVerbatimArguments: true});
      const timeout = exe === 'xdg-open' ? setTimeout(() => { p.unref(); resolve(true); }, 2000) : undefined;
      const finish = (ok: boolean) => {
        clearTimeout(timeout);
        resolve(ok);
      };
      p.once('error', () => finish(false));
      p.once('exit', (code) => finish(code !== null && success.includes(code)));
    });
    if (ok) return;
  }
  throw new ValueError(reveal ? 'Could not show the export in the file manager.' : 'Could not open the export.');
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
      n: sc.index + 1, id: sc.scene.id, name: sc.scene.name, start: round(sc.start / fps, 2), frame: sc.start,
      frames: sc.frames, duration: round(sc.frames / fps, 2), narration: (sc.scene.narration?.text || '').trim().slice(0, 140),
      badge: badge ? round(badge, 1) : null, warnings: sc.warnings, shots: live.length,
    };
  });
  return {
    title: proj.title ?? '', fps, total: round(tl.total / fps, 2), scenes, warnings: tl.warnings, composition: 'Video',
  };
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
  return {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; "
      + `object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src ${S.studioProc ? 'http://localhost:*' : "'none'"}`,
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
  try {
    const route = url.pathname;
    if (route === '/' || route === '/index.html') return serveStatic(res, 'index.html');
    if (route.startsWith('/static/')) {
      const name = route.slice('/static/'.length);
      if (name === 'freemotion-embed.js') return send(res, 200, CONTENT_TYPES['.js'], fs.readFileSync(EMBED));
      if (!/^[a-z0-9_-]+\.(js|css|svg|ico)$/.test(name)) return sendError(res, 404, 'not found');
      return serveStatic(res, name);
    }
    if (!route.startsWith('/api/')) return sendError(res, 404, 'not found');
    if (!tokenOk(req)) return sendError(res, 403, 'invalid token');
    const q = url.searchParams;
    if (route === '/api/state') {
      return sendJson(res, {
        studio: S.studio, studioOff: !S.studioProc, undo: snapshots(ROOT).length, render: S.render,
        browserMissing: !renderBrowser(),
        browserDownload: `The browser that draws your video: about ${BROWSER_DOWNLOAD_MB} MB, only once, from ${BROWSER_DOWNLOAD_SOURCE}.`,
      });
    }
    if (route === '/api/events') {
      const raw = (q.get('since') ?? '0').trim() || '0';
      if (!/^[+-]?\d+$/.test(raw)) throw new Error(`invalid literal for since: '${raw}'`);
      const since = Number(raw);
      const {pending, status, stop, agent, since: started, heard} = CHAT.state();
      return sendJson(res, {events: S.events.slice(since), chat: {pending: pending.length, status, stop, agent, started, heard}});
    }
    if (route === '/api/scenes') return sendJson(res, scenesData());
    if (route === '/api/open') return sendJson(res, openOf(ROOT, q.get('composition') ?? ''));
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
    if (!res.headersSent) sendError(res, 500, `${(e as Error).name}: ${(e as Error).message}`);
    return;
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
      const moment = momentOf(data.moment);
      if (!text) return sendError(res, 400, 'empty request');
      if (text.length > 8000) return sendError(res, 413, 'request too long');
      const line = CHAT.ask(text, moment ? whereIs(moment) : {});
      showUserLine(line);
      return sendJson(res, {ok: true});
    }
    if (route === '/api/stop') {
      const {pending, working, agent} = CHAT.stop();
      if (working.length) S.event('system', `${agent} was asked to stop, and stops at its next step. To stop it at once, interrupt it in its own window.`);
      else if (pending.length) S.event('system', 'The request was taken back: nobody had read it.');
      return sendJson(res, {ok: true});
    }
    if (route === '/api/undo') {
      const {status, stop} = CHAT.state();
      if (status === 'working' && !stop) return sendError(res, 409, 'wait for the current request to finish (or click Stop)');
      const request = undo(ROOT);
      if (request === null) return sendError(res, 400, 'nothing to undo');
      S.event('system', `Undone: "${request.slice(0, 120)}"`, {undo: true});
      return sendJson(res, {ok: true, request});
    }
    if (route === '/api/export' || route === '/api/prepare-browser') {
      if (S.render.active) return sendError(res, 409, 'An export or browser download is already in progress.');
      const prepare = route === '/api/prepare-browser';
      const composition = prepare ? null : String(data.composition ?? '');
      const missing = !renderBrowser();
      const download = prepare || data.download === true;
      if (missing && !download) {
        return sendJson(res, {error: 'Download the render browser before exporting.', browserMissing: true}, 409);
      }
      const target = composition === null ? null : exportOf(ROOT, composition);
      if (!prepare && !target) return sendError(res, 400, 'the video that is open in the Studio is not in the project');
      const id = S.render.id + 1;
      const fast = !prepare && data.type !== 'final';
      const downloadingBrowser = prepare || missing;
      S.render = {...emptyRender(id), name: target?.name ?? '', composition, fast, active: true, downloadingBrowser,
        phase: downloadingBrowser ? DOWNLOADING_BROWSER : 'Preparing…'};
      void runRender(target?.args ?? ['--prepare-browser'], fast, download).catch((e) => {
        const message = (e as Error).message;
        Object.assign(S.render, {active: false, error: message});
        const title = S.render.downloadingBrowser ? 'Browser download failed' : 'Export failed';
        S.event('error', message.startsWith(BROWSER_DOWNLOAD_FAILED) ? message : `${title}:\n${message}`, {exportResult: true});
      });
      return sendJson(res, {ok: true, id});
    }
    if (route === '/api/stop-export' || route === '/api/cancel-export') {
      if (data.id !== undefined && data.id !== S.render.id) return sendError(res, 409, 'The export has changed.');
      if (route === '/api/stop-export' && S.render.active) {
        S.render.stopping = true;
        killTree(S.renderProc);
      } else if (route === '/api/cancel-export' && !S.render.active) {
        S.render = emptyRender(S.render.id);
      }
      return sendJson(res, {ok: true});
    }
    if (route === '/api/open-export' || route === '/api/show-export') {
      if (data.id !== S.render.id || !S.render.file) return sendError(res, 409, 'This export is no longer available.');
      const output = path.join(ROOT, 'output');
      const file = path.join(output, S.render.file);
      if (!fs.lstatSync(file, {throwIfNoEntry: false})?.isFile()) {
        return sendError(res, 404, 'The exported file is no longer in the exports folder.');
      }
      await openExport(file, route === '/api/show-export');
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

/** The sandbox some agents run commands in does not let them open or reach a port. */
const blocked = (e: unknown) => ['EPERM', 'EACCES'].includes((((e as Error).cause ?? e) as NodeJS.ErrnoException).code ?? '');

/** An agent that only opens the page believes that it is connected. */
const NEXT_STEP = 'Agent: nobody answers the chat of the panel until you run: node --import tsx tools/chat.ts wait --name "YOUR NAME"  (docs/panel.md)';

/** The address of the panel of this project, when it is still running. */
async function openedBefore(): Promise<string | null> {
  const panel = openPanel(ROOT);
  if (!panel) return null;
  const url = new URL(panel.url);
  try {
    const r = await fetch(new URL('/api/state', url), {headers: {'X-Video-Maker-Token': url.hash.slice('#t='.length)}, signal: AbortSignal.timeout(2000)});
    return r.ok ? panel.url : null;
  } catch (e) {
    return blocked(e) ? panel.url : null; // its process is alive, and this shell cannot check more than that
  }
}

function openBrowser(url: string): void {
  const [cmd, ...args] = WINDOWS ? ['rundll32', 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  const p = spawn(cmd, args, {stdio: 'ignore', detached: true});
  p.on('error', () => console.log(`Open in the browser: ${url}`));
  p.unref();
}

const HELP = `usage: node --import tsx panel/server.ts [-h] [--port PORT] [--no-browser] [--no-studio]

video-maker panel: Free Motion Studio + chat with the agent + scenes + clips, in the browser.
The agent answers the chat with tools/chat.ts (docs/panel.md).

Usage (inside the project folder):
  node --import tsx panel/server.ts                 # opens the browser on its own
  node --import tsx panel/server.ts --port 3210 --no-browser --no-studio

Security:
  • listens only on 127.0.0.1; every API call requires a random token generated on each run;
  • checks the Host and Origin headers (against other sites and DNS rebinding); limits the body size;
  • serves thumbnails only through a regex + validated path; strict CSP; the HTML builds everything with textContent.
  • the Free Motion Studio (port 3000) also listens on this computer only, and takes commands only from this page.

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
  const already = await openedBefore();
  if (already) {
    console.log(`Panel already open: ${already}`);
    console.log(NEXT_STEP);
    if (!values['no-browser']) openBrowser(already);
    return;
  }
  const port = await freePort(wanted);
  S = new State(port);
  if (values.token) S.token = values.token;
  fs.mkdirSync(path.join(ROOT, 'output'), {recursive: true});
  if (!values['no-studio']) startStudio();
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
  followChat();
  announcePanel(ROOT, url);
  console.log(`Panel: ${url}`);
  console.log('(close with Ctrl+C — Free Motion Studio closes with it)');
  console.log(NEXT_STEP);
  if (!values['no-browser']) setTimeout(() => openBrowser(url), 1000);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`error: ${(e as Error).message}${blocked(e) ? '\nThis shell may not open local ports: run the command outside the sandbox, or ask the user to run it. The chat needs no port.' : ''}`);
    shutdown();
    process.exit(1);
  });
}
