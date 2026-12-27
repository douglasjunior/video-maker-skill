import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {createInterface} from 'node:readline';
import test from 'node:test';
import {changes} from '../../skills/video-maker/assets/template/panel/changes';
import {exportFileCommands} from '../../skills/video-maker/assets/template/panel/export-file';
import {snapshot, snapshotBefore, snapshots, undo} from '../../skills/video-maker/assets/template/panel/history';
import {describeMoment, exportOf, openOf} from '../../skills/video-maker/assets/template/panel/where';

type Studio = {compositionId: string; frame: number; fps: number; playing: boolean; range: {from: number; to: number} | null};
const load = () => import('../../skills/video-maker/assets/template/panel/static/moment.js' as string);
const video: Studio = {compositionId: 'Video', frame: 0, fps: 30, playing: false, range: null};

test('export commands open or select a file with spaces and accents', () => {
  const file = "/tmp/Vídeo d'água/clip one.mp4";
  const win = "C:\\Vídeo d'água\\clip one.mp4";
  assert.deepEqual(exportFileCommands('darwin', file, false), [{exe: 'open', args: [file]}]);
  assert.deepEqual(exportFileCommands('darwin', file, true), [{exe: 'open', args: ['-R', file]}]);
  assert.deepEqual(exportFileCommands('win32', win, false), [
    {exe: 'explorer.exe', args: [`"${win}"`], success: [0, 1]},
  ]);
  assert.deepEqual(exportFileCommands('win32', win, true), [
    {exe: 'explorer.exe', args: [`/select,"${win}"`], success: [0, 1]},
  ]);
  assert.deepEqual(exportFileCommands('linux', file, false), [{exe: 'xdg-open', args: [file]}]);
  assert.deepEqual(exportFileCommands('linux', file, true), [{
    exe: 'gdbus',
    args: ['call', '--session', '--dest', 'org.freedesktop.FileManager1', '--object-path', '/org/freedesktop/FileManager1',
      '--method', 'org.freedesktop.FileManager1.ShowItems', "['file:///tmp/V%C3%ADdeo%20d%27%C3%A1gua/clip%20one.mp4']", ''],
  }, {exe: 'xdg-open', args: ["/tmp/Vídeo d'água"]}]);
});

test('the moment follows the cursor, until the person chooses something', async () => {
  const m = await load();
  let s = m.onState(m.START, video);
  s = m.onFrame(s, {frame: 156, playing: true});
  assert.equal(m.fieldText(s), '00:05.2');
  // a stretch stays while it plays, and while the cursor is inside it
  s = m.onState(s, {...video, frame: 156, range: {from: 150, to: 240}});
  assert.equal(m.fieldText(s), '00:05.0–00:08.0');
  s = m.onFrame(m.onFrame(s, {frame: 160, playing: false}), {frame: 200, playing: false});
  assert.deepEqual(m.about(s), {composition: 'Video', from: 5, to: 8});
  assert.equal(m.about(m.onFrame(s, {frame: 300, playing: false})).to, undefined, 'moved out of it by hand');
  // a point stays while it plays
  s = m.onPick(s, {frame: 200, x: 0.25, y: 0.5});
  s = m.onState(s, {...video, frame: 200, playing: true});
  s = m.onFrame(s, {frame: 260, playing: true});
  s = m.onState(s, {...video, frame: 270});
  s = m.onFrame(s, {frame: 270, playing: false});
  assert.deepEqual(m.about(s), {composition: 'Video', from: 200 / 30, x: 0.25, y: 0.5}, 'the pause is not a movement by hand');
  assert.equal(m.about(m.onSent(s)).x, undefined);
  // nothing
  assert.equal(m.about(m.clear(s)), null);
  assert.equal(m.fieldText(m.onFrame(m.clear(s), {frame: 30, playing: false})), '00:01.0');
  assert.equal(m.about(m.onState(s, {...video, compositionId: 'Short-a', frame: 3})).composition, 'Short-a', 'another composition');
});

test('the moment can be written, with or without the Studio', async () => {
  const m = await load();
  assert.equal(m.fieldText(m.START), '');
  assert.deepEqual(m.about(m.onWritten(m.START, '1:02.5')), {composition: undefined, from: 62.5});
  assert.deepEqual(m.about(m.onWritten(m.START, ' 12 - 0:15,5')), {composition: undefined, from: 12, to: 15.5});
  assert.equal(m.onWritten(m.START, 'soon'), null);
  assert.equal(m.onWritten(m.START, '0:15-0:12'), null);
  assert.equal(m.about(m.onWritten(m.START, '')), null);
  assert.equal(m.about(m.onSent(m.onWritten(m.START, '3'))), null);
  assert.equal(m.mmss(59.97), '01:00.0');
});

