// Node built-ins only, so the environment check can run before npm ci.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BROWSER_DOWNLOAD_MB = 100;
export const BROWSER_DOWNLOAD_SOURCE = 'cdn.playwright.dev';
export const PREPARE_BROWSER_ARGS = ['--import', 'tsx', 'tools/render.ts', '--prepare-browser', '--download'];
export const PREPARE_BROWSER_COMMAND = ['node', ...PREPARE_BROWSER_ARGS].join(' ');

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function entries(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

export function configuredBrowser() {
  const file = process.env.VIDEO_MAKER_BROWSER;
  return file && isFile(file) ? path.resolve(file) : null;
}

export function headlessShell() {
  const home = os.homedir();
  const windows = process.platform === 'win32';
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'darwin'
    ? path.join(home, 'Library', 'Caches', 'ms-playwright')
    : windows ? path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ms-playwright')
      : path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'ms-playwright'));
  const revision = (dir) => Number(dir.split('-').pop());
  const installs = entries(cache).filter((dir) => /^chromium_headless_shell-\d+$/.test(dir))
    .sort((a, b) => revision(b) - revision(a));
  for (const install of installs) {
    const dir = path.join(cache, install);
    if (!isFile(path.join(dir, 'INSTALLATION_COMPLETE'))) continue;
    for (const platform of entries(dir)) {
      for (const name of ['chrome-headless-shell', 'headless_shell']) {
        const exe = path.join(dir, platform, windows ? `${name}.exe` : name);
        if (isFile(exe)) return path.resolve(exe);
      }
    }
  }
  return null;
}
