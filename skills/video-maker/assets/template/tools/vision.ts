/**
 * Shared MediaPipe Tasks runner (pose, hands, face detection, selfie segmentation) inside headless Chromium.
 *
 * Why a browser: @mediapipe/tasks-vision is the official MediaPipe build for JavaScript (WebAssembly) and needs
 * a web page; playwright-core drives a Chrome that is already on the machine (Remotion's Chrome Headless Shell
 * or the system Chrome/Edge/Chromium). Nothing is fetched from the network by the page: the wasm files and the
 * models are served from disk through `page.route`.
 *
 * Frames go in as raw RGBA (from ffmpeg `-pix_fmt rgba`), are fetched by the page from a routed URL (binary, no
 * JSON) and the results come back as plain arrays; segmentation masks come back as 8-bit (0..255) buffers.
 *
 *   const v = await Vision.open({browser, mode: 'VIDEO', tasks: {pose: {model: '/abs/pose.task', options: {...}}}});
 *   const [r] = await v.detect([{data, width, height, timestamp}]);
 *   await v.close();
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {PendingDownload, WINDOWS, findExecutable, npxExe, projectRoot, run} from './common';

export type VisionTask = 'pose' | 'hands' | 'face' | 'segmenter';

export type TaskConfig = {
  /** absolute path of the .task / .tflite model */
  model: string;
  /** extra MediaPipe options (numHands, minPoseDetectionConfidence…) */
  options?: Record<string, unknown>;
};

export type VisionFrame = {
  /** RGBA, width*height*4 bytes */
  data: Buffer;
  width: number;
  height: number;
  /** ms, monotonically increasing (VIDEO mode) */
  timestamp: number;
};

export type VisionResult = {
  /** 33 points [x, y, visibility] (normalized), or null */
  pose?: number[][] | null;
  /** each detected hand: 21 points [x, y, z] and the model's handedness label ("Left"/"Right", mirrored) */
  hands?: {side: string; points: number[][]}[];
  /** faces, bounding box in pixels of the frame */
  faces?: {x: number; y: number; w: number; h: number; score: number}[];
  /** confidence of the last segmentation mask, 0..255, at the frame size */
  mask?: Uint8Array | null;
};

// ------------------------------------------------------------------ browser discovery

const BROWSER_HINT =
  'Or pass --browser PATH (Chrome, Edge or Chromium) or set VIDEO_MAKER_BROWSER.';

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Remotion's Chrome Headless Shell (node_modules/.remotion/chrome-headless-shell/<platform>/…). */
function remotionBrowser(root: string): string | null {
  const base = path.join(root, 'node_modules', '.remotion');
  const names = WINDOWS ? ['chrome-headless-shell.exe'] : ['chrome-headless-shell'];
  const walk = (dir: string, depth: number): string | null => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, {withFileTypes: true});
    } catch {
      return null;
    }
    for (const e of entries) {
      if (e.isFile() && names.includes(e.name)) return path.join(dir, e.name);
    }
    if (depth <= 0) return null;
    for (const e of entries) {
      if (e.isDirectory()) {
        const found = walk(path.join(dir, e.name), depth - 1);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(base, 4);
}

function systemBrowser(): string | null {
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    for (const app of ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome Canary']) {
      candidates.push(`/Applications/${app}.app/Contents/MacOS/${app}`, path.join(os.homedir(), `Applications/${app}.app/Contents/MacOS/${app}`));
    }
  } else if (WINDOWS) {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean) as string[];
    for (const r of roots) {
      candidates.push(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(path.join(r, 'Chromium', 'Application', 'chrome.exe'));
    }
  }
  for (const c of candidates) if (isFile(c)) return c;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'msedge', 'chrome']) {
    const found = findExecutable(name);
    if (found) return found;
  }
  return null;
}

/**
 * Finds a Chromium-based browser: explicit path → VIDEO_MAKER_BROWSER → Remotion's Chrome Headless Shell →
 * system Chrome/Edge/Chromium. If none exists: throws PendingDownload (Remotion's browser, ~100 MB), or, with
 * `allowDownload`, runs `npx remotion browser ensure` and tries again.
 */