test('the first Studio state consumes the latest pending choice once', async () => {
  const m = await load();
  const studio = {...video, compositionId: 'Short-tip', fps: 120};
  const scene = m.queueScene(m.START, {composition: 'Video', fps: 30}, {from: 41, to: 90});
  assert.deepEqual(m.about(scene), {composition: 'Video', from: 41 / 30, to: 3});
  assert.deepEqual(m.pendingSeek(scene, studio), {composition: 'Video', frame: 41, range: {from: 41, to: 90}});
  assert.equal(m.pendingSeek(m.onState(scene, studio), studio), null, 'a reload does not replay the scene');

  const time = m.onWritten(scene, '2.051', true);
  assert.deepEqual(m.pendingSeek(time, video), {composition: 'Video', frame: 62, range: null});
  const stretch = m.onWritten(m.START, '0.025–0.075', true);
  assert.deepEqual(m.pendingSeek(stretch, studio), {composition: undefined, frame: 3, range: {from: 3, to: 9}});
  assert.equal(m.pendingSeek(m.onState(stretch, studio), studio), null);
  assert.equal(m.pendingSeek(m.clear(stretch), studio), null);
  assert.equal(m.pendingSeek(m.onSent(time), studio), null);
});

const scene = (id: string, seconds: number, overlays: unknown[] = []) => ({id, name: id.toUpperCase(), shots: [], overlays: [{type: 'title', text: id, at: 0, duration: seconds}, ...overlays]});
const project = (scenes: unknown[], more = {}) => ({version: 1, title: 'T', format: {width: 1920, height: 1080, fps: 30}, scenes, ...more});

function folder(main: unknown, shorts: Record<string, unknown> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-panel-'));
  fs.mkdirSync(path.join(root, 'shorts'));
  fs.mkdirSync(path.join(root, 'src', 'animations'), {recursive: true});
  fs.writeFileSync(path.join(root, 'project.json'), JSON.stringify(main));
  for (const [name, data] of Object.entries(shorts)) fs.writeFileSync(path.join(root, 'shorts', `${name}.json`), JSON.stringify(data));
  return root;
}

test('a moment says which scene of which file it is', () => {
  const root = folder(project([scene('one', 2), scene('two', 4)], {shorts: [{id: 'cut', start: 1, end: 5}]}), {tip: project([scene('hook', 3)]), 'my tip': project([scene('hook', 3)])});
  const at = (about: Parameters<typeof describeMoment>[1]) => describeMoment(root, about);
  assert.deepEqual(at({from: 3.2}), {moment: '00:03.2', where: 'scene 2 "TWO", id two, 1.2 s after its start'});
  assert.equal(at({from: 2, to: 6}).where, 'all of scene 2 "TWO", id two');
  assert.equal(at({from: 2.5, to: 3}).where, 'scene 2 "TWO", id two, from 0.5 to 1.0 s after its start');
  assert.equal(at({from: 1, to: 3}).where, 'from scene 1 "ONE", id one, 1.0 s after its start, to scene 2 "TWO", id two, 1.0 s after its start');
  const scenePoint = at({composition: 'Video--2-two', from: 1, x: 0.61234, y: 0.4});
  assert.match(scenePoint.where!, /^scene 2 "TWO", id two, 1\.0 s after its start, on the point x 0\.612, y 0\.4 /);
  assert.equal(scenePoint.look, 'node --import tsx tools/render.ts --still 3 --mark 0.612,0.4');
  assert.match(at({composition: 'Short-tip', from: 1, x: 0, y: 1}).look!, /--still 1 --mark 0,1 --edit shorts\/tip\.json$/);
  assert.match(at({composition: 'Short-my-tip', from: 1, x: 0, y: 1}).look!, /--edit "shorts\/my tip\.json"$/);
  const excerpt = at({composition: 'Short-cut', from: 2, x: 0.5, y: 0.5});
  assert.match(excerpt.where!, /excerpt "cut".* over scene 2 "TWO", id two, 1\.0 s/);
  assert.match(excerpt.look!, /--still 2 --mark 0\.5,0\.5 --composition Short-cut$/);
  assert.deepEqual(at({composition: 'Gone', from: 1, to: 2}), {moment: '00:01.0–00:02.0', chosen: true});
});

