import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {computeTimeline} from '../../skills/video-maker/assets/template/src/timeline';
import {headlessShell, installHeadlessShell, renderBrowser} from '../../skills/video-maker/assets/template/tools/common';
import {pictureKey} from '../../skills/video-maker/assets/template/tools/render';
import type {Overlay, Project, Scene} from '../../skills/video-maker/assets/template/src/types';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-render-'));
const key = (overlay: Partial<Overlay> & Record<string, unknown>, scene: Partial<Scene> = {}, project: Partial<Project> = {}, volume = 1, gpu?: string) => {
  const p = {
    version: 1, title: 'T', format: {width: 1920, height: 1080, fps: 30}, ...project,
    scenes: [{id: 'a', name: 'A', mode: 'free', shots: [{clip: 'clips/a.mp4', start: 0, end: 4, volume}], overlays: [overlay as Overlay], ...scene}],
  } as Project;
  return pictureKey(root, 'code', p, {draft: false, gpu, browser: '', concurrency: 1}, computeTimeline(p).scenes[0]);
};
const animation = {type: 'animation', name: 'BarCompare', props: {start: 15}} as const;

test('what changes the picture renders the scene again', () => {
  const before = key(animation);
  assert.notEqual(key({...animation, name: 'Flow'}), before, 'another animation');
  assert.notEqual(key({...animation, props: {start: 60}}), before, 'a property called like something of the scene');
  assert.notEqual(key(animation, {}, {style: {accentColor: '#ffffff'}}), before, 'the style');
});

test('scenes of another encoder are not reused: they are joined without encoding again', () => {
  const encodedBy = (gpu?: string) => key(animation, {}, {}, 1, gpu);
  assert.equal(new Set([encodedBy(), encodedBy('h264_nvenc'), encodedBy('h264_videotoolbox')]).size, 3);
});

test('names and sound do not', () => {
  const before = key(animation);
  assert.equal(key(animation, {name: 'Another', chapter: 'One', notes: 'x'}), before);
  assert.equal(key({...animation, sound: 'pop', soundVolume: 1}, {}, {title: 'Other', originalAudio: 1}, 0.2), before);
});

test('a file that was replaced renders the scene again', () => {
  fs.mkdirSync(path.join(root, 'public', 'models3d'), {recursive: true});
  const overlay = {type: 'scene3d', scene: 'GLBModel', props: {file: 'fox.glb'}} as const;
  const file = path.join(root, 'public', 'models3d', 'fox.glb');
  fs.writeFileSync(file, 'one');
  const before = key(overlay);
  fs.writeFileSync(file, 'another');
  assert.notEqual(key(overlay), before);
});

test('only a completed shell or a configured browser file is ready for rendering', (t) => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'video maker browser-'));
  const previous = {...process.env};
  t.after(() => {
    process.env = previous;
    fs.rmSync(cache, {recursive: true, force: true});
  });
  process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
  delete process.env.VIDEO_MAKER_BROWSER;

  const install = path.join(cache, 'chromium_headless_shell-1000');
  const exe = path.join(install, 'platform', process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');
  fs.mkdirSync(path.dirname(exe), {recursive: true});
  fs.writeFileSync(exe, '');
  assert.equal(headlessShell(), null);
  assert.equal(renderBrowser(), null);

  fs.writeFileSync(path.join(install, 'INSTALLATION_COMPLETE'), '');
  assert.equal(headlessShell(), exe);
  assert.equal(renderBrowser(), exe);

  process.env.VIDEO_MAKER_BROWSER = cache;
  assert.equal(renderBrowser(), exe, 'a directory is not a browser executable');
  const custom = path.join(cache, 'custom Chrome.exe');
  fs.writeFileSync(custom, '');
  process.env.VIDEO_MAKER_BROWSER = custom;
  assert.equal(renderBrowser(), custom);
});

test('the environment check accepts system Chrome for tracking only', (t) => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'video maker check-'));
  t.after(() => fs.rmSync(cache, {recursive: true, force: true}));
  const chrome = path.join(cache, process.platform === 'win32' ? 'google-chrome.exe' : 'google-chrome');
  fs.writeFileSync(chrome, '');
  const env = {...process.env, PATH: cache, PLAYWRIGHT_BROWSERS_PATH: cache, VIDEO_MAKER_BROWSER: ''};
  const script = path.join(import.meta.dirname, '../../skills/video-maker/scripts/check_environment.mjs');
  const check = () => {
    const result = spawnSync(process.execPath, [script], {cwd: cache, env, encoding: 'utf8'});
    assert.ifError(result.error);
    assert.ok(result.stdout, result.stderr);
    return result.stdout;
  };
  const install = path.join(cache, 'chromium_headless_shell-1000');
  fs.mkdirSync(path.join(install, 'platform'), {recursive: true});
  fs.writeFileSync(path.join(install, 'platform', process.platform === 'win32' ? 'headless_shell.exe' : 'headless_shell'), '');
  const incomplete = check();
  assert.match(incomplete, /Render browser +not found/);
  assert.match(incomplete, /user's authorization: node --import tsx tools\/render\.ts --prepare-browser --download/);
  assert.match(incomplete, /Browser for tracking +ok \(system\)/);
  fs.writeFileSync(path.join(install, 'INSTALLATION_COMPLETE'), '');
  assert.match(check(), /Render browser +ok \(Chromium headless shell\)/);
});

test('a failed browser download says the cause, without the stack', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video maker install-'));
  const previous = {...process.env};
  t.after(() => {
    process.env = previous;
    fs.rmSync(root, {recursive: true, force: true});
  });
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(root, 'cache');
  const cli = path.join(root, 'node_modules', 'playwright-core', 'cli.js');
  fs.mkdirSync(path.dirname(cli), {recursive: true});
  const failWith = (cause: string) => fs.writeFileSync(cli, `
    const attempt = ${JSON.stringify(`Error: ${cause}\n    at connect (node:net:1:1) {\n  errno: -61\n}`)};
    console.error([attempt, attempt, 'Failed to install browsers', 'Error: Failed to download Shell, caused by', 'Error: Download failure, code=1'].join('\\n'));
    process.exitCode = 1;
  `);

  failWith('getaddrinfo ENOTFOUND cdn.playwright.dev');
  assert.throws(() => installHeadlessShell(root), {
    message: 'Browser download failed. getaddrinfo ENOTFOUND cdn.playwright.dev. Check your internet connection, firewall, or proxy.',
  });
  failWith('ENOSPC: no space left on device, write');
  assert.throws(() => installHeadlessShell(root), {message: 'Browser download failed. ENOSPC: no space left on device, write.'});
});