export function findBrowser(explicit?: string | null, allowDownload = false): string {
  const given = explicit || process.env.VIDEO_MAKER_BROWSER;
  if (given) {
    if (!isFile(given)) throw new Error(`browser not found: ${given}`);
    return given;
  }
  const root = projectRoot();
  const found = remotionBrowser(root) || systemBrowser();
  if (found) return found;
  if (!allowDownload) {
    throw new PendingDownload(
      `Chrome Headless Shell (Remotion's browser, also used for MediaPipe; ${BROWSER_HINT})`,
      '~100 MB',
      'Google (Chrome for Testing) via `npx remotion browser ensure`',
      path.join(root, 'node_modules', '.remotion') + path.sep,
    );
  }
  console.log('downloading the Chrome Headless Shell (first time only)…');
  const r = run([npxExe(), 'remotion', 'browser', 'ensure'], {cwd: root, check: false});
  const after = remotionBrowser(root);
  if (r.code !== 0 || !after) throw new Error(`npx remotion browser ensure failed:\n${(r.stderr || r.stdout).slice(-1200)}`);
  return after;
}

// ------------------------------------------------------------------ page

const PAGE_SCRIPT = String.raw`
import {FilesetResolver, PoseLandmarker, HandLandmarker, FaceDetector, ImageSegmenter} from '/mp/vision_bundle.mjs';
const CLASSES = {pose: PoseLandmarker, hands: HandLandmarker, face: FaceDetector, segmenter: ImageSegmenter};
const tasks = {};
let mode = 'VIDEO';
window.vmInit = async (cfg) => {
  mode = cfg.mode;
  const fileset = await FilesetResolver.forVisionTasks('/mp/wasm');
  const errors = {};
  for (const [name, t] of Object.entries(cfg.tasks)) {
    try {
      tasks[name] = await CLASSES[name].createFromOptions(fileset, {
        baseOptions: {modelAssetPath: '/models/' + name, delegate: 'CPU'}, runningMode: mode, ...(t.options || {})});
    } catch (e) {
      errors[name] = String((e && e.message) || e).split('\n')[0].slice(0, 200);
    }
  }
  return {loaded: Object.keys(tasks), errors};
};
window.vmRun = async (batch) => {
  const out = [];
  for (const f of batch) {
    const buf = await (await fetch('/frame/' + f.id)).arrayBuffer();
    const img = new ImageData(new Uint8ClampedArray(buf), f.w, f.h);
    const video = mode === 'VIDEO';
    const r = {};
    if (tasks.pose) {
      const p = video ? tasks.pose.detectForVideo(img, f.ts) : tasks.pose.detect(img);
      r.pose = p.landmarks && p.landmarks[0] ? p.landmarks[0].map((l) => [l.x, l.y, l.visibility ?? 0]) : null;
      if (p.close) p.close();
    }
    if (tasks.hands) {
      const h = video ? tasks.hands.detectForVideo(img, f.ts) : tasks.hands.detect(img);
      r.hands = (h.landmarks || []).map((pts, k) => ({
        side: (((h.handedness || h.handednesses || [])[k] || [])[0] || {}).categoryName || '',
        points: pts.map((l) => [l.x, l.y, l.z])}));
    }
    if (tasks.face) {
      const d = video ? tasks.face.detectForVideo(img, f.ts) : tasks.face.detect(img);
      r.faces = (d.detections || []).filter((x) => x.boundingBox).map((x) => ({
        x: x.boundingBox.originX, y: x.boundingBox.originY, w: x.boundingBox.width, h: x.boundingBox.height,
        score: (x.categories && x.categories[0] && x.categories[0].score) || 0}));
    }
    if (tasks.segmenter) {
      const s = video ? tasks.segmenter.segmentForVideo(img, f.ts) : tasks.segmenter.segment(img);
      const masks = s.confidenceMasks || [];
      if (masks.length) {
        const m = masks[masks.length - 1];
        const fl = m.getAsFloat32Array();
        const u8 = new Uint8Array(fl.length);
        for (let i = 0; i < fl.length; i++) {
          const v = fl[i] * 255 + 0.5;
          u8[i] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
        await fetch('/result/' + f.id, {method: 'POST', body: u8});
        r.mask = [m.width, m.height];
      } else {
        r.mask = null;
      }
      if (s.close) s.close();
    }
    out.push(r);
  }
  return out;
};
window.vmClose = () => { for (const t of Object.values(tasks)) { try { t.close(); } catch (e) {} } };
window.vmReady = true;
`;

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>video-maker vision</title></head>
<body><script type="module">${PAGE_SCRIPT}</script></body></html>`;

// *.localhost is a secure context and Chrome never upgrades it to https (it never leaves the machine anyway)
const ORIGIN = 'http://video-maker.localhost';

function tasksVisionDir(root: string): string {
  const req = createRequire(path.join(root, 'package.json'));
  let wasmJs: string;
  try {
    wasmJs = req.resolve('@mediapipe/tasks-vision/vision_wasm_internal.js');
  } catch {
    throw new Error('the @mediapipe/tasks-vision package is missing — run `npm ci` (or `npm install`) in the project');
  }
  return path.dirname(path.dirname(wasmJs));
}

const MIME: Record<string, string> = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm'};

/** Bilinear resize of a w0×h0 8-bit mask to w×h. */
function resizeMask(src: Uint8Array, w0: number, h0: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const sx = w0 / w;
  const sy = h0 / h;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(h0 - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(h0 - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(w0 - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(w0 - 1, x0 + 1);
      const tx = fx - x0;
      const a = src[y0 * w0 + x0] * (1 - tx) + src[y0 * w0 + x1] * tx;
      const b = src[y1 * w0 + x0] * (1 - tx) + src[y1 * w0 + x1] * tx;
      out[y * w + x] = Math.round(a * (1 - ty) + b * ty);
    }
  }
  return out;
}

export class Vision {
  /** tasks that loaded */
  loaded: VisionTask[] = [];
  /** tasks that failed to load → first line of the error */
  errors: Partial<Record<VisionTask, string>> = {};
  browserPath = '';
  private browser: any;
  /** one page per task, each in its own browser context (= its own renderer process): the tasks run in parallel */
  private pages: {page: any; tasks: string[]}[] = [];
  private frames = new Map<string, Buffer>();
  private results = new Map<string, Buffer>();
  private seq = 0;
  private pageErrors: string[] = [];

  /**
   * Launches the browser and creates the requested detectors. Tasks whose model fails to load are reported in
   * `errors` (the others still work). Throws if the browser/page cannot start.
   */
  static async open(cfg: {
    tasks: Partial<Record<VisionTask, TaskConfig>>;
    mode?: 'VIDEO' | 'IMAGE';
    browser?: string | null;
    allowBrowserDownload?: boolean;
  }): Promise<Vision> {
    const v = new Vision();
    const root = projectRoot();
    const mpDir = tasksVisionDir(root);
    v.browserPath = findBrowser(cfg.browser, cfg.allowBrowserDownload);
    let chromium: any;
    try {
      const req = createRequire(path.join(root, 'package.json'));
      const resolved = req.resolve('playwright-core');
      const mod: any = await import(WINDOWS ? 'file:///' + resolved.replace(/\\/g, '/') : resolved);
      chromium = mod.chromium || mod.default?.chromium;
    } catch {
      throw new Error('the playwright-core package is missing — run `npm ci` (or `npm install`) in the project');
    }
    const models: Record<string, string> = {};
    for (const [name, t] of Object.entries(cfg.tasks)) if (t) models[name] = t.model;
    v.browser = await chromium.launch({executablePath: v.browserPath, headless: true, args: ['--mute-audio', '--disable-gpu']});
    const handler = async (route: any) => {
      const req = route.request();
      let url: URL;
      try {
        url = new URL(req.url());
      } catch {
        return route.abort();
      }
      if (url.origin !== ORIGIN) return route.abort(); // no network
      const p = decodeURIComponent(url.pathname);
      const cors = {'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'same-origin'};
      if (p === '/' || p === '/index.html') {
        return route.fulfill({status: 200, contentType: 'text/html', body: PAGE_HTML, headers: cors});
      }
      if (p.startsWith('/mp/')) {
        const rel = p.slice(4);
        const file = path.join(mpDir, ...rel.split('/'));
        if (!file.startsWith(mpDir + path.sep) || !isFile(file)) return route.fulfill({status: 404, body: ''});
        return route.fulfill({status: 200, contentType: MIME[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file), headers: cors});
      }
      if (p.startsWith('/models/')) {
        const file = models[p.slice(8)];
        if (!file || !isFile(file)) return route.fulfill({status: 404, body: ''});
        return route.fulfill({status: 200, contentType: 'application/octet-stream', body: fs.readFileSync(file), headers: cors});
      }
      if (p.startsWith('/frame/')) {
        const id = p.slice(7);
        const buf = v.frames.get(id);
        v.frames.delete(id);
        if (!buf) return route.fulfill({status: 404, body: ''});
        return route.fulfill({status: 200, contentType: 'application/octet-stream', body: buf, headers: cors});
      }
      if (p.startsWith('/result/')) {
        v.results.set(p.slice(8), req.postDataBuffer() || Buffer.alloc(0));
        return route.fulfill({status: 204, body: ''});
      }
      return route.fulfill({status: 404, body: ''});
    };
    try {
      const groups = Object.entries(cfg.tasks).filter(([, t]) => t).map(([name, t]) => ({[name]: {options: t!.options}}));
      await Promise.all(groups.map(async (pageTasks) => {
        const context = await v.browser.newContext();
        const page = await context.newPage();
        page.on('pageerror', (e: Error) => v.pageErrors.push(String(e.message || e)));
        await page.route('**/*', handler);
        await page.goto(`${ORIGIN}/index.html`);
        await page.waitForFunction('window.vmReady === true', null, {timeout: 60000}).catch(() => {
          throw new Error(`the MediaPipe page did not start${v.pageErrors.length ? ': ' + v.pageErrors.join(' | ') : ''}`);
        });
        const init = await page.evaluate(`window.vmInit(${JSON.stringify({mode: cfg.mode || 'VIDEO', tasks: pageTasks})})`);
        Object.assign(v.errors, init.errors);
        if (init.loaded.length) v.pages.push({page, tasks: init.loaded});
        else await context.close();
      }));
      const order = Object.keys(cfg.tasks);
      v.loaded = v.pages.flatMap((p) => p.tasks as VisionTask[]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    } catch (e) {
      await v.close();
      throw e;
    }
    return v;
  }

  /** Runs every loaded task on each frame (in order). */
  async detect(frames: VisionFrame[]): Promise<VisionResult[]> {
    if (!frames.length) return [];
    const ids = frames.map(() => String(++this.seq));
    const meta = frames.map((f, k) => ({id: ids[k], w: f.width, h: f.height, ts: Math.round(f.timestamp)}));
    const merged: VisionResult[] = frames.map(() => ({}));
    try {
      await Promise.all(this.pages.map(async ({page}, pi) => {
        const own = meta.map((m) => ({...m, id: `${pi}-${m.id}`}));
        own.forEach((m, k) => this.frames.set(m.id, frames[k].data));
        const raw: any[] = await page.evaluate(`window.vmRun(${JSON.stringify(own)})`);
        raw.forEach((r, k) => {
          const out = merged[k];
          Object.assign(out, r);
          if ('mask' in r) {
            const m = own[k];
            const buf = this.results.get(m.id);
            this.results.delete(m.id);
            if (r.mask && buf) {
              const [mw, mh] = r.mask as [number, number];
              const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
              out.mask = mw === m.w && mh === m.h ? u8 : resizeMask(u8, mw, mh, m.w, m.h);
            } else {
              out.mask = null;
            }
          }
        });
      }));
    } finally {
      for (let pi = 0; pi < this.pages.length; pi++) for (const id of ids) this.frames.delete(`${pi}-${id}`);
    }
    return merged;
  }

  async close(): Promise<void> {
    try {
      for (const {page} of this.pages) await page.evaluate('window.vmClose && window.vmClose()').catch(() => undefined);
    } finally {
      if (this.browser) await this.browser.close().catch(() => undefined);
      this.browser = null;
      this.pages = [];
    }
  }
}