test('the video that is open in the Studio is the one to export', () => {
  const root = folder(project([scene('one', 3)], {shorts: [{id: 'cut', start: 1, end: 2}]}), {'my tip': project([scene('hook', 3), scene('end', 2)])});
  const main = {name: 'main video', args: [], isExample: false};
  const short = {name: 'short my tip', args: ['--edit', 'shorts/my tip.json'], isExample: false};
  assert.deepEqual(exportOf(root, 'Video'), main);
  assert.deepEqual(exportOf(root, 'Video--1-one'), main, 'a scene alone exports the whole edit');
  assert.deepEqual(exportOf(root, 'Short-my-tip'), short);
  assert.deepEqual(exportOf(root, 'Short-my-tip--2-end'), short);
  assert.deepEqual(exportOf(root, 'Short-cut'), {name: 'excerpt cut', args: ['--composition', 'Short-cut'], isExample: false});
  assert.equal(exportOf(root, 'Gone'), null);
  assert.equal(exportOf(root, ''), null);
});

test('the open video describes what its edit already has', () => {
  const main = project([
    {...scene('one', 2), shots: [null], narration: {text: '  '}},
    {...scene('two', 3, [{type: 'hook', text: 'Two'}]), shots: [{clip: 'clips/two.mp4', start: 0, end: 3}], narration: {text: 'Two'}},
  ], {music: {file: 'music/bed.mp3'}, style: {captions: 'none'}, shorts: [
    {id: 'cut', start: 0, end: 2.01},
    {id: 'own-hook', start: 0, end: 1, hook: 'The excerpt'},
    {id: 'both', start: 1.9, end: 2.1},
  ]});
  const tip = project([
    {...scene('still', 3, [{type: 'hook', text: 'The short'}]), shots: [{image: 'images/still.png', duration: 3}]},
  ], {style: {captions: 'sentence'}});
  const root = folder(main, {tip});
  fs.mkdirSync(path.join(root, 'thumbnails'));
  fs.writeFileSync(path.join(root, 'thumbnails', 'example.html'), '');
  const has = {
    edit: true, short: false, shots: true, clips: true, narration: true, music: true,
    hook: true, wordCaptions: false, shorts: true, thumbnail: false,
  };
  assert.deepEqual(openOf(root, 'Video'), {name: 'main video', isExample: false, has});
  assert.deepEqual(openOf(root, 'Video--1-one')?.has, has);
  const cut = {...has, short: true, shots: false, clips: false, narration: false, hook: false, wordCaptions: true};
  assert.deepEqual(openOf(root, 'Short-cut')?.has, cut);
  assert.deepEqual(openOf(root, 'Short-own-hook')?.has, {...cut, hook: true});
  assert.deepEqual(openOf(root, 'Short-both')?.has, {...has, short: true, wordCaptions: true});
  fs.writeFileSync(path.join(root, 'thumbnails', 'cover.png'), '');
  assert.deepEqual(openOf(root, 'Short-tip')?.has, {
    edit: true, short: true, shots: true, clips: false, narration: false, music: false,
    hook: true, wordCaptions: false, shorts: true, thumbnail: true,
  });
  assert.equal(openOf(folder(main), 'Video')?.has.shorts, true, 'an excerpt counts on its own');
  assert.equal(openOf(folder(project([scene('one', 2)]), {tip}), 'Video')?.has.shorts, true, 'a short file counts on its own');
  fs.writeFileSync(path.join(root, 'project.json'), '{ broken');
  assert.equal(openOf(root, 'Video'), null);
});

test('unreadable short files and thumbnails do not count', () => {
  const root = folder(project([scene('one', 2)]));
  fs.writeFileSync(path.join(root, 'shorts', 'unfinished.json'), '{ broken');
  fs.writeFileSync(path.join(root, 'thumbnails'), '');
  const open = openOf(root, 'Video');
  assert.equal(open?.name, 'main video');
  assert.equal(open?.has.shorts, false);
  assert.equal(open?.has.thumbnail, false);
});

