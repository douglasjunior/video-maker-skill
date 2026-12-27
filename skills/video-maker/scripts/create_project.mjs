#!/usr/bin/env node
// Creates a new video project from the video-maker skill template.
// Node built-ins only (runs before any npm install).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { BROWSER_DOWNLOAD_MB, BROWSER_DOWNLOAD_SOURCE, PREPARE_BROWSER_ARGS, PREPARE_BROWSER_COMMAND } from '../assets/template/tools/browser.mjs';

const HELP = `Creates a new video project from the video-maker skill template.

Copies the template project (Free Motion + tools + panel) and the guides (docs/).
Use --install after the user authorizes both the project dependencies and the render browser.

Usage:
  node create_project.mjs "C:/Users/me/Videos/DIY UPS" --title "DIY UPS for routers"
  node create_project.mjs ~/videos/ups --vertical --install   # 1080×1920 project, installing right away
  node create_project.mjs ~/videos/ups --fps 60 --language pt

positional arguments:
  destination        folder for the new project (may contain spaces and accents)

options:
  -h, --help         show this help message and exit
  --title TITLE      (default: "New video")
  --fps {24,25,30,50,60}  (default: 30)
  --vertical         1080×1920 instead of 1920×1080
  --4k               3840×2160 (much slower render)
  --language LANGUAGE  narration/caption language, ISO 639-1 code (e.g. "en", "pt", "es").
                     Saved in project.json → narration.language (default "en")
  --install          runs npm ci (≈200 MB in the project's node_modules/) and gets the render browser
                     (≈${BROWSER_DOWNLOAD_MB} MB from ${BROWSER_DOWNLOAD_SOURCE} in Playwright's cache, if needed)`;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.dirname(HERE);
const TEMPLATE = path.join(SKILL, 'assets', 'template');
const IGNORE_NAMES = new Set(['node_modules', 'output', '.history', '__pycache__', '.env', '.DS_Store']);
const ignored = (name) => IGNORE_NAMES.has(name) || name.endsWith('.pyc') || name.includes('.partial');

function die(msg, code = 2) {
  console.error(msg);
  process.exit(code);
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (ignored(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
    else if (entry.isSymbolicLink()) fs.copyFileSync(fs.realpathSync(s), d);
  }
}

function which(name) {
  const exts = process.platform === 'win32' ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')] : [''];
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

function expandUser(p) {
  return p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(1)) : p;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        title: { type: 'string', default: 'New video' },
        fps: { type: 'string', default: '30' },
        vertical: { type: 'boolean', default: false },
        '4k': { type: 'boolean', default: false },
        language: { type: 'string' },
        install: { type: 'boolean', default: false },
      },
    });
  } catch (e) {
    die(`${HELP.split('\n\n')[0]}\nerror: ${e.message}`);
  }
  const a = parsed.values;
  if (a.help) {
    console.log(HELP);
    return 0;
  }
  if (parsed.positionals.length !== 1) die('error: expected exactly one argument: destination\n(see --help)');
  const fps = Number(a.fps);
  if (![24, 25, 30, 50, 60].includes(fps)) die(`error: argument --fps: invalid choice: '${a.fps}' (choose from 24, 25, 30, 50, 60)`);

  const destination = path.resolve(expandUser(parsed.positionals[0]));
  if (fs.existsSync(destination) && fs.readdirSync(destination).length > 0) {
    if (fs.existsSync(path.join(destination, 'project.json'))) {
      console.error(`ERROR: a project already exists in ${destination}. Choose another folder.`);
    } else {
      console.error(`ERROR: the folder ${destination} is not empty.`);
    }
    return 1;
  }
  if (!fs.existsSync(TEMPLATE) || !fs.statSync(TEMPLATE).isDirectory()) {
    console.error(`ERROR: template not found at ${TEMPLATE}`);
    return 1;
  }

  copyTree(TEMPLATE, destination);
  const docs = path.join(destination, 'docs');
  fs.mkdirSync(docs, { recursive: true });
  const refs = path.join(SKILL, 'references');
  if (fs.existsSync(refs)) {
    for (const name of fs.readdirSync(refs)) {
      if (name.endsWith('.md')) fs.copyFileSync(path.join(refs, name), path.join(docs, name));
    }
  }
  fs.mkdirSync(path.join(destination, 'tools'), { recursive: true });
  fs.copyFileSync(path.join(HERE, 'check_environment.mjs'), path.join(destination, 'tools', 'check_environment.mjs'));
  for (const folder of ['raw', 'analysis', 'output', 'public/clips', 'public/narration', 'public/music', 'public/images',
    'public/models3d', 'public/cutouts', 'public/timelapse', 'shorts', 'translations', 'thumbnails', 'publish']) {
    fs.mkdirSync(path.join(destination, folder), { recursive: true });
  }

  const file = path.join(destination, 'project.json');
  const project = JSON.parse(fs.readFileSync(file, 'utf8'));
  project.title = a.title;
  let [width, height] = a['4k'] ? [3840, 2160] : [1920, 1080];
  if (a.vertical) [width, height] = [1080, 1920];
  project.format = { width, height, fps };
  if (a.language) {
    if (!project.narration || typeof project.narration !== 'object' || Array.isArray(project.narration)) project.narration = {};
    project.narration.language = a.language.trim().toLowerCase();
  }
  fs.writeFileSync(file, JSON.stringify(project, null, 2) + '\n', 'utf8');
  console.log(`Project created at ${destination}`);

  let needsDependencies = true;
  let needsBrowser = true;
  if (a.install) {
    const win = process.platform === 'win32';
    const npm = which(win ? 'npm.cmd' : 'npm') || which('npm');
    if (!npm) {
      console.error('WARNING: npm not found. Install Node.js to finish project setup.');
    } else {
      console.log('Installing dependencies (npm ci)… this may take 1–3 minutes.');
      // .cmd files need a shell on Windows (Node >= 20.12 refuses to spawn them directly)
      const r = spawnSync(win ? `"${npm}"` : npm, ['ci', '--no-fund', '--no-audit'],
        { cwd: destination, stdio: 'inherit', shell: win });
      if (r.status !== 0) {
        console.error('ERROR: npm ci failed. Run it again in the project folder and read the message.');
        return 1;
      }
      needsDependencies = false;
      const browser = spawnSync(process.execPath, PREPARE_BROWSER_ARGS, { cwd: destination, stdio: 'inherit' });
      needsBrowser = browser.status !== 0;
      if (needsBrowser) {
        console.error('WARNING: The render browser could not be prepared. You can still edit the project and retry the download later.');
        if (browser.error) console.error(browser.error.message);
      }
    }
  }
  console.log('\nNext steps:');
  if (needsDependencies || needsBrowser) {
    console.log(a.install ? '  0. Pending setup in the project folder:' : "  0. With the user's authorization, run in the project folder:");
    if (needsDependencies) console.log('     npm ci   (≈200 MB in node_modules/)');
    if (needsBrowser) console.log(`     ${PREPARE_BROWSER_COMMAND}   (≈${BROWSER_DOWNLOAD_MB} MB in Playwright's cache)`);
  }
  console.log(`  1. With footage: copy it to ${path.join(destination, 'raw')}, or record the screen (tools/record_screen.ts), and then\n     node --import tsx tools/prepare_clips.ts && node --import tsx tools/analyze_clips.ts\n     Only animations and texts: go straight to project.json (docs/project-json.md, docs/animations.md)`);
  console.log('  2. node --import tsx panel/server.ts   (opens the panel in the browser)');
  console.log(JSON.stringify({ project: destination }));
  return 0;
}

process.exitCode = main();