test('the example of a new project is known, until it is edited', () => {
  const example = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../skills/video-maker/assets/template/project.json'), 'utf-8'));
  assert.equal(exportOf(folder(example), 'Video')?.isExample, true);
  assert.deepEqual(openOf(folder(example), 'Video')?.has, {
    edit: false, short: false, shots: false, clips: false, narration: false, music: false,
    hook: false, wordCaptions: true, shorts: false, thumbnail: false,
  });
  example.scenes[0].overlays[0].text = 'My video';
  assert.equal(exportOf(folder(example), 'Video')?.isExample, false);
  assert.equal(openOf(folder(example), 'Video')?.has.edit, true);
});

test('an excerpt uses the same rounded start frame as the composition', () => {
  const root = folder(project([scene('one', 41 / 30), scene('two', 2)], {shorts: [{id: 'cut', start: 1.15, end: 2}]}));
  const at = (from: number, to?: number) => describeMoment(root, {composition: 'Short-cut', from: from / 30, to: to === undefined ? undefined : to / 30});
  assert.match(at(6).where!, /over scene 2 "TWO", id two, 0\.0 s after its start$/);
  assert.match(at(5, 6).where!, /over scene 1 "ONE", id one, from /);
  assert.match(at(5, 7).where!, /over from scene 1 .* to scene 2 /);
});

test('the still command can address every frame at 120 fps', () => {
  const root = folder(project([scene('one', 1)], {format: {width: 1920, height: 1080, fps: 120}}));
  assert.match(describeMoment(root, {from: 3 / 120, x: 0, y: 1}).look!, /--still 0\.025 --mark 0,1$/);
});

test('the still command quotes shell metacharacters in short filenames', () => {
  const edit = project([scene('hook', 3)]);
  const root = folder(project([]), {'cash$money': edit, 'tip`top': edit});
  const look = (composition: string) => describeMoment(root, {composition, from: 1, x: 0, y: 1}).look!;
  assert.ok(look('Short-cash-money').endsWith("--edit 'shorts/cash$money.json'"));
  assert.ok(look('Short-tip-top').endsWith("--edit 'shorts/tip`top.json'"));
});

test('what changed is found, to be watched', () => {
  const before = [scene('a', 2), scene('b', 2), scene('c', 2, [{type: 'animation', name: 'Sky', at: 0, duration: 1}]), scene('d', 2), scene('e', 2)];
  const compare = (after: unknown, {shorts = {}, sources = {}}: {shorts?: Record<string, unknown>; sources?: Record<string, string>} = {}) => {
    const root = folder(project(before));
    snapshot(root, 'request');
    fs.writeFileSync(path.join(root, 'project.json'), JSON.stringify(after));
    for (const [name, data] of Object.entries(shorts)) fs.writeFileSync(path.join(root, 'shorts', `${name}.json`), JSON.stringify(data));
    for (const [name, text] of Object.entries(sources)) fs.writeFileSync(path.join(root, 'src', name), text);
    return changes(snapshots(root).at(-1)!, root).map((s) => `${s.composition} ${s.from}-${s.to} ${s.label}`);
  };
  const edited = (...ids: string[]) => before.map((s) => (ids.includes(s.id) ? {...s, transition: 'fade'} : s));
  assert.deepEqual(compare(project(before)), []);
  assert.deepEqual(compare(project(edited('b', 'c', 'e'))), ['Video 60-180 Scenes 2–3', 'Video 240-300 5. E']);
  assert.deepEqual(compare(project(before.filter((s) => s.id !== 'b'))), ['Video 0-120 Cut to 2. C']);
  assert.deepEqual(compare(project(before.slice(0, 4))), ['Video 180-240 The end']);
  assert.deepEqual(compare(project(before, {music: {file: 'x.mp3'}})), ['Video 0-300 The whole video']);
  assert.deepEqual(compare(project(before), {sources: {'animations/Sky.tsx': 'export const Sky = () => null'}}), ['Video 120-180 3. C']);
  assert.deepEqual(compare(project(before), {sources: {'theme.ts': 'export const colors = {}'}}), ['Video 0-300 The whole video']);
  assert.deepEqual(compare(project(before), {shorts: {tip: project([scene('hook', 3)])}}), ['Short-tip 0-90 tip: the whole short']);
  assert.deepEqual(compare(project(before, {shorts: [{id: 'cut', start: 1, end: 5}]})), ['Short-cut 0-120 cut: the whole short']);
});

test('an answer is compared with the copy of its own request', () => {
  const root = folder(project([]));
  snapshot(root, 'one');
  const [first] = snapshots(root);
  const stamp = (copy: string, time: number) => fs.utimesSync(path.join(copy, 'request.txt'), time, time);
  stamp(first, 1000);
  assert.equal(snapshotBefore(root, 999_000), undefined);
  assert.equal(snapshotBefore(root, 1_001_000), first);
});

test('copies sort by milliseconds alongside legacy names', (t) => {
  const root = folder(project([]));
  const date = new Date(2025, 0, 2, 3, 4, 5, 30);
  t.mock.timers.enable({apis: ['Date'], now: date});
  const legacy = path.join(root, '.history', '20250102-030405-ffff');
  const stamp = (copy: string) => fs.utimesSync(path.join(copy, 'request.txt'), Date.now() / 1000, Date.now() / 1000);
  snapshot(root, 'legacy');
  fs.renameSync(snapshots(root)[0], legacy);
  stamp(legacy);
  t.mock.timers.tick(5);
  snapshot(root, 'earlier');
  const earlier = snapshots(root).at(-1)!;
  assert.match(path.basename(earlier), /^20250102-030405\.035-/);
  stamp(earlier);
  const answered = Date.now() + 1;
  t.mock.timers.tick(6);
  snapshot(root, 'later');
  const later = snapshots(root).at(-1)!;
  assert.match(path.basename(later), /^20250102-030405\.041-/);
  stamp(later);

  assert.deepEqual(snapshots(root), [legacy, earlier, later]);
  assert.equal(snapshotBefore(root, answered), earlier);
  assert.equal(snapshotBefore(root, Date.now() + 1), later);
  assert.equal(undo(root), 'later');
  assert.equal(undo(root), 'earlier');
  assert.equal(undo(root), 'legacy');
});

test('the panel authorizes browser downloads and uses one slot for setup and export', {timeout: 20_000}, async (t) => {
  const template = path.join(import.meta.dirname, '../../skills/video-maker/assets/template');
  const root = folder(project([scene('one', 3)], {shorts: [{id: 'cut', start: 1, end: 2}]}));
  const cache = path.join(root, 'browser cache');
  const install = path.join(cache, 'chromium_headless_shell-1000');
  const marker = path.join(install, 'INSTALLATION_COMPLETE');
  const exe = path.join(install, 'platform', process.platform === 'win32' ? 'headless_shell.exe' : 'headless_shell');
  fs.mkdirSync(path.dirname(exe), {recursive: true});
  fs.writeFileSync(exe, '');
  fs.cpSync(path.join(template, 'panel'), path.join(root, 'panel'), {recursive: true});
  fs.cpSync(path.join(template, 'tools'), path.join(root, 'tools'), {recursive: true});
  fs.copyFileSync(path.join(template, 'src', 'timeline.ts'), path.join(root, 'src', 'timeline.ts'));
  fs.copyFileSync(path.join(template, 'package.json'), path.join(root, 'package.json'));
  fs.symlinkSync(fs.realpathSync(path.join(template, 'node_modules')), path.join(root, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(root, 'tools', 'render.ts'), `
    import {spawn} from 'node:child_process';
    import fs from 'node:fs';
    const args = process.argv.slice(2);
    fs.writeFileSync('renderer-args.tmp', JSON.stringify(args));
    fs.renameSync('renderer-args.tmp', 'renderer-args.json');
    const mode = fs.readFileSync('renderer-mode', 'utf8');
    const marker = ${JSON.stringify(marker)};
    if (mode === 'vanished') {
      fs.unlinkSync(marker);
      console.error('AUTHORIZATION REQUIRED');
      process.exitCode = 3;
    } else if (mode === 'hold') {
      const download = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
      fs.writeFileSync('download-pid.tmp', String(download.pid));
      fs.renameSync('download-pid.tmp', 'download-pid');
    } else if (mode === 'offline') {
      console.error('Error: download server is offline');
      process.exitCode = 1;
    } else {
      fs.writeFileSync(marker, '');
      if (!args.includes('--prepare-browser')) {
        fs.writeFileSync('output/video.mp4', 'test');
        console.log('The render browser is ready: test');
        console.log('DONE: output/video.mp4 (1 sec of video, 4 bytes)');
      }
    }
  `);
  const env = {...process.env, PLAYWRIGHT_BROWSERS_PATH: cache, VIDEO_MAKER_BROWSER: ''};
  const panel = spawn(process.execPath, ['--import', 'tsx', 'panel/server.ts', '--no-browser', '--no-studio'], {cwd: root, env});
  const closed = once(panel, 'close');
  t.after(async () => {
    panel.kill();
    await closed;
    fs.rmSync(root, {recursive: true, force: true});
  });
  let stderr = '';
  panel.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const url = await new Promise<URL>((resolve, reject) => {
    const lines = createInterface({input: panel.stdout});
    lines.on('line', (line) => {
      if (line.startsWith('Panel: ')) resolve(new URL(line.slice('Panel: '.length)));
    });
    panel.once('error', reject);
    void closed.then(() => reject(new Error(stderr || 'Panel closed before listening.')));
  });

  const api = async (route: string, body?: object) => {
    const response = await fetch(new URL(`/api/${route}`, url), {
      method: body ? 'POST' : 'GET', headers: {'X-Video-Maker-Token': url.hash.slice(3), 'Content-Type': 'application/json'},
      body: body && JSON.stringify(body), signal: t.signal,
    });
    return {status: response.status, ...await response.json()};
  };
  const mode = (value: string) => fs.writeFileSync(path.join(root, 'renderer-mode'), value);
  const args = () => JSON.parse(fs.readFileSync(path.join(root, 'renderer-args.json'), 'utf8'));
  const state = () => api('state');
  const idle = async (id: number) => {
    const deadline = Date.now() + 8_000;
    do {
      const current = await state();
      if (current.render.id === id && !current.render.active) return current;
    } while (Date.now() < deadline);
    assert.fail('The renderer did not release the export slot.');
  };
  const until = async (what: string, done: () => boolean) => {
    const deadline = Date.now() + 8_000;
    while (!done()) {
      if (Date.now() > deadline) assert.fail(what);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const isRunning = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const events = async () => (await api('events')).events;
  const draft = {type: 'draft', composition: 'Short-cut'};
  const rejected = await api('export', {...draft, download: 'true'});
  assert.equal(rejected.status, 409);
  assert.equal(rejected.browserMissing, true);
  assert.equal((await state()).browserMissing, true);
  assert.equal((await state()).render.id, 0);
  assert.deepEqual(await events(), []);

  fs.writeFileSync(marker, '');
  assert.equal((await state()).browserMissing, false);
  mode('vanished');
  const vanished = await api('export', draft);
  const afterVanished = await idle(vanished.id);
  assert.equal(afterVanished.browserMissing, true);
  assert.equal(afterVanished.render.error, null);
  assert.deepEqual(args(), ['--composition', 'Short-cut', '--fast']);
  assert.deepEqual(await events(), []);

  mode('hold');
  const preparing = await api('prepare-browser', {});
  const running = await state();
  assert.equal(running.render.active, true);
  assert.equal(running.render.phase, 'Downloading the browser');
  assert.equal((await api('export', {...draft, download: true})).status, 409);
  assert.equal((await api('prepare-browser', {})).status, 409);
  const pidFile = path.join(root, 'download-pid');
  await until('The download did not start.', () => fs.existsSync(pidFile));
  const download = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.equal(isRunning(download), true);
  assert.equal((await api('stop-export', {id: preparing.id})).status, 200);
  assert.equal((await idle(preparing.id)).browserMissing, true);
  await until('Stop left the download running.', () => !isRunning(download));
  assert.deepEqual(await events(), []);

  mode('offline');
  const failed = await api('export', {...draft, download: true});
  const afterFailed = await idle(failed.id);
  assert.equal(afterFailed.render.downloadingBrowser, true);
  assert.equal(afterFailed.render.composition, draft.composition);
  assert.deepEqual(args(), ['--composition', 'Short-cut', '--fast', '--download']);
  assert.match((await events()).at(-1).text, /^Browser download failed:[\s\S]*download server is offline/);

  mode('ready');
  const prepared = await api('prepare-browser', {});
  const afterPrepared = await idle(prepared.id);
  assert.deepEqual(args(), ['--prepare-browser', '--download']);
  assert.equal(afterPrepared.browserMissing, false);
  assert.equal(afterPrepared.render.error, null);
  assert.equal(afterPrepared.render.phase, '');

  fs.unlinkSync(marker);
  const exported = await api('export', {...draft, download: true});
  const afterExport = await idle(exported.id);
  assert.equal(afterExport.browserMissing, false);
  assert.equal(afterExport.render.file, 'video.mp4');
  assert.equal(afterExport.render.downloadingBrowser, false);
});
